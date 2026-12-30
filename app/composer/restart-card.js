'use strict';

// S80 (docs/COMPOSER-V1.md "V5"): main's side of the "this was running when Mako stopped" card, between
// the brain tab (renderer/brain-restart-card.js) and recovery-actions.js, which checks and does the work.
//
//   const card = createRestartCard(deps);
//   card.read()          { ok: true, show, unreadable, problems, tasks } or { ok: false, reason }. A task
//                        carries only what the card draws: never a session id, a file list, or the words
//                        of a worker's question or report.
//   card.restart(input)  Blue's own click: { task_id, lane_id, approval? }
//   card.drop(input)     Blue's own click: { task_id, lane_id }
//
// Each answers a plain object and never throws. While the Composer is switched off the card shows
// nothing, and a restart or a drop is refused.
//
// deps (each the app's; the tests pass fakes):
//   enabled()       true while the Composer's one setting is on
//   recovery()      composerStartup()'s answer { log, card }, or null before start-up has run
//   core(), callerId(), fencedRoles, phraseCheck(), report(line)   as recovery-actions.js takes them

const { createRecoveryActions } = require('./recovery-actions');
const { sliceWhole } = require('../slice-whole');

const why = (e) => sliceWhole(String((e && e.message) || e || 'error'), 200);

// What the lane was doing, in one word: the card has its own sentence for each.
function lastSeen(row) {
  if (row.waits_on_blue) return 'waited_on_you';
  if (row.reported) return 'reported';
  if (row.failed_before) return 'failed';
  return row.ever_ran ? 'working' : 'not_started';
}

function createRestartCard(deps) {
  const d = deps || {};
  for (const n of ['enabled', 'recovery', 'core', 'callerId', 'phraseCheck', 'report']) if (typeof d[n] !== 'function') throw new TypeError(`the restart card needs ${n}`);

  let actions = null; // made once: it keeps which rows are still on the card
  function ready() {
    let on = false;
    try { on = d.enabled() === true; } catch (e) { return { reason: `the settings could not be read (${why(e)})` }; }
    if (!on) return { off: true, reason: 'the Composer is switched off' };
    if (!actions) {
      try {
        const st = d.recovery();
        if (!st || !st.card) return { reason: 'Mako has not read its record yet' };
        actions = createRecoveryActions({ card: st.card, log: st.log || null, core: d.core, callerId: d.callerId, fencedRoles: d.fencedRoles, phraseCheck: d.phraseCheck, report: d.report });
      } catch (e) { return { reason: why(e) }; }
    }
    return { actions };
  }

  function read() {
    const r = ready();
    if (r.off) return { ok: true, show: false, unreadable: null, problems: 0, tasks: [] };
    if (!r.actions) return { ok: false, reason: r.reason };
    try {
      const { log, tasks } = r.actions.list();
      const unreadable = log.state === 'ok' ? null : sliceWhole(String(log.reason || 'no reason given'), 200);
      const problems = unreadable === null && Array.isArray(log.problems) ? log.problems.length : 0;
      return { ok: true, show: tasks.length > 0 || unreadable !== null || problems > 0, unreadable, problems,
        tasks: tasks.map((t) => ({ task_id: t.task_id, lane_id: t.lane_id, repo: t.repo || null, tier: t.tier, last_seen: lastSeen(t), busy: t.busy === true,
          restart: t.restart.ready ? { ready: true } : { ready: false, code: t.restart.code, reason: sliceWhole(String(t.restart.reason || t.restart.message || t.restart.code), 300) } })) };
    } catch (e) { return { ok: false, reason: why(e) }; }
  }

  async function act(name, input) {
    const r = ready();
    if (!r.actions) return { ok: false, code: 'not_started', reason: r.reason };
    try {
      const out = await r.actions[name](input);
      return out.ok ? { ok: true } : { ok: false, code: out.code, reason: sliceWhole(String(out.reason || out.code), 300) };
    } catch (e) { return { ok: false, code: 'failed', reason: why(e) }; }
  }

  return { read, restart: (input) => act('restart', input), drop: (input) => act('drop', input) };
}

module.exports = { createRestartCard };
