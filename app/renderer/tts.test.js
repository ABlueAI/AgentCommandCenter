// Run: node app/renderer/tts.test.js
//
// Plain Node.js — no test framework, no build step (matches pty-parser.test.js).
// Exit 0 = all pass. Exit 1 = at least one failure.
//
// Imports the REAL tracked vendor/kokoro.web.js bundle (not a mock) through the real
// tts.js, in a minimal window/EventTarget stub. This is the regression test for the
// packaging mismatch that broke TTS entirely: tts.js used to assume the bundle exposed
// `env.backends.onnx`, but the tracked bundle's exported `env` only exposes `wasmPaths`
// — so the assumption threw at module top-level and window.ccTTS was never assigned.
// No network access is required: model loading only happens lazily inside speak(), and
// the failure-path test below stubs the loader instead of hitting the network.
//
// Fast Clear: playback is now HTMLAudioElement-based (wav-encode.js +
// tts-playback-queue.js). The harness fakes `Audio` (auto-fires 'ended' after play so
// queues drain) and spies on URL.createObjectURL/revokeObjectURL around Node's real
// implementations, so the real Blob → object URL → element pipeline runs for real.

import { readFileSync } from 'node:fs';

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    process.stdout.write(`  ✓ ${label}\n`);
    passed++;
  } else {
    process.stderr.write(`  ✗ FAIL: ${label}\n`);
    failed++;
  }
}

function section(name) { process.stdout.write(`\n${name}\n`); }
const tick = () => new Promise((resolve) => setImmediate(resolve));

section('Renderer vendor layout documentation');
const ttsSource = readFileSync(new URL('./tts.js', import.meta.url), 'utf8');
const ttsIntro = ttsSource.split('// This is an ES module', 1)[0];
assert(ttsIntro.includes('vendor/kokoro.web.js') && /WASM binaries.+onnxruntime-web/s.test(ttsIntro)
  && /never from a CDN/.test(ttsIntro) && !ttsIntro.includes('vendor/ort/'),
  'the TTS intro identifies the tracked bundle and the locally installed ONNX Runtime WASM');

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const architecture = /^## Architecture\r?\n([\s\S]+?)(?=^## )/m.exec(readme)?.[1] ?? '';
const documentedVendorItems = ['xterm.js', 'xterm.css', 'fit', 'Unicode 11', 'web links', 'WebGL',
  'kokoro.web.js', 'Inter', 'Cascadia Code', 'fonts/'];
assert(documentedVendorItems.every((item) => architecture.includes(item)),
  'the app README describes the vendored terminal, speech bundle, and fonts');

// --- minimal window stub -------------------------------------------------------
// tts.js needs EventTarget (addEventListener/dispatchEvent) at import time and
// Audio/URL/Blob at speak time; it never touches `document`.
const win = new EventTarget();
global.window = win;

// Fake HTMLAudioElement: records rate/pitch, auto-fires 'ended' shortly after a
// successful play() so speak()'s `await queue.done` drains like real playback.
const playedElements = [];   // every element whose play() was called
let playImpl = null;         // per-test override (e.g. rejection)
global.Audio = function Audio(url) {
  const listeners = {};
  const el = {
    url,
    playbackRate: undefined,
    preservesPitch: undefined,
    pauseCalls: 0,
    addEventListener(type, cb) { (listeners[type] = listeners[type] || []).push(cb); },
    fire(type) { for (const cb of (listeners[type] || []).slice()) cb(); },
    play() {
      playedElements.push(el);
      if (playImpl) return playImpl(el);
      setImmediate(() => el.fire('ended'));
      return Promise.resolve();
    },
    pause() { el.pauseCalls++; },
  };
  return el;
};

// Spy on the REAL Node object-URL lifecycle so revocation accounting is genuine.
const createdUrls = [];
const revokedUrls = [];
const capturedBlobs = [];
const realCreateObjectURL = URL.createObjectURL.bind(URL);
const realRevokeObjectURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (blob) => { const u = realCreateObjectURL(blob); createdUrls.push(u); capturedBlobs.push(blob); return u; };
URL.revokeObjectURL = (u) => { revokedUrls.push(u); return realRevokeObjectURL(u); };

let readyFired = false;
win.addEventListener('cc-tts-ready', () => { readyFired = true; });

// ══════════════════════════════════════════════════════════════════════════════
section('Bootstrap contract: importing tts.js against the tracked bundle');
// ══════════════════════════════════════════════════════════════════════════════

// #274: the model loader points the bundle's ONNX Runtime at the installed package before each
// load. In Node the bundle's ONNX backend isn't registered, so its real env.wasmPaths accessor
// throws; a recording accessor stands in for it, so these tests can see what the loader sets.
const { TTS_WASM_PATHS } = await import('./speech-runtime-paths.js');
const kokoroForEnv = await import('./vendor/kokoro.web.js');
{
  let threwInNode = false;
  try { kokoroForEnv.env.wasmPaths = TTS_WASM_PATHS; } catch { threwInNode = true; }
  assert(threwInNode, 'the real bundle env accessor throws in Node (why tts.js never sets it at import time)');
}
const wasmPathWrites = [];
let wasmPathsStored;
let wasmPathsSticks = true;
Object.defineProperty(kokoroForEnv.env, 'wasmPaths', {
  configurable: true,
  get: () => wasmPathsStored,
  set: (v) => { wasmPathWrites.push(v); if (wasmPathsSticks) wasmPathsStored = v; },
});

let importError = null;
try {
  await import('./tts.js');
} catch (e) {
  importError = e;
}
assert(wasmPathWrites.length === 0, 'importing tts.js sets no ONNX Runtime path (only the loader does)');

assert(importError === null,
  `module import does not throw against the tracked vendor bundle${importError ? ' — threw: ' + importError.message : ''}`);
assert(readyFired, 'cc-tts-ready fires once the module has loaded');
assert(typeof window.ccTTS === 'object' && window.ccTTS !== null,
  'window.ccTTS is assigned (the original bug left this permanently undefined)');
assert(typeof window.ccTTS.speak === 'function', 'ccTTS.speak is exposed');
assert(typeof window.ccTTS.stop === 'function', 'ccTTS.stop is exposed');
assert(Array.isArray(window.ccTTS.voices) && window.ccTTS.voices.length > 0, 'ccTTS.voices is populated');
assert(typeof window.ccTTS.onStatus === 'function', 'ccTTS.onStatus is exposed');

// ══════════════════════════════════════════════════════════════════════════════
section('Success-side bootstrap contract: speak() is callable and status-driven');
// ══════════════════════════════════════════════════════════════════════════════

{
  const events = [];
  window.ccTTS.onStatus((e) => events.push(e));
  await window.ccTTS.speak('');
  assert(events.length === 1 && events[0].state === 'idle',
    'empty input short-circuits to an idle status without attempting to load the model');
  assert(window.ccTTS.isSpeaking() === false, 'not left in a speaking state for empty input');
}

// ══════════════════════════════════════════════════════════════════════════════
section('Failure path is visible, not silent (both devices fail)');
// ══════════════════════════════════════════════════════════════════════════════

{
  const kokoro = await import('./vendor/kokoro.web.js');
  const original = kokoro.KokoroTTS.from_pretrained;
  kokoro.KokoroTTS.from_pretrained = async (_id, opts) => {
    throw new Error(`simulated ${opts.device} failure`);
  };
  try {
    const events = [];
    window.ccTTS.onStatus((e) => events.push(e));
    let threw = false;
    try {
      await window.ccTTS.speak('hello world, this should fail to load.');
    } catch {
      threw = true;
    }
    assert(!threw, 'speak() reports failure through status, not an uncaught rejection');
    const errorEvent = events.find((e) => e.state === 'error');
    assert(!!errorEvent, 'an error status event is emitted when both devices fail');
    assert(!!(errorEvent && errorEvent.detail && errorEvent.detail.length > 0),
      'the error status carries a non-empty, human-readable detail');
    assert(!!(errorEvent && /webgpu/.test(errorEvent.detail) && /wasm/.test(errorEvent.detail)),
      'the error detail names both the webgpu and wasm attempts (honest, not vague)');
    assert(window.ccTTS.isSpeaking() === false,
      'the control is not left looking "speaking"/usable after a failed bootstrap');
    assert(!events.some((e) => e.state === 'idle' && events.indexOf(e) > events.indexOf(errorEvent)),
      'no later status silently overwrites the error with an idle/ready-looking state');
  } finally {
    kokoro.KokoroTTS.from_pretrained = original;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('#274: a local ONNX Runtime path that does not stick is refused, never a CDN fallback');
// ══════════════════════════════════════════════════════════════════════════════

{
  const kokoro = await import('./vendor/kokoro.web.js');
  const original = kokoro.KokoroTTS.from_pretrained;
  let loadCalls = 0;
  kokoro.KokoroTTS.from_pretrained = async () => { loadCalls++; return { generate: async () => null }; };
  wasmPathsSticks = false;
  wasmPathsStored = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/';
  const writesBefore = wasmPathWrites.length;
  try {
    const events = [];
    window.ccTTS.onStatus((e) => events.push(e));
    await window.ccTTS.speak('this load must be refused.');
    const errorEvent = events.find((e) => e.state === 'error');
    assert(loadCalls === 0, 'no model load starts while the ONNX Runtime path is not the local one');
    assert(wasmPathWrites.length > writesBefore && wasmPathWrites.slice(writesBefore).every((v) => v === TTS_WASM_PATHS),
      'the loader tried to set the local path, and only the local path');
    assert(!!(errorEvent && /did not stick/.test(errorEvent.detail) && /webgpu/.test(errorEvent.detail)
      && /wasm/.test(errorEvent.detail)),
      'the refusal is a visible error status naming both device attempts');
  } finally {
    kokoro.KokoroTTS.from_pretrained = original;
    wasmPathsSticks = true;
    wasmPathsStored = undefined;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('Fast Clear invariant: natural-speed synthesis, listening-speed playback');
// ══════════════════════════════════════════════════════════════════════════════

// tts.js caches the loaded model after the first successful ensureModel(), so later
// sections cannot re-stub from_pretrained. Install ONE delegating model here and let
// each section swap `currentGenerate` on it instead.
let currentGenerate = null;
const loadDevices = []; // the device each stubbed load was asked for (issue #1079)

{
  const kokoro = await import('./vendor/kokoro.web.js');
  const original = kokoro.KokoroTTS.from_pretrained;
  const generateOptions = [];
  currentGenerate = async (text, opts) => {
    generateOptions.push(opts);
    return { audio: new Float32Array([0.25, -0.5]), sampling_rate: 24000 };
  };
  const wasmPathsAtLoad = [];
  kokoro.KokoroTTS.from_pretrained = async (_id, opts) => {
    loadDevices.push(opts && opts.device);
    wasmPathsAtLoad.push(kokoro.env.wasmPaths);
    return { generate: (text, opts) => currentGenerate(text, opts), model: { dispose: async () => {} } };
  };
  try {
    window.ccTTS.setVoice('bm_daniel');
    window.ccTTS.setSpeed(2);
    assert(window.ccTTS.getSpeed() === 2, 'the 2x speed selection is accepted');
    window.ccTTS.setSpeed(9);
    assert(window.ccTTS.getSpeed() === 2, 'speeds stay clamped to the 2x ceiling');
    window.ccTTS.setSpeed(0.1);
    assert(window.ccTTS.getSpeed() === 0.5, 'speeds stay clamped to the 0.5x floor');
    window.ccTTS.setSpeed(2);

    const created = createdUrls.length;
    const played = playedElements.length;
    await window.ccTTS.speak('one sentence. two sentence.');
    assert(wasmPathsAtLoad.length === 1 && wasmPathsAtLoad[0] === TTS_WASM_PATHS,
      'the model loads with ONNX Runtime already pointed at the installed package (#274)');
    assert(generateOptions.length === 2 && generateOptions.every((o) => o.speed === 1.0),
      'Kokoro ALWAYS receives synthesis speed 1.0, even with 2x selected');
    assert(generateOptions.every((o) => o.voice === 'bm_daniel'),
      'the selected voice still reaches Kokoro unchanged');
    assert(playedElements.length === played + 2
      && playedElements.slice(-2).every((el) => el.playbackRate === 2),
      'the SELECTED speed (2x) is applied to media playback of every chunk');
    assert(playedElements.slice(-2).every((el) => el.preservesPitch === true),
      'pitch preservation is enabled on every played element');
    assert(playedElements.slice(-2).map((el) => el.url).join(',') === createdUrls.slice(created).join(','),
      'chunks play in exact generation order');
    assert(createdUrls.length === created + 2
      && createdUrls.slice(created).every((u) => revokedUrls.includes(u)),
      'every blob URL from the completed run is revoked');

    // The real Blob carries a real WAV: parse it back to prove the waveform and
    // 24 kHz rate reach playback unchanged (within 16-bit quantization).
    const wav = new DataView(await capturedBlobs.at(-1).arrayBuffer());
    assert(wav.getUint32(24, true) === 24000, 'the generated 24 kHz sample rate reaches the WAV container');
    const s0 = wav.getInt16(44, true) / 32767;
    const s1 = wav.getInt16(46, true) / 32767;
    assert(Math.abs(s0 - 0.25) < 0.001 && Math.abs(s1 - (-0.5)) < 0.001,
      'the generated mono waveform reaches playback unchanged (16-bit round trip)');

    const events = [];
    window.ccTTS.onStatus((e) => events.push(e));
    await window.ccTTS.speak('again.');
    assert(events.at(-1).state === 'idle',
      'idle is reported only after the queue actually drains (successful completion)');
  } finally {
    kokoro.KokoroTTS.from_pretrained = original;
    window.ccTTS.setVoice('am_michael');
    window.ccTTS.setSpeed(1);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('#238: a synthesis failure stops live audio and discards queued speech before reporting');

{
  const played = playedElements.length;
  const created = createdUrls.length;
  let generated = 0;
  currentGenerate = async () => {
    if (++generated === 3) throw new Error('simulated synthesis failure');
    return { audio: new Float32Array([0.1]), sampling_rate: 24000 };
  };
  playImpl = () => Promise.resolve(); // Keep the first chunk playing until stopped.
  let errorReport;
  window.ccTTS.onStatus(({ state, detail }) => {
    if (state !== 'error') return;
    errorReport = {
      detail,
      speaking: window.ccTTS.isSpeaking(),
      pauses: playedElements[played]?.pauseCalls,
      newUrls: createdUrls.slice(created),
      released: createdUrls.slice(created).every((url) => revokedUrls.includes(url)),
    };
  });
  try {
    await window.ccTTS.speak('first chunk. queued chunk. failing chunk.');
    assert(playedElements.length === played + 1 && errorReport?.newUrls.length === 2,
      'synthesis fails with one chunk playing and a second queued');
    assert(errorReport?.pauses === 1 && errorReport.released,
      'the active chunk is paused and both URLs released by the time the error is shown');
    assert(errorReport?.detail.includes('simulated synthesis failure') && !errorReport.speaking,
      'the synthesis error is visible and the engine reports playback has stopped');
    assert(loadDevices.join(',') === 'webgpu', `the failed model was loaded on WebGPU (loads: ${loadDevices})`);
    assert(errorReport?.detail.includes('loads again on the next read, on WASM until Mako restarts, because the graphics card failed'),
      `issue #1079: a model that failed on WebGPU says the next read uses WASM (${errorReport && errorReport.detail})`);
    playedElements[played].fire('ended');
    assert(playedElements.length === played + 1, 'a late ended event cannot start the discarded chunk');
  } finally {
    window.ccTTS.stop();
    playImpl = null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('Worker A item 3h: a model that failed is dropped, so the next read loads it again');
// ══════════════════════════════════════════════════════════════════════════════

// The #238 failure above dropped the model it ran on. From here a counting stub stays installed:
// each load returns a model that delegates to `currentGenerate`, so the later sections still work,
// and `reloads` shows whether a later failure dropped the model.
// Each load's model also counts its `model.dispose()` calls by load number in `disposed`, the way
// the real bundle frees a model's ONNX sessions (Codex's P2 on 0c005e9).
let reloads = 0;
let ttsKokoro = null;
let ttsOriginalLoad = null;
const disposed = [];
let disposeImpl = null;
{
  ttsKokoro = await import('./vendor/kokoro.web.js');
  ttsOriginalLoad = ttsKokoro.KokoroTTS.from_pretrained;
  ttsKokoro.KokoroTTS.from_pretrained = async (_id, opts) => {
    loadDevices.push(opts && opts.device);
    const load = ++reloads;
    return {
      generate: (text, opts) => currentGenerate(text, opts),
      model: { dispose: async () => { disposed.push(load); if (disposeImpl) await disposeImpl(); } },
    };
  };
  const logged = [];
  const consoleError = console.error;
  console.error = (line) => { logged.push(String(line)); };
  try {
    const events = [];
    window.ccTTS.onStatus((e) => events.push(e));
    assert(events.length === 0 && logged.length === 0, 'nothing is reported before the next read');
    currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    await window.ccTTS.speak('the read after a failure.');
    assert(reloads === 1, `the read after a synthesis failure loads the voice model again (loads: ${reloads})`);
    assert(loadDevices.join(',') === 'webgpu,wasm',
      `issue #1079: after a failure on WebGPU the reload asks for WASM only, never the graphics card (loads: ${loadDevices})`);
    assert(events.some((e) => e.state === 'loading' && /graphics card failed on an earlier read, so the voice model loads on WASM \(slower\) until Mako restarts/.test(e.detail)),
      'and the load says why it is on WASM');
    assert(window.ccTTS.getBackend() === 'wasm', 'the reloaded model reports the WASM backend');
    assert(events.at(-1)?.state === 'idle' && !events.some((e) => e.state === 'error'), 'and it is read to the end');
    await window.ccTTS.speak('a second read.');
    assert(reloads === 1, 'a read that worked keeps its model: the next read loads nothing');

    // A model that fails with audio that isn't audio is dropped too, and the error says it loads again.
    events.length = 0;
    currentGenerate = async () => ({ audio: 'not audio', sampling_rate: 24000 });
    await window.ccTTS.speak('bad audio.');
    const bad = events.find((e) => e.state === 'error');
    assert(!!bad && /speech failed/.test(bad.detail) && /loads again on the next read/.test(bad.detail),
      `the error names the failure and says the model loads again (${bad && bad.detail})`);
    assert(logged.length === 1 && /voice model failed and was dropped/.test(logged[0]) && !logged[0].includes('bad audio'),
      'the drop is logged once, without the text being read');
    currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    assert(disposed.join(',') === '1', `the dropped model's sessions are released through its own dispose(), once (disposed: ${disposed})`);
    await window.ccTTS.speak('after bad audio.');
    assert(reloads === 2, 'the next read loads the model again');

    // A read that is stopped while its model fails still drops that model.
    let release;
    currentGenerate = () => new Promise((_resolve, reject) => { release = () => reject(new Error('device lost')); });
    const pending = window.ccTTS.speak('stopped read.');
    await tick();
    window.ccTTS.stop();
    release();
    await pending;
    currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    await window.ccTTS.speak('after a stopped read.');
    assert(reloads === 3, 'a failure in a read that was already stopped still drops its model');
    assert(disposed.join(',') === '1,2', `and releases it (disposed: ${disposed})`);

    // An old read's failure never drops the newer model a later read loaded: read A waits on
    // model 1; read C fails on model 1 (dropped); read B loads model 2; then A's model 1 fails.
    let releaseOld;
    let calls = 0;
    currentGenerate = () => {
      calls++;
      if (calls === 1) return new Promise((_resolve, reject) => { releaseOld = () => reject(new Error('old device lost')); });
      if (calls === 2) return Promise.reject(new Error('device lost'));
      return Promise.resolve({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    };
    const loadsBefore = reloads;
    const readA = window.ccTTS.speak('read A.');
    await tick();
    await window.ccTTS.speak('read C.');
    await window.ccTTS.speak('read B.');
    assert(reloads === loadsBefore + 1, 'read B loaded a new model after read C\'s failure');
    assert(!disposed.includes(loadsBefore), 'the dropped model is not disposed while read A\'s generation still runs on it');
    releaseOld();
    await readA;
    await tick();
    assert(disposed.filter((n) => n === loadsBefore).length === 1,
      `once read A's generation settles, the dropped model is disposed, once (disposed: ${disposed})`);
    await window.ccTTS.speak('read D.');
    assert(reloads === loadsBefore + 1, 'read A\'s late failure on the old model leaves the new one loaded');
    assert(!disposed.includes(loadsBefore + 1), 'the new model is never disposed');

    // A dispose() that fails is named in the console, never thrown into the next read.
    logged.length = 0;
    disposeImpl = () => Promise.reject(new Error('session busy'));
    currentGenerate = async () => { throw new Error('device lost'); };
    await window.ccTTS.speak('fails again.');
    await tick();
    disposeImpl = null;
    assert(logged.some((l) => /releasing the dropped voice model failed: session busy/.test(l)),
      `a failed release is logged (${logged.join(' | ')})`);
    currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    events.length = 0;
    await window.ccTTS.speak('after a failed release.');
    assert(events.at(-1)?.state === 'idle' && !events.some((e) => e.state === 'error'), 'and the next read still works');

    // Review run 2: a live read holds its model between chunks. Stale read X's generation on model M
    // fails (M is dropped) while live read Y has one chunk done and one to go; Y finishes on M, and
    // M is disposed only once Y ends.
    const loadsAtX = reloads; // M: the model the last read loaded, still the live one
    let rejectX;
    let releaseY1;
    let disposedBeforeY2 = null;
    let n = 0;
    currentGenerate = () => {
      n++;
      if (n === 1) return Promise.resolve({ audio: new Float32Array([0.1]), sampling_rate: 24000 }); // a read on M
      if (n === 2) return new Promise((_resolve, reject) => { rejectX = () => reject(new Error('stale device lost')); });
      if (n === 3) return new Promise((resolve) => { releaseY1 = () => resolve({ audio: new Float32Array([0.1]), sampling_rate: 24000 }); });
      disposedBeforeY2 = disposed.includes(loadsAtX);
      return Promise.resolve({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    };
    await window.ccTTS.speak('a read on M.');
    assert(reloads === loadsAtX, 'model M is still the live model');
    const readX = window.ccTTS.speak('read X.');
    await tick();
    events.length = 0;
    const readY = window.ccTTS.speak('first sentence. second sentence.');
    await tick();
    rejectX();
    await readX;
    await tick();
    releaseY1();
    await readY;
    await tick();
    assert(disposedBeforeY2 === false, 'model M is not disposed while live read Y still has a chunk to make on it');
    assert(n === 4 && events.at(-1)?.state === 'idle' && !events.some((e) => e.state === 'error'),
      `live read Y reads to the end on M (generations: ${n}; ${events.map((e) => e.state).join(',')})`);
    assert(disposed.filter((d) => d === loadsAtX).length === 1, `once Y ends, model M is disposed, once (disposed: ${disposed})`);
    currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
    await window.ccTTS.speak('a read that loads the next model.');
    assert(reloads === loadsAtX + 1, 'the next read loads a new model');
  } finally {
    console.error = consoleError;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('A rejected play() is visible and is not overwritten by idle');
// ══════════════════════════════════════════════════════════════════════════════

{
  currentGenerate = async () => ({ audio: new Float32Array([0.1]), sampling_rate: 24000 });
  playImpl = () => Promise.reject(new Error('NotAllowedError: playback denied'));
  const loadsBeforePlayback = reloads;
  try {
    const events = [];
    window.ccTTS.onStatus((e) => events.push(e));
    const created = createdUrls.length;
    await window.ccTTS.speak('SECRET-SELECTION should never leak.');
    const errorEvent = events.find((e) => e.state === 'error');
    assert(!!errorEvent && /playback failed/.test(errorEvent.detail),
      'a rejected audio.play() surfaces as a visible error status');
    assert(!events.some((e) => e.state === 'idle' && events.indexOf(e) > events.indexOf(errorEvent)),
      'the playback error is never overwritten by a later idle');
    assert(!errorEvent.detail.includes('SECRET-SELECTION'),
      'the error detail carries no selected text');
    assert(window.ccTTS.isSpeaking() === false, 'not left in a speaking state after playback failure');
    assert(createdUrls.slice(created).every((u) => revokedUrls.includes(u)),
      'blob URLs are revoked on the failure path too');
    playImpl = null;
    await window.ccTTS.speak('after a playback failure.');
    assert(reloads === loadsBeforePlayback, 'a playback failure keeps the voice model (it did not fail)');
  } finally {
    playImpl = null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('Latest request wins: stale or stopped generation cannot enqueue audio');
// ══════════════════════════════════════════════════════════════════════════════

{
  const pending = [];
  const waitForPending = async (count) => {
    while (pending.length < count) await new Promise((resolve) => setImmediate(resolve));
  };
  currentGenerate = (text) => new Promise((resolve) => pending.push({ text, resolve }));
  try {
    const before = playedElements.length;
    const first = window.ccTTS.speak('first request.');
    await waitForPending(1);
    const second = window.ccTTS.speak('second request.');
    await waitForPending(2);

    pending[0].resolve({ audio: new Float32Array([0.9, -0.9]), sampling_rate: 24000 });
    await first;
    assert(playedElements.length === before,
      'an older generation result is discarded after a newer click');

    pending[1].resolve({ audio: new Float32Array([0.25, -0.5]), sampling_rate: 24000 });
    await second;
    assert(playedElements.length === before + 1,
      'only the newest request reaches the playback queue');
    const wav = new DataView(await capturedBlobs.at(-1).arrayBuffer());
    assert(wav.getUint32(24, true) === 24000
      && Math.abs(wav.getInt16(44, true) / 32767 - 0.25) < 0.001
      && Math.abs(wav.getInt16(46, true) / 32767 - (-0.5)) < 0.001,
      'the generated mono waveform and 24 kHz sample rate reach playback unchanged');

    const third = window.ccTTS.speak('stopped request.');
    await waitForPending(3);
    window.ccTTS.stop();
    pending[2].resolve({ audio: new Float32Array([0.6, -0.6]), sampling_rate: 24000 });
    await third;
    await tick();
    assert(playedElements.length === before + 1,
      'Stop invalidates generation still in flight before it can enqueue audio');
  } finally {
    currentGenerate = null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('#858: empty text while a read plays leaves it alone; a throwing listener is logged');
// ══════════════════════════════════════════════════════════════════════════════

{
  // Each wait is capped, so a regression fails a named check instead of hanging the suite.
  const until = async (cond, label) => {
    for (let i = 0; i < 1000 && !cond(); i++) await tick();
    assert(cond(), `(waited for ${label})`);
    return cond();
  };
  const pending = [];
  currentGenerate = (text) => new Promise((resolve) => pending.push({ text, resolve }));
  const held = [];
  playImpl = (el) => { held.push(el); return Promise.resolve(); }; // plays until the test ends it
  const events = [];
  window.ccTTS.onStatus((e) => events.push(e));
  try {
    const reading = window.ccTTS.speak('a long read.');
    if (!await until(() => pending.length >= 1, 'the first read to start synthesizing')) throw new Error('no synthesis started');
    // While it is still synthesizing, text that cleans to nothing changes nothing.
    await window.ccTTS.speak('───── ⠋ ⠙');
    assert(!events.some((e) => e.state === 'idle'), 'empty text while a read synthesizes sends no idle status');
    pending[0].resolve({ audio: new Float32Array([0.1, -0.1]), sampling_rate: 24000 });
    if (!await until(() => held.length >= 1, 'the first read to play')) throw new Error('no playback started');
    assert(window.ccTTS.isSpeaking() === true, 'the read is playing');
    const before = events.length;
    const pauses = held[0].pauseCalls;
    await window.ccTTS.speak('╭──╮ ⠹');
    assert(events.length === before, 'empty text while a read plays sends no status at all');
    assert(window.ccTTS.isSpeaking() === true && held[0].pauseCalls === pauses, 'the playing read is neither stopped nor marked idle');
    held[0].fire('ended');
    await reading;
    assert(events.at(-1)?.state === 'idle', 'the read reports idle itself once it has finished');
    const after = events.length;
    await window.ccTTS.speak('⠋⠙⠹');
    assert(events.length === after + 1 && events.at(-1).state === 'idle' && events.at(-1).detail === 'nothing to speak',
      'with nothing reading, empty text still says "nothing to speak"');
    const stopped = window.ccTTS.speak('stopped read.');
    if (!await until(() => pending.length >= 2, 'the read that is stopped to start synthesizing')) throw new Error('no synthesis started');
    window.ccTTS.stop();
    // Right after Stop, before the stopped read's synthesis settles (its own clean-up hasn't run),
    // so this sees stop()'s own reset, not the stopped read's (review run 1 on #861).
    const afterStop = events.length;
    await window.ccTTS.speak('───');
    assert(events.length === afterStop + 1 && events.at(-1).detail === 'nothing to speak', 'right after Stop, empty text says "nothing to speak" again');
    pending[1].resolve({ audio: new Float32Array([0.1, -0.1]), sampling_rate: 24000 });
    await stopped;

    // An older read that ends as stale doesn't clear a newer read's live state (review run 1 on #861):
    // read A is still synthesizing when read B starts and plays; A then settles, and empty text
    // still leaves B alone.
    const readA = window.ccTTS.speak('read a.');
    if (!await until(() => pending.length >= 3, 'read A to start synthesizing')) throw new Error('no synthesis started');
    const readB = window.ccTTS.speak('read b.');
    if (!await until(() => pending.length >= 4, 'read B to start synthesizing')) throw new Error('no synthesis started');
    pending[3].resolve({ audio: new Float32Array([0.1, -0.1]), sampling_rate: 24000 });
    if (!await until(() => held.length >= 2, 'read B to play')) throw new Error('no playback started');
    pending[2].resolve({ audio: new Float32Array([0.1, -0.1]), sampling_rate: 24000 });
    await readA;
    assert(held.length === 2, 'stale read A never plays');
    const beforeEmpty = events.length;
    const pausesB = held[1].pauseCalls;
    await window.ccTTS.speak('⠋ ───');
    assert(events.length === beforeEmpty, 'after stale read A settles, empty text while B plays sends no status');
    assert(window.ccTTS.isSpeaking() === true && held[1].pauseCalls === pausesB, 'and read B is neither stopped nor marked idle');
    held[1].fire('ended');
    await readB;
    assert(events.at(-1)?.state === 'idle', 'read B reports idle itself once it has finished');
  } finally {
    currentGenerate = null;
    playImpl = null;
  }

  const logged = [];
  const realError = console.error;
  console.error = (...args) => { logged.push(args.join(' ')); };
  let threw = false;
  try {
    window.ccTTS.onStatus(() => { throw new Error('status line gone'); });
    try { await window.ccTTS.speak(''); } catch { threw = true; }
  } finally {
    console.error = realError;
    window.ccTTS.onStatus(() => {});
  }
  assert(!threw, 'a throwing status listener does not break speak()');
  assert(logged.length === 1 && /\[tts\] status listener failed on "idle": status line gone/.test(logged[0]),
    'a throwing status listener is named in the console, once');
}

// Results
// ══════════════════════════════════════════════════════════════════════════════

process.stdout.write(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
