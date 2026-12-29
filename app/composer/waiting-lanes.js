'use strict';

// S80 (docs/COMPOSER-V1.md V5 and V14 item 5): a lane that waits for others is not forgotten without a
// word when Mako stops.
//
// The Composer's plans live in memory only. A lane that ran has its start in the event log, so the
// restart card names it (recovery.js). A lane that still waited (`after`, lane-after.js) had left nothing
// there. So:
//   1. createWaitRecorder writes one `waiting` record when such a lane begins to wait;
//   2. at the next start-up, waitingAtStop finds the lanes that never started, and tellLost writes one
//      `lost` record for each, which the brain tab's conversation draws. Each is told once.
// Nothing is started again: the brief and Blue's approval went with the plan, so he asks for it again.
//
// Nothing calls createWaitRecorder yet: composer-app.js will feed it beside lane-after.js. The start-up
// half is live (startup.js) and finds nothing until then.

const { sliceWhole } = require('../slice-whole');

const MAX_PLANS = 200; // as lane-after.js
// What lane-after.js says of a lane that has no start on record. `starting` is left out: its start is.
const WAITING_STATES = new Set(['waiting', 'not_started', 'needs_you', 'paused']);

const laneKey = (r) => `${r.task_id}\u0000${r.lane_id}`;
const errText = (e) => sliceWhole(String((e && e.message) || e), 300);

/**
 * createWaitRecorder({ append, log }) -> { onEvent }
 *
 *   append(event)   the event log's append: { ok } or { ok: false, reason }
 *   log(line)       the app's error log
 *   onEvent(event)  every event of the dispatch core (for `plan_proposed`) and of lane-after.js (for
 *                   `lane_after`). A record that can't be written is tried again at the next event.
 */
function createWaitRecorder(deps) {
  const d = deps || {};
  for (const n of ['append', 'log']) if (typeof d[n] !== 'function') throw new TypeError(`waiting-lanes needs ${n}`);
  const plans = new Map(); // plan_id -> Map(lane_id -> { task_id, lane_id, after, owed, said })
  const say = (line) => { try { d.log(`[composer] waiting-lanes: ${line}`); } catch { /* the error log itself failed */ } };

  function write(e) {
    let res;
    try { res = d.append({ kind: 'waiting', state: 'waiting', task_id: e.task_id, lane_id: e.lane_id, after: e.after }); } catch (err) { res = { ok: false, reason: errText(err) }; }
    if (res && res.ok) { e.owed = false; return true; }
    if (!e.said) say(`${e.lane_id} of ${e.task_id} waits, but that could not be recorded (${(res && res.reason) || 'no reason given'}); a restart would forget it`);
    e.said = true;
    return false;
  }

  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'plan_proposed' && ev.plan && Array.isArray(ev.plan.lanes)) {
      const lanes = new Map();
      for (const l of ev.plan.lanes) {
        if (Array.isArray(l.after) && l.after.length) lanes.set(l.lane_id, { task_id: ev.plan.task_id, lane_id: l.lane_id, after: [...new Set(l.after)], owed: null, said: false });
      }
      if (lanes.size) plans.set(ev.plan_id, lanes);
      while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value);
    } else if (ev.type === 'lane_after') {
      const lanes = plans.get(ev.plan_id);
      const e = lanes && lanes.get(ev.lane_id);
      // A start has its own record, so nothing is owed for that lane any more.
      if (e && (ev.state === 'started' || ev.state === 'starting')) { lanes.delete(ev.lane_id); if (!lanes.size) plans.delete(ev.plan_id); }
      else if (e && e.owed === null && WAITING_STATES.has(ev.state)) e.owed = true;
    }
    for (const lanes of plans.values()) for (const e of lanes.values()) if (e.owed && !write(e)) return;
  }

  return { onEvent };
}

/**
 * waitingAtStop(records, card) -> [{ task_id, lane_id, after, since }]
 *
 * The lanes whose last word in the log is that they wait. A start, a drop, or a `lost` record already
 * written ends that. A lane on the recovery card (a start that never got its pane) is left to the card.
 */
function waitingAtStop(records, card) {
  const open = new Map();
  for (const r of Array.isArray(records) ? records : []) {
    if (r.kind === 'waiting' && r.state === 'waiting') {
      open.delete(laneKey(r)); // the newest wait counts, in its own place
      open.set(laneKey(r), { task_id: r.task_id, lane_id: r.lane_id, after: r.after.slice(), since: r.at });
    } else if (r.kind === 'waiting' || r.kind === 'drop' || (r.kind === 'intent' && (r.action === 'start' || r.action === 'resume'))) open.delete(laneKey(r));
  }
  for (const t of (card && card.tasks) || []) open.delete(laneKey(t));
  return [...open.values()];
}

/**
 * tellLost(rows, { append, say }) -> how many were recorded
 *
 * One `lost` record per lane, and one line each in the error log. One that can't be written is told again
 * at the next start-up, since its `waiting` record still stands.
 */
function tellLost(rows, { append, say }) {
  let told = 0;
  for (const w of rows) {
    say(`[composer] ${w.lane_id} of ${w.task_id} never started: it was to start after ${w.after.join(', ')}, and Mako stopped first`);
    let res;
    try { res = append({ kind: 'waiting', state: 'lost', task_id: w.task_id, lane_id: w.lane_id, after: w.after }); } catch (e) { res = { ok: false, reason: errText(e) }; }
    if (res && res.ok) told += 1;
    else say(`[composer] that could not be shown on the brain tab (${(res && res.reason) || 'no reason given'}); Mako says it again at its next start`);
  }
  return told;
}

module.exports = { MAX_PLANS, WAITING_STATES, createWaitRecorder, waitingAtStop, tellLost };
