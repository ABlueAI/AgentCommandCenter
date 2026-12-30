'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): lane-metrics.js's numbers as the evening summary's
// lines, for the time from the summary before it (22:00) to its own. Work after 22:00 is in the next one,
// so no hour falls between two summaries, and one written late says the same. Nothing calls this yet:
// daily-notes.js will, once it is free.
//
//   createDayMetrics({ dir, clock, fs, log }).lines(at) -> [line], one per bullet, never empty and never thrown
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

  function read(at) {
    if (!Number.isFinite(at)) return ['Unavailable (the day to count could not be read).'];
    const from = scheduledAt(clock, JOBS.summary, at, 1);
    const since = `since the last summary time (${when(from)})`;
    const none = `No lane ran ${since}.`;
    const unsure = `No lane found in the log ${since}, but part of it could not be read.`;
    const found = names();
    if (!found) return [none];
    const notes = [];
    if (found.error) {
      refused(`the event log's folder could not be listed (${found.error})`);
      notes.push('Mako could not check whether part of this time is in a log put away.');
    } else {
      const away = found.list.map((name) => PUT_AWAY.exec(name)).filter(Boolean)
        .map((m) => Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)).filter((ms) => ms > from && ms <= at);
      if (away.length) notes.push(`Mako put a full log away at ${when(Math.max(...away))}: work before that is not in these numbers.`);
      if (!found.list.includes(LOG_FILE)) return notes.length ? [unsure, ...notes] : [none];
    }
    const m = laneMetrics(createEventLog({ dir: o.dir, fs }).readBack(), { from, to: at });
    if (!m.ok) {
      refused(`the Composer's numbers could not be read (${m.reason})`);
      return ['Unavailable (the event log could not be read).', ...notes];
    }
    const { tasks, totals, gaps } = m.parts;
    const lines = m.lanes.length
      ? [`Since${since.slice(5)}: ${count(tasks.length, 'task', 'tasks')}, ${count(m.lanes.length, 'lane', 'lanes')}. A lane is one agent's part of a task.`]
      : [notes.length || gaps.length ? unsure : none];
    lines.push(...notes, ...totals);
    for (const t of tasks.slice(-MAX_TASKS)) {
      lines.push(t.line, ...t.lanes.slice(0, MAX_LANES));
      if (t.lanes.length > MAX_LANES) lines.push(`and ${count(t.lanes.length - MAX_LANES, 'more lane', 'more lanes')} of task ${t.task_id}`);
    }
    if (tasks.length > MAX_TASKS) lines.push(`and ${count(tasks.length - MAX_TASKS, 'older task', 'older tasks')} not listed`);
    lines.push(...gaps.slice(0, MAX_GAPS));
    if (gaps.length > MAX_GAPS) lines.push(`and ${count(gaps.length - MAX_GAPS, 'more gap', 'more gaps')} in the log`);
    return lines;
  }

  // The summary must be written whatever goes wrong here.
  function lines(at) {
    try { return read(at); } catch (e) {
      refused(`the Composer's numbers failed (${errText(e)})`);
      return ['Unavailable (Mako failed while counting; Logs has the reason).'];
    }
  }

  return { lines };
}

module.exports = { createDayMetrics, MAX_TASKS, MAX_LANES, MAX_GAPS };
