'use strict';
// Run: node composer/subagent-feed.test.js
// S80 (V3, V14 item 3): subagent-hook.js as Claude Code runs it, and subagent-feed.js feeding the real
// dispatch core's count of agents.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const hook = require('./subagent-hook');
const { laneSubagentLaunch, withSubagentHooks, subagentFileFor, createSubagentFeed } = require('./subagent-feed');
const { withStopHook, laneReceiptLaunch } = require('./lane-receipt');
const { createLaneSubagents, readSubagentEvent } = require('./lane-subagents');
const { createDispatchCore } = require('./dispatch-server');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createEventLog } = require('./event-log');
const buildMode = require('../build-mode');

let passed = 0, failed = 0;
function assert(ok, label) {
  if (ok) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.error(`  ✗ FAIL: ${label}`); }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)})`}`);
const throws = (fn, re, label) => { let m = null; try { fn(); } catch (e) { m = e.message; } assert(m !== null && re.test(m), `${label} (${m})`); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-subagents-'));
const dir = path.join(root, 'mako-receipts');
fs.mkdirSync(dir);
const HOOK = path.join(__dirname, 'subagent-hook.js');

// The payloads' form is the one recorded from Claude Code 2.1.358 (lane-subagents.test.js).
const S = 'SECRET-WORDS';
const START = { session_id: S, transcript_path: S, cwd: S, agent_id: 'af4779a4a56470196', agent_type: 'general-purpose', hook_event_name: 'SubagentStart' };
const TASKS = [{ id: 'af4779a4a56470196', type: 'subagent', status: 'running', description: S, agent_type: 'general-purpose' }, { id: 'b0q1nybr1', type: 'shell', status: 'running', description: S, command: S }];
const SUBSTOP = { ...START, hook_event_name: 'SubagentStop', last_assistant_message: S, background_tasks: TASKS };
const STOP = { session_id: S, hook_event_name: 'Stop', last_assistant_message: S, background_tasks: TASKS };

const run = (file, event, payload) => spawnSync(process.execPath, [HOOK, ...(event ? [event] : [])],
  { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, [hook.FILE_ENV]: file } });
const events = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => readSubagentEvent(JSON.parse(l).p));
const line = (p) => hook.lineFor(p.hook_event_name, JSON.stringify(p));
const start = (id, type) => line({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: type || 'general-purpose' });
const stop = (id) => line({ hook_event_name: 'SubagentStop', agent_id: id });
const turnEnd = (...ids) => line({ hook_event_name: 'Stop', background_tasks: ids.map((id) => ({ id, type: 'subagent', agent_type: 'general-purpose' })) });

function rig(paneId) {
  const file = subagentFileFor(dir, paneId);
  const count = createLaneSubagents();
  const r = { file, problems: [], lane: true, fsx: fs, count: () => count.count([paneId]), add: (...lines) => fs.appendFileSync(file, lines.join('')) };
  r.core = { onSubagent: async (id, e) => { count.on(id, e); return null; } };
  r.feed = createSubagentFeed({
    fs: { statSync: (p) => r.fsx.statSync(p), readFileSync: (p) => r.fsx.readFileSync(p), unlinkSync: (p) => r.fsx.unlinkSync(p) },
    fileFor: (id) => (id === paneId ? file : null), isLane: () => r.lane, core: { onSubagent: (id, e) => r.core.onSubagent(id, e) }, onProblem: (id, text) => r.problems.push(text),
  });
  r.feed.start(paneId);
  r.read = () => r.feed.read(paneId);
  return r;
}
const fault = (over) => ({ statSync: fs.statSync, readFileSync: fs.readFileSync, unlinkSync: fs.unlinkSync, ...over });
const thrower = (code) => () => { throw Object.assign(new Error(S), { code }); };

(async () => {
  try {
    console.log('the hook');
    {
      const f = subagentFileFor(dir, 'pty1');
      const quiet = (r) => r.status === 0 && r.stdout === '' && r.stderr === '';
      assert([['SubagentStart', START], ['Stop', STOP], ['SubagentStop', SUBSTOP]].every(([e, p]) => quiet(run(f, e, p))), 'each event: exit 0, nothing printed');
      eq(events(f), [START, STOP, SUBSTOP].map(readSubagentEvent), 'the app reads from the file what it would read from the payload itself');
      assert(!fs.readFileSync(f, 'utf8').includes(S), 'no message, description, command, path or session is written');
      const g = subagentFileFor(dir, 'pty2');
      const big = 'x'.repeat(hook.STDIN_LIMIT_BYTES);
      for (const [e, p] of [['SubagentStart', 'not json'], ['SubagentStart', '[]'], ['SubagentStart', { ...START, hook_event_name: 'Stop' }], ['SubagentStart', { ...START, agent_id: 'x'.repeat(300) }]]) run(g, e, p);
      eq(events(g).map((e) => [e.kind, e.id]), Array(4).fill(['start', null]), 'a start that can\'t be read is still a start');
      const h = subagentFileFor(dir, 'pty3');
      for (const p of ['not json', { ...STOP, last_assistant_message: big }, { ...STOP, background_tasks: undefined }, { ...STOP, background_tasks: [null] }, { ...STOP, background_tasks: Array(500).fill(TASKS[0]) }]) run(h, 'Stop', p);
      eq(events(h), Array(5).fill({ kind: 'turn_end', running: null }), 'a turn end that can\'t be read, or is too long to write, never reads as "nothing left running"');
      assert(fs.readFileSync(h, 'utf8').split('\n').every((l) => l.length < hook.LINE_MAX_BYTES), 'every line stays short');
      run(h, 'Stop', { ...STOP, last_assistant_message: 'x'.repeat(2 * 1024 * 1024) });
      eq(events(h).at(-1).running.length, 1, 'a turn with a very long last message is still read');
      const before = fs.readFileSync(f, 'utf8');
      assert(quiet(run(f, 'PreToolUse', START)) && quiet(run(f, '', START)) && fs.readFileSync(f, 'utf8') === before, 'another word, or none, writes nothing');
      for (const bad of ['', path.join(root, 'x.subagents.jsonl'), path.join(dir, 'pty1.receipt.json'), `${dir}${path.sep}..${path.sep}mako-receipts${path.sep}pty9.subagents.jsonl`]) {
        assert(quiet(run(bad, 'SubagentStart', START)) && (!bad || !fs.existsSync(bad)), `a file outside the app's own is not written: ${bad ? path.basename(bad) : 'none'}`);
      }
      const many = subagentFileFor(dir, 'pty4');
      await Promise.all(Array.from({ length: 12 }, (_, i) => new Promise((done, bad) => {
        const c = spawn(process.execPath, [HOOK, 'SubagentStart'], { env: { ...process.env, [hook.FILE_ENV]: many } });
        c.on('error', bad); c.on('exit', done); c.stdin.end(JSON.stringify({ ...START, agent_id: `a${i}` }));
      })));
      eq(events(many).map((e) => e.id).sort(), Array.from({ length: 12 }, (_, i) => `a${i}`).sort(), 'twelve that start together all count, each on its own line');
      const open = subagentFileFor(dir, 'pty5');
      const code = await new Promise((done, bad) => {
        const c = spawn(process.execPath, [HOOK, 'SubagentStart'], { env: { ...process.env, [hook.FILE_ENV]: open } });
        const guard = setTimeout(() => c.kill(), 20000);
        c.on('error', bad); c.on('exit', (x) => { clearTimeout(guard); done(x); });
      });
      eq([code, events(open)], [0, [{ kind: 'start', id: null, type: null }]], 'input left open: the start still counts, and the hook ends by itself');
      const held = (errCode, times) => {
        let n = 0, wrote = 0;
        const f2 = { statSync: () => ({ size: 0 }), appendFileSync: () => { n++; if (n <= times) thrower(errCode)(); wrote++; } };
        try { hook.addLine(f2, 'x', 'y', { sleep() {} }); } catch { /* counted below */ }
        return [n, wrote];
      };
      eq([held('EBUSY', 3), held('EPERM', 99), held('ENOSPC', 99)], [[4, 1], [5, 0], [1, 0]], 'a file Windows holds is tried again, five times at most; another fault is not');
      // The app runs a copy of this one file, so it may load nothing beside it.
      const alone = path.join(root, 'copy.js');
      fs.copyFileSync(HOOK, alone);
      const k = subagentFileFor(dir, 'pty6');
      spawnSync(process.execPath, [alone, 'SubagentStart'], { input: JSON.stringify(START), env: { ...process.env, [hook.FILE_ENV]: k } });
      eq(events(k).length, 1, 'a copy of the hook alone in a folder works');
    }

    console.log('the launch');
    {
      const input = { receiptsDir: dir, paneId: 'pty10', nodePath: process.execPath, hookPath: HOOK };
      const l = laneSubagentLaunch(input);
      eq(l.env, { MAKO_SUBAGENT_FILE: path.join(dir, 'pty10.subagents.jsonl') }, 'the pane gets its own file');
      const cmd = (e) => ({ type: 'command', command: `"${process.execPath}" "${HOOK}" ${e}`, timeout: 5 });
      eq(l.settings.hooks, Object.fromEntries(['SubagentStart', 'SubagentStop', 'Stop'].map((e) => [e, [{ hooks: [cmd(e)] }]])), 'the three hooks');
      const own = withStopHook({ permissions: { deny: ['X'] } }, laneReceiptLaunch({ ...input, hookPath: path.join(__dirname, 'receipt-hook.js') }).settings);
      const copy = JSON.stringify(own);
      const m = withSubagentHooks(own, l.settings);
      assert(m.hooks.Stop.length === 2 && /receipt-hook\.js"$/.test(m.hooks.Stop[0].hooks[0].command) && m.permissions.deny[0] === 'X' && JSON.stringify(own) === copy, 'the receipt\'s Stop hook and every rule are kept, and the settings handed in are not changed');
      eq(withSubagentHooks(undefined, l.settings), l.settings, 'a launch with no settings gets just these');
      throws(() => laneSubagentLaunch({ ...input, paneId: '../x' }), /no receipt file/, 'a bad pane id is refused');
      throws(() => laneSubagentLaunch({ ...input, nodePath: 'node' }), /node path/, 'a bare program name is refused');
      throws(() => withSubagentHooks([], l.settings), /plain object/, 'settings that are a list are refused');
      throws(() => withSubagentHooks({ hooks: [] }, l.settings), /hooks must be a plain object/, 'hooks that are a list are refused');
      throws(() => withSubagentHooks({ hooks: { Stop: {} } }, l.settings), /Stop hooks must be a list/, 'a hook that is no list is refused');
      throws(() => withSubagentHooks({}, { hooks: {} }), /three hooks/, 'missing subagent hooks are refused');
      const sh = spawnSync(l.settings.hooks.SubagentStart[0].hooks[0].command, { shell: true, input: JSON.stringify(START), encoding: 'utf8', env: { ...process.env, ...l.env } });
      assert(sh.status === 0 && events(l.file)[0].id === START.agent_id, `the built command line works through a shell (${sh.stderr})`);
    }

    console.log('the feed');
    {
      const r = rig('pty20');
      eq([r.read(), r.count().fed, r.problems], [0, false, []], 'no file yet: nothing, and no complaint');
      r.add(start('a1'), start('a2'), stop('a1'));
      eq([r.read(), r.count().counted, r.read()], [3, 1, 0], 'the lines are fed in order, once');
      const l = turnEnd();
      r.add(l.slice(0, 9));
      eq([r.read(), r.count().counted], [0, 1], 'half a line waits');
      r.add(l.slice(9));
      eq([r.read(), r.count()], [1, { counted: 0, reviewers: 0, fed: true, unreadable: false }], 'and is fed once it is whole');
      r.lane = false;
      r.add(start('a3'));
      eq([r.read(), r.count().counted], [0, 0], 'before the core knows the pane nothing is read');
      r.lane = true;
      eq([r.read(), r.count().counted, r.problems], [1, 1, []], 'and nothing is lost by the wait');
      r.feed.forget('pty20');
      r.add(start('a4'));
      eq([r.read(), r.feed.read('pty99')], [0, 0], 'a forgotten pane, or one never started, is not read');
      r.feed.start('pty20');
      assert(!fs.existsSync(r.file), 'a new start removes the earlier run\'s file');
    }
    for (const [what, words, spoil] of [
      ['a line the hook didn\'t write', /didn't write/, (r) => r.add('{"v":1,"p":{"hook_event_name":"PreToolUse"}}\n')],
      ['a line that is no JSON', /didn't write/, (r) => r.add('x\n')],
      ['a file that got shorter', /shorter/, (r) => fs.writeFileSync(r.file, start('a1'))],
      ['a file that was deleted', /deleted/, (r) => fs.unlinkSync(r.file)],
      ['a file that can\'t be read', /EPERM/, (r) => { r.fsx = fault({ statSync: thrower('EPERM') }); }],
      ['a file that is far too large', /far larger/, (r) => { r.fsx = fault({ statSync: () => ({ size: 99 * 1024 * 1024 }) }); }],
      ['a full file', /more helpers than/, (r) => r.add(`${' '.repeat(hook.FILE_MAX_BYTES)}\n`)],
    ]) {
      const r = rig('pty21');
      r.add(start('a1'), start('a2'));
      r.read();
      spoil(r);
      r.read(); r.read();
      const c = r.count();
      assert(c.counted === 2 && c.unreadable && r.problems.filter((p) => words.test(p)).length === 1 && !r.problems.join().includes(S), `${what}: lowers no count, marks it unsure, and is told once (${r.problems.join(' | ')})`);
    }
    {
      const r = rig('pty22');
      r.add(start('a1'), 'x\n', turnEnd('a1'));
      r.read();
      eq(r.count(), { counted: 1, reviewers: 0, fed: true, unreadable: false }, 'a readable turn end after a bad line makes the count sure again');
      r.fsx = fault({ statSync: thrower('ENOENT') });
      const n = rig('pty23');
      n.fsx = fault({ statSync: thrower('ENOENT') });
      n.read();
      assert(/folder/.test(n.problems[0]) && n.count().unreadable, 'a missing folder is told, and the count is unsure');
      for (const bad of [async () => { throw new Error(S); }, () => { throw new Error(S); }]) {
        const x = rig('pty24');
        x.core.onSubagent = bad;
        x.add(start('a1'), start('a2'));
        const took = x.read();
        await new Promise((ok) => setImmediate(ok));
        eq([took, x.problems], [2, ['its helpers could not be counted (error)']], 'a core that fails is told once and stops nothing');
      }
      const e = rig('pty25');
      e.add(start('a1'));
      e.fsx = fault({ unlinkSync: thrower('EPERM') });
      throws(() => e.feed.start('pty25'), new RegExp(S), 'a file of an earlier run that can\'t be removed stops the launch');
      eq(e.read(), 0, 'and it is never read');
      throws(() => e.feed.start('pty26'), /no subagent file/, 'a pane with no file can\'t be started');
      for (const [k, v] of [['fs', {}], ['fileFor', null], ['isLane', null], ['onProblem', null], ['core', {}]]) {
        throws(() => createSubagentFeed({ fs, fileFor() {}, isLane() {}, onProblem() {}, core: { onSubagent() {} }, [k]: v }), /needs/, `without ${k} it is refused`);
      }
    }

    console.log('from the hook to the refusal, on the real dispatch core');
    {
      const log = createEventLog({ dir: root });
      log.readBack();
      const live = new Map(), told = [];
      let ids = 0, feed = null, during = null;
      const adapter = createClaudeAdapter({
        log, records: [], isPaused: () => false, lastMessage: () => undefined, write: () => ({ ok: true }),
        launch: async (req) => {
          const id = `pane-${++ids}`;
          feed.start(id);
          live.set(id, { pane_id: id, state: 'working', since: '2026-12-28T01:00:00Z', model: req.model, effort: req.effort, tier: req.tier });
          if (during) during(id);
          return { ok: true, pane_id: id };
        },
        status: (id) => live.get(id) || null,
        mintSessionId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
      });
      const core = createDispatchCore({
        unguardedAdaptersForTests: true, log, adapters: { claude: adapter }, repos: () => ['AgentCommandCenter'],
        sendPath: createSendPath({ write: () => ({ ok: true }), sleep: async () => {}, log, confirmMs: 500, pollMs: 250, onNotDelivered: () => {}, isPaused: () => false }),
        sleep: async () => {}, now: () => new Date('2026-12-28T08:00:00Z'), randomId: () => `id${++ids}`, onEvent: (e) => told.push(e),
        worktreeOf: () => '/w', buildMode: () => buildMode.effectiveMode({ mode: 'full_tilt', ends: '2099-12-31' }, new Date('2026-12-28T08:00:00Z')),
      });
      const problems = [];
      feed = createSubagentFeed({ fs, core, fileFor: (id) => subagentFileFor(dir, id), isLane: (id) => core.snapshot().panes.some((p) => p.pane_id === id), onProblem: (id, t) => problems.push(t) });
      const readAll = () => { for (const p of core.snapshot().panes) feed.read(p.pane_id); };
      const lane = (id) => ({ lane_id: id, does: 'build the thing', provider: 'claude', model: 'opus-5.5', effort: 'high', model_reason: 'a build', files: [`${id}.js`], check: 'tests pass', tier: 1, context: 'the brief' });
      const { plan_id } = (await core.handle('c1', 'propose_plan', { task_id: 'task-a', title: 'A task', repo: 'AgentCommandCenter', lanes: ['a', 'b'].map(lane) })).ok;
      const go = async (lane_id) => { readAll(); return core.handle('c1', 'start_pane', { plan_id, lane_id }); };
      // Its first helper starts while the launch is still answering, before the core knows the pane.
      during = (id) => { run(subagentFileFor(dir, id), 'SubagentStart', { ...START, agent_id: 'h1' }); assert(feed.read(id) === 0, 'a helper started while its worker launches waits in the file'); };
      const a = (await go('a')).ok.pane_id;
      during = null;
      run(subagentFileFor(dir, a), 'SubagentStart', { ...START, agent_id: 'h2' });
      const no = await go('b');
      assert(no.refusal && no.refusal.code === 'agent_cap_reached' && /2 of them started by its workers/.test(no.refusal.message), 'a worker with two helpers: the task\'s next lane is refused, saying why');
      run(subagentFileFor(dir, a), 'SubagentStart', { ...START, agent_id: 'h3' });
      readAll();
      await new Promise((ok) => setImmediate(ok));
      eq(told.filter((e) => e.type === 'agents_over_cap').map((e) => e.agents), [4], 'a third helper: Blue is told there are 4');
      run(subagentFileFor(dir, a), 'Stop', { ...STOP, background_tasks: [] });
      assert((await go('b')).ok, 'once the worker\'s turn ends with none left, the lane starts');
      eq(problems, [], 'with nothing to complain about');
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  console.log(`\nsubagent-feed: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
