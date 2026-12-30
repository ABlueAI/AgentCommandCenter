'use strict';
// Run: node app/composer/restart-card.test.js
//
// S80 (docs/COMPOSER-V1.md "V5"): main's side of the "this was running when Mako stopped" card, on a real
// event log read back by the real start-up code, with the real recovery-actions.js. The dispatch core is a
// stand-in here; a restart through the real core is in recovery-actions.test.js.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { composerStartup, COMPOSER_DIR } = require('./startup');
const { createRestartCard } = require('./restart-card');
const { readCard } = require('../renderer/brain-restart-card');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed++; console.error(`  x FAIL: ${name}`); console.error(e); }
}
const FENCED = new Set(['web-scout']);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-restart-card-'));
let n = 0;
const SID = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const startup = (dir) => composerStartup({ userDataDir: dir, leaseOk: true, fencedRoles: FENCED });
const intent = (lane, tier, extra = {}) => ({ kind: 'intent', action: 'start', task_id: 'login', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier, repo: 'shop', session_id: SID(tier), files: [`${lane}.js`], ...extra });
const state = (lane, pane, to, extra = {}) => ({ kind: 'state', task_id: 'login', lane_id: lane, pane_id: pane, to, ...extra });

// One run wrote `records` and stopped; the next one reads them.
function rig(records, o = {}) {
  const dir = path.join(root, `case-${++n}`);
  const one = startup(dir);
  for (const r of records) { const a = one.log.append(r); assert.equal(a.ok, true, a.reason); }
  if (o.torn) fs.appendFileSync(path.join(dir, COMPOSER_DIR, 'event-log.jsonl'), '{"v":1,"broken\n');
  const st = startup(dir);
  const r = { dir, st, calls: [], lines: [], on: true, refuse: null, caller: 'composer-1', paused: false };
  r.core = { isPaused: () => r.paused, snapshot: () => ({ panes: [] }), betweenStarts: async (fn) => fn(),
    restartRecovered: async (x) => { r.calls.push(x); if (r.refuse) throw r.refuse; return { pane_id: 'pty9', plan_id: 'restart-1' }; } };
  r.card = createRestartCard({ enabled: () => r.on, recovery: () => st, core: () => r.core, callerId: () => r.caller, fencedRoles: FENCED, phraseCheck: () => true, report: (l) => r.lines.push(l), ...o.deps });
  return r;
}
const THREE = () => [intent('build', 1), state('build', 'pty1', 'working'), intent('tests', 2), state('tests', 'pty2', 'needs_you', { reason: 'PRIVATE question words' }), intent('deploy', 3)];

(async () => {
  await test('the window gets each worker, what it was doing and what a restart needs, and nothing else', () => {
    const r = rig(THREE());
    const got = r.card.read();
    assert.equal(got.show, true);
    assert.deepEqual(got.tasks.map((t) => [t.lane_id, t.last_seen, t.restart.ready || t.restart.code]), [['build', 'working', true], ['tests', 'waited_on_you', 'tier_needs_start'], ['deploy', 'not_started', 'tier_needs_phrase']]);
    const text = JSON.stringify(got);
    for (const secret of ['PRIVATE', '0000-4000', 'build.js']) assert.ok(!text.includes(secret), `${secret} stays in main`);
    const drawn = readCard(got);
    assert.equal(drawn.ok, true);
    assert.deepEqual([drawn.bad, drawn.tasks.map((t) => [t.can, t.start, t.phrase])], [0, [[true, false, false], [true, true, false], [true, false, true]]], 'the card reads main\'s answer');
  });
  await test('a worker whose last try had failed is named as that', () => {
    const r = rig([intent('build', 1), state('build', 'pty1', 'working'), { kind: 'receipt', pane_id: 'pty1', receipt_state: 'none', counted_failed: true }]);
    assert.equal(r.card.read().tasks[0].last_seen, 'failed');
  });
  await test('Restart and Drop act on the row, and it leaves the card', async () => {
    const r = rig(THREE());
    assert.deepEqual(await r.card.restart({ task_id: 'login', lane_id: 'build' }), { ok: true });
    assert.equal(r.calls[0].auto, false);
    assert.deepEqual(r.calls[0].row.files, ['build.js'], 'held to its own files');
    assert.equal((await r.card.restart({ task_id: 'login', lane_id: 'tests' })).ok, true, 'the core judges the missing "start" itself');
    assert.equal(r.calls[1].approval, null);
    assert.deepEqual(await r.card.drop({ task_id: 'login', lane_id: 'deploy' }), { ok: true });
    assert.deepEqual(r.card.read().tasks, []);
    assert.equal(r.card.read().show, false);
    const again = startup(r.dir);
    assert.ok(!again.card.tasks.some((t) => t.lane_id === 'deploy'), 'the drop is on record: the next start does not show it');
  });
  await test('a refused restart keeps the row and gives the reason', async () => {
    const r = rig(THREE());
    r.refuse = Object.assign(new Error('lane-resume-not-wired'), { code: 'launcher_guard_denied' });
    assert.deepEqual(await r.card.restart({ task_id: 'login', lane_id: 'build' }), { ok: false, code: 'launcher_guard_denied', reason: 'lane-resume-not-wired' });
    assert.equal(r.card.read().tasks.length, 3);
    r.paused = true;
    assert.match(r.card.read().tasks[0].restart.reason, /Pause all is on/);
    r.paused = false; r.caller = null;
    assert.match(r.card.read().tasks[0].restart.reason, /Composer pane is not open/);
  });
  await test('bad input is refused before the core sees it', async () => {
    const r = rig(THREE());
    for (const bad of [null, 'build', [], {}, { task_id: 'login' }, { task_id: 'login', lane_id: '../x' }, { task_id: 'login', lane_id: 'build', files: ['*'] }, { task_id: 'login', lane_id: 'build', approval: 'phrase' }]) {
      assert.equal((await r.card.restart(bad)).ok, false, JSON.stringify(bad));
    }
    assert.equal((await r.card.drop({ task_id: 'login', lane_id: 'build', all: true })).ok, false);
    assert.equal(r.calls.length, 0);
    assert.equal(r.card.read().tasks.length, 3);
  });
  await test('with the Composer switched off the card is empty and both clicks are refused', async () => {
    const r = rig(THREE());
    r.on = false;
    assert.deepEqual(r.card.read(), { ok: true, show: false, unreadable: null, problems: 0, tasks: [] });
    assert.match((await r.card.restart({ task_id: 'login', lane_id: 'build' })).reason, /switched off/);
    assert.match((await r.card.drop({ task_id: 'login', lane_id: 'build' })).reason, /switched off/);
    assert.equal(r.calls.length, 0);
    r.on = true;
    assert.equal(r.card.read().tasks.length, 3);
  });
  await test('a record that can\'t be read is named, never shown as "nothing was running"', () => {
    const t = rig(THREE(), { torn: true }).card.read();
    assert.equal(t.show, true);
    assert.equal(t.problems, 1);
    const no = composerStartup({ userDataDir: root, leaseOk: false, leaseReason: 'busy', fencedRoles: FENCED });
    const c = createRestartCard({ enabled: () => true, recovery: () => no, core: () => null, callerId: () => null, fencedRoles: FENCED, phraseCheck: () => true, report() {} }).read();
    assert.deepEqual([c.ok, c.show], [true, true]);
    assert.match(c.unreadable, /profile lease/);
    assert.equal(readCard(c).ok, true);
  });
  await test('what throws is answered, and an early read is tried again', async () => {
    let st = null;
    const real = rig(THREE());
    const c = createRestartCard({ enabled: () => true, recovery: () => st, core: () => real.core, callerId: () => 'composer-1', fencedRoles: FENCED, phraseCheck: () => true, report() {} });
    assert.deepEqual(c.read(), { ok: false, reason: 'Mako has not read its record yet' });
    st = real.st;
    assert.equal(c.read().tasks.length, 3);
    const bad = createRestartCard({ enabled: () => { throw new Error('settings.json is locked'); }, recovery: () => st, core: () => null, callerId: () => null, fencedRoles: FENCED, phraseCheck: () => true, report() {} });
    assert.match(bad.read().reason, /settings could not be read \(settings\.json is locked\)/);
    assert.equal((await bad.restart({ task_id: 'login', lane_id: 'build' })).ok, false);
  });
  await test('main.js and preload.js: three fixed calls, sender checked, with only their own fields', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
    const main = read('main.js');
    assert.ok(main.includes("handleTrustedIpc('composer-restart-read', () => restartCard.read());\nhandleTrustedIpc('composer-restart-lane', (input) => restartCard.restart(input));\nhandleTrustedIpc('composer-restart-drop', (input) => restartCard.drop(input));"));
    assert.ok(main.includes("enabled: () => require('./composer/composer-pane').isOn(loadSettings()),"), 'off with the Composer\'s one setting');
    const sent = [];
    const ctx = {};
    new Function('require', 'process', read('preload.js'))(() => ({ contextBridge: { exposeInMainWorld: (name, v) => { ctx[name] = v; } }, ipcRenderer: { invoke: (...a) => { sent.push(a); }, on() {}, send() {} }, webUtils: {} }), { argv: [], platform: 'win32', env: {} });
    ctx.cc.composerRestartRead();
    ctx.cc.composerRestartLane({ task_id: 't', lane_id: 'l', approval: 'start', files: ['*'] });
    ctx.cc.composerRestartLane({ task_id: 't', lane_id: 'l' });
    ctx.cc.composerRestartDrop({ task_id: 't', lane_id: 'l', approval: 'start' });
    assert.deepEqual(sent, [['composer-restart-read'], ['composer-restart-lane', { task_id: 't', lane_id: 'l', approval: 'start' }], ['composer-restart-lane', { task_id: 't', lane_id: 'l' }], ['composer-restart-drop', { task_id: 't', lane_id: 'l' }]]);
  });
  fs.rmSync(root, { recursive: true, force: true });
  process.stdout.write(`\nrestart-card: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
