'use strict';
// Run: node app/e2e/dictation-phrase.js [--artifacts <dir>] [--model-cache <dir>] [--keep]
//
// S74: dictation tested with a spoken phrase, on GitHub's Windows machines (Blue, 2026-12-27: "I want
// any test that can be automated to be automated through VM/ sandbox or any other option available.").
// The real Mako, started as the dev copy in a fresh `mako-e2e-*` profile (cut-checks.js), a shell pane,
// and Chromium's fake microphone playing one short recording (isolated-profile.js, MAKO_E2E_FAKE_AUDIO):
//   1. Dictate is clicked for real, the phrase plays into the microphone once, and Stop is clicked;
//   2. the speech model Mako ships with (Whisper large-v3-turbo, through Mako's own loader) turns it
//      into text on this machine; nothing about the model or its settings is changed for the test;
//   3. the words typed into the pane are compared, one by one, with the known phrase, and Logs never
//      holds them (stt.js's rule);
//   4. a planted wrong phrase, one word different, compared with the same words, must fail.
//
// THE RECORDING is never a person's voice. If app/e2e/fixtures/dictation-phrase.wav exists it is used.
// If not, Mako's own read-aloud voice (Kokoro, am_michael) speaks PHRASE in a first copy of Mako. That is
// done afresh on every run, so read aloud on a machine with no graphics card is tried each time too.
//
// THE MODEL downloads from Hugging Face through the app itself, about 1.1 GB. With --model-cache its
// browser cache is copied out after a passing run and copied into the next run's profile, so CI
// downloads it once. A model that can't be downloaded, or whose download stalls, fails the run as "model
// not downloaded", never as a pass and never as wrong words. Every step's time is printed.
//
// What it doesn't cover: a real microphone, and the graphics-card (WebGPU) build of the model that
// Blue's PC may use: a runner has no such card, so Mako falls back to the processor build here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const PHRASE = 'Please open the brain tab and read the evening summary aloud.';
const WRONG_PHRASE = 'Please open the brain tab and read the morning summary aloud.'; // one word differs
const VOICE = 'am_michael'; // tts.js's first voice
const FIXTURE = path.join(__dirname, 'fixtures', 'dictation-phrase.wav');
const CACHE_DIR = path.join('Service Worker', 'CacheStorage'); // where Chromium keeps the Cache API's files
const LEAD_MS = 1500; // silence before the phrase, so its first word is not lost while the recorder starts
const TAIL_MS = 1000;
const STEP_MS = 30000;
// With the minute and a half added below, these stay under the CI step's own limit (15 minutes), so a
// slow run is reported here with its reason and not cut off (e2e-dictation-phrase.test.js checks it).
const VOICE_MS = 3 * 60000;
const MODEL_MS = 8 * 60000;

// ---- pure parts (app/e2e-dictation-phrase.test.js) ---------------------------------------------------

function wordsOf(text) {
  return String(text).toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim().split(' ').filter(Boolean);
}

// Word by word, in order: every word must be there, and nothing more. Capitals and punctuation don't
// count (Whisper chooses them). Returns the first difference in words a person can read.
function compareWords(heard, expected) {
  const h = wordsOf(heard), e = wordsOf(expected);
  if (e.length === 0) return { ok: false, why: 'no expected words' };
  for (let i = 0; i < Math.max(h.length, e.length); i++) {
    if (h[i] !== e[i]) return { ok: false, why: `word ${i + 1}: heard "${h[i] || '(nothing)'}", expected "${e[i] || '(nothing)'}"` };
  }
  return { ok: true, why: '' };
}

// Why the speech model gave no text, from Mako's own error line. A download that failed is always
// named as that, so it can't be read as dictation getting the words wrong.
function describeFailure(status) {
  const s = String(status);
  // A local ONNX Runtime file that is missing also says "Failed to fetch"; that is not the model's download.
  if (/dynamically imported module|no available backend found/i.test(s)) return `model did not start: ${s}`;
  if (/failed to fetch|network ?error|err_[a-z_]+|could not locate file|unauthorized|forbidden|error \(\d{3}\)|while trying to load file/i.test(s)) return `model not downloaded: ${s}`;
  if (/model failed to initialize|could not load the voice model/i.test(s)) return `model did not start: ${s}`;
  return s;
}

// The model gave no answer in time, or the page died: say which, and what Mako last showed.
function describeStall({ why, crashed, last }) {
  const shown = last ? `Mako last showed "${last}"` : 'Mako\'s last status could not be read';
  if (crashed) return `the page crashed (out of memory is the usual reason); ${shown}`;
  if (/^loading — .*(download|fetching)/i.test(last || '')) return `model not downloaded: stalled; ${shown}`;
  return `${why}; ${shown}`;
}

// True when `log` holds four words in a row of `text` (all of them, when there are fewer).
function holdsWords(log, text) {
  const l = ` ${wordsOf(log).join(' ')} `, w = wordsOf(text), n = Math.min(4, w.length);
  if (n === 0) return false;
  for (let i = 0; i + n <= w.length; i++) if (l.includes(` ${w.slice(i, i + n).join(' ')} `)) return true;
  return false;
}

// A mono or stereo 16-bit PCM WAV's facts, or an Error that says what is wrong with it.
function readWav(buf) {
  if (buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let at = 12, fmt = null;
  while (at + 8 <= buf.length) {
    const id = buf.toString('latin1', at, at + 4), size = buf.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16 || !fmt.rate || !fmt.channels) throw new Error('not 16-bit PCM');
      if (body + size > buf.length) throw new Error('the WAV file is cut short');
      const data = buf.subarray(body, body + size);
      let peak = 0;
      for (let i = 0; i + 1 < data.length; i += 2) peak = Math.max(peak, Math.abs(data.readInt16LE(i)));
      return Object.assign(fmt, { data, peak, seconds: size / (fmt.rate * fmt.channels * 2) });
    }
    at = body + size + (size % 2);
  }
  throw new Error('no sound data');
}

function padWav(buf, leadMs, tailMs) {
  const w = readWav(buf);
  const frame = w.channels * 2;
  const quiet = (ms) => Buffer.alloc(Math.round((w.rate * ms) / 1000) * frame);
  const data = Buffer.concat([quiet(leadMs), w.data, quiet(tailMs)]);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(w.channels, 22); h.writeUInt32LE(w.rate, 24);
  h.writeUInt32LE(w.rate * frame, 28); h.writeUInt16LE(frame, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// A recording of PHRASE: some seconds long, and not silent.
function checkRecording(buf) {
  const w = readWav(buf);
  if (w.seconds < 1.5 || w.seconds > 15) throw new Error(`it is ${w.seconds.toFixed(1)} s long`);
  if (w.peak < 1000) throw new Error('it is almost silent');
  return w;
}

// ---- the running app ---------------------------------------------------------------------------------

async function startMako(ctx, extra) {
  const repo = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
  // Off Windows only, so the script runs on a Linux or Mac PC too: a stand-in for powershell.exe, as
  // in brain-tab.js. CI uses the real PowerShell.
  if (process.platform !== 'win32') fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'), '#!/bin/sh\nexec /bin/sh -i\n', { mode: 0o755 });
  const m = await ctx.launch(Object.assign({ tempDir: path.join(ctx.paths.root, 'tmp') }, extra));
  m.crashed = false;
  m.page.on('crash', () => { m.crashed = true; });
  // waitFor, with the reason kept when it fails: '' when it came true.
  m.reason = (...a) => m.waitFor(...a).then(() => '', (e) => oneLine(e));
  // A page that is busy or gone must not hang the report of a failure.
  m.read = (fn, ms) => Promise.race([m.page.evaluate(fn).catch(() => null), new Promise((r) => setTimeout(r, ms || 5000, null))]);
  return m;
}
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const say = (text) => process.stdout.write(`    · ${text}\n`);

// Mako's read-aloud voice speaks PHRASE, and the sound handed to the player is kept.
function recordingScenario(outFile) {
  return {
    id: 'dictation-recording', steps: [], rows: ['S74'], timeoutMs: VOICE_MS + 30000,
    title: 'Mako\'s own read-aloud voice makes the recording',
    async run(ctx) {
      const m = await startMako(ctx);
      await m.waitFor(() => !!window.ccTTS, null, 'the read-aloud module', STEP_MS);
      const started = Date.now();
      await m.page.evaluate(({ phrase, voice }) => {
        window.__makoE2eSound = [];
        const real = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (b) => { if (b && b.type === 'audio/wav') window.__makoE2eSound.push(b); return real(b); };
        window.ccTTS.setVoice(voice);
        window.__makoE2eSpoken = false;
        window.ccTTS.speak(phrase).then(() => { window.__makoE2eSpoken = true; }, () => { window.__makoE2eSpoken = true; });
      }, { phrase: PHRASE, voice: VOICE });
      const why = await m.reason(() => window.__makoE2eSpoken === true || /^error/.test(document.getElementById('ttsStatus').textContent), null, 'the voice', VOICE_MS);
      const status = await m.read(() => document.getElementById('ttsStatus').textContent);
      if (why) { ctx.check('the voice spoke the phrase in time', false, describeStall({ why, crashed: m.crashed, last: status })); return; }
      const sounds = await m.page.evaluate(async () => Promise.all(window.__makoE2eSound.map(async (b) => {
        const u = new Uint8Array(await b.arrayBuffer());
        let s = '';
        for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
        return btoa(s);
      })));
      const good = ctx.check('the voice spoke the whole phrase as one piece of sound', sounds.length === 1 && !/^error/.test(status),
        status ? describeFailure(status.replace(/^error — /, '')) : `${sounds.length} pieces`);
      if (good) {
        const wav = Buffer.from(sounds[0], 'base64');
        let facts = null, bad = '';
        try { facts = checkRecording(wav); } catch (e) { bad = e.message; }
        if (ctx.check('the recording has sound in it and a sensible length', !!facts, bad)) {
          fs.mkdirSync(path.dirname(outFile), { recursive: true });
          fs.writeFileSync(outFile, wav);
          say(`recording: ${secs(facts.seconds * 1000)} at ${facts.rate} Hz, ${wav.length} bytes, made in ${secs(Date.now() - started)} (voice download included)`);
        }
      }
      await m.close();
    },
  };
}

// The words after the last "> " the pane shows, with wrapped rows joined.
const paneWords = () => {
  const t = [...terms.values()][0]; // eslint-disable-line no-undef
  const b = t && t.term && t.term.buffer && t.term.buffer.active;
  if (!b) return '';
  let text = '';
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i), next = b.getLine(i + 1);
    const wraps = !!(next && next.isWrapped);
    if (l) text += l.translateToString(!wraps) + (wraps ? '' : '\n');
  }
  return text.trimEnd().split('\n').pop();
};
const PROMPT = 'mako-e2e>';

// Asked from here, not with waitForFunction: a function given as text needs eval, which the page refuses.
async function paneUntil(m, ok, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const line = await m.page.evaluate(paneWords);
    if (ok(line)) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

function dictationScenario(recording, cacheDir) {
  return {
    id: 'dictation-phrase', steps: [], rows: ['S74'], timeoutMs: MODEL_MS + 60000,
    title: 'a spoken phrase, dictated by real clicks, is typed into the pane word for word',
    async run(ctx) {
      const stored = cacheDir ? path.join(cacheDir, 'CacheStorage') : null;
      const profileCache = path.join(ctx.userData(), CACHE_DIR);
      const cached = !!stored && fs.existsSync(stored);
      if (cached) { const t = Date.now(); fs.cpSync(stored, profileCache, { recursive: true }); say(`saved speech model put in Mako's profile in ${secs(Date.now() - t)}`); }
      else say('no saved speech model: Mako downloads it in this run');

      const played = path.join(ctx.paths.root, 'phrase.wav');
      const padded = padWav(fs.readFileSync(recording), LEAD_MS, TAIL_MS);
      fs.writeFileSync(played, padded);
      const playMs = readWav(padded).seconds * 1000;
      const m = await startMako(ctx, { fakeMedia: true, fakeAudio: played });
      let fetched = 0;
      m.page.on('request', (r) => { if (/^https:\/\/[^/]*(huggingface\.co|hf\.co)\/.*\.onnx/.test(r.url())) fetched += 1; });
      try { await dictate(ctx, m, playMs); }
      finally { ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | ')); }
      say(`speech model files Mako asked the internet for: ${fetched}${cached ? ' (0 when the saved copy was used)' : ''}`);
      await m.close();

      // Kept only after a run whose words were right, so a half-written download is never saved.
      if (stored && !cached && ctx.checks.every((c) => c.ok)) {
        const t = Date.now();
        const part = `${stored}.part`;
        fs.rmSync(part, { recursive: true, force: true });
        fs.cpSync(profileCache, part, { recursive: true });
        fs.renameSync(part, stored);
        say(`speech model saved for the next run in ${secs(Date.now() - t)}`);
      }
    },
  };
}

async function dictate(ctx, m, playMs) {
  await m.waitFor(() => !!window.ccSTT, null, 'the dictation module', STEP_MS);

  // A shell pane with a short prompt, so what dictation types stands alone on the last line.
  await m.page.click('.tab[data-tab="terminals"]');
  await m.page.click('#newTermShell');
  await m.waitFor(() => !!document.querySelector('#terminalGrid .xterm, #terminalDock .xterm'), null, 'a shell pane', STEP_MS);
  await m.page.click('#terminalGrid .xterm, #terminalDock .xterm');
  await paneUntil(m, (l) => l.trim() !== '', STEP_MS);
  await m.page.keyboard.type(ctx.isWindows ? `function prompt { '${PROMPT}' + ' ' }` : `PS1='${PROMPT} '`);
  await m.page.keyboard.press('Enter');
  const ready = await paneUntil(m, (l) => l.trim() === PROMPT, STEP_MS);
  if (!ctx.check('the shell pane is ready for the words', ready, await m.page.evaluate(paneWords))) return;

  // Every status Mako shows, with its time. Kept in the page: the processor build runs on the page's
  // own thread, so nothing can be asked of the page while it works.
  await m.page.evaluate(() => {
    const el = document.getElementById('sttStatus');
    window.__makoE2eStt = [];
    const note = () => {
      const last = window.__makoE2eStt[window.__makoE2eStt.length - 1];
      if (!last || last[1] !== el.textContent) window.__makoE2eStt.push([Date.now(), el.textContent]);
    };
    new MutationObserver(note).observe(el, { childList: true, characterData: true, subtree: true });
  });
  const started = Date.now();
  await m.page.click('#sttMic');
  const notRecording = await m.reason(() => /^(recording|error)/.test(document.getElementById('sttStatus').textContent), null, 'recording', STEP_MS);
  const first = await m.read(() => document.getElementById('sttStatus').textContent);
  if (!ctx.check('1: a real click on Dictate starts recording', !notRecording && /^recording/.test(first || ''), notRecording ? describeStall({ why: notRecording, crashed: m.crashed, last: first }) : first)) return;
  await new Promise((r) => setTimeout(r, playMs));
  await m.page.click('#sttMic', { timeout: MODEL_MS });
  const stopped = Date.now();
  const left = () => Math.max(1000, MODEL_MS - (Date.now() - started));
  const why = await m.reason(() => {
    const t = document.getElementById('sttStatus').textContent;
    return t === '' || /^error/.test(t);
  }, null, 'the transcript', left());
  const took = Date.now() - stopped;
  if (!ctx.check(`2: the speech model answered within ${Math.round(MODEL_MS / 60000)} minutes`, !why,
    why && describeStall({ why: `after ${secs(Date.now() - started)}: ${why}`, crashed: m.crashed, last: await m.read(() => (window.__makoE2eStt.slice(-1)[0] || [])[1]) }))) return;
  const timeline = await m.page.evaluate(() => window.__makoE2eStt);
  const working = timeline.filter(([, t]) => /^transcribing — Whisper/.test(t)).pop();
  const last = timeline.length ? timeline[timeline.length - 1] : [0, ''];
  if (working) say(`from the click on Dictate: model ready after ${secs(working[0] - started)}, words after ${secs(last[0] - started)}; ${working[1]}`);
  say(`from the click on Stop to the words: ${secs(took)}`);
  if (!ctx.check('2: the speech model gave its words', !/^error/.test(last[1]), describeFailure(last[1].replace(/^error — /, '')))) return;

  const typed = await paneUntil(m, (l) => l.replace(PROMPT, '').trim() !== '', STEP_MS);
  ctx.check('3: the words were typed into the pane', typed);
  await new Promise((r) => setTimeout(r, 500)); // the shell may still be drawing the last of them
  const line = (await m.page.evaluate(paneWords)).replace(PROMPT, '').trim();
  say(`played: "${PHRASE}"`);
  say(`typed:  "${line}"`);
  const right = compareWords(line, PHRASE);
  ctx.check('3: every word is right, in order, with none missing or added', right.ok, right.why);
  const log = await m.log();
  ctx.check('3: Logs says a dictation was asked for, so it can be checked', /\[stt\] dictation requested/.test(log), `${log.length} characters`);
  ctx.check('3: Logs never holds the dictated words', !holdsWords(log, PHRASE) && !holdsWords(log, line));
  if (right.ok) {
    const wrong = compareWords(line, WRONG_PHRASE);
    ctx.check('4: a planted wrong phrase, one word different, is caught', !wrong.ok, 'the comparison let the wrong phrase through');
    if (!wrong.ok) say(`planted wrong phrase refused: ${wrong.why}`);
  }
  if (ctx.opts.artifactsDir) {
    fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
    await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'dictation-phrase.png'), timeout: 10000 });
  }
}

function parseArgs(argv) {
  const opts = { artifactsDir: null, modelCache: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    const key = { '--artifacts': 'artifactsDir', '--model-cache': 'modelCache' }[argv[i]];
    if (key) {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${argv[i - 1]} needs a folder`);
      opts[key] = path.resolve(v);
    } else if (argv[i] === '--keep') opts.keep = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return opts;
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`dictation-phrase: ${e.message}\n`); return 2; }
  const results = [];
  const made = fs.existsSync(FIXTURE) ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'mako-dictation-'));
  try {
    const recording = made ? path.join(made, 'dictation-phrase.wav') : FIXTURE;
    if (made) results.push(await runScenario(recordingScenario(recording), opts));
    if (fs.existsSync(recording)) {
      if (opts.artifactsDir) { fs.mkdirSync(opts.artifactsDir, { recursive: true }); fs.copyFileSync(recording, path.join(opts.artifactsDir, 'dictation-phrase.wav')); }
      results.push(await runScenario(dictationScenario(recording, opts.modelCache), opts));
    } else results.push({ id: 'dictation-phrase', checks: [], error: 'not run: there is no recording to play', skipped: null });
  } finally { if (made) fs.rmSync(made, { recursive: true, force: true }); }
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\ndictation phrase: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`dictation-phrase crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { PHRASE, WRONG_PHRASE, FIXTURE, wordsOf, compareWords, describeFailure, describeStall, holdsWords, readWav, padWav, checkRecording, parseArgs, dictationScenario, recordingScenario, paneWords, PROMPT };
