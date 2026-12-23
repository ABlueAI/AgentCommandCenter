'use strict';
// Run: node app/e2e-remove-agent.test.js
// Issue #405: the e2e script that presses Remove in the real Mako (app/e2e/remove-agent.js) is well
// formed and runs in CI. The script itself starts Electron, so it runs in CI's Windows e2e job, not
// here: this checks its five cases and the CI step.

const fs = require('fs');
const path = require('path');
const R = require('./e2e/remove-agent.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

assert(R.SCENARIO.id === 'remove-agent-on-disk' && typeof R.SCENARIO.run === 'function', 'the scenario is defined');
assert(JSON.stringify(R.CASES.map((c) => [c.id, c.want])) === JSON.stringify([
  ['cleanagt', 'removed'], ['paneagnt', 'refused'], ['lockagnt', 'refused'], ['envagent', 'refused'], ['asaragnt', 'removed'],
]), 'its five cases: a clean agent and one holding a .asar are removed; an open pane, a lock and a .env are refused');
assert(R.CASES.every((c) => /^[a-z][a-z2-7]{7}$/.test(c.id)), 'each case id is a valid agent id');
const src = fs.readFileSync(path.join(__dirname, 'e2e', 'remove-agent.js'), 'utf8');
assert(/symlinkSync\(dummy, path\.join\(folders\.cleanagt, 'node_modules'\), 'junction'\)/.test(src), 'case 1 plants a node_modules junction to a dummy folder');
assert(/default_app\.asar/.test(src) && /copyFileSync\(asarSource/.test(src), 'case 5 holds a real Electron .asar file');
assert(/\[data-act="\$\{a\}"\]/.test(src) && /clickIn\(c\.id, 'rm'\)/.test(src), 'Remove is clicked in the Agents view, not called from code');
const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
const e2e = ci.slice(ci.indexOf('\n  e2e:'), ci.indexOf('\n  pester:'));
assert(/run: node e2e\/remove-agent\.js --artifacts e2e-artifacts/.test(e2e), 'CI\'s Windows e2e job runs it');

process.stdout.write(`\ne2e-remove-agent: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
