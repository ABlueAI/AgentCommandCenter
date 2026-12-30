'use strict';

const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { after, test: runTest } = require('node:test');

// Load the real Dictate module with browser audio and the model pipeline stubbed.
async function dictation(t, { decodeError, closeError, stopMode, model, emptyAudio, level = 0.1 } = {}) {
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
    async startRendering() { return { getChannelData: () => new Float32Array(16000).fill(level) }; }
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
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export const env = { backends: { onnx: { wasm: {} } } }; ' +
    'export const pipeline = async (_task, _id, opts) => { globalThis.dictationPipelineCalls = (globalThis.dictationPipelineCalls || 0) + 1; ' +
    'if (globalThis.dictationPipelineFailDevice && opts && opts.device === globalThis.dictationPipelineFailDevice) throw new Error("fixture " + opts.device + " failure"); ' +
    'if (globalThis.dictationPipelineHold) await globalThis.dictationPipelineHold; ' +
    'if (globalThis.dictationPipelineFails) throw new Error("fixture model load failure"); return globalThis.dictationTestModel; };',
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
    dropRecorder: () => { recorder.state = 'inactive'; queueMicrotask(() => recorder.finish()); },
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

// Lets the short decode of a dropped microphone's recording finish.
async function settle(stt) { for (let i = 0; i < 20 && stt.isBusy(); i++) await new Promise(setImmediate); }

test('a microphone that drops out keeps the words it heard, and Try again delivers them', async (t) => {
  const capture = await dictation(t);
  await capture.start();
  capture.finishRecorder();
  assert.equal(capture.stt.isRecording(), false);
  assert.equal(capture.track.stop.mock.callCount(), 1, 'the microphone is released at once');
  assert.notEqual(capture.statuses.at(-1).state, 'recording', 'the button no longer says Stop');
  void capture.stt.toggle();
  assert.equal(capture.stt.isStarting(), false, 'a press meanwhile starts nothing');
  await settle(capture.stt);
  assertRefused(capture, /microphone stopped before dictation ended\. The 1 s it heard is kept in memory: press Try again/);
  assert.equal(capture.statuses.at(-1).kept, true, 'app.js shows Try again for the pane it was locked to');
  assert.equal(capture.stt.hasRetry(), true);
  assert.equal(globalThis.dictationTestModel.mock.callCount(), 0, 'nothing is typed without a click');
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
  assert.equal(capture.stt.hasRetry(), false);
});

test('Stop pressed just after the microphone dropped out keeps the words too', async (t) => {
  const capture = await dictation(t);
  await capture.start();
  capture.dropRecorder(); // inactive, its data and stop events still queued
  assert.equal(await capture.stt.toggle(), '');
  assertRefused(capture, /microphone stopped before dictation ended.*press Try again/);
  assert.equal(capture.stt.hasRetry(), true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

for (const [name, opts, reason] of [
  ['no audio data', { emptyAudio: true }, /microphone stopped before dictation ended\. Nothing could be kept: the recorder delivered no audio data/],
  ['audio that can\'t be decoded', { decodeError: 'could not decode' }, /microphone stopped before dictation ended\. Nothing could be kept: could not decode/],
  ['near silence', { level: 0 }, /microphone stopped before dictation ended\. Nothing could be kept: microphone capture was nearly silent/],
]) test(`a microphone that drops out with ${name} says why nothing is kept`, async (t) => {
  const capture = await dictation(t, opts);
  await capture.start();
  capture.finishRecorder();
  await settle(capture.stt);
  assertRefused(capture, reason);
  assert.equal(capture.statuses.at(-1).kept, false);
  assert.equal(capture.stt.hasRetry(), false);
});

test('a dropped microphone keeps the words when the speech model could not load either', async (t) => {
  await loadFails(t, true);
  const capture = await dictation(t);
  await capture.start();
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
  capture.finishRecorder();
  await settle(capture.stt);
  assert.equal(capture.stt.hasRetry(), true);
  assert.deepEqual(await capture.stt.retryLast(), { ok: false, reason: 'failed' });
  assert.match(capture.statuses.at(-1).detail, /fixture model load failure/);
  assert.equal(capture.stt.hasRetry(), true, 'still kept');
  globalThis.dictationPipelineFails = false;
  assert.deepEqual(await capture.stt.retryLast(), { ok: true });
  assert.deepEqual(capture.results, ['synthetic transcript']);
});

// S18: the brain tab's own line (mic-meter.js). `sound` is what an audio context gives the meter.
const OWN_WORDS = 'The mic is off until you do.';
function stageLine(t, sound) {
  const node = () => ({
    kids: [], text: '', style: {}, setAttribute() {},
    ownerDocument: { createElement: node },
    get textContent() { return this.text + this.kids.map((k) => k.textContent).join(''); },
    set textContent(v) { this.text = v; this.kids = []; },
    replaceChildren(...k) { this.text = ''; this.kids = k; },
    appendChild(k) { this.kids.push(k); },
  });
  const line = node();
  line.textContent = OWN_WORDS;
  const stubs = {
    document: { querySelector: (s) => (s === '.mk-stage-voice' ? line : null) },
    matchMedia: () => ({ matches: false }), requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    AudioContext: class { constructor() { Object.assign(this, sound); } async close() {} },
  };
  Object.assign(globalThis, stubs);
  t.after(() => { for (const k of Object.keys(stubs)) delete globalThis[k]; });
  return line;
}
const WORKING_SOUND = {
  state: 'running', createAnalyser: () => ({ getFloatTimeDomainData() {} }), createMediaStreamSource: () => ({ connect() {} }),
};

test('S18: a microphone that is lost puts the stage line back to "off"', async (t) => {
  const line = stageLine(t, WORKING_SOUND);
  const capture = await dictation(t);
  await capture.start();
  assert.equal(line.textContent, 'The mic is on.');
  assert.deepEqual(capture.statuses.at(-1), { state: 'recording', detail: undefined, kept: false, log: false });
  capture.finishRecorder();
  assert.equal(line.textContent, OWN_WORDS);
});

test('S18: a mic level that cannot be read is named in Logs, and the dictation goes on', async (t) => {
  const line = stageLine(t, {}); // a context with no analyser
  const capture = await dictation(t);
  await capture.start();
  const said = capture.statuses.at(-1);
  assert.equal(said.state, 'recording');
  assert.equal(said.log, true);
  assert.match(said.detail, /mic level can't be shown/);
  assert.equal(line.textContent, 'The mic is on.');
  assert.equal(await capture.stt.toggle(), 'synthetic transcript');
  assert.equal(line.textContent, OWN_WORDS);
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
  assert.match(last.detail, /press Try again on the Terminals tab of the control room/);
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
  assert.match(notices.at(-1), /Recording kept: press Try again on the Terminals tab of the control room/);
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
  assert.match(notices.at(-1), /A recording is kept for Try again on the Terminals tab of the control room\. Press Dictate or Ctrl Space again within 10 seconds/);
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

test('S81: words spoken with the cursor in the message box go to the box, a retry included, never to an agent', () => {
  const vm = require('node:vm');
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, 'app.js'), 'utf8');
  const setup = app.slice(app.indexOf('function setupSTTControls()'), app.indexOf('function setupTTSControls()'));
  const el = () => ({ dataset: {}, textContent: '', classList: { toggle() {} } });
  const mic = el();
  const retry = el();
  let box = { value: '', selectionEnd: 0, setRangeText(t, a, b) { this.value = this.value.slice(0, a) + t + this.value.slice(b); this.selectionEnd = a + t.length; }, dispatchEvent() {}, ownerDocument: { defaultView: { Event: class {} } } };
  let kept = false;
  let statusCb;
  let resultCb;
  let retries = 0;
  const stt = {
    toggle() {}, isStarting: () => false, isRecording: () => false, isBusy: () => false,
    describeUnexpectedFailure: String, hasRetry: () => kept, retryLast: () => { retries++; return Promise.resolve({ ok: true }); },
    onStatus: (cb) => { statusCb = cb; }, onResult: (cb) => { resultCb = cb; },
  };
  const logs = [];
  const notices = [];
  const written = [];
  const ctx = {
    window: { ccSTT: stt, ccSttTargetLock: require('./stt-target-lock.js') },
    $: (s) => ({ '#sttMic': mic, '#sttRetry': retry, '#sttStatus': { textContent: '' }, '#makoMessageInput': box })[s],
    document: { activeElement: null },
    terms: new Map([['pane-a', {}]]), activeTermId: 'pane-a', sttDictationTargetId: null,
    appendLog: (l) => logs.push(l), sttNotice: (t) => notices.push(t), pushToTalk: null,
    sharkListening: false, sharkStateApply() {}, setTimeout, ptyWriteChunked: (id, text) => written.push([id, text]),
  };
  vm.runInNewContext(`${setup}\nsetupSTTControls();`, ctx);
  // The cursor in the box: locked to it, though an agent pane was used last.
  ctx.document.activeElement = box;
  assert.equal(mic.onclick(), true);
  assert.match(logs.at(-1), /locked to the message box\n$/);
  statusCb({ state: 'recording' });
  assert.match(notices.at(-1), /^Recording for the message box\./);
  ctx.document.activeElement = null; // Blue clicks elsewhere meanwhile: the lock holds
  statusCb({ state: 'transcribing' });
  assert.match(notices.at(-1), /into the message box on the brain tab/);
  assert.equal(resultCb('start S19'), true);
  assert.equal(box.value, 'start S19 ');
  assert.deepEqual(written, [], 'no agent got the words');
  assert.match(logs.at(-1), /delivered to the message box \(9 chars\)/);
  assert.ok(!logs.join('').includes('start S19'), 'the words are not logged');
  // It needs no agent pane at all.
  ctx.terms.clear();
  ctx.activeTermId = null;
  ctx.document.activeElement = box;
  assert.equal(mic.onclick(), true, 'no pane needed');
  // A kept recording for the box: Try again sends it there, though a pane is in focus again.
  ctx.terms.set('pane-b', {});
  ctx.activeTermId = 'pane-b';
  kept = true;
  statusCb({ state: 'error', detail: 'model failed', kept: true });
  ctx.document.activeElement = null;
  assert.equal(retry.onclick(), true);
  assert.equal(ctx.sttDictationTargetId, 'message-box');
  // The box is gone: refused, never handed to the agent in focus.
  statusCb({ state: 'error', detail: 'model failed', kept: true });
  const [realBox, before] = [box, retries];
  box = null;
  assert.equal(retry.onclick(), false);
  assert.equal(retries, before);
  ctx.sttDictationTargetId = 'message-box';
  assert.equal(resultCb('lost?'), false, 'refused, so stt.js keeps the recording');
  // stt.js then reports the kept recording: it is still the box's, so Try again refuses too.
  statusCb({ state: 'error', detail: 'not delivered', kept: true });
  assert.equal(retry.onclick(), false, 'no agent gets it');
  assert.match(notices.at(-1), /needs the message box on the brain tab, and it is not there\. The recording is still kept/);
  assert.equal(retries, before);
  // The same when the box is there but won't take the words: named in Logs, kept, still the box's.
  box = { ...realBox, setRangeText() { throw new Error('no'); } };
  ctx.sttDictationTargetId = 'message-box';
  assert.equal(resultCb('lost?'), false);
  assert.match(logs.at(-1), /the message box did not take the 5-char transcript \(Error\)/);
  assert.ok(!logs.some((l) => /delivered to the message box \(5 chars\)/.test(l)), 'Logs never call it delivered');
  statusCb({ state: 'error', detail: 'not delivered', kept: true });
  assert.equal(retry.onclick(), true);
  assert.equal(ctx.sttDictationTargetId, 'message-box');
  assert.deepEqual(written, []);
  // The cursor anywhere else: an agent pane, as before.
  box = realBox;
  kept = false;
  assert.equal(mic.onclick(), true);
  assert.equal(resultCb('hello'), true);
  assert.deepEqual(written, [['pane-b', 'hello ']]);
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
    window: { ccSTT: stt, ccSttTargetLock: require('./stt-target-lock.js') }, $: (s) => ({ '#sttMic': mic, '#sttRetry': retry, '#sttStatus': { textContent: '' } })[s],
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
