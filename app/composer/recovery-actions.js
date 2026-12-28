'use strict';

// S80 (docs/COMPOSER-V1.md "V5", "V10"): what the "this was running when Mako stopped" card does.
// recovery.js works out the card's rows at start-up; this file acts on them:
//
//   const actions = createRecoveryActions(deps);
//   actions.list()                  { log, tasks }: the rows still on the card, each with whether
//                                   Restart is ready now and what Resume all would do with it
//   actions.restart({ task_id, lane_id, approval })   Blue's own click. approval: 'start' is his
//                                   "start" for a Tier 2 lane; a Tier 3 lane needs the safe phrase
//                                   typed for this restart (the adapter checks it and uses it up)
//   actions.drop({ task_id, lane_id })                Blue's own click: a `drop` record, then off the card
//   actions.resumeAll()             after Resume all: restarts the Tier 1 lanes that were cut off
//                                   mid-work, one after another; every other row stays with its reason
//
// Each answers a plain object and never throws: { ok: true, ... } or { ok: false, code, reason }. A
// refused or failed restart leaves its row on the card, so nothing is lost by trying.
//
// Pause all from before the stop: the card carries it (card.paused). Until resumeAll() is called with
// the core not paused, every restart here is refused as paused, whatever the new core says.
//
// The rows are the start-up card's, not a new read of the log: a pane id of the old run may be another
// pane now, and this run's own lanes are not the card's. A row leaves the card only when its lane
// restarted or its drop was recorded.
//
// What a restart does: the worker's own session comes back in a new pane, held to the same files and
// tier, and known to the dispatch core. Nothing is typed into it: it waits for the next brief.
//
// deps (each the app's; the tests pass fakes):
//   card            composerStartup()'s card
//   core()          the dispatch core, or null while the Composer isn't started
//   callerId()      the open Composer pane's id, or null: a restarted lane belongs to that pane
//   log             the event log { append }, or null when start-up could not open it (no drop then)
//   fencedRoles     Set of fenced role names
//   phraseCheck()   true when the safe-phrase check works now
//   report(line)    Logs; a refusal is named there by its lane and code only (a reason can quote a worker)

const { restartDecision, resumeAllPlan, dropEvent } = require('./recovery');
const { modelRule } = require('./dispatch-policy');
const { modeFacts, schemas: { Id } } = require('./contracts');
const { sliceWhole } = require('../slice-whole');

const RESTARTABLE = new Set(['not_started', 'pane_gone']);
const why = (e) => sliceWhole(String((e && e.message) || e || 'error'), 300);
const codeOf = (e, other) => (e && typeof e.code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(e.code) ? e.code : other);
const keyOf = (r) => `${r.task_id}\u0000${r.lane_id}`;

function createRecoveryActions(deps) {
  const d = deps || {};
  for (const n of ['core', 'callerId', 'phraseCheck', 'report']) if (typeof d[n] !== 'function') throw new TypeError(`recovery actions need ${n}`);
  if (d.log !== null && (!d.log || typeof d.log.append !== 'function')) throw new TypeError('recovery actions need the event log');
  if (!d.card || !Array.isArray(d.card.tasks)) throw new TypeError('recovery actions need the recovery card');
  if (!(d.fencedRoles instanceof Set)) throw new TypeError('recovery actions need the fenced roles');

  const rows = new Map(d.card.tasks.map((r) => [keyOf(r), r]));
  const busy = new Set(); // lanes with a restart or a drop under way
  const say = (line) => { try { d.report(line); } catch { /* the answer still names it */ } };
  // A check that throws counts as "not there": Tier 3 is then refused, never let through.
  const phraseCheck = () => { try { return d.phraseCheck() === true; } catch { return false; } };

  let pausedBefore = d.card.paused || null; // { since, by } of a Pause all recorded before the stop

  function no(what, code, reason, row) {
    say(`[composer] ${what}${row ? ` of ${row.task_id} / ${row.lane_id}` : ''} was refused (${code})`);
    return { ok: false, code, reason };
  }
  // The input is the window's: two ids, and for a restart Blue's "start". Anything else is refused.
  function find(input, keys, what) {
    const a = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
    if (!a || Object.keys(a).some((k) => !keys.includes(k)) || !Id.safeParse(a.task_id).success || !Id.safeParse(a.lane_id).success) {
      return { refusal: no(what, 'bad_request', `${what} takes ${keys.join(', ')} only`) };
    }
    const row = rows.get(keyOf(a));
    if (!row) return { refusal: no(what, 'not_on_card', 'that task is not on the card any more') };
    if (busy.has(keyOf(row))) return { refusal: no(what, 'in_progress', 'a restart or drop of this task is already under way', row) };
    return { row };
  }
  // The core and the pane a restart needs, or why there is none.
  function ready() {
    let core = null;
    let caller = null;
    try { core = d.core(); caller = d.callerId(); } catch (e) { return { code: 'not_started', reason: `the Composer could not be asked: ${why(e)}` }; }
    if (!core) return { code: 'not_started', reason: 'the Composer is not started' };
    if (!Id.safeParse(caller).success) return { code: 'no_composer_pane', reason: 'the Composer pane is not open, so no one would own the lane' };
    return { core, caller };
  }

  // Why no restart of this row can go through now, whoever asks; null when nothing stands in the way.
  function blocked(row) {
    if (!RESTARTABLE.has(row.true_state)) return { code: 'still_running', reason: 'its pane is still running' };
    if (!Array.isArray(row.files)) return { code: 'files_not_on_record', reason: 'the files it may write are not on record, so its worker can\'t be held to them; Drop it and plan it again' };
    const r = ready();
    if (!r.core) return r;
    let paused = true; // unknown counts as paused
    try { paused = r.core.isPaused() !== false; } catch { /* stays paused */ }
    if (paused || pausedBefore) return { code: 'paused', reason: pausedBefore && !paused ? `Pause all was on when Mako stopped (since ${pausedBefore.since}); choose Resume all first` : 'Pause all is on' };
    return null;
  }
  // resumeAllPlan, with the rows it would try and the core would refuse moved to waiting.
  function autoPlan(list) {
    const plan = resumeAllPlan({ tasks: list }, { fencedRoles: d.fencedRoles, phraseCheck: phraseCheck() });
    const restart = [];
    for (const row of plan.restart) {
      const max = modelRule(row, { max: false });
      if (!Array.isArray(row.files)) plan.waiting.push({ row, code: 'files_not_on_record', reason: blocked(row).reason });
      else if (max) plan.waiting.push({ row, code: max.code, reason: max.reason });
      else restart.push(row);
    }
    return { ...plan, restart };
  }

  async function run(row, approval, auto) {
    const key = keyOf(row);
    const b = blocked(row);
    if (b) return no('a restart', b.code, b.reason, row);
    const r = ready();
    if (!r.core) return no('a restart', r.code, r.reason, row);
    busy.add(key);
    try {
      const spec = { task_id: row.task_id, lane_id: row.lane_id, repo: row.repo, provider: row.provider, model: row.model, effort: row.effort, tier: row.tier,
        ...(row.role ? { role: row.role } : {}), ...(Array.isArray(row.files) ? { files: row.files } : {}), ...modeFacts(row) };
      const out = await r.core.restartRecovered({ caller_id: r.caller, row: spec, approval, auto });
      rows.delete(key);
      return { ok: true, pane_id: out.pane_id, plan_id: out.plan_id };
    } catch (e) {
      return no('a restart', codeOf(e, 'restart_failed'), why(e), row);
    } finally {
      busy.delete(key);
    }
  }

  function list() {
    const plan = autoPlan([...rows.values()]);
    const auto = new Set(plan.restart.map(keyOf));
    const waits = new Map(plan.waiting.map((w) => [keyOf(w.row), w]));
    return {
      log: d.card.log,
      paused: pausedBefore,
      tasks: [...rows.values()].map((row) => {
        const w = waits.get(keyOf(row));
        const dec = restartDecision(row, { fencedRoles: d.fencedRoles, phraseCheck: phraseCheck(), paused: false, approval: null });
        const b = blocked(row);
        // What rules the row out for good (a fenced role) is named before what stands in the way now.
        const never = !dec.ok && dec.code === 'launcher_guard_denied';
        return { ...row, busy: busy.has(keyOf(row)),
          restart: b && !never ? { ready: false, code: b.code, reason: b.reason }
            : dec.ok ? { ready: true, action: dec.action } : { ready: false, code: dec.code, message: dec.message, reason: dec.reason },
          resume_all: auto.has(keyOf(row)) ? { restarts: true } : { restarts: false, code: w ? w.code : 'never', ...(w && w.reason ? { reason: w.reason } : {}) } };
      }),
    };
  }

  async function restart(input) {
    const { row, refusal } = find(input, ['task_id', 'lane_id', 'approval'], 'a restart');
    if (refusal) return refusal;
    if (input.approval !== undefined && input.approval !== 'start') return no('a restart', 'bad_request', 'the only approval a click carries is "start"', row);
    // 'phrase' only asks the adapter to look: its own check says whether Blue typed the phrase for
    // this very restart. A click never stands in for it.
    return run(row, row.tier === 3 ? 'phrase' : (input.approval || null), false);
  }

  async function drop(input) {
    const { row, refusal } = find(input, ['task_id', 'lane_id'], 'a drop');
    if (refusal) return refusal;
    const key = keyOf(row);
    busy.add(key);
    try {
      let core = null;
      try { core = d.core(); } catch (e) { return no('a drop', 'not_started', `the Composer could not be asked which lanes run: ${why(e)}`, row); }
      // With a core, the drop waits its turn among the starts, so it sees a lane that is launching now.
      return core ? await core.betweenStarts(() => dropNow(row, core.snapshot().panes)) : dropNow(row, []);
    } catch (e) {
      return no('a drop', codeOf(e, 'drop_failed'), why(e), row);
    } finally {
      busy.delete(key);
    }
  }
  function dropNow(row, running) {
    // A lane of the same task and name that this run started: its own start already took the old one's
    // place in the log, and a drop record names no run, so it would take the new lane off the next card.
    if (running.some((p) => p.task_id === row.task_id && p.lane_id === row.lane_id)) { rows.delete(keyOf(row)); return { ok: true, recorded: false }; }
    if (!d.log) return no('a drop', 'not_recorded', 'the event log is not open, so the drop could not be recorded; the task stays on the card', row);
    let res;
    try { res = d.log.append(dropEvent(row)); } catch (e) { res = { ok: false, reason: why(e) }; }
    if (!res || res.ok !== true) return no('a drop', 'not_recorded', `the drop could not be recorded, so the task stays on the card: ${(res && res.reason) || 'no answer from the event log'}`, row);
    rows.delete(keyOf(row));
    return { ok: true, recorded: true };
  }

  async function resumeAll() {
    let paused = true;
    try { const core = d.core(); paused = core ? core.isPaused() !== false : true; } catch { /* stays paused */ }
    if (!paused) pausedBefore = null; // Blue's Resume all lifts the pause from before the stop too
    const name = (r) => ({ task_id: r.task_id, lane_id: r.lane_id });
    const under = [...rows.values()].filter((r) => busy.has(keyOf(r)));
    const plan = autoPlan([...rows.values()].filter((r) => !busy.has(keyOf(r))));
    const out = { restarted: [], refused: [], waiting: plan.waiting.map((w) => ({ ...name(w.row), code: w.code, ...(w.reason ? { reason: w.reason } : {}) })), never: plan.never.map(name) };
    for (const r of under) out.waiting.push({ ...name(r), code: 'in_progress' });
    for (const planned of plan.restart) {
      const row = rows.get(keyOf(planned));
      // Blue dropped it, or restarted it himself, while an earlier one started.
      if (!row || busy.has(keyOf(row))) { out.waiting.push({ ...name(planned), code: row ? 'in_progress' : 'not_on_card' }); continue; }
      const r = await run(row, null, true);
      if (r.ok) out.restarted.push({ ...name(row), pane_id: r.pane_id });
      else out.refused.push({ ...name(row), code: r.code, reason: r.reason });
    }
    return out;
  }

  return { list, restart, drop, resumeAll };
}

module.exports = { createRecoveryActions };
