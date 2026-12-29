// Command Center: the brain tab's small voice meter (S18; docs/DESIGN-BRIEF-1.1.md 4.1 item 3).
//
// While a dictation records, the stage's line "The mic is off until you do" says that the mic is on
// and shows how loud it hears Blue. When nothing at all has been heard for QUIET_MS it says so then,
// not only after he has finished speaking: the limit is the one the finished recording is refused
// at on average (stt-audio-quality.js), so a recording that stays as silent would be refused.
//
// It only watches the microphone stream stt.js already opened: nothing is played, kept or logged,
// and a meter that can't start never stops a dictation. ES module; imported by stt.js.

import { NEAR_SILENT_RMS } from './stt-audio-quality.js';

export const QUIET_MS = 2000;
// After his words, this much silence is more than a pause to think: a mic muted halfway looks the same.
export const LONG_SILENCE_MS = 10000;
export const WORDS = Object.freeze({
  on: 'The mic is on.',
  heard: 'The mic is on and hears you.',
  quiet: 'The mic is on but hears nothing. Check the microphone.',
  silent: 'The mic is on but has heard nothing for a while.',
});
// Looks in a row above the limit before it counts as a voice, 200 ms or more from first to last. Each
// look still sees the last 85 ms, so a click or knock under about a tenth of a second never counts.
const HEARD_LOOKS = 5;
const DRAW_MS = 50;       // 20 looks a second are enough for a bar
const FALL = 0.8;         // the bar rises at once and sinks by a fifth per look, so it doesn't jitter
const LOW_DB = -54;       // about the near-silent limit: an empty bar
const HIGH_DB = -14;      // loud speech close to the mic: a full bar

export function rmsOf(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

// How full the bar is, 0 to 1, on the ear's scale (decibels): plain loudness would leave ordinary
// speech at a tenth of the bar.
export function barOf(rms) {
  if (!(rms > 0)) return 0;
  return Math.max(0, Math.min(1, (20 * Math.log10(rms) - LOW_DB) / (HIGH_DB - LOW_DB)));
}

/**
 * start(stream) shows the meter and returns '' (or why the level can't be shown; the line still says
 * the mic is on). stop() puts the line's own words back. Both are safe to call at any time.
 * A level that fails or stops later is named through onLost(reason), and its bar goes: a bar that
 * never moves would look like silence.
 * With reduced motion only the words change. Without a stage line (the old layout) it does nothing.
 */
export function createMicMeter({
  findLine = () => (typeof document === 'undefined' ? null : document.querySelector('.mk-stage-voice')),
  createContext = () => new AudioContext(),
  requestFrame = (cb) => requestAnimationFrame(cb),
  cancelFrame = (id) => cancelAnimationFrame(id),
  now = () => performance.now(),
  reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  onLost = () => {},
  onError = () => {},
} = {}) {
  let run = null; // { line, own, words, fill, ctx, frame }
  const reasonOf = (e) => String((e && e.message) || e).slice(0, 160);

  function stop() {
    if (!run) return;
    const { line, own, ctx, frame } = run;
    run = null;
    if (frame !== null) cancelFrame(frame);
    line.textContent = own;
    if (ctx) Promise.resolve().then(() => ctx.close()).catch((e) => onError(reasonOf(e)));
  }

  function lost(mine, reason) {
    if (run !== mine) return;
    if (mine.frame !== null) cancelFrame(mine.frame);
    mine.frame = null;
    mine.words.textContent = WORDS.on;
    mine.line.replaceChildren(mine.words);
    onLost(reason);
  }

  function watch(stream) {
    const mine = run;
    const ctx = mine.ctx = createContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096; // about 85 ms of sound, more than one look apart, so no word is missed
    ctx.createMediaStreamSource(stream).connect(analyser); // never connected to the speakers
    if (ctx.state === 'suspended') ctx.resume().catch((e) => lost(mine, reasonOf(e)));
    const samples = new Float32Array(analyser.fftSize);
    let inARow = 0;
    let heardAt = null; // on `listened`'s clock: when a voice was last heard, null before the first
    let listened = 0; // ms really listened: a hidden window draws no frames, so that time doesn't count
    let runningAt = now();
    let drawnAt = -Infinity;
    let shown = 0;
    const look = () => {
      if (run !== mine) return;
      mine.frame = requestFrame(look);
      const t = now();
      if (ctx.state !== 'running') { // not listening: claim nothing about what is heard
        if (t - runningAt >= QUIET_MS) lost(mine, `the sound is ${ctx.state}`);
        return;
      }
      runningAt = t;
      if (t - drawnAt < DRAW_MS) return;
      listened += Math.min(t - drawnAt, 2 * DRAW_MS);
      drawnAt = t;
      analyser.getFloatTimeDomainData(samples);
      const rms = rmsOf(samples);
      inARow = rms >= NEAR_SILENT_RMS ? inARow + 1 : 0;
      if (inARow >= HEARD_LOOKS) heardAt = listened;
      const words = heardAt === null ? (listened >= QUIET_MS ? WORDS.quiet : WORDS.on)
        : (listened - heardAt >= LONG_SILENCE_MS ? WORDS.silent : WORDS.heard);
      if (mine.words.textContent !== words) mine.words.textContent = words;
      shown = Math.max(barOf(rms), shown * FALL);
      // On another tab (offsetParent is null) it goes on listening, but draws nothing (brief 3.6).
      if (mine.fill && mine.line.offsetParent !== null) mine.fill.style.transform = `scaleX(${shown.toFixed(3)})`;
    };
    look();
  }

  function start(stream) {
    stop();
    const line = findLine();
    if (!line) return '';
    const el = (cls) => { const n = line.ownerDocument.createElement('span'); n.className = cls; return n; };
    run = { line, own: line.textContent, words: el('mk-mic-words'), fill: null, ctx: null, frame: null };
    run.words.setAttribute('aria-live', 'polite');
    run.words.textContent = WORDS.on;
    line.replaceChildren(run.words);
    try {
      if (!reducedMotion()) {
        const bar = el('mk-mic-bar');
        bar.setAttribute('aria-hidden', 'true'); // the words say it
        run.fill = el('mk-mic-fill');
        bar.appendChild(run.fill);
        line.appendChild(bar);
      }
      watch(stream);
      return '';
    } catch (e) {
      // No bar that never moves: the words alone stay.
      line.replaceChildren(run.words);
      run.fill = null;
      return reasonOf(e);
    }
  }

  return { start, stop };
}
