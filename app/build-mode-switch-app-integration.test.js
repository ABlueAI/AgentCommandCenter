'use strict';
// Run: node app/build-mode-switch-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: the build mode switch in the running app (e2e/build-mode-switch.js says what is done, and what
// is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems } = require('./e2e/build-mode-switch.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('build-mode-switch-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
    ['not-steady-first', 'a project never set shows Steady, and Steady asks for no end date'],
    ['bad-date-taken', 'Full tilt without an end date, or with one in the past, is refused on screen and nothing is written'],
    ['full-tilt-not-shown', 'the button shows Full tilt, its end day and its lanes'],
    ['enter-does-nothing', 'Enter in the date saves'],
    ['enter-on-calendar-saves', 'Enter on the date\'s calendar icon saves nothing'],
    ['held-enter', 'Enter held down saves once and leaves the dialog closed'],
    ['enter-on-list-saves', 'Enter in the list of modes saves nothing'],
    ['esc-changes', 'Esc closes the dialog and changes nothing'],
    ['mode-shared', 'a second project keeps its own mode'],
    ['odd-name-refused', 'a project with an accent, & and brackets in its name can have a mode'],
    ['reader-differs', 'the reader Mako main uses gives the same three modes'],
    ['lost-at-restart', 'each project shows its mode after a restart'],
    ['end-not-kept', 'the end day passes while Mako is open: Steady, with the reason'],
    ['damage-hidden', 'a damaged file shows Steady with a notice'],
    ['damaged-file-overwritten', 'Save refuses to write over the damaged file, and says so'],
    ['end-missed-while-closed', 'the end day passed while Mako was closed: Steady at the start, with the reason'],
    ['page-error', 'no uncaught error in the page'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = P.ok ? problems(P.S) : null;
  assert(JSON.stringify(noticed) === JSON.stringify(['mode-shared', 'lost-at-restart', 'end-not-kept', 'damage-hidden', 'end-missed-while-closed']),
    'planted: a Mako with one mode for every project that never ends is noticed, and nothing else is', noticed);

  process.stdout.write(`\nbuild-mode-switch-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
