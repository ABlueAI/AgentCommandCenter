'use strict';
// Run: node app/e2e-minimized.test.js
//
// S74: the parts of app/e2e/minimized.js that need no window: how the report from inside Mako is read, how
// the planted run is judged, that every check it wants is one the driver makes, and that CI runs it.

const fs = require('fs');
const path = require('path');
const { SCENARIOS, PLANTED, WANT, WANT_WINDOWS, readReport, plantedProblem, missingChecks } = require('./e2e/minimized.js');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

const r = readReport('Mako says something\r\nMAKO-AWAY {"id":"a","label":"A","ok":false,"detail":"why"}\r\nMAKO-AWAY {"note":"n"}\n');
check('checks and notes are read, and Mako\'s own lines are not', r.checks.length === 1 && r.checks[0].detail === 'why' && r.notes.join() === 'n', r);
check('a report with no end is not done', r.done === false && readReport('MAKO-AWAY {"done":true}\n').done === true);
let threw = false;
try { readReport('MAKO-AWAY {"id":"a","ok":tr'); } catch { threw = true; }
check('a line cut in half is an error, never left out', threw);

const run = (bad) => WANT.map((id) => ({ id, ok: !bad.includes(id) }));
check('the planted run is right when exactly the named check fails', plantedProblem(run(PLANTED)) === null);
check('a planted fault nobody noticed is said', plantedProblem(run([])) === 'failed: nothing; should fail: behind');
check('and so is any other failure', plantedProblem(run(['slowed', 'behind'])) === 'failed: slowed, behind; should fail: behind');
const all = [...WANT, ...WANT_WINDOWS].map((id) => ({ id }));
check('a run that made every check misses none, and off Windows it needs fewer', !missingChecks(all, true).length && !missingChecks(all.slice(0, WANT.length), false).length);
check('one that ended early, or left out the notification, does', missingChecks(all.filter((c) => c.id !== 'back'), false).join() === 'back' && missingChecks(all.filter((c) => c.id !== 'toast'), true).join() === 'toast');
check('there is one real run and one planted run', SCENARIOS.map((s) => s.id).join() === 'minimized,minimized-planted');

const driver = fs.readFileSync(path.join(__dirname, 'e2e', 'minimized-driver.js'), 'utf8');
const made = [...driver.matchAll(/check\('([a-z]+)', /g)].map((m) => m[1]).filter((id) => id !== 'driver');
check('every check the driver makes is one the run must have made', made.slice().sort().join() === [...WANT, ...WANT_WINDOWS].sort().join(), made);

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'minimized.yml'), 'utf8');
check('CI runs it on every pull request, on Windows, both runs', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/minimized\.js --artifacts e2e-artifacts\r?$/m.test(yml));
check('no step may fail quietly, and it can only read', !/continue-on-error|secrets\./.test(yml) && /^permissions:\r?\n {2}contents: read\r?$/m.test(yml));

process.stdout.write(`\ne2e-minimized: ${passed} passed, ${failed} failed\n`);
if (failed || passed !== 12) process.exit(1);
