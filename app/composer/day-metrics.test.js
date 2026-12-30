'use strict';
// Run: node app/composer/day-metrics.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): the lines the evening summary shows about the Composer's
// lanes, for the time since the summary before it, read from a real event log on disk.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog, LOG_FILE } = require('./event-log');
const { createDayMetrics, MAX_TASKS, MAX_LANES, MAX_GAPS } = require('./day-metrics');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + (got === undefined ? '' : ' | got ' + JSON.stringify(got)) + '\n'); failed++; }
}

// A PC five hours behind UTC, whatever the zone of the machine that runs this.
const HOUR = 3600 * 1000;
const zone = (offset) => ({
  parts(ms) { const t = new Date(ms + offset(ms) * HOUR); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes() }; },
  at(y, mo, d, h, mi) { const wall = Date.UTC(y, mo - 1, d, h, mi); let ms = wall - offset(wall) * HOUR; ms = wall - offset(ms) * HOUR; return ms; },
});
const EASTERN = zone(() => -5);
const at = (day, time) => { const [h, mi] = time.split(':').map(Number); return EASTERN.at(2026, 12, day, h, mi); };
const TONIGHT = at(29, '22:00');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-day-metrics-'));
let n = 0;
// Each event is [time in ms, record], written through the app's own append.
function logOf(events) {
  const dir = path.join(root, `case-${++n}`);
  let when = 0;
  const log = createEventLog({ dir, now: () => new Date(when) });
  log.readBack();
  for (const [ms, e] of events) { when = ms; const r = log.append(e); if (!r.ok) throw new Error(`the test's own record was refused: ${r.reason}`); }
  return dir;
}
const linesOf = (dir, o) => createDayMetrics({ dir, clock: EASTERN, ...o }).lines(TONIGHT);
const intent = (task, lane, o) => ({ kind: 'intent', action: 'start', task_id: task, lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, ...o });
const state = (task, lane, pane) => ({ kind: 'state', task_id: task, lane_id: lane, pane_id: pane, to: 'starting' });
const receipt = (pane) => ({ kind: 'receipt', pane_id: pane, receipt_state: 'ok', receipt: { v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] } });
let pane = 0;
// One lane's work from `from` to `to`.
const work = (task, lane, from, to) => { const p = `p${++pane}`; return [[from, intent(task, lane)], [from, state(task, lane, p)], [to, receipt(p)]]; };
const inOrder = (events) => events.slice().sort((a, b) => a[0] - b[0]);
const some = (lines, text) => lines.some((l) => l.includes(text));

process.stdout.write('The time it covers\n');
{
  const lines = linesOf(logOf(inOrder([
    ...work('old', 'one', at(28, '09:00'), at(28, '10:00')),
    ...work('night', 'one', at(28, '22:30'), at(28, '23:30')),
    ...work('day', 'one', at(29, '14:00'), at(29, '14:45')),
    ...work('later', 'one', at(29, '22:05'), at(29, '22:10')),
  ])));
  assert(lines[0] === 'Since the last summary time (2026-12-28 22:00): 2 tasks, 2 lanes. A lane is one agent\'s part of a task.', 'the first line says since when, and how much', lines);
  assert(some(lines, 'Task day: 45 min'), 'this afternoon is in it', lines);
  assert(some(lines, 'Task night: 1 h 0 min'), 'work after last night\'s summary is in tonight\'s, never lost between two', lines);
  assert(!some(lines, 'Task old') && !some(lines, 'Task later'), 'yesterday\'s work and what comes after 22:00 are not, so a summary written late says the same', lines);
}
{
  // The clocks go back on 2026-11-01 at 2:00: the day is 25 hours long.
  const change = Date.UTC(2026, 10, 1, 6);
  const clock = zone((ms) => (ms < change ? -4 : -5));
  const start = clock.at(2026, 10, 31, 22, 0);
  const lines = createDayMetrics({ dir: logOf(work('first-hour', 'one', start + 10 * 60000, start + 20 * 60000)), clock }).lines(clock.at(2026, 11, 1, 22, 0));
  assert(some(lines, 'Task first-hour: 10 min'), 'the day the clocks change is covered whole', lines);
}

process.stdout.write('Nothing to show, and what can\'t be read\n');
const NONE = 'No lane ran since the last summary time (2026-12-28 22:00).';
{
  assert(linesOf(logOf([])).join() === NONE, 'an empty log', linesOf(logOf([])));
  assert(linesOf(logOf(work('old', 'one', at(27, '09:00'), at(27, '10:00')))).join() === NONE, 'a log with only older work');
  const never = path.join(root, 'never-used');
  assert(linesOf(never).join() === NONE && !fs.existsSync(never), 'no log yet: it says so and makes no folder', fs.existsSync(never));
}
{
  const dir = path.join(root, 'unreadable');
  fs.mkdirSync(path.join(dir, LOG_FILE), { recursive: true }); // a folder where the file should be
  const logged = [];
  const lines = linesOf(dir, { log: (l) => logged.push(l) });
  assert(lines.join() === 'Unavailable (the event log could not be read).', 'a log that will not open is unavailable, never "no lane ran"', lines);
  assert(logged.length === 1 && logged[0].includes('REFUSED'), 'and the reason goes to Mako\'s own log', logged);
}
{
  const boom = { ...fs, readdirSync: () => { const e = new Error('no'); e.code = 'EACCES'; throw e; } };
  const logged = [];
  const lines = linesOf(logOf(work('day', 'one', at(29, '14:00'), at(29, '14:45'))), { fs: boom, log: (l) => logged.push(l) });
  assert(some(lines, 'Task day: 45 min') && some(lines, 'could not check whether part of this time is in a log put away'), 'a folder that can\'t be listed doesn\'t cost the numbers, and is said', lines);
  assert(logged.length === 1, 'and logged', logged);
}

{
  const dir = logOf([]);
  fs.writeFileSync(path.join(dir, LOG_FILE), 'rubbish\n');
  const lines = linesOf(dir);
  assert(!some(lines, 'No lane ran') && lines[0] === 'No lane found in the log since the last summary time (2026-12-28 22:00), but part of it could not be read.' && some(lines, 'Gap in the log, line 1'), 'a damaged log with no lane left is not "no lane ran"', lines);
}

process.stdout.write('A log put away during the day\n');
{
  const dir = logOf(work('day', 'one', at(29, '14:00'), at(29, '14:45')));
  const name = (ms) => `event-log.${new Date(ms).toISOString().replace(/[:.]/g, '-')}.jsonl`;
  fs.writeFileSync(path.join(dir, name(at(28, '12:00'))), '');
  fs.writeFileSync(path.join(dir, 'event-log.rubbish.jsonl'), '');
  assert(!some(linesOf(dir), 'put away'), 'one put away before this time changes nothing', linesOf(dir));
  fs.writeFileSync(path.join(dir, name(at(29, '08:15'))), '');
  const lines = linesOf(dir);
  assert(some(lines, 'Mako put a full log away at 2026-12-29 08:15: work before that is not in these numbers.'), 'one put away inside it is named', lines);
  const only = logOf([]);
  fs.writeFileSync(path.join(only, name(at(29, '08:15'))), '');
  assert(some(linesOf(only), 'work before that is not in these numbers') && !some(linesOf(only), 'No lane ran'), 'also when the new log is still empty, and then it never says "No lane ran"', linesOf(only));
  // The name is the one event-log.js itself gives.
  const real = logOf(work('early', 'one', at(29, '07:00'), at(29, '07:30')));
  const log = createEventLog({ dir: real, now: () => new Date(at(29, '08:15')) });
  log.readBack();
  assert(log.archive().ok && some(linesOf(real), 'put a full log away at 2026-12-29 08:15'), 'a log the app itself put away is seen', linesOf(real));
}

process.stdout.write('A long day stays short\n');
{
  const events = [];
  for (let t = 0; t < MAX_TASKS + 3; t += 1) events.push(...work(`t${t}`, 'one', at(29, '09:00') + t * 60000, at(29, '12:00') + t * 60000));
  for (let l = 0; l < MAX_LANES + 2; l += 1) events.push(...work('wide', `l${l}`, at(29, '20:00') + l, at(29, '21:00') + l));
  const dir = logOf(inOrder(events));
  fs.appendFileSync(path.join(dir, LOG_FILE), 'rubbish\n'.repeat(MAX_GAPS + 4));
  const lines = linesOf(dir);
  assert(lines.filter((l) => l.startsWith('Task ')).length === MAX_TASKS, `at most ${MAX_TASKS} tasks are listed`, lines.length);
  assert(some(lines, 'Task wide') && !some(lines, 'Task t0:'), 'the newest ones, so a long day drops its oldest', lines);
  assert(some(lines, 'and 4 older tasks not listed'), 'and the rest are counted', lines);
  assert(lines.filter((l) => l.startsWith('Lane ') && l.includes('of task wide')).length === MAX_LANES && some(lines, 'and 2 more lanes of task wide'), 'lanes too', lines);
  assert(lines.filter((l) => l.startsWith('Gap in the log')).length === MAX_GAPS && some(lines, 'and 4 more gaps in the log'), 'and gaps', lines);
  const total = lines.findIndex((l) => l.startsWith('You stepped in at least'));
  assert(total > 0 && total < lines.findIndex((l) => l.startsWith('Task ')), 'the day\'s totals come before the tasks', lines);
  assert(lines[0].includes(`${MAX_TASKS + 4} tasks, ${MAX_TASKS + 3 + MAX_LANES + 2} lanes`), 'and count every task and lane, listed or not', lines[0]);
}

process.stdout.write('The numbers so far, for "What Mako knows"\n');
{
  const dir = logOf(inOrder([
    ...work('old', 'one', at(28, '09:00'), at(28, '10:00')),
    ...work('night', 'one', at(28, '22:30'), at(28, '23:30')),
    ...work('day', 'one', at(29, '14:00'), at(29, '14:45')),
  ]));
  const soFar = (day, time, d = dir) => createDayMetrics({ dir: d, clock: EASTERN }).soFar(at(day, time));
  const m = soFar(29, '15:00');
  assert(m.head[0] === 'Since 2026-12-28 22:00: 2 tasks, 2 lanes. A lane is one agent\'s part of a task.', 'the first line says since when', m.head);
  assert(some(m.head, 'You stepped in at least') && !some(m.head, 'Task '), 'the totals stand apart from the tasks', m.head);
  assert(some(m.tasks, 'Task day: 45 min') && some(m.tasks, 'Task night: 1 h 0 min') && !some(m.tasks, 'Task old'), 'each task since then', m.tasks);
  assert(some(soFar(29, '23:00').tasks, 'Task day: 45 min'), 'after 22:00 today\'s work is still there', soFar(29, '23:00'));
  assert(!some(soFar(30, '08:00').tasks, 'Task day'), 'the next morning it starts again from 22:00', soFar(30, '08:00'));
  const none = soFar(29, '15:00', logOf([]));
  assert(none.head.join() === 'No lane ran since 2026-12-28 22:00.' && !none.tasks.length && !none.gaps.length, 'no lane: one line', none);
  const bad = path.join(root, 'so-far-unreadable');
  fs.mkdirSync(path.join(bad, LOG_FILE), { recursive: true });
  const u = soFar(29, '15:00', bad);
  assert(u.unread === true && u.head[0] === 'Unavailable (the event log could not be read).', 'a log that will not open is marked unread, never empty', u);
  assert(m.unread === false && none.unread === false, 'a read one is not', [m.unread, none.unread]);
}

process.stdout.write('What it needs\n');
{
  const bad = (o) => { try { createDayMetrics(o); return false; } catch { return true; } };
  assert(bad({}) && bad({ dir: '' }), 'a folder is required');
  const lines = createDayMetrics({ dir: logOf([]), clock: EASTERN }).lines(NaN);
  assert(lines.join() === 'Unavailable (the day to count could not be read).', 'a time that is not one gives no numbers', lines);
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nday-metrics: ${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
