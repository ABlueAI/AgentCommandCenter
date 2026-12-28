// Whisper bootstrap contract — device options, truthful download sizes, throttled
// progress reporting, and the webgpu→wasm loader — pulled out of stt.js so every piece is
// unit-testable without a browser, a real model download, or a microphone. stt.js supplies
// the real `pipeline` function; tests supply stubs. The device-fallback loop itself is
// REUSED from tts-bootstrap.js (bootstrapModel): same visible-fallback, falsy-is-failure,
// name-every-failed-device semantics the TTS repair already proved.

import { bootstrapModel } from './tts-bootstrap.js';
import { sliceWhole } from './slice-whole.js';

export const WHISPER_MODEL_ID = 'onnx-community/whisper-large-v3-turbo';
// Supply the verified Hugging Face commit here. Null retains the current Hub default.
export const WHISPER_MODEL_REVISION = null;

// Truthful approximate FIRST-USE download sizes for whisper-large-v3-turbo at these dtypes.
// Shown in the UI before/while downloading; Chromium caches afterwards.
export const WHISPER_DOWNLOADS = { webgpu: '~1.6 GB', wasm: '~1.1 GB' };

// Whisper model settings per browser backend. WebGPU runs the encoder and merged decoder
// in fp16; the WASM/CPU fallback uses q8 end-to-end for a smaller download
// and workable CPU speed. Pure, so the contract is directly assertable.
export function getWhisperLoadOptions(device) {
  if (device === 'webgpu') return { device: 'webgpu', dtype: { encoder_model: 'fp16', decoder_model_merged: 'fp16' } };
  if (device === 'wasm') return { device: 'wasm', dtype: 'q8' };
  throw new Error(`Unsupported Whisper device: ${device}`);
}

export function describeWhisperDtype(device) {
  const { dtype } = getWhisperLoadOptions(device);
  return typeof dtype === 'string' ? dtype : `${dtype.encoder_model}+${dtype.decoder_model_merged}`;
}

export function getWhisperTranscriptionOptions() {
  return {
    language: 'english',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: false,
    do_sample: false,
    num_beams: 3,
  };
}

// Video Scout's options: any language, and for audio longer than one window, segment timestamps,
// which Whisper predicts as tokens with any export. Word timestamps ('word') would need the
// decoder's cross-attention outputs, which only the separate _timestamped exports provide.
export function getVideoWhisperOptions(sampleCount) {
  const options = getWhisperTranscriptionOptions();
  delete options.language; // The source video can be in a different language.
  if (sampleCount > VIDEO_WINDOW_SAMPLES) options.return_timestamps = true;
  return options;
}

// S54 Video Scout: FFmpeg's 16-bit little-endian mono PCM -> the Float32 samples Whisper takes.
// Refuses an empty or odd-length buffer rather than guessing at the last byte.
export function pcm16leToFloat32(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length % 2 !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pcm = new Float32Array(bytes.length / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true) / 32768;
  return pcm;
}

// Give Whisper context on both sides of each boundary while keeping each inference at most two
// minutes long. Each window owns the part of the audio no other window has; a segment belongs to
// the window whose owned part contains its midpoint. Where a segment crosses a boundary, the two
// windows may cut the same speech into different segments, so the boundary is reconciled by text:
// the segments overlapping each side's owned part are joined, dropping the longest run of words
// that the earlier side ends with and the later side starts with. If their words don't agree, the
// midpoint split stands. A refusal says why ({ text: null, reason }), so Blue isn't told "no text"
// when Whisper's timings were the problem.
const WHISPER_SAMPLE_RATE = 16000;
export const VIDEO_WINDOW_SAMPLES = WHISPER_SAMPLE_RATE * 120;
const VIDEO_CONTEXT_SAMPLES = WHISPER_SAMPLE_RATE * 5;

const splitWords = (text) => text.split(/\s+/).filter(Boolean);
const wordKey = (word) => word.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

// The longest k (at most maxK) such that left's last k words equal right's first k, compared
// without case or punctuation; 0 if none.
function repeatedWords(left, right, maxK) {
  for (let k = Math.min(maxK, left.length, right.length); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k && same; i++) {
      const a = wordKey(left[left.length - k + i]);
      same = a !== '' && a === wordKey(right[i]);
    }
    if (same) return k;
  }
  return 0;
}

// Join the windows' segments. Each window: { segs: [{ text, from, to }] in samples, own: [a, b) }.
function joinWindows(windows) {
  const out = [];
  // For window i: where its segments start (index and words to skip) and where they stop.
  const left = windows.map((w) => ({ seg: w.segs.findIndex((g) => (g.from + g.to) / 2 >= w.own[0]), skip: 0 }));
  const right = windows.map((w) => {
    let n = 0;
    while (n < w.segs.length && (w.segs[n].from + w.segs[n].to) / 2 < w.own[1]) n++;
    return n;
  });
  for (let i = 1; i < windows.length; i++) {
    const p = windows[i - 1];
    const c = windows[i];
    const b = c.own[0];
    const pWide = p.segs.filter((g) => g.from < b);
    const cFrom = c.segs.findIndex((g) => g.to > b);
    const cWide = cFrom < 0 ? [] : c.segs.slice(cFrom);
    const crosses = (pWide.length && pWide[pWide.length - 1].to > b) || (cWide.length && cWide[0].from < b);
    if (!crosses) continue;
    const pWords = pWide.flatMap((g) => splitWords(g.text));
    const cWords = cWide.flatMap((g) => splitWords(g.text));
    const maxK = Math.min(
      p.segs.filter((g) => g.to > c.start && g.from < b).reduce((n, g) => n + splitWords(g.text).length, 0),
      c.segs.filter((g) => g.from < p.end && g.to > b).reduce((n, g) => n + splitWords(g.text).length, 0));
    const k = repeatedWords(pWords, cWords, maxK);
    if (k > 0) {
      right[i - 1] = pWide.length;
      left[i] = { seg: cFrom, skip: k };
    }
  }
  windows.forEach((w, i) => {
    if (left[i].seg < 0) return;
    const words = w.segs.slice(left[i].seg, Math.max(left[i].seg, right[i])).flatMap((g) => splitWords(g.text));
    out.push(...words.slice(left[i].skip));
  });
  return out.join(' ');
}

export async function transcribeInWindows(pcm, runWindow, isCancelled,
  windowSamples = VIDEO_WINDOW_SAMPLES, contextSamples = VIDEO_CONTEXT_SAMPLES) {
  const step = windowSamples - 2 * contextSamples;
  if (step <= 0) throw new RangeError('Whisper window context must fit within the window.');
  const windows = [];
  for (let start = 0; start < pcm.length; start += step) {
    if (isCancelled()) return { cancelled: true };
    const end = Math.min(start + windowSamples, pcm.length);
    const result = await runWindow(pcm.subarray(start, end));
    if (isCancelled()) return { cancelled: true };
    if (start === 0 && end === pcm.length) {
      return typeof result?.text === 'string' ? { text: result.text.trim() } : { text: null, reason: 'Whisper returned no text' };
    }
    const where = `window ${Math.floor(start / step) + 1} (from ${Math.round(start / WHISPER_SAMPLE_RATE)} s)`;
    if (typeof result?.text !== 'string') return { text: null, reason: `Whisper returned no text for ${where}` };
    if (!Array.isArray(result.chunks) || (result.text.trim() && !result.chunks.length)) {
      return { text: null, reason: `Whisper gave no timestamps for ${where}` };
    }

    const own = [start === 0 ? start : start + contextSamples, end === pcm.length ? end : end - contextSamples];
    const segs = [];
    for (const piece of result.chunks) {
      const [from, rawTo] = Array.isArray(piece?.timestamp) ? piece.timestamp : [];
      // Whisper may leave the last segment's end open (null) when speech runs to the window's end.
      const to = rawTo === null ? (end - start) / WHISPER_SAMPLE_RATE : rawTo;
      if (typeof piece?.text !== 'string' || !Number.isFinite(from) || !Number.isFinite(to) ||
          from < 0 || to < from) return { text: null, reason: `Whisper gave an invalid timestamp for ${where}` };
      if (!piece.text.trim()) continue;
      segs.push({ text: piece.text.trim(), from: start + Math.round(from * WHISPER_SAMPLE_RATE), to: start + Math.round(to * WHISPER_SAMPLE_RATE) });
    }
    windows.push({ start, end, own, segs });
    if (end === pcm.length) break;
  }
  return { text: joinWindows(windows) };
}

// Only the pane that owns a running Video Scout transcription may cancel it: closing any other
// pane leaves it running. No owner (or no request) never matches.
export function ownsVideoTranscription(busy, owner, requester) {
  return busy === true && owner != null && requester != null && owner === requester;
}

// The one bounded wording Dictate and Video Scout both show for a failed load or transcription:
// the bootstrap's combined error already names both backends with their reasons.
export function describeTranscriptionError(e) {
  const msg = sliceWhole(String((e && e.message) || e), 300);
  return msg.startsWith('speech model failed') ? msg : 'transcription failed: ' + msg;
}

// Status lines may name WHICH file is downloading, but bounded: base name only (no
// paths), control characters stripped, hard length cap. Never file contents.
const FILE_NAME_MAX = 60;
export function boundedFileName(file) {
  const base = String(file == null ? '' : file).split(/[\\/]/).pop() || '';
  const clean = base.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!clean) return 'model file';
  return clean.length > FILE_NAME_MAX ? `${sliceWhole(clean, FILE_NAME_MAX)}…` : clean;
}

// Turn transformers.js progress_callback events into a small stream of human status
// lines. Repetitive 'progress' events are throttled (default one per 250 ms) so the UI
// is not flooded; state TRANSITIONS (initiate/download/done/ready) always pass
// immediately. Only a bounded filename and a rounded, clamped percentage ever leave this
// function — never model contents, raw event objects, audio, or text.
export function createProgressReporter(report, { intervalMs = 250, now = Date.now } = {}) {
  let lastProgressAt = -Infinity; // "never reported": the FIRST progress event always shows
  return (event) => {
    if (!event || typeof event !== 'object') return;
    const file = boundedFileName(event.file || event.name);
    switch (event.status) {
      case 'initiate':
        report(`fetching ${file}…`);
        return;
      case 'download':
        report(`downloading ${file}…`);
        return;
      case 'progress': {
        const t = now();
        if (t - lastProgressAt < intervalMs) return; // throttled: bounded UI churn
        lastProgressAt = t;
        const pct = Number(event.progress);
        if (Number.isFinite(pct)) report(`downloading ${file} — ${Math.round(Math.min(100, Math.max(0, pct)))}%`);
        else report(`downloading ${file}…`);
        return;
      }
      case 'done':
        lastProgressAt = -Infinity; // next file's first progress event shows immediately
        report(`${file} complete`);
        return;
      case 'ready':
        report('model ready');
        return;
      default:
        return; // unknown event shapes are ignored, never dumped to the UI
    }
  };
}

// Build the real loader stt.js uses: webgpu first, visible fallback to wasm, progress on
// BOTH attempts, and no success claim until the pipeline promise actually resolves
// (bootstrapModel additionally treats a falsy resolution as failure and, when every
// device fails, throws one error naming each device with its bounded reason).
export function createWhisperLoader(pipelineFn, {
  modelId = WHISPER_MODEL_ID, revision = WHISPER_MODEL_REVISION, intervalMs, now,
} = {}) {
  // `devices` narrows the backends tried (issue #1079: ['wasm'] once the graphics card failed in this window).
  return async function loadWhisper({ onStatus, onSelected, devices } = {}) {
    if (revision !== null && (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision))) {
      throw new Error('Whisper model revision must be an exact Hugging Face commit hash');
    }
    const report = (text) => { if (onStatus) onStatus('loading', text); };
    const progress = createProgressReporter(report, { intervalMs, now });
    return bootstrapModel(
      (device) => {
        report(`initializing ${device} — first use downloads ${WHISPER_DOWNLOADS[device]}…`);
        return pipelineFn('automatic-speech-recognition', modelId, {
          ...getWhisperLoadOptions(device),
          ...(revision === null ? {} : { revision }),
          progress_callback: progress,
        });
      },
      { onStatus, onSelected, label: 'speech model', ...(devices ? { devices } : {}) },
    );
  };
}
