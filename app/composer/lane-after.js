'use strict';

// S80 (docs/COMPOSER-V1.md V14 item 5): a lane that waits for others (`after` on the plan) is started by
// the app once each of them has ended done. composer-app.js feeds it through lane-after-wiring.js.
//
//   const after = createLaneAfter(deps)
//   after.onEvent(event)   every event the dispatch core sends (its onEvent): plans, Blue's approvals,
//                          a lane stopped for writing outside its files, a claim check's result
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
// a done one until the pane's state changes, any other for REREAD_MS. A pane seen closed is read once
// more: it may have worked again unseen before it closed. A mismatch found once is lifted only by a check
// that matches or by new work, never by a check that could not run. The core reads receipts too, so a
// mismatch or a match it found counts the same (coreBad says how its silence is read). Held, stopped, a mismatch
// and the turn itself are looked at again right before the start.
// Reasons are fixed text and lane ids, never a worker's words.
//
// deps:
//   panes()             the core's snapshot().panes: [{ pane_id, caller_id, plan_id, lane_id }]
//   status(pane_id)     the adapter's status: { state, since }
//   receipt(pane_id)    the adapter's receipt answer. Read here, not through read_receipt, so nothing
//                       reaches the Composer's turn. Its claim check may take minutes (git, GitHub): the
//                       lane says so and the other lanes go on; it is never read twice at once
//   laneHeld(pane_id)   the core's: why the lane is held for Blue, or null. The core sets it when it counts
//                       the turn itself, so the wiring calls tick() after the core's own tickWatch(). A turn
//                       that ended within RECEIPT_GRACE_MS may not be counted yet
//   isPaused()          the core's; a throw counts as paused
//   start(caller_id, { plan_id, lane_id })   core.handle(caller_id, 'start_pane', ...)
//   tell(event)         { type: 'lane_after', ...one view() entry }, only when it changed; a started one
//                       also has pane_id and, when this file started it, not_checked: the lanes whose
//                       claims nothing cross-checked. One that throws is told again at the next tick.
//                       Also { type: 'warning', pane_id, warnings } from a receipt read, told once
//   log(line)           Logs: a caught error, with what was being done
//   now()               ms

const { sliceWhole } = require('../slice-whole');
const { RECEIPT_GRACE_MS } = require('./lane-watch');

const RETRY_MS = 5 * 60 * 1000;
const REREAD_MS = 60 * 1000;
const READ_LIMIT_MS = 10 * 1000; // a status with no answer by then counts as unreadable; a receipt goes on being read
const START_SLOW_MS = 60 * 1000; // a start that takes longer no longer holds the other lanes
// Refusals the core makes before any launch, which can pass by themselves: tried again when a pane opens,
// closes or ends its turn, and every RETRY_MS. Any other, a failed launch or a fault included, waits for Blue: after
// a failed launch a pane may be running that Mako doesn't know of, so it is never tried again unasked.
const PASSING = new Set(['agent_cap_reached', 'build_mode_limit', 'build_mode_unreadable', 'lane_conflict', 'runtime_mode_escalation_denied']);
const NEEDS_BLUE = new Set(['tier_needs_start', 'tier_needs_phrase', 'untrusted_needs_blue', 'runtime_mode_escalation_denied', 'model_needs_ask', 'phrase_check_unavailable', 'launcher_guard_denied']);
const MAX_PLANS = 200;

// What the card says on every such lane until a lane can start from another's branch (PR #1025).
const noteFor = (after) => `It starts without the work of ${after.join(', ')}: that work is not in its folder yet.`;

function createLaneAfter(deps) {
  const d = deps || {};
  for (const n of ['panes', 'status', 'receipt', 'laneHeld', 'isPaused', 'start', 'tell', 'log', 'now']) {
    if (typeof d[n] !== 'function') throw new TypeError(`lane-after needs ${n}`);
  }
  const readLimitMs = Number.isInteger(d.readLimitMs) ? d.readLimitMs : READ_LIMIT_MS;
  const startSlowMs = Number.isInteger(d.startSlowMs) ? d.startSlowMs : START_SLOW_MS;
  const plans = new Map(); // plan_id -> { caller_id, waiting: Map(lane_id -> entry) }
  const stopped = new Set(); // pane ids stopped for writing outside their files
  const endedAt = new Map(); // pane_id -> when its turn was first seen ended without a receipt
  const reading = new Map(); // pane_id -> { turn, p }: a receipt read under way
  const work = new Map(); // pane_id -> how often it was seen at work
  const mismatched = new Map(); // pane_id -> the turn whose claims did not match, until a match or new work
  const coreFound = new Map(); // pane_id -> { last, work, turn, lifted }: a mismatch the core reported; its last result since, the work
  //                             seen by then, the turn it is about, and the turn (and liftedWork) a check here matched
  const verdicts = new Map(); // pane_id -> { turn, at, v }: the last receipt judged

  const fault = (what, e) => { try { d.log(`[composer] lane-after: ${what} (${sliceWhole(String((e && (e.stack || e.message)) || e), 400)})`); } catch { /* the reason on the card still says it */ } };
  function delay(ms) {
    let timer;
    return { done: new Promise((res) => { timer = setTimeout(res, ms, 'slow'); }), clear: () => clearTimeout(timer) };
  }
  async function timed(call) {
    const t = delay(readLimitMs);
    try {
      const r = await Promise.race([Promise.resolve().then(call).then((value) => ({ value })), t.done]);
      if (r === 'slow') throw Object.assign(new Error(`no answer in ${readLimitMs} ms`), { slow: true });
      return r.value;
    } finally { t.clear(); }
  }

  const viewOf = (planId, p, e) => ({ caller_id: p.caller_id, plan_id: planId, lane_id: e.lane_id, state: e.state, reason: e.reason, note: e.note });

  function send(e) {
    try { d.tell(e.untold); e.untold = null; } catch (err) { fault('a change could not be shown', err); }
  }
  function set(planId, p, e, state, reason, extra) {
    if (e.state === state && e.reason === reason) return;
    e.state = state;
    e.reason = reason;
    e.untold = { type: 'lane_after', ...viewOf(planId, p, e), ...(extra || {}) };
    send(e);
  }

  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'plan_proposed' && ev.plan && Array.isArray(ev.plan.lanes)) {
      const waiting = new Map();
      for (const l of ev.plan.lanes) {
        if (!Array.isArray(l.after) || !l.after.length) continue;
        const after = [...new Set(l.after)];
        // proposed: nothing starts a plan whose first lane was never started, so nothing is said yet.
        waiting.set(l.lane_id, { lane_id: l.lane_id, after, note: noteFor(after), state: 'proposed', reason: null, tried: null, blue: 0, untold: null, starting: false });
      }
      if (waiting.size) plans.set(ev.plan_id, { caller_id: ev.caller_id, waiting });
      while (plans.size > MAX_PLANS) drop(ev.plan_id);
    } else if (ev.type === 'approved' && Array.isArray(ev.lanes)) {
      for (const id of ev.lanes) poke(ev.plan_id, id);
    } else if (ev.type === 'lane_stopped') stopped.add(ev.pane_id);
    else if (ev.type === 'claim_check' && ev.claim_check) coreChecked(ev.pane_id, ev.claim_check.state);
  }

  // Does a mismatch the core reported still hold in this turn? The core says nothing when its result stays
  // the same, so after new work its last result stands: another mismatch, or a check that could not run.
  // The event names no turn: it is about the one the pane is next seen in.
  function coreBad(id, turn) {
    const f = coreFound.get(id);
    if (!f) return false;
    if (f.turn === null) f.turn = turn;
    const later = (t) => turn !== 'gone' && turn !== t; // a closed pane is no new turn
    if (f.last !== 'mismatch' && (later(f.turn) || (work.get(id) || 0) !== f.work)) { coreFound.delete(id); return false; }
    if (f.lifted !== null && (later(f.lifted) || (work.get(id) || 0) !== f.liftedWork)) f.lifted = null; // new work ends a lift for good
    return f.lifted === null;
  }
  // The core's own claim check of a pane. What was judged before it is judged again.
  function coreChecked(id, state) {
    const found = coreFound.get(id);
    if (state === 'mismatch') coreFound.set(id, { last: state, work: work.get(id) || 0, turn: null, lifted: null });
    else if (state === 'match') { coreFound.delete(id); mismatched.delete(id); } else if (found) {
      if ((work.get(id) || 0) !== found.work) coreFound.delete(id);
      else found.last = state;
    }
    verdicts.delete(id);
  }

  // Too many plans: the oldest one nobody started goes first; one that runs goes only with a word.
  function drop(newest) {
    const all = [...plans].filter(([id]) => id !== newest);
    const [id, p] = all.find(([, x]) => [...x.waiting.values()].every((e) => e.state === 'proposed')) || all[0];
    for (const e of p.waiting.values()) if (e.state !== 'proposed') set(id, p, e, 'not_started', 'not started: Mako has too many plans open and no longer follows this one');
    plans.delete(id);
  }

  function poke(planId, laneId) {
    const p = plans.get(planId);
    const e = p && p.waiting.get(laneId);
    if (e) e.blue += 1;
  }

  const turnOf = (st) => (st.state === 'gone' ? 'gone' : `${st.state}|${st.since}`); // a closed pane has no `since` of its own
  const flagged = (laneId, id) => (stopped.has(id) ? `${laneId} was stopped for writing outside its files` : d.laneHeld(id) ? `${laneId} is held for you` : null);
  const not = (is, why) => ({ is, why });
  const noMatch = (laneId) => ({ ...not('blocked', `the receipt of ${laneId} does not match git or CI`), mismatch: true });

  // -> { is: 'done' | 'not_yet' | 'blocked', why }; a done one also has pane, turn, lane and checked
  async function judge(laneId, pane) {
    if (!pane) return not('not_yet', `${laneId} has not started`);
    const id = pane.pane_id;
    const flag = flagged(laneId, id);
    if (flag) return not('blocked', flag);
    let st;
    try { st = await timed(() => d.status(id)); } catch (e) { fault(`the state of pane ${id}`, e); }
    if (!st || typeof st.state !== 'string' || st.state === 'unknown') return not('not_yet', `the state of ${laneId} can't be read`);
    if (st.state !== 'turn_ended' && st.state !== 'gone') {
      // A finished pane left alone turns to `needs_you` by itself, so only work ends what was found.
      if (st.state === 'working') { work.set(id, (work.get(id) || 0) + 1); endedAt.delete(id); verdicts.delete(id); mismatched.delete(id); }
      return not('not_yet', st.state === 'stalled' ? `${laneId} has stalled` : st.state === 'needs_you' ? `${laneId} waits for you` : `${laneId} has not finished`);
    }
    const turn = turnOf(st);
    const kept = verdicts.get(id);
    if (kept && kept.turn === turn && (kept.v.is === 'done' || d.now() - kept.at < REREAD_MS)) return kept.v;
    // One read at a time: a read begun before the pane changed is waited for, then a new one is made.
    // A later ended turn is new work, seen or not; a closed pane is not.
    const bad = () => {
      if (mismatched.has(id) && turn !== 'gone' && mismatched.get(id) !== turn) mismatched.delete(id);
      return mismatched.has(id) || coreBad(id, turn);
    };
    const slow = (e) => { if (!e || !e.slow) throw e; return bad() ? noMatch(laneId) : not('not_yet', `the report of ${laneId} is still being checked`); };
    let read = reading.get(id);
    if (read && read.turn !== turn) {
      try { await timed(() => read.p); } catch (e) { return slow(e); }
      read = null;
    }
    if (!read) {
      read = { turn, p: settled(id, turn, readVerdict(laneId, id, st.state)) };
      reading.set(id, read);
    }
    let v;
    try { v = { ...await timed(() => read.p) }; } catch (e) { return slow(e); }
    reading.delete(id);
    if (bad() && v.is === 'done') v = noMatch(laneId);
    if (v.is === 'done') Object.assign(v, { pane: id, turn, lane: laneId });
    if (v.is !== 'not_yet') verdicts.set(id, { turn, at: d.now(), v });
    return v;
  }

  // What a read found is kept when it ends, whoever still waits for it, unless the pane has worked since.
  async function settled(id, turn, p) {
    const w = work.get(id) || 0;
    const found = coreFound.get(id);
    const v = await p;
    if ((work.get(id) || 0) === w) {
      if (v.mismatch) mismatched.set(id, turn);
      else if (v.checked) {
        mismatched.delete(id);
        if (found && coreFound.get(id) === found) Object.assign(found, { lifted: turn, liftedWork: w }); // not one that arrived during the read
      }
    }
    return v;
  }

  async function readVerdict(laneId, id, state) {
    let r;
    try { r = await d.receipt(id); } catch (e) {
      fault(`the receipt of pane ${id}`, e);
      return not('blocked', `the receipt of ${laneId} can't be read now`);
    }
    if (r && Array.isArray(r.warnings) && r.warnings.length) {
      try { d.tell({ type: 'warning', pane_id: id, warnings: r.warnings }); } catch (e) { fault('a warning could not be shown', e); }
    }
    if (!r || r.why === 'read_error') return not('blocked', `the receipt of ${laneId} can't be read now`);
    if (r.receipt_state === 'none') {
      if (!endedAt.has(id)) endedAt.set(id, d.now());
      return state === 'turn_ended' && d.now() - endedAt.get(id) < RECEIPT_GRACE_MS ? not('not_yet', `${laneId} has just ended`) : not('blocked', `${laneId} left no receipt`);
    }
    endedAt.delete(id);
    if (r.receipt_state !== 'ok' || !r.receipt) return not('blocked', `the receipt of ${laneId} is unreadable`);
    if (r.receipt.outcome !== 'done') return not('blocked', `${laneId} failed`);
    if (r.claim_check && r.claim_check.state === 'mismatch') return noMatch(laneId);
    return { ...not('done', null), checked: !!r.claim_check && r.claim_check.state === 'match' };
  }

  // Which panes are open, and which of them have ended their turn: a start refused for the 3-agent count
  // may go in once one has closed or finished (issue #1280).
  async function paneKey(all) {
    const states = await Promise.all(all.map((x) => timed(() => d.status(x.pane_id)).then((st) => (st.state === 'gone' ? '-' : st.state === 'turn_ended' ? 'e' : 'o'), () => 'o')));
    return states.join('');
  }

  // The lanes judged done, looked at once more with nothing awaited between this and the start.
  async function stillDone(seen) {
    const turns = await Promise.all(seen.map((s) => timed(() => d.status(s.pane)).then(turnOf, () => null)));
    for (const [i, s] of seen.entries()) {
      const flag = flagged(s.lane, s.pane);
      if (flag) return not('blocked', flag);
      if (coreBad(s.pane, s.turn)) return noMatch(s.lane);
      if (turns[i] !== s.turn) return not('not_yet', `${s.lane} changed just now; Mako looks again`);
    }
    return null;
  }

  async function one(planId, p, e) {
    if (e.untold) send(e);
    if (e.state === 'started') { if (!e.untold) p.waiting.delete(e.lane_id); return; }
    if (e.starting) return;
    const all = d.panes();
    const paneOf = (lane) => all.find((x) => x.plan_id === planId && x.lane_id === lane);
    const own = paneOf(e.lane_id);
    if (own) { // Blue or the Composer started it, or a slow start went through
      if (e.state !== 'proposed') set(planId, p, e, 'started', null, { pane_id: own.pane_id });
      if (!e.untold) p.waiting.delete(e.lane_id);
      return;
    }
    if (!all.some((x) => x.plan_id === planId)) return;
    const seen = [];
    for (const lane of e.after) seen.push(await judge(lane, paneOf(lane)));
    if (held(planId, p, e, seen)) return;
    if (paused()) { set(planId, p, e, 'paused', 'Pause all is on'); return; }
    // Each refusal is written to the event log, so a refused start is not asked for at each tick.
    const key = await paneKey(all);
    const t = e.tried;
    if (t && t.blue === e.blue && (!t.passing || (t.key === key && d.now() - t.at < RETRY_MS))) { set(planId, p, e, t.state, t.reason); return; }
    const changed = await stillDone(seen);
    if (changed) { held(planId, p, e, [changed]); return; }
    await begin(planId, p, e, key, seen.filter((s) => !s.checked).map((s) => s.lane));
  }

  // Says why the lane can't start yet; false when every lane it waits for is done.
  function held(planId, p, e, seen) {
    const blocked = seen.filter((s) => s.is === 'blocked');
    const open = seen.filter((s) => s.is === 'not_yet');
    if (!blocked.length && !open.length) return false;
    if (e.tried && e.tried.passing) e.tried = null; // any other refusal stays until Blue acts
    if (blocked.length) set(planId, p, e, 'not_started', `not started: ${blocked.map((s) => s.why).join('; ')}`);
    else set(planId, p, e, 'waiting', open.map((s) => s.why).join('; '));
    return true;
  }

  async function begin(planId, p, e, key, notChecked) {
    const blue = e.blue;
    e.starting = true;
    const asked = Promise.resolve().then(() => d.start(p.caller_id, { plan_id: planId, lane_id: e.lane_id }))
      .catch((err) => { fault(`the start of ${e.lane_id} in ${planId}`, err); return null; })
      .then((res) => { e.starting = false; answered(planId, p, e, res, { key, blue, notChecked }); });
    const t = delay(startSlowMs);
    try { if ((await Promise.race([asked, t.done])) === 'slow') set(planId, p, e, 'starting', 'the start is taking long'); } finally { t.clear(); }
  }

  function answered(planId, p, e, res, { key, blue, notChecked }) {
    if (res && res.ok) {
      set(planId, p, e, 'started', null, { pane_id: res.ok.pane_id, not_checked: notChecked });
      if (!e.untold) p.waiting.delete(e.lane_id);
      return;
    }
    const code = res && res.refusal && res.refusal.code;
    if (code === 'paused') { e.tried = null; set(planId, p, e, 'paused', 'Pause all is on'); return; }
    const state = !code || NEEDS_BLUE.has(code) || !PASSING.has(code) ? 'needs_you' : 'not_started';
    const reason = code ? sliceWhole(`not started: ${res.refusal.message}`, 300) : 'not started: Mako met a fault; check the open panes, then "start" tries again';
    // After a failed launch or a fault only a "start" given now that Blue can know of it counts.
    const launched = !code || code === 'launcher_guard_denied';
    e.tried = { key, at: d.now(), blue: launched ? e.blue : blue, passing: PASSING.has(code), state, reason };
    set(planId, p, e, state, reason);
  }

  const paused = () => { try { return d.isPaused() !== false; } catch (e) { fault('Pause all', e); return true; } };

  let running = null;
  async function pass() {
    for (const [planId, p] of [...plans]) {
      for (const e of [...p.waiting.values()]) {
        try { await one(planId, p, e); } catch (err) { fault(`${e.lane_id} in ${planId}`, err); set(planId, p, e, 'not_started', 'not started: Mako met a fault'); }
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

module.exports = { createLaneAfter, noteFor, RETRY_MS, REREAD_MS, NEEDS_BLUE, PASSING, MAX_PLANS };
