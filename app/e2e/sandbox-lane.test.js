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
  const broken = lane.checkTrusted(fakeGit({ 'rev-parse HEAD': { status: 128, stdout: '' } }));
  assert.equal(broken.ok, false);
  assert.match(broken.problems.join(), /git rev-parse HEAD failed/);
});

const INPUT = { head: SHA, branch: 'main', preparedAt: '2026-12-24T09:00:00.000Z' };
const GOOD = { head: SHA, steps: [
  { id: 'sandbox-user', exit: 0 }, { id: 'planted-failure', exit: 1 }, { id: 'first-window-smoke', exit: 0 }, { id: 'cut-checks', exit: 0 },
] };
const CUT = { ok: true, seconds: 300, results: [{ id: 'window-and-dictation', checks: [{ label: 'x', ok: true }] }] };
const withStep = (id, exit) => ({ ...GOOD, steps: GOOD.steps.map((s) => (s.id === id ? { id, exit } : s)) });

test('the lane passes only when every step passed and the planted failure failed', () => {
  assert.deepEqual(lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: CUT }), { ok: true, failures: [] });
  const planted = lane.laneVerdict({ input: INPUT, laneReport: withStep('planted-failure', 0), cutReport: CUT });
  assert.equal(planted.ok, false);
  assert.match(planted.failures.join(), /planted-failure: exit 0, but the first-window smoke on the never-boots fixture fails/);
  for (const id of ['sandbox-user', 'first-window-smoke', 'cut-checks']) {
    const v = lane.laneVerdict({ input: INPUT, laneReport: withStep(id, 1), cutReport: CUT });
    assert.equal(v.ok, false, id);
    assert.match(v.failures.join(), new RegExp(`${id}: exit 1`));
  }
});

test('a missing report, a missing step, a skipped scenario or another commit fails the lane', () => {
  const none = lane.laneVerdict({ input: INPUT, laneReport: null, cutReport: null });
  assert.equal(none.ok, false);
  assert.match(none.failures.join(), /lane-report\.json is missing or unreadable/);
  const short = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, steps: GOOD.steps.slice(0, 2) }, cutReport: CUT });
  assert.match(short.failures.join(), /first-window-smoke: did not run/);
  const skipped = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: { ...CUT, results: [{ id: 'x', skipped: 'not Windows' }] } });
  assert.match(skipped.failures.join(), /cut-checks: x was skipped \(not Windows\)/);
  const empty = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: { ...CUT, results: [] } });
  assert.match(empty.failures.join(), /cut-checks ran no scenario/);
  const noCut = lane.laneVerdict({ input: INPUT, laneReport: GOOD, cutReport: null });
  assert.match(noCut.failures.join(), /cut-checks-report\.json is missing/);
  const other = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, head: 'b'.repeat(40) }, cutReport: CUT });
  assert.match(other.failures.join(), /the sandbox ran b{40}, not the asked-for a{40}/);
  const noInput = lane.laneVerdict({ input: null, laneReport: GOOD, cutReport: CUT });
  assert.match(noInput.failures.join(), /lane-input\.json is missing/);
  const extra = lane.laneVerdict({ input: INPUT, laneReport: { ...GOOD, steps: [...GOOD.steps, { id: 'other', exit: 0 }] }, cutReport: CUT });
  assert.match(extra.failures.join(), /unknown step/);
  const textExit = lane.laneVerdict({ input: INPUT, laneReport: withStep('cut-checks', '0'), cutReport: CUT });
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
  assert.match(bad, /Failures:\n- lane-report\.json is missing/);
});

test('the command line takes prepare or report, and refuses anything else', () => {
  assert.deepEqual(lane.parseArgs(['prepare', '--lane', 'D:\\l']), { cmd: 'prepare', lane: 'D:\\l', node: null, git: null });
  assert.equal(lane.parseArgs(['report', '--lane', 'D:\\l']).cmd, 'report');
  assert.throws(() => lane.parseArgs(['run', '--lane', 'x']), /prepare or report/);
  assert.throws(() => lane.parseArgs(['prepare']), /--lane is required/);
  assert.throws(() => lane.parseArgs(['prepare', '--lane']), /--lane needs a value/);
  assert.throws(() => lane.parseArgs(['prepare', '--lane', 'x', '--start']), /unknown argument: --start/);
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
    if (process.platform !== 'win32') prepCode = lane.main(['prepare', '--lane', path.join(dir, 'new')]);
  } finally { process.stdout.write = origOut; process.stderr.write = origErr; fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(reportCode, 1);
  assert.match(writes.join(''), /: FAIL/);
  if (process.platform !== 'win32') {
    assert.equal(prepCode, 1);
    assert.match(writes.join(''), /prepare runs on Windows only/);
  }
});

test('the lane script refuses any user but WDAGUtilityAccount, with no switch to turn that off', () => {
  const ps = fs.readFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), 'utf8');
  const guard = ps.indexOf("if ($env:USERNAME -ne 'WDAGUtilityAccount')");
  assert.ok(guard > 0, 'the user check is there');
  const firstStep = ps.indexOf("Invoke-LaneStep 'planted-failure'");
  assert.ok(firstStep > guard, 'no step runs before the user check');
  assert.match(ps.slice(guard, firstStep), /exit 3/, 'a wrong user exits before any step');
  const params = ps.slice(ps.indexOf('param('), ps.indexOf(')\n', ps.indexOf('param(')));
  assert.doesNotMatch(params, /User|Skip|Force|Allow/i, 'no parameter can skip the check');
  assert.doesNotMatch(ps, /Write-Error/, 'Write-Error under Stop would end the script before its own exit code');
});

test('the lane script runs the steps sandbox-lane.js expects, in order, with the planted failure unmasked', () => {
  const ps = fs.readFileSync(path.join(__dirname, 'sandbox-lane-run.ps1'), 'utf8');
  const ids = [...ps.matchAll(/Invoke-LaneStep '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(['sandbox-user', ...ids], lane.STEPS.map((s) => s.id));
  const planted = ps.split('\n').find((l) => l.startsWith("Invoke-LaneStep 'planted-failure'"));
  assert.match(planted, /e2e\/fixtures\/never-boots/);
  assert.doesNotMatch(planted, /expect-fail/, 'the planted run must really fail, not pass by expecting failure');
  assert.ok(fs.existsSync(path.join(__dirname, 'fixtures', 'never-boots')), 'the planted fixture exists');
  assert.match(ps, /shutdown\.exe \/s \/t 0/, 'the sandbox closes, and is discarded, when the run ends');
});
