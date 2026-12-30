'use strict';
// Run: node app/brain-jump-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S18: docs/COMPOSER-V1.md V7, "the jump key goes to the oldest red node", in the real renderer with
// real F8 presses (brain-jump-app-harness.js; only main is replaced): on the brain tab F8 shows the
// red node that has waited longest, with its card and the keyboard on it, then the next one; it
// opens a folded repo, says when nothing waits (also when a finished agent only reminds), and sends
// nothing to any agent. A frozen view and the control room keep the key's old meaning: the pane.
//
// Not covered: real agents; the old layout; a dialog open under F8.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-jump-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'brain-jump-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 180000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
const ranWhole = report !== null && report.ok === true && run.status === 0;
assert(ranWhole, 'the harness ran to its end');
if (!ranWhole) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : `no report: ${parsed.error}`}\nfatal: ${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-3000)}\n`);
}
const J = (report && report.scenarios && report.scenarios.jump) || {};
const [a, b, c] = J.ids || [];
// On the brain tab, that agent in focus, its card open and the keyboard on its node.
const onNode = (id) => ({ tab: 'brain', focusId: id, node: id, card: true, terminal: null });
const onPane = (s) => [s && s.tab, s && s.terminal];

process.stdout.write('\nF8 on the brain tab\n');
eq([J.none && J.none.tab, J.none && J.none.focusId, J.noneSaid], ['brain', null, 'Nothing is waiting on you.'], 'nothing waits: the stage says so, and Blue stays where he is');
eq(J.lineOnceRed, '', 'that line goes once someone waits, without a key');
eq(J.first, onNode(b), 'it goes to the agent that has waited longest, with its card, and the keyboard is on its node');
eq(J.afterRedraw, onNode(b), 'and stays there when the stage redraws');
eq(J.second, onNode(a), 'pressed again, to the next one');
eq(J.wraps, onNode(b), 'and round again; the working agent is never a stop');
eq(J.ctrl, onNode(b), 'Ctrl+F8 does nothing');
eq(J.afterAnswer, onNode(a), 'once one is answered, it goes to the oldest that still waits');
eq([J.knowsWasOpen, J.fromKnows, J.knowsOpen], [true, onNode(a), false], '"What Mako knows" closes, as it would lie over the card');
eq(J.fresh, { before: 0, drawn: 0, focusId: c }, 'an agent that turned red before the stage redrew is found');

process.stdout.write('\nwhere it still goes to the pane\n');
eq(onPane(J.frozen), ['control', c], 'a frozen view may be out of date: F8 opens the pane that waits');
eq([onPane(J.controlFrom), J.control], [['control', a], [['control', b], ['control', c]].sort()], 'in the control room it goes round the panes that wait, as before');

process.stdout.write('\na finished agent that only reminds (the strip counts it, the stage shows "Turn ended")\n');
eq([J.remindStrip, J.remind && J.remind.tab, J.remind && J.remind.terminal, J.remindSaid], [2, 'brain', null, 'Nothing is waiting on you.'], 'F8 stays on the brain tab and says so, also after a redraw');
eq((J.remindUnknown || []).map(onPane), [['control', c], ['control', c]], 'one whose status is unknown may be asking: F8 opens its pane, and passes the finished one over');

process.stdout.write('\nfailed and stalled agents, and faults\n');
eq(J.failed, onNode(b), 'a failed agent is red, so F8 stops there');
eq([J.failedFrozen && J.failedFrozen.tab, J.failedFrozenSaid], ['brain', 'No pane is asking you anything, but this view is paused: press Resume to check for stalled or failed agents.'], 'on a frozen view F8 does not claim that nothing waits');
eq(J.lineOnceAsked, '', 'and that line goes once a pane asks, frozen or not');
eq(J.lineAfterResume, '', 'or after Resume');
eq([J.broken && J.broken.focusId, J.brokenSaid], [null, 'No pane is asking you anything, but the stage could not update: see Logs to check for stalled or failed agents.'], 'a stage that could not update: no jump to an old node, and it says so');
eq(onPane(J.jumpFailed), ['control', a], 'a jump that fails still opens the pane that asks');
eq(J.kinds && J.kinds.few, ['stalled', 'failed', 'asks', 'stalled'], 'stalled, failed and asking alike, oldest first, and round again');
eq(J.kinds && J.kinds.many, [['stalled', 'builder', 'stalled'], ['failed', 'scout', 'failed'], ['asks', 'scout', 'asks']], 'grouped by kind, each jump opens the group it lands in');

process.stdout.write('\nmore than 8 agents\n');
eq(J.foldedBefore, 0, 'they are folded into one node');
eq(J.folded, onNode(J.last), 'F8 opens it and lands on the agent that waits');

process.stdout.write('\nthe run itself\n');
eq(report && report.writes, [], 'nothing was sent to any agent');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-jump-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
