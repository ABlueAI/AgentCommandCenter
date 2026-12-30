'use strict';
// Run: node app/e2e-screen-fixes.test.js
// Fix four: the e2e script that shows the four screen fixes in the real Mako (app/e2e/screen-fixes.js)
// is well formed and runs in CI. The script itself starts Electron, so it runs in CI's e2e job, not
// here: this checks its fixture (a 45-line summary whose last line is in "Still blocked"), its four
// pictures, that it never reaches the real GitHub, and the CI step.

const fs = require('fs');
const path = require('path');
const S = require('./e2e/screen-fixes.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

const note = S.summaryNote('2026-12-22');
const body = note.split('---\n')[2].trim().split('\n');
assert(body.length === S.SUMMARY_LINES && S.SUMMARY_LINES === 45, 'the made-up summary has 45 lines, like the real one');
assert(body[body.length - 1] === `- ${S.LAST_LINE}` && body.indexOf('## Still blocked') > 14, 'its last line is in "Still blocked", past the old 14-line cut');
assert(S.SCENARIO.id === 'four-screen-fixes' && typeof S.SCENARIO.run === 'function', 'the scenario is defined');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'screen-fixes.js'), 'utf8');
for (const shot of ['four-1-whole-summary.png', 'four-2-shark-click.png', 'four-3-finished.png', 'four-4-crew-task.png']) {
  assert(src.includes(`'${shot}'`), `it takes the picture ${shot}`);
}
for (const view of ['shark', 'glow', 'stars']) assert(src.includes(`'${view}'`) && src.includes('`five-${view}.png`'), `it takes a picture of the ${view} stage view`);
assert(/selectOption\('#makoStageLook'/.test(src) && /uiSharkView/.test(src) && /reducedMotion: 'reduce'/.test(src), 'the stage view is picked in the real select, checked after a restart and under reduced motion');
for (const shot of ['six-glow-dusk.png', 'six-settings.png', 'six-glow-hidden.png', 'six-glow-blue.png']) assert(src.includes(`'${shot}'`), `it takes the glow picture ${shot}`);
assert(/fill\('#makoSharkGlowStrength', '0'\)/.test(src) && /fill\('#makoSharkGlowHot'/.test(src) && /uiSharkGlow/.test(src), 'the glow is set on the Settings page\'s real slider and colour picker, and checked after a restart');
assert(/page\.mouse\.click\(again\.x, again\.y\)/.test(src), 'the shark is opened by a real mouse click, not by code');
const pre = fs.readFileSync(path.join(__dirname, 'e2e', 'isolated-profile.js'), 'utf8');
assert(/api\\\.github\\\.com/.test(pre) && /Promise\.reject\(new TypeError/.test(pre), 'the e2e preload keeps main off the real GitHub API');
assert(src.includes("'six-stage-nodes.png'"), 'it takes the picture six-stage-nodes.png (issue #873)');
assert(JSON.stringify(S.NODE_WIDTHS) === JSON.stringify([1280, 1600, 1920]) && /b\.left < f\.left - 1 \|\| b\.right > f\.right \+ 1 \|\| b\.top < f\.top - 1 \|\| b\.bottom > f\.bottom \+ 1/.test(src),
  'issue #873: item 6 checks every node\'s box against the stage\'s field on all four sides, at 1280, 1600 and 1920 wide');
assert(/no node covers another/.test(src) && /getAttribute\('data-x'\)/.test(src), 'item 6 also checks that no two nodes overlap, and reads each node\'s point from its data-x');
// Issue #1120: a crew's next pane waits for the last one's shell, not for the `claude` in it, so either can
// reach the stub's log first.
{
  const builder = { argv: ['--agent', 'builder', '--permission-mode', 'acceptEdits', S.CREW_TASK] };
  const noTask = { argv: ['--agent', 'builder', '--permission-mode', 'acceptEdits'] };
  const plain = { argv: ['--allowedTools', 'Read(/**)', '--permission-mode', 'acceptEdits'] };
  for (const [order, two] of [['Builder first', [builder, plain]], ['Plain first', [plain, builder]]]) {
    const got = S.crewCalls(two);
    assert(got.builder === builder && got.plain === plain, `issue #1120: ${order}: each pane's launch is found by its role`);
  }
  assert(S.crewCalls([plain, noTask]).builder === noTask, 'issue #1120: a Builder pane without its task is still taken as the Builder, so its check fails');
  assert(S.crewCalls([plain, plain]).builder === undefined && S.crewCalls([builder, builder]).plain === undefined && S.crewCalls([]).builder === undefined, 'issue #1120: a pane that never started is missing, not swapped for the other');
  assert(/const \{ builder, plain \} = crewCalls\(two\);/.test(src) && !/two\[[01]\]/.test(src), 'issue #1120: the scenario uses it');
}
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/run: node e2e\/screen-fixes\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');

process.stdout.write(`\ne2e-screen-fixes: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
