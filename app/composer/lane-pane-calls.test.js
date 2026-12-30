'use strict';

// S80 part 2, step 4a: createLanePaneCalls (lane-pane-calls.js), the adapter's write and status on a
// Composer lane's pane. Fakes stand in for main's write primitive and the pane-status registry; the
// real Claude adapter (adapters.js) is driven through them once, so the answers fit its contract.
// The wiring in app/main.js is read from its source at the end.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createLanePaneCalls, STATE_MAP, REASON, IDLE_REMINDER_MIN_MS, ESC_SETTLE_MS } = require('./lane-pane-calls');
const { createSendPath } = require('./send-path');
const { createEventLog } = require('./event-log');
const { createComposerApp } = require('./composer-app');
const { createLlmGuard } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { createPaneStatusRegistry } = require('../pane-status/pane-status-registry');
const { schemas } = require('./contracts');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const FIELDS = Object.freeze({ provider: 'claude', repo: 'AgentCommandCenter', model: 'opus-5.5', effort: 'high', tier: 1, role: 'builder', task_id: 't1', lane_id: 'l1' });

function rig(o) {
  const opts = o || {};
  const writes = [];
  const views = new Map();
  const eventAt = new Map(); // when each pane's last hook event came, as the registry keeps it
  const logs = [];
  let t = Date.parse('2026-12-24T12:00:00.000Z');
  const calls = createLanePaneCalls({
    writeDirect: opts.writeDirect || ((id, data) => { writes.push({ id, data }); return { ok: true }; }),
    viewFor: (id) => (views.has(id) ? views.get(id) : null),
    now: () => t,
    eventAt: (id) => { if (opts.eventAtThrows) throw new Error('x'); return eventAt.has(id) ? eventAt.get(id) : null; },
    log: (l) => logs.push(l),
  });
  return { calls, writes, views, eventAt, logs, now: () => t, tick: (ms) => { t += ms; } };
}

(async () => {
  await test('needs writeDirect and viewFor', () => {
    assert.throws(() => createLanePaneCalls({}), /writeDirect/);
    assert.throws(() => createLanePaneCalls({ writeDirect() {} }), /viewFor/);
  });

  await test('a pane no lane started is never written to or read, whatever its id', () => {
    const r = rig();
    r.views.set('pty1', { paneId: 'pty1', state: 'working', reason: null });
    assert.deepEqual(r.calls.write('pty1', 'hello'), { ok: false, reason: REASON.NOT_LANE });
    assert.equal(r.writes.length, 0);
    assert.equal(r.calls.status('pty1'), null, 'Blue\'s own pane reads as no lane pane (the adapter says gone)');
    assert.equal(r.calls.isLanePane('pty1'), false);
  });

  await test('a lane pane is written through writeDirect, and its refusal comes back with its reason', () => {
    const r = rig();
    r.calls.noteLanePane('pty2', FIELDS);
    assert.deepEqual(r.calls.write('pty2', '\u001b[200~brief\u001b[201~\r'), { ok: true });
    assert.deepEqual(r.writes, [{ id: 'pty2', data: '\u001b[200~brief\u001b[201~\r' }]);
    assert.deepEqual(r.calls.write('pty2', ''), { ok: false, reason: REASON.NOT_TEXT });
    assert.deepEqual(r.calls.write('pty2', 5), { ok: false, reason: REASON.NOT_TEXT });
    const blocked = rig({ writeDirect: () => ({ ok: false, reason: 'direct-input-blocked' }) });
    blocked.calls.noteLanePane('pty2', FIELDS);
    assert.deepEqual(blocked.calls.write('pty2', 'x'), { ok: false, reason: 'direct-input-blocked' }, 'the admission block holds for a lane pane');
    const threw = rig({ writeDirect: () => { throw new Error('EPIPE /secret/path'); } });
    threw.calls.noteLanePane('pty2', FIELDS);
    assert.deepEqual(threw.calls.write('pty2', 'x'), { ok: false, reason: REASON.WRITE_THREW }, 'a throw is named, never its text');
    const silent = rig({ writeDirect: () => undefined });
    silent.calls.noteLanePane('pty2', FIELDS);
    assert.deepEqual(silent.calls.write('pty2', 'x'), { ok: false, reason: REASON.NO_ANSWER });
  });

  await test('every pane-status state maps onto a contract state, with the lane\'s own model, effort and tier', () => {
    const r = rig();
    r.calls.noteLanePane('pty3', { ...FIELDS, model: 'sonnet-5.5', effort: 'medium', tier: 2 });
    const want = { idle: 'starting', working: 'working', attention: 'needs_you', 'turn ended': 'turn_ended', exited: 'gone', failed: 'stalled', unknown: 'stalled' };
    assert.deepEqual({ ...STATE_MAP }, want);
    for (const [from, to] of Object.entries(want)) {
      r.views.set('pty3', { paneId: 'pty3', state: from, reason: from === 'unknown' ? 'no-signal' : null });
      const st = r.calls.status('pty3');
      assert.ok(schemas.PaneStatus.safeParse(st).success, `${from}: ${JSON.stringify(st)}`);
      assert.equal(st.state, to, from);
      assert.equal(st.model, 'sonnet-5.5');
      assert.equal(st.effort, 'medium');
      assert.equal(st.tier, 2);
      if (from === 'failed') assert.match(st.reason, /failed/);
      else if (from === 'unknown') assert.match(st.reason, /unknown .*\[no-signal\]$/);
      else assert.equal(st.reason, undefined);
    }
    r.views.set('pty3', { paneId: 'pty3', state: 'something-new', reason: 'Bad Reason With Spaces' });
    const odd = r.calls.status('pty3');
    assert.equal(odd.state, 'stalled', 'a state this module doesn\'t know is held, never sent to');
    assert.doesNotMatch(odd.reason, /Bad Reason/, 'a reason outside the bounded form is left out');
    r.views.delete('pty3');
    assert.equal(r.calls.status('pty3'), null, 'a released pane is gone');
  });

  await test('since moves only when the mapped state changes', () => {
    const r = rig();
    r.calls.noteLanePane('pty4', FIELDS);
    r.views.set('pty4', { paneId: 'pty4', state: 'idle', reason: null });
    const a = r.calls.status('pty4');
    r.tick(5000);
    assert.equal(r.calls.status('pty4').since, a.since);
    r.views.set('pty4', { paneId: 'pty4', state: 'working', reason: null });
    const b = r.calls.status('pty4');
    assert.notEqual(b.since, a.since);
    assert.equal(Date.parse(b.since) - Date.parse(a.since), 5000);
  });

  await test('a lane with a malformed model, effort, tier or pane id is refused when noted', () => {
    const r = rig();
    assert.throws(() => r.calls.noteLanePane('pty5', { ...FIELDS, model: 'Opus 5.5' }), /malformed/);
    assert.throws(() => r.calls.noteLanePane('pty5', { ...FIELDS, tier: 4 }), /malformed/);
    assert.throws(() => r.calls.noteLanePane('pty5', { ...FIELDS, effort: 'huge' }), /malformed/);
    assert.throws(() => r.calls.noteLanePane('PTY 5', FIELDS), /pane id/);
    assert.equal(r.calls.isLanePane('pty5'), false);
  });

  await test('the real Claude adapter reads these answers as its contract says', async () => {
    const { createClaudeAdapter } = require('./adapters');
    const r = rig();
    const appended = [];
    const adapter = createClaudeAdapter({
      log: { append: (rec) => { appended.push(rec); return { ok: true }; } },
      records: [],
      launch: async () => { r.calls.noteLanePane('pty9', FIELDS); return { ok: true, pane_id: 'pty9', session_id: '0f8fad5b-d9cb-469f-a165-70867728950e' }; },
      write: r.calls.write,
      status: r.calls.status,
      lastMessage: () => undefined,
      mintSessionId: () => '0f8fad5b-d9cb-469f-a165-70867728950e',
      fencedRoles: new Set(),
      isPaused: () => false,
    });
    const started = await adapter.start({ task_id: 't1', lane_id: 'l1', repo: 'AgentCommandCenter', provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, role: 'builder' });
    assert.equal(started.pane_id, 'pty9');
    r.views.set('pty9', { paneId: 'pty9', state: 'idle', reason: null });
    assert.equal((await adapter.status('pty9')).state, 'starting');
    r.views.set('pty9', { paneId: 'pty9', state: 'turn ended', reason: null });
    const st = await adapter.status('pty9');
    assert.equal(st.state, 'turn_ended');
    assert.equal(st.model, 'opus-5.5');
    await adapter.send('pty9', 'the next brief');
    assert.equal(r.writes.length, 1);
    assert.equal(r.writes[0].id, 'pty9');
    assert.match(r.writes[0].data, /the next brief/);
    r.views.delete('pty9');
    assert.equal((await adapter.status('pty9')).state, 'gone');
  });

  await test('stateChange feeds each new state of a lane pane once, and nothing for any other pane', () => {
    const r = rig();
    assert.equal(r.calls.stateChange({ paneId: 'pty4', state: 'working', reason: null }), null, 'no lane started it');
    r.calls.noteLanePane('pty4', FIELDS);
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'working', reason: null }), { paneId: 'pty4', state: 'working' });
    assert.equal(r.calls.stateChange({ paneId: 'pty4', state: 'working', reason: null }), null, 'a repeated view is fed once');
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'turn ended', reason: null }), { paneId: 'pty4', state: 'turn_ended' });
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'failed', reason: null }), { paneId: 'pty4', state: 'stalled' });
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'unknown', reason: 'no-signal' }), { paneId: 'pty4', state: 'unknown' }, 'unknown stays the watch\'s own unknown, never stalled');
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'made-up', reason: null }), null, 'a state it doesn\'t know reads as unknown, already fed');
    assert.deepEqual(r.calls.stateChange({ paneId: 'pty4', state: 'exited', reason: null }), { paneId: 'pty4', state: 'gone' });
    for (const bad of [null, 'pty4', {}, { state: 'working' }, { paneId: 5, state: 'working' }]) assert.equal(r.calls.stateChange(bad), null, JSON.stringify(bad));
  });

  await test('a status() poll that sees the change first doesn\'t swallow the feed', () => {
    const r = rig();
    r.calls.noteLanePane('pty5', FIELDS);
    r.views.set('pty5', { paneId: 'pty5', state: 'turn ended', reason: null });
    assert.equal(r.calls.status('pty5').state, 'turn_ended');
    assert.deepEqual(r.calls.stateChange(r.views.get('pty5')), { paneId: 'pty5', state: 'turn_ended' });
  });

  await test('a turn that starts and ends between two status() polls still shows a later since (Codex, #839)', () => {
    const r = rig();
    r.calls.noteLanePane('pty6', FIELDS);
    r.views.set('pty6', { paneId: 'pty6', state: 'turn ended', reason: null });
    const before = r.calls.status('pty6');
    assert.equal(before.state, 'turn_ended');
    r.tick(100);
    r.calls.stateChange({ paneId: 'pty6', state: 'working', reason: null });
    r.tick(100);
    r.calls.stateChange({ paneId: 'pty6', state: 'turn ended', reason: null });
    const after = r.calls.status('pty6');
    assert.equal(after.state, 'turn_ended');
    assert(Date.parse(after.since) > Date.parse(before.since), `since moved on: ${before.since} -> ${after.since}`);
    r.tick(100);
    assert.equal(r.calls.status('pty6').since, after.since, 'a poll of the same state keeps its since');
  });

  // ---- readReceipt (step 4b) ------------------------------------------------------------------
  await test('readReceipt exists only with a readStore, and a bad one is refused at build', () => {
    assert.equal(rig().calls.readReceipt, undefined, 'no store: no readReceipt, so composer-app refuses pane_calls_not_wired');
    assert.throws(() => createLanePaneCalls({ writeDirect() {}, viewFor() {}, readStore: 'x' }), /readStore/);
  });

  function storeRig(answer) {
    const reads = [];
    let t = Date.parse('2026-12-24T12:00:00.000Z');
    const calls = createLanePaneCalls({
      writeDirect: () => ({ ok: true }), viewFor: () => null, now: () => t,
      readStore: (id, since) => { reads.push({ id, since }); if (answer instanceof Error) throw answer; return answer; },
    });
    return { calls, reads, tick: (ms) => { t += ms; } };
  }

  await test('readReceipt reads this turn only: since is the last write that went in', () => {
    const r = storeRig({ state: 'none', why: 'not_received' });
    r.calls.noteLanePane('pty6', FIELDS);
    assert.deepEqual(r.calls.readReceipt('pty6'), { state: 'none', why: 'not_received' });
    assert.deepEqual(r.reads[0], { id: 'pty6', since: undefined }, 'nothing written yet: no turn, the store answers no_turn');
    r.calls.write('pty6', 'brief');
    r.tick(5000);
    r.calls.write('pty6', '\r');
    r.calls.readReceipt('pty6');
    assert.deepEqual(r.reads[1], { id: 'pty6', since: '2026-12-24T12:00:05.000Z' });
  });

  await test('a refused write doesn\'t move since', () => {
    let ok = true;
    const reads = [];
    let t = Date.parse('2026-12-24T12:00:00.000Z');
    const calls = createLanePaneCalls({
      writeDirect: () => (ok ? { ok: true } : { ok: false, reason: 'blocked' }), viewFor: () => null, now: () => t,
      readStore: (id, since) => { reads.push(since); return { state: 'none', why: 'not_received' }; },
    });
    calls.noteLanePane('pty7', FIELDS);
    calls.write('pty7', 'brief');
    ok = false; t += 9000;
    assert.equal(calls.write('pty7', 'again').ok, false);
    calls.readReceipt('pty7');
    assert.equal(reads[0], '2026-12-24T12:00:00.000Z');
  });

  await test('Esc alone doesn\'t move since: a stop just after the turn ended keeps its receipt (worker C item 6, part 4)', () => {
    const r = storeRig({ state: 'ok', receipt: {} });
    r.calls.noteLanePane('pty10', FIELDS);
    r.calls.write('pty10', 'brief');
    r.tick(7000);
    assert.equal(r.calls.write('pty10', '\u001b').ok, true, 'the Esc itself still goes in');
    r.calls.readReceipt('pty10');
    assert.equal(r.reads[0].since, '2026-12-24T12:00:00.000Z', 'the turn still starts at the brief, not at the Esc');
    r.tick(1000);
    r.calls.write('pty10', '\u001b[200~next\u001b[201~');
    r.calls.readReceipt('pty10');
    assert.equal(r.reads[1].since, '2026-12-24T12:00:08.000Z', 'a write with text (a paste) starts a new turn');
  });

  await test('readReceipt never reads a pane no lane started', () => {
    const r = storeRig({ state: 'ok', receipt: {} });
    assert.deepEqual(r.calls.readReceipt('pty99'), { state: 'none', why: 'no_receipt_file' });
    assert.equal(r.reads.length, 0);
  });

  await test('a store that throws or gives no answer is a read error, never "none"', () => {
    const a = storeRig(new Error('EBUSY'));
    a.calls.noteLanePane('pty8', FIELDS);
    const x = a.calls.readReceipt('pty8');
    assert.equal(x.state, 'unreadable'); assert.equal(x.why, 'read_error'); assert.match(x.reason, /EBUSY/);
    const b = storeRig(null);
    b.calls.noteLanePane('pty8', FIELDS);
    assert.deepEqual(b.calls.readReceipt('pty8'), { state: 'unreadable', reason: 'the receipt store gave no answer', why: 'read_error' });
  });

  await test('the real receipt store and adapter: a worker\'s record from this turn arrives, an older one doesn\'t', async () => {
    const os = require('node:os');
    const { createReceiptStore } = require('./receipt-store');
    const { receiptFileFor } = require('./lane-receipt');
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lane-receipt-')), 'mako-receipts');
    fs.mkdirSync(dir);
    try {
      const store = createReceiptStore({ fs, fileFor: (id) => receiptFileFor(dir, id) });
      let t = Date.parse('2026-12-24T12:00:00.000Z');
      const calls = createLanePaneCalls({ writeDirect: () => ({ ok: true }), viewFor: () => null, now: () => t, readStore: store.read });
      calls.noteLanePane('pty9', FIELDS);
      calls.write('pty9', 'brief');
      const file = receiptFileFor(dir, 'pty9');
      fs.writeFileSync(file, JSON.stringify({ v: 1, at: '2026-12-24T11:59:00.000Z', state: 'missing' }));
      assert.equal(calls.readReceipt('pty9').state, 'none', 'a record from before the brief is an earlier turn\'s');
      fs.writeFileSync(file, JSON.stringify({ v: 1, at: '2026-12-24T12:01:00.000Z', state: 'oversize', bytes: 99999 }));
      const r = calls.readReceipt('pty9');
      assert.equal(r.state, 'unreadable', 'this turn\'s record is read and checked');
    } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
  });

  // Claude Code's idle reminder: about a minute after a turn ends, it sends one Notification of kind
  // idle_prompt. pane-status passes on no kind, so it reads as "attention", the same as a real question.
  const again = (r, id) => r.calls.stateChange(r.views.get(id)); // the 5 s heartbeat: the same view, no new event
  const step = (r, id, state) => { if (state !== 'unknown') r.eventAt.set(id, r.now()); r.views.set(id, { paneId: id, state, reason: null }); return again(r, id); };
  function ended(id, o) {
    const r = rig(o);
    r.calls.noteLanePane(id, FIELDS);
    step(r, id, 'working');
    r.tick(5000);
    assert.deepEqual(step(r, id, 'turn ended'), { paneId: id, state: 'turn_ended' });
    return { r, since: r.calls.status(id).since };
  }

  await test('Claude\'s idle reminder leaves a finished lane finished, however often it is read', () => {
    const { r, since } = ended('pty20');
    r.tick(60000);
    assert.equal(step(r, 'pty20', 'attention'), null, 'nothing new is fed to the core');
    for (let i = 0; i < 3; i++) {
      r.tick(5000);
      assert.equal(again(r, 'pty20'), null, 'a repeated view is the same reminder');
      const st = r.calls.status('pty20');
      assert.equal(st.state, 'turn_ended');
      assert.equal(st.since, since, 'since the turn ended, not since the reminder');
    }
    assert.equal(r.logs.length, 1, 'Logs says once why the lane counts as finished');
    assert.match(r.logs[0], /pty20.*idle reminder.*60 s/);
    r.views.set('pty20', { paneId: 'pty20', state: 'unknown', reason: 'reconciliation-required' });
    again(r, 'pty20');
    r.views.set('pty20', { paneId: 'pty20', state: 'attention', reason: null });
    assert.deepEqual(again(r, 'pty20'), { paneId: 'pty20', state: 'turn_ended' }, 'the same reminder after a moment without status');
    assert.deepEqual(step(r, 'pty20', 'working'), { paneId: 'pty20', state: 'working' }, 'the next turn is seen');
    assert.deepEqual(step(r, 'pty20', 'attention'), { paneId: 'pty20', state: 'needs_you' }, 'and its question is a real one');
  });

  await test('a status read that sees the reminder before the feed does keeps the lane finished too', () => {
    const { r } = ended('pty21');
    r.tick(60000);
    r.eventAt.set('pty21', r.now());
    r.views.set('pty21', { paneId: 'pty21', state: 'attention', reason: null });
    assert.equal(r.calls.status('pty21').state, 'turn_ended');
    assert.equal(r.calls.stateChange(r.views.get('pty21')), null);
  });

  await test('anything that may be a real question still waits for Blue', () => {
    const cases = {
      'a question in a turn': (r, id) => { step(r, id, 'working'); r.tick(60000); },
      'one that comes too soon to be the reminder': (r) => { r.tick(IDLE_REMINDER_MIN_MS - 1); },
      'one after a brief went in whose turn was never reported': (r, id) => { r.tick(1000); assert.deepEqual(r.calls.write(id, 'more work'), { ok: true }); r.tick(60000); },
      'one after a state that could not be read': (r, id) => { step(r, id, 'unknown'); r.tick(60000); },
    };
    let n = 30;
    for (const [what, act] of Object.entries(cases)) {
      const id = `pty${n++}`;
      const { r } = ended(id);
      act(r, id);
      assert.deepEqual(step(r, id, 'attention'), { paneId: id, state: 'needs_you' }, what);
      assert.equal(r.calls.status(id).state, 'needs_you', what);
    }
    const edge = ended('pty42').r;
    edge.tick(IDLE_REMINDER_MIN_MS);
    assert.equal(step(edge, 'pty42', 'attention'), null, 'at the limit it is the reminder');
    assert.equal(IDLE_REMINDER_MIN_MS, 45000);
    {
      const blind = ended('pty43', { eventAtThrows: true }).r;
      blind.tick(60000);
      assert.deepEqual(step(blind, 'pty43', 'attention'), { paneId: 'pty43', state: 'needs_you' }, 'with no event time nothing is taken for the reminder');
      assert.equal(blind.logs.filter((l) => /event times can't be read/.test(l)).length, 1, 'said once');
    }
    const fresh = rig();
    fresh.calls.noteLanePane('pty40', FIELDS);
    step(fresh, 'pty40', 'idle');
    fresh.tick(60000);
    assert.deepEqual(step(fresh, 'pty40', 'attention'), { paneId: 'pty40', state: 'needs_you' }, 'a pane that never ran a turn');
    const { r } = ended('pty41');
    r.tick(60000);
    step(r, 'pty41', 'attention');
    r.calls.noteLanePane('pty41', FIELDS);
    assert.equal(r.calls.status('pty41').state, 'needs_you', 'a pane id used again starts afresh');
  });

  await test('a brief for a lane that finished a minute ago is typed, on the real send path; one for a question is queued', async () => {
    for (const [what, delivery] of [['reminder', 'delivered'], ['question', 'queued_waiting_on_you']]) {
      const { r } = ended('pty50');
      if (what === 'question') step(r, 'pty50', 'working');
      r.tick(60000);
      step(r, 'pty50', 'attention');
      const sent = [];
      const sendPath = createSendPath({
        write: (id, data) => r.calls.write(id, data), log: { append: () => ({ ok: true }) }, onNotDelivered: () => {},
        isPaused: () => false, sleep: async () => { r.tick(250); },
      });
      const adapter = { status: async (id) => r.calls.status(id), send: async (id, text) => { sent.push(text); r.calls.write(id, text); r.tick(100); step(r, id, 'working'); return {}; } };
      const res = await sendPath.send(adapter, 'pty50', 'the next brief');
      assert.equal(res.delivery, delivery, what);
      assert.equal(sent.length, what === 'reminder' ? 1 : 0, what);
    }
  });

  await test('a question after the reminder is seen, though nothing said that the new turn began; no Enter goes into it', async () => {
    const { r } = ended('pty51');
    r.tick(60000);
    step(r, 'pty51', 'attention');
    let polls = 0;
    const sendPath = createSendPath({
      write: (id, data) => r.calls.write(id, data), log: { append: () => ({ ok: true }) }, onNotDelivered: () => {}, isPaused: () => false,
      sleep: async () => { r.tick(250); if (++polls === 40) step(r, 'pty51', 'attention'); }, // its hooks were lost, and it asks after 10 s
    });
    const adapter = { status: async (id) => r.calls.status(id), send: async (id, text) => { r.calls.write(id, text); return {}; } };
    await sendPath.send(adapter, 'pty51', 'the next brief');
    assert.equal(r.calls.status('pty51').state, 'needs_you');
    assert.equal(r.writes.filter((w) => w.data === '\r').length, 1, 'the one retry before the question came, and none after it');
    assert.equal((await sendPath.send(adapter, 'pty51', 'one more')).delivery, 'queued_waiting_on_you');
  });

  await test('the hook messages a real Claude Code sends, through the real pane-status registry', () => {
    let t = Date.parse('2026-12-24T12:00:00.000Z');
    const registry = createPaneStatusRegistry({ now: () => t, randomToken: () => 'a'.repeat(64), crypto, isVersionSupported: () => true });
    registry.setOverrideReason(null);
    const calls = createLanePaneCalls({ writeDirect: () => ({ ok: true }), viewFor: registry.viewFor, now: () => t, eventAt: (id) => registry.stats().panes.find((s) => s.paneId === id).lastEventAt });
    calls.noteLanePane('pty60', FIELDS);
    const { token } = registry.enroll('pty60');
    // The order and kinds of a recorded session: a permission prompt, then the idle reminder (PR #1105's recording).
    const hook = (e, after) => { t += after; assert.equal(registry.applyMessage({ e, t: token }).ok, true); calls.stateChange(registry.viewFor('pty60')); return calls.status('pty60').state; };
    assert.deepEqual([
      hook('SessionStart', 0), hook('UserPromptSubmit', 1000), hook('PreToolUse', 1000), hook('Notification', 6000),
      hook('PreToolUse', 90000), hook('PostToolUse', 1000), hook('Stop', 1000), hook('Notification', 60000),
      hook('UserPromptSubmit', 600000), hook('PreToolUse', 1000), hook('Notification', 6000),
    ], ['starting', 'working', 'working', 'needs_you', 'working', 'working', 'turn_ended', 'turn_ended', 'working', 'working', 'needs_you']);
  });

  // An Esc from Mako (the Composer's interrupt, or Pause all) ends a turn, and Claude Code sends no hook for it:
  // pane-status says "working" for good (docs/COMPOSER-CONTRACTS.md; measured with a real Claude Code).
  const STALE = { state: 'unknown', reason: 'stale' };
  function escaped(id) {
    const r = rig();
    r.calls.noteLanePane(id, FIELDS);
    step(r, id, 'working');
    r.tick(5000);
    again(r, id);
    assert.deepEqual(r.calls.write(id, '\u001b'), { ok: true });
    return r;
  }

  await test('a lane Mako interrupted counts as finished after 10 quiet seconds, and stays so', () => {
    const r = escaped('pty70');
    r.tick(ESC_SETTLE_MS - 1);
    assert.equal(again(r, 'pty70'), null, 'not at once: a question may still be on its way');
    assert.equal(r.calls.status('pty70').state, 'working');
    r.tick(1);
    assert.deepEqual(again(r, 'pty70'), { paneId: 'pty70', state: 'turn_ended' });
    const { since } = r.calls.status('pty70');
    r.tick(130000);
    r.views.set('pty70', { paneId: 'pty70', ...STALE });
    assert.equal(again(r, 'pty70'), null, 'pane-status ages "working" out after 2 minutes: still finished');
    assert.deepEqual([r.calls.status('pty70').state, r.calls.status('pty70').since], ['turn_ended', since]);
    assert.equal(r.logs.length, 1, 'Logs says once why');
    assert.match(r.logs[0], /pty70.*Esc/);
    assert.deepEqual(step(r, 'pty70', 'working'), { paneId: 'pty70', state: 'working' }, 'its next turn is seen');
    r.tick(60000);
    assert.equal(again(r, 'pty70'), null, 'and the old Esc says nothing about it');
    assert.equal(r.calls.status('pty70').state, 'working');
  });

  await test('Claude\'s idle reminder after an Esc leaves it finished; anything else that comes is believed', () => {
    const a = escaped('pty71');
    a.tick(ESC_SETTLE_MS);
    again(a, 'pty71');
    a.tick(50000);
    assert.equal(step(a, 'pty71', 'attention'), null, 'the reminder');
    assert.equal(a.calls.status('pty71').state, 'turn_ended');
    for (const [id, state, mapped] of [['pty72', 'attention', 'needs_you'], ['pty73', 'working', 'working'], ['pty74', 'exited', 'gone']]) {
      const r = escaped(id);
      r.tick(6000);
      step(r, id, state);
      r.tick(20000);
      again(r, id);
      assert.equal(r.calls.status(id).state, mapped, `${state} 6 s after the Esc`);
    }
    const late = escaped('pty75');
    late.tick(1000);
    step(late, 'pty75', 'working');
    late.tick(ESC_SETTLE_MS);
    assert.deepEqual(again(late, 'pty75'), { paneId: 'pty75', state: 'turn_ended' }, 'a message of the old turn that was still on its way');
  });

  await test('only an Esc that went into a working lane counts, and only while event times can be read', () => {
    const quiet = (r, id) => { r.tick(60000); again(r, id); return r.calls.status(id).state; };
    const typed = rig();
    typed.calls.noteLanePane('pty76', FIELDS);
    step(typed, 'pty76', 'working');
    typed.calls.write('pty76', 'words');
    assert.equal(quiet(typed, 'pty76'), 'working', 'no Esc');
    const failed = rig({ writeDirect: () => ({ ok: false, reason: 'x' }) });
    failed.calls.noteLanePane('pty77', FIELDS);
    step(failed, 'pty77', 'working');
    failed.calls.write('pty77', '\u001b');
    assert.equal(quiet(failed, 'pty77'), 'working', 'the Esc did not go in');
    const asked = rig();
    asked.calls.noteLanePane('pty78', FIELDS);
    step(asked, 'pty78', 'attention');
    asked.calls.write('pty78', '\u001b');
    assert.equal(quiet(asked, 'pty78'), 'needs_you', 'an Esc into a question: another may be behind it, so it still waits for Blue');
    const blind = rig({ eventAtThrows: true });
    blind.calls.noteLanePane('pty79', FIELDS);
    step(blind, 'pty79', 'working');
    blind.calls.write('pty79', '\u001b');
    assert.equal(quiet(blind, 'pty79'), 'working', 'no event times: nothing is assumed');
  });

  await test('the next brief for an interrupted lane is typed, on the real send path, and confirmed by its own hook', async () => {
    const r = escaped('pty80');
    const sendPath = createSendPath({
      write: (id, data) => r.calls.write(id, data), log: { append: () => ({ ok: true }) }, onNotDelivered: () => {}, isPaused: () => false,
      sleep: async () => { r.tick(250); again(r, 'pty80'); },
    });
    let hooks = true;
    const adapter = { status: async (id) => r.calls.status(id), send: async (id, text) => { r.calls.write(id, text); r.tick(100); if (hooks) step(r, id, 'working'); return {}; } };
    assert.equal((await sendPath.send(adapter, 'pty80', 'the next brief')).delivery, 'queued_waiting_on_you', 'right after the Esc it is queued');
    r.tick(ESC_SETTLE_MS);
    const change = again(r, 'pty80');
    assert.deepEqual(change, { paneId: 'pty80', state: 'turn_ended' });
    assert.equal((await sendPath.deliverQueued('pty80', change.state)).delivery, 'delivered', 'and goes in at the next look');
    assert.equal(r.writes.filter((w) => w.data === 'the next brief').length, 1);
    r.calls.write('pty80', '\u001b');
    r.tick(ESC_SETTLE_MS);
    again(r, 'pty80');
    hooks = false;
    await assert.rejects(() => sendPath.send(adapter, 'pty80', 'a brief nobody took'), (e) => e.code === 'submit_not_confirmed', 'the old "working" never confirms a new brief');
  });

  await test('interrupt, or Pause all and Resume all, then a new brief: it goes in, through the real app, core, send path and pane status', async () => {
    for (const how of ['interrupt', 'pause']) {
      const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mako-esc-'));
      let t = Date.parse('2026-12-24T12:00:00.000Z');
      const registry = createPaneStatusRegistry({ now: () => t, randomToken: () => 'b'.repeat(64), crypto, isVersionSupported: () => true });
      registry.setOverrideReason(null);
      const log = createEventLog({ dir });
      const pasted = [], undelivered = [], events = [];
      let token = null, app = null;
      const publish = () => { const c = calls.stateChange(registry.viewFor('pty90')); return c && app.onPaneState(c.paneId, c.state); };
      const hook = (e) => { assert.equal(registry.applyMessage({ e, t: token }).ok, true); return publish(); };
      const calls = createLanePaneCalls({
        // A real Claude Code: a paste starts a turn and its hook, an Esc ends the turn without one.
        writeDirect: (id, data) => { if (data.startsWith('\u001b[200~')) { pasted.push(data); t += 100; hook('UserPromptSubmit'); } return { ok: true }; },
        viewFor: registry.viewFor, now: () => t, readStore: () => ({ state: 'none', why: 'not_received' }),
        eventAt: (id) => registry.stats().panes.find((s) => s.paneId === id).lastEventAt,
      });
      app = createComposerApp({
        net: require('node:net'), platform: process.platform === 'win32' ? 'win32' : 'linux', socketDir: dir, log: () => {},
        makeGuard: () => createLlmGuard({ masker: createSecretMasker(), detector: { status: () => ({ state: 'ready', reason: null }), async reload() {}, async load() {},
          async classify(inputs) { return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0.001, tier2Available: true, tier2SkipReason: null, coverageDegraded: false })); } } }),
        getEventLog: () => ({ log, records: log.readBack().records }), getSafePhrase: () => null, paneCalls: calls,
        launch: async (req) => { calls.noteLanePane('pty90', { model: req.model, effort: req.effort, tier: req.tier }); token = registry.enroll('pty90').token; hook('SessionStart'); return { ok: true, pane_id: 'pty90' }; },
        mintSessionId: () => '00000000-0000-4000-8000-000000000001', fencedRoles: new Set(), repos: () => ['AgentCommandCenter'],
        buildMode: () => require('../build-mode').effectiveMode({ mode: 'steady' }, new Date(t)),
        sleep: async (ms) => { t += ms; }, now: () => new Date(t), notify: () => {}, onNotDelivered: (i) => undelivered.push(i), onEvent: (e) => events.push(e.type),
      });
      try {
        assert.equal((await app.start()).ok, true);
        const core = app.core();
        const plan = (await core.handle('c1', 'propose_plan', { task_id: 'login-page', title: 'A task', repo: 'AgentCommandCenter',
          lanes: [{ lane_id: 'l1', does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: ['app/a.js'], check: 'tests pass', tier: 1, context: 'the brief' }] })).ok.plan_id;
        await core.handle('c1', 'start_pane', { plan_id: plan, lane_id: 'l1' });
        const brief = (text) => core.handle('c1', 'send_brief', { pane_id: 'pty90', brief: `${text} ${'a'.repeat(200)}`, done_checks: ['the tests pass'] });
        assert.equal((await brief('First')).ok.delivery, 'delivered');
        t += 60000;
        if (how === 'interrupt') assert.equal((await core.handle('c1', 'interrupt', { pane_id: 'pty90' })).ok.sent, 'esc');
        else { await core.pauseAll('button'); t += 3000; await core.resumeAll('button'); }
        assert.equal((await brief('Second')).ok.delivery, 'queued_waiting_on_you', `${how}: just after the Esc it waits`);
        for (let i = 0; i < 4; i++) { t += 5000; await publish(); } // pane-status's heartbeat
        assert.equal(pasted.length, 2, `${how}: then it goes in by itself`);
        assert.ok(pasted[1].includes('Second'));
        assert.equal(undelivered.length, 0);
        assert.ok(!events.includes('rebrief_allowed') && !events.includes('lane_failed'), `${how}: and the stopped turn is no failure`);
      } finally { await app.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });

  // ---- the wiring in app/main.js --------------------------------------------------------------
  await test('main.js gives the Composer these calls, on its one write primitive and pane-status\'s view', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
    const at = main.indexOf('const lanePaneCalls = createLanePaneCalls({');
    assert.ok(at !== -1);
    const block = main.slice(at, main.indexOf('\n});', at));
    assert.match(block, /admissionPtyBoundary\.writeDirect\(paneId, data\)/, 'the one production write primitive');
    assert.match(block, /eventAt: \(paneId\) => \{[^}]*registry\.stats\(\)/, 'the event time that tells the idle reminder from a question');
    assert.match(block, /paneStatus\.registry \? paneStatus\.registry\.viewFor\(paneId\) : null/);
    assert.doesNotMatch(block, /ptys\.get|\.write\(/, 'no PTY handle is written here directly');
    assert.match(main, /paneCalls: \{ write: lanePaneCalls\.write, status: lanePaneCalls\.status, readReceipt: lanePaneCalls\.readReceipt \}/);
    assert.ok(at < main.indexOf('const lanePtyStart = createLanePtyStart({'));
  });

  console.log(`lane-pane-calls: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
