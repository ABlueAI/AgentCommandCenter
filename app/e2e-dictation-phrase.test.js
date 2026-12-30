'use strict';
// Run: node app/e2e-dictation-phrase.test.js
// S74: the parts of app/e2e/dictation-phrase.js that need no Electron and no speech model: the word by
// word comparison, the wording of a failed download, the WAV handling, the fake microphone's switch in
// isolated-profile.js, and the CI steps. The dictation itself runs in CI's Windows e2e job.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const D = require('./e2e/dictation-phrase.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

process.stdout.write('\nthe comparison\n');
assert(D.compareWords(' please open the Brain Tab, and read the evening summary aloud', D.PHRASE).ok, 'capitals and punctuation don\'t count');
const wrong = D.compareWords(D.PHRASE, D.WRONG_PHRASE);
assert(!wrong.ok && /heard "evening", expected "morning"/.test(wrong.why), 'one different word fails, and both words are named');
assert(D.wordsOf(D.PHRASE).filter((w, i) => w !== D.wordsOf(D.WRONG_PHRASE)[i]).length === 1, 'the planted phrase differs in exactly one word');
assert(!D.compareWords(D.PHRASE.replace(' aloud', ''), D.PHRASE).ok, 'a missing last word fails');
assert(!D.compareWords(D.PHRASE.replace('open ', ''), D.PHRASE).ok, 'a missing word in the middle fails');
assert(!D.compareWords(`${D.PHRASE} Thank you.`, D.PHRASE).ok, 'an added word fails');
assert(!D.compareWords('', D.PHRASE).ok && !D.compareWords('', '').ok, 'no words at all never pass, not even against nothing');

process.stdout.write('\nwhy there is no text\n');
assert(/^model not downloaded: /.test(D.describeFailure('speech model failed to initialize (webgpu: Failed to fetch; wasm: Failed to fetch)')), 'a failed download is named "model not downloaded"');
assert(/^model not downloaded: /.test(D.describeFailure('speech model failed to initialize (wasm: Could not locate file: "https://huggingface.co/x".)')), 'so is a missing file');
assert(/^model did not start: /.test(D.describeFailure('speech model failed to initialize (wasm: no available backend found)')), 'a model that downloaded but did not start is not called a download failure');
assert(D.describeFailure('No speech was recognized. Try again.') === 'No speech was recognized. Try again.', 'Mako\'s other errors keep their own words');
assert(/^model did not start: /.test(D.describeFailure('speech model failed to initialize (wasm: no available backend found. ERR: [wasm] TypeError: Failed to fetch dynamically imported module: file:///x)')), 'a missing local file is not called a download failure');
assert(/^model not downloaded: stalled; .*43%/.test(D.describeStall({ why: 'timeout', crashed: false, last: 'loading — downloading encoder_model.onnx — 43%' })), 'a download that stalls is named as one, with how far it got');
assert(/^the page crashed/.test(D.describeStall({ why: 'x', crashed: true, last: null })), 'a crashed page is named as a crash');
assert(/^timeout; .*transcribing/.test(D.describeStall({ why: 'timeout', crashed: false, last: 'transcribing — Whisper' })), 'a slow transcription is not called a download failure');

process.stdout.write('\nthe Logs check\n');
assert(D.holdsWords(`[stt] x\n${D.PHRASE}`, D.PHRASE) && D.holdsWords('said: read the evening summary', D.PHRASE), 'the whole phrase, or four words of it, is found');
assert(!D.holdsWords('[stt] dictation requested, the brain tab', D.PHRASE) && !D.holdsWords('anything', ''), 'a word or two is not a leak');

process.stdout.write('\nthe recording\n');
function wav(seconds, level, rate = 24000) {
  const data = Buffer.alloc(Math.round(seconds * rate) * 2);
  for (let i = 0; i < data.length; i += 2) data.writeInt16LE((i / 2) % 40 < 20 ? level : -level, i);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
assert(Math.abs(D.checkRecording(wav(3, 8000)).seconds - 3) < 0.001, 'a 3 second recording is taken');
assert(throws(() => D.checkRecording(wav(3, 10)), /almost silent/), 'a silent one is refused');
assert(throws(() => D.checkRecording(wav(0.5, 8000)), /0\.5 s long/), 'a cut-off one is refused');
assert(throws(() => D.checkRecording(wav(3, 8000).subarray(0, 5000)), /cut short/) && throws(() => D.checkRecording(Buffer.from('nope')), /not a WAV/), 'a broken file is refused');
const padded = D.readWav(D.padWav(wav(3, 8000), 1500, 1000));
assert(Math.abs(padded.seconds - 5.5) < 0.001 && padded.rate === 24000, 'silence is added before and after it, at the same rate');
assert(padded.data.subarray(0, 72000).every((b) => b === 0) && padded.data.readInt16LE(72000) === 8000, 'the phrase starts right after the 1.5 seconds of silence');
if (fs.existsSync(D.FIXTURE)) {
  let ok = true;
  try { D.checkRecording(fs.readFileSync(D.FIXTURE)); } catch { ok = false; }
  assert(ok, 'the recording kept in the repository is usable');
}

process.stdout.write('\nthe fake microphone (isolated-profile.js)\n');
function preload(env, features) {
  const switches = { 'disable-features': features };
  const app = { setPath() {}, commandLine: { appendSwitch: (k, v) => { switches[k] = v; }, getSwitchValue: (k) => switches[k] || '' } };
  const file = require.resolve('./e2e/isolated-profile.js');
  const load = Module._load, saved = Object.assign({}, process.env), realFetch = globalThis.fetch;
  Module._load = function (id, ...rest) { return id === 'electron' ? { app } : load.call(this, id, ...rest); };
  delete require.cache[file];
  for (const k of Object.keys(process.env)) if (/^MAKO_E2E_/.test(k)) delete process.env[k];
  Object.assign(process.env, env);
  try { require(file); return switches; } finally {
    Module._load = load; globalThis.fetch = realFetch; delete require.cache[file];
    for (const k of Object.keys(process.env)) if (/^MAKO_E2E_/.test(k)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-other-'));
try {
  const base = { MAKO_E2E_APPDATA: root, MAKO_E2E_HOME: root };
  const file = path.join(root, 'phrase.wav'), far = path.join(outside, 'phrase.wav');
  fs.writeFileSync(file, 'x'); fs.writeFileSync(far, 'x');
  const on = preload(Object.assign({ MAKO_E2E_FAKE_AUDIO: file }, base), 'Kept');
  assert(on['use-file-for-fake-audio-capture'] === `${path.resolve(file)}%noloop`, 'the file is played once, not in a loop');
  assert(on['disable-features'] === 'Kept,AudioServiceSandbox', 'only the audio service\'s sandbox is off, and a feature list already set is kept');
  const off = preload(base, '');
  assert(!('use-file-for-fake-audio-capture' in off) && !off['disable-features'], 'without it, neither switch is set');
  assert(throws(() => preload(Object.assign({ MAKO_E2E_FAKE_AUDIO: far }, base), ''), /not inside a mako-e2e-/), 'a file outside the test\'s own folder is refused');
} finally {
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true });
}

process.stdout.write('\nthe script and its CI steps\n');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'dictation-phrase.js'), 'utf8');
assert((src.match(/page\.click\('#sttMic'/g) || []).length === 2, 'Dictate and Stop are real clicks');
assert(throws(() => D.parseArgs(['--model-cache', '--keep']), /needs a folder/) && throws(() => D.parseArgs(['--skip']), /unknown argument/), 'a wrong argument is refused');
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
const steps = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:')).split(/\n(?=      - )/);
const at = (re) => steps.findIndex((s) => re.test(s));
const run = at(/run: node e2e\/dictation-phrase\.js --artifacts e2e-artifacts --model-cache /);
assert(run > at(/first-window-smoke\.js --apps-pane/) && at(/first-window-smoke\.js --apps-pane/) > 0, 'CI\'s Windows e2e job runs it, right after the first-window steps');
const limit = Number((steps[run].match(/timeout-minutes: (\d+)/) || [])[1]);
assert(D.recordingScenario('x').timeoutMs + D.dictationScenario('x', null).timeoutMs <= (limit - 2) * 60000, 'the script gives up, with its reason, at least 2 minutes before CI would cut it off');
assert(limit > 0 && !/\n        if:/.test(steps[run]), 'with its own time limit, on every run');
assert(/uses: actions\/cache\/restore@[0-9a-f]{40} # v/.test(steps[run - 1]) && /mako-speech-model$/m.test(steps[run - 1]), 'the step before it brings back the saved speech model');
assert(/uses: actions\/cache\/save@[0-9a-f]{40} # v/.test(steps[run + 1]) && !/always\(\)|failure\(\)/.test(steps[run + 1]), 'the step after it saves the model, only when the dictation passed');

process.stdout.write(`\ne2e-dictation-phrase: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
