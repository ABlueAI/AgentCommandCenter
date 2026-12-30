'use strict';

// S80 (docs/COMPOSER-V1.md V14 item 5): connects lane-after.js to the running Composer (composer-app.js),
// so a lane that waits for others is started by the app's own timer.
//
//   const lanes = createLaneAfterWiring({ composer, log, onEvent, appLog, phraseGate, listening, now })
//   lanes.onEvent(event)    every event of the dispatch core, before or after Blue is told
//   lanes.handle(caller, name, args)   the core's handle, for the Composer pane's own calls too
//   lanes.openPane(id), closePane(id)  a Composer pane that may (or may no longer) have lanes started
//   lanes.tick()            after the core's own tickWatch(); never rejects
//   lanes.stop()            no lane starts by itself any more
//   lanes.view()            lane-after.js view(), each with its plan's task_id: what the brain tab's card shows
//
// What it adds to lane-after.js, for lanes with `after` only:
//   - A lane starts by itself only while the Composer pane that planned it is open and connected. Once
//     that pane has closed, nothing would give the worker its task, and Blue could not stop the starts
//     by closing the Composer. A restarted Composer has a new id and plans again.
//   - A failed launch is remembered whoever asked for it, Mako or the Composer, because a pane may be
//     running that Mako doesn't know of. Neither tries that lane again until Blue's own "start", "max" or
//     phrase, given after the failure. Starts go one at a time, so a second one in flight sees the first
//     one's failure.
//   - Blue's phrase for a Tier 3 lane is seen at the next tick (the gate only reads), and frees it.
// Every other rule stays the dispatch core's.
//
// deps:
//   composer      composer-core.js createComposerCore's answer ({ core, adapters })
//   log           the Composer's event log: a refusal made here is recorded like the core's
//   onEvent(e)    how lane_after events reach Blue
//   appLog(line)  Logs
//   phraseGate(plan_id, lane_id)   optional: the safe phrase's gate; true while an approval is open
//   listening()   whether the dispatch pipe is up: without it no Composer pane is connected
//   now()         optional clock, a Date

const { createLaneAfter } = require('./lane-after');
const { sliceWhole } = require('../slice-whole');

const CLOSED = 'the Composer pane that planned this lane is closed, so nothing would give the worker its task; ask the Composer to plan it again';
const FAILED = 'the last launch of this lane failed, and a pane may be running that Mako doesn\'t know of; check the open panes, then "start" tries again';
const keyOf = (planId, laneId) => `${planId}\u0000${laneId}`;
const why = (e) => sliceWhole(String((e && e.message) || e || 'error'), 200);

function createLaneAfterWiring(deps) {
  const d = deps || {};
  if (!d.composer || !d.composer.core || !d.composer.adapters) throw new TypeError('lane-after-wiring needs the composer core and its adapters');
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('lane-after-wiring needs the event log');
  for (const n of ['onEvent', 'appLog', 'listening']) if (typeof d[n] !== 'function') throw new TypeError(`lane-after-wiring needs ${n}`);
  const { core, adapters } = d.composer;
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const open = new Set(); // Composer pane ids that hold a token
  const tiers = new Map(); // key -> tier, of every planned lane with `after`
  const tasks = new Map(); // plan_id -> task_id, of every plan with such a lane
  const failed = new Set(); // keys whose last launch failed, until Blue acts
  const phrased = new Set(); // Tier 3 keys whose phrase approval was already passed on

  const panes = () => core.snapshot().panes;
  function adapterOf(paneId) {
    const p = panes().find((x) => x.pane_id === paneId);
    const a = p && adapters[p.provider];
    if (!a) throw new Error(`no adapter for pane ${paneId}`);
    return a;
  }

  const after = createLaneAfter({
    panes,
    status: (id) => adapterOf(id).status(id),
    receipt: (id) => adapterOf(id).receipt(id),
    laneHeld: (id) => core.laneHeld(id),
    isPaused: () => core.isPaused(),
    start: (caller, args) => start(caller, args, true),
    tell: d.onEvent,
    log: d.appLog,
    now: () => now().getTime(),
  });

  function refuse(code, message) {
    let problem = null;
    try {
      const r = d.log.append({ kind: 'refusal', tool: 'start_pane', code, message });
      if (!r || r.ok !== true) problem = (r && r.reason) || 'no answer from the event log';
    } catch (e) { problem = why(e); }
    return { refusal: { code, message: problem ? sliceWhole(`${message} (refusal not recorded: ${problem})`, 500) : message } };
  }

  let chain = Promise.resolve();
  // byItself: Mako's own start, not a call from the Composer pane (whose live token shows it is open).
  function start(caller, args, byItself) {
    const key = keyOf(args && args.plan_id, args && args.lane_id);
    if (!tiers.has(key)) return core.handle(caller, 'start_pane', args);
    const run = chain.then(async () => {
      if (byItself && (!open.has(caller) || !d.listening())) return refuse('unknown_plan', CLOSED);
      if (failed.has(key)) return refuse('launcher_guard_denied', FAILED);
      let res;
      try { res = await core.handle(caller, 'start_pane', args); } catch (e) { failed.add(key); throw e; }
      if (res && res.refusal && res.refusal.code === 'launcher_guard_denied') failed.add(key);
      return res;
    });
    chain = run.catch(() => {});
    return run;
  }

  function onEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'plan_proposed' && ev.plan && Array.isArray(ev.plan.lanes)) {
      for (const l of ev.plan.lanes) {
        if (!Array.isArray(l.after) || !l.after.length) continue;
        tiers.set(keyOf(ev.plan_id, l.lane_id), l.tier);
        tasks.set(ev.plan_id, ev.plan.task_id);
      }
    } else if (ev.type === 'approved' && Array.isArray(ev.lanes)) {
      for (const id of ev.lanes) failed.delete(keyOf(ev.plan_id, id));
    }
    after.onEvent(ev);
  }

  // An approval by phrase sends no event, so the gate is asked for the Tier 3 lanes that wait for Blue.
  function notePhrases() {
    if (typeof d.phraseGate !== 'function') return;
    for (const v of after.view()) {
      const key = keyOf(v.plan_id, v.lane_id);
      if (v.state !== 'needs_you' || tiers.get(key) !== 3) continue;
      let ok = false;
      try { ok = d.phraseGate(v.plan_id, v.lane_id) === true; } catch (e) { d.appLog(`[composer] lane-after: the safe phrase could not be read (${why(e)})`); }
      if (!ok) { phrased.delete(key); continue; }
      if (phrased.has(key)) continue;
      phrased.add(key);
      failed.delete(key);
      after.poke(v.plan_id, v.lane_id);
    }
  }

  return {
    onEvent,
    handle: (caller, name, args) => (name === 'start_pane' ? start(caller, args, false) : core.handle(caller, name, args)),
    openPane: (id) => { open.add(id); },
    closePane: (id) => { open.delete(id); },
    stop: () => { open.clear(); },
    tick() {
      try { notePhrases(); } catch (e) { d.appLog(`[composer] lane-after could not run (${why(e)})`); }
      return after.tick();
    },
    view: () => after.view().map((v) => ({ ...v, task_id: tasks.get(v.plan_id) || null })),
  };
}

module.exports = { createLaneAfterWiring, CLOSED, FAILED };
