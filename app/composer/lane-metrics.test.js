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
const { REFUSAL_CODES } = require('./contracts');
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
// The message as dispatch-server.js writes it: the code's own words, then the detail.
const refused = (code, detail, o) => ({ kind: 'refusal', tool: 'start_pane', code, message: `${REFUSAL_CODES[code]} (${detail})`, ...o });
const has = (m, text) => m.lines.some((l) => l.includes(text));

process.stdout.write('Time per task\n');
{
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [5, intent('start', 'two')], [5, state('two', 'p2', 'starting')],
    [30, receipt('p1')], [75, receipt('p2', { receipt: { ...work, outcome: 'failed' } })]]);
  assert(m.ok && m.tasks.length === 1 && m.tasks[0].ms === 75 * 60000, 'from the first start to the last receipt, a failed one included', m.tasks);
  assert(has(m, 'Task task-a: 1 h 15 min; you stepped in at least 0 times.'), 'in words', m.lines);
  assert(m.since === '2026-12-28T10:00:00.000Z' && m.until === '2026-12-28T11:15:00.000Z', 'it says which time the log covers', [m.since, m.until]);
}
{
  const m = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [30, receipt('p1')]]);
  assert(has(m, '30 min so far (1 lane still out)'), 'a task with a lane still out is "so far"', m.lines);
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
  // Restarted after Mako was: the intent names no pane, and the new pane gets the old one's id.
  const reused = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [10, receipt('p1')], [60, intent('resume', 'one')], [60, state('one', 'p1', 'starting')], [90, receipt('p1')]]);
  assert(reused.tasks[0].ms === 90 * 60000 && !reused.gaps.length, 'a resumed lane whose new pane has the old id keeps its receipts', reused.tasks);
  assert(moved.tasks[0].ms === 50 * 60000, 'a resumed lane\'s receipt comes from its new pane', moved.tasks);
}

{
  const start = [[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')]];
  const bad = { kind: 'receipt', pane_id: 'p1', receipt_state: 'unreadable', reason: 'not valid JSON' };
  const out = metrics([...start, [10, receipt('p1')], [15, intent('send', 'one', { pane_id: 'p1' })]]);
  assert(has(out, '10 min so far (1 lane still out)'), 'a lane briefed again is out again', out.lines);
  const cut = metrics([...start, [10, receipt('p1')], [15, intent('interrupt', 'one', { pane_id: 'p1' })], [40, receipt('p1')]]);
  assert(cut.tasks[0].ms === 10 * 60000 && cut.tasks[0].waiting_lanes === 0, 'an interrupt is no new work', cut.tasks);
  const only = metrics([...start, [30, bad]]);
  assert(only.tasks[0].ms === null && has(only, 'time unknown (its report could not be read)'), 'an unreadable report ends no time, and is said', only.lines);
  const between = metrics([...start, [10, receipt('p1')], [200, bad], [201, receipt('p1')]]);
  assert(between.tasks[0].ms === 10 * 60000, 'an unreadable read between two of the same report changes nothing', between.tasks);
  const mixed = metrics([...start, [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [10, receipt('p1')], [20, { ...bad, pane_id: 'p2' }]]);
  assert(has(mixed, '10 min so far (1 lane still out, 1 with a report that could not be read)'), 'an unreadable report beside a good one is said too', mixed.lines);
  const lost = metrics([[0, intent('start', 'one')], [30, receipt('p1')]]);
  assert(lost.gaps[0].kind === 'receipt_without_lane' && has(lost, 'Gap in the log, line 2: a report names a pane'), 'a report the log ties to no lane is a named gap', lost.lines);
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
  assert(m.steps.needs_you === 2 && m.steps.stalled === 1 && m.tasks[0].steps === 3, 'each question once, and a stall once the log carries one; the same card twice in a row is one', m.steps);
  const none = metrics(plain);
  assert(none.steps.stalled === null && has(none, 'Permission prompts, stalls and long-run warnings are not in the log, so they are not counted.'), 'no stall in the log is unknown, not 0, and the words say so', none.lines);
  assert(has(m, 'Permission prompts and long-run warnings are not'), 'once it carries one, stalls are counted', m.lines);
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
  for (const code of ['model_needs_ask', 'runtime_mode_escalation_denied']) {
    const ask = refused(code, 'the newest input came from a receipt; Tier 2 waits for Blue');
    const x = metrics([[0, ask], [1, ask], [2, intent('start', 'other')], [3, ask], [4, intent('start', 'one', { tier: 2, effort: 'max' })], [5, ask]]);
    assert(x.steps.approvals === 2, `${code}: asked again before he answered is one step, whatever Tier 1 started by itself; after his yes, a new one`, x.steps);
  }
  // Work that goes in by itself answers nothing.
  const heldBrief = refused('untrusted_needs_blue', 'send_brief for lane one: x', { tool: 'send_brief', pane_id: 'p1' });
  assert(metrics([...plain, [20, heldBrief], [21, intent('send', 'one', { pane_id: 'p1' })], [22, heldBrief]]).steps.approvals === 1, 'a plain brief in the same lane does not answer a held one');
  const gate = refused('tier_needs_start', two);
  assert(metrics([[0, gate], [1, intent('start', 'one', { task_id: 'task-b' })], [2, gate]]).steps.approvals === 1, 'a Tier 1 start of a same-named lane does not answer a Tier 2 one');
  const max = refused('model_needs_ask', 'opus-5.5 at max effort: Blue is asked first');
  assert(metrics([[0, max], [1, intent('start', 'one', { model: 'sonnet-5.5', effort: 'max' })], [2, max]]).steps.approvals === 1, 'Sonnet at max effort does not answer a question about Opus');
  // Two tasks, each with a lane "one", both waiting: their panes tell them apart.
  const wait = (pane) => refused('untrusted_needs_blue', 'send_brief for lane one: x', { tool: 'send_brief', pane_id: pane });
  const twins = metrics([...plain, [11, intent('start', 'one', { task_id: 'task-b' })], [11, state('one', 'p2', 'starting', null, { task_id: 'task-b' })],
    [20, wait('p1')], [21, wait('p2')], [22, intent('send', 'one', { pane_id: 'p1' })], [23, wait('p2')]]);
  assert(twins.tasks.map((t) => t.steps).join() === '1,1', 'same-named lanes of two tasks are told apart by their panes', twins.tasks);
}

{
  // Blue's yes before Mako had to ask writes no refusal: only the start itself is in the log.
  const up = (o, lane = 'one') => intent('start', lane, o);
  for (const [o, what] of [[{ tier: 2 }, 'a Tier 2 start'], [{ tier: 3 }, 'a Tier 3 start'], [{ effort: 'max' }, 'Opus at max effort']]) {
    const m = metrics([[0, up(o)]]);
    assert(m.steps.approvals === 1 && m.tasks[0].steps === 1 && has(m, 'you stepped in at least 1 time.'), `${what} allowed before Mako asked is one step, on its task`, m.lines);
  }
  assert(metrics([[0, up({})], [1, up({ model: 'sonnet-5.5', effort: 'max' }, 'two')]]).steps.approvals === 0, 'a start that needs no word of his is none');
  const gate = refused('tier_needs_start', 'lane one is Tier 2: waits for Blue to say "start"');
  assert(metrics([[0, gate], [1, up({ tier: 2 })]]).steps.approvals === 1, 'a start he allowed after a refusal is counted once, not twice');
  const gateTwo = refused('tier_needs_start', 'lane two is Tier 2: waits for Blue to say "start"');
  assert(metrics([[0, gateTwo], [1, up({ tier: 2 })], [2, up({ tier: 2 }, 'two')]]).steps.approvals === 1, 'also when another lane was refused than the one that starts first');
  const held = refused('untrusted_needs_blue', 'send_brief for lane one: x', { tool: 'send_brief', pane_id: 'p1' });
  assert(metrics([...plain, [20, held], [21, up({ tier: 2 }, 'two')]]).steps.approvals === 1, 'also when a held brief is what he was asked about');
  const all = metrics([[0, up({ tier: 2 })], [0, state('one', 'p1', 'starting')], [1, up({ tier: 2 }, 'two')], [1, state('two', 'p2', 'starting')], [2, up({ tier: 2 }, 'three')]]);
  assert(all.steps.approvals === 1, '"start all" is one click, so its starts are one step', all.steps);
  const first = [[0, up({ tier: 2 })], [0, state('one', 'p1', 'starting')]];
  assert(metrics([...first, [1, intent('send', 'one', { tier: 2, pane_id: 'p1' })], [2, up({ tier: 2 }, 'two')]]).steps.approvals === 1, 'also with a brief between its starts');
  assert(metrics([...first, [30, receipt('p1')], [31, up({ tier: 2 }, 'two')]]).steps.approvals === 1, 'also when a lane waited for the first one\'s report');
  assert(metrics([[0, gate], ...first, [1, up({ tier: 2 }, 'two')]]).steps.approvals === 1, 'also when the first lane had been refused before it');
  assert(metrics([[0, gate], [1, up({ tier: 2 })], [1, state('one', 'p1', 'gone')], [2, up({ tier: 2 })]]).steps.approvals === 1, 'a refused start that then failed and is tried again is one yes');
  assert(metrics([[0, up({ tier: 2 })], [1, up({ tier: 2, task_id: 'task-b' })]]).steps.approvals === 2, 'the starts of two tasks are two steps');
  // A refused start names no task, so another task's start can look like its answer.
  const b = { tier: 2, task_id: 'task-b' };
  assert(metrics([[0, up(b, 'zero')], [1, gate], [2, up(b)], [3, up({ tier: 2 })]]).steps.approvals === 2, 'two yeses to two tasks with same-named lanes are two steps, not three');
  const taint = refused('runtime_mode_escalation_denied', 'the newest input came from a receipt; Tier 2 waits for Blue');
  assert(metrics([[0, gate], [1, taint], [2, up(b)], [3, up({ tier: 2 })]]).steps.approvals === 2, 'one start answers one refusal at most');
  assert(metrics([[0, up({ tier: 2 })], [0, state('one', 'p1', 'gone')], [1, refused('paused', 'Pause all is on')], [2, up({ tier: 2 })]]).steps.approvals === 1, 'a start that failed and is tried again is still the one yes');
}

{
  // Restarting a lane that needs his "start" or his safe phrase takes it again each time.
  const run = (tier) => [[0, intent('start', 'one', { tier })], [0, state('one', 'p1', 'starting')], [5, state('one', 'p1', 'gone')]];
  const again = (tier, o) => intent('resume', 'one', { tier, pane_id: 'p1', ...o });
  for (const tier of [2, 3]) {
    const m = metrics([...run(tier), [9, again(tier)], [9, state('one', 'p2', 'starting')]]);
    assert(m.steps.approvals === 2 && m.tasks[0].steps === 2, `a Tier ${tier} restart is a step of its own, on its task`, m.steps);
  }
  assert(metrics([...run(1), [9, again(1)]]).steps.approvals === 0, 'a Tier 1 restart needs no word of his, so it is none');
  assert(metrics([...run(2), [9, again(2)], [10, again(2)]]).steps.approvals === 2, 'a restart tried again before the lane had a pane is one step');
  assert(metrics([...run(2), [9, again(2)], [9, state('one', 'p2', 'starting')], [10, state('one', 'p2', 'gone')], [20, again(2, { pane_id: 'p2' })]]).steps.approvals === 3, 'a second restart after the lane ran is a second step');
}
{
  // A lane Blue dropped, or whose pane closed, is not "still out".
  const two = [[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [30, receipt('p1')]];
  const drop = { kind: 'drop', task_id: 'task-a', lane_id: 'two', by: 'blue' };
  for (const [end, what] of [[drop, 'dropped'], [state('two', 'p2', 'gone'), 'with a closed pane']]) {
    const m = metrics([...two, [40, end]]);
    assert(m.tasks[0].waiting_lanes === 0 && m.tasks[0].ended_lanes === 1 && has(m, 'Task task-a: 30 min (1 lane ended without a report);'), `a lane ${what} is no longer out, and is said`, m.lines);
  }
  const back = metrics([...two, [40, drop], [50, intent('resume', 'two', { pane_id: 'p2' })], [50, state('two', 'p3', 'starting')], [51, state('two', 'p2', 'gone')]]);
  assert(back.tasks[0].waiting_lanes === 1 && back.tasks[0].ended_lanes === 0, 'started again it is out again, whatever its old pane says after', back.tasks);
  const late = metrics([...two, [40, state('two', 'p2', 'gone')], [41, receipt('p2')]]);
  assert(late.tasks[0].ms === 41 * 60000 && late.tasks[0].ended_lanes === 0, 'a report read just after its pane closed still counts', late.tasks);
  const only = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [5, { ...drop, lane_id: 'one' }]]);
  assert(only.tasks[0].ms === null && has(only, 'time unknown (it ended without a report)'), 'a task whose only lane was dropped does not say "yet"', only.lines);
}

process.stdout.write('\nThe log\'s own record of each yes\n');
{
  // The record format has no `approval` yet (#1242 adds it), so these are given as they will be read.
  const yes = (what, lanes, o) => ({ kind: 'approval', task_id: 'task-a', lane_ids: lanes, what, ...o });
  const read = (events, window) => laneMetrics({ state: 'ok', problems: [], records: events.map(([min, e], i) => ({ v: 1, seq: i + 1, at: new Date(T0 + min * 60000).toISOString(), ...e })) }, window);
  const gate = refused('tier_needs_start', 'lane one is Tier 2: waits for Blue to say "start"');
  const t2 = (lane, o) => intent('start', lane, { tier: 2, ...o });
  const up = (lane, pane) => state(lane, pane, 'starting');

  const m = read([[0, gate], [1, yes('start', ['one'])], [1, t2('one')], [1, up('one', 'p1')]]);
  assert(m.steps.approvals === 1 && m.steps.no_task === 0 && m.tasks[0].steps === 1 && has(m, 'Task task-a: time unknown (no receipt yet); you stepped in at least 1 time.'), 'a yes after a refused start is one step, on its task', m.lines);
  const each = read([[0, yes('start', ['one'])], [1, t2('one')], [2, yes('start', ['two'])], [3, t2('two')], [4, yes('max', ['two'])], [5, yes('phrase', ['three'])]]);
  assert(each.steps.approvals === 4 && each.tasks[0].steps === 4, 'every click is its own step, also in one task before Mako had to ask', each.steps);
  assert(read([[0, yes('start', ['one', 'two'])], [1, t2('one')], [2, t2('two')]]).steps.approvals === 1, 'one "start all" is one, however many lanes it starts');
  const twins = read([[0, gate], [0, { ...gate, message: `${gate.message} ` }], [1, yes('start', ['one'])], [1, t2('one')], [2, yes('start', ['one'], { task_id: 'task-b' })], [2, t2('one', { task_id: 'task-b' })]]);
  assert(twins.steps.approvals === 2 && twins.tasks.map((t) => t.steps).join() === '1,1', 'same-named lanes of two tasks each get their own', twins.tasks);
  assert(read([[0, yes('start', ['one'])], [1, t2('one')], [5, gate], [6, refused('model_needs_ask', 'opus-5.5 at max effort: Blue is asked first')]]).steps.approvals === 1, 'a question he has not answered is no step of his');
  const quiet = read([[0, gate], [1, yes('brief', ['one'])]]);
  assert(quiet.steps.approvals === 1 && has(quiet, 'its start is not in this log'), 'a yes to a task with no start in the log is shown with its task', quiet.lines);

  // What the records leave out is still counted: a click the log could not take, and a Tier 2 restart, which writes none.
  assert(read([[0, yes('start', ['one'])], [1, t2('one')], [2, t2('one', { task_id: 'task-b' })]]).steps.approvals === 2, 'a start that needed his word and has no record is a step');
  const gone = [[0, yes('start', ['one'])], [0, t2('one')], [0, up('one', 'p1')], [5, state('one', 'p1', 'gone')]];
  const again = [9, intent('resume', 'one', { tier: 2, pane_id: 'p1' })];
  assert(read([...gone, again]).steps.approvals === 2, 'a restart with no record is a step: the yes to the start does not cover it', read([...gone, again]).steps);
  assert(read([...gone, [8, yes('phrase', ['one'])], again]).steps.approvals === 2, 'a restart with its own record is counted once');
  assert(read([...gone, [8, yes('phrase', ['one'])], again, [9, state('one', 'p2', 'starting')], [10, state('one', 'p2', 'gone')], [11, intent('resume', 'one', { tier: 2, pane_id: 'p2' })]]).steps.approvals === 3, 'and that record covers one restart, not the next');

  // One day: his click just before 22:00, the start just after.
  const night = [[99, yes('start', ['one'])], [101, t2('one')], [110, gate]];
  const day = (from, to) => read(night, { from: T0 + from * 60000, to: T0 + to * 60000 }).steps.approvals;
  assert(day(0, 100) === 1 && day(100, 200) === 0, 'a click belongs to the day he made it, whenever its lane starts', [day(0, 100), day(100, 200)]);
}

process.stdout.write('\nOne day of the log\n');
{
  // Minutes 0 to 100 are the day before, 100 to 200 the day asked for.
  const inDay = (events, o) => laneMetrics(logOf(events).read(), { from: T0 + 100 * 60000, to: T0 + 200 * 60000, ...o });
  const other = { task_id: 'task-b' };
  const log = [
    [0, intent('start', 'one', { tier: 2 })], [0, state('one', 'p1', 'starting')], [5, state('one', 'p1', 'needs_you', 'which one?')],
    [10, intent('start', 'old', other)], [10, state('old', 'p9', 'starting', null, other)], [20, receipt('p9')],
    [110, state('one', 'p1', 'needs_you', 'and this?')], [120, receipt('p1')],
    [210, intent('start', 'late', { ...other, tier: 2 })], [220, state('one', 'p1', 'needs_you', 'tomorrow')],
  ];
  const m = inDay(log);
  assert(m.ok && m.tasks.map((t) => t.task_id).join() === 'task-a' && m.lanes.map((l) => l.lane_id).join() === 'one', 'only what has a record that day is listed', m.lines);
  assert(m.steps.total === 1 && m.steps.needs_you === 1 && m.steps.approvals === 0 && m.tasks[0].steps === 1, 'only that day\'s steps are counted', m.steps);
  assert(m.tasks[0].ms === 120 * 60000, 'a task that began the day before keeps its whole time, and its report finds its lane', m.tasks);
  assert(m.since === new Date(T0 + 110 * 60000).toISOString() && m.until === new Date(T0 + 120 * 60000).toISOString(), 'the span is that day\'s', [m.since, m.until]);
  assert(inDay(log.slice(0, 7)).tasks[0].waiting_lanes === 1, 'a report that comes the next day is still out');
  assert(inDay([[199, intent('start', 'one')], [200, state('one', 'p1', 'needs_you', 'x')]]).steps.total === 0, 'the end of the day belongs to the next one');
  assert(inDay([[99, intent('start', 'one')], [100, state('one', 'p1', 'needs_you', 'x')]]).steps.total === 1, 'its first moment belongs to it');
  const quiet = inDay(log.slice(0, 6));
  assert(quiet.ok && quiet.lines.join() === 'No lane ran in this time.' && quiet.since === null, 'a day with nothing in it says so', quiet.lines);
  const two = inDay([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [1, intent('start', 'two')], [1, state('two', 'p2', 'starting')], [120, receipt('p1')]]);
  assert(two.lanes.length === 1 && two.tasks[0].waiting_lanes === 1, 'a silent lane of a listed task is still counted as out', two.tasks);
  const asked = inDay([[90, refused('tier_needs_start', 'lane one')], [110, refused('tier_needs_start', 'lane one')], [111, intent('start', 'one', { tier: 2 })]]);
  assert(asked.steps.total === 0, 'a question first asked the day before is that day\'s step', asked.steps);
  const back = inDay([[210, intent('start', 'x')], [150, intent('start', 'one')], [150, state('one', 'p1', 'needs_you', 'x')]]);
  assert(back.steps.total === 1 && back.lanes.length === 1, 'a clock that went back hides nothing', back.lines);
  const stall = inDay([[0, intent('start', 'one')], [1, state('one', 'p1', 'stalled')], [110, receipt('p1')]]);
  assert(stall.steps.stalled === 0, 'stalls the log holds for another day are 0 here, not unknown', stall.steps);
  for (const bad of [{ from: NaN }, { to: null }, { from: '2026-12-29' }, { from: T0 + 300 * 60000 }]) {
    assert(inDay(log, bad).ok === false && inDay(log, bad).tasks === undefined, `a day that can't be read gives no numbers (${Object.keys(bad)[0]}: ${Object.values(bad)[0]})`);
  }
  assert(laneMetrics(logOf(log).read(), null).ok === false, 'and neither does null, which is a day that got lost');
}

process.stdout.write('\nLanes that fell back to the full files\n');
{
  assert(has(metrics(plain), 'fell back to the full files: unknown'), 'no lane said: unknown, not 0');
  // receipt.brain is not in the receipt's format yet, so it is put on after the read.
  const rb = logOf([...plain, [0, intent('start', 'two')], [0, state('two', 'p2', 'starting')], [9, receipt('p2')], [0, intent('start', 'three')], [0, state('three', 'p3', 'starting')]]).read();
  const rs = rb.records.filter((r) => r.kind === 'receipt');
  rs[0].receipt = { ...rs[0].receipt, brain: 'fallback' };
  rs[1].receipt = { ...rs[1].receipt, brain: 'slim' };
  const later = { ...rs[0], at: new Date(T0 + 50 * 60000).toISOString(), receipt: { ...rs[0].receipt, brain: 'slim' } };
  const m = laneMetrics({ ...rb, records: [...rb.records, later] });
  assert(m.fallback.count === 1 && has(m, 'full files: 1 of 2; 1 lane did not say.'), 'counted among the lanes that said, and once is enough', m.lines);
}

{
  // Pane p1 went to lane two before lane one was resumed: letting go of lane one's old pane must not cut lane two off.
  const b = { task_id: 'task-b' };
  const out = metrics([[0, intent('start', 'one')], [0, state('one', 'p1', 'starting')], [1, intent('start', 'two', b)], [1, state('two', 'p1', 'starting', null, b)],
    [2, intent('resume', 'one', { pane_id: 'p1' })], [2, state('one', 'p2', 'starting')], [9, receipt('p1')]]);
  const last = (id) => out.tasks.find((t) => t.task_id === id).last_receipt_at;
  assert(out.gaps.length === 0 && last('task-b') !== null && last('task-a') === null, 'a pane another lane has taken stays with that lane', out);
}

process.stdout.write('\nA damaged log\n');
{
  const log = logOf(plain);
  fs.appendFileSync(log.file, '{"kind":"receipt","pane');
  const m = laneMetrics(log.read());
  assert(m.ok && m.tasks[0].ms === 10 * 60000, 'a torn last line still gives the rest', m.tasks);
  assert(m.gaps.length === 1 && m.gaps[0].kind === PROBLEM.TORN && has(m, 'Gap in the log, line 4: the last record was cut off'), 'and names the gap', m.lines);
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
  assert(!m.ok && m.tasks === undefined && m.lines.join() === 'Metrics: unavailable (the event log could not be read).' && !m.lines[0].includes(root), 'a log that will not open is unavailable, with no numbers', m);
  assert(laneMetrics(null).ok === false, 'nothing read is unavailable');
}
{
  // A big log. A search through every lane for every task took 10 seconds for half of it.
  const records = [];
  for (let i = 0; i < 40000; i++) {
    const at = new Date(T0 + i * 1000).toISOString();
    records.push({ ...intent('start', 'x', { task_id: `t${i}` }), at }, { ...state('x', `p${i % 50}`, 'starting', null, { task_id: `t${i}` }), at }, { ...receipt(`p${i % 50}`), at });
  }
  const t = Date.now();
  const m = laneMetrics({ state: 'ok', records, problems: [] });
  assert(m.tasks.length === 40000 && Date.now() - t < 20000, 'a log of 120,000 records is read in one pass', Date.now() - t);
  // Mako gives each pane a new number, so a real log names as many panes as lanes.
  const own = records.map((r, i) => (r.pane_id ? { ...r, pane_id: `p${Math.floor(i / 3)}` } : r));
  const t2 = Date.now();
  const m2 = laneMetrics({ state: 'ok', records: own, problems: [] });
  assert(m2.tasks.length === 40000 && m2.gaps.length === 0 && Date.now() - t2 < 5000, 'and as fast when every lane has a pane of its own', Date.now() - t2);
}
{
  // A log full of refusals that all differ, alone and between starts. Comparing each with all the others took minutes.
  const at = (i) => new Date(T0 + i * 100).toISOString();
  const no = (i) => ({ ...refused('tier_needs_start', `lane l${i} is Tier 2: waits for Blue to say "start"`), at: at(i) });
  const alone = Array.from({ length: 100000 }, (_, i) => no(i));
  const mixed = alone.map((r, i) => (i % 2 ? { ...intent('start', 'z', { task_id: `t${i}`, tier: 2 }), at: at(i) } : r));
  const held = alone.map((r, i) => (i % 2 ? { ...intent('send', 'one', { tier: 2 }), at: at(i) } : { ...refused('untrusted_needs_blue', `send_brief for lane one: ${i}`, { tool: 'send_brief', pane_id: 'p1' }), at: at(i) }));
  const first = [{ ...intent('start', 'one'), at: at(0) }, { ...state('one', 'p1', 'starting'), at: at(0) }];
  const t = Date.now();
  const a = laneMetrics({ state: 'ok', records: alone, problems: [] });
  const b = laneMetrics({ state: 'ok', records: mixed, problems: [] });
  const c = laneMetrics({ state: 'ok', records: [...first, ...held], problems: [] });
  const took = Date.now() - t;
  assert(a.steps.approvals === 100000 && b.steps.approvals === 50000 && c.steps.approvals === 50000, 'every one of very many different refusals is counted', [a.steps, b.steps, c.steps]);
  assert(took < 10000, 'and a log full of them doesn\'t hold Mako\'s window for minutes', took);
}
{
  const records = [];
  for (let i = 0; i < 150000; i++) {
    const at = new Date(T0 + i * 10).toISOString();
    records.push({ ...intent('start', `l${i}`), at }, { ...state(`l${i}`, `p${i}`, 'starting'), at }, { ...receipt(`p${i}`), at });
  }
  const m = laneMetrics({ state: 'ok', records, problems: [] });
  assert(m.ok && m.tasks[0].ms === 149999 * 10, 'one task with very many reports still has its time', m.tasks[0]);
}

fs.rmSync(root, { recursive: true, force: true });
process.stdout.write(`\nlane-metrics: ${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
