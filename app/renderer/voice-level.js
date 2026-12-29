// Command Center: how loud Mako's voice is right now, for the shark's glow (S81; COMPOSER-V1 S2:
// "the glow swells with Mako's voice level").
//
// tts.js plays each sentence as a WAV through its own Audio element. The sound is never routed
// through Web Audio to measure it: the loudness is worked out once from the WAV's own samples, and
// read back at the element's current time, so playback can't be changed or broken by this file.
//
// A swell, not a flicker: speech changes loudness about 4 times a second, and a large bright shape
// that flashes more than 3 times a second is a known risk (WCAG 2.3.1). So the level is averaged
// over SMOOTH_S either side of the moment being heard, counted in listening time: at 2x speed it
// covers twice the audio, and the glow is as calm as at 1x. Very short sentences one after another
// can still beat faster than that, so the level also never turns round within TURN_MS of its last
// turn (createSwell): two turns make one flash, so three a second is the most there can be.
//
// Pure (no DOM); tested in plain node (voice-level.test.js).

const STEP_S = 0.02;    // one loudness value per 20 ms of audio
const SMOOTH_S = 0.2;   // the average reaches this far each way, in seconds as heard
const TURN_MS = 170;    // more than a sixth of a second between two turns
const QUIET = 0.04;     // under 4% of the sentence's loud parts counts as silence
const HEADER = 44;      // wav-encode.js's header, before the samples

// The loudness of a WAV from wav-encode.js (mono, 16 bit): one value per STEP_S, 0 for silence and
// 1 for the sentence's own loud parts, so a quiet voice swells as much as a loud one.
export function wavLevels(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rate = dv.getUint32(24, true);
  const count = (bytes.byteLength - HEADER) >> 1;
  if (!(rate > 0) || count < 1) throw new Error('no samples');
  const step = Math.max(1, Math.round(rate * STEP_S));
  const levels = new Float32Array(Math.ceil(count / step));
  for (let i = 0; i < levels.length; i++) {
    const from = i * step;
    const to = Math.min(count, from + step);
    let sum = 0;
    for (let j = from; j < to; j++) { const s = dv.getInt16(HEADER + j * 2, true); sum += s * s; }
    levels[i] = Math.sqrt(sum / (to - from));
  }
  const loud = Float32Array.from(levels).sort()[Math.floor((levels.length - 1) * 0.9)];
  for (let i = 0; i < levels.length; i++) {
    const v = loud > 0 ? levels[i] / loud : 0;
    levels[i] = v < QUIET ? 0 : Math.min(1, v);
  }
  return { levels, stepS: step / rate };
}

// The level heard at `seconds` into that audio, played at `rate`: a weighted average, the nearest
// moments counting most. Before the start and after the end is silence.
export function levelAt(track, seconds, rate = 1) {
  const reach = SMOOTH_S * rate;
  const first = Math.ceil((seconds - reach) / track.stepS - 0.5);
  const last = Math.floor((seconds + reach) / track.stepS - 0.5);
  let sum = 0;
  let weights = 0;
  for (let i = first; i <= last; i++) {
    const w = Math.max(0, 1 - Math.abs((i + 0.5) * track.stepS - seconds) / reach);
    weights += w;
    if (i >= 0 && i < track.levels.length) sum += w * track.levels[i];
  }
  return weights > 0 ? sum / weights : 0;
}

// Follows the values it is given, but holds still instead of turning round too soon.
export function createSwell() {
  let shown = 0;
  let way = 0;            // 1 rising, -1 falling
  let turnedAt = -Infinity;
  return (value, nowMs) => {
    const next = Math.sign(value - shown);
    if (next !== 0 && next !== way) {
      if (nowMs - turnedAt < TURN_MS) return shown;
      way = next;
      turnedAt = nowMs;
    }
    shown = value;
    return shown;
  };
}

/**
 * Follows the sentences tts.js plays, by their object URL.
 * level() is 0 to 1 while a sentence plays, sinks to 0 between sentences and after the last one, and is null
 * when a sentence is playing whose loudness could not be read (the shark then keeps its steady
 * glow). A sentence that can't be read is named through onError and still plays.
 */
export function createVoiceMeter({ onError, now = () => performance.now() } = {}) {
  const tracks = new Map(); // url -> its levels
  let playing = null;       // { url, el, track }
  const swell = createSwell();
  // The loudness being heard, before the limit on turns.
  function heard() {
    if (!playing || playing.el.paused || playing.el.ended) return 0;
    const seconds = playing.el.currentTime;
    if (!playing.track || !Number.isFinite(seconds)) return null;
    const rate = playing.el.playbackRate;
    return levelAt(playing.track, seconds, rate > 0 ? rate : 1);
  }
  return {
    add(url, bytes) {
      try { tracks.set(url, wavLevels(bytes)); }
      catch (e) { if (onError) onError(String((e && e.message) || e)); }
    },
    started(url, el) { playing = { url, el, track: tracks.get(url) || null }; },
    drop(url) { tracks.delete(url); if (playing && playing.url === url) playing = null; },
    level() {
      const v = heard();
      return v === null ? null : swell(v, now());
    },
  };
}
