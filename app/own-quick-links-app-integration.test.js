'use strict';
// Run: node app/own-quick-links-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: Blue's own Quick Links in the running app (e2e/own-quick-links.js says what is done, and what is
// not covered).

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, problems } = require('./e2e/own-quick-links.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('own-quick-links-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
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
  return { S, ok: !r.error && !r.skipped };
}

async function main() {
  const { S, ok } = await run(false);
  const found = ok ? problems(S) : [];
  const judged = [];
  if (ok) for (const [name, label] of [
    ['no-first-links', 'a first start shows the two links it saved'],
    ['cursor-not-in-new-link', '+ Add link puts the cursor in the new link'],
    ['typed-link-not-saved', 'a name, Tab, an address and Enter add the link, letter for letter'],
    ['refusal-not-said', 'a refused address is said on screen, with the link\'s place and name'],
    ['refused-link-written-or-lost', 'a refused link is not written, and what was typed stays'],
    ['cancel-keeps-changes', 'Cancel changes nothing'],
    ['edit-not-saved', 'a new name, a new address and a removed link hold'],
    ['cursor-lost-after-remove', 'Remove leaves the cursor on the next Remove button'],
    ['more-than-12', 'at 12 links + Add link is greyed out'],
    ['held-enter', 'Enter held down saves once and leaves the editor closed'],
    ['wrong-address-opened', 'each link opens its own address once, outside Mako'],
    ['lost-at-restart', 'the links are the same after a restart'],
    ['bad-address-on-disk', 'an address made bad in the file opens nothing, and the message says which'],
    ['damage-hidden', 'a damaged file is said on screen and left as it is'],
    ['cursor-lost-after-save', 'after Enter and Cancel the cursor is on Manage, after a refusal in the refused address'],
    ['page-error', 'no uncaught error in the page'],
    ['main-error', 'no [main error] line in Logs'],
  ]) { judged.push(name); assert(!found.includes(name), label, S); }
  assert(found.every((n) => judged.includes(n)), 'every problem has a line above', found);

  const P = await run(true);
  const noticed = P.ok ? problems(P.S) : null;
  assert(JSON.stringify(noticed) === JSON.stringify(['typed-link-not-saved', 'refusal-not-said', 'refused-link-written-or-lost',
    'edit-not-saved', 'wrong-address-opened', 'lost-at-restart', 'bad-address-on-disk', 'cursor-lost-after-save']),
  'planted: links that all open the first address and a Save that keeps the old list are noticed, and nothing else is', noticed);

  process.stdout.write(`\nown-quick-links-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
