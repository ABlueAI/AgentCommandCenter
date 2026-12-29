'use strict';

// S80 part 2, step 3a: createComposerCore (composer-core.js) builds the dispatch core from the app's
// launcher calls, with the Claude adapter wrapped in LLM Guard, the checked send path, the safe
// phrase's hooks and the core's own Pause all. Fake panes, the real event log, adapter, guard, send
// path and core.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createComposerCore } = require('./composer-core');
const { createLlmGuard, isGuarded } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { createEventLog } = require('./event-log');
const buildMode = require('../build-mode');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const FAKE_GH = `ghp_${'B'.repeat(36)}`; // plainly fake: repeated characters

function fakeDetector() {
  return {
    reloads: 0,
    status() { return { state: 'ready', reason: null }; },
    async reload() { this.reloads++; },
    async load() {},
    async classify(inputs) {
      return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false }));
    },
  };
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-composer-core-'));
let n = 0;

function rig(o = {}) {
  const dir = path.join(tmpRoot, `case-${++n}`);
  const log = createEventLog({ dir });
  const rb = log.readBack();
  const writes = [];
  const launches = [];
  const live = new Map();
  const events = [];
  const notes = [];
  const notDelivered = [];
  let panes = 0;
  let sids = 0;
  let ids = 0;
  let clock = Date.parse('2026-12-24T08:00:00Z');
  const detector = fakeDetector();
  const guard = createLlmGuard({ detector, masker: createSecretMasker() });
  const deps = {
    log, records: rb.records, guard, notify: (e) => notes.push(e),
    launch: async (req) => {
      launches.push(req);
      const id = `pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: '2026-12-24T07:59:00Z', model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write: (id, data) => {
      writes.push([id, data]);
      const p = live.get(id);
      if (!p) return { ok: false, reason: 'pty-missing' };
      if (data.startsWith('\u001b[200~')) p.state = 'working';
      return { ok: true };
    },
    status: (id) => live.get(id) || null,
    lastMessage: () => undefined,
    mintSessionId: () => `00000000-0000-4000-8000-${String(++sids).padStart(12, '0')}`,
    fencedRoles: new Set(['web-scout']),
    repos: () => ['AgentCommandCenter'],
    buildMode: () => buildMode.effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date(clock)),
    worktreeOf: () => '/w/AgentCommandCenter',
    sleep: async (ms) => { clock += ms; },
    now: () => new Date(clock),
    randomId: () => `id${++ids}`,
    onEvent: (e) => events.push(e),
    onNotDelivered: (i) => notDelivered.push(i),
    ...o,
  };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete deps[k];
  return { deps, writes, launches, live, events, notes, notDelivered, detector, records: () => createEventLog({ dir }).readBack().records };
}

const LANE = (extra = {}) => ({ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build',
  files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief', ...extra });
const BRIEF = (extra = '') => ({ brief: `Build the thing and report back. ${extra} ${'Keep the change small and run the whole suite. '.repeat(4)}`.slice(0, 590), done_checks: ['the tests pass'] });

async function propose(core, lane) {
  const p = await core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes: [lane || LANE()] });
  assert.ok(p.ok, JSON.stringify(p.refusal));
  return p.ok.plan_id;
}

(async () => {
  await test('every missing dependency is named, and nothing is built without one', async () => {
    assert.throws(() => createComposerCore(), /composer core needs notify, launch, write, status, mintSessionId, repos, buildMode, sleep, onEvent, onNotDelivered/);
    for (const k of ['notify', 'launch', 'write', 'status', 'mintSessionId', 'repos', 'buildMode', 'sleep', 'onEvent', 'onNotDelivered']) {
      const r = rig({ [k]: undefined });
      assert.throws(() => createComposerCore(r.deps), new RegExp(`composer core needs ${k}$`), k);
    }
    assert.throws(() => createComposerCore(rig({ lastMessage: undefined }).deps), /readReceipt or lastMessage/);
    assert.throws(() => createComposerCore(rig({ log: { readBack() {} } }).deps), /the event log/);
    assert.throws(() => createComposerCore(rig({ guard: { checkIncoming() {}, maskOutgoing() {} } }).deps), /LLM Guard with retryDetector and detectorStatus/);
    assert.throws(() => createComposerCore(rig({ safePhrase: { gate() {} } }).deps), /safePhrase must be the app's safe phrase/);
    // S80 part 2c (f): the wake notice's Composer pane calls come whole or not at all.
    assert.throws(() => createComposerCore(rig({ composerPaneCalls: { write() {} } }).deps), /composerPaneCalls needs write and status/);
  });

  await test('S80 part 2c (f): with the Composer pane\'s calls, a lane\'s counted turn wakes that pane', async () => {
    const composerWrites = [];
    const cstate = { pane_id: 'composer-1', state: 'turn_ended', since: '2026-12-24T07:59:00Z', model: 'opus-5.5', effort: 'high', tier: 1 };
    const receipt = 'done\n```mako-receipt\n{"v":1,"outcome":"done","files_changed":[],"tests":[],"open_questions":[],"claims":[]}\n```';
    const r = rig({ lastMessage: () => receipt, composerPaneCalls: { write: (id, data) => { composerWrites.push([id, data]); cstate.state = 'working'; return { ok: true }; }, status: (id) => (id === 'composer-1' ? { ...cstate } : null) } });
    const { core } = createComposerCore(r.deps);
    const p = await core.handle('composer-1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief' }] });
    const s = await core.handle('composer-1', 'start_pane', { plan_id: p.ok.plan_id, lane_id: 'l1' });
    const b = await core.handle('composer-1', 'send_brief', { pane_id: s.ok.pane_id, brief: 'x'.repeat(220), done_checks: ['the tests pass'] });
    assert.ok(b.ok, 'the brief is sent');
    r.live.get(s.ok.pane_id).state = 'turn_ended';
    r.live.get(s.ok.pane_id).since = '2026-12-24T08:30:00Z';
    await core.onPaneState(s.ok.pane_id, 'turn_ended');
    const rr = await core.handle('composer-1', 'read_receipt', { pane_id: s.ok.pane_id });
    assert.ok(rr.ok && rr.ok.receipt_state === 'ok', 'the receipt is read, which counts the turn');
    await core.wakeSettled();
    const pastes = composerWrites.filter((w) => w[1].startsWith('\u001b[200~'));
    assert.strictEqual(pastes.length, 1, 'the Composer pane gets one notice');
    assert.ok(pastes[0][0] === 'composer-1' && /Mako wake notice/.test(pastes[0][1]) && /lane l1/.test(pastes[0][1]), 'it is the wake notice for lane l1, typed into the Composer pane');
    assert.ok(!r.writes.some((w) => /Mako wake notice/.test(w[1])), 'no notice goes through a lane\'s write');
  });

  await test('the Claude adapter is wrapped in LLM Guard, and the core accepts it', async () => {
    const r = rig();
    const built = createComposerCore(r.deps);
    assert.equal(isGuarded(built.adapters.claude), true);
    assert.ok(Object.isFrozen(built.adapters));
    assert.deepEqual(Object.keys(built.adapters), ['claude'], 'no Codex adapter until S83\'s PC check');
    assert.equal(typeof built.core.handle, 'function');
  });

  await test('a Tier 1 lane starts through the app\'s launch call, and its brief is masked by LLM Guard', async () => {
    const r = rig();
    const { core } = createComposerCore(r.deps);
    const plan = await propose(core);
    const s = await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
    assert.ok(s.ok, JSON.stringify(s.refusal));
    assert.equal(r.launches.length, 1);
    assert.equal(r.launches[0].provider, 'claude');
    assert.equal(r.launches[0].tier, 1);
    assert.match(r.launches[0].session_id, /^00000000-0000-4000-8000-/);
    const out = await core.handle('c1', 'send_brief', { pane_id: s.ok.pane_id, ...BRIEF(`Use the token ${FAKE_GH}.`) });
    assert.equal(out.ok && out.ok.delivery, 'delivered', JSON.stringify(out));
    const typed = r.writes.find((w) => w[1].startsWith('\u001b[200~'))[1];
    assert.ok(!typed.includes(FAKE_GH), 'the secret never reaches the pane');
    assert.ok(typed.includes('[secret masked: GitHub Token]'));
    assert.equal(r.notes.filter((e) => e.kind === 'masked').length, 1, 'Blue is told of the mask');
    assert.ok(!JSON.stringify(r.records()).includes(FAKE_GH), 'nor the event log');
  });

  await test('a Codex lane is refused as not built (no Codex adapter yet), and nothing is launched', async () => {
    const r = rig();
    const { core } = createComposerCore(r.deps);
    const plan = await propose(core, LANE({ provider: 'codex', model: 'gpt-5.5', files: [], context: 'the diff against main' }));
    const s = await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
    assert.ok(!s.ok, JSON.stringify(s));
    assert.equal(s.refusal && s.refusal.code, 'not_built', JSON.stringify(s));
    assert.equal(r.launches.length, 0);
  });

  await test('Pause all is the core\'s own: once on, no lane starts and no brief is typed', async () => {
    const r = rig();
    const { core } = createComposerCore(r.deps);
    const plan = await propose(core);
    const s = await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
    assert.ok(s.ok);
    const p = await core.handle('c1', 'pause_all', {});
    assert.ok(p.ok, JSON.stringify(p));
    assert.equal(core.isPaused(), true);
    const before = r.writes.length;
    const out = await core.handle('c1', 'send_brief', { pane_id: s.ok.pane_id, ...BRIEF() });
    assert.ok(!out.ok || out.ok.delivery !== 'delivered', JSON.stringify(out));
    assert.equal(r.writes.filter((w) => w[1].startsWith('\u001b[200~')).length, r.writes.slice(0, before).filter((w) => w[1].startsWith('\u001b[200~')).length, 'nothing typed while paused');
    const plan2 = await propose(core, LANE({ lane_id: 'l2' }));
    const s2 = await core.handle('c1', 'start_pane', { plan_id: plan2, lane_id: 'l2' });
    assert.ok(!s2.ok, 'no start while paused');
    assert.equal(r.launches.length, 1);
  });

  await test('without the safe phrase, a Tier 3 lane never starts; with it, the phrase\'s gate is asked for that lane', async () => {
    const r = rig();
    const { core } = createComposerCore(r.deps);
    const plan = await propose(core, LANE({ tier: 3 }));
    const s = await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
    assert.ok(!s.ok, JSON.stringify(s));
    assert.equal(r.launches.length, 0);

    const asked = [];
    const sp = {
      gate: (q) => { asked.push(q); return false; },
      use: () => true,
      available: () => true,
    };
    const r2 = rig({ safePhrase: sp });
    const built = createComposerCore(r2.deps);
    const plan2 = await propose(built.core, LANE({ tier: 3 }));
    const s2 = await built.core.handle('c1', 'start_pane', { plan_id: plan2, lane_id: 'l1' });
    assert.ok(!s2.ok, 'no phrase typed: refused');
    assert.equal(r2.launches.length, 0);
    assert.ok(asked.some((q) => q.kind === 'start' && q.plan_id === plan2 && q.lane_id === 'l1'), JSON.stringify(asked));
  });

  await test('Try again and the detector\'s state go straight to LLM Guard', async () => {
    const r = rig();
    const built = createComposerCore(r.deps);
    assert.deepEqual(built.detectorStatus(), { down: false });
    await built.retryDetector();
    assert.equal(r.detector.reloads, 1, 'the guard reloaded the detector');
  });

  // Test review run 1 on #839: the send path and the adapter's resume read the core's pause check
  // (composer-core.js isPaused), and count it as paused when it throws or answers anything but false,
  // so an error never lets an Enter or a resume through. (A fresh start is held by the core's own
  // Pause all state, tested above.)
  for (const [name, broken] of [['throws', () => { throw new Error('pause state unreadable'); }], ['answers undefined', () => undefined]]) {
    await test(`a pause check that ${name} counts as paused: no brief is typed and no lane is resumed`, async () => {
      const r = rig();
      const built = createComposerCore(r.deps);
      const plan = await propose(built.core);
      const s = await built.core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
      assert.ok(s.ok, JSON.stringify(s));
      const typedBefore = r.writes.filter((w) => w[1].startsWith('\u001b[200~')).length;
      const launchesBefore = r.launches.length;
      built.core.isPaused = broken;
      const out = await built.core.handle('c1', 'send_brief', { pane_id: s.ok.pane_id, ...BRIEF() });
      assert.ok(!out.ok || out.ok.delivery !== 'delivered', JSON.stringify(out));
      assert.equal(r.writes.filter((w) => w[1].startsWith('\u001b[200~')).length, typedBefore, 'nothing typed');
      r.live.delete(s.ok.pane_id);
      await assert.rejects(() => built.adapters.claude.resume({ task_id: 'task-a', lane_id: 'l1' }, { start: true }, true), /paus/i);
      assert.equal(r.launches.length, launchesBefore, 'nothing launched');
    });
  }

  process.stdout.write(`\ncomposer-core.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})();
