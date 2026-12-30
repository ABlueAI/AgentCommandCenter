'use strict';
// Run: node app/video-library-app-integration.test.js
//   (Linux: MAKO_E2E_POWERSHELL=<a PowerShell> xvfb-run -a node app/video-library-app-integration.test.js)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: Video Scout's Library in the running app (e2e/video-library.js says what is done, and what is
// not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems, powershell } = require('./e2e/video-library.js');

const noScreen = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
if (process.platform !== 'win32' && (noScreen || !powershell())) {
  process.stdout.write('video-library-app-integration: SKIPPED (off Windows it needs a display and MAKO_E2E_POWERSHELL). It runs on Windows CI.\n');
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
    ['run-folder', 'every read of the Library used this test\'s own folder'],
    ['called-empty', 'a folder with only unreadable runs is not called empty'],
    ['left-out-unsaid', 'the line above the list says how many runs are not shown, and where the reason is'],
    ['list', 'saved runs are listed newest first, with their titles and counts'],
    ['filters', 'search, the outcome filter and the sort change the list'],
    ['report-text', 'a report opens letter for letter, as text only'],
    ['copy', 'Copy puts the whole report on the clipboard'],
    ['no-report-unsaid', 'a failed run and a missing report file each say so'],
    ['ask-without-key', 'Ask without a Gemini key says so and asks nothing'],
    ['reader-cut-off', 'the report keeps some lines, and the wheel reaches what is under it'],
    ['reader-place', 'its buttons stay in view while it scrolls, and the next run opens at its top'],
    ['logs-unnamed', 'Logs names the two runs that are not shown'],
    ['limit-unsaid', 'a folder limit that was reached is said above the list'],
    ['many', 'with 300 more runs all are listed, and the last one opens'],
    ['page-error', 'no uncaught error in the page'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = P.ok ? problems(P.S) : null;
  assert(JSON.stringify(noticed) === JSON.stringify(['called-empty', 'left-out-unsaid', 'reader-cut-off']),
    'planted: runs left out without a word and a reader that cuts off are noticed, and nothing else is', noticed);

  process.stdout.write(`\nvideo-library-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
