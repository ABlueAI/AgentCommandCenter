'use strict';
// Run: node composer/lane-signals.test.js
// S80 (V7): signal-hook.js as Claude Code runs it, and lane-signals.js feeding the real lane watch.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const hook = require('./signal-hook');
const { laneSignalLaunch, withSignalHooks, signalFileFor, createLaneSignals } = require('./lane-signals');
const { withStopHook, laneReceiptLaunch } = require('./lane-receipt');
const { createLaneWatch } = require('./lane-watch');

let passed = 0, failed = 0;
function assert(ok, label) {
  if (ok) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.error(`  ✗ FAIL: ${label}`); }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);
const throws = (fn, re, label) => { let m = null; try { fn(); } catch (e) { m = e.message; } assert(m !== null && re.test(m), `${label} (${m})`); };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-signals-'));
const dir = path.join(root, 'mako-receipts');
fs.mkdirSync(dir);
const HOOK = path.join(__dirname, 'signal-hook.js');
const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const at = (h) => (NOW + h * 3600000) / 1000;

const run = (file, event, input) => spawnSync(process.execPath, [HOOK, ...(event ? [event] : [])], { input, encoding: 'utf8', env: { ...process.env, [hook.FILE_ENV]: file } });
const failure = (extra) => JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'SECRET-WORDS' }, error: 'SECRET-WORDS', is_interrupt: false, ...extra });

// The feeds go into the real lane watch, as dispatch-server.js passes them on.
function rig(paneId, usage) {
  const file = signalFileFor(dir, paneId);
  const watch = createLaneWatch({ now: () => new Date(NOW), formatTime: (x) => x.toISOString().slice(11, 16) });
  const signals = [], problems = [];
  const keep = (s) => { if (s) signals.push(s); };
  const r = { file, signals, problems, usage, fsx: fs, watch };
  r.make = () => createLaneSignals({
    fs: { statSync: (p) => r.fsx.statSync(p), readFileSync: (p) => r.fsx.readFileSync(p), unlinkSync: (p) => r.fsx.unlinkSync(p) },
    fileFor: (id) => (id === paneId ? file : null), now: () => NOW,
    readUsage: () => { if (r.usage instanceof Error) throw r.usage; return r.usage; },
    core: { onToolResult: (p, ok) => keep(watch.onToolResult(p, ok)), onUsageLimit: (p, w) => keep(watch.onUsageLimit(p, w)) },
    onProblem: (p, text) => problems.push(text),
  });
  r.s = r.make();
  r.add = (...events) => fs.appendFileSync(file, events.map((e) => (hook.EVENTS.includes(e) ? hook.lineFor(e) : e)).join(''));
  return r;
}

(async () => {
  try {
    console.log('the hook');
    {
      const f = signalFileFor(dir, 'pty1');
      const quiet = (r) => r.status === 0 && r.stdout === '' && r.stderr === '';
      assert(quiet(run(f, 'tool_failed', failure())), 'a failed call: exit 0, nothing printed');
      assert(quiet(run(f, 'tool_failed', failure({ is_interrupt: true }))), 'a cancelled call: exit 0, nothing printed');
      run(f, 'tool_failed', 'not json');
      run(f, 'tool_ok', JSON.stringify({ tool_response: 'x'.repeat(3 * 1024 * 1024) }));
      run(f, 'tool_failed', failure({ error: 'x'.repeat(2 * 1024 * 1024) }));
      run(f, 'usage_stop', JSON.stringify({ hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'SECRET-WORDS' }));
      const text = fs.readFileSync(f, 'utf8');
      eq(text.trim().split('\n').map((l) => JSON.parse(l).e), ['tool_failed', 'tool_failed', 'tool_ok', 'tool_failed', 'usage_stop'],
        'each call adds one line; a cancelled one adds none; unreadable and very large payloads still count');
      assert(!text.includes('SECRET-WORDS'), 'nothing of the payload is written');
      const before = fs.readFileSync(f, 'utf8');
      assert(quiet(run(f, 'other', '{}')) && quiet(run(f, '', '{}')) && fs.readFileSync(f, 'utf8') === before, 'another word, or none, writes nothing');
      for (const bad of ['', path.join(root, 'x.signals.jsonl'), path.join(dir, 'pty1.receipt.json'), `${dir}${path.sep}..${path.sep}mako-receipts${path.sep}pty1.signals.jsonl`]) {
        const existed = bad && fs.existsSync(bad);
        assert(quiet(run(bad, 'tool_ok', '{}')) && (!bad || fs.existsSync(bad) === existed) && fs.readFileSync(f, 'utf8') === before, `a file outside the app's own is not written: ${bad ? path.basename(bad) : 'none'}`);
      }
      const g = signalFileFor(dir, 'pty2');
      await Promise.all(Array.from({ length: 12 }, () => new Promise((done, bad) => {
        const c = spawn(process.execPath, [HOOK, 'tool_failed'], { env: { ...process.env, [hook.FILE_ENV]: g } });
        c.on('error', bad); c.on('exit', done); c.stdin.end(failure());
      })));
      eq(fs.readFileSync(g, 'utf8'), hook.lineFor('tool_failed').repeat(12), 'twelve calls that end together all count, each on its own line');
      const full = signalFileFor(dir, 'pty3');
      fs.writeFileSync(full, 'x'.repeat(hook.FILE_MAX_BYTES));
      run(full, 'tool_ok', '{}');
      eq(fs.statSync(full).size, hook.FILE_MAX_BYTES, 'a full file grows no further');
    }

    console.log('the launch');
    {
      const input = { receiptsDir: dir, paneId: 'pty4', nodePath: process.execPath, hookPath: HOOK };
      const l = laneSignalLaunch(input);
      eq(l.env, { MAKO_SIGNAL_FILE: path.join(dir, 'pty4.signals.jsonl') }, 'the pane gets its own file');
      const cmd = `"${process.execPath}" "${HOOK}"`;
      const entry = (e) => ({ type: 'command', command: `${cmd} ${e}`, timeout: 5 });
      eq(l.settings.hooks, { PostToolUse: [{ hooks: [entry('tool_ok')] }], PostToolUseFailure: [{ hooks: [entry('tool_failed')] }], StopFailure: [{ matcher: 'rate_limit', hooks: [entry('usage_stop')] }] },
        'the three hooks, StopFailure for a rate limit only');
      const receipt = laneReceiptLaunch({ ...input, hookPath: path.join(__dirname, 'receipt-hook.js') });
      const own = { permissions: { deny: ['X'] }, hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'kept' }] }] } };
      const copy = JSON.stringify(own);
      const m = withSignalHooks(withStopHook(own, receipt.settings), l.settings);
      assert(m.hooks.Stop.length === 1 && m.hooks.PostToolUse.length === 2 && m.hooks.PostToolUse[0].hooks[0].command === 'kept' && m.permissions.deny[0] === 'X', 'the receipt hook, other hooks and rules are kept');
      eq(JSON.stringify(own), copy, 'the settings handed in are not changed');
      eq(withSignalHooks(undefined, l.settings), l.settings, 'a launch with no settings gets just these');
      throws(() => laneSignalLaunch({ ...input, paneId: '../x' }), /no receipt file/, 'a bad pane id is refused');
      throws(() => laneSignalLaunch({ ...input, nodePath: 'node' }), /node path/, 'a bare program name is refused');
      throws(() => withSignalHooks([], l.settings), /plain object/, 'settings that are a list are refused');
      throws(() => withSignalHooks({ hooks: { StopFailure: {} } }, l.settings), /StopFailure hooks must be a list/, 'a hook that is no list is refused');
      throws(() => withSignalHooks({}, { hooks: {} }), /three hooks/, 'missing signal hooks are refused');
      // The command line itself, through a shell, as Claude Code runs a hook.
      const sh = spawnSync(l.settings.hooks.PostToolUseFailure[0].hooks[0].command, { shell: true, input: failure(), encoding: 'utf8', env: { ...process.env, ...l.env } });
      assert(sh.status === 0 && fs.readFileSync(l.file, 'utf8') === hook.lineFor('tool_failed'), `the built command line works through a shell (${sh.stderr})`);
    }

    console.log('failed tries');
    {
      const r = rig('pty5', { ok: true });
      eq(r.s.read('pty5'), 0, 'no file yet: nothing, and no complaint');
      r.add('tool_failed', 'tool_failed', 'tool_failed', 'tool_failed');
      eq([r.s.read('pty5'), r.signals.length], [4, 0], 'four in a row: no warning');
      eq(r.s.read('pty5'), 0, 'the same lines are fed once');
      r.add('tool_ok', 'tool_failed', 'tool_failed', 'tool_failed', 'tool_failed');
      r.s.read('pty5');
      eq(r.signals.length, 0, 'a call that worked starts the count again');
      r.add('tool_failed');
      r.s.read('pty5');
      eq(r.signals.map((x) => x.label), ['stalled: 5 failed tries in a row'], 'the fifth in a row warns');
      const line = hook.lineFor('tool_ok');
      r.add(line.slice(0, 9));
      eq(r.s.read('pty5'), 0, 'half a line waits');
      r.add(line.slice(9));
      eq(r.s.read('pty5'), 1, 'and is fed once it is whole');
      eq(r.problems, [], 'nothing to complain about');
      eq(r.s.read('pty9'), 0, 'a pane that is no lane is not read');
    }

    console.log('a usage stop');
    {
      const full = { ok: true, fiveHour: { usedPercentage: 100, resetsAt: at(2) }, sevenDay: { usedPercentage: 40, resetsAt: at(90) } };
      const r = rig('pty6', full);
      r.add('usage_stop', 'tool_failed', 'tool_failed', 'tool_failed', 'tool_failed', 'tool_failed');
      r.s.read('pty6');
      eq(r.signals.map((x) => [x.type, x.label]), [['waiting_for_reset', 'waiting for reset at 14:00']], 'the full window\'s reset time, and no "failed tries" while it waits');
      const cases = [
        ['no window is full', { ok: true, fiveHour: { usedPercentage: 99, resetsAt: at(2) }, sevenDay: { usedPercentage: 40, resetsAt: at(90) } }],
        ['the window has already reset', { ok: true, fiveHour: { usedPercentage: 100, resetsAt: at(-1) } }],
        ['the figures were never set up', { ok: true, state: 'not-set-up' }],
        ['the figures are refused', { ok: false, reason: 'x', fiveHour: { usedPercentage: 100, resetsAt: at(2) } }],
        ['there is no answer', null],
        ['the read throws', new Error('x')],
      ];
      cases.forEach(([name, usage], i) => {
        const q = rig(`pty7${i}`, usage);
        q.add('usage_stop');
        q.s.read(`pty7${i}`);
        eq(q.signals.map((x) => x.warnings), [['a usage stop came with no readable reset time']], `${name}: Blue is told there is no time, never a made-up one`);
      });
    }

    console.log('faults are said once');
    {
      const r = rig('pty8', { ok: true });
      r.add('{"v":1,"e":"tool_failed","x":1}\n', '{"v":2,"e":"tool_ok"}\n', 'null\n', '\n', 'nonsense\n', 'tool_ok');
      eq([r.s.read('pty8'), r.problems.length], [1, 1], 'lines Mako didn\'t write are skipped, said once, and the good one is fed');
      const busy = () => { throw Object.assign(new Error('C: secret path'), { code: 'EBUSY' }); };
      r.add('tool_ok');
      r.fsx = { ...fs, readFileSync: busy };
      r.s.read('pty8'); r.s.read('pty8');
      assert(r.problems.length === 2 && /EBUSY/.test(r.problems[1]) && !/secret/.test(r.problems[1]), 'a busy file is said once, with its code only');
      r.fsx = fs;
      eq(r.s.read('pty8'), 1, 'and its line is fed when it can be read');
      fs.writeFileSync(r.file, hook.lineFor('tool_ok'));
      eq([r.s.read('pty8'), r.problems.length], [1, 3], 'a file that got shorter is said and read from its start');
      const before = r.s.read('pty8');
      r.s.start('pty8');
      assert(before === 0 && !fs.existsSync(r.file), 'start removes an earlier run\'s file');
      r.s.start('pty8');
      r.add('tool_failed');
      eq(r.s.read('pty8'), 1, 'and the new run is read from its first line');
      r.fsx = { ...fs, unlinkSync: busy };
      throws(() => r.s.start('pty8'), /./, 'a file that can\'t be removed refuses the start');
      throws(() => r.s.start('pty9'), /no signal file/, 'a pane that is no lane can\'t be started');
      r.fsx = fs;
      fs.writeFileSync(r.file, hook.lineFor('tool_ok').repeat(Math.ceil(hook.FILE_MAX_BYTES / hook.lineFor('tool_ok').length)));
      r.s.forget('pty8');
      const n = r.problems.length;
      r.s.read('pty8'); r.s.read('pty8');
      assert(r.problems.length === n + 1 && /more tool calls than Mako counts/.test(r.problems[n]), 'a full file is said once');
      for (const n2 of ['fs', 'fileFor', 'readUsage', 'onProblem', 'core']) {
        throws(() => createLaneSignals({ fs, fileFor() {}, readUsage() {}, onProblem() {}, core: { onToolResult() {}, onUsageLimit() {} }, [n2]: undefined }), /lane signals need/, `it is not built without ${n2}`);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(`\ncomposer-lane-signals: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exit(1); });
