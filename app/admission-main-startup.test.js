'use strict';
// Run: node app/admission-main-startup.test.js
//
// SEMANTIC MAIN-ENTRY STARTUP TEST — the gap that let a shipped crash pass 4,826 green assertions.
//
// WHY THIS FILE EXISTS. An independent Full-class review found that `app/main.js` threw at MODULE
// EVALUATION whenever a VALID admission configuration was present:
//
//     let admissionBudget = createAdmissionBudget({ plan: admissionPlan });   // enabled plan, no storage
//
// `createAdmissionBudget` requires storage and a writer for an enabled plan, so it threw before
// `app.whenReady()`, before any uncaught-exception handler, and before a window could report it. The
// controlled run was unreachable: the app died on boot for exactly the configuration it exists to serve.
//
// EVERY EXISTING SUITE MISSED IT because main.js was only ever READ AS TEXT — a dozen `readFileSync`
// source scans and not one evaluation. A regex cannot observe a throw. So this suite EVALUATES the real
// `app/main.js` entry under all three configuration shapes and drives it to Electron readiness.
//
// HOW IT STAYS SAFE. `electron` and `@lydell/node-pty` are replaced through a `Module._load` hook, so no
// Electron process starts, no window opens, no PTY is spawned and no provider is contacted. `userData`
// is a disposable temp directory per scenario, so the real ledger store writes there and nowhere near a
// production file. Nothing here launches Claude, installs a hook, or consumes a paid turn.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { randomUUID } = require('crypto');
const { createSessionMemoryStore, STOP_REASON } = require('./session-memory');
const childProcess = require('child_process');

// S73: on Windows, main puts new agent worktrees under %LOCALAPPDATA%. No test reaches the real one:
// before section (9), new-agent is only called with requests refused before the worktree root is
// resolved (asserted there: no powershell call), and section (9) points LOCALAPPDATA at its own
// fixture, after the helper-programs instances have read the real one (a per-user Git install lives
// under it), and restores it in `finally`.

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ' + String.fromCharCode(10003) + ' ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }

const MAIN_PATH = path.join(__dirname, 'main.js');
const ENTRY_URL = require('url').pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString();
const NODE_FWD = process.execPath.replace(/\\/g, '/'); // #587: deployed roles name node by absolute path

// ---- the Electron stub ------------------------------------------------------------------------
// Only the surface main.js actually touches: app.{whenReady,getPath,setAppUserModelId,on,quit}, BrowserWindow,
// ipcMain.{handle,on}, session.defaultSession, safeStorage, shell, dialog, clipboard.
function makeElectronStub(userDataDir, record) {
  const fakeWebContents = {
    mainFrame: { url: ENTRY_URL },
    on() {}, once() {}, isDestroyed: () => false, setWindowOpenHandler() {}, openDevTools() {},
    send(ch, line) {
      record.sent.push(String(line));
      if (ch === 'main-error') record.mainErrors.push(String(line));
    },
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
    constructor(options) {
      record.windowsCreated += 1;
      record.windowPreferences = options.webPreferences;
      return fakeWindow();
    }
    static getAllWindows() { return []; }
  }
  return {
    app: {
      whenReady: () => { record.whenReadyCalls += 1; return Promise.resolve(); },
      getPath: (name) => (name === 'userData' ? userDataDir : os.tmpdir()),
      // Windows taskbar identity: record each call together with what already existed at that
      // moment, so section (8) can prove the ID is set once, before readiness and before any window.
      setAppUserModelId(id) {
        record.appUserModelIds.push({ id, whenReadyCalls: record.whenReadyCalls, windowsCreated: record.windowsCreated });
      },
      on(evt, fn) {
        record.appEvents.push(evt);
        if (!record.appHandlers.has(evt)) record.appHandlers.set(evt, []);
        record.appHandlers.get(evt).push(fn);
      },
      quit() { record.quitCalls += 1; if (record.onQuit) record.onQuit(); },
      // CORRECTION 2 TRIPWIRE. The global single-instance policy was removed. If main ever calls
      // this again, the scenario fails loudly instead of silently reinstating an app-wide startup
      // change that has no product authority and breaks `--classic-layout` recovery.
      requestSingleInstanceLock() {
        record.singleInstanceLockCalls += 1;
        throw new Error('main.js must not request the Electron single-instance lock');
      },
    },
    BrowserWindow,
    ipcMain: {
      handle(ch, fn) { record.handled.set(ch, fn); },
      on(ch, fn) { record.on.set(ch, fn); },
    },
    shell: { openExternal: async () => {}, openPath: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    safeStorage: {
      isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    },
    clipboard: { readText: () => '', writeText: () => {} },
  };
}

const ADMISSION_KEYS = [
  'BLUE_HELM_ADMISSION_ENABLED', 'BLUE_HELM_ADMISSION_RUN_ID', 'BLUE_HELM_ADMISSION_ALLOWANCE',
  'BLUE_HELM_ADMISSION_PANE_ID', 'BLUE_HELM_ADMISSION_REBIND',
];

/**
 * Evaluate the REAL app/main.js with a given admission environment, then drive it to readiness.
 * Returns everything the assertions need, including any throw from module evaluation itself.
 */
async function bootMain(admissionEnv, options) {
  const opt = options || {};
  const userDataDir = opt.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'bh-main-startup-'));
  const record = {
    handled: new Map(), on: new Map(), appEvents: [], appHandlers: new Map(), windowsCreated: 0,
    quitCalls: 0, singleInstanceLockCalls: 0, ptySpawns: 0, kills: 0, sent: [], onQuit: null, spawns: [],
    whenReadyCalls: 0, appUserModelIds: [], mainErrors: [],
  };
  const electronStub = makeElectronStub(userDataDir, record);
  // Tests with panes opt in to a spawnable PTY. It is a plain object: no process exists,
  // and its onExit callback is recorded but NEVER invoked — exactly the teardown race in which a
  // synchronous quit outruns node-pty's asynchronous exit notification.
  const ptyStub = {
    spawn(file, args, spawnOpts) {
      record.ptySpawns += 1;
      if (!opt.spawnable) throw new Error('pty.spawn must not run in this test');
      const writes = [];
      record.spawns.push({ args: (args || []).slice(), env: (spawnOpts && spawnOpts.env) || {}, writes });
      return {
        pid: 4242, onData() {}, onExit() {}, write(bytes) { writes.push(bytes); }, resize() {},
        kill() { record.kills += 1; if (opt.killThrows) throw new Error('kill failed'); },
      };
    },
  };

  // Route `electron` and the native PTY binding to the stubs for the duration of this scenario.
  const realLoad = Module._load;
  Module._load = function (request, parent) {
    if (request === 'electron') return electronStub;
    if (request === '@lydell/node-pty') return ptyStub;
    if (request === 'fs' && parent?.filename === MAIN_PATH && opt.mainFs) return opt.mainFs;
    // main.js starts every helper through helper-programs (PR #323), so a test's child-process
    // stub, or its `execFile` alone, is handed to that boundary.
    const helperProcess = opt.childProcess
      || (opt.execFile ? { ...realLoad.call(this, 'child_process', parent, false), execFile: opt.execFile } : null);
    if (request === './helper-programs' && parent?.filename === MAIN_PATH) {
      const real = realLoad.apply(this, arguments);
      const helpers = helperProcess ? real.createHelperPrograms({ childProcess: helperProcess }) : real;
      return {
        ...helpers,
        path: (name) => name === 'powershell' && opt.powershell ? opt.powershell : helpers.path(name),
        // #587: the interpreter main issues to the fence policy is this test's own node, so the deployed
        // roles (which name process.execPath) match on any machine, whatever the CI image installed.
        resolve: (name) => (name === 'node' ? { ok: true, exe: process.execPath } : helpers.resolve(name)),
      };
    }
    if (opt.childProcess && request === 'child_process' && parent?.filename === MAIN_PATH) return opt.childProcess;
    const loaded = realLoad.apply(this, arguments);
    if (request === 'child_process' && opt.execFile) return { ...loaded, execFile: opt.execFile };
    return loaded;
  };

  // A fresh module registry, so main.js and every admission module re-evaluate from scratch.
  const cacheBefore = new Set(Object.keys(require.cache));
  const envBefore = {};
  for (const k of ADMISSION_KEYS) { envBefore[k] = process.env[k]; delete process.env[k]; }
  for (const k of Object.keys(admissionEnv)) process.env[k] = admissionEnv[k];

  let loadError = null;
  try {
    require(MAIN_PATH);                          // <-- the evaluation the old suite never performed
    await new Promise((r) => setImmediate(r));   // let whenReady().then(...) run
    await new Promise((r) => setImmediate(r));
  } catch (e) {
    loadError = e;
  }

  // Restore global state before the next scenario.
  Module._load = realLoad;
  for (const k of Object.keys(require.cache)) if (!cacheBefore.has(k)) delete require.cache[k];
  for (const k of ADMISSION_KEYS) {
    if (envBefore[k] === undefined) delete process.env[k]; else process.env[k] = envBefore[k];
  }
  return { record, userDataDir, loadError };
}

const VALID_ENV = {
  BLUE_HELM_ADMISSION_ENABLED: '1',
  BLUE_HELM_ADMISSION_RUN_ID: 'startup-probe-run',
  BLUE_HELM_ADMISSION_ALLOWANCE: '3',
};
const CH_SUBMIT = 'admission-submit-prompt';
const CH_STATE = 'admission-get-state';
const LEDGER = 'admission-ledger.json';

(async () => {
  // ---- (1) ABSENT configuration: the ordinary application -------------------------------------
  section('(1) admission configuration ABSENT -- ordinary Blue Helm');
  {
    const r = await bootMain({});
    assert(r.loadError === null,
      'main.js evaluates without throwing' + (r.loadError ? ' (threw: ' + r.loadError.message + ')' : ''));
    assert(r.record.windowsCreated === 1, 'main reaches readiness and creates its window');
    const preferences = r.record.windowPreferences;
    assert(preferences?.sandbox === true, 'the main window explicitly enables the renderer sandbox');
    assert(preferences?.contextIsolation === true, 'the main window explicitly isolates the preload context');
    assert(preferences?.nodeIntegration === false, 'the main window explicitly disables Node integration');
    assert(preferences?.webviewTag === false, 'the main window explicitly disables the webview tag');
    assert(!r.record.handled.has(CH_SUBMIT) && !r.record.handled.has(CH_STATE),
      'neither admission channel is registered -- the surface is ABSENT, not inert');
    assert(r.record.on.has('pty-write'), 'the ordinary pty-write channel is still wired');
    assert(r.record.handled.has('pty-start'), 'the ordinary pty-start channel is still wired');
    assert(!fs.existsSync(path.join(r.userDataDir, LEDGER)),
      'no ledger file is created with no run configured');
    assert(r.record.singleInstanceLockCalls === 0, 'no single-instance lock is requested');
    const { handled, webContents } = r.record;
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    const tokenStatus = handled.get('get-agent-token-status');
    const setToken = handled.get('set-agent-token');
    const clearToken = handled.get('clear-agent-token');
    const status = tokenStatus(trusted);
    assert(status.ok && status.hasToken === false && status.available === false,
      'the registered credential status handler reports unavailable OS encryption');
    for (const handler of [tokenStatus, setToken, clearToken]) {
      const denied = handler({});
      assert(!denied.ok && denied.error === 'untrusted-sender', 'credential IPC refuses an untrusted caller');
    }
    const invalid = setToken(trusted, 'fixture input');
    assert(!invalid.ok && invalid.error.startsWith('not a GitHub token'),
      'trusted credential IPC still refuses malformed input');
    assert(!fs.existsSync(path.join(r.userDataDir, 'secure.json')), 'credential refusals create no storage file');

    const invalidTask = { repo: r.userDataDir, task: '' };
    // S73: new-agent takes { repo, name?, taskText?, provider? }; an empty name is refused, as is the
    // old `task` field, before any path is built or process started.
    const creation = await handled.get('new-agent')(trusted, { repo: r.userDataDir, name: '' });
    const oldShape = await handled.get('new-agent')(trusted, invalidTask);
    const removal = await handled.get('remove-agent')(trusted, invalidTask);
    assert(!creation.ok && /Name is empty/.test(creation.error) && !oldShape.ok && oldShape.error === 'invalid-request'
      && !removal.ok && /cannot remove worktree/i.test(removal.error),
      'both worktree commands independently refuse a bad request (an empty name, the old `task` field (#330\'s invalid-request); a missing task name)');
    assert(r.record.sent.includes('New agent refused: ' + creation.error) && r.record.sent.includes(removal.error),
      'both worktree command refusals reach the window');

    assert(r.record.ptySpawns === 0, 'no PTY is spawned');
  }

  {
    const { deepEqual } = require('node:assert/strict');
    const gitCalls = [];
    const r = await bootMain({}, { execFile(command, args, options, callback) {
      gitCalls.push({ command, args, cwd: options.cwd });
      const detached = path.join(options.cwd, 'detached fixture');
      callback(null, [
        'worktree ' + options.cwd,
        'branch refs/heads/main',
        '',
        'worktree ' + detached,
        'HEAD ' + 'a'.repeat(40),
        'detached',
        '',
      ].join('\n'));
    } });
    const { handled, webContents } = r.record;
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    const list = handled.get('list-worktrees');
    let refusal = null;
    try { await list({}, r.userDataDir); } catch (err) { refusal = err; }
    assert(refusal && /untrusted|sender/i.test(refusal.message), 'worktree listing refuses an untrusted caller');
    deepEqual(gitCalls, []);
    deepEqual(await list(trusted, undefined), []);
    deepEqual(gitCalls, []);
    // S73: Mako's record of an agent it created is joined to the worktree by folder (one file read,
    // no extra git call), and the HEAD commit is passed on for "Finished".
    const record = { id: 'abcdefgh', repo: r.userDataDir, worktree: path.join(r.userDataDir, 'detached fixture'), branch: 'agent/abcdefgh',
      name: 'Fixture name', taskText: null, provider: 'codex', createdAt: '2026-12-03T10:00:00.000Z', automatic: false };
    fs.writeFileSync(path.join(r.userDataDir, 'agent-records.json'), JSON.stringify({ version: 1, records: [record] }));
    const listed = await list(trusted, r.userDataDir);
    deepEqual(gitCalls, [{
      command: require('./helper-programs').path('git'), args: ['worktree', 'list', '--porcelain'], cwd: r.userDataDir,
    }]);
    deepEqual(listed, [
      { path: r.userDataDir, branch: 'main' },
      { path: path.join(r.userDataDir, 'detached fixture'), branch: '(detached)', head: 'a'.repeat(40),
        record: { id: 'abcdefgh', name: 'Fixture name', taskText: null, provider: 'codex', createdAt: '2026-12-03T10:00:00.000Z', automatic: false } },
    ]);
    fs.writeFileSync(path.join(r.userDataDir, 'agent-records.json'), '{broken');
    const sentBefore = r.record.sent.length;
    const withoutRecords = await list(trusted, r.userDataDir);
    await list(trusted, r.userDataDir);
    assert(withoutRecords.length === 2 && !withoutRecords[1].record && fs.readFileSync(path.join(r.userDataDir, 'agent-records.json'), 'utf8') === '{broken',
      'a malformed record file is kept as it is and the list still works without it');
    assert(r.record.sent.slice(sentBefore).filter((line) => /^agent records refused: agent-records-invalid/.test(line)).length === 1,
      'the refusal is said once in Logs, not on every refresh');
    assert(listed.length === 2, 'worktree IPC parses named and detached entries, including a path with spaces');
  }

  // Worker F queue item 8: a Git failure is a refused invoke, never an empty list that the window
  // would show as "No active agents".
  {
    const r = await bootMain({}, { execFile(command, args, options, callback) {
      const error = Object.assign(new Error('git failed'), { code: 128, stderr: 'fatal: not a git repository' });
      callback(error, '', 'fatal: not a git repository');
    } });
    const { handled, webContents } = r.record;
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    let refusal = null;
    let answer;
    try { answer = await handled.get('list-worktrees')(trusted, r.userDataDir); } catch (err) { refusal = err; }
    assert(answer === undefined && refusal && /^list-worktrees refused: exit-128/.test(refusal.message),
      `a failed git worktree list rejects the invoke with its reason, not [] (got ${refusal ? refusal.message : JSON.stringify(answer)})`);
    assert(r.record.sent.some((line) => /^list-worktrees refused: exit-128/.test(line)), 'and the reason reaches the window and Logs');
    assert(/exit-128: fatal: not a git repository/.test(refusal.message), `the refusal carries Git's own words (got ${refusal.message})`);
  }

  // Issue #520: an unreadable projects folder still gives an empty list (the window opens), but the
  // reason reaches the window and Logs instead of being swallowed.
  {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-main-startup-'));
    const projects = path.join(userDataDir, 'projects');
    fs.mkdirSync(path.join(projects, 'alpha', '.git'), { recursive: true });
    fs.mkdirSync(path.join(projects, 'not-a-repo'));
    const writeRoot = (root) => fs.writeFileSync(path.join(userDataDir, 'settings.json'),
      JSON.stringify({ projectsRoot: root, selectedRepo: '' }));
    writeRoot(projects);
    // Issue #568: one folder's read can throw a chosen error (one with no code, as a stub or a
    // native addon might give).
    let readdirFails = null;
    const mainFs = {
      ...fs,
      readdirSync(dir, ...args) {
        if (readdirFails && dir === readdirFails.root) throw readdirFails.error;
        return fs.readdirSync(dir, ...args);
      },
    };
    const r = await bootMain({}, { userDataDir, mainFs });
    const { handled, webContents } = r.record;
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    const list = handled.get('list-repos');
    const refusals = () => r.record.mainErrors.filter((line) => line.startsWith('list-repos refused:'));

    const ok = await list(trusted);
    assert(ok.repos.length === 1 && ok.repos[0] === path.join(projects, 'alpha') && refusals().length === 0,
      'list-repos lists only the folders with .git and reports nothing when the projects folder reads');

    const missing = path.join(userDataDir, 'no-such-folder');
    writeRoot(missing);
    const none = await list(trusted);
    assert(Array.isArray(none.repos) && none.repos.length === 0 && none.root === missing,
      'a missing projects folder still returns an empty list with its root');
    assert(refusals().length === 1 && /does not exist/.test(refusals()[0]) && refusals()[0].includes(missing),
      'a missing projects folder says so, naming the folder (issue #520)');

    const aFile = path.join(userDataDir, 'a-file.txt');
    fs.writeFileSync(aFile, 'not a folder');
    writeRoot(aFile);
    const notDir = await list(trusted);
    assert(Array.isArray(notDir.repos) && notDir.repos.length === 0,
      'a projects root that is a file still returns an empty list');
    assert(refusals().length === 2 && /could not be read \(ENOTDIR: /.test(refusals()[1]),
      'any other read error is reported with its error code, not swallowed (issue #520)');

    // Issue #568: the window is told why the list is empty, and only when it is.
    assert(!('error' in ok) && none.error === 'missing' && notDir.error === 'unreadable',
      'list-repos returns error "missing" or "unreadable" on a failed read and no error field otherwise');

    // Issue #568: a folder name cannot forge a second log line or flood it.
    const forged = path.join(userDataDir, 'gone\nlist-repos refused: forged\u2028\u0085' + 'x'.repeat(600));
    writeRoot(forged);
    const forgedList = await list(trusted);
    const forgedLine = refusals()[2] || '';
    assert(forgedList.error && forgedList.root === forged && refusals().length === 3,
      'a projects folder with a line break in its name is still refused once, with its root returned unchanged');
    assert(!/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(forgedLine) && forgedLine.includes('gone list-repos refused: forged')
      && forgedLine.length < 600 && /x… *\)?/.test(forgedLine),
      'the refusal line holds the folder as one cleaned line, cut to a bounded length (issue #568)');

    // Issue #568: an error with no code keeps its own words, cleaned and bounded.
    writeRoot(projects);
    readdirFails = { root: projects, error: new Error('drive went away\nsecond line ' + 'y'.repeat(600)) };
    const uncoded = await list(trusted);
    readdirFails = null;
    const uncodedLine = refusals()[3] || '';
    assert(uncoded.error === 'unreadable' && uncoded.repos.length === 0,
      'an error with no code still returns an empty list marked unreadable');
    const said = /unknown-error "([^"]*)": /.exec(uncodedLine);
    assert(said && /^drive went away second line y+…$/.test(said[1]) && said[1].length === 300 && !/[\x00-\x1f]/.test(uncodedLine),
      'an error with no code is reported with its message on one line, cut to 300 characters with "…" (issue #568)');
    // Issue #616: the cut at 299 code units lands inside an emoji's surrogate pair; the whole emoji
    // is dropped before the "…", so no lone half reaches the log as U+FFFD.
    readdirFails = { root: projects, error: new Error('e'.repeat(298) + '\u{1F988}' + 'z'.repeat(20)) };
    await list(trusted);
    readdirFails = null;
    const emojiSaid = /unknown-error "([^"]*)": /.exec(refusals()[4] || '');
    assert(emojiSaid && emojiSaid[1] === 'e'.repeat(298) + '…'
      && !/[\ud800-\udfff]/.test(emojiSaid[1]),
      'a message cut inside a surrogate pair drops the whole character before the "…" (issue #616)');
    readdirFails = { root: projects, error: 'a thrown string, not an Error' };
    await list(trusted);
    readdirFails = null;
    assert(/unknown-error "a thrown string, not an Error": /.test(refusals()[5] || ''),
      'a thrown value that is not an Error is reported in its own words');
    const coded = await list(trusted);
    assert(coded.repos.length === 1 && !('error' in coded) && refusals().length === 6,
      'the folder reads again once the error is gone, with no new refusal');
  }

  // ---- (2) VALID configuration: THE REGRESSION ------------------------------------------------
  section('(2) admission configuration VALID -- the crash this suite exists to catch');
  {
    const r = await bootMain(VALID_ENV);
    assert(r.loadError === null,
      'main.js evaluates without throwing under a VALID controlled run' +
      (r.loadError ? ' (threw: ' + r.loadError.message + ')' : ''));
    assert(r.record.windowsCreated === 1, 'main reaches Electron readiness and creates its window');
    assert(r.record.handled.has(CH_SUBMIT), 'readiness registered ' + CH_SUBMIT);
    assert(r.record.handled.has(CH_STATE), 'readiness registered ' + CH_STATE);
    // The decisive proof that the LIVE, store-backed budget was constructed and initialized: only a
    // real ledger store writing to the real `userData` can produce this file.
    const ledgerPath = path.join(r.userDataDir, LEDGER);
    assert(fs.existsSync(ledgerPath), 'the real ledger store created its ledger under Electron userData');
    if (fs.existsSync(ledgerPath)) {
      const doc = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      const run = doc.runs && doc.runs['startup-probe-run'];
      assert(!!run, 'the configured run was recorded in the durable ledger');
      assert(!!run && run.allowance === 3, 'the persisted allowance is the configured 3');
      assert(!!run && run.admitted === 0, 'the run starts with zero admissions');
      assert(typeof doc.checksum === 'string' && /^[0-9a-f]{64}$/.test(doc.checksum),
        'the persisted ledger carries its integrity checksum');
    }
    assert(r.record.singleInstanceLockCalls === 0, 'no single-instance lock is requested');
    assert(r.record.ptySpawns === 0, 'no PTY is spawned during startup');
  }

  section('(2b) the registered pty-write handler forwards ordinary terminal input');
  {
    const { record, userDataDir, loadError } = await bootMain(VALID_ENV, { spawnable: true });
    try {
      if (loadError) throw loadError;
      const { webContents } = record;
      const event = { sender: webContents, senderFrame: webContents.mainFrame };
      const start = record.handled.get('pty-start');
      const write = record.on.get('pty-write');
      // Main issues each pane ID (PR #325's pty-reserve); the launch options carry none.
      const reserve = () => record.handled.get('pty-reserve')(event).id;
      const controlledId = reserve();
      const controlled = await start(event, { cli: 'claude', cols: 80, rows: 24 }, controlledId);
      const state = await record.handled.get(CH_STATE)(event);
      const ordinaryId = reserve();
      const ordinary = await start(event, { cols: 80, rows: 24 }, ordinaryId);
      assert(controlled.ok === true && state.state.paneId === controlledId, 'the admission run is bound to the first pane');
      assert(ordinary.ok === true && record.spawns.length === 2, 'the ordinary shell gets its own PTY');
      const inputs = ['x', '\r', '\x1b[200~pasted text\x1b[201~'];
      for (const data of inputs) write(event, { id: ordinaryId, data });
      assert(JSON.stringify(record.spawns[1].writes) === JSON.stringify(inputs),
        'ordinary PTY receives each typed and pasted byte in order');
      for (const fn of record.appHandlers.get('will-quit') || []) fn();
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  }

  // ---- (3) MALFORMED requested configuration: protective, not ordinary ------------------------
  section('(3) admission configuration MALFORMED but REQUESTED -- fails closed');
  const malformed = [
    ['allowance over the cap', Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_ALLOWANCE: '300' })],
    ['enabled flag not "1"', Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_ENABLED: '0' })],
    ['run id missing', { BLUE_HELM_ADMISSION_ENABLED: '1', BLUE_HELM_ADMISSION_ALLOWANCE: '3' }],
    ['malformed pane pin', Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_PANE_ID: '../escape' })],
  ];
  for (const entry of malformed) {
    const label = entry[0];
    const r = await bootMain(entry[1]);
    assert(r.loadError === null, '[' + label + '] main.js evaluates without throwing');
    assert(r.record.windowsCreated === 1, '[' + label + '] main still reaches readiness');
    assert(!r.record.handled.has(CH_SUBMIT) && !r.record.handled.has(CH_STATE),
      '[' + label + '] no admission channel is registered for an invalid request');
    assert(!fs.existsSync(path.join(r.userDataDir, LEDGER)),
      '[' + label + '] no ledger is minted from an invalid request');

    // AND the protective half: an eligible Claude pane must be REFUSED before any process exists.
    const ptyStart = r.record.handled.get('pty-start');
    assert(typeof ptyStart === 'function', '[' + label + '] pty-start is registered');
    if (typeof ptyStart === 'function') {
      let res = null, threw = null;
      try { res = ptyStart({}, { cli: 'claude', cols: 80, rows: 24 }, 'pty1'); } catch (e) { threw = e; }
      assert(r.record.ptySpawns === 0, '[' + label + '] an eligible Claude pane never reaches pty.spawn');
      assert(threw === null && !!res && res.ok === false,
        '[' + label + '] eligible Claude startup is visibly refused' +
        (res && res.error ? ' [' + res.error + ']' : ''));
    }
  }

  // ---- (4) the removed global single-instance policy -------------------------------------------
  section('(4) the global single-instance policy is GONE');
  {
    const src = fs.readFileSync(MAIN_PATH, 'utf8');
    assert(!/requestSingleInstanceLock/.test(src), 'main.js no longer references requestSingleInstanceLock');
    assert(!/second-instance/.test(src), 'main.js registers no second-instance handler');
    assert(!/single-instance/.test(src), 'main.js requires no single-instance module');
    assert(/^app\.whenReady\(\)\.then\(/m.test(src),
      'startup is the ordinary unconditional app.whenReady() shape');
    assert(!fs.existsSync(path.join(__dirname, 'single-instance.js')), 'app/single-instance.js is deleted');
    assert(!fs.existsSync(path.join(__dirname, 'single-instance.test.js')),
      'app/single-instance.test.js is deleted');
  }

  // ---- (5) the pre-ready placeholder can never be built from an enabled plan --------------------
  section('(5) the pre-ready budget is built from a DISABLED plan');
  {
    const src = fs.readFileSync(MAIN_PATH, 'utf8');
    assert(!/createAdmissionBudget\(\{\s*plan:\s*admissionPlan\s*\}\)/.test(src),
      'no module-scope construction passes the live plan without storage');
    assert(/disabledPlan\(ADMISSION_REASON\.NOT_INITIALIZED\)/.test(src),
      'the pre-ready placeholder is explicitly built from a disabled plan');
    // And the property itself, not just its spelling: a disabled plan yields a refusing object.
    const config = require('./admission-budget-config');
    const budgetModule = require('./admission-budget');
    let constructThrew = null;
    let preReady = null;
    try {
      preReady = budgetModule.createAdmissionBudget({
        plan: config.disabledPlan(budgetModule.REASON.NOT_INITIALIZED),
      });
    } catch (e) { constructThrew = e; }
    assert(constructThrew === null, 'constructing the pre-ready object never throws');
    assert(!!preReady && preReady.enabled === false, 'the pre-ready object reports itself disabled');
    assert(!!preReady && preReady.isDirectInputBlocked('pty1') === false,
      'it blocks nothing before readiness');
    assert(!!preReady && preReady.claimPane('pty1').ok === false, 'it can never claim a pane');
    const submitted = await preReady.submitPrompt('pty1', 'x');
    assert(submitted.ok === false && submitted.reason === budgetModule.REASON.NOT_INITIALIZED,
      'it can never admit a prompt, and says why');
  }

  // ---- (6) application shutdown durably closes the controlled run (run -c correction) ----------
  section('(6) application shutdown closes the controlled run before teardown can bypass it');
  {
    const SHUT_ENV = Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'shutdown-probe-run' });
    const runOf = (dir) => {
      const p = path.join(dir, LEDGER);
      if (!fs.existsSync(p)) return null;
      const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
      return (doc.runs && doc.runs['shutdown-probe-run']) || null;
    };
    const fire = (r, evt) => { for (const fn of (r.record.appHandlers.get(evt) || [])) fn({ preventDefault() {} }); };
    // The budget's own log line (tlog also forwards a [TIMING]-prefixed copy of every line).
    const closeLines = (r) => r.record.sent.filter((l) => /^\[admission\] pane exited; run closed/.test(l));
    async function bindControlledPane(r) {
      const ptyStart = r.record.handled.get('pty-start');
      const ev = { sender: r.record.webContents, senderFrame: r.record.webContents.mainFrame };
      const { id } = r.record.handled.get('pty-reserve')(ev);
      return ptyStart(ev, { cli: 'claude', cols: 80, rows: 24 }, id);
    }

    // S1 — window-all-closed with a bound pane whose onExit never fires.
    const r1 = await bootMain(SHUT_ENV, { spawnable: true });
    assert(r1.loadError === null, 'S1: main.js evaluates under a valid controlled run');
    const bound = await bindControlledPane(r1);
    assert(bound && bound.ok !== false && r1.record.ptySpawns === 1, 'S1: one eligible Claude pane spawned');
    const before = runOf(r1.userDataDir);
    assert(!!before && before.paneId === 'pty1' && before.state === 'open' && before.admitted === 0,
      'S1: the ledger shows the run bound to pty1 and open');
    let atQuit = null;
    r1.record.onQuit = () => { atQuit = runOf(r1.userDataDir); };
    fire(r1, 'window-all-closed');
    const after = runOf(r1.userDataDir);
    assert(!!after && after.state === 'closed', 'S1: window-all-closed durably CLOSED the run');
    assert(!!atQuit && atQuit.state === 'closed', 'S1: the closure was durable BEFORE app.quit() ran');
    assert(after.admitted === 0 && after.allowance === 3 && after.paneId === 'pty1',
      'S1: consumed count, allowance and pane are unchanged; the remainder is void, never transferred');
    assert(closeLines(r1).length === 1 && /3 unused admission\(s\) voided/.test(closeLines(r1)[0]),
      'S1: the closure and voided remainder are visibly logged once');
    assert(r1.record.kills >= 1, 'S1: the controlled pane was killed');

    // S1b — a kill() that throws must not prevent the durable closure.
    const r1b = await bootMain(Object.assign({}, SHUT_ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'shutdown-probe-run' }),
      { spawnable: true, killThrows: true });
    await bindControlledPane(r1b);
    fire(r1b, 'window-all-closed');
    const after1b = runOf(r1b.userDataDir);
    assert(!!after1b && after1b.state === 'closed' && r1b.record.kills >= 1,
      'S1b: the run closes even when kill() throws (notePaneExit runs in finally)');

    // S2 — before-quit (app.quit() path, no window-all-closed) and then window-all-closed: ONE closure.
    const r2 = await bootMain(SHUT_ENV, { spawnable: true });
    await bindControlledPane(r2);
    fire(r2, 'before-quit');
    const afterQuit = runOf(r2.userDataDir);
    assert(!!afterQuit && afterQuit.state === 'closed', 'S2: before-quit alone durably closes the run');
    fire(r2, 'window-all-closed');
    const afterBoth = runOf(r2.userDataDir);
    assert(closeLines(r2).length === 1, 'S2: before-quit then window-all-closed closes exactly once');
    assert(!!afterBoth && afterBoth.updatedUtc === afterQuit.updatedUtc,
      'S2: the second shutdown event performed no further ledger write');

    // S3 — a later initialization with the same run id observes a CLOSED run and refuses the pane.
    const r3 = await bootMain(SHUT_ENV, { userDataDir: r1.userDataDir });
    assert(r3.loadError === null, 'S3: main.js re-evaluates against the closed ledger');
    const res3 = await bindControlledPane(r3);
    assert(!!res3 && res3.ok === false && res3.error === 'admission-run-closed',
      'S3: an eligible Claude pane is refused with admission-run-closed');
    assert(r3.record.ptySpawns === 0, 'S3: the refused pane never reaches pty.spawn');
    const run3 = runOf(r1.userDataDir);
    assert(!!run3 && run3.state === 'closed' && run3.admitted === 0, 'S3: the ledger still records the closed run');

    // S4 — source tripwire on the ordering.
    const src = fs.readFileSync(MAIN_PATH, 'utf8');
    const wac = src.slice(src.indexOf("app.on('window-all-closed'"));
    const wacBody = wac.slice(0, wac.indexOf('\n});'));
    assert(wacBody.indexOf('closeControlledRunOnShutdown()') !== -1 &&
      wacBody.indexOf('closeControlledRunOnShutdown()') < wacBody.indexOf('ptys.clear()') &&
      wacBody.indexOf('closeControlledRunOnShutdown()') < wacBody.indexOf('app.quit()'),
      'S4: window-all-closed closes the run before ptys.clear() and app.quit()');
    assert(/app\.on\('before-quit', \(\) => \{ closeControlledRunOnShutdown\(\); \}\);/.test(src),
      'S4: before-quit closes the run too');
    const helper = src.slice(src.indexOf('function closeControlledRunOnShutdown()'));
    const helperBody = helper.slice(0, helper.indexOf('\n}\n') === -1 ? helper.indexOf('\r\n}\r\n') : helper.indexOf('\n}\n'));
    assert(/try \{ p\.kill\(\); \} catch \{[^}]+\} finally \{\s*admissionBudget\.notePaneExit\(id\);/.test(helperBody),
      'S4: notePaneExit is attempted in finally, even if kill() throws');
  }

  // ---- (7) controlled WebFetch grant: only the admission-controlled fenced web-scout pane ----------
  section('(7) the WebFetch grant reaches only the admission-controlled fenced web-scout pane');
  {
    // Deploy the roles and fence into a disposable profile. All launches use
    // either a registered repository or a sandbox allocated by main.
    const FIX = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-webfetch-grant-'));
    const HOME = path.join(FIX, 'home');
    const PROJECTS = path.join(FIX, 'projects');
    const AGENTS = path.join(HOME, '.claude', 'agents');
    const HOOKS = path.join(HOME, '.claude', 'hooks');
    const repo = path.join(PROJECTS, 'checkout');
    for (const d of [AGENTS, HOOKS, repo]) fs.mkdirSync(d, { recursive: true });
    require('child_process').execFileSync('git', ['init', '-q'], { cwd: repo });
    const deployedHook = path.join(HOOKS, 'fence-write.js');
    fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'hooks', 'fence-write.js'), deployedHook);
    for (const r of ['web-scout', 'operator', 'source-scout', 'builder']) {
      const src = fs.readFileSync(path.join(__dirname, '..', 'agent-roles', r + '.md'), 'utf8');
      fs.writeFileSync(path.join(AGENTS, r + '.md'), src.replace('__CC_NODE__', NODE_FWD).replace('__CC_HOOK__', deployedHook.replace(/\\/g, '/')), 'utf8');
    }
    const MODE_KEY = 'BLUE_HELM_CONTROLLED_WEBFETCH_MODE';
    const GRANT = "--allowedTools 'WebFetch(domain:example.com)'";
    const DENIALS = '--disallowedTools Bash Glob NotebookEdit PowerShell Grep Agent Task';
    const userProfileBefore = process.env.USERPROFILE;
    process.env.USERPROFILE = HOME;

    async function boot(env) {
      const userDataDir = fs.mkdtempSync(path.join(FIX, 'userData-'));
      fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ projectsRoot: PROJECTS, selectedRepo: '' }));
      return bootMain(env, { spawnable: true, userDataDir });
    }
    async function start(r, opts) {
      const ev = { sender: r.record.webContents, senderFrame: r.record.webContents.mainFrame };
      const before = r.record.spawns.length;
      const launch = { cols: 80, rows: 24, ...opts };
      // A fenced role starts only in a sandbox main prepared for it this session (#330).
      if (opts.role === 'web-scout' || opts.role === 'operator') {
        const sandbox = await r.record.handled.get('ensure-output-dir')(ev, { role: opts.role });
        if (!sandbox.ok) throw new Error('fixture sandbox was not prepared: ' + sandbox.error);
        launch.cwd = sandbox.dir;
      }
      const { id } = r.record.handled.get('pty-reserve')(ev);
      const res = await r.record.handled.get('pty-start')(ev, launch, id);
      const spawned = r.record.spawns.length === before + 1 ? r.record.spawns[r.record.spawns.length - 1] : null;
      return { res, spawned, cmd: spawned ? spawned.args.join(' ') : '', env: spawned ? spawned.env : {} };
    }
    const modeNames = (env) => Object.keys(env).filter((k) => k.toUpperCase() === MODE_KEY);
    const noWebFetch = (s) => s.cmd.indexOf('--allowedTools') === -1 && s.cmd.indexOf('WebFetch(') === -1
      && modeNames(s.env).length === 0;
    const ENV = Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'webfetch-probe-run' });
    // Renderer-shaped fields that must never influence the grant.
    const SPOOF = {
      allowedTools: 'WebFetch(domain:evil.com)', permissions: { allow: ['WebFetch'] },
      webFetch: { allowedToolsRule: 'WebFetch(domain:evil.com)', mode: 'https://example.com' },
      webFetchMode: 'https://example.com', controlled: true, env: { [MODE_KEY]: 'https://example.com' },
    };

    try {
      // W1 — the controlled pane, then a non-target web-scout and a non-target operator in the same run.
      const r1 = await boot(ENV);
      assert(r1.loadError === null, 'W1: main.js evaluates under a valid controlled run');
      const c = await start(r1, { role: 'web-scout', cli: 'claude' });
      assert(!!c.spawned && (!c.res || c.res.ok !== false), 'W1: the controlled fenced web-scout pane spawns');
      assert(c.cmd.split(GRANT).length === 2, 'W1: its command carries the CLI grant exactly once');
      // S79: the main-issued denials end with the safe-phrase file's rules.
      assert(c.cmd.indexOf(DENIALS + ' ' + require('./composer/safe-phrase').phraseDenyList() + ' ' + GRANT) !== -1, 'W1: directly after the main-issued denials');
      assert(c.cmd.indexOf('evil.com') === -1 && (c.cmd.match(/WebFetch\(/g) || []).length === 1,
        'W1: renderer fields add no rule of their own');
      assert(c.env[MODE_KEY] === 'https://example.com' && modeNames(c.env).length === 1,
        'W1: and its environment carries exactly one mode, the origin');
      const ledger = JSON.parse(fs.readFileSync(path.join(r1.userDataDir, LEDGER), 'utf8'));
      assert(ledger.runs['webfetch-probe-run'].paneId === 'pty1', 'W1: the ledger binds the run to that pane');

      const nt = await start(r1, { role: 'web-scout', cli: 'claude' });
      assert(!!nt.spawned, 'W1: a second web-scout in the same run launches as a non-target pane');
      assert(nt.cmd.indexOf('--allowedTools') === -1 && nt.cmd.indexOf('WebFetch(') === -1,
        'W1: the non-target web-scout gets NO CLI grant');
      assert(nt.env[MODE_KEY] === 'disabled' && modeNames(nt.env).length === 1,
        'W1: and exactly the `disabled` mode');
      const op = await start(r1, { role: 'operator', cli: 'claude' });
      assert(!!op.spawned && noWebFetch(op), 'W1: a non-target operator gets no grant and no mode');

      // W2 — admission absent: an ordinary web-scout, with an ambient mode variant in process.env.
      process.env.blue_helm_controlled_webfetch_mode = 'https://example.com';
      let r2;
      try {
        r2 = await boot({});
        const spoof = await start(r2, { role: 'web-scout', cli: 'claude', ...SPOOF });
        assert(!spoof.spawned && spoof.res.error === 'unknown-launch-field',
          'W2: renderer-supplied policy and environment fields are visibly refused before spawn');
        const ws = await start(r2, { role: 'web-scout', cli: 'claude' });
        assert(!!ws.spawned && ws.cmd.indexOf('--allowedTools') === -1 && ws.cmd.indexOf('WebFetch(') === -1,
          'W2: with no admission run, web-scout gets NO CLI grant');
        assert(ws.env[MODE_KEY] === 'disabled' && modeNames(ws.env).length === 1,
          'W2: and exactly the `disabled` mode, whatever the ambient environment says');
        const b = await start(r2, { role: 'builder', cli: 'claude', cwd: repo });
        assert(!!b.spawned && noWebFetch(b), 'W2: an unfenced builder receives neither grant nor any mode variant');
        const bare = await start(r2, { cli: 'claude' });
        assert(!!bare.spawned && noWebFetch(bare), 'W2: a bare Claude pane receives neither grant nor any mode variant');
      } finally {
        delete process.env.blue_helm_controlled_webfetch_mode;
        delete process.env[MODE_KEY];
      }

      // W3 / W4 — a CONTROLLED pane of another role never gets the WebFetch grant.
      const r3 = await boot(Object.assign({}, ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'webfetch-probe-operator' }));
      const cop = await start(r3, { role: 'operator', cli: 'claude' });
      const l3 = JSON.parse(fs.readFileSync(path.join(r3.userDataDir, LEDGER), 'utf8'));
      assert(!!cop.spawned && l3.runs['webfetch-probe-operator'].paneId === 'pty1',
        'W3: a fenced operator can be the controlled pane');
      assert(cop.cmd.indexOf(DENIALS) !== -1 && noWebFetch(cop), 'W3: and it gets its denials but no WebFetch grant or mode');
      const r4 = await boot(Object.assign({}, ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'webfetch-probe-builder' }));
      const cb = await start(r4, { role: 'builder', cli: 'claude', cwd: repo });
      const l4 = JSON.parse(fs.readFileSync(path.join(r4.userDataDir, LEDGER), 'utf8'));
      assert(!!cb.spawned && l4.runs['webfetch-probe-builder'].paneId === 'pty1' && noWebFetch(cb),
        'W4: a controlled unfenced builder gets no WebFetch grant or mode');

      // W5 — FULL-CLASS REVIEW COUNTEREXAMPLE (FAIL at 87e2337). A partially deployed web-scout: the new
      // canonical hook is installed and hash-valid, but the role still carries the OLD matcher, so
      // WebFetch would never reach the origin gate. Under a valid controlled run it must refuse before
      // any claim or spawn, so no pane ever carries the CLI grant.
      const wsFile = path.join(AGENTS, 'web-scout.md');
      const wsClean = fs.readFileSync(wsFile, 'utf8');
      const wsOld = wsClean.replace('matcher: "Read|Write|Edit|MultiEdit|WebFetch"', 'matcher: "Read|Write|Edit|MultiEdit"');
      assert(wsOld !== wsClean, 'W5: fixture: only WebFetch removed from the deployed web-scout matcher');
      fs.writeFileSync(wsFile, wsOld, 'utf8');
      try {
        const r5 = await boot(Object.assign({}, ENV, { BLUE_HELM_ADMISSION_RUN_ID: 'webfetch-probe-drift' }));
        const before5 = r5.record.ptySpawns;
        const d = await start(r5, { role: 'web-scout', cli: 'claude' });
        assert(!!d.res && d.res.ok === false && d.res.error === 'fence-policy-matcher-does-not-cover-declared-tools',
          'W5: the controlled web-scout start is REFUSED for missing WebFetch matcher coverage');
        assert(r5.record.ptySpawns === before5 && d.spawned === null,
          'W5: zero PTYs are spawned, so no command ever carries the CLI grant');
        const l5 = JSON.parse(fs.readFileSync(path.join(r5.userDataDir, LEDGER), 'utf8'));
        assert(l5.runs['webfetch-probe-drift'].paneId === null && l5.runs['webfetch-probe-drift'].admitted === 0,
          'W5: the run stays unbound: the refusal precedes the admission claim');
      } finally {
        fs.writeFileSync(wsFile, wsClean, 'utf8');
      }
    } finally {
      if (userProfileBefore === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = userProfileBefore;
      try { fs.rmSync(FIX, { recursive: true, force: true }); } catch (e) { /* best effort */ }
    }
  }

  // ---- (8) Windows taskbar identity: one explicit AppUserModelID, set before readiness ------------
  section('(8) the Windows AppUserModelID is set once, before readiness and before any window');
  {
    const onWindows = process.platform === 'win32';
    const shapes = [
      ['absent', {}],
      ['valid', VALID_ENV],
      ['malformed', Object.assign({}, VALID_ENV, { BLUE_HELM_ADMISSION_ALLOWANCE: '300' })],
    ];
    for (const [label, env] of shapes) {
      const r = await bootMain(env);
      const calls = r.record.appUserModelIds;
      assert(r.loadError === null, '[' + label + '] main.js evaluates with the identity call in place' +
        (r.loadError ? ' (threw: ' + r.loadError.message + ')' : ''));
      assert(calls.length === (onWindows ? 1 : 0),
        '[' + label + '] setAppUserModelId is called exactly ' + (onWindows ? 'once' : 'never (not Windows)') +
        ' per evaluation (saw ' + calls.length + ')');
      if (onWindows) {
        assert(calls.length === 1 && calls[0].id === 'ABlueAI.Mako',
          '[' + label + '] the identity is exactly ABlueAI.Mako');
        assert(calls.length === 1 && calls[0].whenReadyCalls === 0,
          '[' + label + '] it is set before app.whenReady() is invoked');
        assert(calls.length === 1 && calls[0].windowsCreated === 0,
          '[' + label + '] it is set before any BrowserWindow exists');
      }
      assert(r.record.whenReadyCalls === 1 && r.record.windowsCreated === 1,
        '[' + label + '] readiness and the single window still follow');
    }
  }

  section('Settings read failures refuse visibly and preserve saved preferences');
  {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-settings-'));
    try {
      const file = path.join(userDataDir, 'settings.json');
      let unreadable = false;
      let raceFirstSave = false;
      const mainFs = {
        ...fs,
        readFileSync(filePath, ...args) {
          if (filePath === file && unreadable) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          return fs.readFileSync(filePath, ...args);
        },
        // A first save writes a temporary file whole, then links it into place (app/settings-file.js):
        // the other file appears in that gap, just before the link.
        linkSync(from, to) {
          if (to === file && raceFirstSave) fs.writeFileSync(file, '{just appeared', { flag: 'wx' });
          return fs.linkSync(from, to);
        },
      };
      const { record } = await bootMain({}, { userDataDir, mainFs });
      const get = record.handled.get('get-settings');
      const save = record.handled.get('save-settings');
      const trusted = { sender: record.webContents, senderFrame: record.webContents.mainFrame };
      const invokeRefuses = async (invoke) => {
        try { await invoke(); return false; }
        catch (e) { return /settings\.json/i.test(e.message); }
      };
      const defaults = await get(trusted);
      assert(typeof defaults.projectsRoot === 'string' && defaults.selectedRepo === '' && !fs.existsSync(file),
        'missing settings return first-run defaults without writing');
      raceFirstSave = true;
      assert(await invokeRefuses(() => save(trusted, { theme: 'obsidian' }))
        && fs.readFileSync(file, 'utf8') === '{just appeared', 'first save preserves a file that appears during the save');
      raceFirstSave = false;
      fs.unlinkSync(file);
      const prefs = { projectsRoot: path.join(userDataDir, 'projects'), selectedRepo: 'saved-repo', theme: 'void' };
      await save(trusted, prefs);
      const saved = fs.readFileSync(file, 'utf8');
      for (const [label, bytes, denyRead] of [
        ['unreadable', saved, true], ['malformed JSON', '{broken', false],
        ['wrong shape', 'null', false], ['invalid project root', '{"projectsRoot":42}', false],
      ]) {
        fs.writeFileSync(file, bytes);
        unreadable = denyRead;
        const noticeCount = record.sent.length;
        assert(await invokeRefuses(() => get(trusted)), `${label}: get-settings rejects with a settings error`);
        assert(await invokeRefuses(() => save(trusted, { theme: 'obsidian' })), `${label}: save-settings rejects with a settings error`);
        assert(record.sent.slice(noticeCount).some((line) => line.includes('settings.json')), `${label}: the window receives a visible notice`);
        assert(fs.readFileSync(file, 'utf8') === bytes, `${label}: original bytes are preserved`);
      }
      unreadable = false;
      fs.writeFileSync(file, saved);
      for (const [label, patch] of [
        ['empty project root', { projectsRoot: '' }], ['numeric project root', { projectsRoot: 42 }],
        ['non-string selected repo', { selectedRepo: null }],
      ]) {
        let refusal;
        try { await save(trusted, patch); } catch (e) { refusal = e; }
        assert(refusal && /invalid-setting-value/.test(refusal.message) && fs.readFileSync(file, 'utf8') === saved,
          `${label}: save-settings refuses a value the reader would reject and leaves the file untouched`);
      }
      const recovered = await save(trusted, { theme: 'nord' });
      assert(recovered.projectsRoot === prefs.projectsRoot && recovered.selectedRepo === prefs.selectedRepo
        && recovered.theme === 'nord', 'saving works after recovery and preserves the other preferences');
      for (const fn of record.appHandlers.get('will-quit') || []) fn();
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  }

  section('Session recovery belongs to one process per profile');
  {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-session-profile-'));
    try {
      const store = createSessionMemoryStore({ userDataDir });
      const first = (await bootMain({}, { userDataDir })).record;
      const sessionId = randomUUID();
      assert(store.recordStart({ sessionId, paneId: 'p1', cli: 'claude', worktree: userDataDir }).ok,
        'the first process has an open session record');
      const second = (await bootMain({}, { userDataDir })).record;
      assert(second.windowsCreated === 1, 'the other window can still open');
      assert(store.list().records[0].stoppedAt === null, 'the other window cannot mark the running record interrupted');
      const sender = { senderFrame: second.webContents.mainFrame, sender: second.webContents };
      const offer = await second.handled.get('session-resume-offer')(sender);
      assert(offer.ok === false && second.sent.some((line) => line.includes('session-memory-profile-in-use')),
        'the other window visibly refuses session recovery for the busy profile');
      const change = await second.handled.get('session-hygiene-done-when')(sender, sessionId, 'Done');
      assert(!change.ok && store.list().records[0].doneWhen === undefined,
        'the other window cannot edit the live profile’s session records');
      for (const fn of second.appHandlers.get('before-quit') || []) fn({ preventDefault() {} });
      for (const fn of second.appHandlers.get('will-quit') || []) fn();
      assert(store.list().records[0].stoppedAt === null, 'quitting the other window leaves the record open');
      // Release ownership without the graceful record close, as after an interrupted run.
      for (const fn of first.appHandlers.get('will-quit') || []) fn();
      const next = (await bootMain({}, { userDataDir })).record;
      assert(store.list().records[0].stopReason === STOP_REASON.UNKNOWN, 'the next owner recovers the interrupted record');
      for (const fn of next.appHandlers.get('will-quit') || []) fn();
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  }

  section('(9) trusted sender at every registered IPC channel, settings, and review diff');
  {
    const gitCalls = [];
    const powershellCalls = [];
    const libraryOutcomes = [];
    const ghCalls = [];
    const gitEnvs = []; // #731: the environment of each git run main makes, beside gitCalls
    const ghOutcomes = [];
    const psOutcomes = []; // 'create': the worktree script stub makes the worktree with real git
    // The review fixture uses real Git. The stubs record only main's calls and prevent any other
    // child process from running during the all-channel sweep.
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-ipc-'));
    const projects = path.join(fixture, 'projects');
    const repo = path.join(projects, 'repo');
    const worktree = path.join(fixture, 'registered-worktree');
    const outside = path.join(fixture, 'outside');
    const settingsPath = path.join(fixture, 'settings.json');
    const diffFile = path.join(worktree, '.agent-review.diff');
    const helpers = require('./helper-programs');
    const gitExe = helpers.path('git');
    const powershell = process.platform === 'win32' ? helpers.path('powershell') : process.execPath;
    const realGit = (args) => childProcess.execFileSync(gitExe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const localAppDataBefore = process.env.LOCALAPPDATA;
    // One name per folder whatever form a path takes: on the Windows runner the temp folder is an 8.3
    // short (8.3) path while git prints the long form.
    const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
    const sameFolder = (a, b) => (process.platform === 'win32' ? realOf(a).toLowerCase() === realOf(b).toLowerCase() : realOf(a) === realOf(b));
    try {
      for (const dir of [repo, outside]) fs.mkdirSync(dir, { recursive: true });
      realGit(['-C', repo, 'init', '-b', 'main']);
      realGit(['-C', repo, '-c', 'user.name=IPC Test', '-c', 'user.email=ipc-test@example.invalid',
        '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'Fixture']);
      realGit(['-C', repo, 'worktree', 'add', '-b', 'review', worktree]);
      fs.writeFileSync(path.join(worktree, 'sample.txt'), 'review fixture\n');
      realGit(['-C', worktree, 'add', 'sample.txt']);
      const initialSettings = { projectsRoot: projects, selectedRepo: repo, legacySetting: 'retained' };
      fs.writeFileSync(settingsPath, JSON.stringify(initialSettings));
      let allowReviewGit = false;
      // main.js takes globalThis.fetch when it loads, for the agent list's public fallback: this test
      // gives it a stub that answers 404, so no test ever reaches GitHub.
      const fetchCalls = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (url) => { fetchCalls.push(String(url)); return { ok: false, status: 404, headers: { get: () => null }, text: async () => '', json: async () => ({}) }; };
      let r;
      try {
      r = await bootMain(VALID_ENV, { userDataDir: fixture, powershell, childProcess: {
        execFile(file, args, options, callback) {
          if (file === powershell && args.includes('-Action')) {
            const next = libraryOutcomes.shift();
            callback(next.error, Buffer.from(next.stdout, 'utf8'), Buffer.alloc(0));
            return;
          }
          if (file === powershell) {
            powershellCalls.push({ args, options });
            if (psOutcomes.shift() === 'create') {
              const id = args[args.indexOf('-Task') + 1];
              const target = args[args.indexOf('-WorktreePath') + 1];
              try { realGit(['-C', options.cwd, 'worktree', 'add', '-b', `agent/${id}`, target]); callback(null, '', ''); }
              catch (error) { callback(error, '', String(error.message)); }
              return;
            }
            callback(Object.assign(new Error('worktree script failed'), { code: 1 }), '', 'fatal: fixture\x1b[31m reason\u0085\r\nsecond line');  // U+0085 (NEL) is a C1 control: removed (#574)
            return;
          }
          if (args[0] === 'pr' && args[1] === 'list') {
            ghCalls.push({ file, args, cwd: options.cwd, env: options.env, maxBuffer: options.maxBuffer });
            const next = ghOutcomes.shift() || { error: Object.assign(new Error('gh missing'), { code: 'ENOENT' }), stdout: '' };
            callback(next.error, next.stdout, '');
            return;
          }
          gitCalls.push(args);
          gitEnvs.push({ args, env: options && options.env });
          if (allowReviewGit && file === gitExe) return childProcess.execFile(file, args, options, callback);
          callback(new Error('Unexpected subprocess in the IPC sweep'), '');
        },
        execFileSync(file, args, options) {
          gitCalls.push(args);
          // Keep the caller's options (its cwd names the repository for `git worktree list`).
          if (allowReviewGit && file === gitExe) return childProcess.execFileSync(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
          throw new Error('Unexpected subprocess in the IPC sweep');
        },
      } });
      } finally { globalThis.fetch = realFetch; }
      assert(!r.loadError && r.record.windowsCreated === 1, 'all IPC startup registrations ran');
      assert(r.record.handled.has(CH_STATE) && r.record.handled.has('dockview-layout-load'),
        'the sweep includes conditional admission and Dockview channels');
      for (const [kind, handlers] of [['handle', r.record.handled], ['on', r.record.on]]) {
        for (const [channel, handler] of handlers) {
          let checks = 0;
          let payloadRead = false;
          const event = { get sender() { checks += 1; return {}; } };
          const readPayload = () => { payloadRead = true; throw new Error('Refused IPC read its payload'); };
          const payload = new Proxy({}, { get: readPayload, ownKeys: readPayload });
          const errorsBefore = r.record.mainErrors.length;
          // A handle channel must visibly refuse: reject with the sender reason, resolve to { ok: false },
          // or (the launcher channels) resolve to nothing after reporting the sender refusal on
          // main-error. Resolving to anything else means the channel ran on after the check.
          let refused = false;
          let resolvedEmpty = false;
          try {
            const out = await handler(event, payload);
            refused = !!out && out.ok === false;
            resolvedEmpty = out === undefined;
          } catch (error) {
            assert(/untrusted-sender/.test(error.message), `${channel} rejects with a sender reason`);
            refused = true;
          }
          assert(checks === 1 && !payloadRead, `${kind} ${channel} checks the sender once before reading the payload`);
          if (!refused && resolvedEmpty) refused = r.record.mainErrors.slice(errorsBefore).some((line) => line.includes('untrusted-sender'));
          if (kind === 'handle') assert(refused, `${channel} refuses an untrusted sender (rejects, returns ok: false, or reports it and returns nothing)`);
          if (kind === 'on') {
            assert(r.record.mainErrors.slice(errorsBefore).some((line) => line.includes('untrusted-sender')),
              `${channel} reports a refusal on a fire-and-forget channel`);
          }
        }
      }
      assert(gitCalls.length === 0 && powershellCalls.length === 0 && r.record.ptySpawns === 0, 'refused senders start no subprocesses');

      const sender = r.record.webContents;
      const trusted = { sender, senderFrame: sender.mainFrame };
      // An old agent's sibling folder <repo>-<task>: a real worktree, made just before its remove.
      const failedWorktree = { repo, task: 'review' };
      // S73: the worktree root is under the fixture on every OS: %LOCALAPPDATA%\Mako\worktrees on
      // Windows (LOCALAPPDATA points here for this section), <userData>/agent-worktrees-non-windows
      // elsewhere (userData is the fixture). Both are inside the temp folder until the temp
      // variables are moved below, so nothing is created before that.
      process.env.LOCALAPPDATA = path.join(fixture, 'localappdata');
      const storeRoot = process.platform === 'win32' ? path.join(fixture, 'localappdata') : path.join(fixture, 'agent-worktrees-non-windows');
      const inStoreRoot = (p) => process.platform === 'win32'
        ? /^Mako(-dev)?$/.test(path.relative(storeRoot, p).split(path.sep)[0]) && path.relative(storeRoot, p).split(path.sep)[1] === 'worktrees'
        : p.startsWith(storeRoot + path.sep);
      const newAgent = r.record.handled.get('new-agent');
      const agentPrsIpc = r.record.handled.get('agent-prs');
      // Mako's worktree folder is never inside the temp folder. This fixture is, so the first request
      // is refused before any folder is made or any process starts.
      const inTemp = await newAgent(trusted, { repo });
      assert(inTemp.ok === false && /temp folder/.test(inTemp.error) && powershellCalls.length === 0,
        `new-agent refuses a worktree folder inside the temp folder before starting anything (got ${JSON.stringify(inTemp.error)})`);
      assert(!fs.existsSync(path.join(fixture, 'localappdata')) && !fs.existsSync(path.join(fixture, 'agent-worktrees-non-windows')),
        'the refusal made no folder');
      const unknownRepo = await newAgent(trusted, { repo: outside });
      assert(unknownRepo.ok === false && /not one of the repositories/.test(unknownRepo.error) && powershellCalls.length === 0,
        'new-agent refuses a folder that is not a repository in the projects folder');
      {
        // Each reason knownRepo can refuse for is its own message, in new-agent and agent-prs alike.
        const goodSettings = fs.readFileSync(settingsPath, 'utf8');
        try {
          fs.writeFileSync(settingsPath, 'not json');
          const a = await newAgent(trusted, { repo });
          const b = await agentPrsIpc(trusted, repo);
          assert(a.ok === false && /^settings could not be read \(Invalid settings\.json/.test(a.error),
            `unreadable settings are named as such (got ${JSON.stringify(a.error)})`);
          assert(b.ok === false && /settings-unreadable/.test(b.error), `agent-prs names unreadable settings (got ${JSON.stringify(b.error)})`);
          fs.writeFileSync(settingsPath, JSON.stringify({ projectsRoot: path.join(fixture, 'no-such-projects') }));
          const c = await newAgent(trusted, { repo });
          const d = await agentPrsIpc(trusted, repo);
          assert(c.ok === false && c.error === 'the projects folder could not be read (ENOENT).',
            `an unreadable projects folder is named, with its error code (got ${JSON.stringify(c.error)})`);
          assert(d.ok === false && /projects-folder-unreadable: the projects folder could not be read \(ENOENT\)/.test(d.error),
            `agent-prs names an unreadable projects folder (got ${JSON.stringify(d.error)})`);
        } finally {
          fs.writeFileSync(settingsPath, goodSettings);
        }
        const e = await agentPrsIpc(trusted, outside);
        assert(e.ok === false && /unknown-repo: the repository is not one of the repositories/.test(e.error),
          `agent-prs names a folder that is not a repository (got ${JSON.stringify(e.error)})`);
        assert(powershellCalls.length === 0 && ghCalls.length === 0, 'none of these refusals ran powershell or gh');
        const notObject = [];
        for (const request of [null, 'repo', [repo], { repo, provider: 'qwen' }]) notObject.push(await newAgent(trusted, request));
        for (const request of [{ repo, task: 'old-style' }, { repo, name: 'x', extra: 1 }]) notObject.push(await newAgent(trusted, request));
        assert(notObject.every((x) => x.ok === false)
          && [0, 1, 2, 4, 5].every((i) => notObject[i].error === 'invalid-request')
          && notObject[3].error === 'unknown agent CLI.' && powershellCalls.length === 0,
        `a non-object request, an unknown or old-style field (#330's invalid-request) and an unknown provider are refused with no powershell call (got ${JSON.stringify(notObject.map((x) => x.error))})`);
      }
      const tmpVars = ['TMPDIR', 'TEMP', 'TMP'];
      const tmpBefore = tmpVars.map((k) => process.env[k]);
      const moveTemp = () => { for (const k of tmpVars) process.env[k] = path.join(fixture, 'elsewhere-temp'); };
      const restoreTemp = () => tmpVars.forEach((k, i) => { if (tmpBefore[i] === undefined) delete process.env[k]; else process.env[k] = tmpBefore[i]; });
      moveTemp();
      try {
        // new-agent (#330) returns a reason constant and puts the helper's first error line, cleaned of
        // colour codes and control characters, in the Logs tab; remove-agent returns the line itself.
        const logsBefore = r.record.mainErrors.length;
        const created = await r.record.handled.get('new-agent')(trusted, { repo, name: 'Review fixture' });
        assert(created.ok === false && created.error === 'worktree-creation-failed'
          && r.record.mainErrors.slice(logsBefore).includes('New agent refused: worktree-creation-failed (fatal: fixture reason)'),
        `new-agent reports a failed helper, with its reason on one line, instead of accepting an existing worktree as success (got ${JSON.stringify(created.error)})`);
        // The old path runs app/agent-remove.js's checks (real Git) before the script, which fails here.
        const oldSibling = path.join(projects, 'repo-review');
        realGit(['-C', repo, 'worktree', 'add', '-b', 'agent/review', oldSibling]);
        allowReviewGit = true;
        let removed;
        try { removed = await r.record.handled.get('remove-agent')(trusted, failedWorktree); }
        finally {
          allowReviewGit = false;
          realGit(['-C', repo, 'worktree', 'remove', '--force', oldSibling]);
        }
        assert(removed.ok === false && removed.error === 'remove-agent refused: exit-1: fatal: fixture [31m reason second line',
          `remove-agent reports a failed helper, with its reason on one line, instead of accepting an existing worktree as success (got ${JSON.stringify(removed.error)})`);
      } finally {
        restoreTemp();
      }
      {
        // S73: pull-request data for the agent list: one gh call per repo, cached, and a failure is
        // one visible line, after which the list works without it.
        const agentPrs = r.record.handled.get('agent-prs');
        // Issue #731: each repo's origin is read with real (hardened) git, so gh can be pinned to it.
        allowReviewGit = true;
        const withOrigin = (dir, url = 'https://github.com/example-owner/example-repo.git') => realGit(['-C', dir, 'remote', 'add', 'origin', url]);
        withOrigin(repo);
        const unknown = await agentPrs(trusted, outside);
        assert(unknown.ok === false && ghCalls.length === 0, 'agent-prs refuses a folder that is not a known repository, without running gh');
        const errorsBefore = r.record.mainErrors.length;
        const [first, second] = await Promise.all([agentPrs(trusted, repo), agentPrs(trusted, repo)]);
        // Fix four, item 3: with gh failing, git and GitHub's public API are read instead; this repo
        // has no fetched default branch and the public API (stubbed here) answers 404, so nothing
        // can be read, and that is said. Issue #731: gh itself was pinned to the origin's repository.
        assert(first.ok === false && first.error === 'pr-data-unreadable' && second.ok === false && second.error === 'pr-data-unreadable'
          && /nothing is marked Finished or ready for review/.test(first.note || ''), `a failing gh with no git history or GitHub to read is reported as pr-data-unreadable, with a note for the list (got ${JSON.stringify(first)})`);
        assert(fetchCalls.length >= 1 && fetchCalls.every((u) => u.startsWith('https://api.github.com/repos/example-owner/example-repo/')),
          `the public fallback reads the origin's repository on GitHub (got ${JSON.stringify(fetchCalls)})`);
        assert(ghCalls.length === 1 && ghCalls[0].file === helpers.path('gh')
          && ghCalls[0].args.join(' ') === 'pr list --repo github.com/example-owner/example-repo --state all --limit 1000 --json number,title,state,isDraft,headRefName,headRefOid,isCrossRepository,labels'
          && ghCalls[0].maxBuffer === 16 * 1024 * 1024,
          `concurrent requests share one gh pr list, pinned to the origin's repository, for the newest 1000 PRs with a 16 MiB buffer (got ${JSON.stringify(ghCalls.map((c) => c.args))})`);
        assert(!sameFolder(ghCalls[0].cwd, repo) && sameFolder(ghCalls[0].cwd, os.tmpdir()),
          `gh runs in the temp folder, not in the repository (got ${ghCalls[0].cwd})`);
        {
          const env = ghCalls[0].env || {};
          const count = Number(env.GIT_CONFIG_COUNT);
          const keys = Array.from({ length: count }, (_, i) => env[`GIT_CONFIG_KEY_${i}`]);
          assert(!('GH_HOST' in env) && env.GH_PROMPT_DISABLED === '1' && env.GIT_ALLOW_PROTOCOL === 'none'
            && keys.includes('core.fsmonitor') && keys.includes('core.hooksPath')
            && !Object.keys(env).some((k) => /^GH_REPO$|^GIT_DIR$|^ELECTRON_|^NODE_OPTIONS$/i.test(k)),
          `gh gets the hardened environment (got ${JSON.stringify(Object.keys(env))})`);
        }
        {
          // The origin is read in a folder an agent can write to: that git run is hardened too.
          const reads = gitEnvs.filter((c) => c.args.join(' ') === 'remote get-url origin');
          const env = (reads[0] && reads[0].env) || {};
          const keys = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => env[`GIT_CONFIG_KEY_${i}`]);
          assert(reads.length >= 1 && reads.every((c) => c.env && c.env.GIT_ALLOW_PROTOCOL === 'none')
            && keys.includes('core.fsmonitor') && keys.includes('core.hooksPath') && !('GH_TOKEN' in env),
          `the origin read runs git with the hardened environment (got ${reads.length} reads)`);
        }
        await agentPrs(trusted, repo);
        assert(ghCalls.length === 1, 'a failure is cached too, so it is not retried on every refresh');
        assert(r.record.mainErrors.slice(errorsBefore).filter((l) => /agent-prs: PR data for repo is incomplete: /.test(l)).length === 1,
          'the failure is one visible line in Logs');
        const repo2 = path.join(projects, 'repo2');
        realGit(['init', '-q', '-b', 'main', repo2]);
        withOrigin(repo2, 'git@github.com:example-owner/repo2.git');
        const good = { number: 7, title: 'S73: <b>x</b>', state: 'MERGED', isDraft: false, headRefName: 'claude/s73', headRefOid: 'f'.repeat(40), isCrossRepository: false, labels: [{ name: 'sensitive' }, { name: 'Needs-Blue' }], extra: 'dropped' };
        ghOutcomes.push({ error: null, stdout: JSON.stringify([good]) });
        const ok = await agentPrs(trusted, repo2);
        assert(ghCalls[ghCalls.length - 1].args.slice(2, 4).join(' ') === '--repo github.com/example-owner/repo2',
          'an ssh origin pins gh to the same github.com repository');
        assert(ok.ok === true && ok.prs.length === 1 && ok.prs[0].title === good.title && !('extra' in ok.prs[0]),
          'well-formed gh output is passed on with only the known fields');
        assert(ok.prs[0].waitsOnBlue === 'needs-blue' && !('labels' in ok.prs[0]), 'S81: a PR\'s labels reach the page only as the one fixed word that says it waits on Blue');
        fs.rmSync(repo2, { recursive: true, force: true });
        const repo3 = path.join(projects, 'repo3');
        realGit(['init', '-q', '-b', 'main', repo3]);
        withOrigin(repo3);
        ghOutcomes.push({ error: null, stdout: JSON.stringify([Object.assign({}, good, { headRefOid: 'not-a-sha' })]) });
        const shapeLinesBefore = r.record.mainErrors.length;
        const bad = await agentPrs(trusted, repo3);
        assert(bad.ok === false && bad.error === 'gh-invalid-output', 'gh output of an unexpected shape is refused whole, never partly used');
        assert(r.record.mainErrors.slice(shapeLinesBefore).some((l) => /refused \(entry 0: field headRefOid is not as expected\)/.test(l)),
          'the refusal names the first failing entry and field, on the error channel');
        fs.rmSync(repo3, { recursive: true, force: true });
        {
          const repoL = path.join(projects, 'repo-labels');
          realGit(['init', '-q', '-b', 'main', repoL]);
          withOrigin(repoL);
          ghOutcomes.push({ error: null, stdout: JSON.stringify([Object.assign({}, good, { labels: 'needs-blue' })]) });
          const before = r.record.mainErrors.length;
          const badLabels = await agentPrs(trusted, repoL);
          assert(badLabels.ok === false && r.record.mainErrors.slice(before).some((l) => /entry 0: field labels is not as expected/.test(l)), 'S81: labels of an unexpected shape are refused and named, never read as "no label"');
          fs.rmSync(repoL, { recursive: true, force: true });
        }
        // A fresh repo per case: the cache is per repo.
        const freshRepo = (name) => { const dir = path.join(projects, name); realGit(['init', '-q', '-b', 'main', dir]); withOrigin(dir); return dir; };
        // Issue #731: no github.com origin, or none at all: gh is never run, and Logs says why
        // without the URL (it can hold a credential).
        for (const [name, url, why] of [
          ['repo-elsewhere', 'https://token123@example.invalid/owner/repo.git', /\(origin-not-github: the origin remote is not a github\.com repository, so gh is not run\)/],
          ['repo-lookalike', 'https://github.com.example.invalid/owner/repo', /\(origin-not-github: /],
          ['repo-no-origin', null, /\(exit-2: error: No such remote 'origin'\)/],
        ]) {
          const dir = path.join(projects, name);
          realGit(['init', '-q', '-b', 'main', dir]);
          if (url) withOrigin(dir, url);
          const before = r.record.sent.length;
          const callsBefore = ghCalls.length;
          const fetchesBefore = fetchCalls.length;
          const res = await agentPrs(trusted, dir);
          // Fix four, item 3: the list then falls back to git (nothing to read in this fresh repo).
          const said = r.record.sent.slice(before);
          const lines = said.filter((l) => l.includes(`agent-prs: gh gave no PR data for ${name} `));
          assert(res.ok === false && res.error === 'pr-data-unreadable' && ghCalls.length === callsBefore && fetchCalls.length === fetchesBefore
            && lines.length === 1 && why.test(lines[0]) && !said.some((l) => /token123|example\.invalid/.test(l)),
          `${name}: neither gh nor GitHub's API is asked, and one Logs line says why, without the URL (got ${JSON.stringify(said)})`);
          fs.rmSync(dir, { recursive: true, force: true });
        }
        {
          const dir = freshRepo('repo-notjson');
          const before = r.record.mainErrors.length;
          ghOutcomes.push({ error: null, stdout: 'nope' });
          const res = await agentPrs(trusted, dir);
          assert(res.ok === false && res.error === 'gh-invalid-output'
            && r.record.mainErrors.slice(before).some((l) => /refused \(the output is not JSON\)/.test(l)), 'output that is not JSON is refused and said so');
          fs.rmSync(dir, { recursive: true, force: true });
        }
        {
          const dir = freshRepo('repo-nofork');
          ghOutcomes.push({ error: null, stdout: JSON.stringify([Object.assign({}, good, { isCrossRepository: undefined })]) });
          const res = await agentPrs(trusted, dir);
          assert(res.ok === false && res.error === 'gh-invalid-output', 'an entry without isCrossRepository is refused');
          fs.rmSync(dir, { recursive: true, force: true });
        }
        {
          const dir = freshRepo('repo-fork');
          const before = r.record.mainErrors.length;
          const fork = Object.assign({}, good, { number: 8, headRefName: 'claude/s73', isCrossRepository: true, state: 'OPEN' });
          const hostile = Object.assign({}, good, { number: 9, headRefName: 'claude/s74', title: 'Looks fine \u202Eexe.txt' });
          const linebreak = Object.assign({}, good, { number: 10, headRefName: 'claude/s75', title: 'two\nlines' });
          ghOutcomes.push({ error: null, stdout: JSON.stringify([good, fork, hostile, linebreak]) });
          const res = await agentPrs(trusted, dir);
          assert(res.ok === true && res.prs.map((p) => p.number).join(',') === '7,9,10', `a fork PR is dropped, never used (got ${JSON.stringify(res.prs && res.prs.map((p) => p.number))})`);
          assert(res.ok === true && res.prs[0].title === good.title && res.prs[1].title === null && res.prs[2].title === null,
            'a title with a direction or control character is kept without its title, and the rest of the data still works');
          const said = r.record.mainErrors.slice(before).filter((l) => /agent-prs: 2 PR title\(s\) of repo-fork hold control or text-direction characters and are not shown/.test(l));
          assert(said.length === 1, 'the hidden titles are said once in Logs');
          fs.rmSync(dir, { recursive: true, force: true });
        }
        {
          const dir = freshRepo('repo-many');
          const before = r.record.mainErrors.length;
          const many = Array.from({ length: 1000 }, (_, i) => Object.assign({}, good, { number: i + 1, headRefName: `b/${i}` }));
          ghOutcomes.push({ error: null, stdout: JSON.stringify(many) });
          const res = await agentPrs(trusted, dir);
          assert(res.ok === true && res.prs.length === 1000, 'a full page of 1000 PRs is used');
          assert(r.record.mainErrors.slice(before).filter((l) => /only the newest 1000 PRs of repo-many were read; older merged work is not marked Finished/.test(l)).length === 1,
            'at the limit, one visible error line says older merged work is not marked Finished');
          fs.rmSync(dir, { recursive: true, force: true });
          const dir2 = freshRepo('repo-fewer');
          const before2 = r.record.mainErrors.length;
          ghOutcomes.push({ error: null, stdout: JSON.stringify(many.slice(0, 999)) });
          await agentPrs(trusted, dir2);
          assert(!r.record.mainErrors.slice(before2).some((l) => /only the newest/.test(l)), 'under the limit, no truncation line');
          fs.rmSync(dir2, { recursive: true, force: true });
        }
        allowReviewGit = false;
      }
      {
        // S73: list-repos lists only real repositories. A linked worktree sibling (its `.git` is a
        // file) leaves the repo list and the rail; a plain folder never was a repo.
        realGit(['-C', repo, 'worktree', 'add', '-b', 'sibling-fixture', path.join(projects, 'repo-sibling')]);
        const listed = await r.record.handled.get('list-repos')(trusted);
        assert(JSON.stringify(listed.repos) === JSON.stringify([repo]),
          `list-repos skips a linked worktree sibling and lists only the real repository (got ${JSON.stringify(listed.repos)})`);
        realGit(['-C', repo, 'worktree', 'remove', '--force', path.join(projects, 'repo-sibling')]);
        // A folder whose .git can't be stat'ed for another reason than "missing" is skipped and said
        // once. A .git that links to itself gives ELOOP (links need privileges on some Windows set-ups).
        const loopDir = path.join(projects, 'repo-loop');
        fs.mkdirSync(loopDir);
        let linked = true;
        try { fs.symlinkSync(path.join(loopDir, '.git'), path.join(loopDir, '.git')); } catch { linked = false; }
        if (linked) {
          const before = r.record.mainErrors.length;
          const again = await r.record.handled.get('list-repos')(trusted);
          await r.record.handled.get('list-repos')(trusted);
          const lines = r.record.mainErrors.slice(before).filter((l) => /list-repos: skipped folder repo-loop \(its \.git could not be read: ELOOP\)/.test(l));
          assert(JSON.stringify(again.repos) === JSON.stringify([repo]) && lines.length === 1,
            `a folder whose .git can't be read is skipped and said once in Logs (got ${lines.length} lines)`);
        } else {
          process.stdout.write('  (no symbolic link could be made here: the unreadable-.git case was not checked)\n');
        }
        fs.rmSync(loopDir, { recursive: true, force: true });
      }
      {
        const args = powershellCalls[0].args;
        const id = args[args.indexOf('-Task') + 1];
        const target = args[args.indexOf('-WorktreePath') + 1];
        // Windows: <LOCALAPPDATA>\Mako\worktrees\<repo-key>\<id> (Mako-dev for the dev copy);
        // elsewhere: <userData>/agent-worktrees-non-windows/<repo-key>/<id>. Both under this fixture.
        const parts = path.relative(storeRoot, target).split(path.sep);
        const shape = process.platform === 'win32'
          ? parts.length === 4 && /^Mako(-dev)?$/.test(parts[0]) && parts[1] === 'worktrees' && /^repo-[0-9a-f]{8}$/.test(parts[2])
          : parts.length === 2 && /^repo-[0-9a-f]{8}$/.test(parts[0]);
        assert(/^[a-z][a-z2-7]{7}$/.test(id) && inStoreRoot(target) && shape && path.basename(target) === id
          && target.startsWith(fixture + path.sep) && !target.startsWith(projects),
          `new-agent names the worktree with a generated id in Mako's own folder (${process.platform === 'win32' ? '%LOCALAPPDATA%\\Mako\\worktrees' : 'agent-worktrees-non-windows'}), under this fixture, outside the projects folder (got ${id}, ${target})`);
      }
      assert(powershellCalls.length === 2 && powershellCalls.every(({ args, options }) =>
        args.includes('-File') && args[args.indexOf('-GitExe') + 1] === gitExe && options.shell === false),
      'both worktree scripts receive the resolved Git executable as one argument');
      {
        // S73: a successful new-agent, then its record joined by list-worktrees, then the launcher /
        // pty-start folder check (review-diff uses the same listLauncherAuthorizedDirs), with real git.
        moveTemp();
        try {
          const recordsFile = path.join(fixture, 'agent-records.json');
          psOutcomes.push('create');
          // new-agent checks the new worktree against `git worktree list` (#330), so real git runs.
          allowReviewGit = true;
          const made = await newAgent(trusted, { repo, name: 'Search bar', taskText: 'Add a search bar', provider: 'codex' });
          allowReviewGit = false;
          const call = powershellCalls[powershellCalls.length - 1].args;
          const sentId = call[call.indexOf('-Task') + 1];
          const sentPath = call[call.indexOf('-WorktreePath') + 1];
          assert(made.ok === true && made.id === sentId && made.worktree === realOf(sentPath) && made.branch === `agent/${sentId}` && !('warning' in made),
            `a successful new-agent returns the id it passed as -Task and the real path of the folder it passed as -WorktreePath (got ${JSON.stringify(made)})`);
          const stored = JSON.parse(fs.readFileSync(recordsFile, 'utf8')).records;
          assert(stored.length === 1 && stored[0].id === sentId && stored[0].name === 'Search bar' && stored[0].taskText === 'Add a search bar'
            && stored[0].provider === 'codex' && stored[0].worktree === realOf(sentPath) && stored[0].automatic === false,
          `the records file holds exactly one record with what was sent (got ${JSON.stringify(stored)})`);
          allowReviewGit = true;
          const items = await r.record.handled.get('list-worktrees')(trusted, repo);
          allowReviewGit = false;
          const joined = items.find((it) => sameFolder(it.path, sentPath));
          assert(joined && joined.branch === `agent/${sentId}` && /^[0-9a-f]{40}$/.test(joined.head || '') && joined.record
            && joined.record.id === sentId && joined.record.name === 'Search bar' && joined.record.taskText === 'Add a search bar' && joined.record.provider === 'codex',
          `the next list-worktrees returns the new worktree with its record joined (got ${JSON.stringify(joined)})`);

          // The launcher / pty-start folder check: the new store's worktree and an old sibling pass; a
          // folder outside both is refused.
          const sibling = path.join(projects, 'repo-oldtask');
          realGit(['-C', repo, 'worktree', 'add', '-b', 'oldtask', sibling]);
          allowReviewGit = true;
          const reviewDiff = r.record.handled.get('review-diff');
          const inStore = await reviewDiff(trusted, { worktree: sentPath });
          const inSibling = await reviewDiff(trusted, { worktree: sibling });
          const outsideBoth = await reviewDiff(trusted, { worktree: outside });
          allowReviewGit = false;
          assert(inStore.ok === true, `a worktree in Mako's new folder passes the launcher folder check (got ${JSON.stringify(inStore)})`);
          assert(inSibling.ok === true, `an old <repo>-<task> sibling still passes it (got ${JSON.stringify(inSibling)})`);
          assert(outsideBoth.ok === false && outsideBoth.error === 'not-authorized', 'a folder outside both is refused');
          realGit(['-C', repo, 'worktree', 'remove', '--force', sibling]);

          // A records file that can't be read: the agent is still made, and the reply carries a warning.
          fs.writeFileSync(recordsFile, '{ broken');
          psOutcomes.push('create');
          const errorsBefore = r.record.mainErrors.length;
          allowReviewGit = true;
          const warned = await newAgent(trusted, { repo, name: 'Second' });
          allowReviewGit = false;
          assert(warned.ok === true && /^The agent was created, but its record could not be saved \(agent-records-invalid\)/.test(warned.warning || ''),
            `a record that can't be written gives ok with a warning (got ${JSON.stringify(warned)})`);
          assert(fs.readFileSync(recordsFile, 'utf8') === '{ broken', 'the unreadable records file is kept as it is');
          assert(r.record.mainErrors.slice(errorsBefore).some((l) => /new-agent record refused: agent-records-invalid/.test(l)), 'and it is said in Logs');
          for (const wt of [sentPath, warned.worktree]) realGit(['-C', repo, 'worktree', 'remove', '--force', wt]);
        } finally {
          allowReviewGit = false;
          restoreTemp();
        }
      }
      {
        // The Library script's exit decides what reaches the window: its own JSON refusal (exit 1
        // with ok:false) passes through; any other failed exit, or a killed run, is a subprocess failure.
        const list = r.record.handled.get('library-list');
        const exit = (code, extra) => Object.assign(new Error('library script exit'), { code }, extra);
        const cases = [
          [{ error: null, stdout: '{"ok":true,"entries":[],"total":0}' }, (res) => res.ok === true, 'exit 0 with JSON resolves'],
          [{ error: exit(1), stdout: '{"ok":false,"reason":"fixture-refusal"}' }, (res) => res.ok === false && res.error === 'fixture-refusal', 'exit 1 with the script\'s own refusal passes that refusal on'],
          [{ error: exit(2), stdout: '{"ok":false,"reason":"fixture-refusal"}' }, (res) => res.ok === false && res.error === 'library-subprocess-failed', 'any other exit code is a subprocess failure'],
          [{ error: exit(1, { killed: true }), stdout: '{"ok":false,"reason":"fixture-refusal"}' }, (res) => res.ok === false && res.error === 'library-subprocess-failed', 'a killed run is a subprocess failure'],
          [{ error: exit(1), stdout: '{"ok":true,"entries":[]}' }, (res) => res.ok === false && res.error === 'library-subprocess-failed', 'a failed exit never passes as success'],
          [{ error: null, stdout: 'not json' }, (res) => res.ok === false && res.error === 'library-subprocess-failed', 'exit 0 without JSON is a subprocess failure'],
        ];
        for (const [outcome, check, label] of cases) {
          libraryOutcomes.push(outcome);
          const res = await list(trusted, require('crypto').randomUUID());
          assert(check(res), `library list: ${label} (got ${JSON.stringify(res).slice(0, 120)})`);
        }
        assert(libraryOutcomes.length === 0, 'each library case ran the script once');
      }
      const saveSettings = r.record.handled.get('save-settings');
      let saveError;
      try { await saveSettings(trusted, { theme: 'obsidian', unexpectedSetting: true }); }
      catch (error) { saveError = error; }
      assert(saveError && /unknown-setting/.test(saveError.message), 'unknown settings reject visibly');
      assert(fs.readFileSync(settingsPath, 'utf8') === JSON.stringify(initialSettings), 'a refused patch leaves settings untouched');
      const approved = { projectsRoot: projects, selectedRepo: repo, theme: 'obsidian', ttsVoice: 'fixture',
        ttsSpeed: 1, authority: 'high', uiLayout: 'tabs', uiTab: 'control', uiQuietSince: null, uiPausedSince: null };
      const saved = await saveSettings(trusted, approved);
      assert(Object.keys(approved).every((key) => saved[key] === approved[key]) && saved.legacySetting === 'retained',
        'all supported keys save and an existing setting survives');
      {
        // S73: agentGroupsOpen holds only the three group ids, each once.
        const savedText = fs.readFileSync(settingsPath, 'utf8');
        for (const [value, what] of [[['live'], 'an unknown group'], [['other', 'other'], 'a repeated group'], ['other', 'a value that is not a list']]) {
          let err;
          try { await saveSettings(trusted, { agentGroupsOpen: value }); } catch (e) { err = e; }
          assert(err && /invalid-setting-value/.test(err.message) && fs.readFileSync(settingsPath, 'utf8') === savedText,
            `agentGroupsOpen: ${what} is refused with invalid-setting-value and nothing is written`);
        }
        const okSave = await saveSettings(trusted, { agentGroupsOpen: ['other', 'finished'] });
        assert(JSON.stringify(okSave.agentGroupsOpen) === '["other","finished"]', 'a valid list of open groups saves');
        // A bad stored value makes settings.json invalid, as any other invalid setting does.
        fs.writeFileSync(settingsPath, JSON.stringify(Object.assign(JSON.parse(savedText), { agentGroupsOpen: ['live'] })));
        let readErr;
        try { await r.record.handled.get('get-settings')(trusted); } catch (e) { readErr = e; }
        assert(readErr && /Invalid settings\.json/.test(readErr.message), 'a stored bad agentGroupsOpen is refused like any other invalid setting');
        fs.writeFileSync(settingsPath, savedText);
      }
      {
        // S73 (D-100): railFavourites holds repo paths, each once, at most 64 of at most 1024 characters.
        const savedText = fs.readFileSync(settingsPath, 'utf8');
        for (const [value, what] of [[[repo, repo], 'a repeated repo'], [[''], 'an empty value'], [[7], 'a number'],
          [['x'.repeat(1025)], 'a value over 1024 characters'], [Array.from({ length: 65 }, (_, i) => `r${i}`), '65 favourites'],
          [repo, 'a value that is not a list']]) {
          let err;
          try { await saveSettings(trusted, { railFavourites: value }); } catch (e) { err = e; }
          assert(err && /invalid-setting-value/.test(err.message) && fs.readFileSync(settingsPath, 'utf8') === savedText,
            `railFavourites: ${what} is refused with invalid-setting-value and nothing is written`);
        }
        const okFav = await saveSettings(trusted, { railFavourites: [repo, 'D:\\Other\\repo'] });
        assert(JSON.stringify(okFav.railFavourites) === JSON.stringify([repo, 'D:\\Other\\repo']), 'a valid favourites list saves in its order');
        fs.writeFileSync(settingsPath, JSON.stringify(Object.assign(JSON.parse(savedText), { railFavourites: [repo, repo] })));
        let readErr;
        try { await r.record.handled.get('get-settings')(trusted); } catch (e) { readErr = e; }
        assert(readErr && /Invalid settings\.json/.test(readErr.message), 'a stored bad railFavourites is refused like any other invalid setting');
        fs.writeFileSync(settingsPath, savedText);
      }
      {
        // The shark's inner glow: checked on save; a stored bad one is left to the renderer's fallback.
        const savedText = fs.readFileSync(settingsPath, 'utf8');
        const g = { hot: '#ffb04a', deep: '#ff5a6a', strength: 100 };
        for (const [value, what] of [[{ ...g, hot: '#FFB04A' }, 'an upper-case colour'], [{ ...g, deep: 'red' }, 'a colour name'],
          [{ ...g, strength: 201 }, 'a strength over 200'], [{ ...g, strength: -5 }, 'a negative strength'], [{ ...g, strength: 2.5 }, 'a fractional strength'],
          [{ ...g, strength: '100' }, 'a strength as text'], [{ ...g, extra: 1 }, 'an extra key'], [[], 'a list'], [null, 'null']]) {
          let err;
          try { await saveSettings(trusted, { uiSharkGlow: value }); } catch (e) { err = e; }
          assert(err && /invalid-setting-value/.test(err.message) && fs.readFileSync(settingsPath, 'utf8') === savedText,
            `uiSharkGlow: ${what} is refused with invalid-setting-value and nothing is written`);
        }
        const okGlow = await saveSettings(trusted, { uiSharkGlow: { hot: '#000000', deep: '#ffffff', strength: 0 } });
        assert(JSON.stringify(okGlow.uiSharkGlow) === '{"hot":"#000000","deep":"#ffffff","strength":0}', 'a valid glow saves');
        const okOther = await saveSettings(trusted, { theme: 'obsidian' });
        assert(okOther.theme === 'obsidian', 'a later save of another key keeps working with a glow stored');
        fs.writeFileSync(settingsPath, JSON.stringify(Object.assign(JSON.parse(savedText), { uiSharkGlow: { ...g, hot: '#FFB04A' } })));
        const readBack = await r.record.handled.get('get-settings')(trusted);
        assert(readBack && readBack.uiSharkGlow && readBack.uiSharkGlow.hot === '#FFB04A', 'a stored bad uiSharkGlow does not stop settings.json being read (the renderer falls back to Dusk\'s glow)');
        const otherSave = await saveSettings(trusted, { theme: 'obsidian' });
        assert(otherSave.theme === 'obsidian', 'and saving another key still works');
        fs.writeFileSync(settingsPath, savedText);
      }
      {
        // S81: the shark's look, one of the colour family's ids, checked on save.
        const savedText = fs.readFileSync(settingsPath, 'utf8');
        for (const [value, what] of [['blend', 'a renderer look outside the colour family'], ['Orion', 'a name instead of an id'], ['', 'an empty string'], [3, 'a number'], [null, 'null'], [['dusk'], 'a list']]) {
          let err;
          try { await saveSettings(trusted, { uiSharkLook: value }); } catch (e) { err = e; }
          assert(err && /invalid-setting-value/.test(err.message) && fs.readFileSync(settingsPath, 'utf8') === savedText,
            `uiSharkLook: ${what} is refused with invalid-setting-value and nothing is written`);
        }
        const okLook = await saveSettings(trusted, { uiSharkLook: 'orion', uiSharkGlow: { hot: '#ffd1e8', deep: '#ff3fa4', strength: 100 } });
        assert(okLook.uiSharkLook === 'orion' && okLook.uiSharkGlow.hot === '#ffd1e8', 'a look on the list saves, with its glow in the same save');
        fs.writeFileSync(settingsPath, savedText);
      }

      allowReviewGit = true;
      const reviewDiff = r.record.handled.get('review-diff');
      for (const [base, dir, reason] of [
        ['-main', worktree, 'invalid-branch-name'],
        ['bad ref', worktree, 'invalid-branch-name'],
        ['@', worktree, 'invalid-branch-name'],
        ['main', outside, 'not-authorized'],
      ]) {
        const from = gitCalls.length;
        const result = await reviewDiff(trusted, { worktree: dir, base });
        assert(result?.ok === false && result.error === reason, `review-diff visibly refuses ${reason} (${base})`);
        assert(!gitCalls.slice(from).some((args) => args[2] === 'diff') && !fs.existsSync(path.join(dir, '.agent-review.diff')),
          `review-diff refusal (${base}, ${reason}) runs no diff and writes no review file`);
        if (base === '@') {
          assert(gitCalls.slice(from).some((args) => args[0] === 'check-ref-format' && args.includes('@')),
            'a name the branch rule accepts but Git refuses (@) is refused by git check-ref-format');
        }
      }
      const result = await reviewDiff(trusted, { worktree });
      assert(result?.ok === true && result.files === 1 && fs.readFileSync(diffFile, 'utf8').includes('review fixture'),
        'an authorized linked worktree gets a real diff against the default base');
      const diffArgs = gitCalls.findLast((args) => args[2] === 'diff');
      assert(diffArgs?.slice(3).join(' ') === '--no-ext-diff --no-textconv --ignore-submodules=dirty --submodule=short --end-of-options refs/heads/main --',
        'git receives the ref after the end of options, and no external diff, textconv or submodule run (#366)');
      const before = fs.readFileSync(diffFile, 'utf8');
      const missing = await reviewDiff(trusted, { worktree, base: 'missing-ref' });
      assert(missing?.ok === false && missing.error === 'git-diff-failed', 'Git failure is visible instead of an empty success');
      assert(fs.readFileSync(diffFile, 'utf8') === before, 'Git failure leaves the existing review file untouched');
      // Quit as the app does, so the session-memory profile lease releases its lock file before
      // the fixture is removed (an open lock file fails the removal on Windows with EBUSY).
      for (const fn of r.record.appHandlers.get('will-quit') || []) fn();
    } finally {
      if (localAppDataBefore === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = localAppDataBefore;
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  }

  // ---- (10) Remove never forces, and a refusal names what would be lost ----------------------
  section('(10) remove-agent runs remove-agent.ps1 without -Force and shows its plain-words refusal');
  {
    const calls = [];
    let nextResult = { error: null, stderr: '' };
    // A fixed PowerShell path stands in on every platform; the script is never started (execFile is
    // stubbed for it). Git runs for real: the old path's checks (app/agent-remove.js) read a real
    // repository in the projects folder and its real sibling worktree <repo>-sample-task.
    const powershell = process.platform === 'win32'
      ? 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' : '/usr/bin/pwsh';
    const cp = require('child_process');
    const gitBin = require('./helper-programs').path('git');
    const top10 = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bh-remove-old-')));
    const projects10 = path.join(top10, 'projects');
    const repo10 = path.join(projects10, 'repo');
    const sibling10 = path.join(projects10, 'repo-sample-task');
    const git10 = (args, cwd) => cp.execFileSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    fs.mkdirSync(repo10, { recursive: true });
    git10(['init', '-q', '-b', 'main'], repo10);
    fs.writeFileSync(path.join(repo10, '.gitignore'), '.env\n');
    git10(['add', '.gitignore'], repo10);
    git10(['commit', '-q', '-m', 'fixture'], repo10);
    git10(['worktree', 'add', '-q', '-b', 'agent/sample-task', sibling10], repo10);
    const userData10 = path.join(top10, 'userdata');
    fs.mkdirSync(userData10);
    fs.writeFileSync(path.join(userData10, 'settings.json'), JSON.stringify({ projectsRoot: projects10, selectedRepo: repo10 }));
    const r = await bootMain({}, { userDataDir: userData10, powershell, execFile(command, args, options, callback) {
      calls.push({ command, args: args.slice(), cwd: options.cwd });
      if (command !== powershell) return cp.execFile(command, args, options, callback);
      const { error, stderr } = nextResult;
      callback(error, '', stderr);
    } });
    const { handled, webContents } = r.record;
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    const remove = handled.get('remove-agent');
    const exitError = (code) => Object.assign(new Error('Command failed'), { code });
    const scriptCalls = () => calls.filter((c) => c.args.includes('-File'));

    const ok = await remove(trusted, { repo: repo10, task: 'sample-task' });
    const scriptCall = scriptCalls()[0];
    assert(ok?.ok === true, `a removal the script completes reports success (got ${JSON.stringify(ok)})`);
    assert(scriptCall && path.basename(scriptCall.args[scriptCall.args.indexOf('-File') + 1]) === 'remove-agent.ps1',
      'the handler runs scripts/remove-agent.ps1');
    assert(scriptCall && !scriptCall.args.some((a) => /^-{1,2}force$/i.test(a)), 'the handler never passes -Force');
    assert(scriptCall?.args[scriptCall.args.indexOf('-Task') + 1] === 'sample-task' && scriptCall.cwd === repo10,
      'the task and the known repository reach the script');
    assert(scriptCall?.args[scriptCall.args.indexOf('-IgnoredDigest') + 1] === require('./agent-remove').ignoredDigest([])
      && scriptCall?.args[scriptCall.args.indexOf('-IgnoredCount') + 1] === '0',
      'the script gets the digest and count of the ignored paths Mako saw (none here)');
    assert(calls.indexOf(scriptCall) > 0 && calls.slice(0, calls.indexOf(scriptCall)).some((c) => c.args.includes('status')),
      'Mako reads the folder\'s status with Git before the script runs');

    const reason = 'Not removed: the worktree has 2 uncommitted or untracked files and 1 commit not on any '
      + 'remote branch. Commit and push that work, then remove it again. Worktree: C:\\x\\repo-sample-task';
    nextResult = { error: exitError(3), stderr: 'warning: a Git warning first\r\n' + reason + '\r\n' };
    const refused = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(refused?.ok === false && refused.error === 'remove-agent refused: ' + reason,
      'exit 3 is shown as the script\'s own reason, with the counts and without the exit code');
    assert(r.record.mainErrors.includes(refused.error), 'the refusal also reaches the window');

    nextResult = { error: exitError(1), stderr: 'Could not remove the worktree.\r\n' };
    const failed = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(failed?.ok === false && failed.error === 'remove-agent refused: exit-1: Could not remove the worktree.',
      'any other failure keeps the exit code and the helper\'s words');

    nextResult = { error: exitError(3), stderr: 'no reason line\r\n' };
    const noReason = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(noReason?.ok === false && noReason.error === 'remove-agent refused: exit-3: no reason line',
      'exit 3 without the reason line is still a visible refusal');

    // Issue #616: a cut that falls inside a surrogate pair (an emoji) drops the whole character, so
    // no lone half reaches the log as U+FFFD. Each cut point below lands between the pair's halves.
    const loneHalf = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    nextResult = { error: exitError(1), stderr: 'h'.repeat(299) + '\u{1F988}tail\r\n' };
    const cutDetail = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(cutDetail?.ok === false && cutDetail.error === 'remove-agent refused: exit-1: ' + 'h'.repeat(299)
      && !loneHalf.test(cutDetail.error),
      'a helper\'s detail cut at 300 code units drops an emoji it would split (issue #616)');
    const cutReasonText = 'Not removed: ' + 'r'.repeat(386) + '\u{1F988}tail';
    nextResult = { error: exitError(3), stderr: cutReasonText + '\r\n' };
    const cutReason = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(cutReason?.ok === false && cutReason.error === 'remove-agent refused: ' + cutReasonText.slice(0, 399)
      && !loneHalf.test(cutReason.error),
      'the exit-3 reason cut at 400 code units drops an emoji it would split (issue #616)');
    nextResult = { error: exitError(1), stderr: 'h'.repeat(298) + '\u{1F988}\r\n' };
    const wholeEmoji = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(wholeEmoji?.ok === false && wholeEmoji.error.endsWith('h'.repeat(298) + '\u{1F988}'),
      'an emoji that fits whole inside the bound is kept (issue #616)');

    // Issue #405: an agent in Mako's own worktrees folder is named by its id alone; main refuses a
    // malformed request, or a repository it doesn't know, before any Git or PowerShell call.
    const before = calls.length;
    for (const [req, label] of [
      [{ repo: r.userDataDir, id: 'NOT-AN-ID' }, 'an id that is not an agent id'],
      [{ repo: r.userDataDir, id: 'abcdefgh', worktree: 'C:\\elsewhere' }, 'a request that also names a folder'],
      [{ repo: r.userDataDir, id: 'abcdefgh' }, 'a repository that is not in the projects folder'],
    ]) {
      const res = await remove(trusted, req);
      assert(res?.ok === false && /^remove-agent refused: /.test(res.error) && r.record.mainErrors.includes(res.error),
        `remove by id refuses ${label}, visibly (got ${JSON.stringify(res)})`);
    }
    assert(calls.length === before, 'and no Git or PowerShell runs for any of them');

    // The old path refuses, before the script, a repository Mako doesn't know and a file Git ignores.
    const beforeOld = calls.length;
    const unknown = await remove(trusted, { repo: r.userDataDir, task: 'sample-task' });
    assert(unknown?.ok === false && /^remove-agent refused: /.test(unknown.error) && calls.length === beforeOld,
      `the old path refuses a repository that is not in the projects folder, with no Git or PowerShell call (got ${JSON.stringify(unknown)})`);
    fs.writeFileSync(path.join(sibling10, '.env'), 'E=1\n');
    const scriptsBefore = scriptCalls().length;
    const envRefused = await remove(trusted, { repo: repo10, task: 'sample-task' });
    assert(envRefused?.ok === false && /files Git ignores that Remove would delete: \.env/.test(envRefused.error)
      && scriptCalls().length === scriptsBefore && fs.existsSync(path.join(sibling10, '.env')),
      `the old path refuses an ignored .env by name, and the script never runs (got ${JSON.stringify(envRefused)})`);
    try { git10(['worktree', 'remove', '--force', sibling10], repo10); } catch { /* removed with the folder below */ }
    // Only the projects folder goes: on Windows the booted main still holds userdata's
    // session-memory-lock.sqlite (EBUSY), so userdata is left like bootMain's own temp folders.
    fs.rmSync(projects10, { recursive: true, force: true });
  }

  process.stdout.write('\nadmission-main-startup: ' + passed + ' passed, ' + failed + ' failed\n');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  process.stderr.write('\nadmission-main-startup: harness error: ' + ((e && e.stack) || e) + '\n');
  process.exit(1);
});
