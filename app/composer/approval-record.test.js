'use strict';
// Run: node app/composer/approval-record.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V5, V14 "Metrics"): each approval Blue gives is one record in the event
// log, with its task and lanes. On the real dispatch core, event log and safe phrase. The record is history:
// it never allows anything, never holds the phrase, and a log that can't take it never blocks Blue's click.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEventLog } = require('./event-log');
const { createDispatchCore } = require('./dispatch-server');
const { createSafePhrase } = require('./safe-phrase');
const { createComposerApp } = require('./composer-app');
const { foldTasks } = require('./recovery');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-approval-'));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
let dirs = 0;

async function rig(o = {}) {
  const dir = path.join(tmp, `c${++dirs}`);
  const real = createEventLog({ dir });
  real.readBack();
  const log = { append: (e) => (o.full && o.full(e) ? { ok: false, reason: 'disk full' } : real.append(e)) };
  const events = [];
  let ids = 0;
  const build = () => createDispatchCore({ unguardedAdaptersForTests: true, log, adapters: { claude: { start: async () => { throw new Error('nothing starts here'); }, status: async () => null } },
    sendPath: { send: async () => ({}), deliverQueued: async () => null, dropQueued: () => null, isQueued: () => false, queuedPanes: () => [] },
    repos: () => ['AgentCommandCenter'], sleep: async () => {}, randomId: () => `id${++ids}`, onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date()) });
  const core = build();
  const lane = (id, tier) => ({ lane_id: id, does: 'x', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'r', files: [`${id}.js`], check: 'c', tier, context: 'b' });
  const plan = (c = core) => c.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'T', repo: 'AgentCommandCenter', lanes: [lane('a', 2), lane('b', 3)] }).then((r) => r.ok.plan_id);
  const approvals = () => createEventLog({ dir }).readBack().records.filter((r) => r.kind === 'approval').map(({ task_id, lane_ids, what }) => ({ task_id, lane_ids, what }));
  const warned = () => events.filter((e) => e.type === 'warning').flatMap((e) => e.warnings);
  return { core, build, plan, approvals, warned, events, dir };
}

test('one click is one record, whatever it covers', async () => {
  const r = await rig();
  const id = await r.plan();
  r.core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'a', kind: 'start' });
  r.core.approve({ caller_id: 'c1', plan_id: id, lane_id: null, kind: 'start' });
  r.core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'b', kind: 'max' });
  assert.deepEqual(r.approvals(), [
    { task_id: 'task-a', lane_ids: ['a'], what: 'start' },
    { task_id: 'task-a', lane_ids: ['a', 'b'], what: 'start' },
    { task_id: 'task-a', lane_ids: ['b'], what: 'max' }]);
});

test('a refused click writes none', async () => {
  const r = await rig();
  const id = await r.plan();
  assert.throws(() => r.core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'zz', kind: 'start' }));
  assert.throws(() => r.core.approve({ caller_id: 'c1', plan_id: 'nope', lane_id: 'a', kind: 'start' }));
  assert.deepEqual(r.approvals(), []);
});

test('the safe phrase, once accepted, is one record without its words; a wrong one is none', async () => {
  const r = await rig();
  const id = await r.plan();
  let text = null, mark = null;
  const phrase = createSafePhrase({ store: { read: () => text, write: (t) => { text = t; }, remove: () => { text = null; } }, marker: { get: () => mark, set: (m) => { mark = m; } },
    encryption: { isAvailable: () => true, encrypt: (s) => Buffer.from(s, 'utf8'), decrypt: (b) => b.toString('utf8') },
    verifyHello: async () => ({ result: 'verified' }), now: () => Date.now(), log: () => {}, scryptParams: { N: 1024, r: 8, p: 1, keylen: 32, saltlen: 16, maxmem: 64 * 1024 * 1024 },
    onApproved: (scope) => r.core.phraseApproved(scope) });
  const words = 'seven quiet herons at dawn';
  assert.equal((await phrase.setPhrase(words, words)).ok, true);
  assert.equal((await phrase.approve({ kind: 'start', plan_id: id, lane_id: 'b' }, 'not the phrase at all')).ok, false);
  assert.deepEqual(r.approvals(), []);
  assert.equal((await phrase.approve({ kind: 'start', plan_id: id, lane_id: 'b' }, words)).ok, true);
  assert.equal((await phrase.approve({ kind: 'restart', task_id: 'task-old', lane_id: 'l9' }, words)).ok, true);
  assert.deepEqual(r.approvals(), [{ task_id: 'task-a', lane_ids: ['b'], what: 'phrase' }, { task_id: 'task-old', lane_ids: ['l9'], what: 'phrase' }]);
  for (const f of fs.readdirSync(r.dir)) assert.ok(!fs.readFileSync(path.join(r.dir, f), 'utf8').includes('herons'));
});

test('a full disk: the click still counts, and Blue is told', async () => {
  const r = await rig({ full: (e) => e.kind === 'approval' });
  const id = await r.plan();
  r.core.approve({ caller_id: 'c1', plan_id: id, lane_id: 'a', kind: 'start' });
  r.core.phraseApproved({ kind: 'start', plan_id: id, lane_id: 'b' });
  assert.equal(r.events.filter((e) => e.type === 'approved').length, 1);
  assert.equal(r.warned().length, 2);
  assert.match(r.warned()[0], /your approval counts, but it was not written to the log: disk full/);
  const s = await r.core.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' }).catch((e) => e);
  assert.match(s.message, /nothing starts here/, 'the start passed the tier check');
});

test('a record allows nothing: a new core on the same log still waits for Blue, and recovery sees no task in it', async () => {
  const r = await rig();
  r.core.approve({ caller_id: 'c1', plan_id: await r.plan(), lane_id: 'a', kind: 'start' });
  const two = r.build();
  const id = await r.plan(two);
  assert.equal((await two.handle('c1', 'start_pane', { plan_id: id, lane_id: 'a' })).refusal.code, 'tier_needs_start');
  assert.equal(foldTasks(createEventLog({ dir: r.dir }).readBack().records).tasks.size, 0);
});

test('a phrase given before the Composer has started is said in Logs, never thrown', () => {
  const lines = [];
  const none = () => null;
  const deps = Object.fromEntries(['launch', 'mintSessionId', 'repos', 'buildMode', 'sleep', 'notify', 'onEvent', 'onNotDelivered', 'getEventLog', 'getSafePhrase', 'makeGuard'].map((n) => [n, none]));
  createComposerApp({ ...deps, net: require('node:net'), log: (l) => lines.push(l) }).phraseApproved({ kind: 'restart', task_id: 't', lane_id: 'l' });
  assert.match(lines.join(), /was not written to the log: the Composer is not started/);
});

test('wiring: main passes the accepted phrase to the Composer', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /onApproved: \(scope\) => composerApp\.phraseApproved\(scope\),/);
});

(async () => {
  let passed = 0, failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed++; process.stderr.write(`  x FAIL: ${name}\n${e.stack}\n`); }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\napproval-record: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
