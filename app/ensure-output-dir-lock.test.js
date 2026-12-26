'use strict';
// Run: node app/ensure-output-dir-lock.test.js
//
// WO-7 PART A — SERIALISATION AND DEADLOCK-FREEDOM, against the REAL `ensure-output-dir` handler.
//
// The WO-7 reviewer's verdict asked for exactly this and it was never written: "fire N parallel
// ensure-output-dir calls, assert all N trust entries survive AND all N promises settle". A manual
// click-through cannot show a lost update; only concurrent execution can.
//
// The other half of that verdict — that a stuck lock would "silently hang every future sandbox
// launch for every fenced role, app-wide, with no crash to point at" — is exercised here by forcing
// a mid-critical-section failure and then proving the NEXT call still acquires. That is the
// `finally { release() }` guarantee, measured rather than reasoned about.
//
// SAFETY: `USERPROFILE` is redirected to a disposable fixture, so the real `~/.claude.json` is never
// read, written, renamed, or permission-modified. No Electron process, no PTY, no provider call.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { pathToFileURL } = require('url');

let passed = 0, failed = 0, outstanding = [];
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }

function makeFixtureRoot() {
  for (const base of [path.parse(__dirname).root, os.tmpdir()]) {
    try { return fs.mkdtempSync(path.join(base, 'bh-wo7-lock-')); } catch (e) { /* next */ }
  }
  throw new Error('no writable fixture root');
}
const FIX = makeFixtureRoot();
const USER_DATA = path.join(FIX, 'userData');
const HOME = path.join(FIX, 'home');
const PROJECTS = path.join(FIX, 'projects');
fs.mkdirSync(USER_DATA, { recursive: true });
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(PROJECTS, { recursive: true });
fs.writeFileSync(path.join(USER_DATA, 'settings.json'), JSON.stringify({ projectsRoot: PROJECTS, selectedRepo: '' }));
const CLAUDE_JSON = path.join(HOME, '.claude.json');

const record = { handled: new Map(), on: new Map() };
function electronStub() {
  const mainFrame = { url: pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString() };
  const wc = { mainFrame, on() {}, send(ch, line) { (record.sent ??= []).push(String(line)); }, setWindowOpenHandler() {}, openDevTools() {}, session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } };
  record.event = { sender: wc, senderFrame: wc.mainFrame };
  const w = new Proxy({ webContents: wc, isDestroyed: () => false }, { get(t, k) { return k in t ? t[k] : () => {}; } });
  class BrowserWindow { constructor() { return w; } static getAllWindows() { return []; } }
  return {
    app: { whenReady: () => Promise.resolve(), getPath: (n) => (n === 'userData' ? USER_DATA : HOME), setAppUserModelId() {}, on() {}, quit() {}, requestSingleInstanceLock() { throw new Error('no'); } },
    BrowserWindow,
    ipcMain: { handle(ch, fn) { record.handled.set(ch, fn); }, on(ch, fn) { record.on.set(ch, fn); } },
    shell: { openExternal: async () => {}, openPath: async () => {} },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => Buffer.from(b).toString() },
    clipboard: { readText: () => '', writeText: () => {} },
  };
}
const realLoad = Module._load;
const prevUser = process.env.USERPROFILE;
process.env.USERPROFILE = HOME;
Module._load = function (request) {
  if (request === 'electron') return electronStub();
  if (request === '@lydell/node-pty') return { spawn() { throw new Error('no PTY in this suite'); } };
  return realLoad.apply(this, arguments);
};

const readTrust = () => {
  try { return JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8')).projects || {}; }
  catch (e) { return {}; }
};

(async () => {
  require(path.join(__dirname, 'main.js'));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  Module._load = realLoad;
  const ensure = record.handled.get('ensure-output-dir');

  section('PRECONDITIONS');
  assert(typeof ensure === 'function', 'the real ensure-output-dir handler is registered');
  assert(!fs.existsSync(CLAUDE_JSON), 'the fixture starts with no .claude.json');

  section('SERIALISATION — N concurrent calls, no lost update');
  {
    const N = 20;
    const results = await Promise.all(
      Array.from({ length: N }, () => ensure(record.event, { role: 'web-scout' }))
    );
    assert(results.length === N, 'all ' + N + ' promises settled');
    assert(results.every((r) => r && r.ok === true), 'every call reported ok');
    const dirs = new Set(results.map((r) => r.dir));
    assert(dirs.size === N, 'every call produced a distinct sandbox directory');
    const trust = readTrust();
    const keys = results.map((r) => r.dir.replace(/\\/g, '/'));
    const surviving = keys.filter((k) => Object.prototype.hasOwnProperty.call(trust, k));
    assert(surviving.length === N,
      'ALL ' + N + ' trust entries survived (' + surviving.length + '/' + N + ') — no lost update');
    assert(keys.every((k) => trust[k] && trust[k].hasTrustDialogAccepted === true),
      'and each surviving entry is the fully-formed pre-trust record');
  }

  section("CLAUDE CODE WRITES ~/.claude.json WHILE MAKO WRITES IT (audit of main 60eff540, 2026-12-25)");
  {
    // Stand in for Claude Code: the moment Mako creates its temporary copy, write the real file.
    const TMP_RE = /\.claude\.json\.\d+\.[0-9a-z]+\.tmp$/;
    const realOpen = fs.openSync, realWrite = fs.writeFileSync;
    let writesLeft = 0, writesDone = 0;
    const claudeCodeWrites = (p) => {
      if (writesLeft > 0 && TMP_RE.test(String(p))) {
        writesLeft--; writesDone++;
        const data = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
        data.claudeCodeWrote = writesDone;
        realWrite.call(fs, CLAUDE_JSON, JSON.stringify(data), 'utf8');
      }
    };
    fs.openSync = function (p) { claudeCodeWrites(p); return realOpen.apply(fs, arguments); };
    fs.writeFileSync = function (p) { claudeCodeWrites(p); return realWrite.apply(fs, arguments); };
    try {
      writesLeft = 1;
      const r = await ensure(record.event, { role: 'web-scout' });
      const data = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
      assert(r && r.ok === true && writesDone === 1, 'one write by Claude Code mid-cycle: the sandbox is still made');
      assert(data.claudeCodeWrote === 1, "Claude Code's change is kept, not overwritten by Mako's stale copy");
      assert(data.projects && data.projects[r.dir.replace(/\\/g, '/')] && data.projects[r.dir.replace(/\\/g, '/')].hasTrustDialogAccepted === true,
        "and Mako's trust entry is there too");

      writesLeft = 100; writesDone = 0;
      const sentBefore = (record.sent || []).length;
      const outputsBefore = fs.readdirSync(path.join(PROJECTS, '.command-center', 'outputs')).length;
      const r2 = await ensure(record.event, { role: 'web-scout' });
      const after = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf8'));
      assert(r2 && r2.ok === false && r2.error === 'sandbox-trust-file-kept-changing', 'a file that keeps changing refuses the sandbox with its own reason');
      assert(after.claudeCodeWrote === writesDone && writesDone === 3, "the file is left as Claude Code last wrote it, after 3 tries");
      assert((record.sent || []).slice(sentBefore).some((l) => /sandbox-trust-file-kept-changing \(3 tries\)/.test(l)), 'the Logs line names the reason and the tries');
      assert(fs.readdirSync(path.join(PROJECTS, '.command-center', 'outputs')).length === outputsBefore, 'the refused sandbox folder is removed');
      assert(fs.readdirSync(HOME).filter((f) => f.endsWith('.tmp')).length === 0, 'no temporary copy is left');
    } finally {
      fs.openSync = realOpen; fs.writeFileSync = realWrite; writesLeft = 0;
    }
  }

  section('DEADLOCK-FREEDOM — a failure inside the critical section still releases the lock');
  {
    // Corrupt content makes JSON.parse throw INSIDE the lock: the exact path whose unreleased lock
    // would silently hang every future sandbox launch app-wide.
    const good = fs.readFileSync(CLAUDE_JSON, 'utf8');
    fs.writeFileSync(CLAUDE_JSON, '{ this is not json', 'utf8');
    const during = await ensure(record.event, { role: 'web-scout' });
    assert(during?.error === 'sandbox-trust-file-unparseable', 'a corrupt trust file visibly refuses the sandbox with its own reason');
    fs.writeFileSync(CLAUDE_JSON, good, 'utf8');

    const after = await Promise.race([
      ensure(record.event, { role: 'web-scout' }),
      new Promise((r) => setTimeout(() => r({ ok: false, timedOut: true }), 5000)),
    ]);
    assert(after && after.ok === true && !after.timedOut,
      'the NEXT call still ACQUIRES the lock — finally { release() } fired on the throw path');
    const trust = readTrust();
    assert(Object.prototype.hasOwnProperty.call(trust, after.dir.replace(/\\/g, '/')),
      'and its trust entry was written, proving the critical section really ran again');
  }
  {
    // A rename failure is the other documented throw path: renaming onto a DIRECTORY fails.
    const good = fs.readFileSync(CLAUDE_JSON, 'utf8');
    fs.rmSync(CLAUDE_JSON, { force: true });
    fs.mkdirSync(CLAUDE_JSON, { recursive: true });
    const outputs = path.join(PROJECTS, '.command-center', 'outputs');
    const foldersBefore = fs.readdirSync(outputs).length;
    const sentBefore = (record.sent || []).length;
    const during = await ensure(record.event, { role: 'web-scout' });
    assert(during?.error === 'sandbox-trust-write-failed', 'an unwritable trust file visibly refuses the sandbox');
    assert((record.sent || []).slice(sentBefore).some((l) => /sandbox-trust-write-failed \(E[A-Z]+\)/.test(l)),
      'and the Logs tab line carries the error code');
    assert(fs.readdirSync(outputs).length === foldersBefore && !fs.readdirSync(HOME).some((n) => n.endsWith('.tmp')),
      'the refused sandbox folder and its temporary trust file are removed');
    fs.rmSync(CLAUDE_JSON, { recursive: true, force: true });
    fs.writeFileSync(CLAUDE_JSON, good, 'utf8');
    const after = await Promise.race([
      ensure(record.event, { role: 'web-scout' }),
      new Promise((r) => setTimeout(() => r({ ok: false, timedOut: true }), 5000)),
    ]);
    assert(after && after.ok === true && !after.timedOut, 'and the lock is still free afterwards');
  }

  section('SANDBOX ROOT — a control folder that is not a plain directory refuses with its own reason');
  {
    const outputs = path.join(PROJECTS, '.command-center', 'outputs');
    const saved = outputs + '-saved';
    fs.renameSync(outputs, saved);
    fs.writeFileSync(outputs, 'not a folder');
    try {
      const res = await ensure(record.event, { role: 'web-scout' });
      assert(res?.ok === false && res.error === 'invalid-outputs-root', 'an outputs path that is a file refuses as invalid-outputs-root');
    } finally {
      fs.rmSync(outputs, { force: true });
      fs.renameSync(saved, outputs);
    }
    const blockedRoot = path.join(FIX, 'blocked-root');
    fs.writeFileSync(blockedRoot, 'a file where the projects folder should be');
    const settingsFile = path.join(USER_DATA, 'settings.json');
    const settingsBefore = fs.readFileSync(settingsFile, 'utf8');
    fs.writeFileSync(settingsFile, JSON.stringify({ projectsRoot: blockedRoot, selectedRepo: '' }));
    const sentBefore = (record.sent || []).length;
    try {
      const res = await ensure(record.event, { role: 'web-scout' });
      assert(res?.ok === false && res.error === 'sandbox-create-failed'
        && (record.sent || []).slice(sentBefore).some((l) => /sandbox-create-failed \(E[A-Z]+\)/.test(l)),
      'a sandbox that cannot be created refuses with the error code in the Logs tab');
    } finally {
      fs.writeFileSync(settingsFile, settingsBefore);
      fs.rmSync(blockedRoot, { force: true });
    }
  }

  section('UNSUPPORTED DRIVE — native resolution reports a network share');
  {
    const outputs = path.join(PROJECTS, '.command-center', 'outputs');
    const before = fs.readdirSync(outputs);
    const trustBefore = fs.readFileSync(CLAUDE_JSON, 'utf8');
    const logsBefore = (record.sent || []).length;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    const realpath = fs.realpathSync.native;
    let result;
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
      fs.realpathSync.native = (dir) => dir === outputs ? '\\\\fixture-server\\share\\outputs' : realpath(dir);
      result = ensure(record.event, { role: 'web-scout' });
    } finally {
      fs.realpathSync.native = realpath;
      Object.defineProperty(process, 'platform', platform);
    }
    assert((await result)?.error === 'sandbox-unsupported-drive', 'the launcher refuses before preparing the sandbox');
    assert(JSON.stringify(fs.readdirSync(outputs)) === JSON.stringify(before)
      && fs.readFileSync(CLAUDE_JSON, 'utf8') === trustBefore, 'no sandbox or trust entry is created on refusal');
    assert((record.sent || []).slice(logsBefore).some((line) => line.includes('Output sandbox refused: sandbox-unsupported-drive'))
      && !(record.sent || []).slice(logsBefore).some((line) => line.includes('fixture-server')),
    'Logs names the refusal without including the share');
  }

  section('READ-ONLY / PERMISSION PATH — disposable fixture only, never real user configuration');
  {
    // Attempted against a fixture file with icacls. If this machine will not actually produce a
    // denial for the owning user, the evidence is RETAINED AS OUTSTANDING rather than claimed.
    const { execFileSync } = require('child_process');
    const who = (process.env.USERDOMAIN || '') + '\\' + (process.env.USERNAME || '');
    const acl = (args) => execFileSync('icacls', [CLAUDE_JSON, ...args], { stdio: ['ignore', 'ignore', 'ignore'] });
    let denied = false;
    let setDeny = false;
    try {
      acl(['/deny', who + ':(W)']);
      setDeny = true;
      try { fs.closeSync(fs.openSync(CLAUDE_JSON, 'a')); }
      catch { denied = true; }
    } catch { /* icacls unavailable */ }

    let result;
    try {
      if (denied) result = await ensure(record.event, { role: 'web-scout' });
    } finally {
      if (setDeny) acl(['/remove:d', who]);
    }
    if (denied) {
      assert(result?.ok === true || result?.error === 'sandbox-trust-write-failed',
        'the atomic replacement either succeeds or returns a visible refusal');
      const after = await Promise.race([
        ensure(record.event, { role: 'web-scout' }),
        new Promise((res) => setTimeout(() => res({ ok: false, timedOut: true }), 5000)),
      ]);
      assert(after && after.ok === true && !after.timedOut, 'and the lock is released after the denial');
    } else {
      outstanding.push('WO-7 read-only/EACCES path: this machine did not produce a write denial for '
        + 'the owning user via icacls on a fixture file, so the permission-failure path is NOT proven. '
        + 'Retained as OUTSTANDING; WO-7 is not claimed complete on this axis.');
      process.stdout.write('  ! OUTSTANDING: fixture write-denial not reproducible on this machine\n');
    }

  }

  process.env.USERPROFILE = prevUser;
  try { fs.rmSync(FIX, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  if (outstanding.length) {
    process.stdout.write('\nOUTSTANDING EVIDENCE (not a pass, not a failure):\n');
    for (const o of outstanding) process.stdout.write('  - ' + o + '\n');
  }
  process.stdout.write('\nensure-output-dir-lock: ' + passed + ' passed, ' + failed + ' failed\n');
  process.exit(failed ? 1 : 0);
})();
