'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): lane-metrics.js's numbers as the evening summary's
// lines, for the time from the summary before it (22:00) to its own. Work after 22:00 is in the next one,
// so no hour falls between two summaries, and one written late says the same. daily-notes.js will call it
// once it is free. "What Mako knows" shows the numbers so far (knows-ipc.js, main.js).
//
//   createDayMetrics({ dir, clock, fs, log }).lines(at) -> [line], one per bullet, never empty and never thrown
//                                            .soFar(now) -> { unread, head: [line], tasks: [line], gaps: [line] }:
//             from 22:00 the evening before to now, so the day's work is still there after 22:00. head is
//             never empty; unread: the numbers could not be read, and head says so. Never thrown
//
//   dir     the event log's folder (<userData>/composer). It is only read: no log or folder is made
//   clock   daily-notes.js's clock (the PC's local time)
//   log     where a refusal's whole reason goes; the lines never carry it, because it can name a path
//   at      the summary's scheduled time, in ms
//
// A log the app put away inside this time (event-log.js archive()) is named, not read.

const nodePath = require('path');
const { LOG_FILE, createEventLog } = require('./event-log');
const { laneMetrics } = require('./lane-metrics');
const { JOBS, LOCAL_CLOCK, dateOf, scheduledAt } = require('./daily-notes');

const MAX_TASKS = 10;
const MAX_LANES = 6; // of one task
const MAX_GAPS = 3;
// event-log.js names it with the UTC time, ":" and "." written as "-".
const PUT_AWAY = /^event-log\.(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.jsonl$/;

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const errText = (e) => (e && (e.code || e.message)) || String(e);

function createDayMetrics(options) {
  const o = options || {};
  if (typeof o.dir !== 'string' || !o.dir) throw new TypeError('createDayMetrics needs a dir');
  const fs = o.fs || require('fs');
  const clock = o.clock || LOCAL_CLOCK;
  const log = typeof o.log === 'function' ? o.log : () => {};
  const refused = (why) => log(`[day-metrics] REFUSED: ${why}`);
  const when = (ms) => { const p = clock.parts(ms); return `${dateOf(clock, ms)} ${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`; };

  // -> the names in the log's folder; null when there is no folder, so no lane has ever run.
  function names() {
    try { return { list: fs.readdirSync(o.dir) }; } catch (e) {
      return e && e.code === 'ENOENT' ? null : { error: errText(e) };
    }
  }

  const unavailable = (why, ...notes) => ({ unread: true, head: [`Unavailable (${why}).`, ...notes], tasks: [], gaps: [] });

  // -> { unread, head, tasks, gaps }, for the time from the summary before `at` to `at`.
  function read(at, sinceOf) {
    if (!Number.isFinite(at)) return unavailable('the day to count could not be read');
    const from = scheduledAt(clock, JOBS.summary, at, 1);
    const since = sinceOf(when(from));
    const none = `No lane ran ${since}.`;
    const unsure = `No lane found in the log ${since}, but part of it could not be read.`;
    const only = (...head) => ({ unread: false, head, tasks: [], gaps: [] });
    const found = names();
    if (!found) return only(none);
    const notes = [];
    if (found.error) {
      refused(`the event log's folder could not be listed (${found.error})`);
      notes.push('Mako could not check whether part of this time is in a log put away.');
    } else {
      const away = found.list.map((name) => PUT_AWAY.exec(name)).filter(Boolean)
        .map((m) => Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)).filter((ms) => ms > from && ms <= at);
      if (away.length) notes.push(`Mako put a full log away at ${when(Math.max(...away))}: work before that is not in these numbers.`);
      if (!found.list.includes(LOG_FILE)) return notes.length ? only(unsure, ...notes) : only(none);
    }
    const m = laneMetrics(createEventLog({ dir: o.dir, fs }).readBack(), { from, to: at });
    if (!m.ok) {
      refused(`the Composer's numbers could not be read (${m.reason})`);
      return unavailable('the event log could not be read', ...notes);
    }
    const { tasks, totals, gaps } = m.parts;
    const head = m.lanes.length
      ? [`Since${since.slice(5)}: ${count(tasks.length, 'task', 'tasks')}, ${count(m.lanes.length, 'lane', 'lanes')}. A lane is one agent's part of a task.`]
      : [notes.length || gaps.length ? unsure : none];
    head.push(...notes, ...totals);
    const taskLines = [];
    for (const t of tasks.slice(-MAX_TASKS)) {
      taskLines.push(t.line, ...t.lanes.slice(0, MAX_LANES));
      if (t.lanes.length > MAX_LANES) taskLines.push(`and ${count(t.lanes.length - MAX_LANES, 'more lane', 'more lanes')} of task ${t.task_id}`);
    }
    if (tasks.length > MAX_TASKS) taskLines.push(`and ${count(tasks.length - MAX_TASKS, 'older task', 'older tasks')} not listed`);
    const gapLines = gaps.slice(0, MAX_GAPS);
    if (gaps.length > MAX_GAPS) gapLines.push(`and ${count(gaps.length - MAX_GAPS, 'more gap', 'more gaps')} in the log`);
    return { unread: false, head, tasks: taskLines, gaps: gapLines };
  }

  // The summary and the panel must show whatever goes wrong here.
  function safe(at, sinceOf) {
    try { return read(at, sinceOf); } catch (e) {
      refused(`the Composer's numbers failed (${errText(e)})`);
      return unavailable('Mako failed while counting; Logs has the reason');
    }
  }
  function lines(at) {
    const r = safe(at, (from) => `since the last summary time (${from})`);
    return [...r.head, ...r.tasks, ...r.gaps];
  }
  const soFar = (now) => safe(now, (from) => `since ${from}`);

  return { lines, soFar };
}

module.exports = { createDayMetrics, MAX_TASKS, MAX_LANES, MAX_GAPS };
