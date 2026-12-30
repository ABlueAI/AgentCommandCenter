'use strict';
// Run: node app/e2e-cut-checks.test.js
//
// S74 pins for the cut-check scenarios (app/e2e/cut-checks.js), so they can't quietly weaken:
//   1. the run's verdict fails on a failed check, a scenario that threw or made no checks, an empty
//      run, and a skipped scenario on a CI runner;
//   2. isolated-profile.js refuses to point Mako anywhere but a mako-e2e- temporary folder;
//   3. the scenarios cover every "Yes" and "Mostly" step of issue #388 and the "Part" steps S74 took,
//      and BLUE-CHECKLIST.md names the scenario beside each step it covers;
//   4. CI runs every scenario on Windows with a timeout, after S72's smoke, and deploys the agent roles
//      before `npm test` (checklist step 74);
//   5. the stub claude records its arguments and what is typed to it, and refuses to run without its log;
//   6. the window icon file is unchanged since S74 pinned it (checklist step 45; the taskbar itself is not
//      something a runner can see).
// The scenarios themselves launch Electron, so they run in CI's E2E job, not here.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const cut = require('./e2e/cut-checks.js');
const { SCENARIOS, EXPECTED_MAIN_ERRORS, EXPECTED_BUNDLE, EXPECTED_ROUTINES_URL, mainErrors } = require('./e2e/cut-check-scenarios.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const repoRoot = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

process.stdout.write('\nthe verdict\n');
const good = [{ id: 'a', checks: [{ label: 'x', ok: true }] }, { id: 'b', checks: [{ label: 'y', ok: true }] }];
assert(cut.verdict(good, { ci: true }).ok === true, 'every check passing passes');
const bad = {
  'a failed check': [{ id: 'a', checks: [{ label: 'x', ok: true }, { label: 'y', ok: false, detail: 'why' }] }],
  'a scenario that threw': [{ id: 'a', checks: [{ label: 'x', ok: true }], error: 'threw: boom' }],
  'a scenario that made no checks': [{ id: 'a', checks: [] }],
  'an empty run': [],
};
for (const [name, results] of Object.entries(bad)) {
  const v = cut.verdict(results, { ci: false });
  assert(v.ok === false && v.failures.length > 0, `fails on ${name} (${v.failures[0] || 'no failure'})`);
}
const skipped = [{ id: 'a', checks: [{ label: 'x', ok: true }] }, { id: 'b', checks: [], skipped: 'needs Windows' }];
assert(cut.verdict(skipped, { ci: true }).ok === false, 'a skipped scenario fails the run on a CI runner');
assert(cut.verdict(skipped, { ci: false }).ok === true, 'off CI a skipped scenario is reported, not failed');
assert(cut.verdict(bad['a failed check'], { ci: false }).failures[0] === 'a: y (why)', 'a failure names its scenario, check and detail');

process.stdout.write('\nthe arguments\n');
assert(cut.parseArgs([]).only === null && cut.parseArgs([]).keep === false, 'with no arguments every scenario runs');
const p = cut.parseArgs(['--only', 'a,b', '--keep', '--artifacts', 'out']);
assert(p.only.join() === 'a,b' && p.keep === true && path.isAbsolute(p.artifactsDir), '--only, --keep and --artifacts parse');
for (const badArgs of [['--only'], ['--only', '--keep'], ['--bogus']]) {
  let threw = false;
  try { cut.parseArgs(badArgs); } catch { threw = true; }
  assert(threw, `refuses ${JSON.stringify(badArgs)}`);
}

process.stdout.write('\nthe isolated profile\n');
{
  const electronPath = require.resolve('electron');
  const preloadPath = require.resolve('./e2e/isolated-profile.js');
  const saved = require.cache[electronPath];
  const env = {};
  for (const k of ['MAKO_E2E_APPDATA', 'MAKO_E2E_HOME', 'MAKO_E2E_FAKE_MEDIA', 'MAKO_E2E_GITHUB_PULLS', 'MAKO_E2E_PLAIN_STORE']) env[k] = process.env[k];
  const savedFetch = globalThis.fetch;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'not-e2e-'));
  fs.mkdirSync(path.join(tmp, 'appdata')); fs.mkdirSync(path.join(tmp, 'home'));
  fs.writeFileSync(path.join(tmp, 'a-file'), '');
  const load = (vars) => {
    const calls = { paths: {}, switches: [], plainStore: [] };
    require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: {
      setPath: (k, v) => { calls.paths[k] = v; },
      commandLine: { appendSwitch: (s) => calls.switches.push(s) },
    }, safeStorage: { setUsePlainTextEncryption: (on) => calls.plainStore.push(on) } } };
    delete require.cache[preloadPath];
    for (const k of Object.keys(env)) delete process.env[k];
    Object.assign(process.env, vars);
    try { require(preloadPath); return { ok: true, calls }; } catch (e) { return { ok: false, error: e.message, calls }; }
  };
  try {
    const ok = load({ MAKO_E2E_APPDATA: path.join(tmp, 'appdata'), MAKO_E2E_HOME: path.join(tmp, 'home') });
    assert(ok.ok && ok.calls.paths.appData === path.join(tmp, 'appdata') && ok.calls.paths.home === path.join(tmp, 'home')
      && ok.calls.paths.userData === path.join(tmp, 'appdata', 'command-center'), 'it points appData, home and userData into the scenario folder');
    assert(ok.calls.switches.length === 0, 'no fake media unless asked');
    const media = load({ MAKO_E2E_APPDATA: path.join(tmp, 'appdata'), MAKO_E2E_HOME: path.join(tmp, 'home'), MAKO_E2E_FAKE_MEDIA: '1' });
    assert(media.ok && media.calls.switches.join() === 'use-fake-device-for-media-stream', 'MAKO_E2E_FAKE_MEDIA=1 adds only the fake-device switch');
    const plain = { MAKO_E2E_APPDATA: path.join(tmp, 'appdata'), MAKO_E2E_HOME: path.join(tmp, 'home'), MAKO_E2E_PLAIN_STORE: '1' };
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    const on = {};
    try {
      for (const p of ['linux', 'win32']) { Object.defineProperty(process, 'platform', { ...realPlatform, value: p }); on[p] = load(plain); }
    } finally { Object.defineProperty(process, 'platform', realPlatform); }
    assert(ok.calls.plainStore.length === 0 && on.linux.ok && on.linux.calls.plainStore.join() === 'true', 'safeStorage goes without a keyring only when MAKO_E2E_PLAIN_STORE=1 asks');
    assert(on.win32.ok && on.win32.calls.plainStore.length === 0, 'and never on Windows');
    const refusals = {
      'no MAKO_E2E_APPDATA': { MAKO_E2E_HOME: path.join(tmp, 'home') },
      'a relative path': { MAKO_E2E_APPDATA: 'appdata', MAKO_E2E_HOME: path.join(tmp, 'home') },
      'a folder outside mako-e2e-': { MAKO_E2E_APPDATA: other, MAKO_E2E_HOME: path.join(tmp, 'home') },
      'a missing folder': { MAKO_E2E_APPDATA: path.join(tmp, 'nope'), MAKO_E2E_HOME: path.join(tmp, 'home') },
      'a file, not a folder': { MAKO_E2E_APPDATA: path.join(tmp, 'a-file'), MAKO_E2E_HOME: path.join(tmp, 'home') },
      'no MAKO_E2E_HOME': { MAKO_E2E_APPDATA: path.join(tmp, 'appdata') },
      'a MAKO_E2E_HOME outside mako-e2e-': { MAKO_E2E_APPDATA: path.join(tmp, 'appdata'), MAKO_E2E_HOME: other },
    };
    for (const [name, vars] of Object.entries(refusals)) {
      const r = load(vars);
      assert(!r.ok && Object.keys(r.calls.paths).length === 0, `refuses ${name}, changing nothing (${r.error || 'loaded'})`);
    }
  } finally {
    globalThis.fetch = savedFetch;
    if (saved) require.cache[electronPath] = saved; else delete require.cache[electronPath];
    delete require.cache[preloadPath];
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
}

// S62's restart check (review run 3 on #856): GitHub's closed-PR listing of Mako's own repository is
// answered from a fixture only when MAKO_E2E_GITHUB_PULLS names one; every other GitHub URL stays
// refused, and without the variable the listing is refused too.
const fixtureChecked = (async () => {
  const electronPath = require.resolve('electron');
  const preloadPath = require.resolve('./e2e/isolated-profile.js');
  const saved = require.cache[electronPath];
  const env = {};
  for (const k of ['MAKO_E2E_APPDATA', 'MAKO_E2E_HOME', 'MAKO_E2E_FAKE_MEDIA', 'MAKO_E2E_GITHUB_PULLS', 'MAKO_E2E_PLAIN_STORE']) env[k] = process.env[k];
  const savedFetch = globalThis.fetch;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'not-e2e-'));
  fs.mkdirSync(path.join(tmp, 'appdata')); fs.mkdirSync(path.join(tmp, 'home'));
  const load = (vars) => {
    const calls = { paths: {}, switches: [] };
    require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: { app: {
      setPath: (k, v) => { calls.paths[k] = v; },
      commandLine: { appendSwitch: (sw) => calls.switches.push(sw) },
    } } };
    delete require.cache[preloadPath];
    for (const k of Object.keys(env)) delete process.env[k];
    Object.assign(process.env, vars);
    try { require(preloadPath); return { ok: true, calls }; } catch (e) { return { ok: false, error: e.message, calls }; }
  };
  const pullsUrl = 'https://api.github.com/repos/ABlueAI/AgentCommandCenter/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=1';
  const base = { MAKO_E2E_APPDATA: path.join(tmp, 'appdata'), MAKO_E2E_HOME: path.join(tmp, 'home') };
  const fixture = path.join(tmp, 'pulls.json');
  fs.writeFileSync(fixture, JSON.stringify([{ number: 9000011 }]));
  const outcome = (p) => p.then(async (res) => `ok ${res.status} ${JSON.stringify(await res.json())}`, (e) => `refused ${e.message}`);
  process.stdout.write('\nthe isolated profile: the GitHub pulls fixture\n');
  try {
    globalThis.fetch = () => Promise.resolve(new Response('[]', { status: 200 }));
    const off = load(base);
    assert(off.ok && /^refused .*no network/.test(await outcome(globalThis.fetch(pullsUrl))), 'without MAKO_E2E_GITHUB_PULLS the closed-PR listing is refused');
    globalThis.fetch = () => Promise.resolve(new Response('"real"', { status: 200 }));
    const on = load(Object.assign({ MAKO_E2E_GITHUB_PULLS: fixture }, base));
    assert(on.ok, `it loads with a fixture inside the scenario folder (${on.error || 'ok'})`);
    assert(await outcome(globalThis.fetch(pullsUrl)) === 'ok 200 [{"number":9000011}]', 'with it, the closed-PR listing is answered from the fixture');
    for (const url of [
      'https://api.github.com/repos/ABlueAI/AgentCommandCenter/pulls?state=open&per_page=100',
      'https://api.github.com/repos/ABlueAI/AgentCommandCenter/commits?per_page=100',
      'https://api.github.com/repos/someone/else/pulls?state=closed&per_page=100',
      'https://api.github.com/user',
    ]) {
      assert(/^refused .*no network/.test(await outcome(globalThis.fetch(url))), `and still refuses ${url.replace('https://api.github.com', '')}`);
    }
    assert(await outcome(globalThis.fetch('https://example.invalid/')) === 'ok 200 "real"', 'and leaves other hosts to the real fetch');
    fs.writeFileSync(fixture, '{"not":"a list"}');
    assert(/^refused .*fixture could not be read/.test(await outcome(globalThis.fetch(pullsUrl))), 'a fixture that is not a JSON list fails the fetch visibly');
    fs.writeFileSync(path.join(other, 'pulls.json'), '[]');
    for (const [name, v] of Object.entries({ 'a relative fixture path': 'pulls.json', 'a fixture outside mako-e2e-': path.join(other, 'pulls.json'), 'a missing fixture': path.join(tmp, 'nope.json'), 'a folder as fixture': path.join(tmp, 'home') })) {
      globalThis.fetch = savedFetch;
      const r = load(Object.assign({ MAKO_E2E_GITHUB_PULLS: v }, base));
      assert(!r.ok && Object.keys(r.calls.paths).length === 0, `refuses ${name}, changing nothing (${r.error || 'loaded'})`);
    }
  } finally {
    globalThis.fetch = savedFetch;
    if (saved) require.cache[electronPath] = saved; else delete require.cache[electronPath];
    delete require.cache[preloadPath];
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
})();

process.stdout.write('\nthe scenarios\n');
const ids = SCENARIOS.map((s) => s.id);
assert(new Set(ids).size === ids.length, 'scenario ids are unique');
assert(SCENARIOS.every((s) => typeof s.run === 'function' && Array.isArray(s.steps) && typeof s.title === 'string'
  && (s.steps.length > 0 || (Array.isArray(s.rows) && s.rows.length > 0))),
  'every scenario has a title, its checklist steps (or, for a plan row\'s running-app check, its rows) and a run function');
// S62 (D-168's audit; worker E's line approved with #738): a scenario that names plan rows instead of
// checklist steps checks a row's "Done when" in the running app. Each row it names is in
// docs/PLAN-1.1.md, and that row's line names the scenario, so the row's DONE mark can't lose it quietly.
{
  const plan = read('docs/PLAN-1.1.md');
  const rowScenarios = SCENARIOS.filter((s) => Array.isArray(s.rows) && s.rows.length > 0);
  assert(rowScenarios.some((s) => s.id === 'merge-history-after-restart' && s.rows.join() === 'S62'),
    'S62 has its running-app scenario, merge-history-after-restart');
  assert(rowScenarios.some((s) => s.id === 'type-to-a-pane' && s.rows.join() === 'S74'
    && s.run.toString().includes('keyboard.type') && s.run.toString().includes('calls.typed()')),
    'S74 has its typing scenario, type-to-a-pane, which types by key presses and reads what the stub received');
  for (const s of rowScenarios) {
    for (const row of s.rows) {
      const line = plan.split('\n').find((l) => l.startsWith(`| ${row} |`)) || '';
      assert(line.includes(`\`${s.id}\``), `docs/PLAN-1.1.md row ${row} names the \`${s.id}\` scenario`);
    }
  }
}
{
  const excused = (l) => EXPECTED_MAIN_ERRORS.some((re) => re.test(l));
  assert(excused('[main error] [audio-permission] denied check: untrusted-document (audio)')
    && excused('[main error] [audio-permission] denied check: media-type-missing'), 'a page-load permission probe line is excused');
  assert(!excused('[main error] [audio-permission] denied check: policy-error (audio)'), 'a policy-error line is never excused');
  assert(!excused('[main error] [audio-permission] denied request: untrusted-document') && !excused('[main error] pty-start failed'),
    'a denied request or any other main error is never excused');
  const src = fs.readFileSync(path.join(__dirname, 'e2e', 'cut-check-scenarios.js'), 'utf8');
  assert(!/ROUTINES_URL\s*\}\s*=\s*require/.test(src) && !/of BUNDLE_ENTRIES\b|BUNDLE_ENTRIES\.map\(\(e\) => e\.label\)/.test(src),
    'the scenarios take the expected bundle and routines page from their own literals, not from the code they test');
  assert(EXPECTED_BUNDLE.length === 7 && EXPECTED_ROUTINES_URL === 'https://claude.ai/code/routines', 'the seven bundle links and the routines page of steps 29 and 41');
  // #643: app/authority-level.test.js checks the step-40 table against authorityArgs, so the table
  // must stay written out (not built from the code it checks) and be the one the scenario reads.
  assert(!/require\([^)]*(authority-level|safe-phrase)/.test(src),
    'the step-40 table is written out, not read from authority-level.js or safe-phrase.js');
  const panes = SCENARIOS.find((s) => s.id === 'claude-panes-stub');
  assert(panes && panes.run.toString().includes('Object.entries(EXPECTED_LEVEL_ARGS)'),
    'the claude-panes-stub scenario checks each level against EXPECTED_LEVEL_ARGS, the table npm test checks');
  const runner = fs.readFileSync(path.join(__dirname, 'e2e', 'cut-checks.js'), 'utf8');
  assert(/getPath\(k\)/.test(runner) && /profile isolation did not take effect/.test(runner),
    'every launch asks Mako for its folders and stops if one is outside the scenario folder');
  assert(/copy showed no unexpected dialog/.test(runner), 'an alert() no scenario expected fails the scenario');
}

// S73: the agent list's one "no GitHub PR data" line per repository (a test profile has no gh
// sign-in) is excused once per repository; a repeat, or any other agent-prs line, is not.
const mainErrorsChecked = (async () => {
  const noPrData = (repo) => `[main error] [TIMING +575ms] agent-prs: PR data for ${repo} is incomplete: Pull-request data can't be read (no gh sign-in, no merge history in git, and GitHub not readable): nothing is marked Finished or ready for review. (git: no-default-branch, no origin/HEAD, origin/main or origin/master (fetch the repository first); GitHub: network-error)`;
  const errorsIn = (lines) => mainErrors({ log: async () => lines.join('\r\n') });
  assert((await errorsIn([noPrData('alpha'), noPrData('beta')])).length === 0, 'the "no GitHub PR data" line is excused once per repository');
  assert((await errorsIn([noPrData('alpha'), noPrData('alpha')])).length === 1, 'a second "no GitHub PR data" line for the same repository is reported');
  assert((await errorsIn(['[main error] [TIMING +5ms] agent-prs: GitHub PR data for alpha was refused (the output is not JSON); the agent list works without it'])).length === 1,
    'any other agent-prs line is still reported');
})();
const covered = new Set(SCENARIOS.flatMap((s) => s.steps));
// Issue #388: every "Yes" and "Mostly" row (74 is a CI step, pinned below), and the "Part" or
// "Little" rows S74 took on, plus the step-89 candidate.
for (const step of [97, 81, 83, 76, 29, 15, 38, 39, 40, 41, 44, 89]) assert(covered.has(step), `step ${step} has a scenario`);
// Issue #388's last automatable part: step 73's "close its pane while it is downloading".
assert(covered.has(73), 'step 73 has a scenario');
{
  const scout = SCENARIOS.find((s) => s.id === 'video-scout-close-cleans-up');
  const stub = read('app/e2e/stubs/video-tools-stub.cs');
  assert(scout && scout.steps.join() === '73' && typeof scout.skipReason === 'function', 'step 73 is its own Windows-only scenario');
  assert(stub.includes('\\"authMethod\\":\\"claude.ai\\"') && stub.includes('\\"subscriptionType\\":\\"max\\"'),
    'the stub claude reports a Claude.ai subscription, as Video Scout requires');
  const runner = read('app/e2e/cut-checks.js');
  assert(runner.includes("Object.assign(env, { ProgramW6432: lo.programRoot, ProgramFiles: lo.programRoot, 'ProgramFiles(x86)': real });"),
    'ctx.launch puts a scenario\'s programRoot first among the Program Files roots and keeps the real one third');
  assert(scout.run.toString().includes("ctx.check('Mako still finds the real Git, outside the scenario folder'"),
    'step 73 checks before launching that the real Git is still found');
  assert(/ctx\.launch\(\{ tempDir: temp, programRoot \}\)/.test(scout.run.toString())
    && scout.run.toString().includes("ctx.check('Mako finds the stub copy of each Video Scout tool first'"),
    'step 73 launches with its own programRoot and checks each tool resolves to its stub before launching');
  assert(/Thread\.Sleep\(Timeout\.Infinite\)/.test(stub) && stub.includes('Array.IndexOf(args, "--simulate") >= 0'), 'the stub yt-dlp answers the lookup and then never finishes its download');
}
const onlyWindows = SCENARIOS.filter((s) => typeof s.skipReason === 'function');
assert(onlyWindows.every((s) => s.skipReason.length === 0), 'a skip depends on the platform only, never on an argument');
const checklist = read('BLUE-CHECKLIST.md');
// One checklist step: its "- **N." (or "- [x] **N.") bullet up to the next blank line.
function checklistStep(step) {
  const m = new RegExp(`^- (\\[[ x]\\] )?\\*\\*${step}\\. `, 'm').exec(checklist);
  if (!m) return '';
  const rest = checklist.slice(m.index);
  const end = rest.indexOf('\n\n');
  return end < 0 ? rest : rest.slice(0, end);
}
for (const step of [97, 15, 81, 83, 44, 29, 41, 38, 76, 39, 40, 74, 45, 73]) {
  const block = checklistStep(step);
  assert(/Cut by Blue, 2026-12-01 \(D-095\)/.test(block) && /stays cut and closed \(D-095\)/.test(block),
    `BLUE-CHECKLIST.md step ${step} stays cut and closed beside its CI note`);
}
for (const s of SCENARIOS) {
  for (const step of s.steps) {
    const re = new RegExp(`Covered in CI by S74[^\\n]*\`${s.id}\``);
    const block = checklistStep(step);
    assert(re.test(block), `BLUE-CHECKLIST.md step ${step} names the \`${s.id}\` scenario`);
  }
}
{
  const block = checklistStep(74);
  assert(/Covered in CI by S74/.test(block) && /sync-roles\.ps1/.test(block), 'BLUE-CHECKLIST.md step 74 names its CI step');
}

process.stdout.write('\nthe CI steps\n');
const ci = read('.github', 'workflows', 'ci.yml');
const jobOf = (name) => {
  const m = ci.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, 'm'));
  return m ? m[1] : '';
};
const e2e = jobOf('e2e');
const steps = e2e.split(/\n(?=      - )/);
const cutStep = steps.find((s) => /run: node e2e\/cut-checks\.js/.test(s)) || '';
assert(cutStep.length > 0, 'the E2E job runs e2e/cut-checks.js');
assert(!/--only|--keep/.test(cutStep), 'it runs every scenario (no --only), and keeps no folders');
assert(/working-directory: app/.test(cutStep) && /timeout-minutes: \d+/.test(cutStep), 'it runs in app/ with its own timeout');
const smokeIdx = steps.findIndex((s) => /first-window-smoke\.js --artifacts/.test(s));
assert(smokeIdx >= 0 && steps.indexOf(cutStep) > smokeIdx, 'it runs after S72\'s first-window smoke');
assert(!/continue-on-error/.test(e2e), 'no E2E step may continue on error');
assert(/^    runs-on: windows-latest$/m.test(e2e), 'the E2E job runs on Windows');
const app = jobOf('app');
const appSteps = app.split(/\n(?=      - )/);
const roles = appSteps.findIndex((s) => /scripts\\sync-roles\.ps1/.test(s));
const npmTest = appSteps.findIndex((s) => /run: npm test/.test(s));
assert(roles >= 0 && npmTest > roles, 'the app job deploys the agent roles with sync-roles.ps1 before npm test (step 74)');
const roleStep = appSteps[roles] || '';
assert(/LASTEXITCODE/.test(roleStep) && /page-reader\.md/.test(roleStep) && /fence-write\.js/.test(roleStep),
  'that step fails unless sync-roles.ps1 succeeded and the page-reader role and fence hook are in place');
assert(!/continue-on-error/.test(app), 'no app step may continue on error');

process.stdout.write('\nthe stub claude\n');
{
  const stub = path.join(__dirname, 'e2e', 'stubs', 'claude-stub.js');
  for (const f of ['claude-stub.js', 'claude.cmd', 'claude']) assert(fs.existsSync(path.join(__dirname, 'e2e', 'stubs', f)), `stubs/${f} exists`);
  const env = Object.assign({}, process.env); delete env.MAKO_E2E_CLAUDE_LOG;
  const refused = spawnSync(process.execPath, [stub, '--x'], { env, encoding: 'utf8', timeout: 10000 });
  assert(refused.status === 3 && /MAKO_E2E_CLAUDE_LOG is not set/.test(refused.stderr), 'it refuses to run without its log');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  const log = path.join(tmp, 'claude.log');
  spawnSync(process.execPath, [stub, '--permission-mode', 'plan', '--session-id', 'abc'],
    { env: Object.assign({}, env, { MAKO_E2E_CLAUDE_LOG: log }), cwd: tmp, encoding: 'utf8', timeout: 3000 });
  let line = null;
  try { line = JSON.parse(fs.readFileSync(log, 'utf8').trim()); } catch { /* reported below */ }
  assert(line && line.argv.join(' ') === '--permission-mode plan --session-id abc', 'it records its arguments as one JSON line');
  assert(line && fs.realpathSync(line.cwd) === fs.realpathSync(tmp), 'it records the folder it was started in');
  // S74's type-to-a-pane: what is typed into the stub's pane lands in the log's .typed twin, one JSON
  // line per typed line (CRLF or LF), never in the start log a scenario counts calls from.
  const log2 = path.join(tmp, 'claude2.log');
  const typedRun = spawnSync(process.execPath, [stub, '--session-id', 'def'],
    { env: Object.assign({}, env, { MAKO_E2E_CLAUDE_LOG: log2 }), cwd: tmp, encoding: 'utf8', timeout: 3000, input: 'first line\r\nsecond line\n' });
  let typedLines = [];
  try { typedLines = fs.readFileSync(`${log2}.typed`, 'utf8').trim().split('\n').map((l) => JSON.parse(l).text); } catch { /* reported below */ }
  assert(JSON.stringify(typedLines) === JSON.stringify(['first line', 'second line']), `it records each typed line once in its .typed log (${JSON.stringify(typedLines)})`);
  let startLines = [];
  try { startLines = fs.readFileSync(log2, 'utf8').trim().split('\n'); } catch { /* reported below */ }
  assert(startLines.length === 1, `and its start log still holds only its one start line (${startLines.length})`);
  assert(/stub got "first line"/.test(typedRun.stdout || '') && /stub got "second line"/.test(typedRun.stdout || ''), 'and it answers each typed line in its pane');
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write('\na scenario that runs first sees the runner\'s exports (--only)\n');
{
  // A scenario's run starts before main()'s first await, so the first scenario (video-scout-close-cleans-up
  // alone, with --only) runs while cut-checks.js is still loading. Started the way CI starts it, the
  // runner must already export programFiles64 when main() loads the scenarios. Checked from a preload
  // that looks at the runner's exports at that moment, then lets --list finish.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-cut-exports-'));
  const hook = path.join(tmp, 'hook.js');
  const runnerFile = path.join(__dirname, 'e2e', 'cut-checks.js');
  fs.writeFileSync(hook, `const Module = require('module');
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (/cut-check-scenarios\\.js$/.test(request) && parent && /[\\\\/]e2e[\\\\/]cut-checks\\.js$/.test(parent.filename || '')) {
    process.stderr.write('EXPORTS-AT-SCENARIO-LOAD ' + typeof (parent.exports && parent.exports.programFiles64) + '\\n');
  }
  return load.apply(this, arguments);
};
`);
  const r = spawnSync(process.execPath, ['-r', hook, runnerFile, '--list'], { encoding: 'utf8', timeout: 60000, cwd: __dirname });
  assert(r.status === 0 && /EXPORTS-AT-SCENARIO-LOAD function/.test(r.stderr || ''),
    `cut-checks.js exports programFiles64 before main() loads the scenarios (exit ${r.status}; ${String(r.stderr || '').trim().slice(0, 200)})`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.stdout.write('\nthe window icon (step 45)\n');
{
  const ICO_SHA256 = 'baa99e545ce11bc5901ad882cda250739490b66004b5a32e876ba6a9ff11baa9';
  const ico = fs.readFileSync(path.join(__dirname, 'assets', 'mako.ico'));
  assert(crypto.createHash('sha256').update(ico).digest('hex') === ICO_SHA256, 'assets/mako.ico is the icon on main when S74 pinned it (SHA-256); a new icon updates this pin on purpose');
}

Promise.all([
  mainErrorsChecked.catch((error) => assert(false, `mainErrors threw: ${error && error.message}`)),
  fixtureChecked.catch((error) => assert(false, `the pulls fixture check threw: ${error && error.message}`)),
]).finally(() => {
  process.stdout.write(`\ne2e-cut-checks: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
