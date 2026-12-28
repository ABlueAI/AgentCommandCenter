'use strict';
// Run: node app/composer/lane-metrics.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): time per task, tokens per lane, how often Blue had to
// step in and how many lanes fell back to the full files, from the event log. A count that can't be read
// says "tokens unknown", never 0, and a damaged log still gives the rest and names the gap.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog, LOG_FILE, PROBLEM } = require('./event-log');
const { laneMetrics } = require('./lane-metrics');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + (got === undefined ? '' : ' | got ' + JSON.stringify(got)) + '\n'); failed++; }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-metrics-'));
let n = 0;
const T0 = Date.parse('2026-12-28T10:00:00.000Z');
// A real log on disk: each event is [minute, record], written through the app's own append.
function logOf(events) {
  const dir = path.join(root, `case-${++n}`);
  let minute = 0;
  const log = createEventLog({ dir, now: () => new Date(T0 + minute * 60000) });
  log.readBack();
  for (const [min, e] of events) { minute = min; const r = log.append(e); if (!r.ok) throw new Error(`the test's own record was refused: ${r.reason}`); }
  return { file: path.join(dir, LOG_FILE), read: () => createEventLog({ dir }).readBack() };
}
const metrics = (events) => laneMetrics(logOf(events).read());

const intent = (action, lane, o) => ({ kind: 'intent', action, task_id: 'task-a', lane_id: lane, provider: 'claude', model: 'opus-5.5', effort: 'high', tier: 1, ...o });
const state = (lane, pane, to, reason, o) => ({ kind: 'state', task_id: 'task-a', lane_id: lane, pane_id: pane, to, ...(reason ? { reason } : {}), ...o });
const work = { v: 1, outcome: 'done', files_changed: ['app/x.js'], tests: [], open_questions: [], claims: [] };
const receipt = (pane, o) => ({ kind: 'receipt', pane_id: pane, receipt_state: 'ok', receipt: work, ...o });
const refused = (code, message, o) => ({ kind: 'refusal', tool: 'start_pane', code, message, ...o });
const has = (m, text) => m.lines.some((l) => l.includes(text));

process.stdout.write('Time per task\n');
{
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [5, intent('start', 'two')], [5, state('two', 'p2', 'starting')],
    [30, receipt('p1')], [75, receipt('p2', { receipt: { ...work, outcome: 'failed' } })]]);
  assert(m.ok && m.tasks.length === 1 && m.tasks[0].ms === 75 * 60000, 'from the first start to the last receipt, a failed one included', m.tasks);
  assert(has(m, 'Task task-a: 1 h 15 min; you stepped in 0 times.'), 'in words', m.lines);
  assert(m.since === '2026-12-28T10:00:00.000Z' && m.until === '2026-12-28T11:15:00.000Z', 'it says which time the log covers', [m.since, m.until]);
}
{
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [30, receipt('p1')]]);
  assert(has(m, '30 min so far (1 lane has no receipt yet)'), 'a task with a lane still out is "so far"', m.lines);
}
{
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [9, { kind: 'receipt', pane_id: 'p1', receipt_state: 'none' }]]);
  assert(m.tasks[0].ms === null && has(m, 'time unknown (no receipt yet)'), 'no receipt is not a time of 0', m.lines);
}
{
  const m = metrics([[0, intent('resume', 'one', { pane_id: 'p9' })], [0, state('one', 'p1', 'starting')], [9, receipt('p1')]]);
  assert(m.tasks[0].ms === null && has(m, 'its start is not in this log'), 'a task whose start was archived has no time', m.lines);
}
{
  const m = metrics([[0, state('one', 'p1', 'working')], [9, receipt('p1')]]);
  assert(m.tasks.length === 1 && has(m, 'its start is not in this log') && has(m, 'Lane one of task task-a'), 'a lane whose whole start was archived is still shown', m.lines);
}
{
  const m = metrics([[60, intent('start', 'one')], [60, state('one', 'p1', 'starting')], [5, receipt('p1')]]);
  assert(m.tasks[0].ms === null && has(m, 'clock went back'), 'a clock that went back gives no negative time', m.lines);
}
{
  const again = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [10, receipt('p1')], [500, receipt('p1')]]);
  assert(again.tasks[0].ms === 10 * 60000, 'the same report logged again after a restart keeps its first time', again.tasks);
  const rebrief = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [10, receipt('p1')], [15, intent('send', 'one', { pane_id: 'p1' })], [40, receipt('p1')]]);
  assert(rebrief.tasks[0].ms === 40 * 60000, 'the same words after a new brief are a new report', rebrief.tasks);
}
{
  // Pane ids start again with each Mako: p1 is lane one's, then lane two's.
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [10, receipt('p1')],
    [100, intent('start', 'two', { task_id: 'task-b' })], [100, state('two', 'p1', 'starting', null, { task_id: 'task-b' })], [130, receipt('p1')]]);
  assert(m.tasks[0].ms === 10 * 60000 && m.tasks[1].ms === 30 * 60000, 'a reused pane id gives its receipt to the newer lane', m.tasks);
  const moved = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [20, intent('resume', 'one', { pane_id: 'p1' })], [20, state('one', 'p1', 'gone')], [21, state('one', 'p2', 'starting')], [50, receipt('p2')]]);
  assert(moved.tasks[0].ms === 50 * 60000, 'a resumed lane\'s receipt comes from its new pane', moved.tasks);
}

process.stdout.write('\nTokens per lane\n');
const plain = [[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [10, receipt('p1')]];
{
  const m = metrics(plain);
  assert(m.lanes[0].tokens === null && has(m, 'Lane one of task task-a: tokens unknown.') && !has(m, '0 tokens'), 'today\'s log carries no count: "tokens unknown", never 0', m.lines);
}
// The record format has no `tokens` yet, so the count is put on the records after they are read.
const withTokens = (...counts) => {
  const rb = logOf([...plain, [15, intent('send', 'one', { pane_id: 'p1' })], [40, receipt('p1')]]).read();
  rb.records.filter((r) => r.kind === 'receipt').forEach((r, i) => { if (counts[i] !== undefined) r.tokens = counts[i]; });
  return laneMetrics(rb);
};
{
  const m = withTokens(90000, 154321);
  assert(m.lanes[0].tokens === 154321 && has(m, '154,321 tokens'), 'a count is the lane\'s total at its newest receipt', m.lines);
  assert(withTokens(90000).lanes[0].tokens === null, 'an older count is not shown as the total once a newer receipt has none');
  for (const bad of [0, -5, 1.5, '12', NaN]) assert(withTokens(1, bad).lanes[0].tokens === null, `a count of ${JSON.stringify(bad)} is unknown`);
}

process.stdout.write('\nHow often Blue had to step in\n');
{
  const m = metrics([...plain,
    [11, state('one', 'p1', 'needs_you', 'asked Blue a question (q1)')], [12, state('one', 'p1', 'needs_you', 'asked Blue a question (q1)')],
    [13, { kind: 'state', pane_id: 'p1', to: 'needs_you', reason: 'asked Blue a question (q2)' }],
    [14, state('one', 'p1', 'working')], [15, state('one', 'p1', 'stalled', 'no output')]]);
  assert(m.steps.needs_you === 2 && m.steps.stalled === 1 && m.tasks[0].steps === 3, 'each question and each stall once; the same card twice in a row is one', m.steps);
}
{
  const two = 'lane one is Tier 2: waits for Blue to say "start"', ten = 'lane one-b is Tier 2: waits for Blue to say "start"';
  const m = metrics([[0, refused('tier_needs_start', two)], [1, refused('tier_needs_start', two)], [2, refused('tier_needs_start', ten)],
    [3, intent('start', 'one', { tier: 2 })], [3, state('one', 'p1', 'starting')], [4, refused('tier_needs_start', ten)], [5, refused('tier_needs_start', two)],
    [6, refused('tier_needs_phrase', 'lane c is Tier 3: waits for the safe phrase')], [7, refused('paused', 'Pause all is on')]]);
  assert(m.steps.approvals === 4, 'a start asked for again before his answer is one step; after it, a new one; other refusals are none', m.steps);
  assert(m.steps.no_task === 4 && m.tasks[0].steps === 0 && has(m, '4 of them with no task named in the log'), 'a refused start names no task in the log, and the words say so', m.lines);
  const brief = metrics([...plain, [20, refused('untrusted_needs_blue', 'send_brief for lane one: x; waits', { tool: 'send_brief', pane_id: 'p1' })]]);
  assert(brief.tasks[0].steps === 1 && brief.steps.no_task === 0, 'a refused brief is tied to its lane\'s task by its pane', brief.steps);
  assert(has(m, 'Long-run warnings are not in the log, so they are not counted.'), 'what the log does not hold is said');
}

process.stdout.write('\nLanes that fell back to the full files\n');
{
  assert(has(metrics(plain), 'fell back to the full files: unknown'), 'no lane said: unknown, not 0');
  // receipt.brain is not in the receipt's format yet, so it is put on after the read.
  const rb = logOf([...plain, [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [9, receipt('p2')], [0, intent('start', 'three')], [0, state('three', 'p3', 'starting')]]).read();
  const rs = rb.records.filter((r) => r.kind === 'receipt');
  rs[0].receipt = { ...rs[0].receipt, brain: 'fallback' };
  rs[1].receipt = { ...rs[1].receipt, brain: 'slim' };
  const m = laneMetrics(rb);
  assert(m.fallback.count === 1 && has(m, 'full files: 1 of 2; 1 lane did not say.'), 'counted among the lanes that said', m.lines);
}

process.stdout.write('\nA damaged log\n');
{
  const log = logOf(plain);
  fs.appendFileSync(log.file, '{"kind":"receipt","pane');
  const m = laneMetrics(log.read());
  assert(m.ok && m.tasks[0].ms === 10 * 60000, 'a torn last line still gives the rest', m.tasks);
  assert(m.gaps.length === 1 && m.gaps[0].kind === PROBLEM.TORN && has(m, 'Gap in the log, line 4: not JSON'), 'and names the gap', m.lines);
  const all = logOf([]);
  fs.writeFileSync(all.file, 'rubbish\n');
  const none = laneMetrics(all.read());
  assert(none.ok && has(none, 'No lane could be read from the log.') && !has(none, 'No lane has run yet.'), 'a log with nothing readable is not "no lane has run"', none.lines);
}
{
  const empty = metrics([]);
  assert(empty.ok && empty.lines.join() === 'No lane has run yet.', 'an empty log', empty.lines);
  const dir = path.join(root, 'unreadable');
  fs.mkdirSync(path.join(dir, LOG_FILE), { recursive: true }); // a folder where the file should be
  const m = laneMetrics(createEventLog({ dir }).readBack());
  assert(!m.ok && m.tasks === undefined && /^Metrics: unavailable \(the event log could not be read/.test(m.lines[0]), 'a log that will not open is unavailable, with no numbers', m);
  assert(laneMetrics(null).ok === false, 'nothing read is unavailable');
}
{
  // A big log. A search through every lane for every task took 10 seconds here; one pass takes well under one.
  const records = [];
  for (let i = 0; i < 20000; i++) {
    const at = new Date(T0 + i * 1000).toISOString();
    records.push({ ...intent('start', 'x', { task_id: `t${i}` }), at }, { ...state('x', `p${i % 50}`, 'starting', null, { task_id: `t${i}` }), at }, { ...receipt(`p${i % 50}`), at });
  }
  const t = Date.now();
  const m = laneMetrics({ state: 'ok', records, problems: [] });
  assert(m.tasks.length === 20000 && Date.now() - t < 6000, 'a log of 60,000 records is read in one pass', Date.now() - t);
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nlane-metrics: ${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
