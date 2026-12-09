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
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export const env = { backends: { onnx: { wasm: {} } } }; ' +
    'export const pipeline = async () => globalThis.dictationTestModel;',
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
  stt.onResult((result) => results.push(result));
  return {
    stt, track, statuses, results, decode, close,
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
