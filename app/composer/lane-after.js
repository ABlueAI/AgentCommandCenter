'use strict';

// S80 (docs/COMPOSER-V1.md V14 item 5): a lane that waits for others (`after` on the plan) is started by
// the app once each of them has ended done. Nothing calls this yet: composer-app.js will feed it.
//
//   const after = createLaneAfter(deps)
//   after.onEvent(event)   every event the dispatch core sends (its onEvent): plans, Blue's approvals,
//                          a lane stopped for writing outside its files
//   after.poke(plan_id, lane_id)   Blue typed the safe phrase for that lane
//   after.tick()           on the app's timer, one at a time: reads the lanes waited for, starts what may
//                          start. Never rejects; a fault is told like any other reason
//   after.view()           [{ caller_id, plan_id, lane_id, state, reason, note }]
//
// It holds no rule of its own about who may start: `start` is the dispatch core's own start_pane, with
// every check it makes (Pause all, tier, the injection guard, S92's tags, the lane check, the 3-agent
// count, the build mode). So Tier 1 starts by itself, Tier 2 waits for Blue's "start" and Tier 3 for
// the phrase. This file only decides that the lanes waited for are done:
//   done     the turn has ended, its receipt is readable and says done, the claim check found no
//            mismatch, and the lane is neither held nor stopped
//   not yet  not started, still working, or ended moments ago with its receipt still on its way
//   blocked  failed, no receipt, unreadable, a mismatch, held or stopped: "not started: <reason>". It
//            is read again, so a retry that ends done frees the lane
// A receipt read runs the claim check and LLM Guard, so a verdict is kept for the turn it was read in:
// a done one until the pane's state changes, any other for REREAD_MS.
// Reasons are fixed text and lane ids, never a worker's words.
//
// deps:
//   panes()             the core's snapshot().panes: [{ pane_id, caller_id, plan_id, lane_id }]
//   status(pane_id)     the adapter's status: { state, since }
//   receipt(pane_id)    the adapter's receipt answer. Read here, not through read_receipt, so nothing
//                       reaches the Composer's turn
//   laneHeld(pane_id)   the core's: why the lane is held for Blue, or null
//   isPaused()          the core's; a throw counts as paused
//   start(caller_id, { plan_id, lane_id })   core.handle(caller_id, 'start_pane', ...)
//   tell(event)         { type: 'lane_after', ...one view() entry }, only when it changed; a started one
//                       also has pane_id, and not_checked: the lanes whose claims nothing cross-checked
//   now()               ms

const { sliceWhole } = require('../slice-whole');
const { RECEIPT_GRACE_MS } = require('./lane-watch');

const RETRY_MS = 5 * 60 * 1000;
const REREAD_MS = 60 * 1000;
const READ_LIMIT_MS = 10 * 1000; // a status or receipt with no answer by then counts as unreadable
// Refusals only Blue's own act can lift: tried again after it, never on the timer.
const NEEDS_BLUE = new Set(['tier_needs_start', 'tier_needs_phrase', 'untrusted_needs_blue', 'runtime_mode_escalation_denied', 'model_needs_ask', 'phrase_check_unavailable']);
const MAX_PLANS = 200;

// What the card says on every such lane until a lane can start from another's branch (PR #1025).
const noteFor = (after) => `It starts without the work of ${after.join(', ')}: that work is not in its folder yet.`;

function createLaneAfter(deps) {
  const d = deps || {};
  for (const n of ['panes', 'status', 'receipt', 'laneHeld', 'isPaused', 'start', 'tell', 'now']) {
    if (typeof d[n] !== 'function') throw new TypeError(`lane-after needs ${n}`);
  }
  const plans = new Map(); // plan_id -> { caller_id, waiting: Map(lane_id -> entry) }
  const stopped = new Set(); // pane ids stopped for writing outside their files
  const endedAt = new Map(); // pane_id -> when its turn was first seen ended without a receipt
  const verdicts = new Map(); // pane_id -> { turn, at, v }: the last receipt judged
  const limitMs = Number.isInteger(d.readLimitMs) ? d.readLimitMs : READ_LIMIT_MS;
  function timed(call) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), limitMs); });
    return Promise.race([Promise.resolve().then(call), late]).finally(() => clearTimeout(timer));
  }

  const viewOf = (planId, p, e) => ({ caller_id: p.caller_id, plan_id: planId, lane_id: e.lane_id, state: e.state, reason: e.reason, note: e.note });

  function set(planId, p, e, state, reason, extra) {
    if (e.state === state && e.reason === reason) return;
    e.state = state;
    e.reason = reason;
    try { d.tell({ type: 'lane_after', ...viewOf(planId, p, e), ...(extra || {}) }); } catch { /* view() still holds it */ }
  }

  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'plan_proposed' && ev.plan && Array.isArray(ev.plan.lanes)) {
      const waiting = new Map();
      for (const l of ev.plan.lanes) {
        if (!Array.isArray(l.after) || !l.after.length) continue;
        const after = [...new Set(l.after)];
        // proposed: nothing starts a plan whose first lane was never started, so nothing is said yet.
        waiting.set(l.lane_id, { lane_id: l.lane_id, after, note: noteFor(after), state: 'proposed', reason: null, tried: null, blue: 0 });
      }
      if (waiting.size) plans.set(ev.plan_id, { caller_id: ev.caller_id, waiting });
      while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value);
    } else if (ev.type === 'approved' && Array.isArray(ev.lanes)) {
      for (const id of ev.lanes) poke(ev.plan_id, id);
    } else if (ev.type === 'lane_stopped') stopped.add(ev.pane_id);
  }

  function poke(planId, laneId) {
    const p = plans.get(planId);
    const e = p && p.waiting.get(laneId);
    if (e) e.blue += 1;
  }

  // -> { is: 'done' | 'not_yet' | 'blocked', why }
  async function judge(laneId, pane) {
    const not = (is, why) => ({ is, why });
    if (!pane) return not('not_yet', `${laneId} has not started`);
    const id = pane.pane_id;
    if (stopped.has(id)) return not('blocked', `${laneId} was stopped for writing outside its files`);
    if (d.laneHeld(id)) return not('blocked', `${laneId} is held for you`);
    let state = 'unknown';
    let since;
    try { ({ state, since } = await timed(() => d.status(id))); } catch { /* unknown */ }
    if (state !== 'turn_ended' && state !== 'gone') { endedAt.delete(id); verdicts.delete(id); return not('not_yet', state === 'unknown' ? `the state of ${laneId} can't be read` : `${laneId} has not finished`); }
    const turn = `${state}|${since}`;
    const kept = verdicts.get(id);
    if (kept && kept.turn === turn && (kept.v.is === 'done' || d.now() - kept.at < REREAD_MS)) return kept.v;
    const v = await readVerdict(laneId, id, state, not);
    if (v.is !== 'not_yet') verdicts.set(id, { turn, at: d.now(), v });
    return v;
  }

  async function readVerdict(laneId, id, state, not) {
    let r;
    try { r = await timed(() => d.receipt(id)); } catch { r = null; }
    if (!r || r.why === 'read_error') return not('blocked', `the receipt of ${laneId} can't be read now`);
    if (r.receipt_state === 'none') {
      if (!endedAt.has(id)) endedAt.set(id, d.now());
      return state === 'turn_ended' && d.now() - endedAt.get(id) < RECEIPT_GRACE_MS ? not('not_yet', `${laneId} has just ended`) : not('blocked', `${laneId} left no receipt`);
    }
    endedAt.delete(id);
    if (r.receipt_state !== 'ok' || !r.receipt) return not('blocked', `the receipt of ${laneId} is unreadable`);
    if (r.receipt.outcome !== 'done') return not('blocked', `${laneId} failed`);
    if (r.claim_check && r.claim_check.state === 'mismatch') return not('blocked', `the receipt of ${laneId} does not match git or CI`);
    return { ...not('done', null), lane: laneId, checked: !!r.claim_check && r.claim_check.state === 'match' };
  }

  // Which panes are open: a start refused for the 3-agent count may go in once one has closed.
  async function paneKey(all) {
    const gone = await Promise.all(all.map((x) => timed(() => d.status(x.pane_id)).then((st) => (st.state === 'gone' ? 0 : 1), () => 1)));
    return `${all.length}|${gone.reduce((a, b) => a + b, 0)}`;
  }

  async function one(planId, p, e, all) {
    const paneOf = (lane) => all.find((x) => x.plan_id === planId && x.lane_id === lane);
    if (paneOf(e.lane_id)) { p.waiting.delete(e.lane_id); return; } // Blue or the Composer started it
    if (!all.some((x) => x.plan_id === planId)) return;
    const seen = [];
    for (const lane of e.after) seen.push(await judge(lane, paneOf(lane)));
    const blocked = seen.filter((s) => s.is === 'blocked');
    if (blocked.length) { e.tried = null; set(planId, p, e, 'not_started', `not started: ${blocked.map((s) => s.why).join('; ')}`); return; }
    const open = seen.filter((s) => s.is === 'not_yet');
    if (open.length) { e.tried = null; set(planId, p, e, 'waiting', open.map((s) => s.why).join('; ')); return; }
    if (paused()) { set(planId, p, e, 'paused', 'Pause all is on'); return; }
    // A refused start is asked for again when Blue acted on it or a pane opened or closed; one that waits
    // for no act of his also every RETRY_MS. Each refusal is written to the event log, so not each tick.
    const key = `${e.blue}|${await paneKey(all)}`;
    if (e.tried && e.tried.key === key && (e.tried.blue || d.now() - e.tried.at < RETRY_MS)) return;
    let res;
    try { res = await d.start(p.caller_id, { plan_id: planId, lane_id: e.lane_id }); } catch { res = null; }
    if (res && res.ok) {
      set(planId, p, e, 'started', null, { pane_id: res.ok.pane_id, not_checked: seen.filter((s) => !s.checked).map((s) => s.lane) });
      p.waiting.delete(e.lane_id);
      return;
    }
    const code = res && res.refusal && res.refusal.code;
    if (code === 'paused') { set(planId, p, e, 'paused', 'Pause all is on'); return; }
    const blue = NEEDS_BLUE.has(code);
    e.tried = { key, at: d.now(), blue };
    set(planId, p, e, blue ? 'needs_you' : 'not_started', code ? sliceWhole(`not started: ${res.refusal.message}`, 300) : 'not started: Mako met a fault');
  }

  const paused = () => { try { return d.isPaused() !== false; } catch { return true; } };

  let running = null;
  async function pass() {
    for (const [planId, p] of [...plans]) {
      for (const e of [...p.waiting.values()]) {
        try { await one(planId, p, e, d.panes()); } catch { set(planId, p, e, 'not_started', 'not started: Mako met a fault'); }
      }
      if (!p.waiting.size) plans.delete(planId);
    }
  }

  return {
    onEvent,
    poke,
    tick() {
      if (!running) running = pass().finally(() => { running = null; });
      return running;
    },
    view: () => [...plans].flatMap(([id, p]) => [...p.waiting.values()].filter((e) => e.state !== 'proposed').map((e) => viewOf(id, p, e))),
  };
}

module.exports = { createLaneAfter, noteFor, RETRY_MS, REREAD_MS, NEEDS_BLUE };
