'use strict';
// Run: node app/e2e-read-aloud-roundtrip.test.js
// S74: the parts of app/e2e/read-aloud-roundtrip.js that need no Electron and no model: numbers read as
// words or digits, what the comparison lets pass and what it doesn't, and the CI job.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const R = require('./e2e/read-aloud-roundtrip.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const one = (text) => R.tokens(text).join('|');

async function run() {
  process.stdout.write('\nnumbers, as words or digits\n');
  for (const [text, want] of [
    ['#1110', '1110'], ['hash eleven ten', '1110'], ['11-10', '1110'], ['1,110', '1110'], ['Number 11 10', '1110'],
    ['one thousand one hundred and ten', '1110'], ['eleven hundred ten', '1110'], ['eleven twenty-one', '1121'], ['11 21', '1121'],
    ['one thousand four', '1004'], ['ten oh four', '1004'], ['nine hundred eighty-two', '982'], ['nine eighty two', '982'],
    ['8:03 PM', '803|pm'], ['8.03 p.m.', '803|pm'], ['eight oh three PM', '803|pm'], ['8:03pm', '803|pm'],
    ['#1004, #982', '1004|982'], ['one thousand four, nine hundred eighty two', '1004|982'], ['hash ten oh four hash nine eighty two', '1004|982'], ['has 1004 has 982', 'has|1004|has|982'], ['oh and no', 'oh|and|no'],
  ]) assert(one(text) === want, `"${text}" is ${want} (got ${one(text)})`);

  process.stdout.write('\nwhat passes\n');
  const text = R.LINES.join(' ');
  assert(R.compare(text, R.LINES).ok, 'the text itself');
  const spoken = 'merge order hash eleven ten then hash eleven twenty one any order hash one thousand four hash nine hundred eighty two. The evening list is ready at eight oh three p.m. A, merge all of them tonight. Be, wait until tomorrow morning. See, close the older pull request.';
  assert(R.compare(spoken, R.LINES).ok, `everything written as words, and choices as words that sound the same (${R.compare(spoken, R.LINES).why})`);
  assert(R.compare(text.replace('evening', 'even'), R.LINES).ok, 'one misheard plain word in a line');

  assert(R.compare(text.replace(/#/g, 'has '), R.LINES).ok, `every "hash" written as another word (${R.compare(text.replace(/#/g, 'has '), R.LINES).why})`);
  const slips = text.replace('any', 'many').replace('evening', 'even').replace('all', 'small').replace('until', 'an till').replace('older', 'elder');
  assert(R.compare(slips, R.LINES).ok, `one misheard plain word in every line (${R.compare(slips, R.LINES).why})`);
  // What the real models wrote on GitHub's Windows machine on 2026-12-28 (the job on 307289c4).
  const real = 'Merge order, hash 1110, then hash 1121, any order, hash 1004, hash 982. The evening list is ready at 8.03 p.m. A merge all of them tonight. Be wait until tomorrow morning. See close the older pull request.';
  assert(R.compare(real, R.LINES).ok, 'the first real reading');

  process.stdout.write('\nwhat fails\n');
  for (const line of R.LINES) assert(!R.compare(`${text} ${line}`, R.LINES).ok, `a line read twice: ${line}`);
  assert(/a number nobody wrote: 1121/.test(R.compare(text.replace('Wait', 'Wait 1121'), R.LINES).why), 'one number too many');
  assert(/5 words too many/.test(R.compare(`${text} and so on and on`, R.LINES).why) && R.compare(`${text} and so on then`, R.LINES).ok, 'five words too many; four pass');
  for (const line of R.LINES) {
    const r = R.compare(text.replace(line, ''), R.LINES);
    assert(!r.ok && r.why.includes(line), `a missing line: ${line}`);
  }
  for (const lost of ['#1110', '#1121', '#1004', '#982', '8:03', 'PM', '(a)', '(b)', '(c)']) {
    assert(!R.compare(text.replace(lost, ''), R.LINES).ok, `a missing ${lost}`);
  }
  assert(!R.compare(text.replace('#1121', '#1112'), R.LINES).ok, 'a wrong number');
  assert(!R.compare(R.LINES.slice().reverse().join(' '), R.LINES).ok, 'the lines in the wrong order');
  assert(!R.compare(text.replace('tomorrow morning', 'a while'), R.LINES).ok, 'two of a line\'s four plain words wrong');
  assert(!R.compare('', R.LINES).ok && !R.compare('', []).ok, 'nothing heard, or nothing expected');

  process.stdout.write('\nMako\'s own cleaning keeps each line a piece of its own\n');
  const { cleanText, chunksOf } = await import(pathToFileURL(path.join(__dirname, 'renderer', 'tts-text.js')));
  assert(chunksOf(cleanText(R.LINES.join('\n'))).length === R.LINES.length, 'one piece of sound for each line, so a lost piece is a lost line');

  process.stdout.write('\nreasons, arguments and the CI job\n');
  assert(/^model not downloaded: /.test(R.describeFailure('failed: speech model failed to initialize (wasm: Failed to fetch)')), 'a failed download is named as one');
  assert(/^model did not start: /.test(R.describeFailure('no available backend found. ERR: [webgpu] TypeError: Failed to fetch dynamically imported module')), 'a model that did not start is not');
  assert(/^model not downloaded: /.test(R.describeFailure('voice model failed to initialize (webgpu: no available backend found. ERR: x; wasm: Failed to fetch)')), 'a failed download is named even when the other backend failed for another reason');
  assert(/^model not downloaded, or still loading: /.test(R.describeStall('timeout', 'loading — first run downloads the voice model (WebGPU ~326MB; WASM ~92MB)…')) && ['loading — webgpu unavailable — using wasm…', 'webgpu unavailable — using wasm…', 'fetching encoder.onnx…', 'initializing wasm — first use downloads ~1.1 GB…', 'encoder.onnx complete'].every((last) => /^model not downloaded/.test(R.describeStall('timeout', last))), 'so is a download that stalls');
  assert(/^timeout; Mako last/.test(R.describeStall('timeout', 'Whisper large-v3-turbo · wasm/q8')) && /did not answer/.test(R.describeStall('timeout', null)), 'a slow model, or a page that is gone, is not');
  const result = (...details) => ({ error: null, checks: details.map((detail) => ({ ok: detail === '', detail })) });
  assert(R.onlyDownloadFailed(result('', 'model not downloaded: x')) && !R.onlyDownloadFailed(result('', '')) && !R.onlyDownloadFailed(result('model not downloaded: x', 'y'))
    && !R.onlyDownloadFailed(result('model not downloaded, or still loading: x')) && !R.onlyDownloadFailed({ error: 'threw', checks: [] }), 'only a failed download gets a second try');
  assert(throws(() => R.parseArgs(['--artifacts']), /needs a folder/) && throws(() => R.parseArgs(['--skip']), /unknown argument/), 'a wrong argument is refused');
  const wav = R.wavOf(Buffer.alloc(320));
  assert(wav.length === 364 && wav.readUInt32LE(24) === 16000 && wav.readUInt32LE(40) === 320, 'the kept sound is a 16 kHz WAV');
  const src = fs.readFileSync(path.join(__dirname, 'e2e', 'read-aloud-roundtrip.js'), 'utf8');
  assert(/page\.mouse\.down\(\)/.test(src) && /page\.click\('\.spk'\)/.test(src) && !/ccTTS\.speak\(/.test(src), 'the text is selected and read by real mouse events, never by calling the voice');
  const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = (ci.split(/^  read-aloud:$/m)[1] || '').split(/^  [a-z][\w-]*:$/m)[0];
  assert(/^    runs-on: windows-latest$/m.test(job) && /run: node e2e\/read-aloud-roundtrip\.js --artifacts e2e-artifacts$/m.test(job), 'CI runs it in its own Windows job');
  assert(!/continue-on-error|permissions:|secrets\./.test(job), 'the job may not hide a failure, and gets no extra permission or secret');
  const limit = Number((job.match(/^        timeout-minutes: (\d+)$/m) || [])[1]);
  assert(limit >= 18, 'its step\'s limit leaves room for both 4-minute halves and a second try of each, so a slow run is reported with its reason');

  process.stdout.write(`\ne2e-read-aloud-roundtrip: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}
run().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
