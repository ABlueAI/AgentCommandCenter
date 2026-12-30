'use strict';
// Run: node app/e2e-brain-tab-zoom.test.js
// S81: the e2e script that folds, fans out and finds nine real panes (app/e2e/brain-tab-zoom.js) is
// well formed, opens enough panes to fold the stage, and is run by brain-tab.js in CI's step. The
// scenario itself starts Electron, so it runs in CI's e2e job.

const fs = require('fs');
const path = require('path');
const Z = require('./e2e/brain-tab-zoom.js');
const stage = require('./renderer/brain-stage.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
const src = read('e2e', 'brain-tab-zoom.js');
const runner = read('e2e', 'brain-tab.js');

process.stdout.write('\nthe zoom scenario\n');
assert(Z.SCENARIO.id === 'brain-tab-zoom' && typeof Z.SCENARIO.run === 'function', 'the scenario is defined');
assert(/for \(const s of \[SCENARIO, buttons\.SCENARIO, zoom\.SCENARIO, actions\.SCENARIO\]\) results\.push\(await runScenario\(s, opts\)\);/.test(runner)
  && /const zoom = require\('\.\/brain-tab-zoom\.js'\);/.test(runner), 'brain-tab.js, which CI runs, runs it too');
assert(!/skipReason|\.skip\b/.test(src), 'it never skips itself');
const sum = Object.values(Z.PANES).reduce((a, b) => a + b, 0);
assert(sum === Z.TOTAL && Z.TOTAL === stage.MAX_NODES + 1, 'it opens one pane more than the stage shows one by one, so closing one unfolds it');
assert(Object.values(Z.PANES).every((n) => n > 1 && n < stage.MAX_NODES), 'each repo has several tasks, and fewer than the limit');
assert(/^[a-z0-9]+$/.test(Z.FIND_WORD) && !Object.keys(Z.PANES).some((r) => Z.FIND_WORD.includes(r)), 'the word it looks for is in no repo\'s name');

process.stdout.write(`\ne2e-brain-tab-zoom: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
