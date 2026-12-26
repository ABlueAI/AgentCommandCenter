'use strict';
// Run: node app/e2e-menu-keys.test.js
// The e2e script that presses Ctrl+R, Ctrl+Shift+R, F5 and Ctrl+W in the real Mako, then reloads it
// and stops the pane the reload left running (app/e2e/menu-keys.js), is well formed and runs in CI.
// The script itself starts Electron, so it runs in CI's e2e job, not here: this checks what it
// promises to check and the CI step.

const fs = require('fs');
const path = require('path');
const K = require('./e2e/menu-keys.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

assert(K.SCENARIO.id === 'menu-keys-reload-close' && typeof K.SCENARIO.run === 'function', 'the scenario is defined');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'menu-keys.js'), 'utf8');
assert(/page\.click\('#newTermShell'\)/.test(src), 'the pane is opened with + Shell, as Blue opens one');
assert(/webContents\.sendInputEvent\(\{ type: 'keyDown'/.test(src), 'keys go in through sendInputEvent, which reaches the window\'s menu');
assert(!/page\.keyboard\.press/.test(src), 'no key goes through Playwright\'s page.keyboard, which never reaches the menu');
for (const key of ["['Ctrl+R', 'R', ['control']]", "['Ctrl+Shift+R', 'R', ['control', 'shift']]", "['F5', 'F5', []]", "press('W', ['control'])"]) {
  assert(src.includes(key), `it presses ${key}`);
}
for (const label of ['2: Ctrl+W with the keyboard outside a terminal leaves Mako\\\'s window open',
  '3: with a menu holding a Ctrl+W item, Ctrl+W reaches it (the key reaches the menu)',
  '3: with a menu holding Reload, Ctrl+R reloads (the keys reach the menu)',
  '4: after the reload the page lists the one agent still running, by the name its pane had',
  '4: after Stop, main lists nothing left running']) {
  assert(src.includes(`'${label}'`), `it checks "${label.replace(/\\/g, '')}"`);
}
assert(src.includes('`1: ${key} with the keyboard outside a terminal leaves the same page`'), 'it checks each reload key leaves the same page');
assert(/page\.click\(`\$\{BOX\} \.left-running-stop`\)/.test(src), 'the pane is stopped from the list\'s own Stop button');
assert(src.includes("'menu-keys-left-running.png'"), 'it takes the picture menu-keys-left-running.png');
assert(/process\.platform !== 'win32'/.test(src) && /powershell\.exe/.test(src), 'the stand-in shell is used off Windows only');
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
assert(ci.indexOf('\n  e2e:') >= 0 && ci.indexOf('\n  pester:') > ci.indexOf('\n  e2e:'), 'ci.yml has its e2e job, then its pester job');
const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/run: node e2e\/menu-keys\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');
assert(e2e.indexOf('e2e/first-window-smoke.js --artifacts') >= 0 && e2e.indexOf('e2e/menu-keys.js') > e2e.indexOf('e2e/first-window-smoke.js --artifacts'), 'it runs after the first-window smoke');

process.stdout.write(`\ne2e-menu-keys: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
