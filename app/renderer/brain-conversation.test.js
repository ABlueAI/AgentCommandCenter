'use strict';
// Run: node app/renderer/brain-conversation.test.js
// S81: the brain tab's drawn conversation, node marks, plan card and shark state
// (docs/COMPOSER-V1.md V2, V3, V3a, V4a, V4d, S2), and their DOM against a small stub.

const fs = require('fs');
const path = require('path');
const C = require('./brain-conversation');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const FIXTURES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'composer', 'fixtures', 'valid.json'), 'utf8'));
const PLAN_IN = FIXTURES.tools.propose_plan.input;
const PLAN_OUT = FIXTURES.tools.propose_plan.output;
const clone = (v) => JSON.parse(JSON.stringify(v));
const MIN = 60000;
const T0 = Date.parse('2026-12-06T12:00:00Z');
const at = (min) => new Date(T0 + min * MIN).toISOString().replace('.000Z', 'Z');
const ev = (seq, min, rest) => Object.assign({ v: 1, seq, at: at(min) }, rest);

process.stdout.write('\nKept equal to contracts.js\n');
{
  // Read from the source text, so this suite needs no installed zod.
  const src = fs.readFileSync(path.join(__dirname, '..', 'composer', 'contracts.js'), 'utf8');
  const list = (name) => {
    const m = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(src);
    return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : null;
  };
  eq(C.EVENT_KINDS, list('EVENT_KINDS'), 'event kinds match contracts.js');
  eq(C.PANE_STATES, list('PANE_STATES'), 'pane states match contracts.js');
  eq(C.EFFORTS, list('EFFORTS'), 'efforts match contracts.js');
  assert(new RegExp(`const MAX_LANES = ${C.MAX_LANES};`).test(src), 'MAX_LANES matches contracts.js');
  assert(/const MAX_ASSUMPTIONS = 10;/.test(src) && /const MAX_ASSUMPTIONS = 10;/.test(fs.readFileSync(path.join(__dirname, 'brain-conversation.js'), 'utf8')), 'MAX_ASSUMPTIONS matches contracts.js');
  assert(/assumptions: z\.array\(Text\(300\)\)/.test(src) && /const ASSUMPTION_MAX = 300;/.test(fs.readFileSync(path.join(__dirname, 'brain-conversation.js'), 'utf8')), 'an assumption\'s 300-character cap matches contracts.js');
  assert(new RegExp(`const CONTRACT_VERSION = ${C.CONTRACT_VERSION};`).test(src), 'the contract version matches contracts.js');
}

process.stdout.write('\nThe conversation from the event log (V2)\n');
{
  const entries = C.conversation(FIXTURES.events);
  eq(entries.map((e) => e.type), ['message', 'worker', 'worker', 'refusal', 'receipt', 'line', 'line', 'line'], 'every fixture record becomes one entry, in order');
  eq([entries[0].from, entries[0].text], ['blue', 'the transcript shows up way after I let go of the key'], 'Blue\'s message is drawn as he wrote it');
  assert(/^Starting lane-1 on opus-5\.5 high, Tier 1$/.test(entries[1].text), 'a start intent names the lane, model, effort and tier');
  assert(/thread_not_sendable/.test(entries[3].text), 'a refusal names its code');
  eq(entries.slice(5).map((e) => e.text), ['Pause all on (button)', 'Resume all (by phrase)', 'You dropped lane-1 of task-voice-fix'], 'Pause all, Resume all and a drop are lines');
  eq(entries[4].receipt_state, 'unreadable', 'an unreadable receipt is its own entry');
  assert(/receipt unreadable \(claims\.0\.certainty/.test(entries[4].text), 'and says why');

  const bad = C.conversation([
    ev(1, 0, { kind: 'message', from: 'blue', text: 'hi' }),
    ev(1, 1, { kind: 'message', from: 'composer', text: 'same seq' }), // not increasing
    { v: 2, seq: 3, at: at(2), kind: 'message', from: 'blue', text: 'wrong version' },
    ev(4, 3, { kind: 'teleport' }),
    ev(5, 4, { kind: 'message', from: 'stranger', text: 'not blue or composer' }),
    ev(6, 5, { kind: 'message', from: 'composer', text: 'ok' }),
    'not an object',
  ]);
  eq(bad.filter((e) => e.type === 'message').map((e) => e.text), ['hi', 'ok'], 'only readable records are drawn');
  const last = bad[bad.length - 1];
  eq([last.type, last.count], ['unreadable', 5], 'records left out are counted in one visible line, never dropped silently');

  const many = [];
  for (let i = 1; i <= C.MAX_ENTRIES + 5; i++) many.push(ev(i, i, { kind: 'message', from: i % 2 ? 'blue' : 'composer', text: `m${i}` }));
  const capped = C.conversation(many);
  eq(capped.length, C.MAX_ENTRIES + 1, 'the newest entries are shown, plus one line for the older ones');
  assert(/^5 earlier entries/.test(capped[0].text), 'that line says how many are left out');
  eq(capped[capped.length - 1].text, `m${C.MAX_ENTRIES + 5}`, 'the newest entry is last');

  const ok = C.conversation([ev(1, 0, { kind: 'receipt', pane_id: 'pane-1', receipt_state: 'ok', receipt: { v: 1, outcome: 'done', files_changed: ['a.js'], tests: [{ command: 'npm test', result: 'fail' }], open_questions: ['Keep the old flag?'], claims: [{ text: 'The delay is gone.', certainty: 'not_verified' }] } })]);
  assert(/done · 1 file changed · 1 test, 1 failing/.test(ok[0].text), 'a receipt shows its outcome, files and failing tests');
  eq(ok[0].claims, [{ text: 'The delay is gone.', certainty: 'not_verified' }], 'claims keep the certainty the worker gave (V4b), never upgraded');
  eq(ok[0].questions, ['Keep the old flag?'], 'open questions are passed on');
  const ctl = C.conversation([ev(1, 0, { kind: 'message', from: 'composer', text: 'a\u001b[31mb' })]);
  assert(!/\u001b/.test(ctl[0].text), 'control characters never reach the DOM text');
}

process.stdout.write('\nLines the reader could not parse are counted with the records\n');
{
  const one = [ev(1, 0, { kind: 'message', from: 'blue', text: 'hi' })];
  const withLines = C.conversation(one, 2);
  eq(withLines[withLines.length - 1].type, 'unreadable', 'unreadable lines add the unreadable entry');
  eq(withLines[withLines.length - 1].count, 2, 'with their count');
  const both = C.conversation([...one, ev(1, 1, { kind: 'message', from: 'composer', text: 'same seq' })], 3);
  eq(both[both.length - 1].count, 4, 'lines and records that cannot be drawn add up');
  for (const bad of [undefined, 0, -1, 1.5, '2', NaN]) {
    const r = C.conversation(one, bad);
    eq(r.map((e) => e.type), ['message'], `no unreadable entry for ${JSON.stringify(bad)}`);
  }
}

process.stdout.write('\nFinished work in one line (design brief 4.1, item 5)\n');
{
  const done = (seq, pane, more) => ev(seq, seq, { kind: 'receipt', pane_id: pane, receipt_state: 'ok', receipt: Object.assign({ v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] }, more) });
  const said = (seq, from) => ev(seq, seq, { kind: 'message', from, text: 'Hello' });
  const works = (seq, pane) => ev(seq, seq, { kind: 'state', pane_id: pane, to: 'working' });
  const shown = (log) => C.batchFinished(C.conversation(log)).map((e) => (e.type === 'finished' ? e.text : `${e.type} ${e.seq}`));
  eq(shown([done(1, 'pane-1')]), ['receipt 1'], 'one finished task keeps its card');
  eq(shown([done(1, 'pane-1'), works(2, 'pane-3'), done(3, 'pane-2'), works(4, 'pane-3')]), ['worker 2', '2 finished: pane-1, pane-2', 'worker 4'], 'two become one line at the last one\'s place, and the updates around them stay');
  for (const from of ['blue', 'composer']) eq(shown([done(1, 'pane-1'), said(2, from), done(3, 'pane-2')]), ['receipt 1', 'message 2', 'receipt 3'], `a message from ${from} between them keeps them apart`);
  eq(shown([done(1, 'a'), done(2, 'b'), said(3, 'blue'), done(4, 'c'), done(5, 'd')]), ['2 finished: a, b', 'message 3', '2 finished: c, d'], 'each stretch between messages has its own line');
  const loud = [
    ['a failed task', done(2, 'pane-2', { outcome: 'failed' })],
    ['a failing test', done(2, 'pane-2', { tests: [{ command: 'npm test', result: 'fail' }] })],
    ['a question for Blue', done(2, 'pane-2', { open_questions: ['Keep the flag?'] })],
    ['a receipt that can\'t be read', ev(2, 2, { kind: 'receipt', pane_id: 'pane-2', receipt_state: 'unreadable', reason: 'too big' })],
    ['a missing receipt', ev(2, 2, { kind: 'receipt', pane_id: 'pane-2', receipt_state: 'none' })],
  ];
  for (const [what, rec] of loud) eq(shown([done(1, 'pane-1'), rec, done(3, 'pane-3')]), ['receipt 2', '2 finished: pane-1, pane-3'], `${what} is never folded away`);
  eq(shown([done(1, 'pane-1'), done(2, 'pane-1'), done(3, 'pane-2')]), ['3 finished: pane-1 (2 times), pane-2'], 'a pane that finished twice is named once, with its count');
  eq(shown(['a', 'b', 'c', 'd', 'e', 'f'].map((p, i) => done(i + 1, p))), ['6 finished: a, b, c, d and 2 more'], 'a long list of names is cut, with how many more');
  const claims = [{ text: 'It is faster.', certainty: 'not_verified' }];
  eq(shown([done(1, 'pane-1', { claims }), done(2, 'pane-2')]), ['2 finished: pane-1, pane-2 · 1 claim not verified'], 'a claim nobody verified is said on the line (V4b)');
}

process.stdout.write('\nNode marks: receipt unreadable, no receipt, long run (V4a, V4d)\n');
{
  const log = [
    ev(1, 0, { kind: 'state', pane_id: 'p-a', to: 'working' }),
    ev(2, 10, { kind: 'state', pane_id: 'p-b', to: 'working' }),
    ev(3, 20, { kind: 'state', pane_id: 'p-b', to: 'turn_ended' }),
    ev(4, 20, { kind: 'receipt', pane_id: 'p-b', receipt_state: 'none' }),
    ev(5, 30, { kind: 'state', pane_id: 'p-c', to: 'turn_ended' }),
    ev(6, 30, { kind: 'receipt', pane_id: 'p-c', receipt_state: 'unreadable', reason: 'message larger than 16384 bytes' }),
  ];
  const m = C.paneMarks(log, T0 + 95 * MIN);
  eq(C.markWords(m.get('p-a')), ['Long run'], 'working for 90 minutes or more is a long run');
  eq(C.markWords(C.paneMarks(log, T0 + 89 * MIN).get('p-a')), [], 'not before 90 minutes');
  eq(C.markWords(m.get('p-b')), ['No receipt'], 'a turn that ended with no receipt shows "No receipt"');
  eq(C.markWords(m.get('p-c')), ['Receipt unreadable'], 'an unreadable receipt shows "Receipt unreadable"');
  const again = C.paneMarks(log.concat([ev(7, 40, { kind: 'state', pane_id: 'p-b', to: 'working' })]), T0 + 41 * MIN);
  eq(C.markWords(again.get('p-b')), [], 'a new turn clears the last turn\'s receipt mark');
  // Worker C item 6 (2): a pane that starts again has no mark; with a run start, earlier records mark nothing.
  eq(C.markWords(C.paneMarks(log.concat([ev(7, 40, { kind: 'state', pane_id: 'p-c', to: 'starting' })]), T0 + 41 * MIN).get('p-c')), [], 'a pane that starts again loses the last run\'s receipt mark');
  eq(C.markWords(C.paneMarks(log, T0 + 95 * MIN, T0 + 25 * MIN).get('p-b')), [], 'records from before this run (its start passed in) mark nothing');
  eq(C.markWords(C.paneMarks(log, T0 + 95 * MIN, T0 + 25 * MIN).get('p-c')), ['Receipt unreadable'], 'this run\'s records still mark');
  const stay = C.paneMarks([ev(1, 0, { kind: 'state', pane_id: 'p-a', to: 'working' }), ev(2, 50, { kind: 'state', pane_id: 'p-a', to: 'working' })], T0 + 91 * MIN);
  eq(C.markWords(stay.get('p-a')), ['Long run'], 'a repeated working report keeps the run\'s first start');

  // S81 step 2: the stage takes these words through setMarks, which refuses more than 4 words or
  // a word outside 1 to 40 characters. Every mark markWords can make stays inside that.
  const combos = [];
  for (const receipt of [null, 'ok', 'none', 'unreadable']) for (const longRun of [false, true]) combos.push({ receipt, longRun, workingSince: null });
  assert(combos.every((mk) => { const w = C.markWords(mk); return w.length <= 4 && w.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 40); }),
    'every mark markWords can make fits the stage\'s setMarks limits');

  // app.js wiring: the marks come from the same log read, are set before the unchanged-log early
  // return (Long run depends on the clock), and a refused read clears them.
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const refresh = appSrc.slice(appSrc.indexOf('function brainConvoRefresh('));
  const showAt = refresh.indexOf('brainMarksShow(conv, Array.isArray(res.paneRecords) ? res.paneRecords : records, Number.isFinite(res.marksSince) ? res.marksSince : undefined)');
  assert(showAt > 0 && showAt < refresh.indexOf('if (key === brainConvoKey) {'), 'brainConvoRefresh sets the marks before it skips an unchanged log');
  const refused = appSrc.slice(appSrc.indexOf('function brainConvoRefused('), appSrc.indexOf('function brainConvoRefresh('));
  assert(/brainStage\.setMarks\(new Map\(\)\)/.test(refused), 'a refused log read clears the marks');
  const show = appSrc.slice(appSrc.indexOf('function brainMarksShow('), appSrc.indexOf('function brainConvoRefused('));
  assert(/catch \{[\s\S]*setMarks\(new Map\(\)\)[\s\S]*marks-failed/.test(show) && /marks-malformed/.test(show), 'a marks failure clears them and logs why, never silent');
}

process.stdout.write('\nThe plan card (V3)\n');
{
  const r = C.planCard(PLAN_IN, PLAN_OUT);
  assert(r.ok, 'the fixture plan renders');
  const card = r.card;
  eq(card.rows.map((x) => [x.lane_id, x.model, x.effort, x.tier]), [['lane-1', 'opus-5.5', 'high', 1], ['lane-2', 'sonnet-5.5', 'medium', 1]], 'one row per lane with its model, effort and tier');
  eq(card.rows[1].after, ['lane-1'], 'the "runs after" order is kept');
  eq(card.lane_check_ok, true, 'the lane check passes');
  eq(card.agent_count, 2, 'the agent count comes from the answer');

  eq(C.planCard(PLAN_IN, Object.assign(clone(PLAN_OUT), { task_id: 'task-other' })), { ok: false, reason: 'plan-ids-mismatch' }, 'an answer for another task is refused');
  const badLane = clone(PLAN_IN); badLane.lanes[0].files = ['../outside.js'];
  eq(C.planCard(badLane, PLAN_OUT).ok, false, 'a file outside the repository is refused');
  const loop = clone(PLAN_IN); loop.lanes[0].after = ['lane-2'];
  assert(/runs after itself/.test(C.planCard(loop, PLAN_OUT).reason), 'a lane order that loops is refused');
  const unknownAfter = clone(PLAN_IN); unknownAfter.lanes[1].after = ['lane-9'];
  eq(C.planCard(unknownAfter, PLAN_OUT).ok, false, 'running after an unknown lane is refused');

  // Two lanes writing the same file with no order: both Blocked, start refused.
  const clash = clone(PLAN_IN); clash.lanes[1].files = ['app/renderer/STT-bootstrap.js']; delete clash.lanes[1].after;
  const cc = C.planCard(clash, PLAN_OUT).card;
  assert(cc.rows.every((x) => /Writes app\/renderer\/stt-bootstrap\.js|STT-bootstrap/.test(x.blocked || '')), 'two lanes writing the same file (any case) with no order are Blocked');
  eq(cc.lane_check_ok, false, 'and the card\'s lane check fails, whatever the answer said');
  eq(C.startCall(cc, 'lane-1', {}), { ok: false, reason: 'lane-conflict' }, 'start is refused for a Blocked lane');
  eq(C.startAllCalls(cc, {}), { ok: false, reason: 'lane-check-failed' }, 'start all is refused');
  const ordered = C.planCard(Object.assign(clone(clash), { lanes: clash.lanes.map((l, i) => (i === 1 ? Object.assign({}, l, { after: ['lane-1'] }) : l)) }), PLAN_OUT).card;
  eq(ordered.lane_check_ok, true, 'the same files with an order pass');
  assert(ordered.notes.some((n) => /run one after another/.test(n)), 'and the card says they run one after another');
  const server = Object.assign(clone(PLAN_OUT), { lane_check: { ok: false, conflicts: [{ lanes: ['lane-1', 'lane-2'], files: ['docs/USER-GUIDE.md'] }] } });
  const sc = C.planCard(PLAN_IN, server).card;
  eq([sc.lane_check_ok, !!sc.rows[0].blocked], [false, true], 'the server\'s own conflicts are shown even where the card found none');

  // start and start all
  eq(C.startCall(card, 'lane-1', {}), { ok: true, calls: [{ tool: 'start_pane', args: { plan_id: 'plan-1', lane_id: 'lane-1' } }] }, 'start on a ready lane is one start_pane call');
  eq(C.startCall(card, 'lane-2', {}).reason, 'waits-for-lane', 'a lane is not started before the lanes it runs after are done');
  eq(C.startCall(card, 'lane-2', { 'lane-1': 'running' }).reason, 'waits-for-lane', 'running is not done');
  eq(C.startCall(card, 'lane-2', { 'lane-1': 'done' }).ok, true, 'once they are done it starts');
  eq(C.startCall(card, 'lane-1', { 'lane-1': 'running' }).reason, 'already-started', 'a started lane is not started twice');
  eq(C.startCall(card, 'lane-9', {}).reason, 'unknown-lane', 'an unknown lane is refused');
  const all = C.startAllCalls(card, {});
  eq([all.calls.map((c) => c.args.lane_id), all.waiting], [['lane-1'], ['lane-2']], 'start all starts what can start and names what waits');

  const wide = clone(PLAN_IN);
  wide.lanes = [1, 2, 3, 4, 5].map((i) => Object.assign(clone(PLAN_IN.lanes[0]), { lane_id: `lane-${i}`, files: [`f${i}.js`] }));
  const wc = C.planCard(wide, Object.assign(clone(PLAN_OUT), { agent_count: 5 })).card;
  eq(C.startAllCalls(wc, {}).calls.length, C.MAX_AGENTS, 'start all never starts more than 3 agents at once');
  eq(C.startAllCalls(wc, { 'lane-1': 'running', 'lane-2': 'running' }).calls.map((c) => c.args.lane_id), ['lane-3'], 'running lanes count toward the 3');
  eq(C.startCall(wc, 'lane-4', { 'lane-1': 'running', 'lane-2': 'running', 'lane-3': 'running' }).reason, 'agent-cap', 'a fourth start is refused');
  eq(C.startAllCalls(wc, new Map([['lane-1', 'done'], ['lane-2', 'done'], ['lane-3', 'done'], ['lane-4', 'done'], ['lane-5', 'done']])).reason, 'nothing-to-start', 'a Map of states works, and nothing left says so');

  // Edit
  const e1 = C.editCall(PLAN_IN, 'lane-1', 'model', 'sonnet-5.5', {});
  eq([e1.ok, e1.call.tool, e1.call.args.lanes[0].model], [true, 'propose_plan', 'sonnet-5.5'], 'Edit becomes a new propose_plan call, so the server checks it again');
  eq(PLAN_IN.lanes[0].model, 'opus-5.5', 'Edit never changes the plan it was given');
  eq(C.editCall(PLAN_IN, 'lane-1', 'tier', '2', {}).call.args.lanes[0].tier, 2, 'a tier typed as text is read as a number');
  eq(C.editCall(PLAN_IN, 'lane-1', 'tier', 4, {}).reason, 'bad-value', 'tier 4 is refused');
  eq(C.editCall(PLAN_IN, 'lane-1', 'effort', 'ludicrous', {}).reason, 'bad-value', 'an unknown effort is refused');
  eq(C.editCall(PLAN_IN, 'lane-1', 'files', 'a.js, b/c.js', {}).call.args.lanes[0].files, ['a.js', 'b/c.js'], 'files typed as a list are split');
  eq(C.editCall(PLAN_IN, 'lane-1', 'files', 'C:\\Windows\\x', {}).reason, 'bad-value', 'a path outside the repository is refused');
  eq(C.editCall(PLAN_IN, 'lane-1', 'does', 'line\u001b[2Jbreak', {}).reason, 'bad-value', 'control characters in text are refused');
  eq(C.editCall(PLAN_IN, 'lane-1', 'lane_id', 'x', {}).reason, 'not-editable', 'the lane id is not editable');
  eq(C.editCall(PLAN_IN, 'lane-1', 'model', 'sonnet-5.5', { 'lane-1': 'running' }).reason, 'already-started', 'a started lane is not edited');

  // Why?
  eq(C.whyAnswer(card), { ok: true, show: PLAN_IN.why }, 'Why? shows the split\'s reason when Mako gave one');
  const noWhy = C.planCard(Object.assign(clone(PLAN_IN), { why: undefined }), PLAN_OUT).card;
  assert(/^Why did you split "Fix the push-to-talk release delay" into 2 lanes/.test(C.whyAnswer(noWhy).ask), 'otherwise it asks Mako');
}

process.stdout.write('\nThe shark\'s state (S2)\n');
{
  const log = [ev(1, 0, { kind: 'message', from: 'blue', text: 'go' })];
  eq(C.sharkState(log, {}), 'thinking', 'Blue\'s newest message with no reply: Thinking');
  eq(C.sharkState(log.concat([ev(2, 1, { kind: 'message', from: 'composer', text: 'done' })]), {}), 'idle', 'a reply: Idle');
  eq(C.sharkState(log, { speaking: true }), 'speaking', 'Mako\'s voice playing: Speaking');
  eq(C.sharkState(log, { listening: true, speaking: true }), 'listening', 'Ctrl Space held wins: Listening');
  eq(C.sharkState([], {}), 'idle', 'an empty log: Idle');
  assert(C.SHARK_STATES.length === 4, 'the four states and no others');

  // app.js's sharkStateApply, run as written (sliced out of app.js) against this model and stubs.
  const vm = require('vm');
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const from = appSrc.indexOf('let sharkListening = false;');
  const to = appSrc.indexOf('function brainConvoRefused(');
  assert(from > 0 && to > from, 'app.js has sharkStateApply before brainConvoRefused');
  const ctx = { window: { ccBrainConversation: C }, logs: [], clock: [], words: [] };
  ctx.appendLog = (l) => ctx.logs.push(l);
  ctx.voice = [];
  // As the real clock (shark-shape.js): a level counts only once the state is already 'speaking',
  // so a swapped call order would push 0 and fail the Speaking check below.
  let stubState = 'idle';
  ctx.sharkClock = { setState: (s) => { stubState = s; ctx.clock.push(s); }, setVoiceLevel: (v) => ctx.voice.push(stubState === 'speaking' ? v : 0) };
  ctx.brainStage = { setShark: (i) => ctx.words.push(i.state) };
  vm.createContext(ctx);
  const api = vm.runInContext(`(function () { ${appSrc.slice(from, to)}
    return { apply: sharkStateApply, voiceStatus: sharkVoiceStatus, set: (l, r) => { sharkListening = l; sharkLogRecords = r; } }; })()`, ctx);
  api.set(false, log); api.apply();
  eq([ctx.clock.pop(), ctx.words.pop()], ['thinking', 'Thinking'], 'Blue\'s message with no reply: the shark and its words say Thinking');
  api.set(true, log); api.apply();
  eq([ctx.clock.pop(), ctx.words.pop()], ['listening', 'Listening'], 'Ctrl Space held: Listening wins');
  api.set(false, []); api.apply();
  eq([ctx.clock.pop(), ctx.words.pop()], ['idle', 'Idle'], 'no log (a refused read): Idle, never a stale Thinking');
  // Mako's voice (tts.js's status): Speaking only while it plays, with a glow level; every other
  // status, a failure included, ends it.
  api.set(false, log);
  api.voiceStatus('loading');
  eq(ctx.clock.length, 0, 'loading the voice model changes nothing (no apply)');
  api.voiceStatus('synthesizing');
  eq(ctx.clock.length, 0, 'synthesizing changes nothing either');
  api.voiceStatus('speaking');
  eq([ctx.clock.pop(), ctx.words.pop(), ctx.voice.pop()], ['speaking', 'Speaking', 0.6], 'the voice plays: the shark and its words say Speaking, with a glow level');
  api.voiceStatus('speaking');
  eq(ctx.clock.length, 0, 'a repeated speaking status does not re-apply');
  api.set(true, log); api.apply();
  eq([ctx.clock.pop(), ctx.voice.pop()], ['listening', 0], 'Ctrl Space held while it speaks: Listening wins, no glow level');
  api.set(false, log); api.apply();
  eq(ctx.clock.pop(), 'speaking', 'Ctrl Space let go while it still speaks: back to Speaking');
  for (const end of ['idle', 'error']) {
    api.voiceStatus('speaking'); ctx.clock.length = 0; ctx.voice.length = 0; ctx.words.length = 0;
    api.voiceStatus(end);
    eq([ctx.clock.pop(), ctx.words.pop(), ctx.voice.pop()], ['thinking', 'Thinking', 0], `the voice ends (${end}): back to the log's state, glow level 0`);
    api.voiceStatus('speaking');
  }
  api.voiceStatus('idle'); ctx.clock.length = 0; ctx.voice.length = 0; ctx.words.length = 0;
  ctx.window.ccBrainConversation = undefined;
  api.voiceStatus('speaking');
  eq(ctx.clock.pop(), 'speaking', 'no conversation module: the voice still shows Speaking');
  api.voiceStatus('idle'); ctx.clock.length = 0; ctx.voice.length = 0; ctx.words.length = 0;
  ctx.window.ccBrainConversation = C;

  ctx.window.ccBrainConversation = { sharkState: () => { throw new Error('boom'); } };
  api.set(false, log); api.apply(); api.apply();
  eq([ctx.clock.pop(), ctx.words.pop()], ['idle', 'Idle'], 'a model that throws: Idle');
  eq(ctx.logs.length, 1, 'and it is logged once, not every refresh');
  assert(/REFUSED: .*shark-state-failed/.test(ctx.logs[0]) && !/boom/.test(ctx.logs[0]), 'with its fixed reason, never the exception text');
  ctx.window.ccBrainConversation = { sharkState: () => 'dancing' };
  api.set(true, log); api.apply();
  eq(ctx.clock.pop(), 'listening', 'an unknown state from the model: falls back to Listening or Idle');
  ctx.window.ccBrainConversation = undefined;
  api.set(false, log); api.apply();
  eq(ctx.clock.pop(), 'idle', 'no conversation module: Idle');

  // Wiring: the dictation status sets Listening through it; each good read feeds it before the
  // unchanged-log early return; a refused read clears it.
  assert(/sharkListening = st === 'recording';\s*sharkStateApply\(\);/.test(appSrc), 'the dictation status sets Listening through sharkStateApply');
  const ttsHandler = appSrc.slice(appSrc.indexOf('tts.onStatus('), appSrc.indexOf('tts.onStatus(') + 900);
  assert(/sharkVoiceStatus\(st\);\s*\}\);/.test(ttsHandler), 'Mako\'s voice status sets Speaking through sharkVoiceStatus, last in tts.onStatus');
  eq((appSrc.match(/tts\.onStatus\(/g) || []).length, 1, 'tts.js keeps one status listener (it holds only one), so nothing else replaces this one');
  const refresh = appSrc.slice(appSrc.indexOf('function brainConvoRefresh('));
  const feedAt = refresh.indexOf('sharkLogRecords = records;');
  assert(feedAt > 0 && feedAt < refresh.indexOf('if (key === brainConvoKey) {'), 'each good log read feeds the shark before the unchanged-log early return');
  const refused = appSrc.slice(to, appSrc.indexOf('function brainConvoRefresh('));
  assert(/sharkLogRecords = \[\];\s*sharkStateApply\(\);/.test(refused), 'a refused read drops the log part of the shark\'s state');
}

process.stdout.write('\nOnly Blue\'s own click\n');
{
  eq([C.isBlueClick({ isTrusted: true, type: 'click' }), C.isBlueClick({ isTrusted: false, type: 'click' }), C.isBlueClick({ type: 'click' }), C.isBlueClick(undefined), C.isBlueClick({ isTrusted: true, type: 'keydown' }), C.isBlueClick({ isTrusted: true })], [true, false, false, false, false, false], 'a trusted click counts; synthetic events, code, keys and an event with no type (#714) don\'t');
}

// ---- DOM ------------------------------------------------------------------------------------------
class Node {
  constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.parentNode = null; this.attrs = {}; this.className = ''; this._text = ''; this.listeners = {}; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(_v) { throw new Error('innerHTML used'); }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; return c; }
  insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; if (ref) this.children.splice(this.children.indexOf(ref), 0, c); else this.children.push(c); return c; }
  replaceChildren(...n) { this.children = []; this._text = ''; for (const c of n) this.appendChild(c); }
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { for (const fn of this.listeners[type] || []) fn(ev); }
  all(pred, out) { out = out || []; for (const c of this.children) { if (pred(c)) out.push(c); c.all(pred, out); } return out; }
}
const doc = { createElement: (tag) => new Node(tag) };
const TRUSTED = { isTrusted: true, type: 'click' };
const SYNTHETIC = { isTrusted: false, type: 'click' };

process.stdout.write('\nThe plan card shows the plan\'s assumptions (S80, D-161)\n');
{
  const none = C.planCard(PLAN_IN, PLAN_OUT);
  eq(none.ok && none.card.assumptions, [], 'a plan with no assumptions gives an empty list');
  const ASM = ['The delay is in the renderer, not the driver.', 'Blue keeps Ctrl Space for push-to-talk.'];
  const some = C.planCard(Object.assign(clone(PLAN_IN), { assumptions: ASM }), PLAN_OUT);
  eq(some.ok && some.card.assumptions, ASM, 'a plan\'s assumptions reach the card in order');
  for (const [label, bad] of [
    ['not a list', 'one line'], ['an empty line', ['']], ['a blank line', ['   ']], ['a number', [7]],
    ['a line over 300 characters', ['x'.repeat(301)]], ['11 lines', Array.from({ length: 11 }, (_, i) => `a${i}`)],
  ]) {
    eq(C.planCard(Object.assign(clone(PLAN_IN), { assumptions: bad }), PLAN_OUT), { ok: false, reason: 'plan-assumptions' }, `assumptions that are ${label} refuse the card, never a part of it`);
  }
  const blank = C.renderPlanCard(doc, none.card, {}, {});
  const boxOf = (el) => el.all((n) => n.attrs['data-assumptions'] !== undefined)[0];
  assert(boxOf(blank) && boxOf(blank).attrs['data-assumptions'] === '0', 'the card always has its assumptions section');
  assert(/No assumptions given\./.test(boxOf(blank).textContent), 'with none, it says "No assumptions given", never an empty section');
  eq(boxOf(blank).all((n) => n.tagName === 'LI').length, 0, 'and lists nothing');
  const drawn = C.renderPlanCard(doc, some.card, {}, {});
  eq(boxOf(drawn).all((n) => n.tagName === 'LI').map((n) => n.textContent), ASM, 'each assumption is drawn on its own line, in order');
  assert(/^Assumptions:/.test(boxOf(drawn).textContent) && !/No assumptions given/.test(drawn.textContent), 'under the heading "Assumptions"');
  eq(drawn.all((n) => n.attrs['data-lane'] !== undefined && n.tagName === 'LI').map((n) => n.attrs['data-lane']), ['lane-1', 'lane-2'], 'the lane rows are unchanged');
  const evil = C.renderPlanCard(doc, C.planCard(Object.assign(clone(PLAN_IN), { assumptions: ['<img src=x onerror=alert(1)>'] }), PLAN_OUT).card, {}, {});
  assert(evil.textContent.includes('<img src=x onerror=alert(1)>'), 'markup in an assumption is shown as text (textContent only)');
}

process.stdout.write('\nDOM: the plan card\n');
{
  const card = C.planCard(PLAN_IN, PLAN_OUT).card;
  const calls = [];
  const asked = [];
  const el = C.renderPlanCard(doc, card, { onStart: (id, c) => calls.push(['start', id, c]), onStartAll: (c) => calls.push(['all', c]), onEdit: (id) => calls.push(['edit', id]), onWhy: (q) => asked.push(q) }, {});
  eq(el.all((n) => n.tagName === 'LI').map((n) => n.attrs['data-lane']), ['lane-1', 'lane-2'], 'one list item per lane');
  assert(/Claude opus-5\.5 high · Tier 1 · Building/.test(el.textContent), 'each row shows provider, model, effort, tier and the reason');
  assert(/Writes: app\/renderer\/stt-bootstrap\.js/.test(el.textContent), 'and the files it writes');
  assert(/Runs after lane-1/.test(el.textContent), 'and what it runs after');
  const btn = (action, lane) => el.all((n) => n.attrs['data-action'] === action && (!lane || n.attrs['data-lane'] === lane))[0];
  const status = el.all((n) => n.attrs['data-plan-status'] !== undefined)[0];

  btn('start', 'lane-1').fire('click', SYNTHETIC);
  eq(calls.length, 0, 'a synthetic click on Start starts nothing');
  assert(/Only your own click/.test(status.textContent), 'and says why');
  btn('startAll').fire('click', SYNTHETIC);
  eq(calls.length, 0, 'a synthetic click on Start all starts nothing');
  btn('start', 'lane-1').fire('click', TRUSTED);
  eq(calls[0], ['start', 'lane-1', [{ tool: 'start_pane', args: { plan_id: 'plan-1', lane_id: 'lane-1' } }]], 'Blue\'s click on Start asks for the start_pane call');
  btn('start', 'lane-2').fire('click', TRUSTED);
  eq(calls.length, 1, 'Start on a lane that waits asks for nothing');
  assert(/runs after another/.test(status.textContent), 'and says it waits');
  btn('startAll').fire('click', TRUSTED);
  eq(calls[1][0], 'all', 'Blue\'s click on Start all asks for its calls');
  assert(/lane-2 waits for their turn/.test(status.textContent), 'and names what waits');
  btn('edit', 'lane-2').fire('click', TRUSTED);
  eq(calls[2], ['edit', 'lane-2'], 'Edit opens the lane for editing');
  btn('why').fire('click', TRUSTED);
  assert(el.all((n) => n.attrs['data-why'] !== undefined)[0].textContent === PLAN_IN.why, 'Why? shows the reason');
  eq(asked.length, 0, 'and asks nothing when the reason is there');

  const started = C.renderPlanCard(doc, card, {}, { 'lane-1': 'running' });
  eq(started.all((n) => n.attrs['data-action'] === 'start').map((n) => n.attrs['data-lane']), ['lane-2'], 'a started lane has no Start or Edit');
  eq(started.all((n) => n.tagName === 'LI')[0].attrs['data-state'], 'running', 'and shows its state');

  const clash = clone(PLAN_IN); clash.lanes[1].files = clone(clash.lanes[0].files); delete clash.lanes[1].after;
  const bel = C.renderPlanCard(doc, C.planCard(clash, PLAN_OUT).card, {}, {});
  eq(bel.all((n) => n.attrs['data-blocked'] === 'true').length, 2, 'Blocked lanes say so, with the reason');
  eq(bel.all((n) => n.attrs['data-lane-check'] === 'failed').length, 1, 'the lane check line says it did not pass');
}

process.stdout.write('\nDOM: the plan card, every button and its handler\n');
let planHandlerChecks = Promise.resolve();
{
  const card = C.planCard(PLAN_IN, PLAN_OUT).card;
  const btnOf = (el) => (action, lane) => el.all((n) => n.attrs['data-action'] === action && (!lane || n.attrs['data-lane'] === lane))[0];
  const statusOf = (el) => el.all((n) => n.attrs['data-plan-status'] !== undefined)[0];
  const whyOf = (el) => el.all((n) => n.attrs['data-why'] !== undefined)[0];
  const noReason = clone(card); noReason.why = '';

  // Edit and Why? act only on Blue's own click, like Start.
  const seen = [];
  const sx = C.renderPlanCard(doc, noReason, { onEdit: (id) => seen.push(['edit', id]), onWhy: (q) => seen.push(['why', q]) }, {});
  btnOf(sx)('edit', 'lane-1').fire('click', SYNTHETIC);
  btnOf(sx)('why').fire('click', SYNTHETIC);
  eq(seen.length, 0, 'a synthetic click on Edit or Why? reaches no handler');
  assert(/Only your own click acts on this card/.test(statusOf(sx).textContent), 'and the card says why');
  eq(whyOf(sx).textContent, '', 'and Why? shows no "Asking" line');

  // No handler wired: every button says so instead of doing nothing.
  const bare = C.renderPlanCard(doc, noReason, {}, {});
  btnOf(bare)('start', 'lane-1').fire('click', TRUSTED);
  assert(/not-wired/.test(statusOf(bare).textContent), 'Start with no handler says not-wired');
  statusOf(bare).textContent = '';
  btnOf(bare)('startAll').fire('click', TRUSTED);
  assert(/not-wired/.test(statusOf(bare).textContent) && !/Starting/.test(statusOf(bare).textContent), 'Start all with no handler says not-wired, never "Starting"');
  statusOf(bare).textContent = '';
  btnOf(bare)('edit', 'lane-1').fire('click', TRUSTED);
  assert(/not-wired/.test(statusOf(bare).textContent), 'Edit with no handler says not-wired');
  btnOf(bare)('why').fire('click', TRUSTED);
  assert(/not-wired/.test(whyOf(bare).textContent) && !/Asking/.test(whyOf(bare).textContent), 'Why? with no handler says not-wired, never "Asking Mako why"');

  // A handler that throws is shown at once.
  const thrower = C.renderPlanCard(doc, card, { onStart: () => { throw new Error('boom'); } }, {});
  btnOf(thrower)('start', 'lane-1').fire('click', TRUSTED);
  assert(/handler-failed/.test(statusOf(thrower).textContent), 'a handler that throws shows handler-failed');

  // A refusal or a rejection from the handler comes back to the card.
  const refused = C.renderPlanCard(doc, card, { onStart: () => Promise.resolve({ ok: false, reason: 'tier-needs-start' }) }, {});
  btnOf(refused)('start', 'lane-1').fire('click', TRUSTED);
  const rejected = C.renderPlanCard(doc, card, { onStartAll: () => Promise.reject(new Error('pipe closed')) }, {});
  btnOf(rejected)('startAll').fire('click', TRUSTED);
  const whyRejected = C.renderPlanCard(doc, noReason, { onWhy: () => Promise.reject(new Error('no composer')) }, {});
  btnOf(whyRejected)('why').fire('click', TRUSTED);
  eq(whyOf(whyRejected).textContent, 'Asking Mako why…', 'Why? with a wired handler says it is asking');
  const okCard = C.renderPlanCard(doc, card, { onStart: () => Promise.resolve({ ok: true }) }, {});
  btnOf(okCard)('start', 'lane-1').fire('click', TRUSTED);
  planHandlerChecks = new Promise((resolve) => setImmediate(resolve)).then(() => {
    assert(/tier-needs-start/.test(statusOf(refused).textContent), 'a refusal from the handler is shown on the card');
    assert(/handler-failed/.test(statusOf(rejected).textContent), 'a rejected Start all shows handler-failed');
    assert(/handler-failed/.test(whyOf(whyRejected).textContent), 'a rejected Why? replaces "Asking Mako why" with handler-failed');
    eq(statusOf(okCard).textContent, '', 'an accepted start leaves the status empty');
  });
}

process.stdout.write('\nThe conversation column: refusals and fixed lines (app.js brainConvoRefresh, run as written)\n');
const convoRefreshChecks = (async () => {
  const vm = require('vm');
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  const from = appSrc.indexOf('let brainConvoBusy = false;');
  const to = appSrc.indexOf('function brainTabShowing(');
  assert(from > 0 && to > from, 'app.js has the conversation column code before brainTabShowing');
  const host = new Node('div');
  const ctx = { window: { ccBrainConversation: C }, document: doc, logs: [], answer: null, Promise, Error, String, Number, Array, Map, Object, Date, setTimeout };
  ctx.appendLog = (l) => ctx.logs.push(l);
  ctx.cc = { composerLogRead: () => (typeof ctx.answer === 'function' ? ctx.answer() : Promise.resolve(ctx.answer)) };
  ctx.sharkClock = { setState: () => {} };
  ctx.brainStage = { convoLogHost: host, setShark: () => {}, setMarks: () => true };
  vm.createContext(ctx);
  const refresh = vm.runInContext(`(function () { ${appSrc.slice(from, to)}
    return brainConvoRefresh; })()`, ctx);
  const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  const entries = (kind) => host.all((n) => n.attrs['data-entry'] === kind);
  const run = async (answer) => { ctx.answer = answer; refresh(); await settle(); };

  await run({ ok: true, records: FIXTURES.events, unreadable: 0 });
  assert(entries('message').length > 0, 'a good read draws the conversation');
  // One more record: app.js hands the column to showConversation, which keeps what is on screen.
  const firstNode = entries('message')[0];
  const one = FIXTURES.events.concat([ev(90, 0, { kind: 'message', from: 'composer', text: 'one more' })]);
  await run({ ok: true, records: one, unreadable: 0 });
  assert(entries('message')[0] === firstNode && /one more/.test(host.textContent), 'a new record is added without redrawing the entries on screen');
  // The same log: not drawn again the same day, drawn again the next day, so a time gets its day.
  let draws = 0;
  let shift = 0;
  ctx.Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(Date.now() + shift); } };
  ctx.window.ccBrainConversation = Object.assign({}, C, { renderEntries: (d, e) => { draws += 1; return C.renderEntries(d, e, Date.now() + shift); } });
  await run({ ok: true, records: one, unreadable: 0 });
  eq(draws, 0, 'the same log on the same day is not drawn again');
  shift = 36 * 3600000;
  await run({ ok: true, records: one, unreadable: 0 });
  eq(draws, 1, 'on the next day it is, once');
  assert(entries('message')[0] === firstNode, 'and the entries on screen are still the same elements');
  ctx.Date = Date;
  ctx.window.ccBrainConversation = C;

  await run({ ok: false, reason: 'composer-log-not-open' });
  eq(entries('refused').length, 1, 'a refused read draws the refused line');
  assert(/composer-log-not-open/.test(host.textContent), 'with its reason');
  eq(entries('message').length, 0, 'and no message from the last good read is left');
  await run({ ok: false, reason: '<b>Bad Reason</b>' });
  assert(/\(read-failed\)/.test(host.textContent) && !/Bad Reason/.test(host.textContent), 'a reason with markup or capitals is shown as read-failed');
  await run({ ok: true, records: [], unreadable: 0 });
  assert(/No conversation with Mako yet\./.test(host.textContent), 'an empty log says so');
  await run({ ok: true, records: [], unreadable: 0, truncated: true });
  assert(/Older entries are in the vault note/.test(host.textContent), 'a cut-off log says where the older entries are');

  ctx.logs.length = 0;
  const gone = () => { const e = new Error('C:\\Users\\blue\\secret path'); e.code = 'EACCES'; return Promise.reject(e); };
  await run(gone);
  await run(gone);
  assert(/\(read-failed\)/.test(host.textContent), 'a rejected read shows read-failed');
  eq(ctx.logs.length, 1, 'and it is logged once per failure run, not every refresh');
  assert(/could not be read \(read-failed: Error EACCES\)/.test(ctx.logs[0] || ''), 'with the error\'s kind and code in Logs');
  assert(!/secret path/.test(ctx.logs.join('')), 'never its message, which may hold a path');

  await run({ ok: true, records: FIXTURES.events, unreadable: 0 });
  const realConversation = C.conversation;
  ctx.window.ccBrainConversation = Object.assign({}, C, { conversation: () => { throw new TypeError('draw bug'); } });
  ctx.logs.length = 0;
  const newer = { ok: true, records: FIXTURES.events.concat([ev(99, 0, { kind: 'message', from: 'blue', text: 'new' })]), unreadable: 0 };
  await run(newer);
  await run(newer);
  assert(/\(draw-failed\)/.test(host.textContent), 'a bug while drawing shows draw-failed, not read-failed');
  eq(ctx.logs.filter((l) => /draw-failed/.test(l)).length, 1, 'a drawing bug that lasts is logged once, not every refresh');
  assert(/could not be drawn \(draw-failed: TypeError\)/.test(ctx.logs.join('')), 'and Logs names it with the error\'s kind');
  ctx.window.ccBrainConversation = Object.assign({}, C, { conversation: realConversation });

  ctx.window.ccBrainConversation = undefined;
  ctx.logs.length = 0;
  refresh(); refresh();
  assert(/conversation-module-missing/.test(host.textContent), 'a missing module shows its reason in the column');
  eq(ctx.logs.length, 1, 'and writes one Logs line');
  assert(/conversation-module-missing: brain-conversation\.js did not load/.test(ctx.logs[0] || ''), 'naming what is missing');
})();

process.stdout.write('\nDOM: the conversation\n');
{
  const el = C.renderEntries(doc, C.conversation(FIXTURES.events.concat([{ bad: true }])));
  eq(el.all((n) => n.attrs['data-entry'] === 'message').map((n) => n.attrs['data-from']), ['blue'], 'messages are drawn with who wrote them');
  eq(el.all((n) => n.attrs['data-entry'] === 'refusal').length, 1, 'refusals are small cards');
  assert(el.all((n) => n.attrs['data-entry'] === 'refusal')[0].className.includes('mk-card-alert'), 'in the alert style');
  eq(el.all((n) => n.attrs['data-entry'] === 'unreadable').length, 1, 'an unreadable record shows its line');
  const evil = C.renderEntries(doc, C.conversation([ev(1, 0, { kind: 'message', from: 'composer', text: '<img src=x onerror=alert(1)>' })]));
  assert(evil.textContent.includes('<img src=x onerror=alert(1)>'), 'markup in a message is shown as text (textContent only)');

  // Each entry says when it was written, in local time, whatever this machine's zone and locale are.
  const now = new Date(2026, 11, 30, 15, 0).getTime();
  const local = (...a) => new Date(...a).toISOString();
  const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  eq(C.entryTime(local(2026, 11, 30, 0, 5), now), time(new Date(2026, 11, 30, 0, 5)), 'an entry of today shows its time alone');
  eq(C.entryTime(local(2026, 11, 29, 23, 55), now), `${new Date(2026, 11, 29).toLocaleDateString([], { weekday: 'short' })} ${time(new Date(2026, 11, 29, 23, 55))}`, 'last night\'s names its day');
  const month = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  eq(C.entryTime(local(2026, 11, 23, 9, 0), now), `${month(new Date(2026, 11, 23))}, ${time(new Date(2026, 11, 23, 9, 0))}`, 'a week back shows the date, never the same weekday as today');
  eq(C.entryTime(local(2026, 11, 24, 9, 0), now), `${new Date(2026, 11, 24).toLocaleDateString([], { weekday: 'short' })} ${time(new Date(2026, 11, 24, 9, 0))}`, 'six days back still names the weekday');
  eq(C.entryTime(local(2026, 11, 31, 9, 0), now), `${month(new Date(2026, 11, 31))}, ${time(new Date(2026, 11, 31, 9, 0))}`, 'a time ahead of this clock shows its date');
  eq([C.entryTime(null, now), C.entryTime('nonsense', now)], ['', ''], 'no time, or one that can\'t be read, shows none');
  const drawn = C.renderEntries(doc, C.conversation(FIXTURES.events.concat([{ bad: true }])), now);
  eq(drawn.children.map((n) => n.all((x) => x.tagName === 'TIME').length), drawn.children.map((n) => (n.attrs['data-entry'] === 'unreadable' ? 0 : 1)), 'every log record is drawn with one time, the unreadable count with none');
  eq(drawn.children[0].attrs['data-seq'], String(FIXTURES.events[0].seq), 'and with its record number');
}

Promise.all([planHandlerChecks, convoRefreshChecks]).then(() => {
  process.stdout.write(`\nbrain-conversation: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}, (e) => { process.stdout.write(`\nbrain-conversation: the handler checks threw: ${e && e.message}\n`); process.exit(1); });
