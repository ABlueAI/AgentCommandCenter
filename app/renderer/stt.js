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
// visible, throttled progress in the Dictate status; Chromium caches it thereafter.
// ES module; exposes a small API on window.ccSTT for the classic app.js.

import { pipeline, env } from '../node_modules/@huggingface/transformers/dist/transformers.min.js';
import { configureSttEnv } from './stt-env-config.js';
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

// Throws on a wrong/incomplete distribution. An import-time throw here is CAUGHT by
// app.js's module-failure handler (audioModuleFromFailure recognizes this file's name),
// so the refusal is visible in the control strip and Logs, never a silent dead button.
configureSttEnv(env);

const loadWhisper = createWhisperLoader(pipeline);

let asr = null;         // resolved pipeline (only ever set from a RESOLVED bootstrap)
let loading = null;     // in-flight load promise
let activeDevice = '';  // backend that actually initialized ('' until proven)
let starting = false;   // waiting for the microphone and starting the recorder
let recording = null;   // active capture: stream, recorder and its chunks
let videoBusy = false;
let videoCancelled = false; // set when the Video Scout pane is closed mid-transcription
let videoOwner = null;      // the Video Scout pane whose audio is being transcribed
let busy = false;       // transcribing
let statusCb = null;
let resultCb = null;

function setStatus(state, detail) { if (statusCb) try { statusCb({ state, detail }); } catch {} }

// --- model load (lazy; webgpu -> wasm via the tested bootstrap contract) --------
// After a graphics driver reset (or any other failure inside the model) the loaded pipeline can
// keep failing until Mako restarts, so a failed run drops it: the next Dictate or Video Scout run
// loads it again. Only the pipeline that failed is dropped, never a newer one; nothing is released
// by hand, the dropped object is left to garbage collection.
function dropModel(failed) {
  if (!failed || asr !== failed) return false;
  asr = null;
  activeDevice = '';
  return true;
}

// Runs the model once; if the model itself throws, it is dropped before the error goes on.
async function runModel(model, input, options) {
  try {
    return await model(input, options);
  } catch (e) {
    if (dropModel(model)) console.error(`[stt] the speech model failed and was dropped; the next run loads it again: ${String((e && e.message) || e).slice(0, 200)}`);
    if (e && typeof e === 'object') e.modelDropped = true;
    throw e;
  }
}

async function ensureModel(reportStatus = setStatus) {
  if (asr) return asr;
  if (loading) return loading;
  loading = (async () => {
    reportStatus('loading', `first use downloads the speech model (WebGPU ${WHISPER_DOWNLOADS.webgpu}; WASM ${WHISPER_DOWNLOADS.wasm})…`);
    // createWhisperLoader: webgpu-then-wasm with a VISIBLE fallback status, throttled
    // download progress on both attempts, falsy-result-is-failure, and a combined
    // both-backends error. activeDevice is set only after a pipeline actually resolves.
    const model = await loadWhisper({
      onStatus: reportStatus,
      onSelected: (device) => { activeDevice = device; },
    });
    asr = model;
    reportStatus('loading', `model ready — Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)}`);
    return asr;
  })();
  try { return await loading; } finally { loading = null; }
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
const MODEL_DROPPED_NOTE = ' (the speech model loads again on the next try)';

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
          setStatus('error', MICROPHONE_STOPPED);
        };
      });
      recorder.start();
      recording = { stream, recorder, chunks, stopped };
    }
  } catch (e) {
    const reason = String((e && e.message) || e).slice(0, 160);
    failure = (stream ? 'could not start recording: ' : 'microphone unavailable: ') + reason;
  } finally {
    starting = false;
    if (stream && !recording) stream.getTracks().forEach((track) => track.stop());
  }
  if (failure) setStatus('error', failure);
  else setStatus('recording');
}

async function stopAndTranscribe() {
  if (!recording) return '';
  const { stream, recorder, chunks, stopped } = recording;
  recording = null;
  busy = true;
  setStatus('transcribing', 'finalizing recording…');

  let text = '';
  try {
    let timeout;
    try {
      // The recorder may already be inactive while its unsolicited stop event is queued.
      if (recorder.state === 'inactive') throw new Error(MICROPHONE_STOPPED);
      recorder.stop();
      await Promise.race([stopped, new Promise((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('the recorder did not finish stopping')), RECORDER_STOP_TIMEOUT_MS);
      })]);
    } finally {
      clearTimeout(timeout);
      recorder.onstop = null;
      recorder.ondataavailable = null;
      stream.getTracks().forEach((track) => track.stop());
    }
    const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    if (blob.size > 0) {
      const pcm = await toPcm16k(blob);
      const capture = assertUsableCapture(analyzePcm(pcm, 16000));
      const model = await ensureModel();
      const captureNote = capture.quality === 'clipping'
        ? 'capture clipping detected'
        : `capture ${capture.durationSeconds.toFixed(1)}s`;
      setStatus('transcribing', `Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)} · ${captureNote}…`);
      const out = await runModel(model, pcm, getWhisperTranscriptionOptions());
      text = ((out && out.text) || '').trim();
    } else {
      // Nothing was captured, so nothing was recognised: name the capture, not the speech.
      throw new Error('the recorder delivered no audio data; check the selected microphone and try again');
    }
    if (!text) throw new Error('No speech was recognized. Try again.');
  } catch (e) {
    // Bounded, honest failure. The bootstrap's combined error already names BOTH
    // attempted backends with their reasons; anything else is a transcription failure.
    busy = false;
    setStatus('error', describeTranscriptionError(e) + (e && e.modelDropped ? MODEL_DROPPED_NOTE : ''));
    return '';
  }
  busy = false;
  setStatus('idle');
  // The transcript text goes ONLY to the onResult consumer (app.js delivers it to the
  // locked pane). It is never logged or included in any status detail from here.
  if (text && resultCb) { try { resultCb(text); } catch {} }
  return text;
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
    onProgress(`Whisper large-v3-turbo · ${activeDevice}/${describeWhisperDtype(activeDevice)}`);
    const options = getVideoWhisperOptions(pcm.length);
    const result = await transcribeInWindows(pcm, (window) => runModel(model, window, options), () => videoCancelled);
    if (result.cancelled) return { ok: false, error: 'cancelled', detail: 'transcription stopped: the run was cancelled' };
    if (typeof result.text !== 'string') return { ok: false, error: 'failed', detail: result.reason || 'Whisper returned no text' };
    return { ok: true, text: result.text };
  } catch (e) {
    // Same bounded wording Dictate shows, so a model that fails to load says why.
    return { ok: false, error: 'failed', detail: describeTranscriptionError(e) + (e && e.modelDropped ? MODEL_DROPPED_NOTE : '') };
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
  isStarting: () => starting,
  isRecording: () => recording !== null,
  isBusy: () => busy,
  getModel: () => WHISPER_MODEL_ID,
  getBackend: () => activeDevice,
  onStatus: (cb) => { statusCb = cb; },
  onResult: (cb) => { resultCb = cb; },
};

window.dispatchEvent(new CustomEvent('cc-stt-ready'));
