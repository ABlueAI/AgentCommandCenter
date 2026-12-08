'use strict';
// Run: node app/renderer/permission-mode-switch.test.js
// #510: the switch that moves a High pane to auto mode after start. The screens below are the lines
// xterm.js held for a real Claude Code 2.1.339 start with the env scrub on (captured 2026-12-08 through
// node-pty and replayed into xterm.js; the path and PR number are replaced). The state machine runs
// against a simulated Claude Code on a fake clock.

const fs = require('fs');
const path = require('path');
const S = require('./permission-mode-switch');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const RULE = '─'.repeat(120);
const BANNER = [
  ' ▐▛███▛█   Claude Code v2.1.339',
  '▝▜██████▀  Opus 5.5 with high effort · Claude Max',
  ' ▝▝   ▝▝   D:\\work\\repo',
  '',
];
const STATUS = {
  initial: '  ? for shortcuts',
  default: '  ⏸ manual mode on · PR #1',
  acceptEdits: '  ⏵⏵ accept edits on (shift+tab to cycle) · PR #1',
  plan: '  ⏸ plan mode on (shift+tab to cycle) · PR #1',
  auto: '  ⏵⏵ auto mode on (shift+tab to cycle) · PR #1',
  bypassPermissions: '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
};
function screen(status, above = []) {
  return [...BANNER, ...above, RULE, '❯ Try "create a util logging.py that…"', RULE, '  usage 5h 29% · week 10%', status, '', ''];
}

process.stdout.write('\nreading the screen\n');
for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']) {
  eq(S.modeOnScreen(screen(STATUS[mode])), mode, `the status line for ${mode}`);
}
eq(S.modeOnScreen(screen(STATUS.initial)), null, 'no mode line at the first start: no mode read (the switch counts it as default)');
assert(S.promptReady(screen(STATUS.initial)), 'the input box under its rule is the ready prompt');
assert(!S.promptReady(BANNER), 'the banner alone is not ready');
assert(!S.promptReady([...BANNER, '❯ Try something']), 'a ❯ line with no rule above it is not the input box');
const trust = [...BANNER, ' Do you trust the files in this folder?', '', ' ❯ 1. Yes, proceed', '   2. No, exit', RULE, '❯ ', RULE];
assert(!S.promptReady(trust), 'never ready while the trust-this-folder dialog shows');
assert(!S.promptReady([...BANNER, RULE, '❯ 1. Yes', RULE]), 'never ready while a numbered choice shows');
const quoted = screen(STATUS.default, ['● I turned auto mode on for you', '  ⏵⏵ auto mode on (shift+tab to cycle)']);
eq(S.modeOnScreen(quoted), 'default', 'text above the input box (the conversation) is never read as the mode');
eq(S.modeOnScreen(screen(STATUS.plan, ['⚠ Permission mode forced to default — CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is set'])), 'plan',
  'the forced-to-default warning above the box is not the mode either');
eq(S.modeOnScreen([]), null, 'an empty screen: no mode');

// A simulated Claude Code: Shift+Tab steps through `cycle`; the screen shows the prompt from `readyAt`.
function simulate(opts = {}) {
  const o = Object.assign({ cycle: ['default', 'acceptEdits', 'plan', 'auto'], start: 0, readyAt: 1000, answers: true, firstStatus: 'initial', dialogUntil: 0 }, opts);
  const sim = { t: 0, at: o.start, cycled: false, writes: [], results: [], timers: [], cleared: [] };
  sim.lines = () => {
    if (sim.t < o.readyAt) return [...BANNER];
    if (sim.t < o.dialogUntil) return trust;
    const mode = o.cycle[sim.at];
    return screen(!sim.cycled && o.firstStatus === 'initial' && mode === 'default' ? STATUS.initial : STATUS[mode]);
  };
  sim.sw = S.createPermissionModeSwitch(Object.assign({
    target: 'auto',
    readLines: () => { if (o.readThrows) throw new Error('buffer gone'); return sim.lines(); },
    write: (data) => {
      if (o.writeThrows) throw new Error('pty gone');
      sim.writes.push({ t: sim.t, data });
      if (o.answers && data === S.SHIFT_TAB) { sim.at = (sim.at + 1) % o.cycle.length; sim.cycled = true; }
    },
    onDone: (r) => sim.results.push(r),
    setInterval: (fn, ms) => { sim.timers.push({ fn, ms }); return sim.timers.length; },
    clearInterval: (h) => sim.cleared.push(h),
    now: () => sim.t,
  }, opts.deps || {}));
  sim.run = (ms) => {
    const end = sim.t + ms;
    while (sim.t < end && sim.results.length === 0 && sim.timers.length) {
      sim.t += sim.timers[0].ms;
      sim.timers[0].fn();
    }
  };
  return sim;
}

process.stdout.write('\nswitching (a simulated Claude Code)\n');
{
  const sim = simulate();
  sim.sw.start();
  sim.run(900);
  eq(sim.writes.length, 0, 'nothing is pressed before the prompt is up');
  sim.run(30000);
  eq(sim.results, [{ ok: true, target: 'auto', mode: 'auto', presses: 3, reason: null }], 'default -> auto: switched in three presses');
  assert(sim.writes.every((w) => w.data === '\x1b[Z'), 'every key sent is Shift+Tab (ESC [ Z), nothing else');
  assert(sim.writes[0].t >= 1000 + S.LIMITS.settleMs, 'the first press waits for the prompt to settle');
  eq(sim.cleared, [1], 'its timer is stopped at the end');
  eq(sim.sw.state().phase, 'done', 'it is done');
}
for (const [target, presses] of [['acceptEdits', 1], ['plan', 2]]) {
  const sim = simulate({ deps: { target } });
  sim.sw.start();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.mode, r.presses]), [[true, target, presses]], `default -> ${target}: ${presses} press(es), stops there`);
}
{
  const sim = simulate({ start: 3 });
  sim.sw.start();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.presses]), [[true, 0]], 'a pane already in auto: no key pressed');
  eq(sim.writes.length, 0, 'nothing written');
}
{
  const sim = simulate({ readyAt: 500, dialogUntil: 8000 });
  sim.sw.start();
  sim.run(7900);
  eq(sim.writes.length, 0, 'nothing is pressed into a start-up dialog');
  sim.run(30000);
  eq(sim.results.map((r) => r.ok), [true], 'once the dialog is answered, it switches');
}

process.stdout.write('\nit never fails silently\n');
{
  const sim = simulate({ readyAt: Infinity });
  sim.sw.start();
  sim.run(S.LIMITS.readyMs + 1000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.reason]), [[false, 0, "Claude Code's prompt didn't appear within 120 s"]], 'no prompt: refused after the wait, no key pressed');
  eq(sim.writes.length, 0, 'no key went to a pane that never showed its prompt');
}
{
  const sim = simulate({ answers: false });
  sim.sw.start();
  sim.run(60000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.mode, r.reason]), [[false, 1, 'default', "the pane didn't answer Shift+Tab within 5 s"]],
    'a pane that ignores the key: one press, then a visible failure');
}
{
  const sim = simulate({ cycle: ['default', 'acceptEdits', 'plan'] });
  sim.sw.start();
  sim.run(60000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.reason]), [[false, S.LIMITS.maxPresses, "auto mode didn't come round in 4 presses"]],
    'auto missing from the cycle: stops after one full cycle and says so');
  eq(sim.writes.length, S.LIMITS.maxPresses, 'never more presses than the cap');
}
{
  const sim = simulate({ cycle: ['default', 'acceptEdits', 'bypassPermissions', 'auto'] });
  sim.sw.start();
  sim.run(60000);
  eq(sim.results.map((r) => [r.ok, r.mode, r.presses]), [[false, 'bypassPermissions', 2]], 'it stops at bypass permissions, never presses past it');
  assert(/never uses/.test(sim.results[0].reason), 'and says why');
}
{
  const sim = simulate();
  sim.sw.start();
  sim.run(1900);
  sim.sw.noteUserInput();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, 'you typed in the pane first, so Mako stopped']], 'Blue typing stops it, visibly');
  const pressed = sim.writes.length;
  sim.timers[0].fn();
  eq(sim.writes.length, pressed, 'no key after it stopped');
}
{
  const sim = simulate();
  sim.sw.start();
  sim.run(500);
  sim.sw.noteExit();
  sim.sw.noteExit();
  sim.sw.noteUserInput();
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, 'the pane closed']], 'a closed pane: one result, said once');
}
{
  const sim = simulate({ writeThrows: true });
  sim.sw.start();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, 'the key could not be sent to the pane']], 'a failed write is reported');
}
{
  const sim = simulate({ readThrows: true, readyAt: 0 });
  sim.sw.start();
  sim.run(S.LIMITS.readyMs + 1000);
  eq(sim.results.map((r) => r.ok), [false], 'an unreadable screen ends in a reported failure, not a crash or a press');
  eq(sim.writes.length, 0, 'and nothing is pressed blind');
}
for (const target of ['default', 'bypassPermissions', undefined, 'toString']) {
  const sim = simulate({ deps: { target } });
  sim.sw.start();
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, 'no mode to switch to']], `target ${String(target)}: refused at once`);
  eq([sim.timers.length, sim.writes.length], [0, 0], `target ${String(target)}: no timer, no key`);
}
{
  const sim = simulate();
  sim.sw.noteUserInput();
  sim.sw.noteExit();
  eq(sim.results.length, 0, 'before start, input and exit do nothing');
  sim.sw.start();
  sim.sw.start();
  eq(sim.timers.length, 1, 'start twice: one timer');
}

process.stdout.write('\nthe Logs line\n');
eq(S.describeResult({ ok: true, target: 'auto', presses: 3 }), '[authority] Mako switched the pane to auto mode (3 Shift+Tab presses); the env scrub stays on.\n', 'switched');
eq(S.describeResult({ ok: true, target: 'acceptEdits', presses: 1 }), '[authority] Mako switched the pane to accept edits (1 Shift+Tab press); the env scrub stays on.\n', 'one press');
eq(S.describeResult({ ok: true, target: 'auto', presses: 0 }), '[authority] The pane started in auto mode.\n', 'already there');
eq(S.describeResult({ ok: false, target: 'auto', mode: 'plan', reason: "the pane didn't answer Shift+Tab within 5 s" }),
  "[authority] Mako could NOT put the pane in auto mode: the pane didn't answer Shift+Tab within 5 s; it is in plan mode. Press Shift+Tab in the pane yourself.\n",
  'a failure names the reason, the mode it is in, and what to do');
assert(/could NOT .* unknown reason\. Press Shift\+Tab/.test(S.describeResult(null)), 'no result is a failure, never a success');

process.stdout.write('\nthe module stays a pure helper\n');
const src = fs.readFileSync(path.join(__dirname, 'permission-mode-switch.js'), 'utf8');
assert(!/\brequire\(|\bcc\.|ipcRenderer|process\.env|innerHTML/.test(src), 'no require, IPC, environment or HTML sink in it: it only reads lines and calls the write it is given');
eq((src.match(/d\.write\(/g) || []).length, 1, 'one place sends keys');
assert(/d\.write\(SHIFT_TAB\)/.test(src), 'and it sends only Shift+Tab');

process.stdout.write(`\npermission-mode-switch: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
