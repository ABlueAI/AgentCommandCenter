// Command Center — in-app Text-to-Speech (Kokoro, WebGPU).
//
// Runs the 82M Kokoro TTS model entirely in the renderer on the GPU via WebGPU
// (fp32, with a q8 WASM/CPU fallback). The selected model files download once from
// Hugging Face and are cached by Chromium. The ONNX Runtime JavaScript ships in
// vendor/kokoro.web.js, and its WASM binaries load from the installed onnxruntime-web
// package (speech-runtime-paths.js), never from a CDN.
//
// This is an ES module; it exposes a small API on window.ccTTS for the classic
// app.js to call. Nothing here speaks automatically — the UI drives it.

import { KokoroTTS, env as kokoroEnv } from './vendor/kokoro.web.js';
import { configureTtsRuntime } from './speech-runtime-paths.js';
import { bootstrapModel } from './tts-bootstrap.js';
import { getKokoroLoadOptions, getKokoroModelLoadOptions } from './tts-device-config.js';
import { validateKokoroAudio } from './tts-audio-contract.js';
import { encodeWavBytes } from './wav-encode.js';
import { createPlaybackQueue } from './tts-playback-queue.js';
import { cleanText, chunksOf } from './tts-text.js';

// --- runtime config -----------------------------------------------------------
// The model is fetched from Hugging Face on first run and cached by the browser
// thereafter. The ONNX-runtime WASM loads from the installed onnxruntime-web package
// (#274): the model loader sets the bundle's wasmPaths to it before each load
// (configureTtsRuntime), replacing transformers.js's jsDelivr default.
//
// Only wasmPaths is set, and never at import time: the tracked vendor/kokoro.web.js
// bundle exports a minimal `env` shim (only a `wasmPaths` getter/setter) rather than
// the full transformers.js Env class. Earlier code assumed `env.backends.onnx.wasm.numThreads`
// existed on that shim; it doesn't, so the assignment threw at module top-level and
// took window.ccTTS down with it before it was ever assigned. Not setting numThreads
// is also not a functional loss — the bundle already defaults it to 1 outside
// crossOriginIsolated contexts, which this app's file:// origin always is.

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

// Curated voices (Kokoro v1.0). Warm deep males first — the requested narrator feel.
const VOICES = [
  { id: 'am_michael', label: 'Michael — warm US male' },
  { id: 'am_onyx',    label: 'Onyx — deep US male' },
  { id: 'am_fenrir',  label: 'Fenrir — deep US male' },
  { id: 'am_eric',    label: 'Eric — US male' },
  { id: 'am_adam',    label: 'Adam — US male' },
  { id: 'bm_george',  label: 'George — deep UK male' },
  { id: 'bm_lewis',   label: 'Lewis — UK male' },
  { id: 'bm_daniel',  label: 'Daniel — UK male' },
  { id: 'af_heart',   label: 'Heart — US female' },
  { id: 'bf_emma',    label: 'Emma — UK female' },
];

let tts = null;        // loaded model
let loading = null;    // in-flight load promise
let voice = 'am_michael';
let speed = 1.0;
let speaking = false;
let requestId = 0;     // monotonic cancellation token; only latest may enqueue
let liveRequest = 0;   // the request still loading, synthesizing or playing (0: none; #858)
let statusCb = null;
let activeDevice = '';

// --- status -------------------------------------------------------------------
// A listener that throws (the status line, the Stop button, the shark's Speaking state) is named in
// the console, so the broken control shows up in DevTools; speech itself goes on (#858).
function setStatus(state, detail) {
  if (!statusCb) return;
  try { statusCb({ state, detail }); }
  catch (e) { console.error(`[tts] status listener failed on "${state}": ${(e && e.message) || e}`); }
}

// --- text cleaning and sentence chunks: tts-text.js (pure, tested on its own) ---

// --- model load (lazy; webgpu with wasm fallback) -----------------------------
// After a graphics driver reset (or any other failure inside the model) the loaded model can keep
// failing until Mako restarts, so a synthesis failure drops it: the next read loads it again.
// Only the model that failed is dropped, never a newer one another read already loaded.
// A dropped model's ONNX sessions hold native memory that garbage collection never frees (the
// vendored bundle keeps them in a module-level map), so it is disposed through its own
// `model.dispose()`, but only once every read still using it has ended (Codex's P2 on 0c005e9):
// a stopped read's generation can still be in flight when a newer read drops it, and a live read
// keeps its model between chunks, so a read holds its model from the moment it takes it
// (takeModel) until it ends (letGo), not only while one generation runs (review run 2).
// Issue #1079: dropping the model is not enough after a driver reset on the graphics card. The
// vendored ONNX Runtime sets up its WebGPU backend once per window and keeps it
// (`if(t.initialized)return t.backend` in vendor/kokoro.web.js, with no handler for a lost device), so
// a fresh load would most likely reuse the lost device and fail the same way. Once a model that ran
// on WebGPU fails, every later load in this window uses WASM only (slower, on the processor), says
// so, and the graphics card is tried again only after Mako restarts.
let gpuFailed = false;
const runsInFlight = new Map(); // model -> reads still using it
const droppedModels = new WeakSet();

function releaseModel(model) {
  droppedModels.delete(model);
  if (model === tts) return; // loaded again meanwhile: it is the live model, never disposed
  const inner = model && model.model;
  if (!inner || typeof inner.dispose !== 'function') {
    console.error('[tts] the dropped voice model has no dispose(); its memory is left to garbage collection');
    return;
  }
  Promise.resolve().then(() => inner.dispose()).catch((e) => {
    console.error(`[tts] releasing the dropped voice model failed: ${String((e && e.message) || e).slice(0, 200)}`);
  });
}

function letGo(model) {
  const left = runsInFlight.get(model) - 1;
  if (left > 0) runsInFlight.set(model, left);
  else {
    runsInFlight.delete(model);
    if (droppedModels.has(model)) releaseModel(model);
  }
}

// The live model, held for this read. The hold is taken in the same step that checks the model is
// still the live one, so a model dropped (and perhaps disposed) while ensureModel's answer was on
// its way is never used: the read loads the next one instead.
async function takeModel() {
  for (let tries = 0; tries < 3; tries++) {
    const model = await ensureModel();
    if (model && model === tts) {
      runsInFlight.set(model, (runsInFlight.get(model) || 0) + 1);
      return model;
    }
  }
  throw new Error('the voice model was dropped again while it loaded');
}

function dropModel(failed) {
  if (!failed || tts !== failed) return false;
  if (activeDevice === 'webgpu') gpuFailed = true; // #1079: later loads in this window use WASM only
  tts = null;
  activeDevice = '';
  droppedModels.add(failed);
  if (!runsInFlight.has(failed)) releaseModel(failed);
  return true;
}

async function ensureModel() {
  if (tts) return tts;
  if (loading) return loading;
  loading = (async () => {
    const wasmOnly = gpuFailed;
    setStatus('loading', wasmOnly
      ? 'the graphics card failed on an earlier read, so the voice model loads on WASM (slower) until Mako restarts; first run downloads ~92MB…'
      : 'first run downloads the voice model (WebGPU ~326MB; WASM ~92MB)…');
    tts = await bootstrapModel(
      (device) => {
        configureTtsRuntime(kokoroEnv);
        return KokoroTTS.from_pretrained(MODEL_ID, getKokoroModelLoadOptions(device));
      },
      { onStatus: setStatus, onSelected: (device) => { activeDevice = device; }, ...(wasmOnly ? { devices: ['wasm'] } : {}) },
    );
    const options = getKokoroLoadOptions(activeDevice);
    setStatus('ready', `English · ${activeDevice}/${options.dtype}`);
    return tts;
  })();
  try { return await loading; } finally { loading = null; }
}

// --- Fast Clear playback (pitch-preserving media elements) ---------------------
// Kokoro ALWAYS synthesizes at natural speed 1.0 for full articulation; the selected
// speed is applied as HTMLAudioElement.playbackRate with preservesPitch, so 2x is
// Chromium's native pitch-preserving time compression instead of the model tripping
// over compressed phoneme timing (the Fast Clear defect). Each speak() request owns
// one sequential queue (tts-playback-queue.js); PCM is wrapped as an in-memory WAV
// blob (wav-encode.js). Probed on Electron 42.5.0: unprefixed preservesPitch is
// supported and a click-then-synthesis-delayed play() resolves.
let activeQueue = null;

function disposeActiveQueue() {
  if (activeQueue) {
    activeQueue.stop(); // pauses the live element, revokes every outstanding blob URL
    activeQueue = null;
  }
}

function makeQueue(mine) {
  return createPlaybackQueue({
    createAudio: (url) => new Audio(url),
    createObjectUrl: (bytes) => URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' })),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    // Listening speed, read when each chunk STARTS (a mid-speech change applies from
    // the next chunk) — never a synthesis input.
    getPlaybackRate: () => speed,
    onError: (reason) => {
      // The queue's single failure path; only the owning (latest) request may show it,
      // and nothing later overwrites it with idle (see the outcome check in speakText()).
      if (mine === requestId) { speaking = false; setStatus('error', 'speech playback failed: ' + reason); }
    },
  });
}

// --- speak / stop -------------------------------------------------------------
async function speak(rawText) {
  const text = cleanText(rawText);
  // Text that cleans to nothing (only box-drawing or spinner characters) says "nothing to speak"
  // only when nothing is reading: a read still loading, synthesizing or playing keeps going and
  // keeps its status, so the status line, Stop and the shark never say idle while the voice plays (#858).
  if (!text) { if (liveRequest === 0) setStatus('idle', 'nothing to speak'); return; }
  const mine = ++requestId;
  liveRequest = mine;
  try { await speakText(text, mine); }
  finally { if (liveRequest === mine) liveRequest = 0; }
}

async function speakText(text, mine) {
  disposeActiveQueue(); // latest request wins: silence and settle the old queue now
  speaking = false;
  let model;
  try {
    model = await takeModel();
  } catch (e) {
    if (mine === requestId) setStatus('error', 'could not load the voice model: ' + (e && e.message));
    return;
  }
  try { await speakOn(model, text, mine); }
  finally { letGo(model); }
}

async function speakOn(model, text, mine) {
  if (mine !== requestId) return;
  const options = getKokoroLoadOptions(activeDevice);
  setStatus('synthesizing', `English · ${voice} · ${activeDevice}/${options.dtype}`);
  const queue = makeQueue(mine);
  activeQueue = queue;

  // Synthesize sentence-by-sentence so audio starts quickly and stays ahead of playback.
  // `model` is this read's own model: a failure drops it (dropModel), and a later read may load a
  // new one, so this loop never reaches for the shared `tts` again.
  try {
    let firstAudio = true;
    for (const chunk of chunksOf(text)) {
      if (mine !== requestId) return;
      // ALWAYS natural synthesis speed: fully articulated speech; the user's speed is
      // playback-rate only (the Fast Clear invariant).
      let audio;
      try {
        const a = await model.generate(chunk, { voice, speed: 1.0 });
        if (mine !== requestId) return; // stale generation can never enqueue
        audio = validateKokoroAudio(a);
      } catch (e) {
        // The model failed (it threw, or gave audio that isn't audio): drop it, even if this read
        // is stale, so the next read loads it again instead of failing the same way.
        if (dropModel(model)) console.error(`[tts] the voice model failed and was dropped; the next read loads it again: ${String((e && e.message) || e).slice(0, 200)}`);
        if (e && typeof e === 'object') e.modelDropped = true;
        throw e;
      }
      queue.enqueue(encodeWavBytes(audio.samples, audio.sampleRate));
      if (firstAudio) {
        firstAudio = false;
        speaking = true;
        setStatus('speaking', `English · ${voice} · ${activeDevice}/${options.dtype}`);
      }
    }
  } catch (e) {
    if (mine !== requestId) return;
    disposeActiveQueue();
    speaking = false;
    setStatus('error', 'speech failed: ' + (e && e.message) + (e && e.modelDropped ? (gpuFailed ? ' (the voice model loads again on the next read, on WASM until Mako restarts, because the graphics card failed)' : ' (the voice model loads again on the next read)') : ''));
    return;
  }
  queue.end();
  const outcome = await queue.done; // resolves once: completed | stopped | failed
  if (mine !== requestId) return;   // a newer request owns the status line now
  speaking = false;
  // idle ONLY after a successful drain — a failure stays visible (onError set it),
  // and stop() already reported idle itself.
  if (outcome === 'completed') setStatus('idle');
}

function stop() {
  requestId++;
  liveRequest = 0;
  speaking = false;
  disposeActiveQueue(); // immediately pauses the active element and clears the queue
  setStatus('idle');
}

// --- public API (consumed by app.js) ------------------------------------------
window.ccTTS = {
  speak,
  stop,
  cleanText,
  voices: VOICES,
  setVoice: (v) => { if (v) voice = v; },
  getVoice: () => voice,
  setSpeed: (s) => { speed = Math.min(2, Math.max(0.5, Number(s) || 1)); },
  getSpeed: () => speed,
  getBackend: () => activeDevice,
  isSpeaking: () => speaking,
  onStatus: (cb) => { statusCb = cb; },
};

// Let the classic app.js know the API is available (module scripts run after app.js).
window.dispatchEvent(new CustomEvent('cc-tts-ready'));
