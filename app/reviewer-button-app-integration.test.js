'use strict';
// Run: node app/reviewer-button-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: the Review button on an agent's card, in the running app (e2e/reviewer-button.js says what is
// done, and what is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems } = require('./e2e/reviewer-button.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('reviewer-button-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); failed++; }
}
async function run(planted) {
  const S = {};
  const r = await runScenario(scenario(S, planted), { artifactsDir: process.env.MAKO_E2E_ARTIFACTS || null, keep: false });
  assert(!r.error && !r.skipped && r.checks.length > 0 && r.checks.every((c) => c.ok), `${planted ? 'planted' : 'real'}: the run went through`,
    r.error || r.skipped || r.checks.filter((c) => !c.ok));
  return { S, ok: !r.error };
}

async function main() {
  const { S, ok } = await run(false);
  const found = ok ? problems(S) : [];
  const judged = [];
  if (ok) for (const [name, label] of [
    ['reviewer-not-started', 'Review starts a Reviewer in that agent\'s folder'],
    ['own-work-missing', 'the change set holds the agent\'s commit and its unsaved edit'],
    ['others-work-as-undone', 'work that went into main after the agent started is not shown as removed by it'],
    ['others-work-as-own', 'work the agent took in from a main this PC hasn\'t pulled is not shown as its own'],
    ['opening-line', 'the opening line names the change set, its number of files and its tag'],
    ['not-the-reviewer', 'the pane runs the reviewer role'],
    ['unknown-file-unsaid', 'a file Git doesn\'t know is named on screen, and no Reviewer starts'],
    ['nothing-to-review', 'an agent that changed nothing: the Reviewer is told so'],
    ['page-error', 'no uncaught error in the page'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = P.ok ? problems(P.S) : null;
  assert(JSON.stringify(noticed) === JSON.stringify(['others-work-as-undone', 'others-work-as-own']),
    'planted: a change set made against main\'s tip is noticed, and nothing else is', noticed);

  process.stdout.write(`\nreviewer-button-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
