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
// The repository checks .ps1 files out with CRLF endings (.gitattributes), so read them line-ending blind.
const readScript = () => fs.readFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), 'utf8').replace(/\r\n/g, '\n');

const HOST = {
  checkout: 'D:\\mako\\AgentCommandCenter',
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

test('the .wsb maps the checkout, Node, Git and the lane input read-only, and only out writable', () => {
  const xml = lane.buildWsb(HOST);
  const maps = mappings(xml);
  assert.equal(maps.length, 5, xml);
  const writable = maps.filter((m) => !m.readOnly);
  assert.deepEqual(writable, [{ host: 'D:\\mako-lane\\run-1\\out', sandbox: lane.SANDBOX.output, readOnly: false }]);
  const byHost = Object.fromEntries(maps.map((m) => [m.host, m]));
  assert.equal(byHost[HOST.checkout].sandbox, lane.SANDBOX.repo);
  assert.equal(byHost[HOST.checkout].readOnly, true);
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
  const xml = lane.buildWsb({ ...HOST, checkout: 'D:\\a&b<\\c>"\'' });
  assert.ok(xml.includes('<HostFolder>D:\\a&amp;b&lt;\\c&gt;&quot;&apos;</HostFolder>'), xml);
  assert.equal(mappings(xml).length, 5);
  const injected = lane.buildWsb({ ...HOST, checkout: 'D:\\x</HostFolder><ReadOnly>false</ReadOnly></MappedFolder><MappedFolder><HostFolder>C:\\' });
  assert.equal(mappings(injected).filter((m) => !m.readOnly).length, 1, 'still only out is writable');
});

test('relative, Unix or multi-line paths are refused before a .wsb is written', () => {
  for (const bad of ['relative\\dir', '/home/x', '\\\\server\\share', 'D:\\ok\nC:\\evil', '', null]) {
    assert.throws(() => lane.buildWsb({ ...HOST, checkout: bad }), /checkout: needs an absolute Windows path/, String(bad));
  }
});

test('the writable lane folder may not overlap a read-only one', () => {
  const inCheckout = lane.checkHostPaths({ ...HOST, laneDir: 'D:\\mako\\AgentCommandCenter\\lane' });
  assert.match(inCheckout.join('; '), /lane: must not be inside, or contain, the checkout folder/);
  const dotted = lane.checkHostPaths({ ...HOST, nodeDir: 'D:\\mako-lane\\run-1\\x\\..\\out' });
  assert.match(dotted.join('; '), /the node folder/, '.. is resolved before the overlap check');
  const containsNode = lane.checkHostPaths({ ...HOST, laneDir: 'C:\\Program Files' });
  assert.match(containsNode.join('; '), /the node folder/);
  assert.match(containsNode.join('; '), /the git folder/);
  const sameCase = lane.checkHostPaths({ ...HOST, laneDir: 'd:\\MAKO\\agentcommandcenter' });
  assert.match(sameCase.join('; '), /checkout folder/, 'Windows paths compare without case');
  assert.deepEqual(lane.checkHostPaths(HOST), []);
  assert.deepEqual(lane.checkHostPaths({ ...HOST, laneDir: 'D:\\mako\\AgentCommandCenterLane' }), [], 'a sibling with the same prefix is fine');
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
function fakeGit(over = {}) {
  const answers = {
    'remote get-url origin': { status: 0, stdout: 'https://github.com/ABlueAI/AgentCommandCenter.git\n' },
    'status --porcelain --untracked-files=normal': { status: 0, stdout: '' },
    'rev-parse HEAD': { status: 0, stdout: SHA + '\n' },
    'branch -r --contains HEAD --format=%(refname)': { status: 0, stdout: 'refs/remotes/origin/HEAD\nrefs/remotes/origin/claude/x\nrefs/remotes/origin/main\n' },
    'config --get-all remote.origin.fetch': { status: 0, stdout: '+refs/heads/*:refs/remotes/origin/*\n' },
    'diff --quiet origin/main HEAD -- app/package.json app/package-lock.json': { status: 0, stdout: '' },
    ...over,
  };
  return (args) => answers[args.join(' ')] || { status: 128, stdout: '' };
}

test('a clean checkout of a commit on one of origin\'s branches is trusted, main preferred', () => {
  const t = lane.checkTrusted(fakeGit());
  assert.deepEqual(t, { ok: true, problems: [], head: SHA, branch: 'main' });
  const pr = lane.checkTrusted(fakeGit({ 'branch -r --contains HEAD --format=%(refname)': { status: 0, stdout: 'refs/remotes/origin/claude/x\n' } }));
  assert.equal(pr.branch, 'claude/x');
});

test('a fork PR\'s head, a dirty tree, another origin or a failing git call is refused', () => {
  const fork = lane.checkTrusted(fakeGit({ 'branch -r --contains HEAD --format=%(refname)': { status: 0, stdout: 'refs/remotes/origin/HEAD\n' } }));
  assert.equal(fork.ok, false);
  assert.match(fork.problems.join(), /none of origin's branches/);
  const dirty = lane.checkTrusted(fakeGit({ 'status --porcelain --untracked-files=normal': { status: 0, stdout: ' M app/main.js\n' } }));
  assert.match(dirty.problems.join(), /working tree has changes/);
  const other = lane.checkTrusted(fakeGit({ 'remote get-url origin': { status: 0, stdout: 'https://github.com/other/AgentCommandCenter\n' } }));
  assert.match(other.problems.join(), /origin is not ABlueAI\/AgentCommandCenter/);
  const broken = lane.checkTrusted(fakeGit({ 'rev-parse HEAD': { status: 128, stdout: '', stderr: 'fatal: detected dubious ownership\n' } }));
  assert.equal(broken.ok, false);
  assert.match(broken.problems.join(), /git rev-parse HEAD failed \(exit 128\): fatal: detected dubious ownership/, 'git\'s own reason is kept');
});

test('a clone that fetches PR heads into origin\'s refs is refused, so a fork head cannot pass as a branch', () => {
  const prRefs = lane.checkTrusted(fakeGit({
    'config --get-all remote.origin.fetch': { status: 0, stdout: '+refs/heads/*:refs/remotes/origin/*\n+refs/pull/*/head:refs/remotes/origin/pr/*\n' },
    'branch -r --contains HEAD --format=%(refname)': { status: 0, stdout: 'refs/remotes/origin/pr/1\n' },
  }));
  assert.equal(prRefs.ok, false);
  assert.match(prRefs.problems.join(), /fetch setting must be \+refs\/heads\/\*:refs\/remotes\/origin\/\* alone/);
});

test('a tested commit whose dependencies differ from main is refused, because its npm ci runs on the host', () => {
  const deps = lane.checkTrusted(fakeGit({ 'diff --quiet origin/main HEAD -- app/package.json app/package-lock.json': { status: 1, stdout: '' } }));
  assert.equal(deps.ok, false);
  assert.match(deps.problems.join(), /differs from origin\/main/);
  const gone = lane.checkTrusted(fakeGit({ 'diff --quiet origin/main HEAD -- app/package.json app/package-lock.json': { status: 128, stdout: '' } }));
  assert.match(gone.problems.join(), /git diff --quiet origin\/main HEAD/, 'a failing diff refuses too');
});

test('prepare\'s own copy must be a clean origin/main, separate from the tested checkout', () => {
  const runnerGit = (over = {}) => (args) => ({
    'rev-parse HEAD': { status: 0, stdout: SHA + '\n' },
    'rev-parse origin/main': { status: 0, stdout: SHA + '\n' },
    'status --porcelain --untracked-files=normal': { status: 0, stdout: '' },
    ...over,
  })[args.join(' ')] || { status: 128 };
  assert.deepEqual(lane.checkRunner(runnerGit()), []);
  assert.match(lane.checkRunner(runnerGit({ 'rev-parse HEAD': { status: 0, stdout: 'b'.repeat(40) } })).join(), /not origin\/main/);
  assert.match(lane.checkRunner(runnerGit({ 'status --porcelain --untracked-files=normal': { status: 0, stdout: ' M x' } })).join(), /uncommitted changes/);

  const RUNNER = 'D:\\mako\\main';
  const base = {
    runnerRoot: RUNNER, checkout: 'D:\\mako\\wt\\pr-849', nodeDir: HOST.nodeDir, gitDir: HOST.gitDir, laneDir: HOST.laneDir,
    gitAt: (dir) => (dir === RUNNER ? runnerGit() : fakeGit()), exists: () => true, isEmptyOrMissing: () => true,
  };
  const ok = lane.planPrepare(base);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.trust.head, SHA);
  const same = lane.planPrepare({ ...base, checkout: RUNNER });
  assert.match(same.problems.join(), /separate folder from this main copy/);
  const full = lane.planPrepare({ ...base, isEmptyOrMissing: () => false });
  assert.match(full.problems.join(), /is not empty/);
  const noDeps = lane.planPrepare({ ...base, exists: (p) => !/node_modules/.test(p) });
  assert.match(noDeps.problems.join(), /no app\\node_modules/);
  const fork = lane.planPrepare({ ...base, gitAt: (dir) => (dir === RUNNER ? runnerGit() : fakeGit({ 'branch -r --contains HEAD --format=%(refname)': { status: 0, stdout: '' } })) });
  assert.match(fork.problems.join(), /none of origin's branches/, 'the fork-head refusal reaches prepare');
  const badRunner = lane.planPrepare({ ...base, gitAt: (dir) => (dir === RUNNER ? runnerGit({ 'rev-parse HEAD': { status: 0, stdout: 'c'.repeat(40) } }) : fakeGit()) });
  assert.match(badRunner.problems.join(), /runner: this copy/);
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
  assert.deepEqual(lane.parseArgs(['prepare', '--checkout', 'D:\\wt', '--lane', 'D:\\l']), { cmd: 'prepare', lane: 'D:\\l', checkout: 'D:\\wt', node: null, git: null });
  assert.throws(() => lane.parseArgs(['prepare', '--lane', 'D:\\l']), /prepare needs --checkout/);
  assert.equal(lane.parseArgs(['report', '--lane', 'D:\\l']).cmd, 'report');
  assert.throws(() => lane.parseArgs(['run', '--lane', 'x']), /prepare or report/);
  assert.throws(() => lane.parseArgs(['prepare']), /--lane is required/);
  assert.throws(() => lane.parseArgs(['prepare', '--lane']), /--lane needs a value/);
  assert.throws(() => lane.parseArgs(['prepare', '--checkout', 'y', '--lane', 'x', '--start']), /unknown argument: --start/);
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
    if (process.platform !== 'win32') prepCode = lane.main(['prepare', '--checkout', dir, '--lane', path.join(dir, 'new')]);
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
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('text the sandbox wrote reaches the PR comment only as plain, short text', () => {
  const evil = { ...CUT, seconds: '1 @someone', results: [{ id: '`x` @someone', skipped: '[link](http://e) <b>' + 'y'.repeat(500) }] };
  const v = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, head: '@x' }, cutReport: evil, plantedReport: PLANTED });
  const text = lane.formatReport({ input: { ...INPUT, branch: 'main @someone' }, laneReport: GOOD, cutReport: evil }, v);
  assert.doesNotMatch(text, /@/, 'no @-mention or handle');
  assert.doesNotMatch(text, /\[link\]|<b>/);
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
