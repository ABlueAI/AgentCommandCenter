'use strict';

// S80, docs/COMPOSER-V1.md V7, V3a and V4d ("turns the node red and Mako tells Blue once"): which of the
// Composer's workers is in trouble now, so that Mako's toast and taskbar badge can say so while Mako is
// minimized (worker-question-alert.js trouble()). It starts, types and stops nothing.
//
//   const trouble = createWorkerTrouble({ status, laneView, laneHeld, tell, log })
//   trouble.onEvent(event)   every event the dispatch core sends; any other type is ignored
//   trouble.check()          on composer-app.js's timer: takes back what is over
//   trouble.clear()          the Composer stopped: takes back everything
// None of them throws: an alert that fails must not cost the core its own work.
//
//   kind           begins with (core event)   ends when
//   stopped        lane_stopped               the pane closes (nothing lifts a stop)
//   failed_twice   lane_failed                the pane closes (never a third try, V3a)
//   held           lane_held                  Blue releases the lane, or the pane closes
//   failed_tries   failed_tries               a tool call works, the turn ends, or the pane closes
//   long_run       long_run                   the turn ends, or the pane closes
// A pane in more than one shows the first of this list. The core sends long_run once for a pane and
// failed_tries once for a run of failures, so neither is told again after it ended.
//
// deps:
//   status(pane_id)     { state } or null when the pane is gone (composer-app.js paneCalls.status)
//   laneView(pane_id)   the lane watch's view: { failed_tries, ... } or null
//   laneHeld(pane_id)   why the lane is held, or null
//   tell(pane_id, kind) the pane's trouble changed; kind is null once there is none
//   log(line)           Logs: a fault's name only, since its message could quote a worker

const KIND_OF = Object.freeze({
  lane_stopped: 'stopped',
  lane_failed: 'failed_twice',
  lane_held: 'held',
  failed_tries: 'failed_tries',
  long_run: 'long_run',
});
const KINDS = Object.freeze(Object.values(KIND_OF)); // the most urgent first
// lane-pane-calls.js maps a pane Mako can't read to 'stalled', so that is not the end of a turn.
const TURN_GOES_ON = new Set(['working', 'stalled']);

function createWorkerTrouble(deps) {
  const d = deps || {};
  for (const n of ['status', 'laneView', 'laneHeld', 'tell', 'log']) {
    if (typeof d[n] !== 'function') throw new TypeError(`worker-trouble needs ${n}`);
  }
  const troubles = new Map(); // pane_id -> { kinds: Set, told: the kind told last, or null }
  const faults = new Set(); // named once each, since check() runs every few seconds

  function fault(what, e) {
    const line = `[composer] ${what} (${(e && e.name) || 'error'})`;
    if (faults.has(line)) return;
    faults.add(line);
    try { d.log(line); } catch { /* nowhere left to say it */ }
  }

  function settle(id, t) {
    const kind = KINDS.find((k) => t.kinds.has(k)) || null;
    if (kind !== t.told) {
      try { d.tell(id, kind); t.told = kind; } catch (e) { fault('a worker\'s trouble could not be shown outside Mako\'s window; check() tries again', e); }
    }
    if (kind === null && t.told === null) troubles.delete(id);
  }

  // Drops the kinds that are over. What can't be read stays: a wrong red dot is better than a missing one.
  function refresh(id, t) {
    try {
      const st = d.status(id);
      if (!st || st.state === 'gone') { t.kinds.clear(); return; }
      if (t.kinds.has('held') && !d.laneHeld(id)) t.kinds.delete('held');
      const turnOver = !TURN_GOES_ON.has(st.state);
      if (turnOver) t.kinds.delete('long_run');
      if (t.kinds.has('failed_tries') && (turnOver || (d.laneView(id) || {}).failed_tries !== true)) t.kinds.delete('failed_tries');
    } catch (e) { fault('a worker\'s state could not be read, so its notice stays', e); }
  }

  function onEvent(event) {
    const id = event && event.pane_id;
    if (typeof id !== 'string' || !id) return;
    const kind = Object.hasOwn(KIND_OF, event.type) ? KIND_OF[event.type] : null;
    if (!kind && event.type !== 'lane_released') return;
    const t = troubles.get(id) || { kinds: new Set(), told: null };
    if (kind) t.kinds.add(kind);
    troubles.set(id, t);
    refresh(id, t);
    settle(id, t);
  }

  function check() {
    for (const [id, t] of [...troubles]) { refresh(id, t); settle(id, t); }
  }

  function clear() {
    for (const [id, t] of [...troubles]) { t.kinds.clear(); settle(id, t); }
  }

  return { onEvent, check, clear };
}

module.exports = { createWorkerTrouble, KINDS };
