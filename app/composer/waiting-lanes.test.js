'use strict';
// Run: node app/composer/waiting-lanes.test.js
//
// S80, V5 and V14 item 5: a lane that waited for another one when Mako stopped is named once after the
// restart (waiting-lanes.js), on the real dispatch core, lane-after.js, event log and start-up step, with
// fake panes. Model-free.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClaudeAdapter } = require('./adapters');
const { createDispatchCore } = require('./dispatch-server');
const { createLaneAfter } = require('./lane-after');
const { composerStartup, COMPOSER_DIR } = require('./startup');
const { LOG_FILE } = require('./event-log');
const { createWaitRecorder, waitingAtStop, tellLost, MAX_PLANS } = require('./waiting-lanes');
const { conversation } = require('../renderer/brain-conversation');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s80-waiting-'));
const receiptText = `\`\`\`mako-receipt\n${JSON.stringify({ v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [] })}\n\`\`\``;
const LANE = (id, o) => ({ lane_id: id, does: `build ${id}`, provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: [`app/${id}.js`], check: 'tests pass', tier: 1, context: 'the brief', ...o });

// One run of Mako on a user data folder. "Stopping" it is simply not using it any more.
function run(ud, o = {}) {
  const lines = [];
  const start = composerStartup({ userDataDir: ud, leaseOk: true, fencedRoles: new Set(), report: (l) => lines.push(l), ...o });
  const log = start.log;
  const live = new Map();
  const messages = new Map();
  let ids = 0;
  const iso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const adapter = createClaudeAdapter({
    log, records: start.readBack.records, write: () => ({ ok: true }), isPaused: () => false,
    launch: async (req) => { const id = `pane-${++ids}`; live.set(id, { pane_id: id, state: 'working', since: iso(), model: req.model, effort: req.effort, tier: req.tier }); return { ok: true, pane_id: id }; },
    status: (id) => live.get(id) || null, lastMessage: (id) => messages.get(id),
    mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    phraseCheckAvailable: () => true, usePhraseApproval: () => true,
  });
  const rec = createWaitRecorder({ append: (e) => log.append(e), log: (l) => lines.push(l) });
  let after = null;
  const core = createDispatchCore({
    unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sleep: async () => {}, now: () => new Date(),
    sendPath: { send: async (_a, id) => ({ pane_id: id, delivery: 'delivered' }), deliverQueued: async () => null, dropQueued: () => null, isQueued: () => false, queuedPanes: () => [] },
    randomId: () => `id${++ids}`, onEvent: (e) => { rec.onEvent(e); after.onEvent(e); }, phraseGate: () => false, phraseUsed: () => {},
    buildMode: () => require('../build-mode').effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, Date.now()),
  });
  after = createLaneAfter({
    panes: () => core.snapshot().panes, status: (id) => adapter.status(id), receipt: (id) => adapter.receipt(id),
    laneHeld: (id) => core.laneHeld(id), isPaused: () => core.isPaused(), start: (c, a) => core.handle(c, 'start_pane', a),
    tell: (e) => rec.onEvent(e), log: (l) => lines.push(l), now: () => Date.now(),
  });
  return {
    lines, start, after, core,
    plan: async (lanes, task) => (await core.handle('c1', 'propose_plan', { task_id: task, title: 'A task', repo: 'AgentCommandCenter', lanes })).ok.plan_id,
    startLane: async (p, l) => (await core.handle('c1', 'start_pane', { plan_id: p, lane_id: l })).ok.pane_id,
    end: (id) => { messages.set(id, receiptText); live.get(id).state = 'turn_ended'; },
  };
}
const file = (ud) => path.join(ud, COMPOSER_DIR, LOG_FILE);
const records = (ud) => (!fs.existsSync(file(ud)) ? [] : fs.readFileSync(file(ud), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const waits = (ud) => records(ud).filter((r) => r.kind === 'waiting').map((r) => `${r.state} ${r.task_id}/${r.lane_id}`);
const drawn = (ud) => conversation(records(ud)).map((e) => e.text);

async function main() {
  process.stdout.write('Mako stops while a lane waits\n');
  {
    const ud = path.join(tmp, 'a');
    const one = run(ud);
    const p = await one.plan([LANE('a'), LANE('b', { after: ['a'] }), LANE('c', { after: ['a', 'b'] })], 'task-x');
    await one.after.tick();
    assert(waits(ud).length === 0, 'a plan nobody started leaves no record');
    await one.startLane(p, 'a');
    await one.after.tick();
    await one.after.tick();
    assert(waits(ud).join() === 'waiting task-x/b,waiting task-x/c', 'once it runs, each waiting lane is on record, once');

    const two = run(ud);
    assert(two.start.card.tasks.map((t) => t.lane_id).join() === 'a', 'the restart card names only the lane that ran');
    assert(waits(ud).slice(2).join() === 'lost task-x/b,lost task-x/c', 'the two that never started are told');
    assert(drawn(ud).includes('c of task-x never started: it was to start after a, b, and Mako stopped first. Mako no longer has its plan, so ask for it again.'), 'the brain tab\'s conversation says so in plain words');
    assert(conversation(records(ud)).every((e) => e.type !== 'unreadable'), 'and counts no record as unreadable');
    assert(two.lines.filter((l) => /never started/.test(l)).length === 2, 'and so does the error log');

    const three = run(ud);
    assert(waits(ud).length === 4 && !three.lines.some((l) => /never started/.test(l)), 'the next start says nothing more');
    const again = await three.plan([LANE('a'), LANE('b', { after: ['a'] })], 'task-x');
    await three.startLane(again, 'a');
    await three.after.tick();
    run(ud);
    assert(waits(ud).slice(-2).join() === 'waiting task-x/b,lost task-x/b', 'planned again and lost again, it is told again');
  }

  process.stdout.write('\nNothing is said of a lane that started\n');
  {
    const ud = path.join(tmp, 'b');
    const one = run(ud);
    const p = await one.plan([LANE('a'), LANE('b', { after: ['a'] })], 'task-y');
    const a = await one.startLane(p, 'a');
    await one.after.tick();
    one.end(a);
    await one.after.tick();
    assert(one.core.snapshot().panes.some((x) => x.lane_id === 'b'), 'the lane started by itself');
    const two = run(ud);
    assert(waits(ud).join() === 'waiting task-y/b' && two.start.card.tasks.some((t) => t.lane_id === 'b'), 'the restart card has it, and the conversation says nothing more');
  }
  {
    const w = { kind: 'waiting', state: 'waiting', task_id: 't', lane_id: 'b', after: ['a'], at: 'x' };
    const intent = { kind: 'intent', action: 'start', task_id: 't', lane_id: 'b' };
    assert(waitingAtStop([w, intent]).length === 0 && waitingAtStop([intent, w]).length === 1, 'only a start after the wait ends it');
    assert(waitingAtStop([w, { ...intent, action: 'send' }]).length === 1 && waitingAtStop([w, { ...intent, task_id: 'u' }]).length === 1, 'not a brief, nor another task\'s start');
    assert(waitingAtStop([w, { kind: 'drop', task_id: 't', lane_id: 'b' }]).length === 0, 'a drop ends it');
    assert(waitingAtStop([intent, w], { tasks: [{ task_id: 't', lane_id: 'b' }] }).length === 0, 'a lane on the restart card is left to the card');
    assert(waitingAtStop(null).length === 0, 'no records, no lanes');
  }

  process.stdout.write('\nA log that fails\n');
  {
    const said = [];
    const wrote = [];
    let ok = false;
    const rec = createWaitRecorder({ append: (e) => { if (!ok) return { ok: false, reason: 'disk full' }; wrote.push(e.lane_id); return { ok: true }; }, log: (l) => said.push(l) });
    const ev = (state) => rec.onEvent({ type: 'lane_after', plan_id: 'p', lane_id: 'b', state });
    rec.onEvent({ type: 'plan_proposed', plan_id: 'p', plan: { task_id: 't', lanes: [LANE('a'), LANE('b', { after: ['a'] })] } });
    ev('waiting'); ev('paused');
    assert(wrote.length === 0 && said.length === 1 && /disk full/.test(said[0]), 'a wait that can\'t be recorded is said once');
    ok = true;
    rec.onEvent({ type: 'warning' });
    ev('waiting');
    assert(wrote.join() === 'b', 'and recorded at the next event, once');
    rec.onEvent({ type: 'plan_proposed', plan_id: 'q', plan: { task_id: 't2', lanes: [LANE('b', { after: ['a'] })] } });
    rec.onEvent({ type: 'lane_after', plan_id: 'q', lane_id: 'b', state: 'starting' });
    rec.onEvent({ type: 'lane_after', plan_id: 'q', lane_id: 'b', state: 'needs_you' });
    assert(wrote.length === 1, 'a lane whose start was tried is left to its start\'s own record');
    for (const bad of [null, 'x', {}, { type: 'lane_after', plan_id: 'none', lane_id: 'b', state: 'waiting' }]) rec.onEvent(bad);
    assert(wrote.length === 1, 'an event it doesn\'t know changes nothing');
    for (let i = 0; i <= MAX_PLANS; i++) rec.onEvent({ type: 'plan_proposed', plan_id: `m${i}`, plan: { task_id: 't', lanes: [LANE('b', { after: ['a'] })] } });
    rec.onEvent({ type: 'lane_after', plan_id: 'm0', lane_id: 'b', state: 'waiting' });
    assert(wrote.length === 1, `it keeps the newest ${MAX_PLANS} plans`);
    let threw = false;
    try { createWaitRecorder({}); } catch { threw = true; }
    assert(threw, 'and it refuses to be built without a log');
  }
  {
    const said = [];
    const row = { task_id: 't', lane_id: 'b', after: ['a'] };
    assert(tellLost([row], { append: () => { throw new Error('gone'); }, say: (l) => said.push(l) }) === 0 && said.length === 2 && /says it again/.test(said[1]), 'a lost lane that can\'t be written is still said, and stays for the next start');
  }

  process.stdout.write('\nA log so big that it is moved aside\n');
  {
    const ud = path.join(tmp, 'c');
    const one = run(ud);
    for (const r of [{ task_id: 't', lane_id: 'b', after: ['a'] }]) one.start.log.append({ kind: 'waiting', state: 'waiting', ...r });
    run(ud, { rotateAtBytes: 10 });
    assert(waits(ud).join() === 'lost t/b' && records(ud)[0].seq === 1, 'the lane is told in the new log');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nwaiting-lanes: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`x FAIL: ${e && e.stack}\n`); process.exit(1); });
