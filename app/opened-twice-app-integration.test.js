'use strict';
// Run: node app/opened-twice-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: Mako opened twice on one profile, in the running app (e2e/opened-twice.js says what is done,
// and what is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems } = require('./e2e/opened-twice.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('opened-twice-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
  return S;
}

async function main() {
  const S = await run(false);
  const found = problems(S);
  for (const [name, label] of [
    ['second-says-nothing', 'the second window says on screen that Mako is already open, how far Pause all reaches, and what to do'],
    ['first-says-something', 'the first window says nothing'],
    ['offer-never-answered', 'the second one asked what it may resume'],
    ['first-session-ended-on-record', 'the first one\'s running session stays open on record'],
    ['running-session-offered', 'the second one doesn\'t offer to resume a session that is still running'],
    ['a-setting-was-lost', 'a setting changed in each window: both are kept'],
    ['pause-reach', 'Pause all in the first holds the first only, as the notice says'],
    ['first-session-ended-when-second-closed', 'closing the second leaves the first one\'s session open on record'],
    ['typing-lost', 'the first one\'s agent still gets what is typed, once'],
    ['resume-lost', 'after both are closed, the next Mako offers the first one\'s pane for Resume, and shows no notice'],
    ['page-error', 'no uncaught error in either page'],
  ]) assert(!found.includes(name), label, S);

  const P = await run(true);
  const noticed = problems(P);
  assert(JSON.stringify(noticed) === JSON.stringify(['second-says-nothing', 'first-session-ended-on-record']),
    'planted: a second Mako that ends the first one\'s session and says nothing is noticed, and nothing else is', noticed);

  process.stdout.write(`\nopened-twice-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
