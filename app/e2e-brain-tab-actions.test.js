'use strict';
// Run: node app/e2e-brain-tab-actions.test.js
// S18 and S81: the e2e script that clicks Interrupt, Open pane, Terminal and the shark's settings
// (app/e2e/brain-tab-actions.js) is well formed, brain-tab.js runs it in CI's step, and what it picks
// is something Mako offers and not already set. The scenario starts Electron, so it runs in CI's e2e job.

const fs = require('fs');
const path = require('path');
const A = require('./e2e/brain-tab-actions.js');
const nav = require('./renderer/shell-nav.js');
const stage = require('./renderer/brain-stage.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
const src = read('e2e', 'brain-tab-actions.js');
const runner = read('e2e', 'brain-tab.js');

process.stdout.write('\nthe actions scenario\n');
assert(A.SCENARIO.id === 'brain-tab-actions' && typeof A.SCENARIO.run === 'function', 'the scenario is defined');
assert(/for \(const s of \[[^\]]*actions\.SCENARIO\]\) results\.push\(await runScenario\(s, opts\)\);/.test(runner)
  && /const actions = require\('\.\/brain-tab-actions\.js'\);/.test(runner), 'brain-tab.js, which CI runs, runs it too');
assert(!/skipReason|\.skip\b/.test(src), 'it never skips itself');
const sent = stage.keysForAction('interrupt', { state: 'working' }, '');
assert(sent.ok === true && sent.keys === A.ESC, 'the key it expects is the one Interrupt sends');
assert(read('e2e', 'stubs', 'claude-stub.js').includes('claude stub: got key ${JSON.stringify(key)}') && A.GOT === 'claude stub: got key ', 'the stub echoes each key in the words the scenario looks for');
const look = nav.SHARK_LOOKS.find((l) => l.id === A.LOOK.id);
assert(!!look && look.hot === A.LOOK.hot && look.deep === A.LOOK.deep && look.core === A.LOOK.core, 'the look it picks is on the Settings page, with these colours');
assert(nav.SHARK_FRAME_RATES.some((r) => r.value === A.RATE) && A.RATE !== nav.DEFAULT_SHARK_FRAME_RATE && A.LOOK.id !== nav.DEFAULT_SHARK_LOOK, 'neither pick is the default, so a pick that did nothing shows');

process.stdout.write(`\ne2e-brain-tab-actions: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
