'use strict';
// Run: node app/composer/pause-link.test.js
//
// S80 part 3: Pause all and the Composer's own pause are one (pause-link.js), on the real event log and
// the real dispatch core, with a fake adapter; then the wiring main.js, preload.js and app.js give it.

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog, LOG_FILE } = require('./event-log');
const { createDispatchCore } = require('./dispatch-server');
const { lastPause, createPauseLink } = require('./pause-link');

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pause-link-'));
let cases = 0;
const T = '2026-12-28T08:30:00.000Z';

// One Mako run on `dir`: the log is read back at its start, as main does. build() makes the real core.
function run(dir, over) {
  const log = createEventLog({ dir });
  const rb = log.readBack();
  const out = { logs: [], sent: [], resumed: 0, on: true, saved: null, core: null, log, appended: [] };
  const link = createPauseLink({
    composerOn: () => out.on,
    core: () => out.core,
    readBack: () => rb,
    append: (e) => { out.appended.push(e.kind); return log.append(e); },
    savedPause: () => out.saved,
    resumed: () => { out.resumed += 1; },
    send: (s) => out.sent.push(s),
    log: (l) => out.logs.push(l),
    now: () => new Date(T),
    ...(over || {}),
  });
  out.link = link;
  out.build = () => {
    const sendPath = { send: async () => ({}), deliverQueued: async () => null, dropQueued: () => {}, isQueued: () => false, queuedPanes: () => [] };
    out.core = createDispatchCore({ unguardedAdaptersForTests: true, log, sendPath, adapters: { claude: {} },
      repos: () => ['AgentCommandCenter'], sleep: async () => {}, buildMode: () => ({}), startPaused: link.startPaused() || undefined,
      onEvent: (e) => link.onCoreEvent(e) });
    return out.core;
  };
  return out;
}
const newDir = () => path.join(tmp, `case-${++cases}`);
const kinds = (dir) => createEventLog({ dir }).readBack().records.map((r) => r.kind);

test('Blue\'s click pauses and resumes the real core, and the answer is its real state', async () => {
  const r = run(newDir());
  const core = r.build();
  assert.equal(core.isPaused(), false);
  const a = await r.link.set(true);
  assert.equal(core.isPaused(), true);
  assert.equal(a.ok, true);
  assert.equal(a.handled, true, 'the core interrupts its own lanes');
  assert.equal(a.since, core.snapshot().paused_since);
  assert.deepEqual(r.sent, [], 'his own click is already on the screen');
  const b = await r.link.set(false);
  assert.equal(core.isPaused(), false);
  assert.deepEqual([b.ok, b.paused, r.resumed], [true, false, 1]);
});

test('a pause the Composer makes reaches the window, and Blue\'s click lifts it', async () => {
  const r = run(newDir());
  const core = r.build();
  await core.handle('composer-1', 'pause_all', {});
  assert.equal(r.sent.length, 1);
  assert.deepEqual([r.sent[0].on, r.sent[0].paused, r.sent[0].since], [true, true, core.snapshot().paused_since]);
  assert.equal((await r.link.set(false)).ok, true);
  assert.equal(core.isPaused(), false);
});

test('a restart starts from the last pause in the log, and a resume ends it for the next one', async () => {
  const dir = newDir();
  const one = run(dir);
  one.build();
  await one.link.set(true);
  const two = run(dir);
  assert.equal(two.link.isPaused(), true, 'before any core exists');
  assert.equal(two.link.state().paused, true);
  assert.equal(two.build().isPaused(), true, 'and the core starts paused');
  assert.deepEqual(two.appended, [], 'the log already says so');
  await two.link.set(false);
  const three = run(dir);
  assert.equal(three.link.isPaused(), false);
  assert.equal(three.build().isPaused(), false);
});

test('Resume all before the core exists is written down, starts the held pane, and lasts', async () => {
  const dir = newDir();
  const one = run(dir);
  one.build();
  await one.link.set(true);
  const two = run(dir);
  const a = await two.link.set(false);
  assert.deepEqual([a.ok, a.handled, a.paused, two.resumed], [true, false, false, 1]);
  assert.deepEqual(kinds(dir), ['pause', 'resume']);
  assert.equal(two.build().isPaused(), false);
  assert.equal(run(dir).link.isPaused(), false);
});

test('Blue\'s saved button counts too, and is written to the log when the core starts from it', async () => {
  const dir = newDir();
  const r = run(dir);
  r.saved = '2026-12-28T07:00:00.000Z';
  assert.deepEqual([r.link.state().paused, r.link.state().since], [true, r.saved]);
  assert.equal(r.build().isPaused(), true);
  assert.deepEqual(kinds(dir), ['pause']);
});

test('a log that can\'t be read, or is damaged after its last pause or resume, starts paused and says so', () => {
  assert.equal(lastPause(null).paused, true);
  assert.match(lastPause({ state: 'unreadable', reason: 'EACCES', records: [] }).unreadable, /EACCES/);
  assert.deepEqual(lastPause({ state: 'ok', records: [], problems: [] }), { paused: false, since: null, unreadable: null });
  const dir = newDir();
  const w = createEventLog({ dir });
  w.readBack();
  w.append({ kind: 'pause', by: 'button' });
  w.append({ kind: 'resume', by: 'button' });
  fs.appendFileSync(path.join(dir, LOG_FILE), '{"kind":"pau');
  const r = run(dir);
  assert.equal(r.link.isPaused(), true);
  assert.match(r.link.state().reason, /could not read whether the Composer was paused \(line 3 of the event log is damaged\), so it started paused/);
});

test('damage before the last resume doesn\'t hold it, so one Resume all is enough', async () => {
  const dir = newDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, LOG_FILE), 'not json\n');
  const one = run(dir);
  assert.equal(one.link.isPaused(), true);
  assert.equal((await one.link.set(false)).ok, true);
  assert.equal(run(dir).link.isPaused(), false);
});

test('with the Composer off the window hears "off", nothing is written, and his click still works', async () => {
  const dir = newDir();
  const r = run(dir);
  r.on = false;
  r.saved = T;
  assert.equal(r.link.state().on, false);
  assert.equal((await r.link.set(true)).ok, true);
  assert.equal((await r.link.set(false)).ok, true);
  assert.deepEqual(r.appended, []);
  assert.equal(fs.existsSync(path.join(dir, LOG_FILE)), false);
});

test('only true or false is taken; a core that throws answers its real state', async () => {
  const r = run(newDir());
  for (const v of [undefined, null, 'true', 1, {}]) assert.equal((await r.link.set(v)).ok, false, String(v));
  r.core = { isPaused: () => true, snapshot: () => ({ paused: true, paused_since: T }), resumeAll: async () => { throw new Error('boom'); } };
  const a = await r.link.set(false);
  assert.deepEqual([a.ok, a.paused, a.problem, r.resumed], [false, true, 'boom', 0], 'still paused: the held pane stays held');
});

test('settings that can\'t be read start it paused, and Blue\'s click still works', async () => {
  const r = run(newDir(), { savedPause: () => { throw new Error('bad settings'); } });
  assert.equal(r.link.isPaused(), true);
  assert.match(r.link.state().reason, /the settings could not be read: bad settings/);
  assert.equal((await r.link.set(false)).ok, true);
  assert.equal(r.link.isPaused(), false);
});

test('settings main can\'t read at all still reach the window as paused, with the reason', () => {
  const bad = () => { throw new Error('bad settings'); };
  const s = run(newDir(), { savedPause: bad, composerOn: bad }).link.state();
  assert.deepEqual([s.on, s.paused], [true, true]);
  assert.match(s.reason, /bad settings/);
  const r = run(newDir());
  r.saved = 'yesterday';
  assert.equal(r.link.isPaused(), true, 'a saved pause that is no time counts as paused');
});

test('a pause that could not be written down or reach a lane is told to Blue, whoever paused', async () => {
  const r = run(newDir());
  const core = r.build();
  r.log.append = () => ({ ok: false, reason: 'disk full' });
  const a = await r.link.set(true);
  assert.equal(a.ok, true);
  assert.match(a.problem, /not written to the log.*disk full/);
  await r.link.set(false);
  r.sent.length = 0;
  await core.handle('c1', 'pause_all', {});
  assert.equal(r.sent.length, 2);
  assert.match(r.sent[1].problem, /disk full/);
  assert.ok(r.logs.some((l) => l.includes('its Pause all met a problem')));
});

test('a real Composer pane held at the start by the last run\'s pause starts once at Resume all', async () => {
  const { createComposerPane, COMPOSER_PANE_SETTING } = require('./composer-pane');
  const dir = newDir();
  const one = run(dir);
  one.build();
  await one.link.set(true);
  let pane = null;
  const started = [];
  const two = run(dir, { resumed: () => { pane.resumed(); } });
  pane = createComposerPane({
    readSettings: () => ({ [COMPOSER_PANE_SETTING]: true }), isPaused: () => two.link.isPaused(), log: () => {}, platform: 'linux',
    composerApp: { start: async () => ({ ok: true }), openPane: () => ({ ok: true, env: {} }), closePane: () => true, mcpConfig: () => ({ mcpServers: { 'mako-dispatch': {} } }) },
    reservePaneId: () => 'pty1', mintSessionId: () => '0f8fad5b-d9cb-469f-a165-70867728950e',
    prepare: async () => ({ nodePath: '/n', shimPath: '/s', settingsFile: '/u/s.json', roleFile: '/m/c.md', vault: '/v', cwd: '/m' }),
    startPane: async (o) => { started.push(o.paneId); return { ok: true }; },
  });
  assert.equal((await pane.start()).reason, 'paused');
  await two.link.set(false);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([started, pane.status().state], [['pty1'], 'running']);
});

test('a write that fails is said, never hidden', async () => {
  const r = run(newDir(), { append: () => ({ ok: false, reason: 'disk full' }) });
  r.saved = T;
  r.link.startPaused();
  assert.ok(r.logs.some((l) => l.includes('pause not recorded: disk full')));
});

test('a pause that Blue lifts while it still reads the lanes sends no late Esc', async () => {
  const escs = [];
  let gate;
  const held = new Promise((res) => { gate = res; });
  const log = { append: () => ({ ok: true }) };
  let asked = 0;
  let paneN = 0;
  let hold = false;
  const claude = {
    start: async () => ({ pane_id: `pane-${++paneN}`, state: 'working' }),
    status: async (id) => { if (hold && ++asked === 1) await held; return { pane_id: id, state: 'working' }; },
    interrupt: async (id) => { escs.push(id); },
  };
  const core = createDispatchCore({ unguardedAdaptersForTests: true, log, adapters: { claude },
    sendPath: { send: async () => ({}), deliverQueued: async () => null, dropQueued: () => {}, isQueued: () => false, queuedPanes: () => [] },
    repos: () => ['AgentCommandCenter'], sleep: async () => {}, onEvent: () => {}, worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(T)) });
  const plan = await core.handle('c1', 'propose_plan', { task_id: 't', title: 'T', repo: 'AgentCommandCenter', lanes: [
    { lane_id: 'l1', does: 'x', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'r', files: ['a.js'], check: 'c', tier: 1, context: 'b' }] });
  const started = await core.handle('c1', 'start_pane', { plan_id: plan.ok.plan_id, lane_id: 'l1' });
  assert.ok(started.ok, JSON.stringify(started));
  hold = true;
  const pausing = core.pauseAll('button');
  await core.resumeAll('button');
  gate();
  await pausing;
  assert.deepEqual(escs, []);
  asked = 1;
  await core.pauseAll('button');
  assert.deepEqual(escs, ['pane-1'], 'a pause nobody lifts still sends its one Esc');
  await core.handle('c1', 'pause_all', {});
  assert.deepEqual(escs, ['pane-1'], 'the Composer pausing too, while the lane still reads working, sends no second one');
  await core.resumeAll('button');
  await core.pauseAll('button');
  assert.deepEqual(escs, ['pane-1', 'pane-1'], 'the next pause sends its own');
});

test('a lane whose working status aged out still gets its one Esc; one that waits, failed or gives no state gets none', async () => {
  const { createLanePaneCalls } = require('./lane-pane-calls');
  const views = {};
  const writes = [];
  const calls = createLanePaneCalls({ writeDirect: (id, data) => { writes.push([id, data]); return { ok: true }; }, viewFor: (id) => views[id] || null });
  let n = 0;
  const claude = {
    start: async (r) => { const id = `pane-${++n}`; calls.noteLanePane(id, { model: 'opus-5.5', effort: 'high', tier: 1 }); return { pane_id: id, state: 'starting' }; },
    status: async (id) => calls.status(id),
    interrupt: async (id) => { calls.write(id, '\u001b'); },
  };
  const core = createDispatchCore({ unguardedAdaptersForTests: true, log: { append: () => ({ ok: true }) }, adapters: { claude }, lastState: calls.lastState,
    sendPath: { send: async () => ({}), deliverQueued: async () => null, dropQueued: () => {}, isQueued: () => false, queuedPanes: () => [] },
    repos: () => ['AgentCommandCenter'], sleep: async () => {}, onEvent: () => {}, worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(T)) });
  const see = (id, state, reason) => { views[id] = { paneId: id, state, reason: reason || null }; calls.stateChange(views[id]); };
  for (const [i, first, then] of [[1, 'working', 'stale'], [2, 'attention', 'stale'], [3, 'failed', null], [4, null, 'no-signal']]) {
    const plan = await core.handle(`c${i}`, 'propose_plan', { task_id: `t${i}`, title: 'T', repo: 'AgentCommandCenter', lanes: [
      { lane_id: 'l1', does: 'x', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'r', files: [`${i}.js`], check: 'c', tier: 1, context: 'b' }] });
    assert.ok(plan.ok, JSON.stringify(plan));
    const s = await core.handle(`c${i}`, 'start_pane', { plan_id: plan.ok.plan_id, lane_id: 'l1' });
    assert.ok(s.ok, JSON.stringify(s));
    if (first) see(`pane-${i}`, first);
    if (then) see(`pane-${i}`, 'unknown', then);
  }
  const problem = await core.pauseAll('button');
  assert.deepEqual(writes, [['pane-1', '\u001b']]);
  assert.match(problem, /pane-4: its state can't be read/);
  assert.ok(!/pane-[123]/.test(problem), problem);
});

test('wiring: a click reaches the core through sender-checked calls, and the pane start asks the pause', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
  const main = read('main.js');
  assert.match(main, /\nhandleTrustedIpc\('composer-pause-set', \(on\) => pauseLink\.set\(on\)\);\n/);
  assert.match(main, /\nhandleTrustedIpc\('composer-pause-state', \(\) => pauseLink\.state\(\)\);\n/);
  assert.match(main, /startPaused: \(\) => pauseLink\.startPaused\(\),/);
  assert.match(main, /pauseLink\.onCoreEvent\(event\);/);
  assert.match(main, /isPaused: \(\) => pauseLink\.isPaused\(\),/);
  assert.match(main, /resumed: \(\) => \{ composerPane\.resumed\(\); \},/);
  assert.match(main, /win\.webContents\.send\('composer-paused', state\);/);
  assert.match(main, /readBack: \(\) => composerRecovery && composerRecovery\.readBack,/);
  assert.match(main, /composerRecovery\.log\.append\(event\)/);
  assert.match(read('preload.js'), /composerPauseState: \(\) => ipcRenderer\.invoke\('composer-pause-state'\),/);
  assert.match(read('preload.js'), /onComposerPaused: \(cb\) => ipcRenderer\.on\('composer-paused',/);
  assert.match(main, /lastState: lanePaneCalls\.lastState,/);
  assert.match(main, /savedPause: \(\) => loadSettings\(\)\.uiPausedSince,/);
  assert.match(read('preload.js'), /composerPauseSet: \(on\) => ipcRenderer\.invoke\('composer-pause-set', on\),/);
  const app = read('renderer', 'app.js');
  assert.match(app, /composerPause: typeof cc\.composerPauseSet === 'function' \? \(on\) => cc\.composerPauseSet\(on\)/);
  assert.match(app, /if \(laneRequestId && pauseAll\) pauseAll\.noteComposerLane\(id\);/);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); process.stdout.write(`  ✓ ${name}\n`); passed++; }
    catch (e) { process.stderr.write(`  x FAIL ${name}\n    ${e && e.stack}\n`); failed++; }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\npause-link: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
