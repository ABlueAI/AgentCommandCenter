'use strict';
// Run: node app/pane-input-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S74: a terminal pane in the real renderer (pane-input-app-harness.js; only main is replaced):
//   1. a paste of several pages reaches the pane whole and once, in pieces main accepts, with no
//      emoji cut in two;
//   2. the same into a plain shell, which first asks: Cancel sends nothing, OK sends it once;
//   3. right-click copies the selected words, or pastes when nothing is selected;
//   4. two panes that print while the brain tab is up are complete, and drawn, when Blue comes back.
// Planted faults go through the same measurements and must be caught.
//
// Not covered: what a real Claude Code or PowerShell does with the text, the Windows clipboard
// itself (a stand-in is used), main's own pty-write handler (its size limit is read from main.js), a
// real graphics card (WebGL runs in software here), a pane whose graphics context is lost, and the
// shell's real question box (a stand-in answers it), with whether the pane keeps the focus after it.

const { spawnSync } = require('child_process');
const path = require('path');
const { parseHarnessReports, describeReport } = require('./harness-report');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('pane-input-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
const args = [path.join(__dirname, 'pane-input-app-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs neither switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 240000 });
const report = parseHarnessReports(run.stdout).reports[0] || null;
assert(report !== null && report.ok === true && run.status === 0, 'the harness ran every scenario and ended cleanly');
if (!report || !report.ok || run.status !== 0) {
  process.stderr.write(`harness exit ${run.status} signal ${run.signal} ${run.error ? run.error.message : ''}\n${report ? describeReport(report) : 'no report'}\nfatal: ${JSON.stringify(report && report.fatal)}\nconsole: ${JSON.stringify(report && report.consoleErrors)}\nstderr tail:\n${String(run.stderr || '').split('\n').slice(-25).join('\n')}\n`);
}
const S = (report && report.scenarios) || {};

// The one rule for "the pane got it": whole, once, in pieces main takes, no character cut in two.
function faults(got) {
  const g = got || {};
  const out = [];
  if (g.exact !== true) out.push('not the exact text once');
  if (g.exactBytes !== true) out.push('not the exact bytes');
  if (g.tooLarge !== 0) out.push('a piece main refuses');
  if (g.brokenPairs !== 0) out.push('an emoji cut in two');
  if (g.otherPanes !== 0) out.push('another pane got it');
  return out;
}
// Says what was wrong, with the sizes behind it (never the text), so a slow run, a cut paste and a
// doubled one can be told apart from the log.
function got(facts, want, label) {
  const f = faults(facts);
  const same = JSON.stringify(f) === JSON.stringify(want);
  assert(same, same ? label : `${label} (got ${JSON.stringify(f)} from ${JSON.stringify(facts)})`);
}

process.stdout.write('\na long paste into a Claude pane (Ctrl+V)\n');
const L = S.longPaste || {};
got(L.claude, [], 'the pane gets the exact text once, in pieces main accepts');
assert(L.claude && L.claude.wantUnits > 190000 && L.piece > 0 && L.claude.writes >= Math.ceil(L.claude.wantUnits / L.piece), `it was long enough to be sent in pieces (${L.claude && L.claude.writes} for ${L.claude && L.claude.wantUnits} characters)`);
eq(L.claude && L.claude.reads, 1, 'the clipboard is read once');
assert(L.cutsInsideEmoji > 0, `the text would have an emoji cut in two by plain cutting (${L.cutsInsideEmoji} places)`);
got(L.plantedWhole, ['a piece main refuses'], 'planted: sent in one piece, it is caught');
got(L.plantedCut, ['not the exact bytes', 'an emoji cut in two'], 'planted: cut at fixed places, it is caught');
got(L.plantedTwice, ['not the exact text once', 'not the exact bytes'], 'planted: sent twice, it is caught');
eq([L.overLimitSaid, L.overLimitWrites], [true, 0], 'a clipboard over the limit sends nothing and Logs says why');
got(L.afterOverLimit, [], 'and the next paste works');
eq(report && report.refusals, ['[clipboard] denied read: clipboard-content-exceeds-limit'], 'main refused only that one clipboard read');

process.stdout.write('\na long paste into a plain shell\n');
const P = S.shellPaste || {};
eq([P.cancelSaid, P.cancelled], [true, { asked: 1, writes: 0 }], 'Mako asks first; Cancel sends nothing and Logs says so');
eq(P.accepted && P.accepted.asked, 2, 'the next paste asks again');
got(P.accepted, [], 'and OK sends the exact text once');

process.stdout.write('\nright-click\n');
const R = S.rightClick || {};
eq(R.selected, true, 'a double-click selects the word');
eq(R.copy, { text: 'bravo', writes: 1, sent: 0, leftSelected: '' }, 'with words selected it copies them once, lets the selection go, and sends the pane nothing');
got(R.paste, [], 'with nothing selected it pastes the exact text once');
eq(R.paste && R.paste.reads, 1, 'and reads the clipboard once');

process.stdout.write('\ntwo panes print while the brain tab is up\n');
const H = S.hidden || {};
eq([H.firstBehind, H.hidden, H.arrivedHidden, H.stillHidden, H.back, H.broughtForward], [true, true, true, true, true, true], 'both were hidden while every line arrived, one behind the other; the front one is back, and a click on its tab brings the other');
assert((H.panes || []).length === 2 && H.panes.every((p) => p.cols > 65), `the panes are wide enough for the longest line (${JSON.stringify((H.panes || []).map((p) => p.cols))})`);
eq((H.panes || []).map((p) => [p.lines, p.wrong, p.lastOnScreen]), [[3000, 0, true], [3000, 0, true]], 'each pane has exactly its own 3,000 lines in order, the last one on its screen');
eq((H.panes || []).map((p) => p.drawnBy), ['webgl', 'webgl'], 'both are drawn by the renderer Mako uses (WebGL), not its silent fallback');
// "Drawn" is measured from the picture: how much of it isn't the background colour.
const drawn = (ink) => typeof ink === 'number' && ink > 0.03;
assert((H.blankInk || []).length === 2 && H.blankInk.every((i) => typeof i === 'number' && !drawn(i)), `an empty pane does not count as drawn (${JSON.stringify(H.blankInk)})`);
assert((H.panes || []).length === 2 && H.panes.every((p) => drawn(p.ink)), `both panes are drawn, not black (${JSON.stringify((H.panes || []).map((p) => p.ink))})`);
assert(typeof H.plantedBlackInk === 'number' && !drawn(H.plantedBlackInk), `planted: a pane that came back black is caught (${H.plantedBlackInk})`);
got(H.typed, [], 'a key typed in the pane brought forward reaches it once, and not the other');

process.stdout.write('\nnothing else happened\n');
eq(report && report.remote, [], 'nothing was asked of the network');
eq(report && report.consoleErrors, [], 'no console errors');

process.stdout.write(`\npane-input-app-integration: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
