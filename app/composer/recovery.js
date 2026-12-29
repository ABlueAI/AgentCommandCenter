'use strict';

// S76: restart recovery (docs/COMPOSER-V1.md "V5", "V10").
//
// After Mako, its pane or the PC restarts mid-work, the brain tab shows one card: "this was running
// when Mako stopped", each task's true state, with Restart and Drop. This file computes that card's
// data from the event log's read-back and the live panes; it starts nothing itself. The same fold
// gives the control room's dispatch log (S82 draws it).
//
// True states (V5):
//   not_started     an intent to start was recorded but no pane ever came of it (a kill between the
//                   intent and the launch, or a launch that failed)
//   pane_gone       the task's pane is not running any more
//   waiting_on_you  the pane is running and waits on Blue
//   resumed         the pane is running (resumed, or it outlived the stop)
//
// Restart rules:
//   - fenced roles are never resumed, by Restart or by Resume all (their per-run web content must not
//     carry over; session-resume.js has the same rule for S09's Resume);
//   - Tier 1 restarts on Blue's click, and by itself on Resume all after Pause all (V10);
//   - Tier 2 asks for "start" again and Tier 3 for the safe phrase again (a restart is a new
//     approval; S79 builds the phrase check, and until then a Tier 3 restart is refused with
//     `phrase_check_unavailable`);
//   - nothing restarts while Pause all is on;
//   - Resume all restarts by itself only a Tier 1 lane that was cut off mid-work: one that waits on
//     Blue, whose last report came in, or whose latest report was a failure waits for his click.
//     A restart that was tried and failed keeps those marks. A pane that came of it lifts the first and
//     the last; a report counts as the last one until a new brief.
// Pure: no Electron, filesystem or process.

const { REFUSAL_CODES, modeFacts } = require('./contracts');

const TRUE_STATES = Object.freeze(['not_started', 'pane_gone', 'waiting_on_you', 'resumed']);
// The pane states that mean the task was still running when the log ends.
const ACTIVE_STATES = new Set(['starting', 'working', 'needs_you', 'paused', 'stalled', 'waiting_for_reset']);

const laneKey = (taskId, laneId) => `${taskId}\u0000${laneId}`;

function refusal(code, extra) {
  return { ok: false, code, message: REFUSAL_CODES[code], ...(extra || {}) };
}

/**
 * foldTasks(records) -> { tasks: Map<laneKey, task>, paused: { since } | null }
 *
 * One task per (task_id, lane_id), in the order they were first seen. A task keeps the details of
 * its latest start or resume intent, the pane that intent ran in, its latest state, and its session.
 * Records that name a pane no intent introduced are ignored for the task fold (they can't be tied to
 * a task); they are still in the log for the dispatch list.
 */
function foldTasks(records) {
  const tasks = new Map();
  const byPane = new Map();
  let paused = null;
  for (const r of Array.isArray(records) ? records : []) {
    if (r.kind === 'pause') { paused = { since: r.at, by: r.by }; continue; }
    if (r.kind === 'resume') { paused = null; continue; }
    if (r.kind === 'drop') {
      const t = tasks.get(laneKey(r.task_id, r.lane_id));
      if (t) { t.dropped = true; t.last_at = r.at; }
      continue;
    }
    if (r.kind === 'intent') {
      const key = laneKey(r.task_id, r.lane_id);
      let t = tasks.get(key);
      if (!t) {
        t = { task_id: r.task_id, lane_id: r.lane_id, pane_id: null, session_id: null, role: null,
          last_state: null, last_reason: null, last_at: r.at, dropped: false, started_at: r.at, intents: 0,
          ever_ran: false, pane_lost: false, gone_unfinished: false, files: null, build_ahead_depth: null, issues: null, waits_on_blue: null, reported: false, failed_before: false };
        tasks.set(key, t);
      }
      t.intents += 1;
      // A new brief: the last report was for the turn before, and nothing waits on Blue any more (the
      // core sends no brief to a held, stopped or twice-failed lane, or into a pane that asks him).
      if (r.action === 'send' || r.action === 'start') { t.reported = false; t.waits_on_blue = null; }
      if (r.action === 'start') t.failed_before = false;
      if (r.action === 'start' || r.action === 'resume') {
        Object.assign(t, { provider: r.provider, model: r.model, effort: r.effort, tier: r.tier,
          role: r.role || null, repo: r.repo || t.repo || null,
          // The files of this very start or resume, never an older one's: null when it names none.
          files: Array.isArray(r.files) ? r.files.slice() : null, build_ahead_depth: null, issues: null, ...modeFacts(r), last_action: r.action, last_at: r.at, dropped: false });
        // Neither has a pane until the launch answers: a resume always runs in a new pane, and the
        // old pane (named in the intent) no longer speaks for the task.
        // It also drops any other pane id still pointing at the task (an intent that names no pane, or
        // the wrong one), so a late record for an old pane can't bind back before the new pane's first state.
        for (const [paneId, holder] of byPane) if (holder === t) byPane.delete(paneId);
        t.resumed_from = r.action === 'resume' ? (r.pane_id || null) : null;
        t.pane_id = null;
        t.pane_lost = false;
        t.session_id = r.session_id || (r.action === 'resume' ? t.session_id : null);
        t.last_state = null;
        t.last_reason = null;
        t.gone_unfinished = false;
      }
      continue;
    }
    if (r.kind === 'state') {
      let t;
      if (r.task_id && r.lane_id) {
        // A state that names its task and lane (every state the adapters write) binds only to that
        // lane: its current pane, or a new pane while the lane waits for one. Pane ids restart at
        // each Mako launch, so a reused id never pulls in an older task; a state that matches
        // neither is left out of the fold (it stays in the log), never bound to a neighbour lane.
        const cand = tasks.get(laneKey(r.task_id, r.lane_id));
        // The pane a resume left behind never becomes the lane's new pane: its late records (a
        // "gone" arriving after the resume intent) are left out.
        if (cand && (cand.pane_id === r.pane_id
          || (cand.pane_id === null && cand.last_state === null && r.pane_id !== cand.resumed_from))) t = cand;
      } else {
        // A state without a lane (an older writer) follows its pane, within the same task.
        const cand = byPane.get(r.pane_id);
        if (cand && (!r.task_id || cand.task_id === r.task_id)) t = cand;
      }
      if (!t) continue;
      // Pane ids restart at each Mako launch, so a pane id that a newer task binds no longer speaks
      // for the older task that held it: that task's pane is gone, whatever runs under the id now.
      // Only a task that still holds this pane id loses it: a newer task taking an id says nothing about
      // a task a resume has since moved to another pane (issue #618). Since issue #629 a moved task drops
      // its old ids (below and at its resume intent), so this check is now a backstop.
      const prev = byPane.get(r.pane_id);
      if (prev && prev !== t && prev.pane_id === r.pane_id) prev.pane_lost = true;
      // A task that moves to a new pane gives up its old pane ids. Its start or resume intent already
      // dropped them; this is a backstop for a move with no intent (issue #629).
      for (const [paneId, holder] of byPane) if (holder === t && paneId !== r.pane_id) byPane.delete(paneId);
      const newPane = t.pane_id !== r.pane_id;
      // A pane that starts after a drop is a newer start of the lane: the drop was for the one before.
      if (newPane && r.to !== 'gone') t.dropped = false;
      t.pane_id = r.pane_id;
      t.pane_lost = false;
      byPane.set(r.pane_id, t); // the newest binding of a (possibly reused) pane id wins
      t.ever_ran = true;
      // A pane recorded gone while its task was still running (an active state, or none yet) leaves
      // the task unfinished: it stays on the card as pane_gone until a turn ends, a resume or a Drop.
      t.gone_unfinished = r.to === 'gone'
        ? (t.gone_unfinished || t.last_state === null || ACTIVE_STATES.has(t.last_state))
        : false;
      // What waits on Blue (a held, stopped or twice-failed lane, or a question) stays until a new brief
      // or another state than the pane going away: the pane dying with Mako answers nothing.
      if (newPane && r.to !== 'gone') t.failed_before = false; // a restart Blue chose: the lane watch starts again too
      if (r.to === 'needs_you') t.waits_on_blue = r.reason || 'it was waiting on you';
      else if (r.to !== 'gone') t.waits_on_blue = null;
      t.last_state = r.to;
      t.last_reason = r.reason || null;
      t.last_at = r.at;
      if (r.session_id) t.session_id = r.session_id;
      continue;
    }
    if (r.kind === 'receipt') {
      const t = byPane.get(r.pane_id);
      if (t) { t.receipt_state = r.receipt_state; t.last_at = r.at;
        // Until a new brief: a later read of the same report that fails doesn't undo that it came in.
        if (r.receipt_state === 'ok') t.reported = true;
        // Only a turn that counted as failed (V3a): a "failed" receipt, or the core's own record of a
        // missing or unreadable one. A done report ends the episode; any other read changes nothing.
        if (r.receipt_state === 'ok') t.failed_before = !!(r.receipt && r.receipt.outcome === 'failed');
        else if (r.counted_failed === true) t.failed_before = true;
      }
    }
  }
  return { tasks, paused };
}

// Whether a task was still running when the log ends: a start or resume with no pane yet, a pane
// whose last state is active, or a pane recorded gone mid-work (V5: "its pane ... restarts
// mid-work"). A turn that ended, a pane gone after its turn ended and a dropped task are not.
function wasRunning(t) {
  if (t.dropped) return false;
  if (t.last_action && t.last_state === null) return true;
  if (t.last_state === 'gone') return t.gone_unfinished === true;
  return ACTIVE_STATES.has(t.last_state);
}

/**
 * trueState(task, livePanes) -> one of TRUE_STATES
 *   livePanes: Map<pane_id, PaneStatus> of the panes running now (empty right after Mako starts).
 */
function trueState(t, livePanes) {
  if (!t.pane_id) return 'not_started';
  // A newer task took this pane id (a later Mako run reused it): the live pane is that task's.
  if (t.pane_lost) return 'pane_gone';
  const live = livePanes instanceof Map ? livePanes.get(t.pane_id) : undefined;
  if (!live || live.state === 'gone') return 'pane_gone';
  if (live.state === 'needs_you') return 'waiting_on_you';
  return 'resumed';
}

/**
 * restartDecision(task, ctx) -> { ok: true, action: 'resume' | 'start' } or a refusal
 *
 *   ctx.paused           Pause all is on
 *   ctx.fencedRoles      Set of fenced role names
 *   ctx.approval         'start' (Blue said "start"), 'phrase' (the safe phrase check passed) or null
 *   ctx.phraseCheck      true once S79's phrase check exists and works
 *   ctx.auto             true when Resume all restarts it (not Blue's click on the task)
 */
function restartDecision(t, ctx) {
  const c = ctx || {};
  const fenced = c.fencedRoles instanceof Set ? c.fencedRoles : new Set();
  if (t.role && fenced.has(t.role)) {
    return refusal('launcher_guard_denied', { reason: `fenced role "${t.role}" is never resumed; Drop it and start a new run` });
  }
  if (c.paused) return refusal('paused');
  if (t.tier === 2 && c.approval !== 'start') return refusal('tier_needs_start');
  if (t.tier === 3) {
    if (!c.phraseCheck) return refusal('phrase_check_unavailable');
    if (c.approval !== 'phrase') return refusal('tier_needs_phrase');
  }
  if (t.tier !== 1 && t.tier !== 2 && t.tier !== 3) return refusal('launcher_guard_denied', { reason: 'the task has no tier on record' });
  if (c.auto && t.tier !== 1) return refusal(t.tier === 2 ? 'tier_needs_start' : 'tier_needs_phrase');
  // Resume the session if a pane ever ran it. A Claude task killed between its intent and its
  // launch has a minted session id that Claude Code never created, so it starts fresh with that
  // same id (`--session-id`), not `--resume`.
  return { ok: true, action: t.session_id && t.ever_ran ? 'resume' : 'start' };
}

/**
 * recoveryCard(readBack, livePanes, ctx) -> the "this was running when Mako stopped" card's data
 *
 *   readBack   the event log's readBack() result
 *   livePanes  Map<pane_id, PaneStatus>
 *   ctx        { fencedRoles, phraseCheck }
 *
 * The card shows whenever a task was running or the log has a problem, so a torn, corrupt or
 * unreadable log is always named on it, never shown as "nothing was running".
 */
function recoveryCard(readBack, livePanes, ctx) {
  const c = ctx || {};
  const rb = readBack || { state: 'unreadable', reason: 'no read-back', records: [], problems: [] };
  const problems = (rb.problems || []).map((p) => ({ kind: p.kind, line: p.line, reason: p.reason }));
  if (rb.state !== 'ok') {
    return { show: true, log: { state: 'unreadable', reason: rb.reason, problems }, paused: null, tasks: [] };
  }
  const { tasks, paused } = foldTasks(rb.records);
  const rows = [];
  for (const t of tasks.values()) {
    if (!wasRunning(t)) continue;
    const state = trueState(t, livePanes);
    // Restart applies to tasks without a running pane; a running one is already going.
    const restart = state === 'not_started' || state === 'pane_gone'
      ? restartDecision(t, { fencedRoles: c.fencedRoles, phraseCheck: c.phraseCheck, paused: !!paused, approval: null })
      : { ok: false, code: null, message: 'the pane is running' };
    rows.push({
      task_id: t.task_id, lane_id: t.lane_id, pane_id: t.pane_id, provider: t.provider, model: t.model,
      effort: t.effort, tier: t.tier, role: t.role, last_state: t.last_state, since: t.last_at,
      session_id: t.session_id, ever_ran: t.ever_ran, repo: t.repo,
      files: t.files, ...modeFacts(t), waits_on_blue: t.waits_on_blue, reported: t.reported, failed_before: t.failed_before,
      true_state: state,
      fenced: !!(t.role && c.fencedRoles instanceof Set && c.fencedRoles.has(t.role)),
      restart: restart.ok ? { ready: true, action: restart.action } : { ready: false, code: restart.code, message: restart.message, reason: restart.reason },
      actions: ['restart', 'drop'],
    });
  }
  return {
    show: rows.length > 0 || problems.length > 0,
    log: { state: 'ok', problems },
    paused,
    tasks: rows,
  };
}

/**
 * resumeAllPlan(card, ctx) -> { restart: [rows], waiting: [{ row, code }], never: [rows] }
 *
 * Resume all (V10): every running pane continues from its own session (nothing to start), Tier 1
 * tasks whose pane is gone restart by themselves, Tier 2 and 3 wait for "start" or the phrase, and
 * fenced roles never resume. A Tier 1 task that waits on Blue, whose last report came in, or that
 * failed its last counted turn (a new pane would forget that failure, V3a) waits for his click too
 * (codes waits_on_blue, already_reported and failed_before, with the reason). The caller records the `resume` event first, so the plan is computed
 * as not paused.
 */
function resumeAllPlan(card, ctx) {
  const c = ctx || {};
  const out = { restart: [], waiting: [], never: [] };
  for (const row of (card && card.tasks) || []) {
    if (row.true_state !== 'not_started' && row.true_state !== 'pane_gone') continue;
    const d = restartDecision(row, { fencedRoles: c.fencedRoles, phraseCheck: c.phraseCheck, paused: false, auto: true });
    if (d.ok && row.waits_on_blue) out.waiting.push({ row, code: 'waits_on_blue', reason: `it last waited on you: ${row.waits_on_blue}` });
    else if (d.ok && row.reported) out.waiting.push({ row, code: 'already_reported', reason: 'its last report came in before Mako stopped, so it may be finished' });
    else if (d.ok && row.failed_before) out.waiting.push({ row, code: 'failed_before', reason: 'its last counted turn failed, and a restart would forget that' });
    else if (d.ok) out.restart.push({ ...row, action: d.action });
    else if (row.fenced) out.never.push(row);
    else out.waiting.push({ row, code: d.code });
  }
  return out;
}

// The event Drop writes. It takes the task off the card; a later Restart writes a new intent, which
// puts it back. The caller appends it to the event log.
function dropEvent(row) {
  if (!row || !row.task_id || !row.lane_id) return null;
  return { kind: 'drop', task_id: row.task_id, lane_id: row.lane_id, by: 'blue' };
}

module.exports = {
  TRUE_STATES,
  ACTIVE_STATES,
  foldTasks,
  wasRunning,
  trueState,
  restartDecision,
  recoveryCard,
  resumeAllPlan,
  dropEvent,
};
