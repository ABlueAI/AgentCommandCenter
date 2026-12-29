'use strict';
// Run: node app/e2e-long-output.test.js
//
// S74: the parts of app/e2e/long-output.js that need no window: how growth is judged, that a number
// that can't be read is never "no growth", how the planted run is judged, and that CI runs it.

const fs = require('fs');
const path = require('path');
const { SCENARIOS, PLANTED, LIMITS, kept, grown, plantedProblem } = require('./e2e/long-output.js');

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed++; process.stdout.write(`  ✓ ${label}\n`); }
  else { failed++; process.stdout.write(`  x ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); }
}

const MB = 1024 * 1024;
const raw = () => ({ heap: { usedSize: 10 * MB, backingStorageSize: 20 * MB }, main: { heapUsed: 15 * MB, external: 3 * MB }, dom: { nodes: 2500, jsEventListeners: 300 } });
const base = kept(raw());
check('memory is the heap and the buffers beside it', base.windowMB === 30 && base.mainMB === 18 && base.nodes === 2500 && base.listeners === 300, base);
for (const [part, key, name] of [['heap', 'backingStorageSize', 'windowMB'], ['main', 'external', 'mainMB'], ['dom', 'nodes', 'nodes'], ['dom', 'jsEventListeners', 'listeners']]) {
  const r = raw();
  delete r[part][key];
  let said = '';
  try { kept(r); } catch (e) { said = e.message; }
  check(`a missing ${name} is an error, never "no growth"`, said === `Mako's ${name} could not be measured`, said);
}

const plus = (key, n) => Object.assign({}, base, { [key]: base[key] + n });
for (const key of Object.keys(LIMITS)) {
  check(`${key} may grow by its limit`, grown(base, plus(key, LIMITS[key]), Object.keys(LIMITS)) === null);
  const said = grown(base, plus(key, LIMITS[key] + 1), Object.keys(LIMITS));
  check(`and by no more, with the numbers said`, !!said && said.startsWith(`${key} `) && said.includes(`limit +${LIMITS[key]}`), said);
}
check('less than before is not growth', grown(base, plus('windowMB', -20), ['windowMB']) === null);

check('the planted run is right when exactly the named checks fail', plantedProblem(PLANTED.slice().reverse(), PLANTED) === null);
check('a planted leak nobody noticed is named', plantedProblem(PLANTED.slice(1), PLANTED) === `not noticed: ${PLANTED[0]}`);
check('a check that failed though nothing was planted for it is named', plantedProblem([...PLANTED, 'typed'], PLANTED) === 'also failed: typed');
check('there is one real run and one planted run', SCENARIOS.map((s) => s.id).join() === 'long-output,long-output-planted');

const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'long-output.yml'), 'utf8');
check('CI runs it on every pull request, on Windows, both runs', /^ {2}pull_request:/m.test(yml) && /runs-on: windows-latest/.test(yml) && /run: node e2e\/long-output\.js --artifacts e2e-artifacts\r?$/m.test(yml));
check('and no step may fail quietly', !/continue-on-error/.test(yml));

process.stdout.write(`\ne2e-long-output: ${passed} passed, ${failed} failed\n`);
if (failed || passed !== 20) process.exit(1);
