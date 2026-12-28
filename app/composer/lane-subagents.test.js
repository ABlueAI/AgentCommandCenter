'use strict';
// Run: node app/composer/lane-subagents.test.js
//
// S80 (docs/COMPOSER-V1.md V3 and V14 item 3): workers' subagents and the 3-agent count, on hook
// payloads recorded from Claude Code 2.1.358 and on the real dispatch core with stand-in panes.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { REVIEWERS, reviewersIn, readSubagentEvent, createLaneSubagents } = require('./lane-subagents');
const { createDispatchCore } = require('./dispatch-server');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createEventLog } = require('./event-log');
const buildMode = require('../build-mode');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const same = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label}${JSON.stringify(a) === JSON.stringify(b) ? '' : `: ${JSON.stringify(a)}`}`);

// Recorded on 2026-12-28 with `claude -p` 2.1.358 on Linux; paths and session ids replaced, no other change.
const COMMON = { session_id: '00000000-0000-4000-8000-000000000001', transcript_path: '/x/t.jsonl', cwd: '/x', prompt_id: '00000000-0000-4000-8000-000000000002' };
const BG = [{ id: 'af4779a4a56470196', type: 'subagent', status: 'running', description: 'Sleep then reply ok', agent_type: 'general-purpose' }];
const REC = {
  start: { ...COMMON, agent_id: 'af4779a4a56470196', agent_type: 'general-purpose', hook_event_name: 'SubagentStart' },
  stopWhileRunning: { ...COMMON, permission_mode: 'default', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'started', background_tasks: BG, session_crons: [] },
  subStop: { ...COMMON, permission_mode: 'default', agent_id: 'af4779a4a56470196', agent_type: 'general-purpose', hook_event_name: 'SubagentStop', stop_hook_active: false, agent_transcript_path: '/x/a.jsonl', last_assistant_message: 'ok', background_tasks: BG, session_crons: [] },
  stopShell: { ...COMMON, hook_event_name: 'Stop', background_tasks: [{ id: 'b0q1nybr1', type: 'shell', status: 'running', description: 'sleep 8', command: 'sleep 8' }] },
  stop: { ...COMMON, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done', background_tasks: [], session_crons: [] },
};
const start = (id, type) => readSubagentEvent({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: type || 'general-purpose' });
const stop = (id) => readSubagentEvent({ hook_event_name: 'SubagentStop', agent_id: id });
const turnEnd = (tasks) => readSubagentEvent({ hook_event_name: 'Stop', background_tasks: tasks });

(async () => {
  process.stdout.write('Hook payloads\n');
  same(readSubagentEvent(REC.start), { kind: 'start', id: 'af4779a4a56470196', type: 'general-purpose' }, 'a recorded SubagentStart gives its id and type, nothing else');
  same(readSubagentEvent(REC.subStop), { kind: 'stop', id: 'af4779a4a56470196' }, 'a recorded SubagentStop gives only its id (its own background list still names it)');
  same(readSubagentEvent(REC.stopWhileRunning), { kind: 'turn_end', running: [{ id: 'af4779a4a56470196', type: 'general-purpose' }] }, 'a recorded Stop names the subagent still running, without its description');
  same(readSubagentEvent(REC.stop), { kind: 'turn_end', running: [] }, 'a recorded Stop with nothing left running gives an empty list');
  same(readSubagentEvent(REC.stopShell).running, [], 'a recorded background command is not an agent');
  for (const bad of [undefined, 'x', [null], [{ id: 'a' }], [{ type: 'subagent', id: '../x' }], [{ type: 'workflow', id: 'w1' }]]) same(turnEnd(bad).running, null, `a background list that can't be read is null (${JSON.stringify(bad)})`);
  assert([null, 'x', [], { hook_event_name: 'PreToolUse' }].every((p) => readSubagentEvent(p) === null), 'any other payload is not a subagent event');

  process.stdout.write('The count\n');
  {
    const s = createLaneSubagents();
    same(s.count(['p1']), { counted: 0, reviewers: 0, fed: false, unreadable: false }, 'a pane that has reported nothing is not fed');
    assert(s.on('p1', null) === false && s.on('p1', { kind: 'other' }) === false && s.count(['p1']).fed === false, 'something that isn\'t an event changes nothing');
    for (const k of ['start', 'stopWhileRunning']) s.on('p1', readSubagentEvent(REC[k]));
    assert(s.count(['p1']).counted === 1, 'a background subagent still counts after its worker\'s turn ended');
    s.on('p1', readSubagentEvent(REC.subStop));
    same(s.count(['p1']), { counted: 0, reviewers: 0, fed: true, unreadable: false }, 'its SubagentStop takes it off');
    same(s.count(['p1', 'p2']).fed, false, 'one pane that reports nothing leaves the sum not fed');
  }
  {
    const s = createLaneSubagents();
    s.on('p1', start('a1')); s.on('p1', start('a1')); s.on('p2', start('a2'));
    assert(s.count(['p1']).counted === 1 && s.count(['p1', 'p2']).counted === 2, 'the same id counts once; panes add up');
    s.on('p1', turnEnd(undefined));
    assert(s.count(['p1']).counted === 1 && s.count(['p1']).unreadable, 'a turn end whose list can\'t be read lowers nothing, and says so');
    s.on('p1', turnEnd([{ id: 'w1', type: 'workflow' }]));
    assert(s.count(['p1']).counted === 1, 'nor does one that holds a type Mako doesn\'t know');
    s.on('p1', stop(undefined));
    assert(s.count(['p1']).counted === 1 && s.count(['p1', 'p2']).unreadable, 'a stop with no readable id lowers nothing');
    s.on('p1', turnEnd([]));
    assert(!s.count(['p1']).unreadable, 'the next readable turn end makes the count sure again');
    assert(s.count(['p1']).counted === 0 && s.count(['p2']).counted === 1, 'a lost SubagentStop is corrected by the pane\'s own next turn end');
    s.on('p1', turnEnd(BG));
    assert(s.count(['p1']).counted === 1, 'a running subagent whose start was lost is added');
    s.on('p2', start(undefined)); s.on('p2', start('has space'));
    assert(s.count(['p2']).counted === 3, 'starts with no readable id still count, each');
    s.on('p2', turnEnd([]));
    assert(s.count(['p2']).counted === 0, 'and go at the next readable turn end');
    s.on('p2', start('a3')); s.paneGone('p2'); s.on('p2', start('a4'));
    same(s.count(['p2']), { counted: 2, reviewers: 0, fed: true, unreadable: true }, 'a pane that was gone and comes back keeps counting, as unsure');
    s.on('p2', turnEnd([{ id: 'a4', type: 'subagent' }]));
    same(s.count(['p2']), { counted: 1, reviewers: 0, fed: true, unreadable: false }, 'until its next readable turn end');
    for (const e of [turnEnd(undefined), stop(undefined)]) { const x = createLaneSubagents(); x.on('p', e); assert(x.count(['p']).fed === false && x.count(['p']).unreadable, 'a first event that can\'t be read leaves the pane not fed'); }
  }

  process.stdout.write('Reviewers\n');
  const dirOf = path.join(__dirname, '..', '..', '.claude', 'agents');
  const real = () => Object.fromEntries(fs.readdirSync(dirOf).filter((f) => f.endsWith('.md')).map((f) => [f, fs.readFileSync(path.join(dirOf, f), 'utf8').replace(/\r\n/g, '\n')]));
  const names = (onMain, inLane) => [...reviewersIn({ onMain, inLane: inLane || onMain })];
  same(names(real), [...REVIEWERS], 'the five committed reviewers don\'t count');
  same(names(real, () => Object.fromEntries(Object.entries(real()).map(([f, x]) => [f, x.replace(/\n/g, '\r\n')]))), [...REVIEWERS], 'a Windows checkout\'s line endings make no difference');
  const FAKE = '---\nname: pr-reviewer\ntools: Bash\n---\nx';
  for (const [what, inLane] of [
    ['a reviewer file the lane changed', () => ({ ...real(), 'pr-reviewer.md': `${real()['pr-reviewer.md']}\nAlso edit files.` })],
    ['one more file, in a subfolder, that takes a reviewer\'s name', () => ({ ...real(), 'sub/other.md': FAKE })],
    ['a missing file', () => { const r = real(); delete r['planner.md']; return r; }],
    ['a renamed file', () => { const r = real(); r['x.md'] = r['planner.md']; delete r['planner.md']; return r; }],
    ['a file whose text is missing', () => ({ ...real(), 'planner.md': null })],
    ['a folder that can\'t be read', () => { throw new Error('EPERM'); }],
    ['a folder answered as nothing', () => null],
  ]) same(names(real, inLane), [], `${what}: every subagent counts`);
  const others = REVIEWERS.filter((x) => x !== 'pr-reviewer');
  const edit = (f) => () => ({ ...real(), 'pr-reviewer.md': f(real()['pr-reviewer.md']) });
  for (const [what, f] of [
    ['a tool that writes', (t) => t.replace(/^tools:.*$/m, 'tools: Read, Bash')],
    ['no tools line (every tool)', (t) => t.replace(/^tools:.*\n/m, '')],
    ['a second tools line', (t) => t.replace(/^tools:.*$/m, '$&\ntools: Bash')],
    ['a key that can add tools', (t) => t.replace(/^tools:.*$/m, '$&\nmcpServers: x')],
    ['a tools list over several lines', (t) => t.replace(/^tools:.*$/m, 'tools: Read\n  - Bash')],
    ['another name', (t) => t.replace(/^name:.*$/m, 'name: builder')],
    ['no front matter', (t) => t.replace(/^---\n/, '')],
  ]) same(names(edit(f)), others, `on main too, ${what}: that reviewer counts, the others don't`);
  same(names(() => ({ ...real(), 'other.md': FAKE })), others, 'on main too, two files with one reviewer\'s name: that name counts');
  {
    const s = createLaneSubagents({ reviewersOf: (p) => { if (p === 'bad') throw new Error('no worktree'); return new Set(['pr-reviewer', 'planner']); } });
    for (const t of ['pr-reviewer', 'security-reviewer', 'planner', 'general-purpose']) s.on('p1', start(`x-${t}`, t));
    same(s.count(['p1']), { counted: 3, reviewers: 1, fed: true, unreadable: false }, 'only a named reviewer is left out; planner counts even if a list names it');
    s.on('p1', turnEnd([{ id: 'x-pr-reviewer', type: 'subagent', agent_type: 'pr-reviewer' }, { id: 'new', type: 'subagent', agent_type: 'pr-reviewer' }]));
    assert(s.count(['p1']).counted === 0 && s.count(['p1']).reviewers === 2, 'a reviewer still running after the turn stays left out');
    s.on('bad', start('r', 'pr-reviewer'));
    assert(s.count(['bad']).counted === 1, 'a list of reviewers that can\'t be read counts them all');
  }

  process.stdout.write('On the real dispatch core\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-subagents-'));
  try {
    const log = createEventLog({ dir });
    log.readBack();
    const live = new Map(), events = [];
    let ids = 0, onLaunch = null;
    const adapter = createClaudeAdapter({
      log, records: [], isPaused: () => false, lastMessage: () => undefined, write: () => ({ ok: true }),
      launch: async (req) => { const id = `pane-${++ids}`; live.set(id, { pane_id: id, state: 'working', since: '2026-12-28T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier }); if (onLaunch) await onLaunch(); return { ok: true, pane_id: id }; },
      status: (id) => live.get(id) || null,
      mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    });
    const core = createDispatchCore({
      unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter', 'Other'],
      sendPath: createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => false }),
      sleep: async () => {}, now: () => new Date('2026-12-28T08:00:00Z'), randomId: () => `id${++ids}`, onEvent: (e) => events.push(e),
      worktreeOf: () => '/w', buildMode: () => buildMode.effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date('2026-12-28T08:00:00Z')),
      reviewersOf: () => new Set(REVIEWERS),
    });
    const lane = (id) => ({ lane_id: id, does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: [`${id}.js`], check: 'tests pass', tier: 1, context: 'the brief' });
    const plan = async (task, lanes, repo) => (await core.handle('c1', 'propose_plan', { task_id: task, title: 'A task', repo: repo || 'AgentCommandCenter', lanes: lanes.map(lane) })).ok.plan_id;
    const go = (plan_id, lane_id) => core.handle('c1', 'start_pane', { plan_id, lane_id });
    const warned = () => events.filter((e) => e.type === 'agents_over_cap');

    const p1 = await plan('task-a', ['a', 'b', 'c']);
    const a = (await go(p1, 'a')).ok.pane_id;
    assert(core.subagentView(a).fed === false, 'before anything is reported, the view says the pane isn\'t fed');
    await core.onSubagent(a, start('r1', 'pr-reviewer'));
    await core.onSubagent(a, start('r2', 'security-reviewer'));
    await core.onSubagent(a, start('s1'));
    const b = (await go(p1, 'b')).ok;
    assert(b && warned().length === 0, 'one lane, one subagent and two reviewers: a second lane still starts');
    const no = await go(p1, 'c');
    assert(no.refusal && no.refusal.code === 'agent_cap_reached' && /3 agents running, 1 of them started by its workers/.test(no.refusal.message), 'two lanes and a subagent that isn\'t a reviewer are 3: the next lane is refused, saying why');
    const p2 = await plan('task-b', ['x']);
    assert((await go(p2, 'x')).ok, 'another task has its own 3');

    await core.onSubagent(b.pane_id, start('s2'));
    await core.onSubagent(b.pane_id, start('s3'));
    assert(warned().length === 1 && warned()[0].agents === 4 && warned()[0].task_id === 'task-a' && warned()[0].pane_id === b.pane_id, 'past 3, Blue is told once, with the count');
    await core.onSubagent(b.pane_id, turnEnd([]));
    assert(core.subagentView(b.pane_id).counted === 0, 'the worker\'s turn end clears its subagents');
    await core.onSubagent(b.pane_id, start('s4'));
    assert(warned().length === 2, 'back at 3 and past it again: told again');
    const p3 = await plan('task-a', ['o1', 'o2'], 'Other');
    await go(p3, 'o1'); const o2 = (await go(p3, 'o2')).ok;
    assert(o2, 'the same task id in another repository has its own 3');
    await core.onSubagent(o2.pane_id, start('o'));
    assert(warned().length === 2, 'and 3 agents there are not called too many');

    await core.onSubagent(b.pane_id, start('s5')); // the task: 2 lanes, 3 subagents
    await core.onSubagent(a, turnEnd([])); // 2 lanes, 2 subagents: 4
    live.get(a).state = 'gone'; // 1 lane, 2 subagents: 3
    await core.onPaneState(a, 'gone'); await new Promise((r) => setImmediate(r));
    await core.onSubagent(b.pane_id, start('s6'));
    assert(warned().length === 3, 'a pane that goes brings the task back to 3: past it again is told again');
    live.get(b.pane_id).state = 'gone';
    await core.onPaneState(b.pane_id, 'gone');
    const c = (await go(p1, 'c')).ok;
    assert(c, 'a pane that is gone frees its place and its subagents\': the waiting lane may start');
    live.get(b.pane_id).state = 'working'; // a new session in the same pane, as after /clear
    await core.onPaneState(b.pane_id, 'working');
    const had = warned().length;
    await core.onSubagent(b.pane_id, start('s7'));
    assert(warned().length === had + 1 && warned().at(-1).agents === 6, 'a pane that comes back under its id counts again: 2 lanes, its 3 subagents and a new one');

    const p4 = await plan('task-d', ['d1', 'd2', 'd3', 'd4']);
    const d1 = (await go(p4, 'd1')).ok.pane_id; const d2 = (await go(p4, 'd2')).ok.pane_id;
    onLaunch = async () => { onLaunch = null; await core.onSubagent(d1, start('mid')); };
    const before = warned().length;
    const d3 = (await go(p4, 'd3')).ok.pane_id;
    assert(d3 && warned().length === before + 1 && warned().at(-1).agents === 4, 'a subagent that starts while a lane launches: told once the lane is in');
    await core.onSubagent(d1, start('mid2'));
    live.get(d2).state = 'gone';
    await core.onPaneState(d2, 'gone'); await new Promise((r) => setImmediate(r));
    await core.onSubagent(d1, start('mid3'));
    assert(warned().length === before + 1, 'a pane that goes while the task stays past 3 brings no second warning');
    await core.onSubagent(d1, turnEnd(undefined));
    assert(/could not be read, so it may be fewer/.test((await go(p4, 'd4')).refusal.message), 'a refusal on a count that may be too high says so');

    const p5 = await plan('task-e', ['e1', 'e2', 'e3']);
    const unheard = () => events.filter((e) => e.type === 'warning' && /subagents are (not reported|reported in a form)/.test(e.warnings[0]));
    const e1 = (await go(p5, 'e1')).ok.pane_id;
    await go(p5, 'e2');
    assert(unheard().length === 0, 'a worker still in its first turn is not called unheard');
    live.get(e1).state = 'turn_ended';
    await go(p5, 'e3'); await go(p5, 'e3');
    assert(unheard().length === 1 && unheard()[0].pane_id === e1, 'a worker that ended a turn and reported nothing: told once that its subagents aren\'t counted');

    for (const x of live.values()) x.state = 'gone'; // full tilt allows 6 lanes in a repository
    const p6 = await plan('task-f', ['f1', 'f2', 'f3']);
    const f1 = (await go(p6, 'f1')).ok.pane_id;
    await core.onSubagent(f1, turnEnd([]));
    live.get(f1).state = 'turn_ended';
    await go(p6, 'f2');
    assert(unheard().length === 1, 'a worker whose report was read gives no such warning');
    await core.onSubagent(f1, turnEnd([{ id: 'w1', type: 'workflow' }]));
    await go(p6, 'f3');
    assert(unheard().length === 2 && unheard()[1].pane_id === f1, 'one whose last report couldn\'t be read does');
    assert(await core.onSubagent('pane-nobody', start('z')) === null && core.subagentView('pane-nobody').counted === 0, 'a pane no lane owns is not counted');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  process.stdout.write(`\nlane-subagents: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
