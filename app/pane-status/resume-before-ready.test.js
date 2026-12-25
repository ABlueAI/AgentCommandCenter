'use strict';
// Run: node app/pane-status/resume-before-ready.test.js
//
// Worker F item 4b (Mako main's read of `main` 60eff540, 2026-12-25): a pane resumed before Claude
// status is ready never shows a status. At every start main makes a new pane-status controller and
// calls start(), which runs the Claude Code version probe (up to PROBE_TIMEOUT_MS, 15 s) and binds
// the pipe before it is ready. The Resume offer is on screen from the first second, and pty-start
// enrolls a pane once, at its start (app/main.js, `paneStatus.enrollPane(id)`): a pane started in
// that gap is refused (`not-ready`), carries no status environment, and never reports for its whole
// life, even after status turns on a moment later.
//
// Part 1 proves that gap with the real controller (the fault). Part 2 checks the fix: start() says
// it is starting (`in-flight`, detail `starting`) until it settles, so the renderer knows to wait,
// and settles even if a step throws. Part 3 checks the renderer side: the Resume offer's launch
// waits for that, with a time limit, and says "reopen this pane" when the limit runs out.

const crypto = require('crypto');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const controllerMod = require('./pane-status-controller');
const shimMod = require('./pane-status-runtime-shim');
const waitMod = require('../renderer/session-resume-view');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-resume-ready-'));
let seq = 0;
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
function makeController(install, resolveVersion, extra) {
  const setups = [];
  const c = controllerMod.createPaneStatusController(Object.assign({
    userDataPath: install.userData, settingsDir: install.settingsDir, settingsPath: install.settingsPath,
    installId: 'f'.repeat(32),
    // On Linux (a local run) path.join gives a relative-looking Windows path; any absolute one will do.
    cmdExe: process.platform === 'win32' ? shimMod.resolveCmdExe(process.env) : '/Windows/System32/cmd.exe',
    reporterPath: path.join(__dirname, 'pane-status-reporter.js'),
    currentRuntimePath: process.execPath,
    net, crypto,
    randomToken: () => crypto.randomBytes(32).toString('hex'),
    resolveVersion,
    resolveProcessStartTime: async () => ({ ok: true, running: false }),
    supportedVersions: ['9.9.9'],
    publishView: () => {},
    publishSetupState: (s) => setups.push(s.state + (s.detail ? `/${s.detail}` : '')),
    now: () => 1000,
    log: () => {},
  }, extra || {}));
  return { c, setups };
}
const ok999 = async () => ({ ok: true, raw: '9.9.9 (Claude Code)' });

(async () => {
  process.stdout.write('\n1. The gap: a pane started while start() is still probing never reports\n');
  {
    const install = makeInstall();
    const first = makeController(install, ok999);
    assert((await first.c.install()).ok === true, 'the first run installs status (the state after Blue pressed Set up)');
    first.c.shutdown();

    // The restart: the version probe is slow (as on a cold Windows start), so start() is pending.
    let release;
    const probeGate = new Promise((r) => { release = r; });
    const t0 = Date.now();
    const run = makeController(install, () => probeGate.then(ok999));
    const starting = run.c.start();
    const early = run.c.enrollPane('pty1');
    eq(early, { ok: false, reason: 'not-ready' }, 'a pane resumed during the probe is refused: no status environment');
    release();
    const settled = await starting;
    const gapMs = Date.now() - t0;
    eq(settled.setupState, 'ready', 'a moment later status is ready');
    assert(!run.c.registry.has('pty1'), 'but the early pane is still not enrolled: it never reports (the fault)');
    assert(run.c.enrollPane('pty2').ok === true, 'a pane started after start() settled is enrolled');
    process.stdout.write(`    (gap here: ${gapMs} ms with an instant probe; on Blue's PC it is the probe's time, up to ${require('./pane-status-version').PROBE_TIMEOUT_MS} ms)\n`);
    run.c.shutdown();
  }

  process.stdout.write('\n2. The fix in main: start() says it is starting, and always settles\n');
  {
    const install = makeInstall();
    const first = makeController(install, ok999);
    await first.c.install();
    first.c.shutdown();

    let release;
    const probeGate = new Promise((r) => { release = r; });
    const run = makeController(install, () => probeGate.then(ok999));
    const starting = run.c.start();
    eq(run.c.getSetupState().state, 'in-flight', 'while start() probes, the setup state is in-flight');
    eq(run.c.getSetupState().detail, 'starting', 'with the detail "starting", so the renderer can tell it from a setup');
    eq(run.setups[0], 'in-flight/starting', 'and the renderer is told at once');
    release();
    await starting;
    eq(run.c.getSetupState().state, 'ready', 'then it is ready');
    eq(run.setups[run.setups.length - 1], 'ready', 'and the renderer is told that too');
    run.c.shutdown();
  }
  {
    // A first start with status never set up: in-flight for an instant, then disabled, as before.
    const install = makeInstall();
    const run = makeController(install, async () => { throw new Error('must not probe without an installed descriptor'); });
    const res = await run.c.start();
    eq(res.setupState, 'disabled', 'status never set up still ends disabled');
    eq(run.setups.map((s) => s.split('/')[0]), ['in-flight', 'disabled'], 'after one in-flight notice');
    run.c.shutdown();
  }
  {
    // A step that throws must not leave the state at in-flight, or every Resume would wait its limit.
    const install = makeInstall();
    const first = makeController(install, ok999);
    await first.c.install();
    first.c.shutdown();
    // The pipe module catches its own createServer throw, so throw from a step start() itself runs:
    // the pipe name's random suffix (startTransport's cryptoModule.randomBytes).
    const throwingCrypto = Object.assign(Object.create(crypto), { randomBytes: () => { throw new Error('boom'); } });
    const run = makeController(install, ok999, { crypto: throwingCrypto });
    let threw = false, res = null;
    try { res = await run.c.start(); } catch { threw = true; }
    assert(!threw, 'start() still never rejects');
    eq({ state: run.c.getSetupState().state, detail: run.c.getSetupState().detail }, { state: 'malformed', detail: 'start-failed' },
      'a throw inside start() ends as malformed/start-failed, never left at in-flight');
    eq(res && { ok: res.ok, detail: res.detail }, { ok: false, detail: 'start-failed' }, 'and reports it as not ok, with that detail');
    eq(run.setups[run.setups.length - 1], 'malformed/start-failed', 'and the renderer is told');
    run.c.shutdown();
  }

  process.stdout.write('\n3. The fix in the renderer: the Resume launch waits, with a time limit\n');
  {
    const w = waitMod.createStatusWait({ setTimeout, clearTimeout });
    let done = false;
    const p = w.whenSettled(1000).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 20));
    assert(!done, 'before any setup state is known, a launch waits');
    w.note({ state: 'in-flight', detail: 'starting' });
    await new Promise((r) => setTimeout(r, 20));
    assert(!done, 'while status is starting, it still waits');
    w.note({ state: 'ready', detail: null });
    eq(await p, { settled: true, state: 'ready' }, 'once status is ready, the launch goes on');
    eq(await w.whenSettled(1000), { settled: true, state: 'ready' }, 'a later launch does not wait at all');
  }
  {
    const w = waitMod.createStatusWait({ setTimeout, clearTimeout });
    w.note({ state: 'in-flight', detail: 'install' });
    eq(await w.whenSettled(1000), { settled: true, state: 'in-flight' },
      'a setup Blue started himself is not waited on (only the start-up probe is)');
    w.note({ state: 'disabled', detail: 'descriptor-missing' });
    eq(await w.whenSettled(1000), { settled: true, state: 'disabled' }, 'status off: no wait');
  }
  {
    const w = waitMod.createStatusWait({ setTimeout, clearTimeout });
    w.note({ state: 'in-flight', detail: 'starting' });
    const t0 = Date.now();
    const r = await w.whenSettled(60);
    eq(r, { settled: false, state: 'in-flight' }, 'past the time limit the launch goes on, unsettled');
    assert(Date.now() - t0 < 1000, 'and it did not wait longer than its limit');
    eq(w.waiting(), false, 'once a wait ran out, nothing counts as waiting any more');
    const t1 = Date.now();
    eq(await w.whenSettled(60000), { settled: false, state: 'in-flight' }, 'a later launch does not wait the full limit again');
    assert(Date.now() - t1 < 1000, 'it goes on at once');
    const secs = String(waitMod.WAIT_LIMIT_MS / 1000);
    assert(waitMod.TIMED_OUT_LOG.includes(`after ${secs} s`) && waitMod.WAITING_LOG.includes(`at most ${secs} s`),
      'both log lines name the real limit');
    assert(require('../renderer/pane-status-badge').describeSetup({ state: 'in-flight', detail: 'starting' }).title.includes(`at most ${secs} seconds`),
      'and so does the tooltip');
    assert(/reopen this pane/i.test(waitMod.TIMED_OUT_LOG), `the log line says "reopen this pane" (${waitMod.TIMED_OUT_LOG.trim()})`);
    assert(waitMod.WAIT_LIMIT_MS > 15000, `the limit (${waitMod.WAIT_LIMIT_MS} ms) is longer than the version probe's own 15 s limit`);
  }

  {
    const badge = require('../renderer/pane-status-badge');
    const d = badge.describeSetup({ state: 'in-flight', detail: 'starting' });
    eq(d.label, 'Claude status: working…', 'the toolbar shows "working…" during the start-up check');
    assert(/checking Claude status at start-up/.test(d.title) && !/setup or removal/i.test(d.title),
      `its tooltip says it is the start-up check, not a setup (${d.title})`);
    eq(d.action, null, 'and offers no button meanwhile');
    const failedTitle = badge.describeSetup({ state: 'malformed', detail: 'start-failed' }).title;
    assert(/could not finish checking Claude status at start-up/.test(failedTitle) && !/could not be read/.test(failedTitle),
      'a failed start-up check has its own tooltip, not the unreadable-file one');
    eq(d.detail, 'starting', 'describeSetup keeps the detail: the first read at start-up is all the renderer gets');
    // End to end through what refresh() returns: main's in-flight push is sent before the window exists.
    const w = waitMod.createStatusWait({ setTimeout, clearTimeout });
    w.note(badge.describeSetup({ state: 'in-flight', detail: 'starting' }));
    eq(w.waiting(), true, 'a first read of in-flight/starting makes a launch wait');
    const p = w.whenSettled(1000);
    w.note(badge.describeSetup({ state: 'ready' }));
    eq(await p, { settled: true, state: 'ready' }, 'and a later ready push releases it');
    eq(badge.describeSetup({ state: 'in-flight', detail: 'install' }).title, 'A setup or removal is in progress. (install)',
      'a setup Blue started keeps its old tooltip');
  }

  process.stdout.write('\n4. Wiring\n');
  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
    const code = app.split(/\r?\n/).filter((l) => l.trim().indexOf('//') !== 0).join('\n');
    const launchAt = code.indexOf('async function launch(row, resume)');
    const endAt = launchAt === -1 ? -1 : code.indexOf('const resumeView', launchAt);
    assert(launchAt !== -1 && endAt !== -1, 'launch() and its end marker are found in app.js');
    const body = endAt === -1 ? '' : code.slice(launchAt, endAt);
    assert(body.indexOf('refuseStart') !== -1, 'launch() has its Pause all check');
    assert(/!waited\.settled\)\s*appendLog\(window\.ccSessionResumeView\.TIMED_OUT_LOG\)/.test(body), 'a wait that ran out logs "Reopen this pane"');
    assert(/statusWait\.waiting\(\)\)\s*appendLog\(window\.ccSessionResumeView\.WAITING_LOG\)/.test(body), 'a launch that waits says so in Logs first');
    assert(/await\s+statusWait\.whenSettled\(/.test(body), 'the Resume offer\'s launch awaits statusWait.whenSettled');
    assert(body.indexOf('statusWait.whenSettled') < body.indexOf('openInAppTerminal('), 'before it opens the pane');
    assert(body.indexOf('refuseStart') < body.indexOf('statusWait.whenSettled'), 'after the Pause all check');
    assert(/onSetupState\(\(setup\)\s*=>\s*\{[^}]*statusWait\.note\(setup\)/.test(code), 'every pushed setup state is noted');
    assert(/statusWait\.note\(/.test(code.slice(code.indexOf('paneStatusSetup.refresh()'))), 'and the first read at start-up too');
  }

  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  process.stdout.write(`\nresume-before-ready: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  process.stderr.write(`  ✗ FAIL: the test threw: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
