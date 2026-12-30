'use strict';
// Run: node app/quit-leaves-nothing-app-integration.test.js   (Linux: under xvfb-run -a)
// MAKO_E2E_ARTIFACTS=<dir> keeps pictures, for a run by hand; CI keeps only the text.
//
// S74: closing a pane, or Mako, ends every program its agents started (S06), in the running app
// (e2e/quit-leaves-nothing.js). process-tree.test.js ends one real tree with the same code, outside Mako.
//
// Not covered: a real Claude Code's own background programs, Mako killed or crashed, and Windows shutting down.

const { runScenario } = require('./e2e/cut-checks.js');
const { scenario, judge, isWindows } = require('./e2e/quit-leaves-nothing.js');

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('quit-leaves-nothing-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); failed++; }
}

async function run(how, planted) {
  const S = {};
  const r = await runScenario(scenario(S, how, planted), { artifactsDir: process.env.MAKO_E2E_ARTIFACTS || null, keep: false });
  const name = planted ? 'planted' : how;
  assert(!r.error && !r.skipped && r.checks.length > 0 && r.checks.every((c) => c.ok), `${name}: the run went through`, r.error || r.skipped || r.checks.filter((c) => !c.ok));
  if (r.error) return null;
  assert(S.found.length === 0 && S.shells.every((n) => n >= 1), `${name}: every program was seen running first, each under its pane's shell`, { missing: S.found, shells: S.shells });
  assert(S.stopped.length === 0, `${name}: closing one pane stops nothing of the others`, S.stopped);
  assert(S.ended === true && S.clean === true, `${name}: Mako itself ended, and without a crash`, S.exit);
  process.stdout.write(`    not judged here, still running after the pane's ✕: ${S.pane.others.join(', ') || 'none'}; after the end: ${S.quit.others.join(', ') || 'none'}\n`);
  for (const l of S.log) process.stdout.write(`    ${l}\n`);
  return S;
}

async function main() {
  const rows = [{ pid: 1, name: 'node.exe' }, { pid: 2, name: 'svchost.exe' }, { pid: 3, name: 'node.exe' }];
  const j = judge([{ kind: 'server', pid: 1, name: 'node.exe' }, { kind: 'child', pid: 2, name: 'node.exe' }, { kind: 'orphan', pid: 3, name: 'node.exe' }], rows, ['server', 'child']);
  assert(j.left.join() === 'server node.exe 1' && j.others.join() === 'orphan node.exe 3', 'a program that lives on is told, a freed ID given to another program is not', j);

  for (const how of ['window', 'quit']) {
    const S = await run(how, false);
    if (!S) continue;
    assert(S.pane.left.length === 0, `${how}: after a pane's ✕ none of its programs judged here is left`, S.pane.left);
    assert(S.quit.left.length === 0, `${how}: after Mako's end none of the programs judged here is left (${S.counted} looked at)`, S.quit.left);
  }
  if (isWindows) {
    const S = await run('quit', true);
    const same = (a, b) => a.length > 0 && a.slice().sort().join() === b.slice().sort().join();
    if (S) assert(same(S.pane.left, S.cutLoose.pane) && same(S.quit.left, S.cutLoose.quit), 'planted: without either way to end them exactly the servers and orphans live on, both times', { pane: S.pane.left, quit: S.quit.left, cutLoose: S.cutLoose });
  }
  process.stdout.write(`\nquit-leaves-nothing-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
