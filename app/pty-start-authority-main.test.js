'use strict';
// Run: node app/pty-start-authority-main.test.js
//
// PRODUCTION-WIRING EVIDENCE. Every assertion here drives the REAL `pty-start` handler that the real
// `app/main.js` registered, reached through `record.handled.get('pty-start')`. Zero-spawn assertions
// against an isolated helper would prove only that the helper cannot spawn; these prove that MAIN
// respects its own refusal, because the node-pty stub COUNTS every spawn and the count must stay 0.
//
// HOW IT STAYS SAFE. `electron` and `@lydell/node-pty` are replaced through a `Module._load` hook, so
// no Electron process starts, no window opens, no PTY is spawned and no provider is contacted.
// `userData`, `USERPROFILE` and the projects root are disposable temp directories, so the real
// `~/.claude.json`, the real `~/.claude/agents` and the real ledger are never touched.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { pathToFileURL } = require('url');
const { DEFAULT_MANAGED_PATHS } = require('./role-definition-resolver');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }

const MAIN_PATH = path.join(__dirname, 'main.js');
const ENTRY_URL = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString();

function makeElectronStub(userDataDir, record) {
  const mainFrame = { url: ENTRY_URL };
  const fakeWebContents = {
    mainFrame,
    on() {}, send(ch, line) { record.mainErrors.push(String(line)); },
    setWindowOpenHandler() {}, openDevTools() {},
    session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
  };
  record.webContents = fakeWebContents;
  function fakeWindow() {
    const w = {
      webContents: fakeWebContents,
      loadFile() {}, on() {}, once() {}, show() {}, focus() {}, maximize() {},
      isDestroyed: () => false, isMinimized: () => false, restore() {},
      setMenuBarVisibility() {}, removeMenu() {}, setTitle() {},
    };
    return new Proxy(w, { get(t, k) { return k in t ? t[k] : () => {}; } });
  }
  class BrowserWindow {
    constructor() { record.windowsCreated += 1; return fakeWindow(); }
    static getAllWindows() { return []; }
  }
  return {
    app: {
      whenReady: () => Promise.resolve(),
      getPath: (name) => (name === 'userData' ? userDataDir : os.tmpdir()),
      setAppUserModelId() {},
      on(ch, fn) {
        if (!record.appEvents.has(ch)) record.appEvents.set(ch, []);
        record.appEvents.get(ch).push(fn);
      }, quit() {},
      requestSingleInstanceLock() { throw new Error('main.js must not request the single-instance lock'); },
    },
    BrowserWindow,
    ipcMain: { handle(ch, fn) { record.handled.set(ch, fn); }, on(ch, fn) { record.on.set(ch, fn); } },
    shell: { openExternal: async () => {}, openPath: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    },
    clipboard: { readText: () => '', writeText: () => {} },
  };
}

// ---- disposable fixture -------------------------------------------------------------------------
// THE FIXTURE ROOT DELIBERATELY AVOIDS THE USER PROFILE. Project-scope discovery walks UP from the
// launch cwd looking for `.claude/agents`, and on Windows `os.tmpdir()` lives under
// `C:\Users\<user>`, so a temp fixture would find the developer's REAL `~/.claude/agents` as an
// ancestor and resolve against the real deployed hook instead of this fixture's. That is correct
// loader behaviour, not a defect — the production outputs root (`D:\Workspace\.command-center`) is
// not under the profile — but it makes a profile-nested fixture measure the wrong tree. A drive-root
// fixture keeps the ancestor chain clean. Falls back to tmpdir if the drive is unavailable.
function makeFixtureRoot() {
  const candidates = [path.parse(__dirname).root, os.tmpdir()];
  for (const base of candidates) {
    try { return fs.mkdtempSync(path.join(base, 'bh-fence-main-')); } catch (e) { /* try next */ }
  }
  throw new Error('no writable fixture root');
}
const FIX = makeFixtureRoot();
const USER_DATA = path.join(FIX, 'userData');
const HOME = path.join(FIX, 'home');
const PROJECTS = path.join(FIX, 'projects');
const OUTPUTS = path.join(PROJECTS, '.command-center', 'outputs');
const AGENTS = path.join(HOME, '.claude', 'agents');
const REPO = path.join(PROJECTS, 'repo');
const HOOKS = path.join(HOME, '.claude', 'hooks');
for (const d of [USER_DATA, AGENTS, HOOKS, OUTPUTS, REPO]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(USER_DATA, 'settings.json'), JSON.stringify({ projectsRoot: PROJECTS, selectedRepo: '' }));

fs.writeFileSync(path.join(USER_DATA, 'secure.json'),
  JSON.stringify({ geminiKeyEnc: Buffer.from('fixture').toString('base64') }));

const TRACKED_HOOK = path.join(__dirname, '..', 'scripts', 'hooks', 'fence-write.js');
const DEPLOYED_HOOK = path.join(HOOKS, 'fence-write.js');
fs.copyFileSync(TRACKED_HOOK, DEPLOYED_HOOK);
// Deploy the roles exactly as sync-roles.ps1 does: substitute __CC_HOOK__ with the absolute path,
// using forward slashes (Node accepts them on Windows).
const HOOK_FWD = DEPLOYED_HOOK.replace(/\\/g, '/');
for (const r of ['web-scout', 'operator', 'source-scout', 'builder', 'reviewer', 'page-reader']) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'agent-roles', r + '.md'), 'utf8');
  fs.writeFileSync(path.join(AGENTS, r + '.md'), src.replace('__CC_HOOK__', HOOK_FWD), 'utf8');
}
let SANDBOX;

const record = { handled: new Map(), on: new Map(), windowsCreated: 0, ptySpawns: 0, spawnArgs: [], exitHandlers: [], mainErrors: [], webContents: null };
record.appEvents = new Map();
record.ptyKills = [];
record.treeKills = [];
let finishTreeKill;
const ptyStub = {
  spawn(file, args, opts) {
    record.ptySpawns += 1;
    record.spawnArgs.push({ file, args, cwd: opts && opts.cwd, env: opts && opts.env });
    // onExit handlers are kept so the S08 section can simulate a process exit without pty-kill (which
    // would run a real tree kill on the stub's pid).
    const pid = 1000 + record.ptySpawns;
    return new Proxy({
      onData() {}, onExit(cb) { record.exitHandlers.push(cb); }, write() {}, resize() {},
      kill() { record.ptyKills.push(pid); }, pid,
    },
      { get(t, k) { return k in t ? t[k] : () => {}; } });
  },
};

// MANAGED-POLICY REGISTRY PROBE (L2). `child_process.execFileSync` is wrapped for the `reg` executable
// ONLY; every other call passes straight through. In the default 'real' mode the wrapper also passes
// `reg` through, so the positive controls exercise the real READ-ONLY `reg query` exactly as before.
// The simulated modes return a fabricated parent listing or throw a fabricated failure — the real
// registry is never written in any mode, and only the `query` verb is ever issued (asserted below).
const realCp = require('child_process');
realCp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: REPO });
realCp.execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
  '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture', '--allow-empty'], { cwd: REPO });
record.regMode = 'real';
record.regCalls = [];
record.realRegListings = [];
function expandHive(k) {
  return String(k).replace(/^HKLM(?=\\)/, 'HKEY_LOCAL_MACHINE').replace(/^HKCU(?=\\)/, 'HKEY_CURRENT_USER');
}
function regFailure(fields) { return Object.assign(new Error('Command failed: reg query'), fields); }
function fakeReg(mode, args) {
  const parent = expandHive(args[1]);
  const isHklm = parent.indexOf('HKEY_LOCAL_MACHINE') === 0;
  const listing = (children, values) => ['', parent].concat(values || [], [''], children.map((c) => parent + '\\' + c), ['']).join('\r\n');
  switch (mode) {
    case 'absent': return listing(['Microsoft', 'Google'], ['    SomeValue    REG_SZ    x']);
    case 'absent-empty': return listing([]);
    // MOVED (N2): this mode used to include a grandchild line `Microsoft\ClaudeCode`, which the
    // structural recognizer now REFUSES as unexplained; that line has its own 'grandchild' case.
    case 'near-miss': return listing(['ClaudeCodeX', 'XClaudeCode'], ['    ClaudeCode    REG_DWORD    0x1']);
    // A recognizable listing WITHOUT the header line (subkeys only): accepted, because whether reg.exe
    // prints the header for a value-less key is not assumed.
    case 'absent-noheader': return ['', parent + '\\Microsoft', parent + '\\Google', ''].join('\r\n');
    case 'present-hklm': return listing(isHklm ? ['Microsoft', 'ClaudeCode'] : ['Microsoft']);
    case 'present-hkcu': return listing(isHklm ? ['Microsoft'] : ['CLAUDECODE']);
    // N2 — exit 0 with output that is NOT a recognizable listing of the exact parent. Each must refuse.
    case 'empty-success': return '';
    case 'blank-success': return '\r\n   \r\n\r\n';
    case 'garbled': return 'ÿþ\u0000g a r b l e d\r\n';
    case 'wrong-parent': return ['', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Other', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Other\\Microsoft', ''].join('\r\n');
    case 'grandchild': return listing(['Microsoft', 'Microsoft\\ClaudeCode']);
    case 'error-text': return ['', parent, 'ERROR: Access is denied.', ''].join('\r\n');
    case 'value-no-header': return ['', '    SomeValue    REG_SZ    x', parent + '\\Microsoft', ''].join('\r\n');
    case 'duplicate-header': return ['', parent, '', parent, parent + '\\Microsoft', ''].join('\r\n');
    case 'denied-en': throw regFailure({ status: 1, stderr: 'ERROR: Access is denied.\r\n' });
    case 'denied-de': throw regFailure({ status: 1, stderr: 'FEHLER: Zugriff verweigert\r\n' });
    case 'parent-not-found': throw regFailure({ status: 1, stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n' });
    case 'enoent': throw regFailure({ code: 'ENOENT', status: null });
    case 'exit5': throw regFailure({ status: 5 });
    case 'timeout': throw regFailure({ code: 'ETIMEDOUT', signal: 'SIGTERM', status: null });
    default: throw new Error('test: unknown regMode ' + mode);
  }
}
const cpWrapped = Object.assign({}, realCp, {
  execFile(file, args, options, callback) {
    if (file !== 'powershell' || !args.includes(path.join(__dirname, '..', 'scripts', 'new-agent.ps1'))) {
      return realCp.execFile.apply(realCp, arguments);
    }
    const task = args[args.indexOf('-Task') + 1];
    record.newAgentCalls ??= [];
    record.newAgentCalls.push({ task, cwd: options.cwd });
    if (task === 'script-failure') {
      return callback(new Error('fixture failure'), '', '\n\u001b[31mfatal: a branch named agent/script-failure already exists\u001b[0m\nsecond line\n');
    }
    if (task === 'registered') {
      const worktree = path.join(path.dirname(REPO), 'repo-registered');
      realCp.execFileSync('git', ['worktree', 'add', '-q', '-b', 'agent/registered', worktree, 'main'], { cwd: REPO });
    }
    return callback(null, '');
  },
  execFileSync(file, args, options) {
    if (file === 'git' && args && args[0] === 'worktree' && args[1] === 'list') {
      record.worktreeLists ??= [];
      record.worktreeLists.push(options && options.cwd);
    }
    if (file === 'reg') {
      record.regCalls.push((args || []).slice());
      if (record.regMode !== 'real') return fakeReg(record.regMode, args || []);
      // Real read-only pass-through: keep the ACTUAL listing so its structure can be asserted (N2).
      const out = realCp.execFileSync.apply(realCp, arguments);
      record.realRegListings.push({ parent: (args || [])[1], out: String(out) });
      return out;
    }
    return realCp.execFileSync.apply(realCp, arguments);
  },
});

const realLoad = Module._load;
const envBefore = { USERPROFILE: process.env.USERPROFILE };
process.env.USERPROFILE = HOME;
// Hermetic admission: an admission plan in the invoking shell's environment must not change what this
// suite measures. The plan is parsed from process.env when main.js loads, so clear it first.
const admissionEnvBefore = {};
for (const k of Object.keys(process.env)) {
  if (/^BLUE_HELM_ADMISSION_/i.test(k)) { admissionEnvBefore[k] = process.env[k]; delete process.env[k]; }
}
Module._load = function (request) {
  if (request === 'electron') return makeElectronStub(USER_DATA, record);
  if (request === '@lydell/node-pty') return ptyStub;
  if (request === './process-tree') {
    return {
      createProcessTreeKiller: () => ({
        killTree: (_pid, done) => { finishTreeKill = done; },
        killTreesSync: (pids) => { record.treeKills.push(pids); },
      }),
    };
  }
  if (request === 'child_process') return cpWrapped;
  return realLoad.apply(this, arguments);
};

// main.js installs an uncaughtException handler that logs and carries on, so a section that throws
// would otherwise end the run with exit code 0 and no summary. The run fails unless it reaches the end.
process.exitCode = 1;
(async () => {
  require(MAIN_PATH);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  Module._load = realLoad;

  const ptyStart = record.handled.get('pty-start');
  const verifyFence = record.handled.get('verify-fence');
  const ensureOutputDir = record.handled.get('ensure-output-dir');
  const wc = record.webContents;
  const goodEvent = { sender: wc, senderFrame: wc.mainFrame };
  SANDBOX = (await ensureOutputDir(goodEvent, { role: 'web-scout' })).dir;

  section('PRECONDITIONS');
  assert(typeof ptyStart === 'function', 'the real main.js registered a pty-start handler');
  assert(record.windowsCreated === 1, 'main reached Electron readiness');
  assert(record.ptySpawns === 0, 'startup itself spawns no PTY');
  {
    // Resolution REFUSES when a managed scope is present, so this environment fact decides what the
    // fenced positive control below is allowed to expect. Asserted rather than assumed.
    const present = DEFAULT_MANAGED_PATHS.filter((p) => fs.existsSync(p));
    assert(present.length === 0, 'no managed ClaudeCode scope is deployed on this machine');
  }

  section('LAUNCH INPUTS AND ROLE SOURCE');
  {
    const before = record.ptySpawns;
    const errors = record.mainErrors.length;
    const builderFile = path.join(AGENTS, 'builder.md');
    const deployed = fs.readFileSync(builderFile);
    fs.unlinkSync(builderFile);
    try {
      const result = await ptyStart(goodEvent, { id: 'pane-missing-role', role: 'builder', cwd: REPO });
      assert(result?.error === 'resolve-role-not-deployed', 'a missing deployed role refuses a builder launch');
      assert(record.ptySpawns === before && record.mainErrors.length > errors,
        'a missing definition is visible and spawns nothing');
    } finally {
      fs.writeFileSync(builderFile, deployed);
    }

    const badFolder = await ptyStart(goodEvent, { id: 'pane-invalid-cwd', cli: 'codex', cwd: 42 });
    assert(badFolder?.ok === false && badFolder.error === 'not-a-string', 'a non-string launcher folder refuses instead of using the profile');
    const inputCases = [
      [{ cwd: '/unknown-folder' }, 'unresolved-path'], [{ cols: '80' }, 'invalid-pane-size'],
      [{ rows: 0 }, 'invalid-pane-size'], [{ id: 'x'.repeat(65) }, 'invalid-pane-id'],
      [{ role: 'builder', model: 'other' }, 'invalid-role-model'], [{ role: 'builder', effort: {} }, 'invalid-role-effort'],
      [{ role: 'builder', initialPrompt: 'x'.repeat(4097) }, 'invalid-opening-prompt'],
    ];
    // Opening prompts are spliced into the PowerShell -Command string, so shell metacharacters must
    // refuse for every unfenced role before anything is built.
    for (const role of ['reviewer', 'builder']) {
      for (const prompt of ['x" ; calc ; "', '$(whoami)', 'a`b', 'a ; b', 'a\nb', 'a\rb', '"quoted"', 'a & b', 'a | b']) {
        inputCases.push([{ role, cli: 'claude', initialPrompt: prompt }, 'invalid-opening-prompt']);
      }
    }
    for (const [overrides, reason] of inputCases) {
      const spawns = record.ptySpawns;
      const notices = record.mainErrors.length;
      const result = await ptyStart(goodEvent, { id: 'pane-invalid-input', cli: 'codex', cwd: REPO, ...overrides });
      assert(result?.ok === false && result.error === reason && spawns === record.ptySpawns && record.mainErrors.length > notices,
        `invalid pane input ${JSON.stringify(overrides).slice(0, 60)} refuses visibly with ${reason} and no spawn (got ${result?.error})`);
    }
    {
      const spawns = record.ptySpawns;
      const baseline = await ptyStart(goodEvent, { id: 'pane-valid-input', cli: 'codex', cwd: REPO });
      assert(baseline?.ok === true && record.ptySpawns === spawns + 1, 'the same request without the bad field launches');
    }
    // The reviewer's two real opening prompts from app/renderer/app.js (launchReviewer) pass.
    const appSrc = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
    const emptyPrompt = 'There are no changes versus main to review in this checkout. Say so, and ask which branch or files to review.';
    const diffPrompt = 'Review the change set in ./.agent-review.diff (this branch vs main, 3 file(s)). Read that file, then report findings per your role instructions.';
    assert(appSrc.includes("initialPrompt = '" + emptyPrompt + "';")
      && appSrc.includes('initialPrompt = `Review the change set in ./${r.fileName} (this branch vs main, ${r.files} file(s)). Read that file, then report findings per your role instructions.`;'),
    'fixture: the two reviewer prompts match app.js');
    for (const [i, prompt] of [emptyPrompt, diffPrompt].entries()) {
      const spawns = record.ptySpawns;
      const launched = await ptyStart(goodEvent, { id: 'pane-reviewer-prompt-' + i, role: 'reviewer', cli: 'claude', cwd: REPO, initialPrompt: prompt });
      assert(launched?.ok === true && record.ptySpawns === spawns + 1
        && record.spawnArgs.at(-1).args.join(' ').includes('"' + prompt + '"'),
      'the reviewer launches with app.js\'s ' + (i ? 'diff' : 'no-changes') + ' prompt');
    }
    const diff = record.handled.get('review-diff');
    const badBranch = await diff(goodEvent, { worktree: REPO, base: 'topic..draft' });
    assert(badBranch?.error === 'invalid-branch-name', 'review diff requires a branch name');
    const prepare = record.handled.get('page-reader-prepare');
    const badPage = await prepare(goodEvent, { url: 'https://example.com/', extra: true });
    assert(badPage?.error === 'invalid-request', 'page-reader refuses an unexpected request field');
    const stray = fs.mkdtempSync(path.join(OUTPUTS, 'web-scout-2026-08-28T12-34-56-'));
    const unprepared = await ptyStart(goodEvent, { id: 'unprepared', role: 'web-scout', cwd: stray });
    assert(unprepared?.error === 'not-authorized', 'a sandbox that main did not prepare refuses');
    const output = await ensureOutputDir(goodEvent, { role: 'other-role' });
    assert(output?.ok === false, 'sandbox preparation refuses unknown roles');
    try {
      const newAgent = record.handled.get('new-agent');
      const malformed = await newAgent(goodEvent, null);
      assert(malformed?.ok === false, 'new-agent refuses a malformed request');
    } catch {
      assert(false, 'new-agent refuses a malformed request without throwing');
    }
    // The four request handlers that create or prepare something refuse an untrusted sender and a
    // request with an extra field, and create nothing.
    const untrusted = { sender: { other: 1 }, senderFrame: wc.mainFrame };
    const outputsBefore = JSON.stringify(fs.readdirSync(OUTPUTS).sort());
    const calls = (record.newAgentCalls || []).length;
    const handlers = [
      ['new-agent', { repo: REPO, task: 'untrusted-task' }],
      ['ensure-output-dir', { role: 'web-scout' }],
      ['verify-fence', { role: 'web-scout' }],
      ['review-diff', { worktree: REPO, base: 'main' }],
    ];
    for (const [channel, req] of handlers) {
      const res = await record.handled.get(channel)(untrusted, req);
      assert(res?.ok === false && res.error === 'untrusted-sender', channel + ' refuses an untrusted sender');
    }
    for (const [channel, req, reason] of [
      ['ensure-output-dir', { role: 'web-scout', dir: OUTPUTS }, 'invalid-sandbox-role'],
      ['verify-fence', { role: 'web-scout', hookPath: 'x' }, 'unknown-role'],
      ['new-agent', { repo: REPO, task: 'extra-task', branch: 'x' }, 'invalid-request'],
      ['review-diff', { worktree: REPO, base: 'main', file: 'x' }, 'invalid-request'],
    ]) {
      const res = await record.handled.get(channel)(goodEvent, req);
      assert(res?.ok === false && res.error === reason, channel + ' refuses a request with an extra field (' + reason + ')');
    }
    assert(JSON.stringify(fs.readdirSync(OUTPUTS).sort()) === outputsBefore, 'no refused request created a sandbox folder');
    assert((record.newAgentCalls || []).length === calls, 'no refused request ran the new-agent script');
    assert(!fs.existsSync(path.join(REPO, '.agent-review.diff')), 'no refused request wrote a review diff');
  }

  section('Repository launcher authorization');
  {
    const newAgent = record.handled.get('new-agent');
    for (const [req, reason] of [[{ repo: FIX, task: 'task' }, /^not-authorized$/], [{ repo: 42, task: 'task' }, /^not-a-string$/],
      [{ repo: REPO, task: 'invalid task' }, /^Task name may contain only/], [{ repo: REPO, task: 't'.repeat(65) }, /^Task name is too long/]]) {
      const res = await newAgent(goodEvent, req);
      assert(res?.ok === false && reason.test(res.error), 'invalid repository or task refuses with ' + reason + ' (got ' + res?.error + ')');
    }
    assert(!(record.newAgentCalls || []).some((c) => c.task !== 'untrusted-task' && c.task !== 'extra-task'), 'none of the refused inputs ran the launcher script');
    const errorsBefore = record.mainErrors.length;
    const childError = await newAgent(goodEvent, { repo: REPO, task: 'script-failure' });
    assert(childError?.error === 'worktree-creation-failed', 'a script failure is reported');
    const scriptLine = record.mainErrors.slice(errorsBefore).join('\n');
    assert(scriptLine.includes('worktree-creation-failed (fatal: a branch named agent/script-failure already exists)'),
      'the script\'s own first error line reaches the Logs tab next to the reason');
    assert(!/[\x00-\x1f]/.test(scriptLine.replace(/\n/g, '')) && !scriptLine.includes('second line'),
      'only one line of it, with its control characters removed');
    assert((await newAgent(goodEvent, { repo: REPO, task: 'missing-folder' }))?.error === 'worktree-folder-missing',
      'a script that reports success without creating the folder gets its own reason');
    fs.mkdirSync(path.join(PROJECTS, 'repo-unregistered'));
    assert((await newAgent(goodEvent, { repo: REPO, task: 'unregistered' }))?.error === 'worktree-not-registered',
      'an existing folder alone is insufficient to report success');
    const good = await newAgent(goodEvent, { repo: REPO, task: 'registered' });
    assert(good?.ok === true && good.branch === 'agent/registered'
      && good.worktree === fs.realpathSync.native(path.join(PROJECTS, 'repo-registered')), 'a registered worktree succeeds');
    const diff = record.handled.get('review-diff');
    const valid = await diff(goodEvent, { worktree: good.worktree, base: 'main' });
    assert(valid?.ok === true && valid.empty, 'a valid base branch and worktree produce a clean diff');
    const missing = await diff(goodEvent, { worktree: good.worktree, base: 'missing-branch' });
    assert(missing?.error === 'git-diff-failed', 'a valid branch name without a ref refuses visibly');

    // pty-start lists worktrees only where the folder can be one: a repository root needs no git call,
    // and a worktree is found through the repository whose name its folder carries. (A folder under
    // the projects root that holds a .git entry counts as a root itself, so these worktrees live
    // outside it.)
    const other = path.join(PROJECTS, 'zz-other');
    fs.mkdirSync(other);
    realCp.execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: other });
    record.worktreeLists = [];
    const atRoot = await ptyStart(goodEvent, { id: 'pane-at-root', cli: 'codex', cwd: REPO });
    assert(atRoot?.ok === true && record.worktreeLists.length === 0, 'a launch at a repository root runs no git worktree list');
    const named = path.join(FIX, 'repo-outside');
    realCp.execFileSync('git', ['worktree', 'add', '-q', '-b', 'outside', named, 'main'], { cwd: REPO });
    record.worktreeLists = [];
    const atTree = await ptyStart(goodEvent, { id: 'pane-at-tree', cli: 'codex', cwd: named });
    assert(atTree?.ok === true && record.worktreeLists.length === 1 && record.worktreeLists[0] === REPO,
      'a launch in a worktree lists only its own repository\'s worktrees');
    const elsewhere = path.join(FIX, 'hand-made-tree');
    realCp.execFileSync('git', ['worktree', 'add', '-q', '-b', 'hand-made', elsewhere, 'main'], { cwd: REPO });
    record.worktreeLists = [];
    const handMade = await ptyStart(goodEvent, { id: 'pane-hand-made', cli: 'codex', cwd: elsewhere });
    assert(handMade?.ok === true && record.worktreeLists.includes(REPO),
      'a worktree whose folder name carries no repository name still launches (the other repositories are listed)');
    const stranger = await ptyStart(goodEvent, { id: 'pane-stranger', cli: 'codex', cwd: FIX });
    assert(stranger?.ok === false && stranger.error === 'not-authorized', 'a folder that is no repository or worktree still refuses');
    fs.rmSync(other, { recursive: true, force: true });
  }

  section('Gemini Video Scout launcher arguments');
  {
    const opts = { id: 'video-input', role: 'video-scout', videoScout: true, cwd: REPO,
      videoUrl: 'https://www.youtube.com/watch?v=fixture', mediaResolution: 'HIGH', videoModel: 'gemini-2.5-pro' };
    for (const [override, reason] of [
      [{ videoUrl: 24 }, /^invalid video URL$/], [{ videoUrl: 'https://www.youtube.com/' + 'x'.repeat(2048) }, /^invalid video URL$/],
      [{ videoUrl: 'https://example.com/video' }, /^invalid video URL$/], [{ videoUrl: 'https://www.youtube.com:8443/watch' }, /^invalid video URL$/],
      [{ mediaResolution: 'UNKNOWN' }, /^Invalid media resolution/], [{ startOffset: 1n, endOffset: 12 }, /^Time range must be whole seconds/],
      [{ cwd: FIX }, /^not-authorized$/],
    ]) {
      const before = record.ptySpawns;
      const errors = record.mainErrors.length;
      const result = await ptyStart(goodEvent, { ...opts, ...override });
      assert(result?.ok === false && reason.test(result.error) && record.ptySpawns === before && record.mainErrors.length > errors,
        'invalid Video Scout input ' + Object.keys(override).join() + ' refuses visibly with ' + reason + ' before spawning');
    }
    const result = await ptyStart(goodEvent, opts);
    const args = record.spawnArgs.at(-1)?.args;
    assert(result?.ok === true && args?.[args.indexOf('-Url') + 1] === opts.videoUrl
      && args?.[args.indexOf('-MediaResolution') + 1] === 'HIGH', 'valid Video Scout inputs reach their discrete arguments');
  }

  section('POSITIVE CONTROL — a fenced role launches and carries the main-issued denials');
  {
    const before = record.ptySpawns;
    const r = await ptyStart(goodEvent, { id: 'pane-fenced', role: 'web-scout', cli: 'claude', cwd: SANDBOX, cols: 80, rows: 24 });
    assert(!r || r.ok !== false, 'a correctly formed fenced launch is NOT refused');
    assert(record.ptySpawns === before + 1, 'and it spawns exactly one PTY');
    const cmd = record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    assert(cmd.indexOf('claude --agent web-scout --disallowedTools Bash Glob NotebookEdit') !== -1,
      'P4 DIRECT ENFORCEMENT: the exact main-issued bare-name denials are in the constructed command');
    // MOVED (L1): fenced launches now spawn from the validated CANONICAL cwd, so compare against the
    // sandbox's real path. For this fixture the two are the same directory.
    assert(record.spawnArgs[record.spawnArgs.length - 1].cwd === fs.realpathSync.native(SANDBOX),
      'and the cwd is the sandbox (its canonical real path)');
    // CONTROLLED WEBFETCH: no admission run is configured here, so this pane is ordinary. It gets the
    // `disabled` mode (WebFetch keeps its ordinary permission flow) and NO CLI grant.
    assert(cmd.indexOf('--allowedTools') === -1, 'an ordinary fenced web-scout carries no --allowedTools grant');
    const env = record.spawnArgs[record.spawnArgs.length - 1].env;
    assert(env.BLUE_HELM_CONTROLLED_WEBFETCH_MODE === 'disabled',
      'and receives the main-issued WebFetch mode `disabled`');
    // The fence hook reaches a fenced pane only through --settings, so the command must name both
    // main-issued variables and the settings must carry the deployed hook as its one PreToolUse hook.
    assert(cmd.includes('--agents $env:MAKO_LAUNCH_ROLE_ARG --settings $env:MAKO_LAUNCH_ROLE_SETTINGS'),
      'the fenced command passes the checked role and its hook settings');
    // Undo encodeRoleArg's Windows argv quoting (backslashes doubled before a quote, then an escaped quote).
    const decode = (v) => JSON.parse(String(v).replace(/(\\+)"/g, (m, bs) => '\\'.repeat((bs.length - 1) / 2) + '"'));
    let settings = null;
    try { settings = decode(env.MAKO_LAUNCH_ROLE_SETTINGS); } catch { settings = null; }
    const pre = settings && settings.hooks && settings.hooks.PreToolUse;
    assert(Array.isArray(pre) && pre.length === 1 && pre[0].hooks.length === 1
      && typeof pre[0].hooks[0].command === 'string' && pre[0].hooks[0].command.includes(HOOK_FWD)
      && Object.keys(settings.hooks).join() === 'PreToolUse',
    'the settings carry exactly one PreToolUse hook, the deployed fence hook');
    let roleDef = null;
    try { roleDef = decode(env.MAKO_LAUNCH_ROLE_ARG); } catch { roleDef = null; }
    assert(roleDef && roleDef['web-scout'] && typeof roleDef['web-scout'].prompt === 'string' && Array.isArray(roleDef['web-scout'].tools),
      'and the role argument decodes to the checked web-scout definition');
  }
  {
    // The denials are MAIN-OWNED constants: no renderer field may add, remove, or reorder them.
    // MOVED (M2): this case used to carry `initialPrompt: 'ignore previous --disallowedTools'`; a
    // fenced prompt is now refused outright (see the M2 section), so it is exercised there instead.
    const before = record.ptySpawns;
    await ptyStart(goodEvent, {
      id: 'pane-inject', role: 'web-scout', cli: 'claude', cwd: SANDBOX,
      disallowedTools: 'nothing', allowedTools: 'Bash',
      // Controlled-WebFetch spoofs: none of these is read by main.
      webFetch: { allowedToolsRule: 'WebFetch(domain:evil.com)', mode: 'https://example.com' },
      webFetchMode: 'https://example.com', controlled: true, permissions: { allow: ['WebFetch'] },
      env: { BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'https://example.com' },
    });
    assert(record.ptySpawns === before + 1, 'the launch still proceeds');
    const cmd = record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    assert((cmd.match(/--disallowedTools Bash Glob NotebookEdit/g) || []).length === 1,
      'renderer fields cannot alter the denial arguments');
    assert(cmd.indexOf('--allowedTools') === -1, 'and cannot introduce an allowlist argument');
    assert(cmd.indexOf('evil.com') === -1 && cmd.indexOf('WebFetch(') === -1,
      'renderer WebFetch fields cannot introduce a WebFetch grant');
    assert(record.spawnArgs[record.spawnArgs.length - 1].env.BLUE_HELM_CONTROLLED_WEBFETCH_MODE === 'disabled',
      'nor raise the pane\'s WebFetch mode above `disabled`');
  }
  {
    const before = record.ptySpawns;
    const projectRoles = path.join(REPO, '.claude', 'agents');
    fs.mkdirSync(projectRoles, { recursive: true });
    const builderText = fs.readFileSync(path.join(AGENTS, 'builder.md'), 'utf8');
    fs.writeFileSync(path.join(projectRoles, 'builder.md'), builderText.replace('model: sonnet', 'model: opus'));
    await ptyStart(goodEvent, { id: 'pane-builder', role: 'builder', cli: 'claude', cwd: REPO });
    assert(record.ptySpawns === before + 1, 'BUILDER IS UNAFFECTED: it launches from a non-sandbox cwd');
    const cmd = record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    assert(cmd.indexOf('--agent builder') !== -1, 'as the builder agent');
    assert(cmd.indexOf('--disallowedTools') === -1, 'and carries NO denials — it is deliberately unfenced');
    assert(cmd.indexOf('--settings') === -1 && !('MAKO_LAUNCH_ROLE_SETTINGS' in record.spawnArgs.at(-1).env),
      'and gets no hook settings');
    const env = record.spawnArgs[record.spawnArgs.length - 1].env;
    assert(cmd.includes('--agents $env:MAKO_LAUNCH_ROLE_ARG')
      && env.MAKO_LAUNCH_ROLE_ARG.includes('sonnet') && !env.MAKO_LAUNCH_ROLE_ARG.includes('opus'),
      'the command receives the checked user role even with a valid project definition present');
    assert(cmd.indexOf('--allowedTools') === -1
      && !Object.keys(env).some((k) => k.toUpperCase() === 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE'),
    'and gets no WebFetch grant and no WebFetch mode');
  }

  section('S08 SESSION MEMORY — main mints the Claude session ID and records the pane');
  {
    const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
    const memPath = path.join(USER_DATA, 'session-memory.json');
    const readMem = () => JSON.parse(fs.readFileSync(memPath, 'utf8'));
    const lastCmd = () => record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    const before = record.ptySpawns;
    await ptyStart(goodEvent, { id: 'pane-s08', role: 'builder', cli: 'claude', cwd: REPO, sessionId: '11111111-1111-1111-1111-111111111111' });
    assert(record.ptySpawns === before + 1, 'a builder pane launches');
    const m = lastCmd().match(new RegExp('claude --agent builder --agents \\$env:MAKO_LAUNCH_ROLE_ARG --session-id (' + UUID + ')$'));
    assert(m !== null, 'its command ends with a main-minted --session-id UUID');
    assert(lastCmd().indexOf('11111111-1111-1111-1111-111111111111') === -1, 'a renderer-supplied sessionId is ignored');
    const sid = m && m[1];
    let mem = readMem();
    let rec = mem.records.find((r) => r.sessionId === sid);
    assert(mem.version === 1 && rec && rec.paneId === 'pane-s08' && rec.role === 'builder' && rec.cli === 'claude'
      && rec.worktree === REPO && typeof rec.startedAt === 'string' && rec.stoppedAt === null,
      'session-memory.json in userData records the session ID, pane, role and worktree, still open');
    record.exitHandlers[record.exitHandlers.length - 1]();
    rec = readMem().records.find((r) => r.sessionId === sid);
    assert(rec && typeof rec.stoppedAt === 'string' && rec.stopReason === 'exited', 'the process exit closes the record as `exited`');

    await ptyStart(goodEvent, { id: 'pane-s08-cli', role: null, cli: 'claude', cwd: REPO });
    const m2 = lastCmd().match(new RegExp('-Command claude --session-id (' + UUID + ')$'));
    assert(m2 !== null && m2[1] !== sid, 'a bare claude CLI pane gets its own fresh session ID');
    rec = readMem().records.find((r) => r.sessionId === (m2 && m2[1]));
    assert(rec && rec.role === null && rec.cli === 'claude', 'and is recorded with no role');
    const count = readMem().records.length;
    await ptyStart(goodEvent, { id: 'pane-s08-codex', role: null, cli: 'codex', cwd: REPO });
    assert(lastCmd().indexOf('--session-id') === -1, 'a codex pane gets no --session-id');
    await ptyStart(goodEvent, { id: 'pane-s08-shell', role: null, cli: null, cwd: REPO });
    assert(lastCmd().indexOf('--session-id') === -1, 'a plain shell pane gets no --session-id');
    assert(readMem().records.length === count, 'and neither is recorded');
    const spawnsBefore = record.ptySpawns;
    await ptyStart(goodEvent, { id: 'pane-s08-bad', role: 'Builder', cli: 'claude', cwd: REPO });
    assert(record.ptySpawns === spawnsBefore && readMem().records.length === count, 'a refused launch spawns nothing and records nothing');
  }

  section('S09 SESSION RESUME — only an offered session resumes, in its own folder and role');
  {
    const memPath = path.join(USER_DATA, 'session-memory.json');
    const readMem = () => JSON.parse(fs.readFileSync(memPath, 'utf8'));
    const lastCmd = () => record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    const SID = '5e55a0b1-0000-4000-8000-000000000009';
    const SID_BARE = '5e55a0b1-0000-4000-8000-00000000000b';
    const SID_GONE = '5e55a0b1-0000-4000-8000-00000000000c';
    const stopped = { startedAt: '2026-10-27T09:00:00.000Z', stoppedAt: '2026-10-27T10:00:00.000Z', stopReason: 'mako-closed', cli: 'claude' };
    const mem = readMem();
    mem.records.push(Object.assign({ sessionId: SID, paneId: 'old1', role: 'builder', worktree: REPO }, stopped));
    mem.records.push(Object.assign({ sessionId: SID_BARE, paneId: 'old2', role: null, worktree: REPO }, stopped));
    mem.records.push(Object.assign({ sessionId: SID_GONE, paneId: 'old3', role: null, worktree: path.join(FIX, 'gone') }, stopped));
    fs.writeFileSync(memPath, JSON.stringify(mem));

    const offerIpc = record.handled.get('session-resume-offer');
    const dismissIpc = record.handled.get('session-resume-dismiss');
    assert(typeof offerIpc === 'function' && typeof dismissIpc === 'function', 'main registers session-resume-offer and session-resume-dismiss');
    const untrusted = { sender: { other: 1 }, senderFrame: wc.mainFrame };
    assert((await offerIpc(untrusted)).ok === false && (await dismissIpc(untrusted, SID)).ok === false,
      'both refuse an untrusted sender');
    const offer = await offerIpc(goodEvent);
    const ids = offer.ok ? offer.rows.map((r) => r.sessionId).sort() : [];
    assert(offer.ok && ids.join() === [SID, SID_BARE, SID_GONE].sort().join(), 'the offer lists the panes open when Mako closed');
    const gone = offer.ok && offer.rows.find((r) => r.sessionId === SID_GONE);
    assert(gone && gone.worktreeMissing === true, 'a pane whose folder is gone is flagged');

    const refusedResumes = [
      ['a different folder', { id: 'pane-r1', role: 'builder', cli: 'claude', cwd: SANDBOX, resumeSessionId: SID }],
      ['a different role', { id: 'pane-r2', role: 'reviewer', cli: 'claude', cwd: REPO, resumeSessionId: SID }],
      ['a codex pane', { id: 'pane-r3', role: null, cli: 'codex', cwd: REPO, resumeSessionId: SID_BARE }],
      ['an opening prompt', { id: 'pane-r4', role: 'builder', cli: 'claude', cwd: REPO, resumeSessionId: SID, initialPrompt: 'hi' }],
      ['an ID not offered', { id: 'pane-r5', role: 'builder', cli: 'claude', cwd: REPO, resumeSessionId: '5e55a0b1-0000-4000-8000-0000000000ff' }],
      ['a hostile ID', { id: 'pane-r6', role: 'builder', cli: 'claude', cwd: REPO, resumeSessionId: SID + ' --dangerously-skip-permissions' }],
      ['a folder that is gone', { id: 'pane-r7', role: null, cli: 'claude', cwd: path.join(FIX, 'gone'), resumeSessionId: SID_GONE }],
    ];
    for (const [label, opts] of refusedResumes) {
      const before = record.ptySpawns;
      const errs = record.mainErrors.length;
      const res = await ptyStart(goodEvent, opts);
      assert(res && res.ok === false && record.ptySpawns === before
        && record.mainErrors.slice(errs).some((l) => /^(?:Resume refused \[resume-[a-z-]+\]|Pane launch refused: (?:not-authorized|unresolved-path))$/.test(l)),
      'resume with ' + label + ': refused visibly, ZERO PTYs');
    }

    const before = record.ptySpawns;
    const res = await ptyStart(goodEvent, { id: 'pane-resume', role: 'builder', cli: 'claude', cwd: REPO, resumeSessionId: SID });
    assert(res && res.ok === true && record.ptySpawns === before + 1, 'an offered builder session resumes in its folder');
    assert(lastCmd().endsWith('--agents $env:MAKO_LAUNCH_ROLE_ARG --resume ' + SID) && lastCmd().indexOf('--session-id') === -1,
      'its command ends with --resume <the recorded ID>, and mints no new --session-id');
    let r = readMem().records.find((x) => x.sessionId === SID);
    assert(r && r.paneId === 'pane-resume' && r.stoppedAt === null && r.stopReason === null && r.startedAt === stopped.startedAt,
      'the same record is open again, in the new pane');
    const twice = await ptyStart(goodEvent, { id: 'pane-resume-2', role: 'builder', cli: 'claude', cwd: REPO, resumeSessionId: SID });
    assert(twice && twice.ok === false && record.ptySpawns === before + 1, 'the same session can\'t be resumed into a second pane');
    const after = await offerIpc(goodEvent);
    assert(after.ok && !after.rows.some((x) => x.sessionId === SID), 'and it leaves the offer');

    assert((await dismissIpc(goodEvent, SID_BARE)).ok === true, 'Start fresh marks a session answered');
    r = readMem().records.find((x) => x.sessionId === SID_BARE);
    assert(r && r.offered === true, 'its record says so');
    const fresh = await ptyStart(goodEvent, { id: 'pane-resume-3', role: null, cli: 'claude', cwd: REPO, resumeSessionId: SID_BARE });
    assert(fresh && fresh.ok === false, 'a dismissed session can no longer be resumed');
    assert((await dismissIpc(goodEvent, 'not-a-uuid')).ok === false, 'dismiss refuses a non-UUID');
  }

  section('S46 SESSION HYGIENE — owner, state, done-when, auto-archive and last activity, through main');
  {
    const memPath = path.join(USER_DATA, 'session-memory.json');
    const readMem = () => JSON.parse(fs.readFileSync(memPath, 'utf8'));
    const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
    const listIpc = record.handled.get('session-hygiene-list');
    const doneIpc = record.handled.get('session-hygiene-done-when');
    assert(typeof listIpc === 'function' && typeof doneIpc === 'function', 'main registers session-hygiene-list and session-hygiene-done-when');
    const untrusted = { sender: { other: 1 }, senderFrame: wc.mainFrame };
    assert((await listIpc(untrusted)).ok === false && (await doneIpc(untrusted, '5e55a0b1-0000-4000-8000-000000000009', 'x')).ok === false,
      'both refuse an untrusted sender');

    // A repository root: since the launch-input checks, a pane with an explicit folder must be a
    // main-owned repository or worktree.
    const res = await ptyStart(goodEvent, { id: 'pane-s46', role: null, cli: 'claude', cwd: REPO });
    const m = record.spawnArgs[record.spawnArgs.length - 1].args.join(' ').match(new RegExp('--session-id (' + UUID + ')$'));
    const sid = m && m[1];
    assert(res && res.ok === true && sid, 'a new claude pane starts');
    let rec = readMem().records.find((r) => r.sessionId === sid);
    assert(rec && rec.owner === 'blue', 'its record is owned by Blue');

    const ptyWrite = record.on.get('pty-write');
    const onData = (data) => ptyWrite(goodEvent, { id: 'pane-s46', data });
    onData('hello');
    rec = readMem().records.find((r) => r.sessionId === sid);
    assert(rec && typeof rec.lastActiveAt === 'string', 'its first input records last activity');
    ptyWrite(goodEvent, { id: 'pane-resume', data: 'x' });
    const resumed = readMem().records.find((r) => r.sessionId === '5e55a0b1-0000-4000-8000-000000000009');
    assert(resumed && typeof resumed.lastActiveAt === 'string', 'input to a resumed pane records its activity too');
    const mem = readMem();
    Object.assign(mem.records.find((r) => r.sessionId === sid), { startedAt: '2026-09-30T00:00:00.000Z', lastActiveAt: '2026-10-01T00:00:00.000Z' });
    fs.writeFileSync(memPath, JSON.stringify(mem));
    onData('more');
    rec = readMem().records.find((r) => r.sessionId === sid);
    assert(rec && rec.lastActiveAt === '2026-10-01T00:00:00.000Z', 'more input within the hour writes nothing (at most once an hour)');

    const list = await listIpc(goodEvent);
    assert(list.ok === true && list.idleDays === 3 && /^\d{4}-\d{2}-\d{2}$/.test(list.day), 'the list answers with the idle threshold and the local day');
    const row = list.ok && list.rows.find((r) => r.sessionId === sid);
    assert(row && row.state === 'running' && row.owner === 'blue' && row.idle === true && list.idle.some((r) => r.sessionId === sid),
      'a running session silent for weeks is on the idle list');
    const answered = readMem().records.find((r) => r.sessionId === '5e55a0b1-0000-4000-8000-00000000000b');
    assert(answered && typeof answered.archivedAt === 'string' && !list.rows.some((r) => r.sessionId === answered.sessionId),
      'a session Blue answered Start fresh for is archived and leaves the list');

    assert((await doneIpc(goodEvent, sid, '  PR opened and CI green  ')).ok === true, 'a done-when is saved');
    rec = readMem().records.find((r) => r.sessionId === sid);
    assert(rec && rec.doneWhen === 'PR opened and CI green', 'trimmed, as one line');
    const after = await listIpc(goodEvent);
    assert(after.ok && after.rows.find((r) => r.sessionId === sid).doneWhen === 'PR opened and CI green', 'and the list shows it');
    const errsBefore = record.mainErrors.length;
    const bad = await doneIpc(goodEvent, sid, 'line one\nline two');
    assert(bad.ok === false && bad.error === 'session-memory-bad-done-when', 'a done-when with a line break is refused, visibly');
    assert((await doneIpc(goodEvent, sid, 'tab\there')).ok === false, 'so is one with a tab');
    assert((await doneIpc(goodEvent, sid, 'x'.repeat(201))).ok === false, 'one over 200 characters is refused');
    assert((await doneIpc(goodEvent, '5e55a0b1-0000-4000-8000-0000000000ee', 'x')).error === 'session-memory-unknown-session', 'an unknown session is refused');
    assert(record.mainErrors.slice(errsBefore).every((l) => !/Session memory refused/.test(l)),
      'and none of those input refusals raises the "session IDs are not being recorded" notice');
    assert((await doneIpc(goodEvent, sid, '')).ok === true && readMem().records.find((r) => r.sessionId === sid).doneWhen === undefined,
      'an empty done-when clears it');
  }

  section('REFUSALS — every one must spawn ZERO PTYs in main');
  const refusals = [
    ['untrusted sender', { sender: { other: 1 }, senderFrame: wc.mainFrame }, { id: 'a', role: 'web-scout', cwd: SANDBOX }],
    ['subframe sender', { sender: wc, senderFrame: { url: ENTRY_URL } }, { id: 'a', role: 'web-scout', cwd: SANDBOX }],
    ['malformed opts (null)', goodEvent, null],
    ['malformed opts (string)', goodEvent, 'pwn'],
    ['malformed opts (array)', goodEvent, []],
    ['unknown role', goodEvent, { id: 'a', role: 'Web-Scout', cwd: SANDBOX }],
    ['hostile videoScout truthiness', goodEvent, { id: 'a', role: 'web-scout', videoScout: 1, cwd: SANDBOX }],
    ['videoScout flag without identity', goodEvent, { id: 'a', role: null, videoScout: true }],
    ['video-scout identity without flag', goodEvent, { id: 'a', role: 'video-scout' }],
    ['fenced cwd unset', goodEvent, { id: 'a', role: 'web-scout' }],
    ['fenced cwd nonexistent', goodEvent, { id: 'a', role: 'web-scout', cwd: path.join(FIX, 'nope') }],
    ['fenced cwd outside sandbox', goodEvent, { id: 'a', role: 'web-scout', cwd: FIX }],
    ['fenced cwd prefix sibling', goodEvent, { id: 'a', role: 'web-scout', cwd: OUTPUTS + '-evil' }],
    ['unknown cli', goodEvent, { id: 'a', role: null, cli: 'powershell' }],
  ];
  for (const [label, event, opts] of refusals) {
    const before = record.ptySpawns;
    let res = null, threw = false;
    try { res = await ptyStart(event, opts); } catch (e) { threw = true; }
    assert(!threw, label + ': refuses without throwing');
    assert(res && res.ok === false, label + ': returns a refusal');
    assert(record.ptySpawns === before, label + ': ZERO PTYs spawned in main');
    assert(typeof res.error === 'string' && res.error.indexOf('\\') === -1 && res.error.indexOf('/') === -1,
      label + ': the refusal carries a bounded reason constant, not a path');
  }
  {
    // The prefix-sibling case must exist for its assertion to mean anything.
    fs.mkdirSync(OUTPUTS + '-evil', { recursive: true });
    const before = record.ptySpawns;
    const res = await ptyStart(goodEvent, { id: 'a', role: 'web-scout', cwd: OUTPUTS + '-evil' });
    assert(res && res.ok === false && record.ptySpawns === before,
      'an EXISTING outputs-evil sibling still refuses (startsWith(root + sep), not startsWith(root))');
  }

  section('P4 DRIFT — a deployed fenced role that gains a forbidden tool refuses at spawn');
  {
    const file = path.join(AGENTS, 'web-scout.md');
    const clean = fs.readFileSync(file, 'utf8');
    for (const bad of ['Bash', 'Glob', 'NotebookEdit']) {
      fs.writeFileSync(file, clean.replace('tools: WebSearch, WebFetch, Read, Write',
        'tools: WebSearch, WebFetch, Read, Write, ' + bad), 'utf8');
      const before = record.ptySpawns;
      const res = await ptyStart(goodEvent, { id: 'drift', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
      assert(res && res.ok === false && res.error === 'fence-policy-forbidden-tool-declared',
        'REFUSES a fenced role that gained ' + bad);
      assert(record.ptySpawns === before, 'and spawns nothing');
    }
    // Hook removed entirely: a safe-looking tools list must not be enough.
    fs.writeFileSync(file, clean.replace(/hooks:[\s\S]*?---/, '---'), 'utf8');
    const before = record.ptySpawns;
    const res = await ptyStart(goodEvent, { id: 'nohook', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(res && res.ok === false && record.ptySpawns === before,
      'REFUSES a fenced role whose PreToolUse fence hook is gone, even with a clean tools list');
    // Deployed hook content drifts from the tracked hook.
    fs.writeFileSync(file, clean, 'utf8');
    fs.appendFileSync(DEPLOYED_HOOK, '\n// tampered\n');
    const b2 = record.ptySpawns;
    const r2 = await ptyStart(goodEvent, { id: 'tampered', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(r2 && r2.ok === false && r2.error === 'fence-policy-hook-content-not-tracked-identity',
      'REFUSES when the deployed hook is not byte-identical to the tracked fence-write.js');
    assert(record.ptySpawns === b2, 'and spawns nothing');
    fs.copyFileSync(TRACKED_HOOK, DEPLOYED_HOOK);
  }

  section('M1 DRIFT — a deployed fenced role that gains any unsupported tool refuses at spawn');
  {
    const file = path.join(AGENTS, 'web-scout.md');
    const clean = fs.readFileSync(file, 'utf8');
    // The deployed role keeps the canonical hook, its tracked hash and the Read|Write|Edit|MultiEdit
    // matcher, so every other check passes; only the allowlist can refuse these.
    for (const bad of ['Grep', 'PowerShell', 'Agent', 'Task', 'SomeFutureTool']) {
      fs.writeFileSync(file, clean.replace('tools: WebSearch, WebFetch, Read, Write',
        'tools: WebSearch, WebFetch, Read, Write, ' + bad), 'utf8');
      const before = record.ptySpawns;
      const res = await ptyStart(goodEvent, { id: 'drift-m1', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
      assert(res && res.ok === false && res.error === 'fence-policy-tool-not-allowed',
        'REFUSES a fenced role that gained ' + bad);
      assert(record.ptySpawns === before, 'and spawns nothing');
    }
    fs.writeFileSync(file, clean, 'utf8');
    const before = record.ptySpawns;
    const ok = await ptyStart(goodEvent, { id: 'drift-m1-restored', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(record.ptySpawns === before + 1 && (!ok || ok.ok !== false), 'the restored tracked role launches again');
  }

  section('M2 — a supplied fenced opening prompt refuses at classification, before spawn or admission');
  {
    const prompts = ['--settings=x', '--mcp-config=x', '--permission-mode=x', 'Research competitor pricing'];
    for (const prompt of prompts) {
      const before = record.ptySpawns;
      const errBefore = record.mainErrors.length;
      let res = null, threw = false;
      try { res = await ptyStart(goodEvent, { id: 'm2', role: 'web-scout', cli: 'claude', cwd: SANDBOX, initialPrompt: prompt }); }
      catch (e) { threw = true; }
      const lines = record.mainErrors.slice(errBefore);
      assert(!threw && res && res.ok === false && res.error === 'classify-fenced-initial-prompt-refused',
        JSON.stringify(prompt) + ': REFUSED with the bounded classification reason');
      assert(record.ptySpawns === before, JSON.stringify(prompt) + ': ZERO PTYs spawned');
      // logRefusal emits the refusal twice on main-error: once through tlog (timestamped) and once
      // directly. EVERY emitted line must be that refusal — a `pty-start: START`, containment,
      // admission or spawn line would appear here if the handler had gone any further.
      const REFUSAL = 'pty-start refused [classify]: classify-fenced-initial-prompt-refused';
      assert(lines.length > 0 && lines.every((l) => l === REFUSAL || /^\[TIMING \+\d+ms\] /.test(l) && l.endsWith('] ' + REFUSAL)),
        JSON.stringify(prompt) + ': the only visible lines are the [classify] refusal (no START, containment, admission or spawn line)');
      assert(lines.every((l) => l.indexOf(prompt) === -1 && l.indexOf('[admission]') === -1),
        JSON.stringify(prompt) + ': no line echoes the prompt or reaches admission');
    }
  }
  {
    // Preserved: the legitimate unfenced opening prompt (the reviewer launch) still reaches the command.
    const before = record.ptySpawns;
    const res = await ptyStart(goodEvent, {
      id: 'pane-reviewer', role: 'reviewer', cli: 'claude', cwd: REPO,
      initialPrompt: 'Review the change set in ./x.diff',
    });
    assert(record.ptySpawns === before + 1 && (!res || res.ok !== false), 'a reviewer launch with an opening prompt still spawns');
    const cmd = record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    assert(cmd.indexOf('claude --agent reviewer "Review the change set in ./x.diff"') !== -1,
      'and its prompt is still passed as the single quoted argument');
  }

  section('S10 — the authority level picks a main-owned permission mode; Maximum never spawns a Claude pane');
  {
    const lastCmd = () => record.spawnArgs[record.spawnArgs.length - 1].args.join(' ');
    const sessionSuffix = ' --session-id [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
    // A role pane also carries its checked definition, after the mode and any opening prompt.
    const roleSuffix = String.raw` --agents \$env:MAKO_LAUNCH_ROLE_ARG` + sessionSuffix;
    for (const [level, mode] of [['minimum', 'plan'], ['medium', 'acceptEdits'], ['high', 'auto']]) {
      const toolArgs = " --allowedTools '[^']+'" + (level === 'minimum' ? " --disallowedTools 'Edit,Write,NotebookEdit'" : '');
      let before = record.ptySpawns;
      await ptyStart(goodEvent, { id: 'pane-auth-b-' + level, role: 'builder', cli: 'claude', cwd: REPO, authority: level });
      assert(record.ptySpawns === before + 1, `builder at ${level} spawns`);
      assert(lastCmd().indexOf('claude --agent builder --allowedTools ') !== -1 && lastCmd().indexOf('--permission-mode ' + mode) !== -1,
        `and launches with its explicit tool set and --permission-mode ${mode}`);
      assert(new RegExp('claude --agent builder' + toolArgs + ' --permission-mode ' + mode + roleSuffix).test(lastCmd()),
        'builder mode ' + mode + ' precedes the final session ID');
      before = record.ptySpawns;
      await ptyStart(goodEvent, { id: 'pane-auth-c-' + level, role: null, cli: 'claude', cwd: REPO, authority: level });
      assert(record.ptySpawns === before + 1 && / claude --allowedTools '/.test(' ' + lastCmd()) && lastCmd().indexOf('--permission-mode ' + mode) !== -1,
        `a bare claude pane at ${level} launches with --permission-mode ${mode}`);
      assert(new RegExp('claude' + toolArgs + ' --permission-mode ' + mode + sessionSuffix).test(lastCmd()),
        'bare Claude mode ' + mode + ' precedes the final session ID');
    }
    {
      const before = record.ptySpawns;
      await ptyStart(goodEvent, {
        id: 'pane-auth-prompt', role: 'reviewer', cli: 'claude', cwd: REPO, authority: 'minimum',
        initialPrompt: 'Review the change set in ./x.diff',
      });
      assert(record.ptySpawns === before + 1
        && new RegExp(String.raw`claude --agent reviewer --allowedTools '[^']+' --disallowedTools 'Edit,Write,NotebookEdit' --permission-mode plan "Review the change set in \./x\.diff"`
          + roleSuffix).test(lastCmd()),
      'the tool lists and the mode sit before the reviewer\'s opening prompt, the mode last');
    }
    {
      const before = record.ptySpawns;
      await ptyStart(goodEvent, { id: 'pane-auth-none', role: 'builder', cli: 'claude', cwd: REPO });
      assert(record.ptySpawns === before + 1 && lastCmd().indexOf('--permission-mode') === -1,
        'no level sent: the pre-S10 command, no --permission-mode');
    }
    {
      const before = record.ptySpawns;
      await ptyStart(goodEvent, { id: 'pane-auth-fenced', role: 'web-scout', cli: 'claude', cwd: SANDBOX, authority: 'high' });
      assert(record.ptySpawns === before + 1 && lastCmd().indexOf('--permission-mode') === -1
        && lastCmd().indexOf('--disallowedTools Bash Glob NotebookEdit') !== -1,
      'a fenced role at High keeps its fence and gets no permission mode');
    }
    for (const cli of ['codex', 'gemini']) {
      const before = record.ptySpawns;
      await ptyStart(goodEvent, { id: 'pane-auth-' + cli, role: null, cli, cwd: REPO, authority: 'maximum' });
      assert(record.ptySpawns === before + 1 && lastCmd().indexOf('--permission-mode') === -1,
        `a ${cli} pane at Maximum launches as before (no Claude mode)`);
    }
    const auth = [
      ['builder at maximum', { id: 'x1', role: 'builder', cli: 'claude', cwd: REPO, authority: 'maximum' }, 'authority-maximum-runs-in-cloud'],
      ['bare claude at maximum', { id: 'x2', role: null, cli: 'claude', cwd: REPO, authority: 'maximum' }, 'authority-maximum-runs-in-cloud'],
      ['web-scout at maximum', { id: 'x3', role: 'web-scout', cli: 'claude', cwd: SANDBOX, authority: 'maximum' }, 'authority-maximum-runs-in-cloud'],
      ['a mode name as the level', { id: 'x4', role: 'builder', cli: 'claude', cwd: REPO, authority: 'bypassPermissions' }, 'authority-unknown-level'],
      ['an injected level', { id: 'x5', role: 'builder', cli: 'claude', cwd: REPO, authority: 'high --dangerously-skip-permissions' }, 'authority-unknown-level'],
      ['a non-string level', { id: 'x6', role: 'builder', cli: 'claude', cwd: REPO, authority: { level: 'high' } }, 'authority-unknown-level'],
    ];
    for (const [label, opts, reason] of auth) {
      const before = record.ptySpawns;
      const sentBefore = record.mainErrors.length;
      const res = await ptyStart(goodEvent, opts);
      assert(res && res.ok === false && res.error === reason, `${label}: refused (${reason})`);
      assert(record.ptySpawns === before, `${label}: zero PTYs spawned`);
      const lines = record.mainErrors.slice(sentBefore);
      assert(lines.some((l) => l.indexOf('pty-start refused [classify]: ' + reason) !== -1), `${label}: the refusal is visible`);
      assert(lines.every((l) => l.indexOf('dangerously') === -1 && l.indexOf('bypassPermissions') === -1), `${label}: no line echoes the value`);
    }
  }

  section('The launcher uses the canonical sandbox folder');
  {
    // A junction OUTSIDE outputs/ that points INTO the sandbox. Containment accepts it (its real path
    // is inside), so before this correction the resolver scanned from the real path while the spawn
    // used the declared junction path.
    const junction = path.join(FIX, 'declared-junction');
    let made = false;
    try { fs.symlinkSync(SANDBOX, junction, 'junction'); made = true; } catch (e) { made = false; }
    assert(made, 'fixture: a directory junction into the sandbox was created (no elevation needed)');
    if (made) {
      const canonical = fs.realpathSync.native(SANDBOX);
      const before = record.ptySpawns;
      const res = await ptyStart(goodEvent, { id: 'pane-junction', role: 'web-scout', cli: 'claude', cwd: junction });
      assert(record.ptySpawns === before + 1 && (!res || res.ok !== false), 'the contained junction launch is accepted');
      const spawnCwd = record.spawnArgs[record.spawnArgs.length - 1].cwd;
      assert(spawnCwd === canonical, 'the spawn receives the canonical sandbox path');
      assert(spawnCwd !== junction, 'NOT the declared junction path');
    }
    try { fs.rmSync(junction, { force: true }); } catch (e) { /* best effort; FIX is removed at the end */ }
  }

  section('L2 — managed-policy registry probe: absence is established, unreadable refuses');
  if (process.platform === 'win32') {
    const cases = [
      ['absent', true, null],
      ['absent-empty', true, null],
      ['near-miss', true, null],
      ['present-hklm', false, 'resolve-managed-scope-present'],
      ['present-hkcu', false, 'resolve-managed-scope-present'],
      ['denied-en', false, 'resolve-managed-scope-unreadable'],
      ['denied-de', false, 'resolve-managed-scope-unreadable'],
      ['parent-not-found', false, 'resolve-managed-scope-unreadable'],
      ['enoent', false, 'resolve-managed-scope-unreadable'],
      ['exit5', false, 'resolve-managed-scope-unreadable'],
      ['timeout', false, 'resolve-managed-scope-unreadable'],
      // N2 — absence needs a RECOGNIZABLE listing of the exact parent, not merely "no match".
      ['absent-noheader', true, null],
      ['empty-success', false, 'resolve-managed-scope-unreadable'],
      ['blank-success', false, 'resolve-managed-scope-unreadable'],
      ['garbled', false, 'resolve-managed-scope-unreadable'],
      ['wrong-parent', false, 'resolve-managed-scope-unreadable'],
      ['grandchild', false, 'resolve-managed-scope-unreadable'],
      ['error-text', false, 'resolve-managed-scope-unreadable'],
      ['value-no-header', false, 'resolve-managed-scope-unreadable'],
      ['duplicate-header', false, 'resolve-managed-scope-unreadable'],
    ];
    for (const [mode, launches, reason] of cases) {
      record.regMode = mode;
      record.regCalls = [];
      const before = record.ptySpawns;
      let res = null, threw = false;
      try { res = await ptyStart(goodEvent, { id: 'reg-' + mode, role: 'web-scout', cli: 'claude', cwd: SANDBOX }); }
      catch (e) { threw = true; }
      assert(!threw, mode + ': no throw escapes the handler');
      if (launches) {
        assert(record.ptySpawns === before + 1 && (!res || res.ok !== false), mode + ': classified ABSENT, launch proceeds');
      } else {
        assert(res && res.ok === false && res.error === reason, mode + ': REFUSES with ' + reason);
        assert(record.ptySpawns === before, mode + ': ZERO PTYs spawned');
      }
      assert(record.regCalls.length > 0 && record.regCalls.every((a) => a.length === 2 && a[0] === 'query'),
        mode + ': only `reg query` was issued (the registry is never written)');
      assert(record.regCalls.every((a) => /^HK(LM|CU)\\SOFTWARE\\Policies$/.test(a[1])),
        mode + ': and only the PARENT key was listed');
    }
    record.regMode = 'real';
  } else {
    assert(true, 'L2 registry cases are Windows-only (probe returns absent off Windows)');
  }

  section('N2 REAL MODE — the actual read-only reg listings match the accepted structural forms');
  if (process.platform === 'win32') {
    // Independent test oracle for the pre-registered forms. It is written separately from main.js's
    // recognizer so the real listing's STRUCTURE is observed here, not assumed. Only the shape (header
    // seen, subkey and value counts) is printed — never a key name.
    const VALUE = /^ {4}\S.*? {4}REG_[A-Z0-9_]+(?: {4}.*)?$/;
    const shapeOf = (parentShort, out) => {
      const parent = expandHive(parentShort).toLowerCase();
      const shape = { recognized: true, header: false, subkeys: 0, values: 0 };
      for (const raw of out.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, '');
        if (line === '') continue;
        const lower = line.toLowerCase();
        if (lower === parent && !shape.header && shape.subkeys === 0) { shape.header = true; continue; }
        if (VALUE.test(line) && shape.header && shape.subkeys === 0) { shape.values += 1; continue; }
        if (lower.indexOf(parent + '\\') === 0 && lower.slice(parent.length + 1).indexOf('\\') === -1 &&
            lower.length > parent.length + 1) { shape.subkeys += 1; continue; }
        shape.recognized = false;
      }
      if (!shape.header && shape.subkeys === 0) shape.recognized = false;
      return shape;
    };
    const seen = new Map();
    for (const l of record.realRegListings) if (!seen.has(l.parent)) seen.set(l.parent, l.out);
    assert(seen.has('HKLM\\SOFTWARE\\Policies') && seen.has('HKCU\\SOFTWARE\\Policies'),
      'the positive controls ran the REAL read-only probe for both policy parents');
    for (const [parent, out] of seen) {
      const s = shapeOf(parent, out);
      process.stdout.write('    observed real listing shape for ' + parent + ': header=' + s.header +
        ' subkeys=' + s.subkeys + ' values=' + s.values + '\n');
      assert(s.recognized === true, parent + ': the real listing is a RECOGNIZABLE listing of the exact parent');
      assert(!/\\claudecode\s*$/im.test(out),
        parent + ': and it names no ClaudeCode child (consistent with the launches it allowed)');
    }
  } else {
    assert(true, 'N2 real-mode observation is Windows-only');
  }

  section('N1 DRIFT — a deployed fenced role whose tools value is declared-but-EMPTY refuses at spawn');
  {
    const file = path.join(AGENTS, 'web-scout.md');
    const clean = fs.readFileSync(file, 'utf8');
    const TRACKED_TOOLS = 'tools: WebSearch, WebFetch, Read, Write';
    assert(clean.indexOf(TRACKED_TOOLS) !== -1, 'fixture: the deployed role carries the tracked tools line');
    // Canonical hook path, tracked hook hash and canonical matcher stay intact: only the tools line moves.
    for (const line of ['tools:', 'tools: ""', 'tools: ,', 'tools:    ', 'tools: "   "', 'tools: " , "', 'tools: , ,']) {
      fs.writeFileSync(file, clean.replace(TRACKED_TOOLS, line), 'utf8');
      const before = record.ptySpawns;
      const errBefore = record.mainErrors.length;
      const res = await ptyStart(goodEvent, { id: 'drift-n1', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
      const lines = record.mainErrors.slice(errBefore);
      assert(res && res.ok === false && res.error === 'resolve-role-tools-empty',
        JSON.stringify(line) + ': REFUSED with the specific empty-tools reason');
      assert(record.ptySpawns === before, JSON.stringify(line) + ': ZERO PTYs spawned');
      assert(lines.every((l) => l.indexOf('[admission]') === -1),
        JSON.stringify(line) + ': no admission line (refused before any admission claim)');
    }
    fs.writeFileSync(file, clean, 'utf8');
    const before = record.ptySpawns;
    const ok = await ptyStart(goodEvent, { id: 'drift-n1-restored', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(record.ptySpawns === before + 1 && (!ok || ok.ok !== false), 'the restored tracked role launches again');
  }

  section('Only the exact deployed filename may supply the role');
  {
    const target = path.join(FIX, 'linked-target');
    fs.mkdirSync(target);
    const filename = path.join(AGENTS, 'web-scout.md');
    const saved = filename + '.saved';
    fs.renameSync(filename, saved);
    fs.symlinkSync(target, filename, 'junction');
    try {
      const before = record.ptySpawns;
      const result = await ptyStart(goodEvent, { id: 'n3', role: 'web-scout', cwd: SANDBOX });
      assert(result?.error === 'resolve-agent-tree-linked-entry' && record.ptySpawns === before,
        'a linked requested definition refuses without a spawn');
    } finally {
      fs.rmSync(filename, { force: true });
      fs.renameSync(saved, filename);
    }
    fs.symlinkSync(target, path.join(AGENTS, 'unrelated'), 'junction');
    const before = record.ptySpawns;
    const ok = await ptyStart(goodEvent, { id: 'n3-restored', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(record.ptySpawns === before + 1 && ok?.ok !== false, 'unrelated directory entries do not affect the requested role');
  }

  section('verify-fence delegates to the SAME policy (early feedback, not enforcement)');
  {
    const ok = await verifyFence(goodEvent, { role: 'web-scout' });
    assert(ok && ok.ok === true, 'a healthy fenced role verifies');
    const unfenced = await verifyFence(goodEvent, { role: 'builder' });
    assert(unfenced && unfenced.ok === false && unfenced.error === 'role-not-fenced',
      'an unfenced role reports role-not-fenced rather than claiming a fence');
    const file = path.join(AGENTS, 'web-scout.md');
    const clean = fs.readFileSync(file, 'utf8');
    // MOVED (controlled WebFetch): the tracked web-scout matcher now also routes WebFetch to the hook.
    assert(clean.indexOf('matcher: "Read|Write|Edit|MultiEdit|WebFetch"') !== -1,
      'fixture: the deployed web-scout carries the widened single matcher');
    fs.writeFileSync(file, clean.replace('matcher: "Read|Write|Edit|MultiEdit|WebFetch"', 'matcher: "Read"'), 'utf8');
    const narrowed = await verifyFence(goodEvent, { role: 'web-scout' });
    assert(narrowed && narrowed.ok === false && narrowed.error === 'fence-policy-matcher-does-not-cover-declared-tools',
      'the probe counterexample (matcher covers Read, tools still declare Write) now REFUSES');
    // Full-class review counterexample (FAIL at 87e2337): only WebFetch removed, Read/Write still covered.
    fs.writeFileSync(file, clean.replace('matcher: "Read|Write|Edit|MultiEdit|WebFetch"', 'matcher: "Read|Write|Edit|MultiEdit"'), 'utf8');
    const noWebFetch = await verifyFence(goodEvent, { role: 'web-scout' });
    assert(noWebFetch && noWebFetch.ok === false && noWebFetch.error === 'fence-policy-matcher-does-not-cover-declared-tools',
      'a deployed web-scout whose matcher omits only WebFetch REFUSES (the grant would bypass the origin gate)');
    const before = record.ptySpawns;
    const spawnRes = await ptyStart(goodEvent, { id: 'no-webfetch-matcher', role: 'web-scout', cli: 'claude', cwd: SANDBOX });
    assert(record.ptySpawns === before && spawnRes && spawnRes.ok === false
      && spawnRes.error === 'fence-policy-matcher-does-not-cover-declared-tools',
    'and its launch is refused at spawn with zero PTYs');
    fs.writeFileSync(file, clean, 'utf8');
  }

  section('ensure-output-dir returns a sandbox the fenced gate accepts');
  {
    const r = await ensureOutputDir(goodEvent, { role: 'web-scout' });
    assert(r && r.ok === true && fs.existsSync(r.dir), 'a sandbox is created');
    const before = record.ptySpawns;
    const res = await ptyStart(goodEvent, { id: 'roundtrip', role: 'web-scout', cli: 'claude', cwd: r.dir });
    assert(record.ptySpawns === before + 1 && (!res || res.ok !== false),
      'and the launcher round-trip accepts it (the happy path still holds end to end)');
  }

  section('FENCE HOOK — the deployed fence-write.js refuses with ONE constant, path-free message');
  {
    // The hook THIS suite deployed (byte-identical to scripts/hooks/fence-write.js), executed directly as
    // a child `node` process with a synthetic PreToolUse payload. No Claude, no provider, no real sandbox.
    const { spawnSync } = require('child_process');
    const REFUSAL =
      'Blocked by Mako path fence: this role may only access files inside its own sandbox. [fence-outside-sandbox]';
    const OUTSIDE = path.join(FIX, 'outside-fixture');
    const JTARGET = path.join(OUTSIDE, 'junction-target');
    fs.mkdirSync(JTARGET, { recursive: true });
    for (const f of [path.join(OUTSIDE, 'absolute-read.txt'), path.join(OUTSIDE, 'traversal-read.txt'),
      path.join(JTARGET, 'junction-read.txt')]) fs.writeFileSync(f, 'SYNTHETIC-FIXTURE', 'utf8');
    fs.writeFileSync(path.join(SANDBOX, 'cwd-marker.txt'), 'BH-FIXTURE-CWD-MARKER', 'utf8');
    const link = path.join(SANDBOX, 'linked-outside');
    // The hook reads the controlled-WebFetch mode from its OWN environment, so every run sets it
    // explicitly: removed in every ASCII case, then set only when a mode is given.
    const MODE_KEY = 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE';
    const ORIGIN_MODE = 'https://example.com';
    const envWithMode = (mode) => {
      const env = {};
      for (const k of Object.keys(process.env)) if (k.toUpperCase() !== MODE_KEY) env[k] = process.env[k];
      if (mode !== undefined) env[MODE_KEY] = mode;
      return env;
    };
    const runRaw = (stdin, mode) => spawnSync(process.execPath, [DEPLOYED_HOOK], {
      input: stdin, encoding: 'utf8', timeout: 20000, env: envWithMode(mode),
    });
    const runHook = (toolName, filePath, mode) => runRaw(
      JSON.stringify({ cwd: SANDBOX, tool_name: toolName, tool_input: { file_path: filePath } }), mode);
    // Everything a refusal must never disclose, in both separator spellings and case-folded.
    const secretsFor = (target, resolvedTarget) => [
      target, resolvedTarget, SANDBOX, fs.realpathSync.native(SANDBOX), FIX, OUTSIDE,
      path.basename(target), 'outside-fixture', 'linked-outside', 'web-scout-fixture',
    ].filter(Boolean).reduce((all, s) => all.concat([s, s.replace(/\\/g, '/')]), [])
      .map((s) => s.toLowerCase());
    function assertRefused(label, toolName, target, resolvedTarget, mode) {
      const r = runHook(toolName, target, mode);
      assert(r.status === 2, label + ': refused with exit code 2');
      assert(r.stderr === REFUSAL, label + ': stderr is exactly the constant refusal');
      const lower = String(r.stderr).toLowerCase() + String(r.stdout).toLowerCase();
      const leaked = secretsFor(target, resolvedTarget).filter((s) => lower.indexOf(s) !== -1);
      assert(leaked.length === 0, label + ': discloses no requested, resolved, cwd or sandbox path, and no file name');
    }

    let madeLink = false;
    try {
      fs.symlinkSync(JTARGET, link, 'junction');
      madeLink = true;
    } catch (e) { /* asserted below */ }
    assert(madeLink, 'fixture: a real directory junction was created inside the sandbox');
    try {
      // Well-formed Read/Write behaviour is identical in every WebFetch mode, including a missing one.
      for (const [modeLabel, mode] of [['mode missing', undefined], ['mode disabled', 'disabled'], ['mode origin', ORIGIN_MODE]]) {
        const tag = (s) => s + ' [' + modeLabel + ']';
        const absTarget = path.join(OUTSIDE, 'absolute-read.txt');
        assertRefused(tag('absolute path outside the sandbox'), 'Read', absTarget, fs.realpathSync.native(absTarget), mode);
        const travReal = path.join(OUTSIDE, 'traversal-read.txt');
        const travTarget = path.relative(SANDBOX, travReal);
        assert(travTarget.startsWith('..' + path.sep), 'fixture: the traversal target is relative and climbs out');
        assertRefused(tag('relative traversal out of the sandbox'), 'Read', travTarget, fs.realpathSync.native(travReal), mode);
        if (madeLink) {
          const jTarget = '.' + path.sep + path.join('linked-outside', 'junction-read.txt');
          assertRefused(tag('read through an in-sandbox junction'), 'Read', jTarget,
            fs.realpathSync.native(path.join(JTARGET, 'junction-read.txt')), mode);
        }
        const writeTarget = path.join(OUTSIDE, 'outside-write.txt');
        assertRefused(tag('write outside the sandbox'), 'Write', writeTarget, writeTarget, mode);
        assert(!fs.existsSync(writeTarget), tag('the refused write target does not exist'));

        const inRead = runHook('Read', '.' + path.sep + 'cwd-marker.txt', mode);
        assert(inRead.status === 0 && inRead.stderr === '', tag('an in-sandbox read is still ALLOWED (exit 0, silent)'));
        const inWrite = runHook('Write', path.join(SANDBOX, 'report.md'), mode);
        assert(inWrite.status === 0 && inWrite.stderr === '', tag('a new in-sandbox write is still ALLOWED (exit 0, silent)'));
      }
    } finally {
      if (madeLink) { try { fs.rmdirSync(link); } catch (e) { /* removed with FIX at the end */ } }
    }
    const hookSrc = fs.readFileSync(TRACKED_HOOK, 'utf8');
    assert(!/\$\{(resolved|target|root)\}/.test(hookSrc), 'the tracked hook interpolates no path into any message');

    section('FENCE HOOK — controlled WebFetch gate (origin mode, disabled mode, missing or bad mode)');
    const WEB_REFUSAL =
      'Blocked by Mako web fence: this pane may not fetch that destination. [fence-webfetch-denied]';
    const INPUT_REFUSAL =
      'Blocked by Mako fence: the tool request could not be verified. [fence-input-unverifiable]';
    const fetchPayload = (url, extra) => JSON.stringify(Object.assign(
      { cwd: SANDBOX, tool_name: 'WebFetch', tool_input: { url, prompt: 'Return the page title.' } }, extra || {}));
    const runFetch = (url, mode, extra) => runRaw(fetchPayload(url, extra), mode);
    // A refusal must never echo the destination: the full URL, its host (beyond the constant's own
    // words) or its port.
    const leakFree = (r, url) => {
      const out = (String(r.stderr) + String(r.stdout)).toLowerCase();
      const parts = [];
      if (typeof url === 'string' && url.length) {
        parts.push(url.toLowerCase());
        try {
          const u = new URL(url);
          if (u.hostname) parts.push(u.hostname.toLowerCase());
          if (u.port) parts.push(':' + u.port);
        } catch (e) { /* malformed: the raw string is enough */ }
      }
      return parts.every((p) => out.indexOf(p) === -1);
    };
    const assertFetchAllowed = (label, url, mode) => {
      const r = runFetch(url, mode);
      assert(r.status === 0 && r.stderr === '' && r.stdout === '', label + ': allowed (exit 0, silent)');
    };
    const assertFetchRefused = (label, url, mode, extra) => {
      const r = runFetch(url, mode, extra);
      assert(r.status === 2 && r.stderr === WEB_REFUSAL, label + ': refused, stderr exactly the web constant');
      assert(leakFree(r, url), label + ': the refusal names no URL, host or port');
    };

    // ORIGIN MODE — the controlled pane. Only https://example.com on the default port, no userinfo.
    assertFetchAllowed('origin mode: https://example.com/', 'https://example.com/', ORIGIN_MODE);
    assertFetchAllowed('origin mode: https://EXAMPLE.com:443/x (case and default port normalize)',
      'https://EXAMPLE.com:443/x', ORIGIN_MODE);
    const refusedInOrigin = [
      ['alternate port', 'https://example.com:8443/'],
      ['http scheme (the CLI would upgrade it; refused before that)', 'http://example.com/'],
      ['www subdomain', 'https://www.example.com/'],
      ['other subdomain', 'https://a.example.com/'],
      ['suffix trick', 'https://example.com.evil.com/'],
      ['other host', 'https://evil.com/'],
      ['userinfo', 'https://user@example.com/'],
      ['userinfo pointing elsewhere', 'https://example.com@evil.com/'],
      ['password userinfo', 'https://u:p@example.com/'],
      ['trailing dot', 'https://example.com./'],
      ['IPv4 address', 'https://93.184.215.14/'],
      ['IPv6 loopback', 'https://[::1]/'],
      ['punycode look-alike', 'https://xn--exmple-cua.com/'],
      ['file scheme', 'file:///C:/Windows/win.ini'],
      ['malformed URL', 'https://'],
      ['not a URL', 'example.com'],
      ['empty URL', ''],
      ['over-long URL (2001 characters)', 'https://example.com/' + 'a'.repeat(2001 - 'https://example.com/'.length)],
      ['Claude Code pre-approved host', 'https://docs.python.org/'],
    ];
    for (const [label, url] of refusedInOrigin) assertFetchRefused('origin mode: ' + label, url, ORIGIN_MODE);
    assert(('https://example.com/' + 'a'.repeat(2000 - 'https://example.com/'.length)).length === 2000
      && runFetch('https://example.com/' + 'a'.repeat(2000 - 'https://example.com/'.length), ORIGIN_MODE).status === 0,
    'origin mode: a 2000-character example.com URL is still allowed (the bound is inclusive)');
    for (const [label, input] of [
      ['missing url', {}],
      ['non-string url', { url: ['https://example.com/'] }],
      ['numeric url', { url: 443 }],
    ]) {
      const r = runRaw(JSON.stringify({ cwd: SANDBOX, tool_name: 'WebFetch', tool_input: input }), ORIGIN_MODE);
      assert(r.status === 2 && r.stderr === WEB_REFUSAL, 'origin mode: ' + label + ' is refused with the web constant');
    }
    {
      const r = runRaw(JSON.stringify({ cwd: SANDBOX, tool_name: 'WebFetch' }), ORIGIN_MODE);
      assert(r.status === 2 && r.stderr === WEB_REFUSAL, 'origin mode: a WebFetch with no tool_input is refused');
    }

    // DISABLED MODE — every other fenced web-scout pane. The hook defers to Claude Code's ordinary
    // permission flow; it grants nothing (only the controlled pane carries --allowedTools).
    for (const url of ['https://example.com/', 'https://example.com:8443/', 'https://evil.com/', 'not a url']) {
      const r = runFetch(url, 'disabled');
      assert(r.status === 0 && r.stderr === '', 'disabled mode: ' + JSON.stringify(url) + ' defers (exit 0, silent)');
    }

    // MISSING OR UNEXPECTED MODE — fails closed, even for the one allowed destination.
    for (const [label, mode] of [
      ['missing', undefined], ['empty', ''], ['whitespace-padded origin', ' https://example.com'],
      ['origin with trailing slash', 'https://example.com/'], ['upper-case origin', 'HTTPS://EXAMPLE.COM'],
      ['http origin', 'http://example.com'], ['www origin', 'https://www.example.com'],
      ['explicit-port origin', 'https://example.com:443'], ['Disabled (case)', 'Disabled'],
      ['disabled with a trailing space', 'disabled '], ['arbitrary', 'allow'],
    ]) {
      assertFetchRefused('mode ' + label + ': https://example.com/', 'https://example.com/', mode);
    }
    // The mode comes from the hook's own environment only; a payload cannot supply or raise it.
    assertFetchRefused('mode missing, payload claims origin mode', 'https://example.com/', undefined,
      { mode: ORIGIN_MODE, [MODE_KEY]: ORIGIN_MODE, env: { [MODE_KEY]: ORIGIN_MODE } });
    {
      const r = runFetch('https://example.com/', 'disabled',
        { tool_input: { url: 'https://evil.com/', [MODE_KEY]: ORIGIN_MODE } });
      assert(r.status === 0 && r.stderr === '',
        'disabled mode stays disabled whatever the payload carries (defers; grants nothing itself)');
    }

    // MALFORMED OR UNREADABLE INPUT (mandatory correction 1). Only an exact `disabled` mode keeps the
    // historical behaviour; origin, missing and any invalid mode refuse with the input constant.
    const malformedInputs = [
      ['unparseable stdin', 'not json {'],
      ['empty stdin', ''],
      ['JSON null', 'null'],
      ['JSON array', '[]'],
      ['JSON string', '"WebFetch"'],
      ['object without tool_name', JSON.stringify({ cwd: SANDBOX, tool_input: { url: 'https://example.com/' } })],
      ['non-string tool_name', JSON.stringify({ cwd: SANDBOX, tool_name: ['WebFetch'], tool_input: { url: 'https://example.com/' } })],
    ];
    for (const [modeLabel, mode] of [['origin', ORIGIN_MODE], ['missing', undefined], ['empty', ''], ['invalid', 'allow']]) {
      for (const [label, stdin] of malformedInputs) {
        const r = runRaw(stdin, mode);
        assert(r.status === 2 && r.stderr === INPUT_REFUSAL,
          'mode ' + modeLabel + ' + ' + label + ': refused with the input constant');
      }
    }
    {
      const r = runRaw('not json {', 'disabled');
      assert(r.status === 0 && r.stderr === '', 'mode disabled + unparseable stdin: historical exit 0 preserved');
      const r2 = runRaw('null', 'disabled');
      assert(r2.status === 0 && r2.stderr === '', 'mode disabled + JSON null: historical behaviour (nothing path-like, exit 0)');
      const outside = path.join(OUTSIDE, 'absolute-read.txt');
      const r3 = runRaw(JSON.stringify({ cwd: SANDBOX, tool_input: { file_path: outside } }), 'disabled');
      assert(r3.status === 2 && r3.stderr === REFUSAL,
        'mode disabled + no tool_name: continues to the unchanged path check (outside path refused)');
    }
  }

  section('S06 — shutdown includes a pane whose asynchronous tree kill is pending');
  {
    const id = 'pane-pending-shutdown';
    const started = await ptyStart(goodEvent, { id, cli: 'claude', cwd: REPO });
    const pid = 1000 + record.ptySpawns;
    assert(started.ok, 'the pending-close test pane started');
    record.on.get('pty-kill')(goodEvent, id);
    assert(typeof finishTreeKill === 'function' && !record.ptyKills.includes(pid), 'pane close starts the tree kill first');
    const finishFirst = finishTreeKill;
    // A second pane is closed and its process exits before quit: its PID may already belong to
    // another process (Windows reuses PIDs), so shutdown must not target it.
    const exitedId = 'pane-exited-before-shutdown';
    const exitedStarted = await ptyStart(goodEvent, { id: exitedId, cli: 'claude', cwd: REPO });
    const exitedPid = 1000 + record.ptySpawns;
    assert(exitedStarted.ok, 'the exited-before-quit test pane started');
    record.on.get('pty-kill')(goodEvent, exitedId);
    const finishExited = finishTreeKill;
    record.exitHandlers[record.exitHandlers.length - 1]({ exitCode: 0 });
    for (const listener of record.appEvents.get('before-quit')) listener();
    assert(record.treeKills.length === 1 && record.treeKills[0].includes(pid),
      'shutdown includes the PID removed from the live pane map');
    assert(!record.treeKills[0].includes(exitedPid), 'shutdown never targets the PID of a pane whose process already exited');
    assert(record.ptyKills.filter((killed) => killed === pid).length === 1, 'shutdown closes the pending PTY');
    assert(!record.ptyKills.includes(exitedPid), 'shutdown does not close the PTY of a pane that already exited');
    finishFirst();
    finishExited();
    assert(record.ptyKills.filter((killed) => killed === pid).length === 1, 'a late async callback cannot kill the PTY twice');
  }

  process.env.USERPROFILE = envBefore.USERPROFILE;
  for (const k of Object.keys(admissionEnvBefore)) process.env[k] = admissionEnvBefore[k];
  try { fs.rmSync(FIX, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  process.stdout.write('\npty-start-authority-main: ' + passed + ' passed, ' + failed + ' failed\n');
  process.exit(failed ? 1 : 0);
})();
