'use strict';

const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { after, test: runTest } = require('node:test');

// Load the real Dictate module with browser audio and the model pipeline stubbed.
async function dictation(t, { decodeError, closeError, stopMode, model, emptyAudio } = {}) {
  let grantMic;
  let denyMic;
  let recorder;
  const track = { stop: t.mock.fn() };
  const statuses = [];
  const results = [];
  const decode = t.mock.fn(async () => {
    if (decodeError) throw new Error(decodeError);
    return { duration: 1 };
  });
  const close = t.mock.fn(async () => {
    if (closeError) throw new Error(closeError);
  });
  const win = new EventTarget();
  win.AudioContext = class { decodeAudioData = decode; close = close; };
  globalThis.window = win;
  globalThis.OfflineAudioContext = class {
    createBufferSource() { return { connect() {}, start() {} }; }
    async startRendering() { return { getChannelData: () => new Float32Array(16000).fill(0.1) }; }
  };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: () => new Promise((resolve, reject) => {
      grantMic = () => resolve({ getTracks: () => [track] });
      denyMic = () => reject(new Error('permission denied'));
    }),
  } });
  globalThis.MediaRecorder = class {
    constructor() { recorder = this; }
    start() { this.state = 'recording'; }
    stop() {
      if (stopMode === 'throw') throw new Error('recorder refused to stop');
      this.state = 'inactive';
      if (stopMode !== 'missing event') queueMicrotask(() => this.finish());
    }
    finish() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(emptyAudio ? [] : ['synthetic']) });
      this.onstop?.();
    }
  };
  globalThis.dictationTestModel = t.mock.fn(model ?? (async () => ({ text: 'synthetic transcript' })));
  // The pipeline's own dispose() frees its ONNX sessions; the fixture counts the calls.
  globalThis.dictationDisposes = 0;
  globalThis.dictationTestModel.dispose = async () => { globalThis.dictationDisposes++; if (globalThis.dictationDisposeFails) throw new Error('session busy'); };
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export const env = { backends: { onnx: { wasm: {} } } }; ' +
    'export const pipeline = async (_task, _id, opts) => { globalThis.dictationPipelineCalls = (globalThis.dictationPipelineCalls || 0) + 1; ' +
    '(globalThis.dictationDevices = globalThis.dictationDevices || []).push(opts && opts.device); ' +
    'if (globalThis.dictationPipelineFailDevice && opts && opts.device === globalThis.dictationPipelineFailDevice) throw new Error("fixture " + opts.device + " failure"); ' +
    'if (globalThis.dictationPipelineHold) await globalThis.dictationPipelineHold; ' +
    'if (globalThis.dictationPipelineFails) throw new Error("fixture model load failure"); globalThis.dictationLoads = (globalThis.dictationLoads || 0) + 1; return globalThis.dictationTestModel; };',
  );
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('/transformers.min.js')) return { url: stub, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  try {
    await import(`./stt.js?${encodeURIComponent(t.name)}`);
  } finally {
    hooks.deregister();
  }
  const stt = win.ccSTT;
  stt.onStatus((status) => statuses.push(status));
  // app.js's consumer returns true only when the words reached a pane (item 3f).
  const delivery = { reaches: true };
  stt.onResult((result) => { results.push(result); return delivery.reaches; });
  return {
    stt, track, statuses, results, decode, close, delivery,
    grant: () => grantMic(),
    deny: () => denyMic(),
    finishRecorder: () => recorder.finish(),
    async start() {
      const pending = stt.toggle();
      grantMic();
      await pending;
      assert.equal(stt.isRecording(), true);
    },
  };
}

function assertRefused({ stt, track, statuses, results }, reason) {
  assert.equal(stt.isRecording(), false);
  assert.equal(stt.isBusy(), false);
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(statuses.at(-1).state, 'error');
  assert.match(statuses.at(-1).detail, reason);
  assert.deepEqual(results, []);
}

let passed = 0;
let failed = 0;
// Counted like the other node:test suites, so the gate's total includes this one (test-summary-formats.test.js).
function test(name, run) {
  runTest(name, async (t) => {
    try { await run(t); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`stt-dictation: ${passed} passed, ${failed} failed\n`));

test('a recorder that stops by itself clears Dictate and releases the microphone', async (t) => {
  const capture = await dictation(t);
  await capture.start();
  capture.finishRecorder();
  assertRefused(capture, /microphone stopped/i);
});

test('an explicit stop delivers one finalized transcript', async (t) => {
  const capture = await dictation(t);
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(capture.results, ['synthetic transcript']);
  assert.equal(capture.track.stop.mock.callCount(), 1);
  assert.equal(capture.statuses.at(-1).state, 'idle');
});

test('an empty Whisper transcript gives Dictate a visible refusal', async (t) => {
  const capture = await dictation(t, { model: async () => ({ text: '   ' }) });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /no speech was recognized/i);
});

test('a recording with no audio data is refused with its own reason, not as no speech', async (t) => {
  const capture = await dictation(t, { emptyAudio: true });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /recorder delivered no audio data/i);
  assert.equal(capture.stt.isRecording(), false);
  assert.equal(capture.track.stop.mock.callCount(), 1);
  assert.equal(globalThis.dictationTestModel.mock.callCount(), 0, 'no transcription is attempted');
});

test('missing recorder stop events time out and release the microphone', async (t) => {
  const capture = await dictation(t, { stopMode: 'missing event' });
  await capture.start();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stopped = capture.stt.toggle();
  try {
    t.mock.timers.tick(10_000);
    await new Promise(setImmediate);
    assertRefused(capture, /recorder did not finish/i);
    capture.finishRecorder();
    assert.equal(await stopped, '');
    assertRefused(capture, /recorder did not finish/i);
  } finally {
    // Settle the pending call on the broken baseline as well.
    capture.finishRecorder();
    await stopped;
  }
});

test('a throwing recorder stop is visible and releases the microphone', async (t) => {
  const capture = await dictation(t, { stopMode: 'throw' });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /recorder refused to stop/);
});

test('the decode failure stays visible when closing the audio context also fails', async (t) => {
  const capture = await dictation(t, { decodeError: 'could not decode', closeError: 'could not close' });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /could not decode.*could not close/);
  assert.equal(capture.close.mock.callCount(), 1);
});

test('an audio context close failure after a successful decode is visible', async (t) => {
  const capture = await dictation(t, { closeError: 'could not close' });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /could not close/);
  assert.equal(capture.close.mock.callCount(), 1);
});

test('Video Scout taking Whisper while the microphone is pending refuses Dictate visibly', async (t) => {
  let finishVideo;
  const capture = await dictation(t, { model: () => new Promise((resolve) => { finishVideo = resolve; }) });
  const pending = capture.stt.toggle();
  const video = capture.stt.transcribeVideoPcm(new Uint8Array(2), () => {});
  capture.grant();
  await pending;
  assertRefused(capture, /Video Scout/);
  await new Promise(setImmediate);
  finishVideo({ text: 'synthetic transcript' });
  assert.equal((await video).ok, true);
});

test('microphone permission denial clears starting and reports the reason', async (t) => {
  const capture = await dictation(t);
  const pending = capture.stt.toggle();
  capture.deny();
  await pending;
  assert.equal(capture.stt.isStarting(), false);
  assert.equal(capture.stt.isRecording(), false);
  assert.equal(capture.statuses.at(-1).state, 'error');
  assert.match(capture.statuses.at(-1).detail, /microphone unavailable: permission denied/);
});

// Worker A item 3h: after a graphics driver reset the loaded model can keep failing until Mako
// restarts, so a model that throws is dropped and the next run loads it again.
test('a speech model that fails is dropped, so the next Dictate loads it again', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) throw new Error('device lost');
    return { text: 'synthetic transcript' };
  } });
  const logged = t.mock.method(console, 'error', () => {});
  globalThis.dictationLoads = 0;
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.equal(capture.statuses.at(-1).state, 'error');
  assert.match(capture.statuses.at(-1).detail, /transcription failed: device lost \(the speech model loads again on the next try, on WASM until Mako restarts, because the graphics card failed\)/);
  assert.equal(logged.mock.callCount(), 1);
  assert.match(String(logged.mock.calls[0].arguments[0]), /speech model failed and was dropped/);
  assert.equal(capture.stt.getBackend(), '', 'no backend is claimed once the model is dropped');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(globalThis.dictationDisposes, 1, 'the dropped pipeline is released through its own dispose(), once');
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.equal(globalThis.dictationLoads, 2, 'the next Dictate loaded the model again');
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.equal(globalThis.dictationLoads, 2, 'a model that worked is kept');
  assert.equal(globalThis.dictationDisposes, 1, 'a model that worked is never disposed');
});

// Codex's P2 on 0c005e9: a pipeline dropped while a Video Scout window still runs on it is disposed
// only once that run settles; a dispose() that fails is named in the console, never thrown.
test('a dropped speech model is disposed only after its last run settles, and a failed dispose is logged', async (t) => {
  let release;
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) return new Promise((_resolve, reject) => { release = () => reject(new Error('device lost')); });
    throw new Error('device lost again');
  } });
  const logged = t.mock.method(console, 'error', () => {});
  globalThis.dictationDisposeFails = true;
  t.after(() => { globalThis.dictationDisposeFails = false; });
  const video = capture.stt.transcribeVideoPcm(new Uint8Array(2), () => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(globalThis.dictationDisposes, 0, 'nothing is disposed while the run is going');
  release();
  const out = await video;
  assert.equal(out.ok, false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(globalThis.dictationDisposes, 1, 'once the run settles, the dropped pipeline is disposed');
  assert.ok(logged.mock.calls.some((c) => /releasing the dropped speech model failed: session busy/.test(String(c.arguments[0]))),
    'a failed dispose is logged');
});

// Items 3h and 3f together: a model that fails while transcribing is dropped and the recording is
// kept, so Try again loads a fresh model and delivers the same words, without a new recording.
test('a model that fails mid-run is dropped, and Try again loads it again and delivers the kept words', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) throw new Error('device lost');
    return { text: 'synthetic transcript' };
  } });
  t.mock.method(console, 'error', () => {});
  globalThis.dictationLoads = 0;
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.match(capture.statuses.at(-1).detail, /device lost \(the speech model loads again on the next try, on WASM until Mako restarts, because the graphics card failed\)/);
  assert.match(capture.statuses.at(-1).detail, /recording is kept in memory: press Try again/);
  assert.equal(capture.stt.hasRetry(), true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
  assert.equal(globalThis.dictationLoads, 2, 'Try again loaded the dropped model again');
  assert.equal(capture.stt.hasRetry(), false);
});

test('a failure that is not the model (no speech) keeps the model loaded', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => (++calls === 1 ? { text: ' ' } : { text: 'synthetic transcript' }) });
  globalThis.dictationLoads = 0;
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.match(capture.statuses.at(-1).detail, /no speech was recognized/i);
  assert.doesNotMatch(capture.statuses.at(-1).detail, /loads again/);
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.equal(globalThis.dictationLoads, 1);
});

test('a speech model that fails during Video Scout is dropped too', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) throw new Error('device lost');
    return { text: 'synthetic transcript' };
  } });
  t.mock.method(console, 'error', () => {});
  globalThis.dictationLoads = 0;
  const first = await capture.stt.transcribeVideoPcm(new Uint8Array(2), () => {});
  assert.equal(first.ok, false);
  assert.match(first.detail, /device lost \(the speech model loads again on the next try, on WASM until Mako restarts, because the graphics card failed\)/);
  const second = await capture.stt.transcribeVideoPcm(new Uint8Array(2), () => {});
  assert.equal(second.ok, true);
  assert.equal(globalThis.dictationLoads, 2);
});

// Issue #1079: the bundled ONNX Runtime keeps its first WebGPU backend for the window's life, so after
// a model that ran on WebGPU fails, a reload there would most likely reuse the lost device. Later loads
// in this window ask for WASM only, and say so; a model that ran on WASM and failed changes nothing.
test('after a model that ran on WebGPU fails, the next load asks for WASM only and says so', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) throw new Error('device lost');
    return { text: 'synthetic transcript' };
  } });
  t.mock.method(console, 'error', () => {});
  globalThis.dictationDevices = [];
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.deepEqual(globalThis.dictationDevices, ['webgpu'], 'the first load ran on WebGPU');
  assert.match(capture.statuses.at(-1).detail, /on WASM until Mako restarts, because the graphics card failed/);
  capture.statuses.length = 0;
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(globalThis.dictationDevices, ['webgpu', 'wasm'], 'the reload never tries the graphics card again');
  assert.equal(capture.stt.getBackend(), 'wasm');
  assert.ok(capture.statuses.some((st) => /graphics card failed on an earlier run, so the speech model loads on WASM \(slower\) until Mako restarts/.test(st.detail || '')),
    `the load says why it is on WASM (${capture.statuses.map((st) => st.detail).join(' | ')})`);
  // A failure on WASM keeps WASM: nothing goes back to the graphics card in this window.
  calls = 0;
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(globalThis.dictationDevices, ['webgpu', 'wasm', 'wasm']);
});

test('a model that ran on WASM and fails is reloaded with WebGPU tried first, as before', async (t) => {
  let calls = 0;
  const capture = await dictation(t, { model: async () => {
    calls++;
    if (calls === 1) throw new Error('wasm run failed');
    return { text: 'synthetic transcript' };
  } });
  t.mock.method(console, 'error', () => {});
  globalThis.dictationDevices = [];
  globalThis.dictationPipelineFailDevice = 'webgpu';
  t.after(() => { globalThis.dictationPipelineFailDevice = undefined; });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.match(capture.statuses.at(-1).detail, /wasm run failed \(the speech model loads again on the next try\)/);
  globalThis.dictationPipelineFailDevice = undefined;
  await capture.start();
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(globalThis.dictationDevices, ['webgpu', 'wasm', 'webgpu'], 'no graphics card failure was seen, so WebGPU is tried first');
  assert.equal(capture.stt.getBackend(), 'webgpu');
});

// Item 3f (2026-12-25): dictated words survive a speech model that can't load.
async function loadFails(t, fails) {
  globalThis.dictationPipelineCalls = 0;
  globalThis.dictationPipelineFails = fails;
  t.after(() => { globalThis.dictationPipelineFails = false; });
}

test('3f: the speech model starts loading when recording starts, not at stop', async (t) => {
  await loadFails(t, false);
  const capture = await dictation(t);
  await capture.start();
  await new Promise(setImmediate);
  assert.ok(globalThis.dictationPipelineCalls >= 1, 'the load began while recording');
  assert.equal(capture.statuses.at(-1).state, 'recording', 'the warm load does not replace the recording status');
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

test('3f: a model that can\'t load keeps the recording in memory, and Try again delivers it', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /fixture model load failure/);
  assert.match(capture.statuses.at(-1).detail, /recording is kept in memory: press Try again/);
  assert.equal(capture.stt.hasRetry(), true);
  // Still failing: kept again, nothing delivered.
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'failed' });
  assert.equal(capture.stt.hasRetry(), true);
  assert.deepEqual(capture.results, []);
  // The model loads now: the same recording is transcribed and delivered once.
  globalThis.dictationPipelineFails = false;
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
  assert.equal(capture.stt.hasRetry(), false, 'a delivered recording is dropped');
  assert.equal(capture.stt.isBusy(), false);
  assert.equal(capture.statuses.at(-1).state, 'idle');
});

test('3f: no speech recognized keeps nothing to retry', async (t) => {
  await loadFails(t, false);
  const capture = await dictation(t, { model: async () => ({ text: '' }) });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.equal(capture.stt.hasRetry(), false);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'no recording is kept' });
});

test('3f: a new recording drops the kept one', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  await capture.stt.toggle();
  assert.equal(capture.stt.hasRetry(), true);
  await capture.start();
  assert.equal(capture.stt.hasRetry(), false);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'no recording is kept' });
});

test('3f: Try again is refused while the microphone is pending or a retry runs', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  await capture.stt.toggle();
  assert.equal(capture.stt.hasRetry(), true);
  // A new Dictate press waiting for the microphone: the kept recording stays, the retry is refused.
  const pending = capture.stt.toggle();
  assert.equal(capture.stt.isStarting(), true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'dictation is busy' });
  assert.equal(capture.stt.hasRetry(), true);
  capture.deny();
  await pending;
  assert.equal(capture.stt.hasRetry(), true, 'a refused start keeps the recording');
  assert.equal(capture.statuses.at(-1).kept, false, 'that failure did not keep a new recording');
  // A retry already running refuses a second one, and the first delivers once.
  globalThis.dictationPipelineFails = false;
  const first = capture.stt.retryLast();
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'dictation is busy' });
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

test('3f: Try again is refused while Video Scout uses Whisper, and the recording stays', async (t) => {
  await loadFails(t, true);
  let finishVideo;
  const capture = await dictation(t);
  await capture.start();
  await capture.stt.toggle();
  globalThis.dictationPipelineFails = false;
  globalThis.dictationTestModel = t.mock.fn(() => new Promise((resolve) => { finishVideo = resolve; }));
  const video = capture.stt.transcribeVideoPcm(new Uint8Array(2), () => {});
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'video' });
  assert.equal(capture.stt.hasRetry(), true);
  finishVideo({ text: 'video words' });
  assert.equal((await video).ok, true);
});

test('3f (Codex on 33c46a7): the early load\'s WebGPU-to-WASM fallback is said at the stop, not dropped', async (t) => {
  await loadFails(t, false);
  globalThis.dictationPipelineFailDevice = 'webgpu';
  t.after(() => { globalThis.dictationPipelineFailDevice = null; });
  const capture = await dictation(t);
  await capture.start();
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  assert.equal(globalThis.dictationPipelineCalls, 2, 'webgpu failed and wasm loaded while recording');
  assert.equal(capture.statuses.at(-1).state, 'recording', 'nothing is shown while recording');
  const before = capture.statuses.length;
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  const after = capture.statuses.slice(before);
  assert.ok(after.some((s) => s.state === 'loading' && /webgpu unavailable — using wasm/.test(s.detail || '')), JSON.stringify(after));
  assert.ok(after.some((s) => s.state === 'transcribing' && /wasm\/.*webgpu unavailable — using wasm/.test(s.detail || '')),
    'the transcribing status keeps the fallback on screen');
  // Said once: the next recording, with the model already loaded, says nothing about it.
  await capture.start();
  const second = capture.statuses.length;
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.ok(!capture.statuses.slice(second).some((s) => /unavailable — using/.test(s.detail || '')), 'not repeated');
});

test('3f (Codex on bd6dfaa): an early load that failed is said at the stop and in Logs, even when the load at the stop works', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  assert.ok(globalThis.dictationPipelineCalls >= 2, 'both backends failed while recording');
  assert.equal(capture.statuses.at(-1).state, 'recording', 'nothing is shown while recording');
  globalThis.dictationPipelineFails = false; // the download works again by the stop
  const before = capture.statuses.length;
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.deepEqual(capture.results, ['synthetic transcript']);
  const after = capture.statuses.slice(before);
  const logged = after.filter((s) => s.log === true);
  assert.equal(logged.length, 1, JSON.stringify(after));
  assert.match(logged[0].detail, /loading the model when recording started failed: .*fixture model load failure.*loaded again at the stop/);
  assert.ok(after.some((s) => s.state === 'transcribing' && /recording started failed \(.*fixture model load failure/.test(s.detail || '')),
    'the transcribing status keeps the early failure on screen');
  // Said once: the next recording, with the model loaded, says nothing about it.
  await capture.start();
  const second = capture.statuses.length;
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.ok(!capture.statuses.slice(second).some((s) => s.log === true || /recording started failed/.test(s.detail || '')), 'not repeated');
});

test('3f: a stop during the early load waits for that same load and shows its progress', async (t) => {
  await loadFails(t, false);
  let release;
  globalThis.dictationPipelineHold = new Promise((resolve) => { release = resolve; });
  t.after(() => { globalThis.dictationPipelineHold = null; });
  const capture = await dictation(t);
  await capture.start();
  await new Promise(setImmediate);
  const before = capture.statuses.length;
  const stopped = capture.stt.toggle();
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.ok(capture.statuses.slice(before).some((s) => /waiting for the speech model/.test(s.detail || '')), 'the wait is shown');
  release();
  assert.equal(await stopped, 'synthetic transcript');
  assert.ok(capture.statuses.slice(before).some((s) => s.state === 'loading' && /model ready/.test(s.detail || '')),
    'the joined load reports to the stop from then on');
  assert.equal(globalThis.dictationPipelineCalls, 1, 'one load, shared by the early load and the stop');
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

test('3f: a model that fails while transcribing also keeps the recording', async (t) => {
  await loadFails(t, false);
  let calls = 0;
  const capture = await dictation(t, { model: async () => { calls++; if (calls === 1) throw new Error('fixture inference failure'); return { text: 'synthetic transcript' }; } });
  await capture.start();
  assert.equal(await capture.stt.toggle(), '');
  assert.equal(capture.stt.hasRetry(), true);
  assert.equal(capture.statuses.at(-1).kept, true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

test('3f: nothing captured keeps nothing', async (t) => {
  await loadFails(t, false);
  const empty = await dictation(t, { emptyAudio: true });
  await empty.start();
  await empty.stt.toggle();
  assert.equal(empty.stt.hasRetry(), false);
});

test('3f: a retry that recognizes no speech drops the recording', async (t) => {
  await loadFails(t, false);
  let calls = 0;
  const capture = await dictation(t, { model: async () => { calls++; if (calls === 1) throw new Error('fixture inference failure'); return { text: '' }; } });
  await capture.start();
  await capture.stt.toggle();
  assert.equal(capture.stt.hasRetry(), true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'failed' });
  assert.equal(capture.stt.hasRetry(), false);
});

test('3f: a recording is dropped only after its words reach a pane; a refused delivery keeps it for Try again', async (t) => {
  await loadFails(t, false);
  const capture = await dictation(t);
  await capture.start();
  capture.delivery.reaches = false; // the pane closed while Whisper worked
  assert.equal(await capture.stt.toggle(), '', 'nothing was typed');
  assert.deepEqual(capture.results, ['synthetic transcript'], 'offered once to app.js, which refused it');
  assert.equal(capture.stt.hasRetry(), true, 'the recording is still kept');
  const last = capture.statuses.at(-1);
  assert.equal(last.state, 'error');
  assert.equal(last.kept, true, 'Try again is shown');
  assert.match(last.detail, /no longer open/);
  assert.match(last.detail, /press Try again in the control room/);
  assert.equal(capture.stt.isBusy(), false);
  // Try again with a pane that takes the words: delivered once, then dropped.
  capture.delivery.reaches = true;
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript', 'synthetic transcript']);
  assert.equal(capture.stt.hasRetry(), false);
  assert.equal(capture.statuses.at(-1).state, 'idle');
});

test('3f: a refused delivery on Try again keeps the recording too', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  await capture.stt.toggle();
  globalThis.dictationPipelineFails = false;
  capture.delivery.reaches = false;
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'not delivered' });
  assert.equal(capture.stt.hasRetry(), true);
  assert.equal(capture.statuses.at(-1).kept, true);
});

test('3f: app.js says the recording is kept, refuses a closed pane so it stays kept, and warns before a new recording replaces it', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const app = fs.readFileSync(require('node:path').join(__dirname, 'app.js'), 'utf8');
  const setup = app.slice(app.indexOf('function setupSTTControls()'), app.indexOf('function setupTTSControls()'));
  const el = () => { const classes = new Set(['hidden']); return { dataset: {}, textContent: '', classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), has: (c) => classes.has(c) } }; };
  const mic = el();
  const retry = el();
  let kept = false;
  let statusCb;
  let resultCb;
  let toggles = 0;
  const stt = {
    toggle() { toggles++; }, isStarting: () => false, isRecording: () => false, isBusy: () => false,
    describeUnexpectedFailure: String, hasRetry: () => kept, retryLast: () => Promise.resolve({ ok: true }),
    onStatus: (cb) => { statusCb = cb; }, onResult: (cb) => { resultCb = cb; },
  };
  const logs = [];
  const notices = [];
  const written = [];
  let now = 1000;
  const ctx = {
    window: { ccSTT: stt, ccSttTargetLock: require('./stt-target-lock.js') },
    $: (s) => ({ '#sttMic': mic, '#sttRetry': retry, '#sttStatus': { textContent: '' } })[s],
    terms: new Map([['pane-a', {}]]), activeTermId: 'pane-a', sttDictationTargetId: 'pane-a',
    appendLog: (l) => logs.push(l), sttNotice: (text) => notices.push(text), pushToTalk: null,
    sharkListening: false, sharkStateApply() {}, setTimeout, ptyWriteChunked: (id, text) => written.push([id, text]),
    Date: { now: () => now },
  };
  vm.runInNewContext(`${setup}\nsetupSTTControls();`, ctx);
  // (a) the pane closed before the words arrived: refused, so stt.js keeps the recording.
  ctx.terms.delete('pane-a');
  assert.equal(resultCb('hello'), false);
  assert.deepEqual(written, []);
  ctx.terms.set('pane-a', {});
  ctx.sttDictationTargetId = 'pane-a';
  assert.equal(resultCb('hello'), true, 'delivered');
  assert.deepEqual(written, [['pane-a', 'hello ']]);
  // (b) the notice names Try again and where it is.
  kept = true;
  statusCb({ state: 'error', detail: 'model failed', kept: true });
  assert.match(notices.at(-1), /Recording kept: press Try again in the control room/);
  kept = false;
  statusCb({ state: 'error', detail: 'no speech' });
  assert.equal(notices.at(-1), 'Dictation failed. Details in Logs.');
  // Codex on bd6dfaa: a recovered early-load failure (not an error) still reaches Logs; plain progress doesn't.
  const logCount = logs.length;
  statusCb({ state: 'loading', detail: 'model ready' });
  assert.equal(logs.length, logCount, 'progress is not logged');
  statusCb({ state: 'loading', detail: 'loading the model when recording started failed: x; it loaded again at the stop', log: true });
  assert.equal(logs.at(-1), '[stt] loading the model when recording started failed: x; it loaded again at the stop\n');
  // (b) a new Dictate press (or Ctrl Space, which presses it) over a kept recording only warns.
  kept = true;
  const before = toggles;
  assert.equal(mic.onclick(), false, 'the first press is held');
  assert.equal(toggles, before, 'no new recording started');
  assert.match(notices.at(-1), /A recording is kept for Try again in the control room\. Press Dictate or Ctrl Space again within 10 seconds/);
  now += 5000;
  assert.equal(mic.onclick(), true, 'a second press within 10 seconds records');
  assert.equal(toggles, before + 1);
  assert.match(logs.at(-1), /dictation requested/);
  assert.ok(logs.some((l) => /kept recording is dropped for a new dictation/.test(l)));
  // The warning window closes: the next press over a kept recording warns again.
  now += 20000;
  assert.equal(mic.onclick(), false);
  now += 11000;
  assert.equal(mic.onclick(), false, 'an old warning does not count');
  // Nothing kept: no warning.
  kept = false;
  assert.equal(mic.onclick(), true);
});

test('3f: the kept recording is never written anywhere', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'stt.js'), 'utf8');
  for (const sink of ['localStorage', 'indexedDB', 'sessionStorage', 'caches.open', 'window.cc.', 'fetch(', 'writeFile']) {
    assert.ok(!src.includes(sink), `stt.js uses no ${sink}`);
  }
});

test('3f: the Try again button shows after a kept failure and sends the words to the pane they were for', () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const app = fs.readFileSync(require('node:path').join(__dirname, 'app.js'), 'utf8');
  const setup = app.slice(app.indexOf('function setupSTTControls()'), app.indexOf('function setupTTSControls()'));
  const el = () => { const classes = new Set(['hidden']); return { dataset: {}, textContent: '', classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), has: (c) => classes.has(c) } }; };
  const mic = el();
  const retry = el();
  let kept = false;
  let statusCb;
  const retried = [];
  const stt = {
    toggle() {}, isStarting: () => false, isRecording: () => false, isBusy: () => false,
    describeUnexpectedFailure: String, hasRetry: () => kept,
    retryLast: () => { retried.push(ctx.sttDictationTargetId); return Promise.resolve({ ok: true }); },
    onStatus: (cb) => { statusCb = cb; }, onResult() {},
  };
  const logs = [];
  const ctx = {
    window: { ccSTT: stt }, $: (s) => ({ '#sttMic': mic, '#sttRetry': retry, '#sttStatus': { textContent: '' } })[s],
    terms: new Map([['pane-a', {}], ['pane-b', {}]]), activeTermId: 'pane-b', sttDictationTargetId: 'pane-a',
    appendLog: (l) => logs.push(l), sttNotice() {}, pushToTalk: null, sharkListening: false, sharkStateApply() {},
    setTimeout,
  };
  vm.runInNewContext(`${setup}\nsetupSTTControls();`, ctx);
  kept = true;
  statusCb({ state: 'error', detail: 'model failed', kept: true });
  assert.equal(retry.classList.has('hidden'), false, 'Try again is shown');
  // A new Dictate click in pane-b refused before recording: the kept words stay pane-a's.
  ctx.sttDictationTargetId = 'pane-b';
  statusCb({ state: 'error', detail: 'microphone unavailable', kept: false });
  assert.equal(retry.classList.has('hidden'), false, 'still shown: the recording is still kept');
  ctx.sttDictationTargetId = null;
  assert.equal(retry.onclick(), true);
  assert.deepEqual(retried, ['pane-a'], 'the retry goes to the pane the recording was locked to');
  kept = false;
  statusCb({ state: 'idle' });
  assert.equal(retry.classList.has('hidden'), true, 'hidden again once delivered');
  // A failure with nothing kept never shows it.
  statusCb({ state: 'error', detail: 'no speech' });
  assert.equal(retry.classList.has('hidden'), true);
  // A closed first pane: the words go to the pane in focus, and the log says so.
  kept = true;
  ctx.sttDictationTargetId = 'pane-a';
  statusCb({ state: 'error', detail: 'model failed', kept: true });
  ctx.terms.delete('pane-a');
  retry.onclick();
  assert.equal(retried.at(-1), 'pane-b');
  assert.match(logs.at(-1), /locked to pane pane-b \(its first pane has closed\)/);
  // No pane at all: refused, logged, nothing retried.
  ctx.terms.clear();
  const count = retried.length;
  assert.equal(retry.onclick(), false);
  assert.equal(retried.length, count);
  assert.match(logs.at(-1), /try again refused: no pane/);
  const html = fs.readFileSync(require('node:path').join(__dirname, 'index.html'), 'utf8');
  assert.match(html, /<button id="sttRetry" class="ghost hidden"[^>]*>↻ Try again<\/button>/);
});
