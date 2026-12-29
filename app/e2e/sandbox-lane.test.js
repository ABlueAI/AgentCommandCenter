'use strict';

// S74 (b), part 1: the sandboxed test lane's runner (app/e2e/sandbox-lane.js and
// sandbox-lane-run.ps1). The sandbox itself needs Windows Sandbox on H1 (a step of Blue's), so this
// suite checks everything that decides what the sandbox may do and what counts as a pass: the .wsb
// it is given, the trust check on the code it runs, and the verdict on what it wrote.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try { await run(context); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`sandbox-lane: ${passed} passed, ${failed} failed\n`));

const lane = require('./sandbox-lane');
const eq_ = (a, b, msg) => assert.deepEqual(a, b, msg);
// The repository checks .ps1 files out with CRLF endings (.gitattributes), so read them line-ending blind.
const readScript = () => fs.readFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), 'utf8').replace(/\r\n/g, '\n');

const HOST = {
  modulesDir: 'D:\\mako\\AgentCommandCenter\\app\\node_modules',
  nodeDir: 'C:\\Program Files\\nodejs',
  gitDir: 'C:\\Program Files\\Git',
  laneDir: 'D:\\mako-lane\\run-1',
};

function mappings(xml) {
  const out = [];
  const re = /<MappedFolder>\s*<HostFolder>([^<]*)<\/HostFolder>\s*<SandboxFolder>([^<]*)<\/SandboxFolder>\s*<ReadOnly>(true|false)<\/ReadOnly>\s*<\/MappedFolder>/g;
  let m;
  while ((m = re.exec(xml))) out.push({ host: m[1], sandbox: m[2], readOnly: m[3] === 'true' });
  return out;
}

test('the .wsb maps main\'s modules, Node, Git and the lane input read-only, and only out writable', () => {
  const xml = lane.buildWsb(HOST);
  const maps = mappings(xml);
  assert.equal(maps.length, 5, xml);
  const writable = maps.filter((m) => !m.readOnly);
  assert.deepEqual(writable, [{ host: 'D:\\mako-lane\\run-1\\out', sandbox: lane.SANDBOX.output, readOnly: false }]);
  const byHost = Object.fromEntries(maps.map((m) => [m.host, m]));
  assert.equal(byHost[HOST.modulesDir].sandbox, lane.SANDBOX.modules);
  assert.equal(byHost[HOST.modulesDir].readOnly, true);
  assert.ok(!maps.some((m) => m.sandbox === lane.SANDBOX.repo), 'no host checkout is mapped: the commit arrives as a bundle');
  assert.equal(byHost[HOST.nodeDir].readOnly, true);
  assert.equal(byHost[HOST.gitDir].readOnly, true);
  assert.equal(byHost['D:\\mako-lane\\run-1\\in'].readOnly, true);
});

test('the .wsb turns off networking, the microphone, the camera, the clipboard and printers', () => {
  const xml = lane.buildWsb(HOST);
  for (const tag of ['Networking', 'vGPU', 'AudioInput', 'VideoInput', 'ClipboardRedirection', 'PrinterRedirection']) {
    assert.match(xml, new RegExp(`<${tag}>Disable</${tag}>`), tag);
  }
  assert.match(xml, /<ProtectedClient>Enable<\/ProtectedClient>/);
});

test('the logon command runs only the lane script from the read-only input folder', () => {
  const xml = lane.buildWsb(HOST);
  const cmds = xml.match(/<Command>([^<]*)<\/Command>/g) || [];
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0], '<Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\lane\\in\\lane-run.ps1</Command>');
});

test('host paths are XML-escaped, so a folder name cannot add a mapping or a command', () => {
  const xml = lane.buildWsb({ ...HOST, modulesDir: 'D:\\a&b<\\c>"\'' });
  assert.ok(xml.includes('<HostFolder>D:\\a&amp;b&lt;\\c&gt;&quot;&apos;</HostFolder>'), xml);
  assert.equal(mappings(xml).length, 5);
  const injected = lane.buildWsb({ ...HOST, modulesDir: 'D:\\x</HostFolder><ReadOnly>false</ReadOnly></MappedFolder><MappedFolder><HostFolder>C:\\' });
  assert.equal(mappings(injected).filter((m) => !m.readOnly).length, 1, 'still only out is writable');
});

test('relative, Unix or multi-line paths are refused before a .wsb is written', () => {
  for (const bad of ['relative\\dir', '/home/x', '\\\\server\\share', 'D:\\ok\nC:\\evil', '', null]) {
    assert.throws(() => lane.buildWsb({ ...HOST, modulesDir: bad }), /modules: needs an absolute Windows path/, String(bad));
  }
});

test('the writable lane folder may not overlap a read-only one', () => {
  const inCheckout = lane.checkHostPaths({ ...HOST, laneDir: 'D:\\mako\\AgentCommandCenter\\app\\node_modules\\lane' });
  assert.match(inCheckout.join('; '), /lane: must not be inside, or contain, the modules folder/);
  const dotted = lane.checkHostPaths({ ...HOST, nodeDir: 'D:\\mako-lane\\run-1\\x\\..\\out' });
  assert.match(dotted.join('; '), /the node folder/, '.. is resolved before the overlap check');
  const containsNode = lane.checkHostPaths({ ...HOST, laneDir: 'C:\\Program Files' });
  assert.match(containsNode.join('; '), /the node folder/);
  assert.match(containsNode.join('; '), /the git folder/);
  const sameCase = lane.checkHostPaths({ ...HOST, laneDir: 'd:\\MAKO\\agentcommandcenter\\APP\\node_modules' });
  assert.match(sameCase.join('; '), /modules folder/, 'Windows paths compare without case');
  assert.deepEqual(lane.checkHostPaths(HOST), []);
  assert.deepEqual(lane.checkHostPaths({ ...HOST, laneDir: 'D:\\mako\\AgentCommandCenter\\app\\node_modulesLane' }), [], 'a sibling with the same prefix is fine');
});

test('origin must be this repository', () => {
  for (const ok of ['https://github.com/ABlueAI/AgentCommandCenter', 'https://github.com/ABlueAI/AgentCommandCenter.git\n',
    'git@github.com:ABlueAI/AgentCommandCenter.git', 'https://github.com/ablueai/agentcommandcenter/']) {
    assert.equal(lane.isThisRepo(ok), true, ok);
  }
  for (const bad of ['https://github.com/someone/AgentCommandCenter', 'https://github.com/ABlueAI/AgentCommandCenter-fork',
    'https://evil.example/ABlueAI/AgentCommandCenter', 'https://github.com/ABlueAI/AgentCommandCenter/../x', '']) {
    assert.equal(lane.isThisRepo(bad), false, bad);
  }
});

const SHA = 'a'.repeat(40);
const DIFF = `diff --quiet origin/main ${SHA} -- app/package.json app/package-lock.json`;
// One fake git for this main clone: the runner's own state and the commit to test.
function fakeGit(over = {}) {
  const answers = {
    'remote get-url origin': { status: 0, stdout: 'https://github.com/ABlueAI/AgentCommandCenter.git\n' },
    'config --get-all remote.origin.fetch': { status: 0, stdout: '+refs/heads/*:refs/remotes/origin/*\n' },
    'rev-parse --verify --end-of-options refs/remotes/origin/claude/x^{commit}': { status: 0, stdout: SHA + '\n' },
    [`rev-parse --verify --end-of-options ${SHA}^{commit}`]: { status: 0, stdout: SHA + '\n' },
    [`branch -r --contains ${SHA} --format=%(refname)`]: { status: 0, stdout: 'refs/remotes/origin/HEAD\nrefs/remotes/origin/claude/x\nrefs/remotes/origin/main\n' },
    [DIFF]: { status: 0, stdout: '' },
    'rev-parse HEAD': { status: 0, stdout: SHA + '\n' },
    'rev-parse origin/main': { status: 0, stdout: SHA + '\n' },
    'status --porcelain --untracked-files=normal': { status: 0, stdout: '' },
    ...over,
  };
  return (args) => answers[args.join(' ')] || { status: 128, stdout: '' };
}
const BRANCHES = `branch -r --contains ${SHA} --format=%(refname)`;

test('a commit on one of origin\'s branches is trusted; a named branch is the one bundled', () => {
  const named = lane.checkCommit(fakeGit(), 'claude/x');
  assert.deepEqual(named, { ok: true, problems: [], head: SHA, branch: 'claude/x', bundleRef: 'refs/remotes/origin/claude/x' });
  const bySha = lane.checkCommit(fakeGit(), SHA);
  assert.equal(bySha.branch, 'main', 'a bare commit prefers main');
  assert.equal(bySha.bundleRef, 'refs/remotes/origin/main');
});

test('a fork PR\'s head, another origin, a bad ref or a failing git call is refused', () => {
  const fork = lane.checkCommit(fakeGit({ [BRANCHES]: { status: 0, stdout: 'refs/remotes/origin/HEAD\n' } }), SHA);
  assert.equal(fork.ok, false);
  assert.match(fork.problems.join(), /none of origin's branches/);
  const other = lane.checkCommit(fakeGit({ 'remote get-url origin': { status: 0, stdout: 'https://github.com/other/AgentCommandCenter\n' } }), SHA);
  assert.match(other.problems.join(), /origin is not ABlueAI\/AgentCommandCenter/);
  for (const bad of ['-x', '--upload-pack=evil', 'a..b', 'x/', 'a b', '', null, 'abc123']) {
    const r = lane.checkCommit(fakeGit(), bad);
    assert.equal(r.ok, false, String(bad));
    if (bad !== 'abc123') assert.match(r.problems.join(), /ref: give an origin branch name or a 40-character commit/, String(bad));
  }
  const broken = lane.checkCommit(fakeGit({ [`rev-parse --verify --end-of-options ${SHA}^{commit}`]: { status: 128, stdout: '', stderr: 'fatal: Needed a single revision\n' } }), SHA);
  assert.equal(broken.ok, false);
  assert.match(broken.problems.join(), /failed \(exit 128\): fatal: Needed a single revision/, 'git\'s own reason is kept');
});

test('a clone that fetches PR heads into origin\'s refs is refused, so a fork head cannot pass as a branch', () => {
  const prRefs = lane.checkCommit(fakeGit({
    'config --get-all remote.origin.fetch': { status: 0, stdout: '+refs/heads/*:refs/remotes/origin/*\n+refs/pull/*/head:refs/remotes/origin/pr/*\n' },
    [BRANCHES]: { status: 0, stdout: 'refs/remotes/origin/pr/1\n' },
  }), SHA);
  assert.equal(prRefs.ok, false);
  assert.match(prRefs.problems.join(), /fetch setting must be \+refs\/heads\/\*:refs\/remotes\/origin\/\* alone/);
});

test('a commit whose dependencies differ from main is refused, since the sandbox uses main\'s installed modules', () => {
  const deps = lane.checkCommit(fakeGit({ [DIFF]: { status: 1, stdout: '' } }), SHA);
  assert.equal(deps.ok, false);
  assert.match(deps.problems.join(), /differs from origin\/main, so main's installed modules can't test it/);
  const gone = lane.checkCommit(fakeGit({ [DIFF]: { status: 128, stdout: '' } }), SHA);
  assert.match(gone.problems.join(), /git diff --quiet origin\/main/, 'a failing diff refuses too');
});

test('prepare runs only from a clean origin/main clone, with main\'s modules installed', () => {
  assert.deepEqual(lane.checkRunner(fakeGit()), []);
  assert.match(lane.checkRunner(fakeGit({ 'rev-parse HEAD': { status: 0, stdout: 'b'.repeat(40) } })).join(), /not origin\/main/);
  assert.match(lane.checkRunner(fakeGit({ 'status --porcelain --untracked-files=normal': { status: 0, stdout: ' M x' } })).join(), /uncommitted changes/);

  const base = {
    runnerRoot: 'D:\\mako\\main', ref: 'claude/x', nodeDir: HOST.nodeDir, gitDir: HOST.gitDir, laneDir: HOST.laneDir,
    git: fakeGit(), exists: () => true, isEmptyOrMissing: () => true,
  };
  const ok = lane.planPrepare(base);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.trust.head, SHA);
  assert.equal(ok.modulesDir, 'D:\\mako\\main\\app\\node_modules', 'the sandbox gets main\'s own modules');
  const full = lane.planPrepare({ ...base, isEmptyOrMissing: () => false });
  assert.match(full.problems.join(), /is not empty/);
  const noDeps = lane.planPrepare({ ...base, exists: (p) => !/node_modules/.test(p) });
  assert.match(noDeps.problems.join(), /this main clone has no app\\node_modules/);
  const fork = lane.planPrepare({ ...base, git: fakeGit({ [BRANCHES]: { status: 0, stdout: '' } }) });
  assert.match(fork.problems.join(), /none of origin's branches/, 'the fork-head refusal reaches prepare');
  const badRunner = lane.planPrepare({ ...base, git: fakeGit({ 'rev-parse HEAD': { status: 0, stdout: 'c'.repeat(40) } }) });
  assert.match(badRunner.problems.join(), /runner: this copy/);
  const inside = lane.planPrepare({ ...base, laneDir: 'D:\\mako\\main\\app\\node_modules\\lane' });
  assert.match(inside.problems.join(), /the modules folder/);
});

const INPUT = { head: SHA, branch: 'main', preparedAt: '2026-12-24T09:00:00.000Z' };
const GOOD = { head: SHA, steps: [
  { id: 'sandbox-user', exit: 0 }, { id: 'planted-failure', exit: 1 }, { id: 'first-window-smoke', exit: 0 }, { id: 'cut-checks', exit: 0 },
] };
const CUT = { ok: true, seconds: 300, results: [{ id: 'window-and-dictation', checks: [{ label: 'x', ok: true }] }] };
const PLANTED = { ok: false, app: 'C:\\lane\\repo\\app\\e2e\\fixtures\\never-boots', failures: ['the window never booted'] };
const withStep = (id, exit) => ({ ...GOOD, steps: GOOD.steps.map((s) => (s.id === id ? { id, exit } : s)) });

test('the lane passes only when every step passed and the planted failure failed', () => {
  assert.deepEqual(lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: CUT, plantedReport: PLANTED }), { ok: true, failures: [] });
  const planted = lane.laneVerdict({ input: INPUT, laneReport: withStep('planted-failure', 0), cutReport: CUT, plantedReport: PLANTED });
  assert.equal(planted.ok, false);
  assert.match(planted.failures.join(), /planted-failure: exit 0, not 1/);
  for (const exit of [-1, 2, 9009]) {
    const v = lane.laneVerdict({ input: INPUT, laneReport: withStep('planted-failure', exit), cutReport: CUT, plantedReport: PLANTED });
    assert.equal(v.ok, false, `planted exit ${exit}`);
    assert.match(v.failures.join(), new RegExp(`planted-failure: exit ${exit}, not 1`));
  }
  for (const pr of [null, { ...PLANTED, ok: true }, { ...PLANTED, app: 'C:\\lane\\repo\\app' }]) {
    const v = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: CUT, plantedReport: pr });
    assert.equal(v.ok, false, JSON.stringify(pr));
    assert.match(v.failures.join(), /planted-failure: exit 1, but its smoke-report\.json/);
  }
  for (const id of ['sandbox-user', 'first-window-smoke', 'cut-checks']) {
    const v = lane.laneVerdict({ input: INPUT, laneReport: withStep(id, 1), cutReport: CUT, plantedReport: PLANTED });
    assert.equal(v.ok, false, id);
    assert.match(v.failures.join(), new RegExp(`${id}: exit 1`));
  }
});

test('a missing report, a missing step, a skipped scenario or another commit fails the lane', () => {
  const none = lane.laneVerdict({ input: INPUT, laneReport: null, cutReport: null });
  assert.equal(none.ok, false);
  assert.match(none.failures.join(), /lane-report\.json: has no steps; the sandbox didn't finish/);
  const short = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, steps: GOOD.steps.slice(0, 2) }, cutReport: CUT, plantedReport: PLANTED });
  assert.match(short.failures.join(), /first-window-smoke: did not run/);
  const skipped = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: { ...CUT, results: [{ id: 'x', skipped: 'not Windows' }] } });
  assert.match(skipped.failures.join(), /cut-checks: x was skipped \(not Windows\)/);
  const empty = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: { ...CUT, results: [] } });
  assert.match(empty.failures.join(), /cut-checks ran no scenario/);
  const noCut = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: null });
  assert.match(noCut.failures.join(), /cut-checks-report\.json: has no results/);
  const other = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, head: 'b'.repeat(40) }, cutReport: CUT, plantedReport: PLANTED });
  assert.match(other.failures.join(), /the sandbox ran b{40}, not the asked-for a{40}/);
  const noInput = lane.laneVerdict({ input: null, laneReport: GOOD, cutReport: CUT, plantedReport: PLANTED });
  assert.match(noInput.failures.join(), /lane-input\.json: has no commit/);
  const extra = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, steps: [...GOOD.steps, { id: 'other', exit: 0 }] }, cutReport: CUT, plantedReport: PLANTED });
  assert.match(extra.failures.join(), /unknown step/);
  const textExit = lane.laneVerdict({ input: INPUT, laneReport: withStep('cut-checks', '0'), cutReport: CUT, plantedReport: PLANTED });
  assert.match(textExit.failures.join(), /cut-checks: did not run/, 'an exit code that is not a whole number does not count');
});

test('the PR comment names the verdict, the commit, each step and every failure', () => {
  const ok = lane.formatReport({ input: INPUT, laneReport: GOOD, cutReport: CUT }, { ok: true, failures: [] });
  assert.match(ok, /^## Sandboxed test lane \(S74 \(b\)\): PASS/);
  assert.match(ok, new RegExp(`\`${SHA}\` on \`main\``));
  assert.match(ok, /`planted-failure`: exit 1/);
  assert.match(ok, /Cut-check scenarios: 1 ran, 0 failed, in 300 s/);
  assert.doesNotMatch(ok, /Failures:/);
  const v = lane.laneVerdict({ input: INPUT, laneReport: null, cutReport: null });
  const bad = lane.formatReport({ input: INPUT, laneReport: null, cutReport: null }, v);
  assert.match(bad, /: FAIL/);
  assert.match(bad, /Failures:\n- lane-report\.json: has no steps/);
});

test('the command line takes prepare or report, and refuses anything else', () => {
  assert.deepEqual(lane.parseArgs(['prepare', '--ref', 'claude/x', '--lane', 'D:\\l']), { cmd: 'prepare', lane: 'D:\\l', ref: 'claude/x', node: null, git: null });
  assert.throws(() => lane.parseArgs(['prepare', '--lane', 'D:\\l']), /prepare needs --ref/);
  assert.equal(lane.parseArgs(['report', '--lane', 'D:\\l']).cmd, 'report');
  assert.throws(() => lane.parseArgs(['run', '--lane', 'x']), /prepare or report/);
  assert.throws(() => lane.parseArgs(['prepare']), /--lane is required/);
  assert.throws(() => lane.parseArgs(['prepare', '--lane']), /--lane needs a value/);
  assert.throws(() => lane.parseArgs(['prepare', '--ref', 'y', '--lane', 'x', '--start']), /unknown argument: --start/);
  assert.throws(() => lane.parseArgs(['report', '--lane', 'x', '--node', 'y']), /report takes only --lane/);
});

test('prepare refuses off Windows, and report on an empty lane folder fails visibly', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-test-'));
  const writes = [];
  const origOut = process.stdout.write; const origErr = process.stderr.write;
  process.stdout.write = (s) => { writes.push(String(s)); return true; };
  process.stderr.write = (s) => { writes.push(String(s)); return true; };
  let reportCode; let prepCode;
  try {
    reportCode = lane.main(['report', '--lane', dir]);
    if (process.platform !== 'win32') prepCode = lane.main(['prepare', '--ref', 'main', '--lane', path.join(dir, 'new')]);
  } finally { process.stdout.write = origOut; process.stderr.write = origErr; fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(reportCode, 1);
  assert.match(writes.join(''), /: FAIL/);
  if (process.platform !== 'win32') {
    assert.equal(prepCode, 1);
    assert.match(writes.join(''), /prepare runs on Windows only/);
  }
});

test('the lane script refuses any user but WDAGUtilityAccount, with no switch to turn that off', () => {
  const ps = readScript();
  const guard = ps.indexOf("if ($env:USERNAME -ne 'WDAGUtilityAccount' -or $identity -notmatch '\\\\WDAGUtilityAccount$')");
  assert.match(ps, /\$identity = \[System\.Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.Name/, 'the token\'s identity is checked, not only USERNAME');
  assert.ok(guard > 0, 'the user check is there');
  const firstStep = ps.indexOf("Invoke-LaneStep 'planted-failure'");
  assert.ok(firstStep > guard, 'no step runs before the user check');
  assert.match(ps.slice(guard, firstStep), /exit 3/, 'a wrong user exits before any step');
  const m = /\nparam\(([\s\S]*?)\n\)/.exec(ps);
  assert.ok(m, 'the param block was found');
  const params = m[1];
  assert.match(params, /\$NoShutdown/, 'the block found is the whole param block');
  assert.doesNotMatch(params, /User|Skip|Force|Allow/i, 'no parameter can skip the check');
  assert.doesNotMatch(ps, /Write-Error/, 'Write-Error under Stop would end the script before its own exit code');
});

test('the lane script runs the steps sandbox-lane.js expects, in order, with the planted failure unmasked', () => {
  const ps = readScript();
  const ids = [...ps.matchAll(/Invoke-LaneStep '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(['sandbox-user', ...ids], lane.STEPS.map((s) => s.id));
  const planted = ps.split('\n').map((l) => l.trim()).find((l) => l.startsWith("Invoke-LaneStep 'planted-failure'"));
  assert.match(planted, /e2e\/fixtures\/never-boots/);
  assert.doesNotMatch(planted, /expect-fail/, 'the planted run must really fail, not pass by expecting failure');
  assert.ok(fs.existsSync(path.join(__dirname, 'fixtures', 'never-boots')), 'the planted fixture exists');
  assert.match(ps, /shutdown\.exe \/s \/t 0/, 'the sandbox closes, and is discarded, when the run ends');
  const fin = ps.lastIndexOf('} finally {');
  assert.ok(fin > ps.indexOf("Invoke-LaneStep 'cut-checks'"), 'the report and the shutdown run in a finally after the steps');
  assert.ok(ps.indexOf('Write-LaneReport', fin) > fin && ps.indexOf('shutdown.exe', fin) > fin);
});

test('the script\'s defaults are the folders the .wsb maps, and it writes the report report reads', () => {
  const ps = readScript();
  const def = (name) => (new RegExp(`\\[string\\]\\$${name} = '([^']+)'`).exec(ps) || [])[1];
  assert.equal(def('RepoDir'), lane.SANDBOX.repo);
  assert.equal(def('OutDir'), lane.SANDBOX.output);
  assert.equal(def('NodeDir'), lane.SANDBOX.node);
  assert.equal(def('GitDir'), lane.SANDBOX.git);
  assert.equal(def('InDir'), lane.SANDBOX.input);
  assert.equal(def('ModulesDir'), lane.SANDBOX.modules);
  assert.ok(ps.includes(`Join-Path $InDir '${lane.BUNDLE_FILE}'`), 'the script fetches the bundle prepare writes');
  assert.match(ps, /fetch -q `"\$bundle`" `"\$\{bundleRef\}:refs\/lane\/tested`"/);
  assert.match(ps, /checkout -q --detach \$wanted/);
  assert.equal(lane.SANDBOX.modules, `${lane.SANDBOX.repo}\\app\\node_modules`, 'main\'s modules are mapped straight to the tested app\'s node_modules (a folder of that name, so Node finds hoisted packages)');
  assert.doesNotMatch(ps, /mklink/, 'no junction: Node would follow it to a folder not named node_modules');
  assert.match(ps, /Join-Path \$ModulesDir 'electron'/, 'the script checks the mapped modules are there before the steps');
  assert.doesNotMatch(ps, /npm (ci|install)/);
  assert.doesNotMatch(ps, /\$input/, '$input is a PowerShell automatic variable');
  assert.ok(ps.includes(`(Join-Path $OutDir '${lane.REPORT_FILE}')`), 'the report file name matches');
  assert.ok(lane.buildWsb(HOST).includes(`${lane.SANDBOX.input}\\${lane.RUN_SCRIPT}`), 'the logon command runs the copied script');
});

test('report reads a finished lane folder (BOM included) and passes it', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-ok-'));
  try {
    fs.mkdirSync(path.join(dir, 'in'));
    fs.mkdirSync(path.join(dir, 'out', 'planted'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'in', lane.INPUT_FILE), JSON.stringify(INPUT));
    fs.writeFileSync(path.join(dir, 'out', lane.REPORT_FILE), '\uFEFF' + JSON.stringify(GOOD));
    fs.writeFileSync(path.join(dir, 'out', 'cut-checks-report.json'), JSON.stringify(CUT));
    fs.writeFileSync(path.join(dir, 'out', 'planted', 'smoke-report.json'), JSON.stringify(PLANTED));
    const parts = lane.readLane(dir);
    assert.deepEqual(parts.errors, {});
    assert.deepEqual(lane.laneVerdict(parts), { ok: true, failures: [] });
    fs.writeFileSync(path.join(dir, 'out', lane.REPORT_FILE), '{ not json');
    const broken = lane.laneVerdict(lane.readLane(dir));
    assert.match(broken.failures.join(), /lane-report\.json: is not valid JSON/, 'a broken report is told apart from a missing one');
    eq_(lane.readLane(dir).errors.laneReport, 'is not valid JSON', 'and the parser\'s own text (which repeats the file) never reaches the comment');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('report refuses a report reached through a link the sandbox made in out', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-link-'));
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-elsewhere-'));
  try {
    fs.mkdirSync(path.join(dir, 'in'));
    fs.mkdirSync(path.join(dir, 'out'));
    fs.writeFileSync(path.join(dir, 'in', lane.INPUT_FILE), JSON.stringify(INPUT));
    fs.writeFileSync(path.join(dir, 'out', lane.REPORT_FILE), JSON.stringify(GOOD));
    fs.writeFileSync(path.join(dir, 'out', 'cut-checks-report.json'), JSON.stringify(CUT));
    // out\planted is a link (a junction on Windows, which needs no admin) to a host folder.
    fs.writeFileSync(path.join(elsewhere, 'smoke-report.json'), JSON.stringify(PLANTED));
    fs.symlinkSync(elsewhere, path.join(dir, 'out', 'planted'), 'junction');
    const parts = lane.readLane(dir);
    eq_(parts.plantedReport, null, 'the file behind the link is not read');
    eq_(parts.errors.plantedReport, 'is behind a link, so it was not read');
    const v = lane.laneVerdict(parts);
    assert.equal(v.ok, false, 'a linked report fails the lane');
    assert.ok(!v.failures.join().includes(elsewhere), 'and the link\'s host target is never named');
    // A report file that is itself a link (file links need admin or developer mode on Windows).
    let fileLink = true;
    try { fs.symlinkSync(path.join(elsewhere, 'smoke-report.json'), path.join(dir, 'out', 'cut-checks-report.json.link')); } catch (e) { if (e.code === 'EPERM') fileLink = false; else throw e; }
    if (fileLink) {
      fs.rmSync(path.join(dir, 'out', 'cut-checks-report.json'));
      fs.renameSync(path.join(dir, 'out', 'cut-checks-report.json.link'), path.join(dir, 'out', 'cut-checks-report.json'));
      eq_(lane.readLane(dir).errors.cutReport, 'is behind a link, so it was not read', 'a report file that is a link is refused too');
    } else process.stdout.write('  (file links need developer mode here; the folder link above covers the check)\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test('an unreadable report is named by its error code only', () => {
  const r = lane.readJson(path.join(__dirname));
  assert.match(r.error, /^is unreadable \([A-Z]+\)$/, String(r.error));
});

test('text the sandbox wrote reaches the PR comment only as plain, short text', () => {
  const evil = { ...CUT, seconds: '1 @someone', results: [{ id: '`x` @someone', skipped: '[link](http://e) <b>' + 'y'.repeat(500) }] };
  const v = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, head: '@x' }, cutReport: evil, plantedReport: PLANTED });
  const text = lane.formatReport({ input: { ...INPUT, branch: 'main @someone' }, laneReport: GOOD, cutReport: evil }, v);
  assert.doesNotMatch(text, /@/, 'no @-mention or handle');
  assert.doesNotMatch(text, /\[link\]|<b>/);
  assert.doesNotMatch(lane.plain('see https://example.invalid/x'), /:\/\//, 'a bare link is broken, so GitHub doesn\'t make it a link');
  assert.match(text, /in an unknown time/);
  assert.ok(text.split('\n').every((l) => l.length <= 520), 'every line is capped');
});

test('Node and Git are mapped where Mako\'s helper-programs.js finds them, since it never reads PATH', () => {
  const { createHelperPrograms } = require('../helper-programs.js');
  const seen = [];
  const h = createHelperPrograms({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files', SystemRoot: 'C:\\Windows' },
    isExecutable: (file) => { seen.push(file); return file.startsWith(lane.SANDBOX.node + '\\') || file.startsWith(lane.SANDBOX.git + '\\'); },
  });
  assert.equal(h.resolve('node').exe, `${lane.SANDBOX.node}\\node.exe`);
  assert.equal(h.resolve('git').exe, `${lane.SANDBOX.git}\\cmd\\git.exe`);
});

test('the lane module starts programs only through the shared process boundary', () => {
  const src = fs.readFileSync(path.join(__dirname, 'sandbox-lane.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"](node:)?child_process['"]\)/);
});
