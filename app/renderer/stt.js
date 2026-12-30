// Command Center — in-app Speech-to-Text (Whisper; WebGPU first, WASM fallback).
//
// Push-to-talk dictation that runs Whisper entirely in the renderer. First click starts
// recording immediately; second click stops, produces ONE finalized transcript (no
// changing partials), and app.js delivers it to the pane that was LOCKED when recording
// started (see stt-target-lock.js — never "whichever pane is focused now").
//
// Packaging (the bug this file repairs): the previous import pointed at
// ./vendor/transformers.web.min.js, which does not exist in the repo — the module died at
// import time, window.ccSTT was never assigned, and Dictate was a hollow control. That
// distribution is also the WRONG one for a raw <script type="module"> renderer (it
// contains bare imports). The official standalone browser ESM bundle below is the
// correct raw-file entry point, and @huggingface/transformers is a real, declared
// dependency (app/package.json) — nothing vendored, nothing rewritten.
//
// First use downloads the large-v3-turbo model from Hugging Face (WebGPU fp16 ~1.6 GB;
// WASM q8 ~1.1 GB) with
// visible, throttled progress in the Dictate status; Chromium caches it thereafter. Item 3f: the load
// starts when recording starts; its progress is held back only until the stop (loadReporter).
// ES module; exposes a small API on window.ccSTT for the classic app.js.

import { pipeline, env } from '../node_modules/@huggingface/transformers/dist/transformers.min.js';
import { configureSttEnv } from './stt-env-config.js';
import { createFreshBundleLoad } from './fresh-bundle.js';
import {
  createWhisperLoader,
  describeTranscriptionError,
  describeWhisperDtype,
  ownsVideoTranscription,
  pcm16leToFloat32,
  transcribeInWindows,
  getVideoWhisperOptions,
  getWhisperTranscriptionOptions,
  WHISPER_DOWNLOADS,
  WHISPER_MODEL_ID,
} from './stt-bootstrap.js';
import {
  MIC_CONSTRAINTS,
  analyzePcm,
  assertUsableCapture,
  getRecorderOptions,
} from './stt-audio-quality.js';
import { createMicMeter } from './mic-meter.js';

// Throws on a wrong/incomplete distribution. An import-time throw here is CAUGHT by
// app.js's module-failure handler (audioModuleFromFailure recognizes this file's name),
// so the refusal is visible in the control strip and Logs, never a silent dead button.
configureSttEnv(env);

// Issue #1112: a graphics card whose first session fails leaves the bundle unable to load anything,
// so the processor (WASM) load then runs on a new copy of it (fresh-bundle.js).
// Whisper's files arrive side by side, and a session starts only once one is here, so a copy that has
// reported a finished model file may be stuck; one whose downloads all failed is not.
const gotModelFile = new WeakSet();
const loadWhisper = createWhisperLoader(createFreshBundleLoad({
  name: 'dictation',
  maybeStuck: (bundle) => gotModelFile.has(bundle),
  first: { pipeline },
  importAgain: async (n) => {
    const again = await import(`../node_modules/@huggingface/transformers/dist/transformers.min.js?again=${n}`);
    configureSttEnv(again.env);
    return again;
  },
  load: (bundle, task, model, options) => bundle.pipeline(task, model, { ...options, progress_callback: (event) => {
    if (event && event.status === 'done' && /\.onnx$/.test(event.file)) gotModelFile.add(bundle);
    options.progress_callback(event);
  } }),
}));

let asr = null;         // resolved pipeline (only ever set from a RESOLVED bootstrap)
let loading = null;     // in-flight load promise
let activeDevice = '';  // backend that actually initialized ('' until proven)
let starting = false;   // waiting for the microphone and starting the recorder
let recording = null;   // active capture: stream, recorder and its chunks
let videoBusy = false;
let videoCancelled = false; // set when the Video Scout pane is closed mid-transcription
let videoOwner = null;      // the Video Scout pane whose audio is being transcribed
let busy = false;       // transcribing
// Item 3f: the last recording whose transcription failed (16 kHz mono Float32 PCM), kept ONLY in
// this renderer's memory so "Try again" can transcribe it once the speech model loads. It is never
// written to disk, logged or sent anywhere but the local Whisper pipeline, and is dropped when a
// new recording starts or the retry succeeds.
let lastCapture = null;
let warmFailure = '';
// Said on every failure that keeps a recording (stt.js status detail and app.js's notice).
const KEPT_NOTE = 'The recording is kept in memory: press Try again on the Terminals tab of the control room once the problem is fixed.';   // why the load started at recording time failed (shown if stop fails too)
let statusCb = null;
let resultCb = null;

// `kept` is true only on the failure that has just kept a recording for Try again (item 3f).
// `log` is true on a status that isn't an error but must still reach Logs (Codex's finding on bd6dfaa).
// Any status but 'recording' ends the brain tab's mic meter (S18), so no path can leave it saying "on".
// A level that can't be read goes to the Dictate status and Logs; the recording goes on.
const noMicLevel = (reason) => setStatus('recording', `the mic level can't be shown: ${reason}`, false, true);
const micMeter = createMicMeter({ onLost: noMicLevel, onError: (reason) => console.error(`[stt] the mic meter: ${reason}`) });
function setStatus(state, detail, kept = false, log = false) { if (state !== 'recording') micMeter.stop(); if (statusCb) try { statusCb({ state, detail, kept, log }); } catch {} }

// --- model load (lazy; webgpu -> wasm via the tested bootstrap contract) --------
// Item 3f: where the running load reports to. The load started at recording time reports nowhere
// (the recording status stays on screen); a later caller that joins it (the stop, Try again,
// Video Scout) takes its progress and its WebGPU-to-WASM fallback notice from then on.
let loadReporter = () => {};
// Codex's finding on 33c46a7: the load started at recording time reports nowhere, so its WebGPU-to-
// WASM fallback notice is kept here and said by the next caller (the stop, Try again, Video Scout),
// even when that load had already finished. Never dropped silently.
let heldLoadNotice = '';
const warmReporter = (state, detail) => {
  if (state === 'loading' && / unavailable — using /.test(detail || '')) heldLoadNotice = detail;
};
function takeHeldLoadNotice() { const n = heldLoadNotice; heldLoadNotice = ''; return n; }
async function ensureModel(reportStatus = setStatus) {
  if (reportStatus !== warmReporter && heldLoadNotice) reportStatus('loading', heldLoadNotice);
  if (asr) return asr;
  loadReporter = reportStatus;
  if (loading) return loading;
  const report = (...args) => loadReporter(...args);
  loading = (async () => {
    report('loading', `first use downloads the speech model (WebGPU ${WHISPER_DOWNLOADS.webgpu}; WASM ${WHISPER_DOWNLOADS.wasm})…`);
    // createWhisperLoader: webgpu-then-wasm with a VISIBLE fallback status, throttled
    // download progress on both attempts, falsy-result-is-failure, and a combined
    // both-backends error. activeDevice is set only after a pipeline actually resolves.
    const model = await loadWhisper({
      onStatus: report,
      onSelected: (device) => { activeDevice = device; },
    });
    asr = model;
    report('loading', `model ready — Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)}`);
    return asr;
  })();
  try { return await loading; } finally { loading = null; }
}

// Item 3f: start loading the speech model as soon as recording starts, so the words are not
// waiting on a 1 GB first download (or a failed one) when Blue stops speaking. Its progress is
// not shown while recording (the recording status stays on screen). If the load is still running at
// the stop, the stop joins it and reports its progress and its failure; if it already failed, the
// stop loads again and reports this reason with its own, so it is never dropped.
function warmModel() {
  if (asr || loading) return;
  warmFailure = '';
  heldLoadNotice = '';
  ensureModel(warmReporter).catch((e) => { warmFailure = describeTranscriptionError(e); heldLoadNotice = ''; });
}

// --- audio helpers ------------------------------------------------------------
// Whisper wants 16 kHz mono Float32. Decode the recorded clip and resample.
async function toPcm16k(blob) {
  const buf = await blob.arrayBuffer();
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await ac.decodeAudioData(buf);
  } catch (decodeError) {
    try {
      await ac.close();
    } catch (closeError) {
      const decodeReason = String(decodeError?.message || decodeError).slice(0, 125);
      const closeReason = String(closeError?.message || closeError).slice(0, 125);
      throw new Error(`${decodeReason}; audio context close failed: ${closeReason}`, { cause: decodeError });
    }
    throw decodeError;
  }
  await ac.close();
  const frames = Math.max(1, Math.ceil(decoded.duration * 16000));
  const off = new OfflineAudioContext(1, frames, 16000);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0);
}

// --- record / transcribe ------------------------------------------------------
const VIDEO_BUSY_STATUS = 'Whisper is transcribing a Video Scout clip. Try again when it finishes.';
const MICROPHONE_STOPPED = 'the microphone stopped before dictation ended';
const RECORDER_STOP_TIMEOUT_MS = 5_000;

async function start() {
  if (starting || recording || busy) return;
  if (videoBusy) {
    setStatus('error', VIDEO_BUSY_STATUS);
    return;
  }
  starting = true;
  setStatus('starting', 'requesting the microphone…');

  let stream;
  let failure;
  try {
    stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    if (videoBusy) {
      failure = VIDEO_BUSY_STATUS;
    } else {
      const chunks = [];
      const recorder = new MediaRecorder(stream, getRecorderOptions(MediaRecorder));
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise((resolve) => {
        recorder.onstop = () => {
          resolve();
          // An explicit stop takes ownership (and releases the tracks in its finally).
          if (recording?.recorder !== recorder) return;
          recording = null;
          stream.getTracks().forEach((track) => track.stop());
          void keepAfterMicStopped(chunks, recorder.mimeType);
        };
      });
      recorder.start();
      recording = { stream, recorder, chunks, stopped };
      lastCapture = null;
      warmFailure = '';
      warmModel();
    }
  } catch (e) {
    const reason = String((e && e.message) || e).slice(0, 160);
    failure = (stream ? 'could not start recording: ' : 'microphone unavailable: ') + reason;
  } finally {
    starting = false;
    if (stream && !recording) stream.getTracks().forEach((track) => track.stop());
  }
  if (failure) { setStatus('error', failure); return; }
  const noLevel = micMeter.start(stream);
  if (noLevel) noMicLevel(noLevel);
  else setStatus('recording');
}

async function stopAndTranscribe() {
  if (!recording) return '';
  const { stream, recorder, chunks, stopped } = recording;
  recording = null;
  busy = true;
  setStatus('transcribing', 'finalizing recording…');

  let text = '';
  // The recorder may already be inactive (the microphone dropped out) while its last data and its
  // stop event are queued: they are waited for, and the words kept like any dropped recording's.
  const micStopped = recorder.state === 'inactive';
  try {
    let timeout;
    try {
      if (!micStopped) recorder.stop();
      await Promise.race([stopped, new Promise((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('the recorder did not finish stopping')), RECORDER_STOP_TIMEOUT_MS);
      })]);
    } finally {
      clearTimeout(timeout);
      recorder.onstop = null;
      recorder.ondataavailable = null;
      stream.getTracks().forEach((track) => track.stop());
    }
    if (micStopped) return await keepAfterMicStopped(chunks, recorder.mimeType);
    const { pcm, capture } = await decodeCapture(chunks, recorder.mimeType);
    const captureNote = capture.quality === 'clipping'
      ? 'capture clipping detected'
      : `capture ${capture.durationSeconds.toFixed(1)}s`;
    // Item 3f: from here a failure is the model's, not the capture's, so the recording is kept.
    lastCapture = pcm;
    text = await transcribePcm(pcm, captureNote);
    if (!text) throw new Error('No speech was recognized. Try again.');
  } catch (e) {
    return failTranscription(e);
  }
  return finishTranscription(text) ? text : '';
}

// The recorded chunks as usable PCM, or a throw that names what is wrong with the capture.
async function decodeCapture(chunks, mimeType) {
  const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
  // Nothing was captured, so nothing was recognised: name the capture, not the speech.
  if (!(blob.size > 0)) throw new Error('the recorder delivered no audio data; check the selected microphone and try again');
  const pcm = await toPcm16k(blob);
  return { pcm, capture: assertUsableCapture(analyzePcm(pcm, 16000)) };
}

// The microphone dropped out mid-dictation (unplugged, a flat headset battery): what it heard until
// then is kept for Try again. Never typed by itself, since the words end where the microphone did.
async function keepAfterMicStopped(chunks, mimeType) {
  busy = true;
  setStatus('transcribing', `${MICROPHONE_STOPPED}; keeping what it heard…`);
  let kept = '';
  let lost = '';
  try {
    const { pcm, capture } = await decodeCapture(chunks, mimeType);
    lastCapture = pcm;
    kept = `The ${Math.max(1, Math.round(capture.durationSeconds))} s it heard is kept in memory: press Try again in the control room to type it.`;
  } catch (e) {
    lost = `Nothing could be kept: ${String((e && e.message) || e).slice(0, 300)}`;
  }
  busy = false;
  setStatus('error', `${MICROPHONE_STOPPED}. ${kept || lost}`, kept !== '');
  return '';
}

// Load the model (or wait for the load started at recording time) and transcribe one capture.
async function transcribePcm(pcm, captureNote) {
  if (loading) setStatus('transcribing', 'waiting for the speech model to finish loading…');
  const model = await ensureModel();
  // The early load's fallback notice stays on screen for the whole transcription.
  const fallback = takeHeldLoadNotice();
  // Codex's finding on bd6dfaa: the load started at recording time failed, but the load at the
  // stop worked. That first failure is still said, on screen for the whole transcription and in
  // Logs, never cleared silently.
  const earlyFailure = warmFailure;
  warmFailure = '';
  const early = earlyFailure ? ` · loading the model when recording started failed (${earlyFailure}); it loaded at the stop` : '';
  if (earlyFailure) setStatus('loading', `loading the model when recording started failed: ${earlyFailure}; it loaded again at the stop`, false, true);
  setStatus('transcribing', `Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)} · ${captureNote}${fallback ? ` · ${fallback.replace(/…$/, '')}` : ''}${early}…`);
  const out = await model(pcm, getWhisperTranscriptionOptions());
  return ((out && out.text) || '').trim();
}

function failTranscription(e) {
  // Bounded, honest failure. The bootstrap's combined error already names BOTH
  // attempted backends with their reasons; anything else is a transcription failure.
  busy = false;
  // "No speech was recognized" would repeat on a retry, so only a model failure keeps it.
  if (e && e.message === 'No speech was recognized. Try again.') lastCapture = null;
  let detail = describeTranscriptionError(e);
  if (warmFailure && !detail.includes(warmFailure)) detail += ` (Loading the model when recording started also failed: ${warmFailure})`;
  if (lastCapture) detail += ` ${KEPT_NOTE}`;
  warmFailure = '';
  setStatus('error', detail, lastCapture !== null);
  return '';
}

// The transcript text goes ONLY to the onResult consumer (app.js delivers it to the locked pane
// and returns true only when the words reached a pane). It is never logged or included in any
// status detail from here. Item 3f (Mako main's look at a4e66b0): the kept recording is dropped
// only after delivery; a refused delivery (the pane closed meanwhile) keeps it for Try again,
// which then delivers to the pane in focus. Returns whether the words were delivered.
const DELIVERY_REFUSED = 'The words could not be typed: the place they were for is no longer open.';
function finishTranscription(text) {
  busy = false;
  warmFailure = '';
  let delivered = false;
  if (text && resultCb) {
    try { delivered = resultCb(text) === true; } catch (e) {
      setStatus('error', `${DELIVERY_REFUSED} ${describeUnexpectedFailure(e)} ${KEPT_NOTE}`, true);
      return false;
    }
  }
  if (!delivered) {
    setStatus('error', `${DELIVERY_REFUSED} ${KEPT_NOTE}`, true);
    return false;
  }
  lastCapture = null;
  setStatus('idle');
  return true;
}

// Item 3f: transcribe the kept recording again (the "Try again" button). Refuses while anything
// else uses the microphone or Whisper; the result goes to the same onResult consumer.
async function retryLast() {
  if (!lastCapture) return { ok: false, reason: 'no recording is kept' };
  if (starting || recording || busy) return { ok: false, reason: 'dictation is busy' };
  if (videoBusy) { setStatus('error', VIDEO_BUSY_STATUS); return { ok: false, reason: 'video' }; }
  busy = true;
  setStatus('transcribing', 'trying the kept recording again…');
  let text = '';
  try {
    text = await transcribePcm(lastCapture, 'kept recording');
    if (!text) throw new Error('No speech was recognized. Try again.');
  } catch (e) {
    failTranscription(e);
    return { ok: false, reason: 'failed' };
  }
  if (!finishTranscription(text)) return { ok: false, reason: 'not delivered' };
  return { ok: true };
}

// Once recording starts, the next press stops, transcribes and emits the text.
async function toggle() {
  if (recording) return stopAndTranscribe();
  return start();
}

// Video Scout supplies PCM decoded by FFmpeg. It shares the same downloaded Whisper
// model as Dictate, without opening the microphone or posting to its locked target pane.
async function transcribeVideoPcm(bytes, onProgress, owner = null) {
  if (videoBusy || recording || busy) return { ok: false, error: 'busy' };
  const pcm = pcm16leToFloat32(bytes);
  if (!pcm) return { ok: false, error: 'failed', detail: 'the audio was not whole 16-bit samples' };
  videoBusy = true;
  videoCancelled = false;
  videoOwner = owner;
  try {
    const model = await ensureModel((_state, detail) => onProgress(detail));
    const fallback = takeHeldLoadNotice(); // already said through onProgress by ensureModel
    onProgress(`Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)}${fallback ? ` · ${fallback.replace(/…$/, '')}` : ''}`);
    const options = getVideoWhisperOptions(pcm.length);
    const result = await transcribeInWindows(pcm, (window) => model(window, options), () => videoCancelled);
    if (result.cancelled) return { ok: false, error: 'cancelled', detail: 'transcription stopped: the run was cancelled' };
    if (typeof result.text !== 'string') return { ok: false, error: 'failed', detail: result.reason || 'Whisper returned no text' };
    return { ok: true, text: result.text };
  } catch (e) {
    // Same bounded wording Dictate shows, so a model that fails to load says why.
    return { ok: false, error: 'failed', detail: describeTranscriptionError(e) };
  } finally {
    videoBusy = false;
    videoOwner = null;
  }
}

// Only the pane that owns the running transcription can cancel it (review of ebb0988): closing
// another Video Scout pane must not stop someone else's run.
function cancelVideoTranscription(owner) {
  if (ownsVideoTranscription(videoBusy, videoOwner, owner)) videoCancelled = true;
}

// The bounded reason app.js shows when a Dictate click fails in a way start() and
// stopAndTranscribe() don't already report (an unexpected throw or rejection). Like the other
// reasons this module writes, it is the error's message cut to 160 characters, never the transcript.
function describeUnexpectedFailure(e) {
  return 'Dictation could not complete: ' + String((e && e.message) || e).slice(0, 160);
}

window.ccSTT = {
  describeUnexpectedFailure,
  transcribeVideoPcm,
  cancelVideoTranscription,
  toggle,
  retryLast,
  hasRetry: () => lastCapture !== null,
  isStarting: () => starting,
  isRecording: () => recording !== null,
  isBusy: () => busy,
  getModel: () => WHISPER_MODEL_ID,
  getBackend: () => activeDevice,
  onStatus: (cb) => { statusCb = cb; },
  onResult: (cb) => { resultCb = cb; },
};

window.dispatchEvent(new CustomEvent('cc-stt-ready'));
