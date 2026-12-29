'use strict';
// Run: node app/brain-keyboard-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S18: the brain tab worked with the keyboard alone (docs/DESIGN-BRIEF-1.1.md 3.6: "every control is
// reachable by Tab"), in the real renderer with real key presses (brain-keyboard-app-harness.js;
// only main is replaced):
//   1. Tab reaches every control that shows, as the tab opens and with an agent's card and Peek
//      open; each one shows that it has the keyboard, and Tab leaves the tab at the end;
//   2. the redraw every few seconds never takes the keyboard from a control;
//   3. Peek, Interrupt, an answer, Deny, grouping, find and Open pane all work from the keys, and
//      an agent gets each key once.
// Three planted faults go through the same walk and must be caught.
//
// Not covered: a screen reader; the parts of the tab this run has no data for (the "Marked ready on
// GitHub" and "Merged this week" buttons, the brief, plan cards, What Mako knows), a finished agent's
// card, a group opened on the stage; what a real Claude Code does with the key it gets.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('brain-keyboard-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
const args = [path.join(__dirname, 'brain-keyboard-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 180000 });
const parsed = parseHarnessReports(run.stdout);
const report = parsed.reports[0] || null;
const ranWhole = report !== null && report.ok === true && run.status === 0;
assert(ranWhole, 'the harness ran every scenario and ended cleanly');
if (!ranWhole) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : `no report: ${parsed.error}`}\nfatal: ${JSON.stringify(report && report.fatal)}\n${String(run.stderr || '').slice(-3000)}\n`);
}
const S = (report && report.scenarios) || {};
const R = S.reach || {};
const W = S.work || {};
const [perm, ask, busy] = S.ids || [];

// The controls the walk never reached, counting repeats (the same agent is listed more than once).
function missed(controls, walk) {
  const left = (walk || []).map((x) => x.name);
  return (controls || []).filter((c) => { const i = left.indexOf(c); if (i < 0) return true; left.splice(i, 1); return false; });
}

// Every control reached, each with an outline, on screen and not covered.
function whole(controls, walk, what) {
  eq(missed(controls, walk), [], `Tab reaches each of the ${controls.length} controls ${what}`);
  eq((walk || []).length, controls.length, 'once each, and then leaves the tab');
  eq((walk || []).filter((x) => !x.ring).map((x) => x.name), [], 'each one shows an outline while it has the keyboard');
  eq((walk || []).filter((x) => !x.onScreen || !x.uncovered).map((x) => x.name), [], 'and is on screen, not covered');
}

process.stdout.write('\nTab reaches everything\n');
const controls = R.controls || [];
const want = ['tab|makoStageFind||', 'tab|makoStageGroup||', 'tab|makoStageLook||', 'tab|makoStagePause||', 'stage|makoShark||', `stage|node||${perm}`, `stage|node||${ask}`, `stage|node||${busy}`, `card|deny||${perm}`, `card|openPane||${perm}`, `card|answer|opt-1|${ask}`, `card|answer|opt-2|${ask}`, `card|openPane||${ask}`, 'tab|makoMessageInput||'];
eq(want.filter((c) => !controls.includes(c)), [], 'the tab shows the stage\'s controls, three agents, both cards and the message box');
whole(controls, R.walk, 'of the tab as it opens');
eq(R.shiftTab, `card|openPane||${ask}`, 'Shift+Tab goes back');
eq(missed(controls, R.planted), ['tab|makoStageGroup||'], 'planted: a list Tab can\'t reach is caught');
eq((R.planted || []).filter((x) => !x.ring).map((x) => x.name), ['tab|makoStagePause||'], 'planted: a button with no outline is caught');
eq((R.planted || []).filter((x) => !x.uncovered).map((x) => x.name), ['tab|makoStageLook||'], 'planted: a covered list is caught');

process.stdout.write('\na working agent\n');
eq([W.nodeAt, W.afterRefresh], [true, `stage|node||${busy}`], 'its node keeps the keyboard through two redraws');
eq([W.opened, W.afterEnter], [busy, `stage|node||${busy}`], 'Enter opens its card and the node keeps the keyboard');
eq([W.peekAt, W.peeked, W.afterPeek, W.afterPeekRefresh], [true, true, 'right|peek||', 'right|peek||'], 'Space on Peek opens it, and Peek keeps the keyboard through a redraw');
const open = W.controls || [];
eq(['openPane', 'peek', 'interrupt', 'terminal', 'backToRightNow', 'peekAgain', 'peekHide'].map((a) => `right|${a}||`).filter((c) => !open.includes(c)), [], 'its card and the Peek box show their buttons');
whole(open, W.walk, 'with them open');
eq([W.interruptAt, W.interrupted], [true, [{ id: busy, data: '\x1b' }]], 'Enter on Interrupt sends one Esc, to that agent only');
eq([W.backAt, W.closed], [true, true], 'Enter on Back to Right now closes the card');
assert(/^right\|/.test(W.tabAfterBack || ''), `the next Tab goes on in the right panel, not from the top of the window (got ${W.tabAfterBack})`);

process.stdout.write('\nfind, answers and grouping\n');
eq([W.findFocused, W.found, W.findCleared], ['tab|makoStageFind||', `stage|node||${ask}`, ''], 'Ctrl+F, a word and Enter land on the agent that asks it; Esc clears the box');
eq([W.answerAt, W.answered], [true, [{ id: ask, data: '2' }]], 'Enter on the second answer sends 2 once, to the agent that asked');
eq(W.tabAfterAnswer, `card|deny||${perm}`, 'when the answered card goes, the next Tab goes on to the next card');
eq([W.denyAt, W.denied], [true, [{ id: perm, data: '\x1b' }]], 'Space on Deny sends one Esc, to the agent that asked');
eq([W.groupAt, W.modeBefore, W.modeAfter], [true, 'repo', 'kind'], 'the down arrow changes the grouping');
eq([W.openAt, W.paneFront], [true, true], 'Enter on Open pane brings the pane forward, and its terminal has the keyboard');

process.stdout.write('\nthe run itself\n');
eq(W.allSent, [{ id: busy, data: '\x1b' }, { id: ask, data: '2' }, { id: perm, data: '\x1b' }], 'those three keys are all that any agent got');
eq(report && report.refused, [], 'Mako\'s Logs say no redraw and no press was refused');
eq(report && report.remote, [], 'nothing asked the network');
eq(report && report.consoleErrors, [], 'no page errors');

process.stdout.write(`\nbrain-keyboard-app-integration: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
