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
// The real 2.1.339 trust dialog, from a never-trusted folder (2026-12-08; the path is replaced).
const realTrust = [
  '⚠ Permission mode forced to default — CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is set (allowed_non_write_use',
  RULE.slice(0, 100),
  ' Accessing workspace:',
  ' C:\\work\\new-folder',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a',
  ' Claude Code\'ll be able to read, edit, and execute files here.',
  ' Security guide',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  ' Enter to confirm · Esc to cancel',
];
assert(!S.promptReady(realTrust), 'never ready on the real 2.1.339 trust dialog (default choice "No, exit")');
assert(!S.promptReady([...realTrust.slice(0, 7), RULE, ' ❯ No, exit', '   Yes, I trust this folder']), 'nor with a rule right above its choice line, from its own wording alone');
assert(!S.promptReady([...BANNER, RULE, '❯ Allow', RULE, ' Enter to confirm · Esc to cancel']), 'nor on any selection list with the confirm and cancel footer');
const quoted = screen(STATUS.default, ['● I turned auto mode on for you', '  ⏵⏵ auto mode on (shift+tab to cycle)']);
eq(S.modeOnScreen(quoted), 'default', 'text above the input box (the conversation) is never read as the mode');
eq(S.modeOnScreen(screen(STATUS.plan, ['⚠ Permission mode forced to default — CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is set'])), 'plan',
  'the forced-to-default warning above the box is not the mode either');
eq(S.modeOnScreen([]), null, 'an empty screen: no mode');
const spoof = [...BANNER, ' Bash command', '   echo "' + RULE + '"', RULE, '❯ x', RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)',
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
assert(!S.promptReady(spoof), 'a permission dialog whose agent-printed text spoofs a rule, a prompt and a mode line is not the ready prompt');
// A resumed pane: the conversation above the input box may hold dialog-like text (#515, Codex's finding).
const history = ['❯ 1. Fix the tests', '   2. Then trust this folder', '', '● Done. In the picker, Esc to cancel and Enter to confirm.',
  '  ⎿  ❯ 1. Yes', ''];
assert(S.promptReady(screen(STATUS.initial, history)), 'a resumed pane is ready: dialog-like text in the conversation above the box is history');
assert(!S.promptReady(screen(STATUS.initial, ['● Earlier reply', '', ' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', ''])),
  'a dialog drawn after the last conversation entry still holds the switch, even above the input box');
assert(!S.promptReady(screen(STATUS.initial, ['● Done. In the picker,', '  press Esc to cancel.', ''])),
  'a reply\'s own later lines are not taken as history: they could be a live dialog (a visible High ⚠ at worst)');
assert(!S.promptReady([...BANNER, '● Bash(x)', RULE, ' ❯ 1. Yes', '   2. No', RULE, '❯ x', RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)']),
  'with history above, a dialog whose agent-printed text draws a fake input box under it still holds the switch');
assert(!S.promptReady([...BANNER, '● Earlier reply', RULE, '❯ 1. Yes', RULE]), 'with history above it, a numbered choice in the box itself is still a dialog');
assert(!S.promptReady([...screen(STATUS.default, history), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']),
  'with history above it, a dialog under the box still holds the switch');
assert(!S.promptReady([...BANNER, ...history, RULE, ' ❯ No, exit', '   Yes, I trust this folder', ' Enter to confirm · Esc to cancel']),
  'with history above it, the trust dialog drawn under a rule still holds the switch');
eq(S.modeOnScreen([...BANNER, RULE, '❯ ', RULE, '  usage', '', '', '', '  ⏵⏵ auto mode on']), null,
  'mode text further down than the status lines under the input box is not read');
eq(S.modeOnScreen([...BANNER, RULE, '❯ ', '  ⏵⏵ auto mode on']), null, 'an input box with no closing rule: no mode read');
eq(S.modeOnScreen([...BANNER, RULE, '❯ first line', '  second line of what Blue typed', RULE, '  ⏸ plan mode on']), 'plan',
  'a multi-line input box: the mode is read under its closing rule');

// #1154: Claude Code draws > instead of ❯ where it takes the terminal for one without ❯, as on GitHub's
// Windows machines. These are the screens xterm.js held for a real 2.1.346 that did so (2026-12-28, the
// path and the command replaced).
const plainBox = (status, above = []) => [' ▐▛███▛█   Claude Code v2.1.346', ...above, RULE, '>\u00a0 ', RULE, status, ''];
const PLAIN_DEFAULT = '  ⏸ manual mode on · ? for shortcuts · ← for agents';
const PLAIN_ASK = [' ▐▛███▛█   Claude Code v2.1.346', '> please make the file', '  ⎿  $ node make.js', RULE, ' Bash command', ' node make.js',
  ' Do you want to proceed?', ' > 1. Yes', '   2. Yes, and don’t ask again for: node *', '   3. Yes, and switch to auto mode', '   4. No'];
const PLAIN_TRUST = [RULE, ' Accessing workspace:', ' Quick safety check: Is this a project you created or one you trust?', ' > No, exit',
  '   Yes, I trust this folder', ' enter to confirm · esc to cancel'];
assert(S.promptReady(plainBox(PLAIN_DEFAULT)), 'an input box drawn with > is the ready prompt');
eq(S.modeOnScreen(plainBox(PLAIN_DEFAULT)), 'default', 'and its mode is read');
eq(S.modeOnScreen(plainBox(STATUS.auto)), 'auto', 'auto included');
assert(S.promptReady(plainBox(PLAIN_DEFAULT, ['> 1. an earlier message', '● Done, made up.', ''])), 'with a conversation above it too');
assert(!S.promptReady(PLAIN_ASK), 'a permission question drawn with > is never ready');
assert(!S.promptReady([...PLAIN_ASK.slice(0, -5), RULE, '> x', RULE, ' > 1. Yes', '   2. No']), 'nor with a box faked above its choice: "> 1." alone holds the switch');
assert(!S.promptReady([...BANNER, RULE, '> 1. Yes', RULE]), 'nor is a numbered choice drawn in the box itself');
assert(!S.promptReady(PLAIN_TRUST) && !S.promptReady([RULE, ...PLAIN_TRUST.slice(3)]), 'nor is the trust question drawn with >');
assert(!S.promptReady([...PLAIN_TRUST.slice(0, 5), RULE, '>\u00a0 ', RULE]), 'nor with a real input box under it, from its own wording');
assert(!S.promptReady([...BANNER, RULE, '  > a quoted line', RULE]), 'an indented > under a rule is a quote, not the input box');
assert(!S.promptReady([...BANNER, RULE, '>>> x', RULE]), 'nor is any other line that only starts with >');

// A simulated Claude Code: Shift+Tab steps through `cycle`; the screen shows the prompt from `readyAt`.
function simulate(opts = {}) {
  const o = Object.assign({ cycle: ['default', 'acceptEdits', 'plan', 'auto'], start: 0, readyAt: 1000, answers: true, firstStatus: 'initial', dialogUntil: 0, history: [], plain: false }, opts);
  const sim = { t: 0, at: o.start, cycled: false, writes: [], results: [], timers: [], cleared: [], dropped: 0 };
  // plain: the same screens as a Claude Code that draws > draws them (#1154).
  sim.lines = () => (o.plain ? sim.drawn().map((l) => l.replace('❯', '>')) : sim.drawn());
  sim.drawn = () => {
    if (sim.t < o.readyAt) return [...BANNER];
    if (sim.t < o.dialogUntil) return trust;
    if (o.dialogAfterPress && sim.writes.length >= o.dialogAfterPress) return spoof;
    if (o.dropStatusReads && sim.writes.length === 1 && sim.dropped < o.dropStatusReads) { sim.dropped += 1; return screen(''); }
    const mode = o.cycle[sim.at];
    return screen(!sim.cycled && o.firstStatus === 'initial' && mode === 'default' ? STATUS.initial : STATUS[mode], o.history);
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
  const sim = simulate({ history });
  sim.sw.start();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.mode, r.presses]), [[true, 'auto', 3]], 'a resumed pane whose conversation holds dialog-like text still switches');
}
{
  const sim = simulate({ readyAt: 500, dialogUntil: 8000 });
  sim.sw.start();
  sim.run(7900);
  eq(sim.writes.length, 0, 'nothing is pressed into a start-up dialog');
  sim.sw.noteUserInput(); // Blue answers the dialog with a key in the pane (term.onKey)
  eq(sim.results.length, 0, 'the key that answers the dialog does not stop the switch');
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.mode, r.presses]), [[true, 'auto', 3]], 'once the dialog is answered, it switches');
}
{
  const sim = simulate();
  sim.sw.start();
  sim.run(500);
  sim.sw.noteUserInput();
  sim.run(30000);
  eq(sim.results.map((r) => r.ok), [true], 'a key before the prompt is up (nothing pressed yet) does not stop it');
}
{
  const sim = simulate({ dropStatusReads: 3 });
  sim.sw.start();
  sim.run(30000);
  eq(sim.results.map((r) => [r.ok, r.mode, r.presses]), [[true, 'auto', 3]], 'a redraw that drops the mode line for a moment causes no extra press');
  eq(sim.dropped, 3, 'the mode line really was missing for those reads');
}
{
  // #1154: the whole switch on screens drawn with >.
  const sim = simulate({ plain: true });
  sim.sw.start(); sim.run(20000);
  eq([sim.writes.length, sim.results.map((r) => [r.ok, r.mode])], [3, [[true, 'auto']]], 'an input box drawn with >: three presses to auto, then none');
  const asked = simulate({ plain: true, dialogAfterPress: 1 });
  asked.sw.start(); asked.run(20000);
  eq([asked.writes.length, asked.results.map((r) => r.ok)], [1, [false]], 'and a question drawn with > that opens after a press gets no key');
}
{
  const sim = simulate({ dialogAfterPress: 1 });
  sim.sw.start();
  sim.run(60000);
  eq(sim.writes.length, 1, 'a dialog that opens mid-switch gets no Shift+Tab, even with a spoofed mode line in it');
  eq(sim.results.map((r) => [r.ok, r.presses]), [[false, 1]], 'and the switch ends with a visible failure');
  assert(/didn't answer Shift\+Tab within 5 s \(a dialog may be open/.test(sim.results[0].reason), 'whose reason says a dialog may be open');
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
  // #596: a dialog that never goes away says so in the reason, and still presses nothing.
  const sim = simulate({ readyAt: 0, dialogUntil: Infinity });
  sim.sw.start();
  sim.run(S.LIMITS.readyMs + 1000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.reason]), [[false, 0, "Claude Code's prompt didn't appear within 120 s: dialog-like text was still on screen (a dialog may be open), so no key was pressed"]],
    'a dialog on screen at the deadline: the reason names it');
  eq(sim.writes.length, 0, 'and no key went into it');
}
{
  // #596: dialog-like text in a resumed pane's history, with no input box drawn, is not called a dialog.
  const sim = simulate({ readyAt: Infinity, deps: { readLines: () => [...history, '', 'Working...'] } });
  sim.sw.start();
  sim.run(S.LIMITS.readyMs + 1000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.reason]), [[false, 0, "Claude Code's prompt didn't appear within 120 s"]], 'history above the last entry is not taken for a dialog at the deadline');
}
{
  // #596: the input box is up, but a reply's later lines (after the last conversation entry) read like a dialog.
  const held = screen(STATUS.initial, ['● Earlier reply', '', ' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', '']);
  const sim = simulate({ readyAt: 0, deps: { readLines: () => held } });
  sim.sw.start();
  sim.run(S.LIMITS.readyMs + 1000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.reason]), [[false, 0, "Claude Code's prompt didn't appear within 120 s: dialog-like text was still on screen (a dialog may be open), so no key was pressed"]],
    'dialog-like text after the last entry at the deadline: the reason names it');
  eq(sim.writes.length, 0, 'and no key went into it');
}
{
  const sim = simulate({ answers: false });
  sim.sw.start();
  sim.run(60000);
  eq(sim.results.map((r) => [r.ok, r.presses, r.mode, r.reason]), [[false, 1, 'default', "the pane didn't answer Shift+Tab within 5 s (a dialog may be open, or Mako refused the key: any refusal is in the Logs tab above)"]],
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
  sim.sw.noteExit('its process exited');
  sim.sw.noteExit('the pane closed');
  sim.sw.noteUserInput();
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, 'its process exited']], 'an exited process: one result with the reason given, said once');
}
{
  const sim = simulate();
  sim.sw.start();
  sim.sw.noteExit();
  eq(sim.results.map((r) => r.reason), ['the pane closed'], 'no reason given: "the pane closed"');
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
  eq(sim.results.map((r) => [r.ok, r.reason]), [[false, "the pane's screen could not be read (Error)"]], 'an unreadable screen ends at once in a failure naming it, not a crash, a wait or a press');
  eq(sim.writes.length, 0, 'and nothing is pressed blind');
}
{
  const sim = simulate({ deps: { readLines: () => 'not lines' } });
  sim.sw.start();
  sim.run(1000);
  eq(sim.results.map((r) => r.reason), ["the pane's screen could not be read (not a list of lines)"], 'a screen that is not a list of lines is a named failure too');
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
