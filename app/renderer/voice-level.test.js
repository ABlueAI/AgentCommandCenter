// Run: node app/renderer/voice-level.test.js
// S81 (COMPOSER-V1 S2): the shark's glow swells with Mako's voice. The loudness read from the
// voice's own WAV, its smoothing (a swell, never a flicker, at 1x and 2x), the meter tts.js feeds,
// and the shark clock that asks for the level on each frame.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { wavLevels, levelAt, createSwell, createVoiceMeter } from './voice-level.js';
import { encodeWavBytes } from './wav-encode.js';

const require = createRequire(import.meta.url);
const { speechLike } = require('../test-helpers/speech-like.js');
const { createSharkClock } = require('./shark-shape.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const RATE = 24000;
const wav = (samples) => encodeWavBytes(samples, RATE);
// A 200 Hz tone whose loudness is given for each second.
const tones = (...gains) => Float32Array.from({ length: gains.length * RATE }, (_, i) => gains[Math.floor(i / RATE)] * Math.sin((2 * Math.PI * 200 * i) / RATE));

process.stdout.write('\nloudness from the WAV\n');
{
  const t = wavLevels(wav(tones(0, 0.5, 0.25)));
  const at = (s) => levelAt(t, s);
  assert(at(0.5) === 0, 'silence is 0');
  assert(at(1.5) > 0.98 && at(1.5) <= 1, `the loud second is about 1 (${at(1.5).toFixed(3)})`);
  assert(Math.abs(at(2.5) - 0.5) < 0.03, `half as loud is about a half (${at(2.5).toFixed(3)})`);
  assert(at(1) > 0.3 && at(1) < 0.7, 'and it moves from one to the other gradually');
  eq([at(-5), at(99)], [0, 0], 'before the start and after the end is silence');
  const quiet = wavLevels(wav(tones(0, 0.05, 0.025)));
  assert(Math.abs(levelAt(quiet, 1.5) - at(1.5)) < 0.03, 'a voice 10 times quieter swells as much');
  assert(levelAt(wavLevels(wav(tones(0, 0.5, 0.01))), 2.5) === 0, 'background hiss counts as silence');
  eq(levelAt(wavLevels(wav(tones(0))), 0.5), 0, 'an all-silent WAV is 0, never NaN');
  assert(Number.isFinite(levelAt(wavLevels(wav(new Float32Array([0.5, -0.5]))), 0)), 'a WAV of two samples has a level');
  let threw = false;
  try { wavLevels(wav(new Float32Array(0))); } catch { threw = true; }
  assert(threw, 'a WAV with no samples is refused');
  // A view into a bigger buffer reads its own bytes, not the buffer's start.
  const bytes = wav(tones(0, 0.5, 0.25));
  const big = new Uint8Array(bytes.length + 7);
  big.set(bytes, 7);
  assert(Math.abs(levelAt(wavLevels(big.subarray(7)), 1.5) - at(1.5)) < 1e-6, 'a WAV inside a bigger buffer reads the same');
}

process.stdout.write('\na swell, not a flicker\n');
{
  // How often the level turns round by 0.1 or more, in the busiest second as heard. WCAG 2.3.1
  // counts a flash as a pair of opposite changes, and allows three a second.
  const flashes = (values, perSecond) => {
    const turns = [];
    let low = values[0], high = values[0], dir = 0;
    values.forEach((v, i) => {
      low = Math.min(low, v); high = Math.max(high, v);
      if (dir >= 0 && high - v >= 0.1) { turns.push(i); dir = -1; low = v; high = v; }
      else if (dir <= 0 && v - low >= 0.1) { turns.push(i); dir = 1; low = v; high = v; }
    });
    let most = 0;
    for (const from of turns) most = Math.max(most, turns.filter((i) => i >= from && i < from + perSecond).length);
    return most / 2;
  };
  // A list of very short sentences, each its own WAV with its own loudness, straight after another.
  const joined = (len, speed, limit) => {
    const all = speechLike(30, RATE);
    const values = [];
    const swell = limit ? createSwell() : (v) => v;
    for (let k = 0; k < 12; k++) {
      const from = Math.floor((k * 1.7 + 0.1) * RATE);
      const t = wavLevels(wav(all.slice(from, from + Math.floor(len * RATE))));
      for (let s = 0; s < len / speed; s += 1 / 30) values.push(swell(levelAt(t, s * speed, speed), (values.length * 1000) / 30));
      values.push(swell(0, (values.length * 1000) / 30));
    }
    return flashes(values, 30);
  };
  for (const len of [0.3, 0.4, 0.6, 0.8]) for (const speed of [1, 2]) assert(joined(len, speed, true) <= 3, `sentences of ${len} s one after another at ${speed}x: at most three (${joined(len, speed, true)})`);
  assert(joined(0.3, 2, false) > 3, `which the limit on turns is needed for (${joined(0.3, 2, false)} without it)`);
  const wild = createSwell();
  const flicker = Array.from({ length: 300 }, (_, i) => wild(i % 2, (i * 1000) / 60));
  assert(flashes(flicker, 60) <= 3 && Math.max(...flicker) === 1, `even a level that jumps on every frame gives at most three (${flashes(flicker, 60)})`);
  const calm = createSwell();
  eq([0.2, 0.5, 0.9, 0.4, 0.1].map((v, i) => calm(v, i * 200)), [0.2, 0.5, 0.9, 0.4, 0.1], 'and an ordinary swell passes through unchanged');

  const track = wavLevels(wav(speechLike(30, RATE)));
  for (const speed of [0.5, 1, 1.5, 2]) {
    const heard = Array.from({ length: Math.floor((30 / speed) * 30) }, (_, f) => levelAt(track, (f / 30) * speed, speed));
    const most = flashes(heard, 30);
    assert(most <= 3, `${speed}x: at most three flashes in any second (${most})`);
    assert(Math.min(...heard) < 0.1 && Math.max(...heard) > 0.6, `${speed}x: and it still swells and sinks (${Math.min(...heard).toFixed(2)} to ${Math.max(...heard).toFixed(2)})`);
  }
  const raw = Array.from({ length: 900 }, (_, f) => track.levels[Math.min(track.levels.length - 1, Math.floor(((f / 30) * 2 % 30) / track.stepS))]);
  assert(flashes(raw, 30) > 3, `this check can fail: the unsmoothed loudness at 2x flashes more than that (${flashes(raw, 30)})`);
}

process.stdout.write('\nthe meter tts.js feeds\n');
{
  const errors = [];
  let t = 0;
  const m = createVoiceMeter({ onError: (r) => errors.push(r), now: () => { t += 1000; return t; } });
  eq(m.level(), 0, 'nothing has played: 0');
  m.add('u1', wav(tones(0, 0.5)));
  const el = { paused: false, ended: false, currentTime: 1.5, playbackRate: 1 };
  m.started('u1', el);
  assert(m.level() > 0.9, 'a sentence playing: its loudness at the moment being heard');
  el.currentTime = 0.3;
  eq(m.level(), 0, 'and it follows the element\'s own time');
  el.currentTime = 1.5; el.paused = true;
  eq(m.level(), 0, 'stopped: 0');
  el.paused = false; el.ended = true;
  eq(m.level(), 0, 'between sentences: 0');
  // The next sentence is ready while this one still plays, as in every longer read.
  el.ended = false;
  m.add('next', wav(tones(0.5, 0)));
  assert(m.level() > 0.9, 'a sentence that is ready early doesn\'t change the level of the one playing');
  m.drop('u1');
  eq(m.level(), 0, 'its sentence dropped: 0, and nothing of it is kept');
  const nextEl = { paused: false, ended: false, currentTime: 1.5, playbackRate: 1 };
  m.started('next', nextEl);
  eq(m.level(), 0, 'the next sentence is read from its own loudness, not the last one\'s');
  nextEl.currentTime = 0.5;
  assert(m.level() > 0.9, 'and follows its own time');
  m.add('u2', new Uint8Array(44));
  eq(errors, ['no samples'], 'a sentence that can\'t be read is named, and nothing throws');
  m.started('u2', { paused: false, ended: false, currentTime: 0, playbackRate: 1 });
  eq(m.level(), null, 'while it plays the level is unknown (null), not a made-up number');
  // The limit on turns holds in the meter itself: from loud to silent within 170 ms, it waits.
  let ms = 0;
  const limited = createVoiceMeter({ now: () => ms });
  const quick = { paused: false, ended: false, currentTime: 0.5, playbackRate: 1 };
  limited.add('q', wav(tones(0.5, 0)));
  limited.started('q', quick);
  const top = limited.level();
  quick.currentTime = 1.5; ms = 100;
  const held = limited.level();
  ms = 180;
  eq([top > 0.9, held === top, limited.level()], [true, true, 0], 'a turn 100 ms after the last one is held; at 180 ms the level goes on');
  m.add('u3', wav(tones(0.5)));
  m.drop('u3');
  m.started('u3', { paused: false, ended: false, currentTime: 0.5, playbackRate: 1 });
  eq(m.level(), null, 'a dropped sentence keeps nothing');
}

process.stdout.write('\nthe shark\'s clock asks for it\n');
{
  const run = (voiceLevel) => {
    let next = null, t = 0;
    const frames = [], logs = [];
    const clock = createSharkClock({ draw: (f) => frames.push(f.voice), requestFrame: (cb) => { next = cb; return 1; }, cancelFrame: () => { next = null; }, now: () => t, log: (l) => logs.push(l), voiceLevel });
    const frame = () => { t += 40; const cb = next; next = null; cb(); return frames[frames.length - 1]; };
    return { clock, frame, frames, logs };
  };
  let level = 0.2, asked = 0;
  const live = run(() => { asked += 1; return level; });
  live.clock.start(); live.frame();
  eq([live.frames[0], asked], [0, 0], 'idle: the voice is not asked');
  live.clock.setState('speaking'); live.clock.setVoiceLevel(0.6);
  eq(live.frame(), 0.2, 'speaking: the frame gets the live level, not the steady one');
  level = 0.9;
  eq([live.frame(), live.clock.state().drawnVoice], [0.9, 0.9], 'the next frame follows it');
  level = 7; eq(live.frame(), 1, 'a level over 1 is held at 1');
  level = null; eq(live.frame(), 0.6, 'unknown: the steady level');
  live.clock.setState('thinking');
  eq(live.frame(), 0, 'and nothing once it stops speaking');
  const broken = run(() => { throw new Error('boom'); });
  broken.clock.setState('speaking'); broken.clock.setVoiceLevel(0.6);
  eq([broken.frame(), broken.frame(), broken.clock.state().failed], [0.6, 0.6, false], 'a level that throws: the steady glow, and the shark keeps drawing');
  assert(broken.logs.length === 1 && /voice-level-failed: Error\)/.test(broken.logs[0]) && !/boom/.test(broken.logs[0]), 'logged once, with its fixed reason');
}

process.stdout.write('\nthe wiring in tts.js and app.js\n');
{
  const tts = readFileSync(new URL('./tts.js', import.meta.url), 'utf8');
  assert(/revokeObjectUrl: \(url\) => \{ meter\.drop\(url\);/.test(tts), 'a sentence\'s loudness is dropped with its sound');
  const app = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const start = app.slice(app.indexOf('window.ccSharkShape.createSharkClock({'));
  assert(/^[\s\S]{0,900}voiceLevel: sharkVoiceLevelNow,/.test(start), 'the shark\'s clock gets sharkVoiceLevelNow');
  const source = /function sharkVoiceLevelNow\(\) \{[^\n]*\}/.exec(app);
  const levelNow = (window) => new Function('window', `${source && source[0]}; return sharkVoiceLevelNow();`)(window);
  eq([levelNow({ ccTTS: { level: () => 0.4 } }), levelNow({})], [0.4, null], 'which is the voice module\'s level, and null before it has loaded');
}

process.stdout.write(`\nvoice-level: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
