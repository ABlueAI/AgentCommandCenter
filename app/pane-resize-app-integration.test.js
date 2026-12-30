'use strict';
// Run: node app/pane-resize-app-integration.test.js   (Linux: under xvfb-run -a)
//
// S74: a terminal pane that gets higher and lower keeps every line of its text, in the running app
// (e2e/pane-resize.js). On Windows the planted runs, with the pane as Mako had it, must lose lines, or the
// check would prove nothing; elsewhere there is no such console layer and nothing to plant.
//
// Not covered: long lines that wrap anew when a pane changes width (these rows are short), a program that draws
// its whole screen itself, as Claude Code and Gemini do, and other versions of Windows than GitHub's.

const os = require('os');
const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, compare, RUNS } = require('./e2e/pane-resize.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('pane-resize-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}
const isWindows = process.platform === 'win32';

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const facts = (r) => (r ? JSON.stringify({ ...r, text: undefined }) : 'it did not run');
const grew = (r) => { const h = (r && r.heights) || []; return h.length === 4 && h[1] >= h[0] + 5 && h[2] <= h[1] - 5 && h[3] >= h[2] + 5; };
const whole = (r) => !!r && r.printed === 75 && r.missing.length === 0 && r.twice.length === 0 && r.inOrder === true;

async function main() {
  const c = compare([1, 2, 4, 4, 3], 5);
  assert(JSON.stringify(c) === JSON.stringify({ printed: 5, missing: [5], twice: [4], inOrder: false }), 'a lost row, a doubled one and a wrong order are each told');

  const S = {};
  const result = await runScenario(scenario(S), { artifactsDir: null, keep: false });
  assert(!result.error && !result.skipped && result.checks.length > 0 && result.checks.every((x) => x.ok), `the running app did every step (${result.error || result.checks.filter((x) => !x.ok).map((x) => `${x.label}: ${x.detail}`).join('; ') || 'no fault'})`);

  for (const [name, { planted, both }] of Object.entries(RUNS)) {
    const r = S[name];
    assert(grew(r), `${name}: the pane got higher, lower and higher again (${r && r.heights})`);
    if (both) assert(!!r && r.widths[1] >= r.widths[0] + 10 && r.widths[2] <= r.widths[1] - 10, `${name}: and wider, narrower and wider (${r && r.widths})`);
    if (planted && isWindows) {
      assert(!!r && JSON.stringify(r.setting) === '{}' && r.missing.length > 0, `${name}: without the setting it loses rows, and that is caught (${facts(r)})`);
      continue;
    }
    assert(whole(r), `${name}: every row is there once, in order (${facts(r)})`);
    if (r && !whole(r)) process.stderr.write(`${r.text.map((l, i) => `    ${String(i).padStart(3)}| ${l}`).join('\n')}\n`);
  }
  const want = isWindows ? { backend: 'conpty', buildNumber: Number(os.release().split('.')[2]) } : {};
  assert(!!S.program && JSON.stringify(S.program.setting) === JSON.stringify(want), `the pane is told this machine's build of Windows, and nothing elsewhere (${S.program && JSON.stringify(S.program.setting)})`);

  process.stdout.write(`\npane-resize-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`pane-resize-app-integration crashed: ${(e && e.stack) || e}\n`); process.exit(1); });
