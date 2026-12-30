'use strict';
// Run: node app/composer/finished-lane-place.test.js
//
// Issue #1280 (docs/COMPOSER-V1.md V3, "at most 3 agents at once per task"): a worker whose turn has
// ended with a done report no longer takes one of the task's 3 places, or one of the build mode's
// lanes, though its pane stays open. Every other open pane still does, and a finished worker that gets
// a new brief takes a place again first. On the real dispatch core, Claude adapter, send path, event
// log and lane watch, with a stand-in launcher and panes. No timer runs here unless a check calls it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore } = require('./dispatch-server');
const buildMode = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-finished-place-'));
let n = 0;

const REPORT = (o) => ({ v: 1, outcome: 'done', files_changed: [], tests: [], open_questions: [], claims: [], ...o });
const BRIEF = { brief: 'x'.repeat(220), done_checks: ['the tests pass'] };
const settled = () => new Promise((r) => setImmediate(r));

function rig(o = {}) {
  const log = createEventLog({ dir: path.join(tmpRoot, `case-${++n}`) });
  log.readBack();
  const live = new Map(), reports = new Map(), events = [], unreadable = new Set();
  const r = { live, events, unreadable, mode: o.mode || 'full_tilt', submits: true, typed: 0 };
  let ids = 0, clock = Date.parse('2026-12-30T08:00:00Z');
  const at = () => { clock += 1000; return new Date(clock).toISOString().replace(/\.\d{3}Z$/, 'Z'); };
  const type = (id, data) => {
    if (!data.startsWith('\u001b[200~')) return { ok: true };
    r.typed += 1;
    if (r.submits) live.set(id, { ...live.get(id), state: 'working', since: at() });
    return { ok: true };
  };
  const adapter = createClaudeAdapter({
    log, records: [], isPaused: () => false,
    launch: async (req) => {
      const id = `pane-${req.lane_id}`;
      live.set(id, { pane_id: id, state: 'starting', since: at(), model: req.model, effort: req.effort, tier: req.tier });
      return { ok: true, pane_id: id };
    },
    write: type,
    status: (id) => { if (unreadable.has(id)) throw new Error('unreadable'); return live.get(id) || null; },
    readReceipt: (id) => reports.get(id) || { state: 'none', why: 'not_received' },
    mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  });
  const sendPath = createSendPath({ write: type, sleep: async () => { await r.wait; }, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => r.core.isPaused() });
  r.core = createDispatchCore({ unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'], sendPath,
    sleep: async () => {}, now: () => new Date(clock), randomId: () => `id${++ids}`, onEvent: (e) => events.push(e), worktreeOf: () => '/w/AgentCommandCenter',
    buildMode: () => { if (r.mode === 'throws') throw new Error('locked'); return buildMode.effectiveMode({ mode: r.mode, ends: '2099-12-31' }, new Date(clock)); } });
  const call = (name, args) => r.core.handle('c1', name, args);
  r.plan = async (lanes, task) => {
    const p = await call('propose_plan', { task_id: task || 'task-a', title: 'A task', repo: 'AgentCommandCenter',
      lanes: lanes.map((l) => ({ does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: [`${l.lane_id}.js`], check: 'tests pass', tier: 1, context: 'the brief', ...l })) });
    if (!p.ok) throw new Error(JSON.stringify(p.refusal));
    return p.ok.plan_id;
  };
  r.start = (plan_id, lane_id) => call('start_pane', { plan_id, lane_id });
  r.brief = (lane_id) => call('send_brief', { pane_id: `pane-${lane_id}`, ...BRIEF });
  r.read = (lane_id) => call('read_receipt', { pane_id: `pane-${lane_id}` });
  r.end = (lane_id, report) => { // the turn ends; the report (none when absent) is there to be read
    if (report) reports.set(`pane-${lane_id}`, report); else reports.delete(`pane-${lane_id}`);
    return r.state(lane_id, 'turn_ended');
  };
  r.state = async (lane_id, state) => {
    const id = `pane-${lane_id}`;
    live.set(id, { ...live.get(id), state, since: at() });
    await r.core.onPaneState(id, state);
    await settled();
  };
  r.go = async (plan_id, lane_id) => { // started and briefed
    const s = await r.start(plan_id, lane_id);
    if (!s.ok) throw new Error(`start ${lane_id}: ${JSON.stringify(s.refusal)}`);
    const b = await r.brief(lane_id);
    if (!b.ok) throw new Error(`brief ${lane_id}: ${JSON.stringify(b.refusal)}`);
  };
  return r;
}
const DONE = { state: 'ok', receipt: REPORT() };
const FAILED = { state: 'ok', receipt: REPORT({ outcome: 'failed' }) };
const code = (r) => (r && r.refusal ? r.refusal.code : r && r.ok ? 'ok' : 'nothing');
const four = ['a', 'b', 'c', 'd'].map((x) => ({ lane_id: x }));

async function finishedFreesItsPlace() {
  process.stdout.write('A finished worker frees its place\n');
  {
    const r = rig();
    const p = await r.plan([{ lane_id: 'a' }, { lane_id: 'b', after: ['a'] }, { lane_id: 'c', after: ['b'] }, { lane_id: 'd', after: ['c'] }]);
    for (const x of ['a', 'b', 'c']) { await r.go(p, x); await r.end(x, DONE); }
    const d = await r.start(p, 'd');
    assert(code(d) === 'ok' && r.live.size === 4, `the fourth of four in a row starts, with the three finished panes still open (got ${code(d)})`);
  }
  {
    const r = rig({ mode: 'steady' });
    const p = await r.plan([{ lane_id: 'a' }, { lane_id: 'b', after: ['a'] }, { lane_id: 'c', after: ['b'] }]);
    for (const x of ['a', 'b']) { await r.go(p, x); await r.end(x, DONE); }
    assert(code(await r.start(p, 'c')) === 'ok', 'steady (2 lanes): the third of three in a row starts too');
    const q = await r.plan([{ lane_id: 'e' }, { lane_id: 'f' }], 'task-b');
    assert(code(await r.start(q, 'e')) === 'ok' && code(await r.start(q, 'f')) === 'build_mode_limit', 'and steady still allows no third lane at work, whatever its task');
  }
}

async function othersKeepTheirs() {
  process.stdout.write('Every other open pane keeps its place\n');
  const finishedA = async (r, p) => { await r.go(p, 'a'); await r.end('a', DONE); await r.start(p, 'b'); };
  const cases = {
    'not briefed yet': async (r, p) => { await r.start(p, 'a'); await r.state('a', 'turn_ended'); },
    'at work': async (r, p) => { await r.go(p, 'a'); },
    'waiting for Blue after its done report': async (r, p) => { await finishedA(r, p); await r.state('a', 'needs_you'); },
    'failed, with its one retry to come': async (r, p) => { await r.go(p, 'a'); await r.end('a', FAILED); },
    'its report not in yet': async (r, p) => { await r.go(p, 'a'); await r.end('a', null); },
    'done before, its next report not in yet': async (r, p) => { await finishedA(r, p); await r.brief('a'); await r.end('a', null); },
    'a brief queued for it while it waited for Blue': async (r, p) => {
      await finishedA(r, p);
      await r.state('a', 'needs_you');
      if (code(await r.brief('a')) !== 'ok') throw new Error('the brief was not queued');
      r.live.set('pane-a', { ...r.live.get('pane-a'), state: 'turn_ended' }); // ended, and Mako has not been told yet
    },
    'its report unreadable': async (r, p) => { await r.go(p, 'a'); await r.end('a', { state: 'unreadable', reason: 'not JSON' }); },
    'stopped for writing outside its files': async (r, p) => { await finishedA(r, p); await r.core.onWorkerWrite('pane-a', '/w/AgentCommandCenter/other.js'); },
    'its state unreadable': async (r, p) => { await finishedA(r, p); r.unreadable.add('pane-a'); },
    'held for Blue, its next report not fitting': async (r, p) => {
      await finishedA(r, p);
      await r.end('a', { state: 'ok', receipt: REPORT({ outcome: 'maybe' }) });
      await r.read('a');
      if (!r.core.laneHeld('pane-a')) throw new Error('the lane is not held');
    },
    'a brief that may have been typed but was never seen taken': async (r, p) => {
      await finishedA(r, p);
      r.submits = false;
      const b = await r.brief('a');
      r.submits = true;
      if (code(b) !== 'submit_not_confirmed') throw new Error(`the brief was ${code(b)}`);
    },
  };
  for (const [what, set] of Object.entries(cases)) {
    const r = rig();
    const p = await r.plan(four);
    await set(r, p);
    for (const x of ['b', 'c']) if (!r.live.has(`pane-${x}`)) await r.start(p, x);
    const d = await r.start(p, 'd');
    assert(code(d) === 'agent_cap_reached' && r.live.size === 3, `${what}: it still counts (got ${code(d)})`);
  }
  {
    const r = rig();
    const p = await r.plan(four);
    await r.go(p, 'a'); await r.end('a', DONE);
    await r.core.onSubagent('pane-a', { kind: 'start', id: 's1', type: 'general-purpose' });
    await r.start(p, 'b'); await r.start(p, 'c');
    const d = await r.start(p, 'd');
    assert(code(d) === 'agent_cap_reached' && /3 agents running, 1 of them started by its workers/.test(d.refusal.message), 'a finished worker\'s helper that still runs counts, and the refusal says so');
  }
}

async function aNewTaskTakesAPlace() {
  process.stdout.write('A finished worker with a new task takes a place first\n');
  {
    const r = rig();
    const p = await r.plan(four);
    await r.go(p, 'a'); await r.end('a', DONE);
    for (const x of ['b', 'c', 'd']) await r.go(p, x);
    const typed = r.typed;
    const no = await r.brief('a');
    assert(code(no) === 'agent_cap_reached' && r.typed === typed, `three others at work: its next task is refused and nothing is typed (got ${code(no)})`);
    await r.end('c', DONE);
    await r.read('c');
    assert(code(await r.brief('a')) === 'ok' && r.live.get('pane-a').state === 'working', 'once one has finished, the same brief goes in');
    assert(code(await r.brief('c')) === 'agent_cap_reached', 'and that one now waits for a place itself');
    await r.end('b', FAILED);
    assert(code(await r.brief('b')) === 'ok', 'a failed worker kept its place, so its one retry is not refused');
  }
  {
    const r = rig();
    const p = await r.plan([{ lane_id: 'a', tier: 2 }, ...four.slice(1)]);
    const start = () => r.core.approve({ caller_id: 'c1', plan_id: p, lane_id: 'a', kind: 'start' });
    start();
    await r.go(p, 'a'); await r.end('a', DONE);
    for (const x of ['b', 'c', 'd']) await r.go(p, x);
    await r.read('a'); // the Composer has read a report, so a Tier 2 brief needs Blue's "start"
    start();
    const no = await r.brief('a');
    await r.state('b', 'gone');
    const yes = await r.brief('a');
    assert(code(no) === 'agent_cap_reached' && code(yes) === 'ok', `a refusal for the count does not use up Blue's "start" (got ${code(no)}, ${code(yes)})`);
  }
  for (const how of ['brief', 'queued brief']) {
    const r = rig();
    const p = await r.plan(four);
    await r.go(p, 'a'); await r.end('a', DONE);
    await r.go(p, 'b'); await r.go(p, 'c');
    if (how === 'queued brief') { await r.read('a'); await r.state('a', 'needs_you'); await r.brief('a'); }
    let go;
    r.submits = false;
    r.wait = new Promise((res) => { go = res; }); // the paste is in, and Mako waits to see it taken
    const a = how === 'brief' ? r.brief('a') : r.end('a', DONE).then(() => ({ ok: true }));
    for (let i = 0; i < 1000 && r.typed < 4; i++) await settled();
    assert(r.typed === 4, `the ${how} is being typed`);
    const d = await r.start(p, 'd');
    r.live.set('pane-a', { ...r.live.get('pane-a'), state: 'working' });
    go();
    assert(code(d) === 'agent_cap_reached' && code(await a) === 'ok', `and it has its place already (got ${code(d)})`);
  }
  for (const first of ['start', 'brief']) {
    const r = rig();
    const p = await r.plan(four);
    await r.go(p, 'a'); await r.end('a', DONE);
    await r.go(p, 'b'); await r.go(p, 'c');
    const calls = [() => r.start(p, 'd'), () => r.brief('a')];
    if (first === 'brief') calls.reverse();
    const got = (await Promise.all(calls.map((c) => c()))).map(code);
    assert(got.sort().join() === 'agent_cap_reached,ok', `a start and a brief in flight at once, the ${first} first: only one takes the last place (got ${got})`);
  }
  {
    const r = rig({ mode: 'steady' });
    const p = await r.plan(four);
    await r.go(p, 'a'); await r.end('a', DONE);
    await r.go(p, 'b'); await r.go(p, 'c');
    assert(code(await r.brief('a')) === 'build_mode_limit', 'steady: two others at work, so its next task waits');
    r.mode = 'throws';
    assert(code(await r.brief('a')) === 'build_mode_unreadable', 'a build mode that can\'t be read puts no finished worker back to work');
    r.mode = 'off';
    assert(code(await r.brief('a')) === 'ok', 'build mode off stops new lanes, not the next task of one that is open, as before');
  }
}

async function bluesOwnTyping() {
  process.stdout.write('Blue\'s own typing\n');
  const r = rig();
  const p = await r.plan(four);
  await r.go(p, 'a'); await r.end('a', DONE);
  for (const x of ['b', 'c', 'd']) await r.go(p, x);
  const told = () => r.events.filter((e) => e.type === 'agents_over_cap');
  assert(told().length === 0, 'three at work and one finished: no "more than 3" warning');
  await r.state('a', 'working');
  assert(told().length === 1 && told()[0].agents === 4, 'he types into the finished one: four are at work, and he is told');
  await r.state('a', 'working');
  assert(told().length === 1, 'once');
  await r.end('b', DONE);
  await r.read('b');
  await settled();
  await r.state('b', 'working');
  assert(told().length === 2, 'back at 3 once a report is in, then past it again: told again');
  await r.state('b', 'turn_ended');
  await r.state('a', 'turn_ended');
  assert(code(await r.start(await r.plan([{ lane_id: 'e' }]), 'e')) === 'ok', 'once his own turns there have ended, those workers are finished again');
}

(async () => {
  try {
    await finishedFreesItsPlace();
    await othersKeepTheirs();
    await aNewTaskTakesAPlace();
    await bluesOwnTyping();
  } catch (e) {
    failed++;
    console.error(e);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  process.stdout.write(`\nfinished-lane-place: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
