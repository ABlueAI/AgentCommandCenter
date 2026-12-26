'use strict';
// Run: node app/brain-map-app.test.js
//
// S98: the brain map in the real Mako. Starts app/e2e/brain-map.js's five parts, each a real Mako
// (main, preload and page) with its own profile and made-up projects, and fails when any check in any
// of them fails. What they check is listed in that file. Set MAKO_SHOT_DIR to a folder to get its
// pictures.

const { spawn, execFileSync } = require('child_process');
const path = require('path');

const LIMIT_MS = 280000;
// Each draws in software. On GitHub's Windows machine, two at once left one of them drawing nothing
// for 30 seconds (CI of 8e02701), so there they take turns.
const AT_ONCE = process.platform === 'win32' ? 1 : 2;
const { taskkillArgs } = require('./process-tree.js');
const PARTS = Object.keys(require('./e2e/brain-map.js').PARTS);

// The part and the Mako it started: on Windows, ending the part alone would leave Mako running.
function stop(child) {
  if (process.platform === 'win32') {
    try { execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), taskkillArgs([child.pid]), { stdio: 'ignore', windowsHide: true, timeout: 20000 }); return; }
    catch (e) { process.stderr.write(`  taskkill failed (${e.message}); ending the part alone\n`); }
  }
  child.kill();
}

function runPart(name) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const args = [path.join(__dirname, 'e2e', 'brain-map.js'), '--only', name];
    if (process.env.MAKO_SHOT_DIR) args.push('--artifacts', process.env.MAKO_SHOT_DIR);
    const child = spawn(process.execPath, args, { cwd: __dirname, windowsHide: true });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { out += `\n  x ${name}: stopped after ${LIMIT_MS / 1000} s\n`; stop(child); }, LIMIT_MS);
    child.on('error', (e) => { out += `\n  x ${name}: did not start (${e.message})\n`; });
    child.on('close', (code) => { clearTimeout(timer); resolve({ name, code, out, secs: Math.round((Date.now() - t0) / 1000) }); });
  });
}

(async () => {
  const started = Date.now();
  const results = [], left = [...PARTS];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (left.length) results.push(await runPart(left.shift())); }));
  let passed = 0, failed = 0;
  for (const r of results) {
    process.stdout.write(`${r.out.trimEnd()}\n`);
    const checks = (r.out.match(/^ {4}✓ /gm) || []).length;
    // A part that says nothing, or stops early, is a failure too, never a pass with no checks.
    process.stdout.write(`  (${r.name}: ${checks} checks in ${r.secs} s)\n\n`);
    if (r.code === 0 && checks >= 8 && /^brain map: PASS/m.test(r.out)) passed += checks;
    else { passed += checks; failed++; process.stderr.write(`  ✗ FAIL: ${r.name} (exit ${r.code}, ${checks} checks passed)\n`); }
  }
  process.stdout.write(`  (all ${PARTS.length} parts: ${Math.round((Date.now() - started) / 1000)} s)\n`);
  process.stdout.write(`\nbrain-map-app: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
