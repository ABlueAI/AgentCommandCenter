'use strict';
// Run: node app/e2e-crash-recovery.test.js
//
// S74: the parts of app/e2e/crash-recovery.js that need no window: which programs count as left over
// after the kill, how the planted run is judged, and that CI runs it.

const fs = require('fs');
const path = require('path');
const { SCENARIOS, PLANTED, leftOver, plantedProblem, processesUntil } = require('./e2e/crash-recovery.js');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

const before = [{ pid: 10, ppid: 1, name: 'electron.exe' }, { pid: 11, ppid: 10, name: 'powershell.exe' }, { pid: 12, ppid: 11, name: 'node.exe' }];
check('nothing is left when none of the programs is listed', leftOver(before, [{ pid: 5, ppid: 1, name: 'node.exe' }]).length === 0);
check('a program that lives on is left over, whoever its parent is now', leftOver(before, [{ pid: 12, ppid: 1, name: 'node.exe' }]).map((r) => r.pid).join() === '12');
check('a freed ID given to another program is not left over', leftOver(before, [{ pid: 11, ppid: 4, name: 'svchost.exe' }]).length === 0);

check('the planted run is right when exactly the named checks fail', plantedProblem(PLANTED.slice().reverse(), PLANTED) === null);
check('a planted fault nobody noticed is named', plantedProblem(PLANTED.slice(1), PLANTED) === `not noticed: ${PLANTED[0]}`);
check('a check that failed though nothing was planted for it is named', plantedProblem([...PLANTED, 'settings'], PLANTED) === 'also failed: settings');
check('there is one real run and one planted run', SCENARIOS.map((s) => s.id).join() === 'crash-recovery,crash-recovery-planted');

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'crash-recovery.yml'), 'utf8');
check('CI runs it on every pull request, on Windows, both runs', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/crash-recovery\.js --artifacts e2e-artifacts\r?$/m.test(yml));
check('and no step may fail quietly', !/continue-on-error/.test(yml));

async function listing() {
  const real = await processesUntil(() => true, 20000);
  check('the real process list holds this program', !!real.rows && real.rows.some((r) => r.pid === process.pid), real.error);
  let n = 0;
  const second = await processesUntil(() => true, 5000, () => { n++; if (n === 1) throw new Error('listing broke'); return before; });
  check('a listing that fails once is tried again', n === 2 && second.rows === before && second.error === null, second);
  const never = await processesUntil(() => true, 1, () => { throw new Error('listing broke'); });
  check('a list that is never read says so, and is never an empty list', never.rows === null && never.error === 'listing broke', never);
}

listing().then(() => {
  process.stdout.write(`\ne2e-crash-recovery: ${passed} passed, ${failed} failed\n`);
  if (failed || passed !== 12) process.exit(1);
}, (e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
