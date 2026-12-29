'use strict';
// S96 (PR #750, review run 1): runs main.js's own apps-pane-open handler, its refusals and its
// cleanup, with injected fakes, so a later edit that drops a release or a refusal fails here and not
// only in a source regex. Electron, node-pty and the filesystem stay out of it.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const FROM = '// Apps panes by Mako pane id, for the close path.';
const UNTIL = "ipcMain.handle('pty-reserve'";

function harness({ gesture = true, prepared = null, spawnThrows = null, closeDuringPrepare = false, releaseFails = false, profileHeld = true, lease = null } = {}) {
  const calls = { prepare: 0, release: [], errors: [], logs: [], spawn: 0 };
  const pendingPaneIds = new Set(['pty1']);
  const ptys = new Map();
  const handlers = new Map();
  const controller = {
    takeGesture: (purpose) => purpose === 'open' && gesture,
    prepare: async () => {
      calls.prepare++;
      if (closeDuringPrepare) pendingPaneIds.delete('pty1');
      return prepared || { ok: true, exe: 'C:\\claude\\claude.exe', args: ['--tools', 'ToolSearch'], cwd: 'C:\\room', labels: ['Google Drive'], version: '2.1.355' };
    },
    release: (key, opts) => {
      calls.release.push({ key, opts });
      return releaseFails ? { ok: false, error: 'Mako couldn\'t remove every file of the closed apps pane (EBUSY).' } : { ok: true, released: true };
    },
    getChoice: () => ({}),
    saveChoice: () => { calls.save = (calls.save || 0) + 1; return { ok: true }; },
  };
  const child = { onData() {}, onExit(fn) { child.exit = fn; } };
  const context = {
    handleTrustedIpc: (channel, fn) => handlers.set(channel, fn),
    appsPaneController: () => controller,
    pendingPaneIds,
    pendingPaneKills: new Set(),
    ptys,
    startedPaneIds: new Set(),
    buildPtyEnv: () => ({ TIER: '1' }),
    pty: {
      spawn: () => {
        calls.spawn++;
        if (spawnThrows) throw spawnThrows;
        return child;
      },
    },
    tlog: (line) => calls.logs.push(line),
    win: { isDestroyed: () => false, webContents: { send: (channel, line) => { if (channel === 'main-error') calls.errors.push(line); } } },
    boundedDetail: (t) => String(t || '').split(/\r?\n/)[0].slice(0, 200),
    process: { env: {} },
    sessionMemoryLease: lease || (profileHeld ? { ok: true } : { ok: false, reason: 'session-memory-profile-in-use' }),
  };
  const first = main.indexOf(FROM);
  const last = main.indexOf(UNTIL, first);
  if (first < 0 || last < first) throw new Error('main.js apps pane section not found');
  vm.runInNewContext(main.slice(first, last), context, { filename: 'main.js' });
  return { calls, context, pendingPaneIds, ptys, child, open: (id = 'pty1') => handlers.get('apps-pane-open')(id, { repo: 'C:\\p', cols: 80, rows: 24 }), save: (req) => handlers.get('apps-choice-save')(req) };
}

(async () => {
  {
    const t = harness({ gesture: false });
    const r = await t.open();
    assert(!r.ok && /your own click/.test(r.error) && t.calls.prepare === 0 && t.calls.spawn === 0,
      'no click: refused before prepare, nothing started');
    assert(!t.pendingPaneIds.has('pty1') && t.calls.errors.length === 1, 'no click: the reserved pane is dropped and main-error says why');
  }
  {
    const t = harness();
    const r = await t.open('pty9');
    assert(!r.ok && /no reserved pane/.test(r.error) && t.calls.prepare === 0, 'no reserved pane: refused before prepare');
  }
  {
    const t = harness({ prepared: { ok: false, error: 'No app is ticked for this project.' } });
    const r = await t.open();
    assert(!r.ok && r.error === 'No app is ticked for this project.' && t.calls.spawn === 0 && t.calls.release.length === 0,
      'prepare refused: its reason is passed on, nothing started (prepare cleans up itself)');
  }
  {
    const t = harness({ closeDuringPrepare: true });
    const r = await t.open();
    assert(!r.ok && /closed before it started/.test(r.error) && t.calls.spawn === 0, 'closed during prepare: refused, nothing started');
    assert(t.calls.release.length === 1 && t.calls.release[0].key === 'apps-pty1', 'closed during prepare: the prepared files are released once');
  }
  {
    const t = harness({ closeDuringPrepare: true, releaseFails: true });
    await t.open();
    assert(t.calls.errors.some((l) => /EBUSY/.test(l)), 'closed during prepare: a release that fails is said on main-error');
  }
  {
    const err = Object.assign(new Error('spawn failed'), { code: 'ENOENT' });
    const t = harness({ spawnThrows: err });
    const r = await t.open();
    assert(!r.ok && /didn't start \(ENOENT\)/.test(r.error), 'spawn throws: refused with its error code');
    assert(t.calls.release.length === 1 && t.calls.release[0].key === 'apps-pty1' && !t.ptys.has('pty1'), 'spawn throws: released once, no pane left');
  }
  {
    const t = harness();
    const r = await t.open();
    assert(r.ok && t.ptys.has('pty1') && r.apps.join() === 'Google Drive', 'opens: the pane runs and names its apps');
    t.pendingPaneIds.add('pty1');
    const again = await t.open();
    assert(!again.ok && /already running/.test(again.error) && t.calls.prepare === 1, 'opens: a second open of a running pane is refused as already running, before prepare');
    t.pendingPaneIds.delete('pty1');
    t.child.exit();
    assert(t.calls.release.some((c) => c.key === 'apps-pty1' && c.opts && c.opts.retry === true) && !t.ptys.has('pty1'),
      'exit: the apps are released (with retries, the process is gone) and the pane is removed');
  }
  {
    const t = harness();
    await t.open();
    t.context.releaseAppsPane('pty1');
    const close = t.calls.release.at(-1);
    assert(close && close.key === 'apps-pty1' && close.opts && close.opts.retry === false,
      'close: the pass before the kill releases with no blocking retries');
  }
  {
    // Queue item 9: a second Mako on the same profile (no profile lock) opens no apps pane and saves
    // no app choice, and says why in plain words; the Mako holding the lock does both.
    const t = harness({ profileHeld: false });
    const r = await t.open();
    assert(!r.ok && /Another Mako is already open on this profile/.test(r.error) && t.calls.prepare === 0 && t.calls.spawn === 0,
      'no profile lock: the apps pane is refused before prepare, nothing started');
    assert(!t.pendingPaneIds.has('pty1') && t.calls.errors.some((l) => /Another Mako/.test(l)), 'no profile lock: the reserved pane is dropped and main-error says why');
    const s = await t.save({ repo: 'C:\\p', apps: [] });
    assert(!s.ok && /Another Mako is already open on this profile/.test(s.error) && /not saved/.test(s.error) && !t.calls.save,
      'no profile lock: an app choice is refused before the controller saves anything');
    const held = harness();
    const hs = await held.save({ repo: 'C:\\p', apps: [] });
    assert(hs.ok && held.calls.save === 1, 'with the profile lock: the save reaches the controller');
  }
  {
    // Run 1's MEDIUM: a lock that failed for another reason (no other Mako) says so, with its cause,
    // never "Another Mako is already open".
    const t = harness({ lease: { ok: false, reason: 'session-memory-profile-lock-failed', cause: 'EACCES' } });
    const r = await t.open();
    assert(!r.ok && /couldn't take this profile's lock \(EACCES\)/.test(r.error) && !/Another Mako/.test(r.error) && t.calls.spawn === 0,
      'lock failed for another reason: the apps pane is refused with that reason and its cause');
    const s = await t.save({ repo: 'C:\\p', apps: [] });
    assert(!s.ok && /couldn't take this profile's lock \(EACCES\)/.test(s.error) && !/Another Mako/.test(s.error) && !t.calls.save,
      'lock failed for another reason: the save is refused with that reason');
    const n = harness({ lease: null, profileHeld: false });
    n.context.sessionMemoryLease = null;
    const nr = await n.open();
    assert(!nr.ok && /couldn't take this profile's lock, so/.test(nr.error), 'no lease at all: refused as a failed lock, not as another Mako');
    const sm = require('./session-memory.js');
    assert(sm.REASON.PROFILE_BUSY === 'session-memory-profile-in-use' && main.includes(`sessionMemoryLease?.reason === '${sm.REASON.PROFILE_BUSY}'`),
      'the busy reason main.js checks is session memory\'s own PROFILE_BUSY');
  }
  {
    // Mako start-up fix (1): while start-up still waits for the lock the old Mako holds, the apps
    // pane and a save are refused as "still waiting", never as "another Mako is open".
    const w = harness({ lease: { ok: false, reason: 'session-memory-profile-waiting' } });
    const r = await w.open();
    assert(!r.ok && /still waiting for the Mako that was just closed/.test(r.error) && !/Another Mako/.test(r.error) && w.calls.spawn === 0,
      'lock wait: the apps pane is refused as still waiting, and nothing starts');
    const s = await w.save({ repo: 'C:\\p', apps: [] });
    assert(!s.ok && /still waiting/.test(s.error) && /not saved/.test(s.error) && !w.calls.save,
      'lock wait: the save is refused as still waiting');
    const sm = require('./session-memory.js');
    assert(sm.REASON.PROFILE_WAITING === 'session-memory-profile-waiting' && main.includes(`sessionMemoryLease?.reason === '${sm.REASON.PROFILE_WAITING}'`),
      'the waiting reason main.js checks is session memory\'s own PROFILE_WAITING');
  }
  process.stdout.write(`apps-pane-open-ipc: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((error) => {
  process.stderr.write(`  ✗ FAIL: ${error && error.stack}\n`);
  failed++;
  process.stdout.write(`apps-pane-open-ipc: ${passed} passed, ${failed} failed\n`);
  process.exitCode = 1;
});
