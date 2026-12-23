'use strict';
// Run: node app/pane-status/control-room-restart.test.js
//
// S19's "Every pane's status is correct after a restart" (docs/PLAN-1.1.md, S19's "Done when";
// docs/CONTROL-ROOM.md, "What the automatic tests don't cover").
//
// A restart is a new main process: a new pane-status controller on the SAME user-data folder and
// the SAME Claude settings file, and a new renderer with a fresh Needs you strip and taskbar badge.
// Panes come back only through the Resume offer (app/session-resume.js), and a resumed pane is
// enrolled again. This test runs that with the real controller, the real recovery and the real
// registry, and feeds what the restarted controller publishes into the real strip and taskbar badge.
//
// It proves, for both a clean quit and a crash (the first run never shut down, so its registry and
// its pipe are still alive when the second run starts):
//   - the restarted controller comes back ready, with nothing enrolled;
//   - a resumed pane starts as `unknown`/`no-signal`, never with the state it had before the
//     restart (not `attention`, `working` or `failed`), and never as `stale`, which the strip and
//     the badge would treat as "keep the last state";
//   - a token minted before the restart, sent through the restarted run's real pipe, is refused,
//     so a hook from the old run can't set a status;
//   - the resumed pane's own hooks, sent through that pipe as the reporter sends them, move it as
//     usual (SessionStart -> idle, Notification -> attention), and the strip and the taskbar badge
//     follow the views the controller publishes.
//
// shutdown() writes nothing to disk, so the two scenarios leave the same files behind; a crash in
// the middle of a settings write (a lock, journal or half-written descriptor left behind) is
// pane-status-recovery.test.js's and pane-status-txn.test.js's job, not this test's.
//
// Not covered: a real Claude Code process resumed with `claude --resume`, and the Resume offer's
// window itself (app/session-resume.test.js and app/renderer/launch-dialogs.test.js cover those
// paths without a live Claude pane).

const crypto = require('crypto');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const controllerMod = require('./pane-status-controller');
const freshness = require('./pane-status-freshness');
const protocol = require('./pane-status-protocol');
const shimMod = require('./pane-status-runtime-shim');
const { createNeedsYouTaskbar } = require('../needs-you-taskbar');
const { createNeedsYouStrip } = require('../renderer/needs-you-strip');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-restart-'));
let seq = 0;

// One install: the folders that survive a restart.
function makeInstall() {
  const dir = path.join(root, 'i' + (seq++));
  const userData = path.join(dir, 'userData');
  const settingsDir = path.join(dir, 'claude');
  const settingsPath = path.join(settingsDir, 'settings.json');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(settingsPath, '{}\n');
  return { userData, settingsDir, settingsPath };
}

// One run of main on that install: a new controller, as main.js makes at every start.
function startRun(install) {
  const views = [];
  let clock = 1000;
  const c = controllerMod.createPaneStatusController({
    userDataPath: install.userData, settingsDir: install.settingsDir, settingsPath: install.settingsPath,
    installId: 'e'.repeat(32),
    cmdExe: shimMod.resolveCmdExe(process.env),
    reporterPath: path.join(__dirname, 'pane-status-reporter.js'),
    currentRuntimePath: process.execPath,
    net, crypto,
    randomToken: () => crypto.randomBytes(32).toString('hex'),
    resolveVersion: async () => ({ ok: true, raw: '9.9.9 (Claude Code)' }),
    // Only clearStaleLock reads this; start() never does.
    resolveProcessStartTime: async () => ({ ok: true, running: false }),
    supportedVersions: ['9.9.9'],
    publishView: (v) => views.push(v),
    publishSetupState: () => {},
    now: () => clock,
    log: () => {},
  });
  return { c, views, tick: (ms) => { clock += ms; } };
}

// Send one hook message the way the reporter does: one connection, one framed line.
function send(pipeName, payload) {
  return new Promise((resolve) => {
    const sock = net.createConnection(pipeName, () => sock.end(payload, () => resolve(true)));
    sock.on('error', () => resolve(false));
  });
}
const settle = (ms) => new Promise((r) => setTimeout(r, ms || 250));

// A minimal DOM, enough for the strip (as app/renderer/needs-you-strip.test.js uses).
class Node {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; this.hidden = false; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
}

// A new renderer and a new main-side taskbar badge, as after a restart; both fed every view.
function freshWatchers() {
  const host = new Node('div');
  const strip = createNeedsYouStrip({ doc: { createElement: (t) => new Node(t) }, host, onFocus: () => true, now: () => 0 });
  const overlays = [];
  const win = { isDestroyed: () => false, setOverlayIcon: (icon, text) => overlays.push(icon ? text : '') };
  const taskbar = createNeedsYouTaskbar({ platform: 'win32', getWindow: () => win, nativeImage: { createFromDataURL: () => ({}) }, log: () => {} });
  return { host, strip, taskbar, overlays, observe(view) { strip.update(view); taskbar.observe(view); } };
}

async function scenario(name, { cleanQuit }) {
  process.stdout.write(`\n${name}\n`);
  const install = makeInstall();
  let before = null, after = null;
  try {
    // ---- the run before the restart: three panes in three states
    before = startRun(install);
    const installed = await before.c.install();
    assert(installed.ok === true && before.c.getSetupState().state === 'ready', 'the first run installs and is ready');
    const oldTokens = {};
    for (const id of ['pty1', 'pty2', 'pty3']) {
      const e = before.c.enrollPane(id);
      assert(e.ok === true, `the first run enrolls ${id}`);
      oldTokens[id] = e.env.BLUE_HELM_PANE_STATUS_PANE_REF;
    }
    before.c.registry.applyMessage({ e: 'Notification', t: oldTokens.pty1 });
    before.c.registry.applyMessage({ e: 'UserPromptSubmit', t: oldTokens.pty2 });
    before.c.registry.applyMessage({ e: 'StopFailure', t: oldTokens.pty3 });
    eq(['pty1', 'pty2', 'pty3'].map((id) => before.c.registry.viewFor(id).state), ['attention', 'working', 'failed'],
      'before the restart: pty1 needs you, pty2 is working, pty3 failed');
    if (cleanQuit) before.c.shutdown();

    // ---- the restart: a new controller on the same folders
    after = startRun(install);
    const started = await after.c.start();
    eq([started.ok, after.c.getSetupState().state], [true, 'ready'], 'the restarted run reconciles to ready on its own');
    const pipeName = after.c.pipeName();
    assert(pipeName !== null && pipeName !== before.c.pipeName(), 'and listens on its own new pipe');
    eq(after.c.registry.size(), 0, 'nothing is enrolled before a pane is resumed');
    eq(after.views, [], 'and no pane view is published before a pane is resumed');

    const w = freshWatchers();

    // ---- hooks from the run before reach the new pipe: refused
    for (const id of Object.keys(oldTokens)) {
      assert(await send(pipeName, protocol.encodeMessage('Notification', oldTokens[id])), `the old ${id} hook reaches the new pipe`);
    }
    await settle();
    eq(after.views, [], 'and every old token is refused: no view is published');

    // ---- the panes are resumed with the same ids (main counts from pty1 again, app/main.js)
    const tokens = {};
    for (const id of ['pty1', 'pty2', 'pty3']) {
      const e = after.c.enrollPane(id);
      assert(e.ok === true, `${id} is resumed and enrolled again`);
      tokens[id] = e.env.BLUE_HELM_PANE_STATUS_PANE_REF;
      assert(tokens[id] !== oldTokens[id], `${id} gets a new token`);
    }
    for (const v of after.views) w.observe(v);
    eq(after.views.map((v) => [v.paneId, v.state, v.reason]),
      [['pty1', 'unknown', freshness.UNKNOWN_REASON.NO_SIGNAL], ['pty2', 'unknown', freshness.UNKNOWN_REASON.NO_SIGNAL], ['pty3', 'unknown', freshness.UNKNOWN_REASON.NO_SIGNAL]],
      'each resumed pane starts as unknown/no-signal, not the state it had before the restart');
    eq(w.strip.waiting(), [], 'the Needs you strip is empty: pty1 does not come back as waiting');
    eq(w.taskbar.waiting(), 0, 'the taskbar badge counts no waiting pane');

    // ---- time passes before Claude Code reports: still no-signal, never stale
    after.tick(freshness.MAX_NONTERMINAL_STALE_MS + 1);
    eq(['pty1', 'pty2', 'pty3'].map((id) => after.c.registry.viewFor(id).reason), ['no-signal', 'no-signal', 'no-signal'],
      'past the 2-minute staleness bound a resumed pane is still no-signal, never stale (which the strip and badge read as "keep the last state")');

    // ---- an old token still can't move a resumed pane
    after.views.length = 0;
    await send(pipeName, protocol.encodeMessage('Notification', oldTokens.pty1));
    await settle();
    eq(after.views, [], 'a hook with pty1\'s old token is refused after pty1 is resumed');
    eq(after.c.registry.viewFor('pty1').state, 'unknown', 'and pty1 stays unknown');

    // ---- the resumed panes' own hooks, through the pipe, drive them and the watchers
    for (const id of ['pty1', 'pty2', 'pty3']) await send(pipeName, protocol.encodeMessage('SessionStart', tokens[id]));
    await settle();
    eq(after.views.map((v) => [v.paneId, v.state]).sort(), [['pty1', 'idle'], ['pty2', 'idle'], ['pty3', 'idle']],
      'SessionStart from each resumed Claude session is published as idle');
    after.views.length = 0;
    await send(pipeName, protocol.encodeMessage('Notification', tokens.pty2));
    await settle();
    eq(after.views.map((v) => [v.paneId, v.state]), [['pty2', 'attention']], 'a question in the resumed pty2 is published as attention');
    for (const v of after.views) w.observe(v);
    eq(w.strip.waiting(), ['pty2'], 'the strip shows pty2 only');
    eq([w.taskbar.waiting(), w.overlays[w.overlays.length - 1]], [1, '1 pane needs you'], 'the taskbar badge shows one waiting pane');
  } finally {
    // shutdown() is safe to call twice; it closes each run's pipe so a failure can't hang the suite.
    if (after) after.c.shutdown();
    if (before) before.c.shutdown();
  }
}

(async () => {
  await scenario('after a clean quit and a restart', { cleanQuit: true });
  await scenario('after a crash (no shutdown) and a restart', { cleanQuit: false });
})().then(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (err) { process.stderr.write(`  (could not remove ${root}: ${err.message})\n`); }
  process.stdout.write(`\ncontrol-room-restart: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
}, (err) => {
  process.stderr.write(`  ✗ FAIL: the test threw: ${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
