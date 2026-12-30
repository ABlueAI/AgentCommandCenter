'use strict';
// Run: node app/composer/lane-go-on.test.js
//
// S80 (docs/COMPOSER-V1.md V10): after Resume all, each lane that Pause all stopped mid-work is told to go
// on, once (lane-go-on.js). On the real dispatch core, Claude adapter, event log and send path, with
// stand-in panes. A lane that finished, waits for Blue, was typed into by him, was interrupted by itself
// or is held gets nothing it shouldn't; one that can't be told is named to Blue.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter, MAX_SEND_CHARS } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const { GO_ON } = require('./lane-go-on');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-go-on-'));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const PASTE = '\u001b[200~';
const RECEIPT = { v: 1, outcome: 'done', files_changed: ['a.js'], tests: [{ command: 'npm test', result: 'pass' }], open_questions: [], claims: [] };
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
let dirs = 0;

function rig(o = {}) {
  const log = createEventLog({ dir: path.join(tmp, `c${++dirs}`) });
  log.readBack();
  const live = new Map();
  const writes = [];
  const receipts = new Map();
  const events = [];
  let clock = Date.parse('2026-12-30T03:00:00Z');
  let panes = 0, sids = 0, ids = 0;
  const put = (id, state) => Object.assign(live.get(id), { state, since: new Date(clock += 1000).toISOString() });
  const write = (id, data) => {
    if (o.escFails && data === '\u001b') return { ok: false, reason: 'EPIPE' };
    writes.push([id, data]);
    if (data.startsWith(PASTE)) put(id, 'working');
    return { ok: true };
  };
  const adapter = createClaudeAdapter({
    log, records: [], write, isPaused: () => false,
    launch: async (req) => {
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-30T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    status: (id) => live.get(id) || null,
    readReceipt: (id) => receipts.get(id) || { state: 'none', why: 'not_received' },
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
  });
  const interrupt = adapter.interrupt;
  const claude = { ...adapter, interrupt: async (id) => { const r = await interrupt(id); if (o.duringEsc) await o.duringEsc(id); return r; } };
  const sendPath = createSendPath({ write, sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: (i) => events.push({ type: 'not_delivered', ...i }), isPaused: () => core.isPaused() });
  const core = createDispatchCore({ unguardedAdaptersForTests: true, log, adapters: { claude }, sendPath,
    repos: () => ['AgentCommandCenter'], sleep: async () => {}, now: () => new Date(clock), randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter',
    phraseGate: () => true, phraseUsed: () => {},
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock)) });
  const see = (id, state) => { put(id, state); return core.onPaneState(id, state); };
  // A lane at work on its first brief.
  async function lane(tier = 1) {
    const k = panes + 1;
    const plan = await core.handle('c1', 'propose_plan', { task_id: `t${k}`, title: 'T', repo: 'AgentCommandCenter', lanes: [
      { lane_id: 'l1', does: 'x', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'r', files: [`f${k}.js`], check: 'c', tier, context: 'b' }] });
    if (tier > 1) core.approve({ caller_id: 'c1', plan_id: plan.ok.plan_id, lane_id: 'l1', kind: 'start' });
    const s = await core.handle('c1', 'start_pane', { plan_id: plan.ok.plan_id, lane_id: 'l1' });
    assert.ok(s.ok, JSON.stringify(s));
    const b = await core.handle('c1', 'send_brief', { pane_id: s.ok.pane_id, ...BRIEF });
    assert.equal(b.ok && b.ok.delivery, 'delivered', JSON.stringify(b));
    await see(s.ok.pane_id, 'working');
    writes.length = 0;
    return s.ok.pane_id;
  }
  const pastes = (id) => writes.filter(([p, x]) => p === id && x.startsWith(PASTE)).map(([, x]) => x);
  const warned = () => events.filter((e) => e.type === 'warning').flatMap((e) => e.warnings);
  return { core, see, lane, pastes, warned, receipts, live, sendPath, writes, events };
}
const isGoOn = (x) => x === `${PASTE}${GO_ON}\u001b[201~\r`;

test('a worker Pause all stopped goes on at Resume all, told once, under its own tier', async () => {
  const r = rig();
  const a = await r.lane();
  const b = await r.lane(3);
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  await r.see(b, 'turn_ended');
  assert.deepEqual([r.pastes(a), r.pastes(b)], [[], []], 'nothing is typed while paused');
  const out = await r.core.resumeAll('button');
  assert.ok(isGoOn(r.pastes(a)[0]) && isGoOn(r.pastes(b)[0]));
  assert.deepEqual(out.delivered.map((x) => x.delivery), ['delivered', 'delivered']);
  await r.core.resumeAll('button');
  await r.see(a, 'turn_ended');
  assert.deepEqual([r.pastes(a).length, r.pastes(b).length], [1, 1]);
  assert.deepEqual(r.warned(), []);
});

test('the turn it goes on with counts like any other: a report ends it, and none is noticed', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  await r.core.resumeAll('button');
  await r.see(a, 'turn_ended');
  r.receipts.set(a, { state: 'none', why: 'no_receipt' });
  await r.core.handle('c1', 'read_receipt', { pane_id: a });
  assert.ok(r.events.some((e) => e.type === 'rebrief_allowed' && e.pane_id === a));
});

test('a pause and its resume are repeated: each resume tells it once', async () => {
  const r = rig();
  const a = await r.lane();
  for (let i = 1; i <= 2; i++) {
    await r.core.pauseAll('button');
    await r.see(a, 'turn_ended');
    await r.core.resumeAll('button');
    await r.see(a, 'working');
    assert.equal(r.pastes(a).length, i);
  }
});

test('a lane that had ended, waits for Blue, closed or was interrupted by itself is told nothing', async () => {
  const r = rig();
  const idle = await r.lane();
  await r.see(idle, 'turn_ended');
  const asks = await r.lane();
  await r.core.pauseAll('button');
  await r.see(asks, 'needs_you');
  await r.core.resumeAll('button');
  assert.deepEqual([r.pastes(idle), r.pastes(asks)], [[], []]);

  const q = rig();
  const closed = await q.lane();
  const stoppedByMako = await q.lane();
  await q.core.handle('c1', 'interrupt', { pane_id: stoppedByMako });
  await q.see(stoppedByMako, 'turn_ended');
  await q.core.pauseAll('button');
  await q.see(closed, 'gone');
  await q.core.resumeAll('button');
  assert.deepEqual([q.pastes(closed), q.pastes(stoppedByMako), q.warned()], [[], [], []]);
});

test('a lane that had finished just before the Esc is told nothing', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  r.receipts.set(a, { state: 'ok', receipt: RECEIPT });
  await r.see(a, 'turn_ended');
  await r.core.resumeAll('button');
  assert.deepEqual(r.pastes(a), []);
});

test('a lane Blue typed into during the pause is told nothing', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  await r.see(a, 'working');
  await r.core.resumeAll('button');
  await r.see(a, 'turn_ended');
  assert.deepEqual(r.pastes(a), []);
});

test('a brief that waited for the stopped turn goes in once, with the word before it', async () => {
  const r = rig();
  const a = await r.lane();
  const q = await r.core.handle('c1', 'send_brief', { pane_id: a, ...BRIEF });
  assert.equal(q.ok.delivery, 'queued_waiting_on_you');
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  await r.core.resumeAll('button');
  assert.equal(r.pastes(a).length, 1);
  assert.ok(r.pastes(a)[0].startsWith(`${PASTE}${GO_ON}\n\n${'x'.repeat(220)}`));
});

test('a waiting brief too long to carry the word still goes in, and Blue is told', async () => {
  const r = rig();
  const a = await r.lane();
  const long = 'y'.repeat(MAX_SEND_CHARS - 50);
  await r.sendPath.send({ status: async (id) => r.live.get(id), send: async (id, t) => { r.writes.push([id, PASTE + t]); r.live.get(id).state = 'working'; return {}; } }, a, long);
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  await r.core.resumeAll('button');
  assert.deepEqual(r.pastes(a), [PASTE + long]);
  assert.match(r.warned().join(), /pane-1 was not told to go on after Resume all \(its next brief is too long/);
});

test('resumed before the pane reports the end, the word waits for it', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.core.resumeAll('button');
  assert.deepEqual(r.pastes(a), []);
  await r.see(a, 'turn_ended');
  assert.equal(r.pastes(a).length, 1);
  assert.ok(isGoOn(r.pastes(a)[0]));
});

test('a new brief sent while the word still waits joins it; a second one is refused as before', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.core.resumeAll('button');
  const next = await r.core.handle('c1', 'send_brief', { pane_id: a, ...BRIEF });
  assert.equal(next.ok && next.ok.delivery, 'queued_waiting_on_you', JSON.stringify(next));
  assert.equal((await r.core.handle('c1', 'send_brief', { pane_id: a, ...BRIEF })).refusal.code, 'thread_not_sendable');
  await r.see(a, 'turn_ended');
  assert.equal(r.pastes(a).length, 1);
  assert.ok(r.pastes(a)[0].startsWith(`${PASTE}${GO_ON}\n\n${'x'.repeat(220)}`));
});

test('a lane that can\'t be told is named to Blue', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  r.live.get(a).state = 'stalled';
  await r.core.resumeAll('button');
  assert.deepEqual(r.pastes(a), []);
  assert.match(r.warned().join(), /pane-1 was not told to go on after Resume all \(the pane is stalled.*open the pane and type "go on"/);
});

test('an Esc that never went in owes nothing', async () => {
  const r = rig({ escFails: true });
  const a = await r.lane();
  assert.match(await r.core.pauseAll('button'), /Esc not sent/);
  await r.core.resumeAll('button');
  await r.see(a, 'turn_ended');
  assert.deepEqual(r.pastes(a), []);
});

test('Resume all while the Esc still goes in: the lane is told all the same, once', async () => {
  const o = {};
  const r = rig(o);
  const a = await r.lane();
  o.duringEsc = async () => { await r.see(a, 'turn_ended'); await r.core.resumeAll('button'); };
  await r.core.pauseAll('button');
  assert.equal(r.pastes(a).length, 1);
  assert.ok(isGoOn(r.pastes(a)[0]));
});

test('paused again before the word went in: only the last Resume all tells it, once', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  const one = r.core.resumeAll('button');
  const two = r.core.pauseAll('button');
  await Promise.all([one, two]);
  assert.deepEqual(r.pastes(a), []);
  await r.core.resumeAll('button');
  assert.equal(r.pastes(a).length, 1);
});

test('Pause all just as the word is about to be typed: nothing is typed, and the next Resume all tells it', async () => {
  const r = rig();
  const a = await r.lane();
  await r.core.pauseAll('button');
  await r.see(a, 'turn_ended');
  const send = r.sendPath.send;
  let pausing;
  r.sendPath.send = (...x) => { r.sendPath.send = send; pausing = r.core.pauseAll('button'); return send(...x); };
  await r.core.resumeAll('button');
  await pausing;
  assert.deepEqual([r.pastes(a), r.warned()], [[], []]);
  await r.core.resumeAll('button');
  assert.equal(r.pastes(a).length, 1);
});

(async () => {
  let passed = 0, failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed++; process.stderr.write(`  x FAIL: ${name}\n${e.stack}\n`); }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nlane-go-on: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
