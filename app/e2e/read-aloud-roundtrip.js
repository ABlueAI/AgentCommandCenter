'use strict';
// Run: node app/e2e/read-aloud-roundtrip.js [--artifacts <dir>] [--keep]
//
// S74: read aloud checked by writing it down again, on GitHub's Windows machines (Blue, 2026-12-27: "I
// want any test that can be automated to be automated through VM/ sandbox or any other option
// available."). The real Mako, as the dev copy in a fresh `mako-e2e-*` profile (cut-checks.js), twice:
//   1. a shell pane prints LINES (a "Merge order:" line with PR numbers, a time, lettered choices); they
//      are selected with a real mouse drag and the pane's own speaker button is clicked. Mako's real voice
//      (Kokoro) reads them, and every piece of sound is kept in the order the player played it;
//   2. in a second copy, the speech model Mako ships with (Whisper, through Mako's own loader) writes
//      that sound down, and the words are compared with LINES, line by line;
//   3. planted: the same words with one line taken out, for each line in turn, and with one digit
//      changed, must fail.
//
// THE TOLERANCE (compare(), below). Capitals and punctuation don't count, and a number may come back as
// digits or as words ("#1110" is read "eleven ten"). Every number, the time and every choice's letter
// must be there, in order; a letter may be written as a word that sounds the same ("see" for C). Of a
// line's other words, one in four may be misheard. So a missing line, number or choice always fails.
//
// A model that can't be downloaded fails the run as "model not downloaded", never as a pass.
//
// What it doesn't cover: loudspeakers and how the voice sounds; and, on a machine with no graphics
// card, the WebGPU build of the voice, which Blue's PC may use (see hideMissingCard).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const LINES = [
  'Merge order: #1110, then #1121; any order: #1004, #982.',
  'The evening list is ready at 8:03 PM.',
  '(a) Merge all of them tonight.',
  '(b) Wait until tomorrow morning.',
  '(c) Close the older pull request.',
];
const STEP_MS = 30000;
const MODEL_MS = 200000; // under cut-checks.js's 4 minutes for one scenario, so the reason is reported here
const RATE = 16000; // what Whisper takes

// ---- pure parts (app/e2e-read-aloud-roundtrip.test.js) -----------------------------------------------

const UNITS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const HASH_NAMES = new Set(['hash', 'hashtag', 'number', 'numbers', 'pound']); // ways to say "#"
const LETTER_SOUNDS = { a: ['a', 'eh', 'ay', 'hey'], b: ['b', 'be', 'bee'], c: ['c', 'see', 'sea'] };

// Lower-case words, with every run of numbers joined into one string of digits, whichever way it was
// written: "#1110", "11-10", "eleven ten" and "one thousand one hundred ten" are all "1110".
function tokens(text) {
  const raw = String(text).toLowerCase().replace(/\b([ap])\.?\s?m\b\.?/g, '$1m').replace(/(\d)([ap]m)\b/g, '$1 $2')
    .replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const out = [];
  let digits = '', value = null, room = 0; // room: a spoken value below this still adds to `value`
  const endValue = () => { if (value !== null) digits += String(value); value = null; room = 0; };
  const endRun = () => { endValue(); if (digits) out.push(digits); digits = ''; };
  const add = (n, nextRoom) => {
    if (value !== null && n > 0 && n < room) value += n; else { endValue(); value = n; }
    room = nextRoom;
  };
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i], inRun = digits !== '' || value !== null;
    if (/^\d+$/.test(w)) {
      // After a spoken "hundred" or "thousand" a written number adds to it; otherwise it stands alone.
      if (value !== null && Number(w) > 0 && Number(w) < room && room >= 100) add(Number(w), 0);
      else { endValue(); if (/^0/.test(w)) digits += w; else { value = Number(w); room = 0; } }
    } else if (UNITS.includes(w)) add(UNITS.indexOf(w), 0);
    else if (TENS.includes(w)) add((TENS.indexOf(w) + 2) * 10, 10);
    else if (w === 'hundred' && value !== null) {
      // "one thousand one hundred": only the last part is multiplied.
      const last = value % 1000 || value;
      value = value - last + last * 100; room = 100;
    } else if (w === 'thousand' && value !== null) { value *= 1000; room = 1000; }
    else if ((w === 'oh' || w === 'o') && inRun) { endValue(); digits += '0'; }
    else if (w === 'and' && value !== null && room >= 100) continue;
    else if (HASH_NAMES.has(w)) continue;
    else { endRun(); out.push(w); }
  }
  endRun();
  return out;
}

// One line as it must be heard: its tokens, each with what counts as the same, and whether it must be there.
function expectedLine(line) {
  const letter = (line.match(/^\(([a-z])\) /) || [])[1];
  return tokens(line).map((t, i) => {
    if (letter && i === 0) return { word: `choice ${letter.toUpperCase()}`, same: LETTER_SOUNDS[letter] || [letter], must: true };
    return { word: t, same: [t], must: /^\d+$/.test(t) || t === 'pm' || t === 'am' };
  });
}

// Every line's words against what was heard, in order (the longest match that keeps the order, with a
// number, the time or a letter counting more than a plain word). Returns what is missing, in words a
// person can read.
function compare(heard, lines) {
  const h = tokens(heard);
  const e = lines.flatMap((line, at) => expectedLine(line).map((x) => Object.assign(x, { at })));
  if (!e.length) return { ok: false, why: 'no expected words', extra: 0 };
  const weight = (x) => (x.must ? 3 : 1);
  const best = Array.from({ length: e.length + 1 }, () => new Array(h.length + 1).fill(0));
  for (let i = e.length - 1; i >= 0; i--) {
    for (let j = h.length - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], e[i].same.includes(h[j]) ? weight(e[i]) + best[i + 1][j + 1] : 0);
    }
  }
  let i = 0, j = 0, matched = 0;
  while (i < e.length && j < h.length) {
    if (e[i].same.includes(h[j]) && best[i][j] === weight(e[i]) + best[i + 1][j + 1]) { e[i].heard = true; matched++; i++; j++; }
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  const wrong = [];
  lines.forEach((line, at) => {
    const own = e.filter((x) => x.at === at), plain = own.filter((x) => !x.must), lost = own.filter((x) => !x.heard);
    const lostPlain = lost.filter((x) => !x.must).length;
    if (lost.some((x) => x.must) || lostPlain > plain.length / 4) wrong.push(`"${line}" lacks ${lost.map((x) => x.word).join(', ')}`);
  });
  const extra = h.length - matched;
  // Words nobody wrote: a voice that repeats a line, or a model that makes one up.
  if (extra > Math.max(3, Math.round(e.length / 8))) wrong.push(`${extra} words too many`);
  return { ok: wrong.length === 0, why: wrong.join('; '), extra };
}

// Why a model gave nothing, from Mako's own words. A failed download is always named as that. (A local
// ONNX Runtime file that is missing also says "Failed to fetch"; that is not the model's download.)
function describeFailure(said) {
  const s = String(said);
  if (/dynamically imported module|no available backend found/i.test(s)) return `model did not start: ${s}`;
  if (/failed to fetch|network ?error|err_[a-z_]+|could not locate file|unauthorized|forbidden|error \(\d{3}\)|while trying to load file/i.test(s)) return `model not downloaded: ${s}`;
  return s;
}

// ---- the running app ---------------------------------------------------------------------------------

const say = (text) => process.stdout.write(`    · ${text}\n`);
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

async function startMako(ctx) {
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
  // Off Windows only, so the script runs on a Linux or Mac PC too: a stand-in for powershell.exe, as in
  // brain-tab.js. CI uses the real PowerShell.
  if (!ctx.isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'), '#!/bin/sh\nexec /bin/sh -i\n', { mode: 0o755 });
  const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });
  await hideMissingCard(m);
  // waitFor, with the reason kept when it fails: '' when it came true.
  m.reason = (...a) => m.waitFor(...a).then(() => '', (e) => oneLine(e));
  return m;
}

// On a machine where Chromium offers WebGPU but there is no graphics card (GitHub's), a voice load that
// tries the card first leaves the processor build broken too, on `main` until PR #1110 merges. That fault
// has its own test there. Here such a machine's page is loaded again without WebGPU, which is how the
// page looks where Chromium doesn't offer it. A PC with a card is left alone.
async function hideMissingCard(m) {
  const missing = await m.page.evaluate(async () => !!navigator.gpu && !(await navigator.gpu.requestAdapter().catch(() => null)));
  if (!missing) return;
  await m.page.addInitScript(() => { delete Navigator.prototype.gpu; });
  await m.page.reload();
  const gone = await m.waitFor(() => !('gpu' in navigator) && !!window.ccTTS && !!window.ccSTT && /\S/.test(document.title), null, 'the page without WebGPU', STEP_MS).then(() => true, () => false);
  if (!gone) throw new Error('the page could not be loaded again without WebGPU');
  say('no graphics card here: WebGPU is hidden from the page, so the processor builds run');
}

// The rows of LINES' text on the screen: { from: { x, y }, to: { x, y } } in page pixels, or null.
const textCorners = ([first, last]) => {
  const t = [...terms.values()][0]; // eslint-disable-line no-undef
  const term = t && t.term, b = term && term.buffer.active;
  const screen = term && term.element && term.element.querySelector('.xterm-screen');
  if (!screen) return null;
  const r = screen.getBoundingClientRect(), cw = r.width / term.cols, ch = r.height / term.rows;
  let from = null, to = null, text = '', start = 0;
  for (let y = 0; y < b.length; y++) { // rows of one wrapped line are read as one
    const l = b.getLine(y), next = b.getLine(y + 1), wraps = !!(next && next.isWrapped);
    if (!l) continue;
    if (!l.isWrapped) { text = ''; start = y; }
    text += l.translateToString(!wraps);
    if (wraps) continue;
    if (text === first) { from = start; to = null; }
    if (text === last && from !== null) to = { y, width: text.length - (y - start) * term.cols };
  }
  if (from === null || !to || from < b.viewportY) return null;
  return {
    from: { x: r.left + cw * 0.2, y: r.top + (from - b.viewportY + 0.5) * ch },
    to: { x: r.left + cw * (to.width - 0.1), y: r.top + (to.y - b.viewportY + 0.5) * ch },
  };
};

// Every piece of sound in the order the player started it, and whether it played to its end.
const keepSound = () => {
  const blobs = new Map();
  const heard = window.__makoE2eHeard = [];
  const make = URL.createObjectURL.bind(URL), play = HTMLMediaElement.prototype.play;
  URL.createObjectURL = (b) => { const u = make(b); if (b && b.type === 'audio/wav') blobs.set(u, b); return u; };
  HTMLMediaElement.prototype.play = function () {
    const blob = blobs.get(this.src);
    if (blob) { const piece = { blob, ended: false }; heard.push(piece); this.addEventListener('ended', () => { piece.ended = true; }); }
    return play.call(this);
  };
};

// The kept pieces, one after the other, as one 16 kHz mono 16-bit recording in base64, and its length.
const joinSound = async () => {
  const buffers = [];
  const ac = new OfflineAudioContext(1, 1, 24000);
  for (const p of window.__makoE2eHeard) buffers.push(await ac.decodeAudioData(await p.blob.arrayBuffer()));
  const seconds = buffers.reduce((n, b) => n + b.duration, 0);
  const out = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * 16000)), 16000);
  let at = 0;
  for (const b of buffers) { const s = out.createBufferSource(); s.buffer = b; s.connect(out.destination); s.start(at); at += b.duration; }
  const pcm = (await out.startRendering()).getChannelData(0);
  const bytes = new Uint8Array(pcm.length * 2), view = new DataView(bytes.buffer);
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) { const v = Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767); peak = Math.max(peak, Math.abs(v)); view.setInt16(i * 2, v, true); }
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { base64: btoa(s), seconds, peak };
};

function readScenario(outFile) {
  return {
    id: 'read-aloud', steps: [], rows: ['S74'],
    title: 'text selected in a pane is read aloud by a real click, every line of it',
    async run(ctx) {
      const file = path.join(ctx.paths.root, 'lines.txt');
      fs.writeFileSync(file, LINES.join('\n') + '\n');
      const m = await startMako(ctx);
      await m.waitFor(() => !!window.ccTTS, null, 'the read-aloud module', STEP_MS);
      await m.page.click('.tab[data-tab="terminals"]');
      await m.page.click('#newTermShell');
      const pane = '#terminalGrid .xterm, #terminalDock .xterm';
      await m.waitFor((p) => !!document.querySelector(p), pane, 'a shell pane', STEP_MS);
      await m.waitFor(() => { const t = [...terms.values()][0]; return !!t && !!t.term.buffer.active.getLine(0) && t.term.buffer.active.getLine(0).translateToString(true) !== ''; }, null, 'the shell\'s prompt', STEP_MS); // eslint-disable-line no-undef
      await m.page.click(pane);
      await m.page.keyboard.type(ctx.isWindows ? `Clear-Host; Get-Content -LiteralPath '${file}'` : `clear; cat '${file}'`);
      await m.page.keyboard.press('Enter');
      const ends = [LINES[0], LINES[LINES.length - 1]];
      const shown = await m.reason(textCorners, ends, 'the lines in the pane', STEP_MS);
      if (!ctx.check('1: the pane shows the lines', !shown, shown)) return;

      const c = await m.page.evaluate(textCorners, ends);
      await m.page.mouse.move(c.from.x, c.from.y);
      await m.page.mouse.down();
      await m.page.mouse.move((c.from.x + c.to.x) / 2, c.to.y, { steps: 5 });
      await m.page.mouse.move(c.to.x, c.to.y, { steps: 5 });
      await m.page.mouse.up();
      const picked = await m.page.evaluate(() => [...terms.values()][0].term.getSelection()); // eslint-disable-line no-undef
      if (!ctx.check('1: a mouse drag selects exactly the lines', picked.replace(/\r\n/g, '\n').trim() === LINES.join('\n'), JSON.stringify(picked))) return;

      await m.page.evaluate(keepSound);
      const started = Date.now();
      await m.page.click('.spk');
      const late = await m.reason(() => {
        const t = document.getElementById('ttsStatus').textContent;
        return /^error/.test(t) || (t === '' && window.__makoE2eHeard.length > 0);
      }, null, 'the voice', MODEL_MS);
      const status = await m.page.evaluate(() => document.getElementById('ttsStatus').textContent);
      if (!ctx.check('1: a real click on the speaker button reads it, to the end', !late && !/^error/.test(status),
        late ? `${late}; Mako last showed "${status}"` : describeFailure(status.replace(/^error — /, '')))) return;
      const ended = await m.page.evaluate(() => window.__makoE2eHeard.map((p) => p.ended));
      ctx.check(`1: ${ended.length} pieces of sound were played, each to its end`, ended.length >= LINES.length && ended.every(Boolean), JSON.stringify(ended));
      const sound = await m.page.evaluate(joinSound);
      ctx.check('1: the sound is not silence', sound.peak > 1000 && sound.seconds > 5, `${sound.seconds.toFixed(1)} s, peak ${sound.peak}`);
      fs.writeFileSync(outFile, Buffer.from(sound.base64, 'base64'));
      say(`read ${secs(sound.seconds * 1000)} of speech with ${await m.page.evaluate(() => `${window.ccTTS.getVoice()} (${window.ccTTS.getBackend()})`)} in ${secs(Date.now() - started)}, voice download and playing included`);
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();
    },
  };
}

function writeDownScenario(soundFile) {
  return {
    id: 'written-down-again', steps: [], rows: ['S74'],
    title: 'Whisper writes the reading down, and no line, number or choice is missing',
    async run(ctx) {
      const m = await startMako(ctx);
      await m.waitFor(() => !!window.ccSTT, null, 'the dictation module', STEP_MS);
      const started = Date.now();
      // The answer is kept in the page and waited for from here, so a model that never answers is reported.
      await m.page.evaluate((base64) => {
        const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
        window.__makoE2eText = null; window.__makoE2eStage = '';
        window.ccSTT.transcribeVideoPcm(bytes, (d) => { window.__makoE2eStage = d; })
          .then((r) => { window.__makoE2eText = r; }, (e) => { window.__makoE2eText = { ok: false, error: 'threw', detail: String(e) }; });
      }, fs.readFileSync(soundFile).toString('base64'));
      const late = await m.reason(() => window.__makoE2eText !== null, null, 'the speech model', MODEL_MS);
      if (late) {
        // A busy or crashed page must not hang the report.
        const stage = await Promise.race([m.page.evaluate(() => window.__makoE2eStage).catch(() => null), new Promise((r) => setTimeout(r, 5000, null))]);
        ctx.check('2: the speech model answered in time', false, `${/download/i.test(stage || '') ? 'model not downloaded: stalled' : late}; it last said "${stage}"`);
        return;
      }
      const r = await m.page.evaluate(() => window.__makoE2eText);
      if (!ctx.check('2: the speech model wrote the sound down', r.ok === true, describeFailure(`${r.error}: ${r.detail}`))) return;
      say(`written down in ${secs(Date.now() - started)}, model download included (${await m.page.evaluate(() => window.ccSTT.getBackend())})`);
      say(`read:  ${LINES.join(' ')}`);
      say(`heard: ${r.text}`);
      const right = compare(r.text, LINES);
      ctx.check('2: every line, number, time and choice is there, in order', right.ok, right.why);
      if (right.ok) {
        const missed = LINES.filter((_, i) => compare(r.text, LINES.slice(0, i).concat('A line that was never read aloud, number 7.', LINES.slice(i))).ok);
        ctx.check('3: planted: a line that was not read is caught, wherever it stands', missed.length === 0, missed.join(' | '));
        const one = compare(r.text, LINES.map((l) => l.replace('#1121', '#1122')));
        if (ctx.check('3: planted: one wrong digit is caught', !one.ok)) say(`planted digit refused: ${one.why}`);
      }
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();
    },
  };
}

function parseArgs(argv) {
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error('--artifacts needs a folder');
      opts.artifactsDir = path.resolve(v);
    } else if (argv[i] === '--keep') opts.keep = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return opts;
}

// The sound as a file anyone can play, kept beside the pictures of a failed run.
function wavOf(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1'); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`read-aloud-roundtrip: ${e.message}\n`); return 2; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-read-aloud-'));
  const results = [];
  try {
    const sound = path.join(dir, 'sound.pcm');
    results.push(await runScenario(readScenario(sound), opts));
    if (fs.existsSync(sound)) {
      if (opts.artifactsDir) { fs.mkdirSync(opts.artifactsDir, { recursive: true }); fs.writeFileSync(path.join(opts.artifactsDir, 'read-aloud.wav'), wavOf(fs.readFileSync(sound))); }
      results.push(await runScenario(writeDownScenario(sound), opts));
    } else results.push({ id: 'written-down-again', checks: [], error: 'not run: nothing was read aloud', skipped: null });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nread aloud round trip: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`read-aloud-roundtrip crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { LINES, tokens, compare, describeFailure, parseArgs, wavOf, readScenario, writeDownScenario };
