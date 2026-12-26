'use strict';
// Run: node app/e2e-brain-tab.test.js
// S18: the e2e script that checks the brain tab's live nodes and Ctrl F with real shell panes
// (app/e2e/brain-tab.js) is well formed and runs in CI. The script itself starts Electron, so it
// runs in CI's e2e job, not here: this checks what it promises to check and the CI step.

const fs = require('fs');
const path = require('path');
const B = require('./e2e/brain-tab.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

assert(B.SCENARIO.id === 'brain-tab-live-nodes' && typeof B.SCENARIO.run === 'function', 'the scenario is defined');
assert(/^[a-z0-9]{8,}$/.test(B.FIND_WORD), 'the find word is one plain word, so the shell prints it as typed');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'brain-tab.js'), 'utf8');
assert(/page\.click\('#newTermShell'\)/.test(src), 'the panes are opened with + Shell, as Blue opens them');
assert(/keyboard\.press\('Control\+F'\)/.test(src), 'Ctrl F is pressed on the keyboard, not called in code');
assert(/locator\('\.term-head \.x'\)\.click\(\)/.test(src), 'the pane is closed from its own close button');
for (const label of ['1: each of the two shell panes has its own node on the stage', '2: exactly one node is marked as found',
  '2: Enter moves the keyboard to the found node', '3: Ctrl F still finds the closed pane, marked finished']) {
  assert(src.includes(`'${label}'`), `it checks "${label}"`);
}
assert(src.includes("'brain-tab-find.png'"), 'it takes the picture brain-tab-find.png');
assert(/process\.platform !== 'win32'/.test(src) && /powershell\.exe/.test(src), 'the stand-in shell is used off Windows only');
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
assert(ci.indexOf('\n  e2e:') >= 0 && ci.indexOf('\n  pester:') > ci.indexOf('\n  e2e:'), 'ci.yml has its e2e job, then its pester job');
const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/run: node e2e\/brain-tab\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');
assert(e2e.indexOf('e2e/first-window-smoke.js --artifacts') >= 0 && e2e.indexOf('e2e/brain-tab.js') > e2e.indexOf('e2e/first-window-smoke.js --artifacts'), 'it runs after the first-window smoke');

process.stdout.write(`\ne2e-brain-tab: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
