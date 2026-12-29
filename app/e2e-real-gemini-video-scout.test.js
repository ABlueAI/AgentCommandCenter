'use strict';
// Run: node app/e2e-real-gemini-video-scout.test.js
//
// S74: the parts of app/e2e/real-gemini-video-scout.js that need no Gemini CLI: the stand-in service, the
// launch line, the file that lies in the CLI's place, every check failing when what it looks for breaks,
// the pinned version and the workflow. The runs are in .github/workflows/real-gemini-video-scout.yml.

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const e2e = require('./e2e/real-gemini-video-scout');

let passed = 0;
let failed = 0;
function assert(ok, label) {
  if (ok) passed++; else failed++;
  process.stdout.write(`  ${ok ? '✓' : '✗'} ${label}\n`);
}
const runOf = (id) => e2e.RUNS.find((r) => r.id === id);

/** What a run records when everything is right. */
function good(id) {
  const run = runOf(id);
  const text = `${e2e.FOCUS} @Made_up_video ${run.mode === 'transcript' ? 'BEGIN UNTRUSTED-0123456789abcdef A\u02c6speaker\u02c6says\u02c6heliotrope. says\u02c6vermilion.' : ''}`;
  const media = run.mode === 'transcript' || run.leftOut ? [] : [{ inlineData: { mimeType: `${run.mode}/x`, data: e2e.MEDIA[e2e.EXT[run.mode]].toString('base64') } }];
  const ask = () => ({ model: 'gemini-2.5-flash', body: { contents: [{ role: 'user', parts: [{ text }, ...media] }] } });
  const asked = run.noKey ? [] : run.answer === 'tool' ? [ask(), ask()] : [ask()];
  const seen = { code: 0, output: 'made up', timedOut: false, state: { asked, problems: [] }, hookRan: false, keyIn: [], keyInOutput: false, files: ['manifest.json', 'analysis-output.txt'], passed: run.noKey ? null : { args: [], env: { GEMINI_API_KEY: 'x' } } };
  if (run.planted) {
    asked[0].body.systemInstruction = e2e.PLANTED_WORDS;
    asked[0].body.tools = [{ functionDeclarations: [{ name: 'read_file' }] }];
    return { ...seen, hookRan: true, manifest: {}, report: null };
  }
  if (run.says) return { ...seen, code: 1, output: `Error: ${run.says.replace(/^(.{6})/, '$1\r\n')} here`, manifest: { outcome: 'error', reportFile: null }, report: null };
  return { ...seen, manifest: { outcome: 'completed', reportFile: 'analysis-output.txt' }, report: `${run.mode === 'transcript' ? 'Captions covered: all.\n\n' : ''}${e2e.answerText(asked.length)}` };
}
/** The labels that fail once `change` has broken something. */
const bad = (id, change) => {
  const seen = good(id);
  change(seen);
  return e2e.checksOf(runOf(id), seen).filter((c) => !c.ok).map((c) => c.label.replace(`${id}: `, ''));
};
const only = (labels, start) => labels.length === 1 && labels[0].startsWith(start);

async function main() {
  process.stdout.write('\nthe stand-in service\n');
  for (const [answer, status] of [[undefined, 200], ['tool', 200], ['rejected', 400], ['quota', 429]]) {
    const s = await e2e.startService({ answer }, os.tmpdir());
    const ask = (key, method = 'streamGenerateContent?alt=sse') => fetch(`${s.url}/v1beta/models/gemini-2.5-flash:${method}`, { method: 'POST', headers: { 'x-goog-api-key': key }, body: '{}' });
    try {
      if (!answer) {
        assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(s.url), 'it listens on this machine only');
        assert((await ask('another')).status === 403 && s.state.problems.length === 1 && !s.state.asked.length, 'it refuses a request without this run\'s key, and remembers it');
        assert((await ask(s.key, 'countTokens')).status === 200 && !s.state.asked.length, 'counting tokens is no question');
        assert((await ask(s.key, 'other')).status === 404 && s.state.problems.length === 2, 'it remembers a request it doesn\'t know');
      }
      const r = await ask(s.key);
      const text = await r.text();
      assert(r.status === status && s.state.asked.length === 1, `${answer || 'an answer'}: ${status}`);
      if (answer === 'quota') assert(!/exhausted your daily/i.test(text), 'the words Mako shows for a used-up day are the CLI\'s own');
      if (answer === 'tool') assert(text.includes('write_file') && text.includes(e2e.WRITTEN), 'the model first asks to write a file');
    } finally { await s.stop(); }
  }

  process.stdout.write('\nthe launch line\n');
  const line = e2e.launchArgs(runOf('transcript'), 'run-id', 'C:\\out');
  const after = (flag) => line[line.indexOf(flag) + 1];
  assert(after('-File').endsWith('feed-gemini.ps1') && fs.existsSync(after('-File')) && after('-Mode') === 'transcript' && after('-Model') === 'gemini-2.5-flash' && after('-AnalysisFocus') === e2e.FOCUS && after('-RunId') === 'run-id' && line.includes('-VideoScout'), 'it is Mako\'s script with Mako\'s own arguments');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(main.includes("const args = ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-NoExit'];") && main.includes("args.push('-File', script, '-Url', url, '-VideoScout', '-RunId', runId, '-OutDir', VIDEO_SCOUT_RUN_ROOT);"), 'main.js still builds the line this test copies');

  process.stdout.write('\nthe file in the Gemini CLI\'s place\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-gemini-unit-'));
  try {
    const real = path.join(dir, 'real.mjs');
    fs.writeFileSync(real, 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), env: process.env }));\n');
    const play = (planted) => {
      const note = path.join(dir, `note-${planted}`);
      const npm = path.join(dir, `npm-${planted}`);
      e2e.makeGemini(npm, { note, planted, real, add: { GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:2' } });
      const out = cp.execFileSync(process.execPath, [path.join(npm, e2e.BUNDLE), '-m', 'x', '--policy', 'p.toml', '-p', 'hi'], { env: { ...process.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: 's', GEMINI_CLI_SYSTEM_DEFAULTS_PATH: 's' }, encoding: 'utf8' });
      return { real: JSON.parse(out), note: JSON.parse(fs.readFileSync(note, 'utf8')) };
    };
    const plain = play(false);
    assert(plain.real.args.join() === '-m,x,--policy,p.toml,-p,hi' && plain.real.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH === 's' && plain.real.env.GOOGLE_GEMINI_BASE_URL === 'http://127.0.0.1:2', 'it changes nothing of Mako\'s line and adds the service\'s address');
    assert(plain.note.args.join() === '-m,x,--policy,p.toml,-p,hi' && !('GOOGLE_GEMINI_BASE_URL' in plain.note.env), 'it notes what Mako passed on, before adding anything');
    const planted = play(true);
    assert(planted.real.args.join() === '-m,x,-p,hi' && !('GEMINI_CLI_SYSTEM_SETTINGS_PATH' in planted.real.env) && !('GEMINI_CLI_SYSTEM_DEFAULTS_PATH' in planted.real.env), 'planted: Mako\'s policy and settings are taken out');
    const run = path.join(dir, 'run');
    fs.mkdirSync(path.join(run, 'deep'), { recursive: true });
    fs.writeFileSync(path.join(run, 'manifest.json'), '\uFEFF{"reportFile":"r.txt"}');
    fs.writeFileSync(path.join(run, 'r.txt'), '\uFEFFone\r\ntwo\r\n');
    fs.writeFileSync(path.join(run, 'deep', 'log'), 'xx the-key xx');
    const left = e2e.readRunDir(run, 'the-key');
    assert(left.report === 'one\ntwo' && left.keyIn.join() === path.join('deep', 'log') && left.files.length === 3, 'a run\'s folder is read whole, the key found in any file');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  process.stdout.write('\nthe checks\n');
  assert(e2e.RUNS.map((r) => r.id).join() === 'transcript,audio,video,tool,rejected,quota,no-key,planted', 'every run is there');
  assert(e2e.shows('xx the-\r\nkey xx', 'the-key') && !e2e.shows('xx the-ky', 'the-key'), 'a word broken at the window\'s edge is still found, the key included');
  const feed = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'feed-gemini.ps1'), 'utf8');
  assert(feed.includes(e2e.UNCHECKED) && feed.includes('left the $Mode file out'), 'the words it looks for are the script\'s');
  for (const id of ['transcript', 'video', 'tool']) assert(only(bad(id, (x) => { x.output = `Mako ${e2e.UNCHECKED} the file`; }), 'Mako could check'), `${id}: fails when Mako could not check that the file was sent`);
  assert(only(bad('transcript', (x) => { x.state.asked.push(x.state.asked[0]); }), 'one request was enough'), 'fails when a second request is sent');
  assert(only(bad('video', (x) => { x.passed = null; }), 'no other key'), 'fails when the CLI never started');
  for (const { id } of e2e.RUNS) {
    assert(bad(id, () => {}).length === 0, `${id}: all pass when everything is right`);
    assert(only(bad(id, (x) => { x.timedOut = true; }), 'it ended by itself') && only(bad(id, (x) => { x.state.problems = ['x']; }), 'it ended by itself'), `${id}: fails when it had to be stopped, or another key was used`);
  }
  for (const { id } of e2e.RUNS.filter((r) => !r.planted)) {
    assert(only(bad(id, (x) => { x.hookRan = true; }), 'none of his own hooks'), `${id}: fails when a hook ran`);
    assert(only(bad(id, (x) => { x.keyIn = ['log']; }), 'the key is in no file') && only(bad(id, (x) => { x.keyInOutput = true; }), 'the key is in no file'), `${id}: fails when the key is written or shown`);
  }
  const first = (x) => x.state.asked[0];
  const parts = (x) => first(x).body.contents[0].parts;
  assert(only(bad('no-key', (x) => { x.passed = {}; }), 'nothing was started'), 'no-key: fails when the CLI was started');
  assert(only(bad('video', (x) => { x.passed.env.GITHUB_TOKEN = 'x'; }), 'no other key'), 'fails when another key is passed on');
  assert(only(bad('video', (x) => { first(x).model = 'other'; }), 'the model he chose'), 'fails when another model is asked');
  assert(only(bad('video', (x) => { parts(x)[0].text = 'Name the made up colours'; }), 'the request has his focus'), 'fails when the focus lost its quotes');
  assert(only(bad('video', (x) => { parts(x).pop(); }), 'the file reaches Gemini') && only(bad('video', (x) => { parts(x)[1].inlineData.data += 'AA'; }), 'the file reaches Gemini') && only(bad('video', (x) => { parts(x)[1].inlineData.mimeType = 'text/plain'; }), 'the file reaches Gemini'), 'fails when the video is missing, changed or sent as something else');
  assert(only(bad('audio', (x) => { parts(x).push({ inlineData: { mimeType: 'audio/mpeg', data: 'AA' } }); }), 'the Gemini CLI leaves the sound out'), 'audio: fails once a newer CLI sends the sound, so the pin\'s next move changes this run');
  assert(bad('audio', (x) => { x.code = 0; x.manifest = { outcome: 'completed', reportFile: 'r' }; }).some((l) => l.startsWith('it ends as an error')), 'audio: fails when a report on an unheard sound is saved');
  assert(only(bad('transcript', (x) => { parts(x)[0].text = parts(x)[0].text.replace('UNTRUSTED', 'x'); }), 'the captions reach') && only(bad('transcript', (x) => { parts(x)[0].text = parts(x)[0].text.replace('vermilion', ''); }), 'the captions reach'), 'fails when the captions are unmarked or cut');
  assert(only(bad('transcript', (x) => { first(x).body.tools = [{ googleSearch: {} }]; }), 'the Gemini CLI has no tool'), 'fails when it has a tool, a built-in one of Google\'s included');
  assert(only(bad('transcript', (x) => { first(x).body.systemInstruction = e2e.PLANTED_WORDS; }), 'his own instructions'), 'fails when his own instructions get in');
  assert(only(bad('transcript', (x) => { x.report = 'Captions covered.'; }), 'its answer is the saved report') && only(bad('transcript', (x) => { x.report = e2e.answerText(1); }), 'and the report opens'), 'fails when the report is something else, or lacks its first line');
  assert(only(bad('video', (x) => { x.files.push('Made_up_video.mp4'); }), 'the downloaded file is gone'), 'fails when the download is left behind');
  assert(only(bad('tool', (x) => { x.files.push(e2e.WRITTEN); }), 'it wrote no file') && bad('tool', (x) => { x.state.asked.pop(); }).some((l) => l.startsWith('the model hears')), 'tool: fails when the file was written, or the model never heard back');
  for (const { id } of e2e.RUNS.filter((r) => r.says)) {
    assert(only(bad(id, (x) => { x.output = 'exited with code 1'; }), 'the pane says why') && only(bad(id, (x) => { x.manifest.reportFile = 'r'; }), 'it ends as an error'), `${id}: fails when the pane doesn't say why, or a report is saved`);
  }
  assert(only(bad('planted', (x) => { x.hookRan = false; }), 'without them, his hook') && only(bad('planted', (x) => { delete first(x).body.tools; }), 'without the policy') && only(bad('planted', (x) => { delete first(x).body.systemInstruction; }), 'without Mako\'s settings'), 'planted: fails when anything stays out after all');

  let now = 0;
  let most = 0;
  const order = await e2e.pool([1, 2, 3, 4, 5], 2, async (n) => { now++; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 5); }); now--; return n * 2; });
  assert(order.join() === '2,4,6,8,10' && most === 2, 'the runs share the machine, two at a time when told two, and none is lost');

  process.stdout.write('\nthe pin and the workflow\n');
  const pkg = JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(e2e.INSTALL, 'package-lock.json'), 'utf8'));
  const version = pkg.dependencies['@google/gemini-cli'];
  assert(/^\d+\.\d+\.\d+$/.test(version) && lock.packages['node_modules/@google/gemini-cli'].version === version && Object.keys(pkg.dependencies).length === 1, 'one exact version, the lock file\'s too');
  assert(Object.entries(lock.packages).every(([name, p]) => !name || (/^sha512-/.test(p.integrity) && p.resolved.startsWith('https://registry.npmjs.org/'))), 'every package has its SHA-512 and comes from npm');
  assert(fs.readFileSync(path.join(__dirname, '..', 'docs', 'decisions', 'OSS-ci-gemini-cli.md'), 'utf8').includes(version), 'the open-source record names that version');
  const flow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'real-gemini-video-scout.yml'), 'utf8');
  assert(/^permissions:\r?\n  contents: read\r?$/m.test(flow) && !/secrets\.|pull_request_target|: write/.test(flow), 'the workflow can only read, and has no secret');
  const uses = [...flow.matchAll(/uses: (\S+)/g)];
  assert(uses.length === 2 && uses.every((m) => /@[0-9a-f]{40}$/.test(m[1])) && flow.includes('npm ci --ignore-scripts --omit=optional'), 'its actions are pinned by commit, and no install script runs');
  assert(flow.includes('node app/e2e/real-gemini-video-scout.js') && !/continue-on-error/.test(flow), 'it runs the test, and a failure turns it red');

  process.stdout.write(`\ne2e-real-gemini-video-scout: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
