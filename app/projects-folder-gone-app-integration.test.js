'use strict';
// Run: node app/projects-folder-gone-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: the projects folder is not there, in the running app (e2e/projects-folder-gone.js says what is
// done, and what is not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems } = require('./e2e/projects-folder-gone.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('projects-folder-gone-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
    ['says-nothing', 'a line on every tab names the folder that is not there'],
    ['choice-forgotten', 'the chosen project stays saved'],
    ['row-while-away', 'a pane to resume says its folder can\'t be found, and offers no Resume'],
    ['click-unanswered', 'Look again with the folder still away: the line stays and the click is answered'],
    ['line-stays', 'the folder is back: Look again takes the line away'],
    ['other-project-after', 'the chosen project and its agent show again'],
    ['resume-still-refused', 'the pane can be resumed, without a restart'],
    ['gone-while-open', 'the folder goes while Mako is open: the same line, the same choice kept'],
    ['moved-folder', 'Choose folder takes the place it was moved to, with the same project chosen'],
    ['moved-back', 'and the old place again'],
    ['resume-lost', 'Resume starts Claude in the agent\'s folder with that session'],
    ['page-error', 'no uncaught error in the page'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = P.ok ? problems(P.S) : null;
  assert(JSON.stringify(noticed) === JSON.stringify(['says-nothing', 'choice-forgotten', 'other-project-after']),
    'planted: a Mako that forgets the project and says nothing is noticed, and nothing else is', noticed);

  process.stdout.write(`\nprojects-folder-gone-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
