'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): time per task, tokens per lane, how often Blue had to
// step in, and how many lanes fell back to the full brain files. Read from the event log's own records
// (event-log.js readBack), and from nothing else. day-metrics.js puts it in words.
//
//   laneMetrics(readBack, window) -> { ok: true, since, until, tasks, lanes, fallback, steps, gaps, lines }
//                         or { ok: false, reason, lines } when the log could not be read
//
//   window    optional { from, to } in ms, `to` not included: for one day's numbers. The whole log is still
//             read, because a lane's pane and an open question can come from the day before; only the tasks
//             and lanes with a record inside it are listed, and only the steps inside it counted. A task's
//             time stays its whole time, from its first start; its report, tokens and waiting are as at `to`.
//
//   tasks     [{ task_id, started_at, last_receipt_at, ms, waiting_lanes, unreadable_lanes, steps }]: `ms` runs from the task's
//             first start to its last readable receipt, waiting and pauses included; null, with `why`, when it
//             has none. waiting_lanes: lanes with no readable receipt since their last brief, start or resume; unreadable_lanes: lanes that owe one and whose report could not be read;
//             ended_lanes: lanes that owe one but are out no more: Blue dropped them, or their pane closed
//   lanes     [{ task_id, lane_id, tokens, brain }]: tokens null when unknown (never 0); brain 'slim',
//             'fallback' or null when no receipt said
//   fallback  { count, known, lanes }
//   steps     { total, needs_you, approvals, stalled, no_task }: at least this often. no_task are the ones the
//             log ties to no task (a refused start names none, so two tasks' same-named lanes, or two lanes
//             refused for max effort or after a receipt, can count as one, and so can one brief's outside text refused
//             again after he allowed it). A start no refusal explains (needsHisWord) is one he allowed before Mako
//             had to ask: once per task, because one "start all" allows every lane and the log doesn't say so;
//             and not while any refusal is still open, because the same click may answer that one. Some stay open
//             for good (a held brief, a second refusal of one start, any refusal with no lane after its task's
//             first yes): then no later early yes is counted, and the same refusal again isn't either. So lanes
//             that each wait for Blue after a report can count as fewer steps than he took.
//             stalled is null, unknown, while the log holds none.
//             Once the log holds a record of a yes (`approval`), those are counted instead of the refusals: one
//             per click, on its task. A start or restart that needed his word and has no such record still
//             counts, because a Tier 2 restart writes none and a full disk can lose one
//   parts     the same words in groups, for a view that must stay short (day-metrics.js):
//             { tasks: [{ task_id, line, lanes: [line] }], totals: [line], gaps: [line] }
//   gaps      what the log could not give, named with its line: [{ kind, line?, reason }]. `reason`, here and
//             in the refusal above, can quote the log or a path on this PC: `lines` never repeats it
//
// Three things come from work that isn't on `main` yet: the `approval` record; `tokens` on a receipt record (the
// lane's total so far, which the app fills in, never the worker); and `receipt.brain` (V14 item 2). The record
// format takes none of them yet, so on today's log his steps are worked out from the refusals, every lane is
// "tokens unknown" and no lane says which files it read. And nothing writes a stall, a pane's own permission
// prompt or a long-run warning (V4d) to the log yet, so they can't be counted; `lines` says so.

const MINUTE = 60 * 1000;
// Refusals that wait for Blue. runtime_mode_escalation_denied is what a Tier 2 or 3 start gets once the
// Composer has read a receipt. The last two name no lane in their message; the others do.
const ASKS_BLUE = new Set(['tier_needs_start', 'tier_needs_phrase', 'untrusted_needs_blue', 'model_needs_ask', 'runtime_mode_escalation_denied']);
const laneKey = (taskId, laneId) => `${taskId}\u0000${laneId}`;

function laneMetrics(readBack, window) {
  const rb = readBack || {};
  if (rb.state !== 'ok' || !Array.isArray(rb.records)) {
    const reason = rb.state === 'unreadable' && rb.reason ? String(rb.reason) : 'the event log was not read';
    return { ok: false, reason, lines: ['Metrics: unavailable (the event log could not be read).'] };
  }
  const { from, to } = { from: -Infinity, to: Infinity, ...window };
  // A window that can't be read must not quietly give the whole log's numbers, or none.
  if (window === null || typeof from !== 'number' || typeof to !== 'number' || !(from < to)) {
    return { ok: false, reason: 'the window is not two times in order', lines: ['Metrics: unavailable (the day to count could not be read).'] };
  }
  const gaps = (Array.isArray(rb.problems) ? rb.problems : []).map((p) => ({ kind: p.kind, ...(p.line ? { line: p.line } : {}), reason: p.reason }));
  const { tasks, lanes, steps } = fold(rb.records, gaps, from, to);
  const shown = [...lanes.values()].filter((l) => l.active);
  const byTask = byTaskId([...lanes.values()]); // a task's time and waiting come from all its lanes
  const taskRows = [...tasks.values()].filter((t) => t.active).map((t) => {
    const mine = byTask.get(t.task_id) || [];
    const ends = mine.map((l) => l.receiptAt).filter((x) => x !== null);
    const waiting = mine.filter((l) => l.owes && !l.ended).length;
    const last = ends.length ? ends.reduce((a, b) => Math.max(a, b)) : null; // not a spread: that fails on very many
    const row = { task_id: t.task_id, started_at: iso(t.startedAt), last_receipt_at: iso(last), ms: null, waiting_lanes: waiting, steps: t.steps,
      unreadable_lanes: mine.filter((l) => l.owes && l.unreadable).length, ended_lanes: mine.filter((l) => l.owes && l.ended).length };
    if (t.startedAt === null) row.why = 'its start is not in this log';
    else if (last === null) row.why = mine.some((l) => l.unreadable) ? 'its report could not be read' : waiting ? 'no receipt yet' : 'it ended without a report';
    else if (last < t.startedAt) row.why = 'the PC\'s clock went back';
    else row.ms = last - t.startedAt;
    return row;
  });
  const laneRows = shown.map((l) => ({ task_id: l.task_id, lane_id: l.lane_id, tokens: l.tokens, brain: l.brain }));
  const said = laneRows.filter((l) => l.brain !== null);
  const fallback = { count: said.filter((l) => l.brain === 'fallback').length, known: said.length, lanes: laneRows.length };
  const times = rb.records.map((r) => Date.parse(r.at)).filter((x) => x >= from && x < to);
  const out = { ok: true, since: times.length ? iso(times[0]) : null, until: times.length ? iso(times[times.length - 1]) : null, tasks: taskRows, lanes: laneRows, fallback, steps, gaps };
  const parts = toParts(out);
  return { ...out, parts, lines: toLines(out, parts, window !== undefined) };
}
// Grouped once: a search per task would take minutes on a big log.
function byTaskId(lanes) {
  const out = new Map();
  for (const l of lanes) { if (!out.has(l.task_id)) out.set(l.task_id, []); out.get(l.task_id).push(l); }
  return out;
}
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

// One pass over the records. A receipt, and Blue's question to a worker, name only their pane, so panes are
// tied to lanes as recovery.js foldTasks does it: a start or resume lets go of the lane's old pane, and the
// lane's next state record names the new one (pane ids start again each time Mako does).
function fold(records, gaps, from, to) {
  const tasks = new Map();
  const lanes = new Map();
  const byPane = new Map();
  const steps = { total: 0, needs_you: 0, approvals: 0, stalled: null, no_task: 0 };
  let inside = false; // whether this record is in the window
  const asked = openQuestions(); // refusals Blue has not answered yet: the same one, tried again, asks him once
  const recorded = records.some((r) => r.kind === 'approval' && Date.parse(r.at) < to);
  const mayRestart = new Set(); // lanes with a recorded yes that no new pane has used yet
  const taskOf = (id) => {
    if (!tasks.has(id)) tasks.set(id, { task_id: id, startedAt: null, steps: 0, allowed: false, active: false });
    if (inside) tasks.get(id).active = true;
    return tasks.get(id);
  };
  const touch = (lane) => { if (lane && inside) { lane.active = true; taskOf(lane.task_id); } return lane; };
  const laneOf = (taskId, laneId) => {
    const key = laneKey(taskId, laneId);
    if (!lanes.has(key)) lanes.set(key, { task_id: taskId, lane_id: laneId, pane: null, oldPane: null, receiptAt: null, owes: true, ended: false, restarted: false, unreadable: false, lastReceipt: null, tokens: null, brain: null, lastStep: null, active: false });
    return touch(lanes.get(key));
  };
  const step = (kind, taskId) => {
    if (kind === 'stalled' && steps.stalled === null) steps.stalled = 0; // this log does hold stalls
    if (!inside) return;
    steps.total += 1;
    steps[kind] = (steps[kind] || 0) + 1;
    if (taskId) taskOf(taskId).steps += 1; else steps.no_task += 1;
  };
  // A lane is tied to one pane at most, its own `pane`, unless another lane has taken that pane since.
  const drop = (lane) => { if (byPane.get(lane.pane) === lane) byPane.delete(lane.pane); };

  for (const r of records) {
    const at = Date.parse(r.at);
    if (at >= to) continue; // not a break: the PC's clock can go back
    inside = !(at < from);
    if (r.kind === 'intent') {
      const lane = laneOf(r.task_id, r.lane_id);
      const task = taskOf(r.task_id);
      let answered = false; // a question tied to this lane
      if (r.action !== 'interrupt') { // new work: its next report and its next question are new ones
        lane.lastReceipt = null;
        lane.lastStep = null;
        lane.owes = true;
        lane.unreadable = false;
        lane.ended = false;
        const before = asked.size();
        // A refused start names no task. So that another task's start doesn't use up its answer, a start answers
        // one such refusal at most, and only as its own task's first yes.
        answered = asked.answer(r, lane, !task.allowed);
        // The same yes can cover the task's other lanes, and a start that failed and is tried again.
        if (r.action === 'start' && needsHisWord(r)) {
          if (!task.allowed && before === 0) step('approvals', r.task_id);
          task.allowed = true;
        }
      }
      // Restarting a Tier 2 or 3 lane always takes his "start" or his safe phrase again, for that lane alone
      // (recovery.js). Not counted when it answered a question already counted, or when the same restart is
      // tried again before the lane had a pane.
      if (r.action === 'resume') {
        if ((r.tier === 2 || r.tier === 3) && !lane.restarted && !answered && !mayRestart.has(laneKey(r.task_id, r.lane_id))) step('approvals', r.task_id);
        lane.restarted = true;
      }
      if (r.action === 'start' && task.startedAt === null) task.startedAt = at;
      if (r.action === 'start' || r.action === 'resume') {
        drop(lane);
        lane.oldPane = r.action === 'resume' ? r.pane_id || null : null; // no fallback: a new Mako can give the old id again
        lane.pane = null;
      }
    } else if (r.kind === 'state') {
      const named = r.task_id && r.lane_id ? laneOf(r.task_id, r.lane_id) : null;
      if (named) taskOf(r.task_id); // a lane whose start was archived still has a task to show it under
      if (named && named.pane === null && r.pane_id !== named.oldPane) { named.pane = r.pane_id; byPane.set(r.pane_id, named); mayRestart.delete(laneKey(r.task_id, r.lane_id)); }
      const lane = named || touch(byPane.get(r.pane_id)) || null;
      if (lane && lane.pane === r.pane_id) { lane.restarted = false; lane.ended = r.to === 'gone'; }
      const kind = r.to === 'needs_you' ? 'needs_you' : r.to === 'stalled' ? 'stalled' : null;
      // The same card written twice in a row is one step.
      const card = kind && `${kind} ${r.reason || ''}`;
      if (kind && !(lane && lane.lastStep === card)) step(kind, lane ? lane.task_id : r.task_id);
      if (lane) lane.lastStep = card;
    } else if (r.kind === 'drop') {
      const lane = touch(lanes.get(laneKey(r.task_id, r.lane_id)));
      if (lane) lane.ended = true;
    } else if (r.kind === 'approval') {
      step('approvals', r.task_id);
      taskOf(r.task_id).allowed = true;
      if (r.what === 'start' || r.what === 'phrase') for (const id of r.lane_ids) mayRestart.add(laneKey(r.task_id, id));
    } else if (r.kind === 'refusal' && ASKS_BLUE.has(r.code)) {
      const lane = touch(byPane.get(r.pane_id)) || null;
      if (recorded || !asked.add(r.code, r.message, lane)) continue;
      step('approvals', lane ? lane.task_id : null);
    } else if (r.kind === 'receipt') {
      if (r.receipt_state === 'none') continue; // it says there is no receipt
      const lane = touch(byPane.get(r.pane_id));
      if (!lane) { if (inside) gaps.push({ kind: 'receipt_without_lane', ...(r.line ? { line: r.line } : {}), reason: 'a report names a pane the log ties to no lane' }); continue; }
      // Some of these are Mako failing to read the file for a moment, so one never ends a lane's work.
      if (r.receipt_state !== 'ok') { lane.unreadable = true; continue; }
      lane.owes = false;
      lane.unreadable = false;
      const same = JSON.stringify([r.receipt, r.tokens]);
      // After Mako restarts, a report it already logged can be read and logged again: its time is the first one's.
      if (lane.lastReceipt === same) continue;
      lane.lastReceipt = same;
      lane.receiptAt = at;
      lane.tokens = Number.isSafeInteger(r.tokens) && r.tokens > 0 ? r.tokens : null;
      const brain = r.receipt && r.receipt.brain;
      if (brain === 'fallback' || (brain === 'slim' && lane.brain === null)) lane.brain = brain; // once is enough
    }
  }
  return { tasks, lanes, steps };
}

// A start that never goes in without Blue's "start", his safe phrase or his yes to Opus at max effort.
const maxOpus = (r) => r.effort === 'max' && /^opus-/.test(r.model);
const needsHisWord = (r) => r.tier === 2 || r.tier === 3 || maxOpus(r);

// The refusals Blue has not answered yet, grouped by what can answer them: comparing each one with every
// start and every other refusal would hold Mako's window for minutes on a log full of refusals.
//
// Only work that could not go in without him answers one, so that the same refusal after it is a new
// question; when the log can't tell, it answers nothing, and the count stays an "at least".
function openQuestions() {
  const all = new Map(); // the refusal's own key -> it, so the same one is held once
  const groups = new Map(); // what can answer it -> those refusals, oldest first
  let seq = 0;
  const groupsOf = (code, message, lane) => {
    if (code === 'model_needs_ask') return [lane ? 'max, in a pane' : 'max'];
    // A brief with no outside text goes in by itself at any tier, and the log doesn't say which one it was,
    // so outside text is kept apart: a brief doesn't answer it.
    if (lane) return [`${code === 'untrusted_needs_blue' ? 'outside text' : 'lane'} ${laneKey(lane.task_id, lane.lane_id)}`];
    if (code === 'runtime_mode_escalation_denied') return ['after a receipt'];
    // A refused start names its lane only in its words. A lookahead, so that "lane lane one" gives both names.
    return [...new Set([...String(message).matchAll(/\blane (?=([a-z0-9_-]+))/g)].map((m) => `named ${m[1]}`))];
  };
  const close = (q) => {
    all.delete(q.key);
    for (const g of q.groups) { const set = groups.get(g); set.delete(q); if (!set.size) groups.delete(g); }
  };
  const closeAll = (g) => { const set = groups.get(g); for (const q of [...(set || [])]) close(q); return Boolean(set); };
  return {
    size: () => all.size,
    // -> false when it is open already
    add(code, message, lane) {
      const key = JSON.stringify([code, message, lane ? [lane.task_id, lane.lane_id] : null]);
      if (all.has(key)) return false;
      const q = { key, seq: ++seq, groups: groupsOf(code, message, lane) };
      all.set(key, q);
      for (const g of q.groups) { if (!groups.has(g)) groups.set(g, new Set()); groups.get(g).add(q); }
      return true;
    },
    // Takes out what this start, brief or resume shows he answered: every question tied to its pane's lane and,
    // when `first`, the oldest one tied to none. -> whether one was tied to a lane
    answer(r, lane, first) {
      const own = laneKey(lane.task_id, lane.lane_id);
      const start = r.action === 'start';
      let tied = false;
      if (start && maxOpus(r)) tied = closeAll('max, in a pane');
      if (r.tier !== 1) { // Tier 1 goes in by itself
        tied = closeAll(`lane ${own}`) || tied;
        if (r.action !== 'send') tied = closeAll(`outside text ${own}`) || tied;
      }
      if (start && first) {
        const could = [...(maxOpus(r) ? ['max'] : []), ...(r.tier !== 1 ? ['after a receipt', `named ${r.lane_id}`] : [])];
        const oldest = could.map((g) => groups.get(g)).filter(Boolean).map((set) => set.values().next().value).sort((a, b) => a.seq - b.seq)[0];
        if (oldest) close(oldest);
      }
      return tied;
    },
  };
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function duration(ms) {
  const min = Math.floor(ms / MINUTE);
  if (min < 1) return 'under a minute';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

const GAPS = { torn_last_record: 'the last record was cut off', corrupt_record: 'a record could not be read', receipt_without_lane: 'a report names a pane the log ties to no lane' };

// The words to show. Task and lane ids are ids (contracts.js), never free text.
function toParts(m) {
  const byTask = byTaskId(m.lanes);
  const tasks = m.tasks.map((t) => {
    const out = [t.waiting_lanes ? `${count(t.waiting_lanes, 'lane', 'lanes')} still out` : '',
      t.ended_lanes ? `${count(t.ended_lanes, 'lane', 'lanes')} ended without a report` : '',
      t.unreadable_lanes ? `${t.unreadable_lanes} with a report that could not be read` : ''].filter(Boolean).join(', ');
    const time = t.ms === null ? `time unknown (${t.why})` : `${duration(t.ms)}${t.waiting_lanes ? ' so far' : ''}${out ? ` (${out})` : ''}`;
    return {
      task_id: t.task_id,
      line: `Task ${t.task_id}: ${time}; you stepped in at least ${count(t.steps, 'time', 'times')}.`,
      lanes: (byTask.get(t.task_id) || []).map((l) => `Lane ${l.lane_id} of task ${l.task_id}: ${l.tokens === null ? 'tokens unknown' : `${l.tokens.toLocaleString('en-US')} tokens at its last report`}.`),
    };
  });
  const totals = [];
  if (m.lanes.length || m.steps.total) {
    totals.push(`You stepped in at least ${count(m.steps.total, 'time', 'times')}${m.steps.no_task ? `, ${m.steps.no_task} of them with no task named in the log` : ''}. Permission prompts${m.steps.stalled === null ? ', stalls' : ''} and long-run warnings are not in the log, so they are not counted.`);
  }
  if (m.lanes.length) {
    const silent = m.fallback.lanes - m.fallback.known;
    totals.push(m.fallback.known === 0 ? 'Lanes that fell back to the full files: unknown (no lane said which it read).'
      : `Lanes that fell back to the full files: ${m.fallback.count} of ${m.fallback.known}${silent ? `; ${count(silent, 'lane', 'lanes')} did not say` : ''}.`);
  }
  return { tasks, totals, gaps: m.gaps.map((g) => `Gap in the log${g.line ? `, line ${g.line}` : ''}: ${GAPS[g.kind] || 'a problem the log reported'}.`) };
}

// All of it, in the order V14 lists them.
function toLines(m, parts, windowed) {
  const lines = [];
  if (!m.lanes.length) lines.push(m.gaps.length ? 'No lane could be read from the log.' : windowed ? 'No lane ran in this time.' : 'No lane has run yet.');
  for (const t of parts.tasks) { lines.push(t.line); for (const l of t.lanes) lines.push(l); }
  for (const l of parts.totals) lines.push(l);
  for (const g of parts.gaps) lines.push(g);
  return lines;
}

module.exports = { laneMetrics };
