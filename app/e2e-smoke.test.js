'use strict';
// Run: node app/e2e-smoke.test.js
//
// S72 pins for the e2e smoke test (app/e2e/first-window-smoke.js), so it can't quietly weaken:
//   1. its verdict fails on each broken piece of the first window, and passes only when all hold;
//   2. the CI job exists, runs on Windows with a timeout, runs both negative controls with
//      --expect-fail before the real check, and runs the real check without it;
//   3. Playwright is pinned to one exact version, in package.json and the lockfile, with the
//      integrity recorded in docs/decisions/OSS-e2e-playwright.md;
//   4. the two broken fixture apps exist;
//   5. its speech-runtime step (#274) checks the same folders and files the renderer uses.
// The smoke run itself launches Electron, so it runs in its own CI job, not here.

const fs = require('fs');
const path = require('path');
const smoke = require('./e2e/first-window-smoke.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const repoRoot = path.join(__dirname, '..');
// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching on "\n".
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

process.stdout.write('\nthe verdict\n');
const url = smoke.entryUrlFor(__dirname);
const good = {
  expectedUrl: url, url, windowOpened: true, bridge: true, repoPicker: true, speechRuntime: true, pageErrors: [],
  title: 'Mako (dev) 1.0.0 · main@abc1234',
};
assert(smoke.verdict(good).ok === true, 'a fully booted first window passes');
const broken = {
  'no launch': { launchError: 'socket hang up' },
  'no window': { windowOpened: false, windowError: 'Timeout' },
  'wrong page': { url: 'file:///C:/other.html' },
  'no bridge': { bridge: false },
  'boot stopped (plain title)': { title: 'Mako' },
  'app.js\'s build-info fallback title': { title: 'Mako · build unknown' },
  'a dev-tagged fallback title': { title: 'Mako (dev) · build unknown' },
  'stable copy title (not the dev profile)': { title: 'Mako 1.0.0 · main@abc1234' },
  'no repo picker': { repoPicker: false },
  'an uncaught page error': { pageErrors: ['TypeError: x is undefined'] },
  'the hard timeout': { hardTimeout: true },
  'the local speech runtime blocked': { speechRuntime: '../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs did not import: blocked' },
  'the speech runtime step never ran': { speechRuntime: undefined },
  'a step that threw (with every check otherwise passing)': { stepErrors: [{ step: 'checking window.cc', error: 'Target page closed' }] },
  'an unhandled rejection (with every check otherwise passing)': { unhandled: ['Process failed to launch!'] },
};
for (const [name, change] of Object.entries(broken)) {
  const v = smoke.verdict(Object.assign({}, good, change));
  assert(v.ok === false && v.failures.length > 0, `fails on ${name} (${v.failures[0] || 'no failure'})`);
}
assert(smoke.titleShowsBoot('Mako (dev) · abc1234') && smoke.titleShowsBoot('Mako (dev) 1.0.0 · commit unknown'),
  'the boot title matches build-info.js labels with or without a version');
{
  // #443: an unhandled rejection (Playwright's launch when the app exits at once) is recorded and
  // reported by the verdict, and the script keeps running to its own exit code: it neither crashes
  // nor passes.
  const v = smoke.verdict(Object.assign({}, good, { unhandled: ['Process failed to launch!'] }));
  assert(v.failures.includes('unhandled rejection: Process failed to launch!'), 'an unhandled rejection is reported by name');
  const src = read('app', 'e2e', 'first-window-smoke.js');
  assert(/RIGHT_PANEL_WIDTHS = Object\.freeze\(\[1280, 1600, 1920\]\)/.test(src) && /for \(const width of RIGHT_PANEL_WIDTHS\)/.test(src), 'S18: the right panel is measured at 1280, 1600 and 1920 wide');
  const mainBlock = src.slice(src.indexOf('if (require.main === module) {'));
  assert(mainBlock.indexOf("process.on('unhandledRejection', recordUnhandledRejection);") !== -1
    && mainBlock.indexOf("process.on('unhandledRejection'") < mainBlock.indexOf('main()'),
    'the script records unhandled rejections before main() runs');
  assert(src.indexOf('obs.unhandled = unhandledRejections.slice();') !== -1
    && src.indexOf('obs.unhandled = unhandledRejections.slice();') < src.indexOf('const result = verdict(obs);'),
    'the rejections recorded during the run reach the verdict');
  // A rejection recorded after the verdict (screenshot, close, or one Node reports after run()
  // returned) still fails the run; main() applies this after one more turn of the event loop.
  const passed = { ok: true, failures: [], unhandledSeen: 0 };
  assert(smoke.withLateRejections(passed, [], 0) === passed, 'no late rejection: the report is unchanged');
  const lateRun = smoke.withLateRejections(passed, ['closing failed'], 0);
  assert(lateRun.ok === false && lateRun.failures.includes('unhandled rejection after the verdict: closing failed'),
    'a rejection after the verdict turns a pass into a named failure');
  const counted = smoke.withLateRejections({ ok: false, failures: ['unhandled rejection: a'], unhandledSeen: 1 }, ['a'], 1);
  assert(counted.failures.length === 1, 'a rejection the verdict already counted is not counted twice');
  assert(/const ran = await run\(opts\);\s*\n\s*await new Promise\(\(r\) => setImmediate\(r\)\);\s*\n\s*const report = writeReport\(opts, withLateRejections\(ran, unhandledRejections, ran\.unhandledSeen\)\);/
    .test(src.replace(/\r\n/g, '\n')), 'main() waits one turn, then adds late rejections and writes the report file before printing and exiting');
  // Issue #624: the report file holds the final verdict, written once after the late rejections.
  {
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-'));
    try {
      const final = smoke.writeReport({ artifactsDir: dir }, lateRun);
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'smoke-report.json'), 'utf8'));
      assert(final === lateRun && written.ok === false
        && written.failures.includes('unhandled rejection after the verdict: closing failed'),
      'the written report carries the late rejection and "ok": false');
      smoke.writeReport({ artifactsDir: dir, brainTab: true }, passed);
      assert(JSON.parse(fs.readFileSync(path.join(dir, 'brain-tab-report.json'), 'utf8')).ok === true,
        'the brain-tab run writes its own report file');
      const noDir = smoke.writeReport({ artifactsDir: null }, passed);
      assert(noDir === passed, 'without --artifacts nothing is written and the report is unchanged');
      const blocked = smoke.writeReport({ artifactsDir: path.join(dir, 'smoke-report.json') }, passed);
      assert(typeof blocked.artifactsError === 'string' && blocked.artifactsError !== '' && passed.artifactsError === undefined,
        'a failed write is kept as artifactsError on a copy of the report, not swallowed');
      assert(!/could not remove/.test(blocked.artifactsError),
        'a "folder" that is a file has no earlier report under it to remove, so only the write failure is kept');
      // Issue #637: when no report is written, an earlier run's report in the same folder is removed,
      // so an old "ok": true is never left standing for this run.
      const stale = JSON.stringify({ ok: true, failures: [] });
      fs.writeFileSync(path.join(dir, 'smoke-report.json'), stale);
      const earlier = { ok: false, failures: ['x'], artifactsError: 'earlier' };
      const skipped = smoke.writeReport({ artifactsDir: dir }, earlier);
      assert(skipped === earlier && !fs.existsSync(path.join(dir, 'smoke-report.json')),
        'a run whose artifacts folder already failed writes no report and removes the earlier run\'s (issue #637)');
      assert(fs.existsSync(path.join(dir, 'brain-tab-report.json')), 'the other run\'s report in the same folder is left alone');
      assert(smoke.writeReport({ artifactsDir: dir }, earlier) === earlier, 'with no earlier report there, the skip is unchanged');
      fs.writeFileSync(path.join(dir, 'smoke-report.json'), stale);
      const unwritable = { ok: true, failures: [], unhandledSeen: 1n };
      const failedWrite = smoke.writeReport({ artifactsDir: dir }, unwritable);
      assert(typeof failedWrite.artifactsError === 'string' && failedWrite.artifactsError !== '' && !fs.existsSync(path.join(dir, 'smoke-report.json')),
        'a write that fails keeps its error and removes the earlier run\'s report (issue #637)');
      fs.rmSync(path.join(dir, 'brain-tab-report.json'), { force: true });
      fs.mkdirSync(path.join(dir, 'brain-tab-report.json')); // a folder where the report would go: removing it fails
      const stuck = smoke.writeReport({ artifactsDir: dir, brainTab: true }, earlier);
      assert(stuck !== earlier && stuck.artifactsError.startsWith(`earlier; could not remove ${path.join(dir, 'brain-tab-report.json')}, so whatever is there is NOT this run's report: `) && earlier.artifactsError === 'earlier'
        && fs.existsSync(path.join(dir, 'brain-tab-report.json')),
        'a removal that fails is added to artifactsError on a copy, naming the file and saying it is not this run\'s report, and nothing else is removed');
      const bothFail = smoke.writeReport({ artifactsDir: dir, brainTab: true }, passed);
      assert(typeof bothFail.artifactsError === 'string' && !bothFail.artifactsError.startsWith('null')
        && /^[^;]+; could not remove .*NOT this run's report: /.test(bothFail.artifactsError) && passed.artifactsError === undefined,
        'a failed write followed by a failed removal keeps the write\'s own error first, then the removal\'s');
      const runAt = src.indexOf('async function run('), writeAt = src.indexOf('function writeReport(');
      assert(runAt >= 0 && writeAt > runAt && !/report\.json/.test(src.slice(runAt, writeAt)),
        'run() itself names no report file; only writeReport, after it, does');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // The exit code: the #443 case (the only failure is an unhandled rejection) is the expected result
  // under --expect-fail, and a failure otherwise.
  const onlyRejection = { ok: false, failures: ['unhandled rejection: Process failed to launch!'] };
  assert(smoke.exitCodeFor(onlyRejection, true) === 0 && smoke.exitCodeFor(onlyRejection, false) === 1,
    'an unhandled rejection alone: exit 0 under --expect-fail, 1 otherwise');
  assert(smoke.exitCodeFor({ ok: true, failures: [] }, true) === 1 && smoke.exitCodeFor({ ok: true, failures: [] }, false) === 0,
    'a passing run: exit 1 under --expect-fail (the negative control caught nothing), 0 otherwise');
  const { spawnSync } = require('child_process');
  const child = spawnSync(process.execPath, ['-e', [
    `const s = require(${JSON.stringify(path.join(__dirname, 'e2e', 'first-window-smoke.js'))});`,
    "process.on('unhandledRejection', s.recordUnhandledRejection);",
    "Promise.reject(new Error('Process failed to launch!\\nstack line'));",
    "setTimeout(() => { process.stdout.write(JSON.stringify(s.unhandledRejections)); process.exit(7); }, 50);",
  ].join('\n')], { encoding: 'utf8', timeout: 20000 });
  assert(child.status === 7 && child.stdout === '["Process failed to launch!"]',
    `a real unhandled rejection is recorded as one line and the process runs on to its own exit (status ${child.status}, ${child.stdout || child.stderr})`);
}
{
  const v = smoke.verdict(Object.assign({}, good, { bridge: undefined, stepErrors: [{ step: 'checking window.cc', error: 'Target page closed' }] }));
  assert(v.failures.some((f) => f === 'checking window.cc threw: Target page closed'),
    'a step that threw is reported with its own error, not only as the check it broke');
}
assert(!smoke.titleShowsBoot(undefined) && !smoke.titleShowsBoot(''), 'a missing title is not booted');
assert(url.startsWith('file://') && url.endsWith('/renderer/index.html'), `the entry URL is the renderer page (${url})`);

process.stdout.write('\nthe brain tab (S85)\n');
{
  const wanted = Object.assign({}, good, { brainTabWanted: true });
  assert(smoke.verdict(Object.assign({}, wanted, { brainTabSelected: true, brainPanel: true, backToControl: true })).ok === true,
    'a boot whose Brain tab opens, shows its panel and hands back to the control room passes');
  assert(!smoke.verdict(Object.assign({}, wanted, { brainTabSelected: true, brainPanel: true, backToControl: false })).ok,
    'fails when the run leaves the dev copy on the Brain tab');
  const notSel = smoke.verdict(Object.assign({}, wanted, { brainTabSelected: false, brainTabError: 'Timeout 10000ms', brainPanel: true, backToControl: true }));
  assert(!notSel.ok && notSel.failures.some((f) => /not selected.*Timeout/.test(f)), 'fails when the Brain tab is not selected, with the reason');
  assert(!smoke.verdict(Object.assign({}, wanted, { brainTabSelected: true, brainPanel: false, backToControl: true })).ok, 'fails when the brain panel is not visible');
  assert(!smoke.verdict(wanted).ok, 'fails when the brain tab was never checked');
  assert(smoke.verdict(good).ok === true, 'the plain smoke run does not look at the brain tab');
  assert(smoke.parseArgs(['--brain-tab']).brainTab === true && smoke.parseArgs([]).brainTab === false, '--brain-tab parses');
  // S96: the apps pane run, and its verdict only once the run is over (the gate before its checks
  // must not fail on checks that haven't run).
  assert(smoke.parseArgs(['--apps-pane']).appsPane === true && smoke.parseArgs([]).appsPane === false, '--apps-pane parses');
  {
    const base = { windowOpened: true, url: 'u', expectedUrl: 'u', bridge: true, title: 'Mako (dev) 1.0.0 · b@c', repoPicker: true, speechRuntime: true, appsPaneWanted: true };
    assert(smoke.verdict(base).ok === true, 'S96: before the apps checks run, the gate is not failed by them');
    assert(smoke.verdict(Object.assign({}, base, { appsPaneJudged: true })).failures.includes('apps pane: the checks did not run'), 'S96: a run that never reached the apps checks fails');
    assert(smoke.verdict(Object.assign({}, base, { appsPaneJudged: true, appsPaneFailures: ['apps pane: x'] })).failures.includes('apps pane: x'), 'S96: an apps check failure fails the run');
    assert(smoke.verdict(Object.assign({}, base, { appsPaneJudged: true, appsPaneFailures: [] })).ok === true, 'S96: passes when every apps check passes');
  }
  // S81: on Mako itself the brain-tab run also checks the seeded conversation, the shark's Thinking
  // word and Ctrl F; each must be seen to pass, so a check that never ran fails the run too.
  const s81 = Object.assign({}, wanted, { brainTabSelected: true, brainPanel: true, backToControl: true, s81Wanted: true });
  // S18 adds the right panel's three checks: the seeded brief's first line, its rest one click away,
  // and "Merged this week" read. S81 adds the shark's Speaking on Mako's voice status.
  const allPass = { convoDrawn: true, sharkOldMessageIdle: true, sharkThinking: true, sharkSpeaking: true, ctrlFFind: true, rightBrief: true, rightBriefRest: true, rightMerges: true, rightFits: true };
  assert(smoke.verdict(Object.assign({}, s81, allPass)).ok === true, 'S81 and S18: passes when all nine brain-tab checks pass');
  for (const k of Object.keys(allPass)) {
    assert(!smoke.verdict(Object.assign({}, s81, allPass, { [k]: false })).ok, `fails when ${k} failed`);
    const missing = Object.assign({}, s81, allPass);
    delete missing[k];
    assert(!smoke.verdict(missing).ok, `fails when ${k} was never checked`);
  }
  const src = read('app', 'e2e', 'first-window-smoke.js');
  assert(/from: 'blue', text: SEEDED_BLUE_TEXT/.test(src) && /seq: 2/.test(src), 'S81: the seeded log ends with a message from Blue (the #1171 Idle check depends on it)');
}

process.stdout.write('\nthe arguments\n');
assert(smoke.parseArgs([]).expectFail === false && smoke.parseArgs([]).appDir === __dirname,
  'with no arguments it checks this app and expects a pass');
const parsed = smoke.parseArgs(['--app', 'e2e/fixtures/never-boots', '--expect-fail', '--artifacts', 'out']);
assert(parsed.expectFail === true && path.isAbsolute(parsed.appDir) && path.isAbsolute(parsed.artifactsDir),
  '--app, --expect-fail and --artifacts parse');
for (const bad of [['--app'], ['--app', '--expect-fail'], ['--bogus']]) {
  let threw = false;
  try { smoke.parseArgs(bad); } catch { threw = true; }
  assert(threw, `refuses ${JSON.stringify(bad)}`);
}

process.stdout.write('\nthe CI job\n');
const ci = read('.github', 'workflows', 'ci.yml');
const jobMatch = ci.match(/^  e2e:\n([\s\S]*?)(?=^  [a-z][\w-]*:\n|(?![\s\S]))/m);
const job = jobMatch ? jobMatch[1] : '';
assert(job.length > 0, 'ci.yml has an e2e job');
assert(/^    name: E2E smoke \(Windows\)$/m.test(job), 'it is named "E2E smoke (Windows)"');
assert(/^    runs-on: windows-latest$/m.test(job), 'it runs on windows-latest');
const jobTimeout = job.match(/^    timeout-minutes: (\d+)$/m);
assert(jobTimeout && Number(jobTimeout[1]) > 0 && Number(jobTimeout[1]) <= 30, 'it has a job timeout of at most 30 minutes');
assert(!/continue-on-error/.test(job), 'no step may continue on error (a failure must fail the job)');
assert(/npm ci --no-audit --no-fund/.test(job), 'it installs from the lockfile');
const runs = [...job.matchAll(/^        run: (.+)$/gm)].map((m) => m[1]);
const smokeRuns = runs.filter((r) => r.includes('e2e/first-window-smoke.js'));
const controls = smokeRuns.filter((r) => r.includes('--expect-fail'));
assert(controls.some((r) => r.includes('e2e/fixtures/exits-on-start')) && controls.some((r) => r.includes('e2e/fixtures/never-boots')),
  'both negative controls run with --expect-fail');
const real = smokeRuns.filter((r) => !r.includes('--expect-fail'));
const plain = real.filter((r) => !r.includes('--brain-tab') && !r.includes('--apps-pane'));
// S96: the apps pane check runs once, on Mako itself, after the plain check.
const appsRuns = real.filter((r) => r.includes('--apps-pane'));
assert(appsRuns.length === 1 && !appsRuns[0].includes('--app ') && smokeRuns.indexOf(appsRuns[0]) > smokeRuns.indexOf(plain[0]),
  'S96: the apps pane check runs once, on Mako itself, after the plain check');
const brain = real.filter((r) => r.includes('--brain-tab'));
assert(plain.length === 1 && !plain[0].includes('--app'), 'the real check runs once, on Mako itself, without --expect-fail');
assert(brain.length === 1 && !brain[0].includes('--app'), 'S85: the brain-tab check runs once, on Mako itself, without --expect-fail');
assert(real.every((r) => smokeRuns.indexOf(r) > Math.max(...controls.map((c) => smokeRuns.indexOf(c)))),
  'the negative controls run before the real checks');
assert(plain.length === 1 && brain.length === 1 && smokeRuns.indexOf(plain[0]) < smokeRuns.indexOf(brain[0]),
  'the plain check runs before the brain-tab check (the brain-tab click is remembered by the dev copy)');
const stepTimeouts = [...job.matchAll(/^        timeout-minutes: (\d+)$/gm)];
// S74 adds its cut-check step (app/e2e-cut-checks.test.js pins it); it needs its own timeout too.
// So does S74's dictation step (app/e2e-dictation-phrase.test.js pins it).
const cutRuns = runs.filter((r) => /e2e\/(cut-checks|dictation-phrase)\.js/.test(r));
// Fix four adds its screen-fixes step (app/e2e-screen-fixes.test.js pins it); it has its own timeout too.
const screenRuns = runs.filter((r) => r.includes('e2e/screen-fixes.js'));
// Issue #405 adds its Remove step (app/e2e-remove-agent.test.js pins it); it has its own timeout too.
const removeRuns = runs.filter((r) => r.includes('e2e/remove-agent.js'));
// S18 adds its brain-tab step (app/e2e-brain-tab.test.js pins it); it has its own timeout too.
const brainRuns = runs.filter((r) => r.includes('e2e/brain-tab.js'));
// S18 adds its brain card answer step (app/e2e-brain-card-answer.test.js pins it); it has its own timeout too.
const cardRuns = runs.filter((r) => r.includes('e2e/brain-card-answer.js'));
// Worker D item 3b adds its Quiet hours step (app/quiet-hours-switch.test.js pins it); it has its own timeout too.
const quietRuns = runs.filter((r) => r.includes('e2e/quiet-hours.js'));
// S74 adds its terminal paste step (app/e2e-terminal-paste.test.js pins it); it has its own timeout too.
const pasteRuns = runs.filter((r) => r.includes('e2e/terminal-paste.js'));
assert(stepTimeouts.length === smokeRuns.length + cutRuns.length + screenRuns.length + removeRuns.length + brainRuns.length + cardRuns.length + quietRuns.length + pasteRuns.length, 'every smoke step has its own timeout');

process.stdout.write('\nthe Playwright pin\n');
const pkg = JSON.parse(read('app', 'package.json'));
const lock = JSON.parse(read('app', 'package-lock.json'));
const PIN = '1.65.1';
const INTEGRITY = 'sha512-hqPpz7blSMPxWVdoeE1yiBSzXsKiVOd2k+kjCvmUywD2GPO2Dd9HfcWnq9NN0GHbNZDFgZ9JfBFr+X5/BLo0qw==';
assert(pkg.devDependencies && pkg.devDependencies['playwright-core'] === PIN, `package.json pins playwright-core to exactly ${PIN}`);
assert(!(pkg.dependencies && pkg.dependencies['playwright-core']), 'playwright-core is a dev dependency only');
const entry = lock.packages['node_modules/playwright-core'];
assert(entry && entry.version === PIN && entry.integrity === INTEGRITY && entry.dev === true,
  'the lockfile resolves it to that version and integrity');
assert(read('docs', 'decisions', 'OSS-e2e-playwright.md').includes(INTEGRITY), 'the OSS record carries the same integrity');

process.stdout.write('\nthe fixtures\n');
for (const f of ['exits-on-start/main.js', 'exits-on-start/package.json', 'never-boots/main.js',
  'never-boots/package.json', 'never-boots/renderer/index.html', 'never-boots/renderer/boot.js']) {
  assert(fs.existsSync(path.join(__dirname, 'e2e', 'fixtures', f)), `fixture ${f} exists`);
}

process.stdout.write('\nthe speech runtime step (#274)\n');
{
  const v = smoke.verdict(Object.assign({}, good, { speechRuntime: 'x.wasm is not WebAssembly (status 404)' }));
  assert(v.failures.includes('speech runtime: x.wasm is not WebAssembly (status 404)'),
    'a blocked speech runtime is reported with what the window saw');
  const src = read('app', 'renderer', 'speech-runtime-paths.js');
  const files = /ORT_WASM_FILES = Object\.freeze\(\[([^\]]*)\]/.exec(src);
  const listed = files ? [...files[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
  assert(listed.length === 2 && JSON.stringify(listed) === JSON.stringify(smoke.SPEECH_RUNTIME_FILES),
    `the smoke loads the same file pair as ORT_WASM_FILES (${JSON.stringify(listed)})`);
  for (const dir of smoke.SPEECH_RUNTIME_DIRS) {
    assert(src.includes(`new URL('${dir}', import.meta.url)`), `the renderer points a speech engine at ${dir}`);
  }
  assert(smoke.SPEECH_RUNTIME_DIRS.length === (src.match(/new URL\('\.\.\/node_modules\//g) || []).length,
    'the smoke checks every folder the renderer points at, and no other');
}

process.stdout.write(`\ne2e-smoke: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
