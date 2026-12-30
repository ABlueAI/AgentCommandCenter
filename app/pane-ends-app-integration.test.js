'use strict';
// Run: node app/pane-ends-app-integration.test.js   (npm test runs it; Linux: under xvfb-run -a)
//
// Issue #1256: when Mako closes with panes open, every pane's end must reach Mako before its process goes
// (pane-ends.js). An end that arrives while Electron shuts down makes the terminal library abort Mako.
// That abort is a matter of luck, so it is not what this test waits for: it counts, in the running app at
// Electron's last event ("quit"), the panes opened and the ends that had arrived. Three runs, each with
// four + Shell panes: Exit (app.quit()), the window's own ✕, and a planted one with the wait taken out,
// where ends must be missing.

const fs = require('fs');
const path = require('path');
const { runScenario } = require('./e2e/cut-checks.js');

const PANES = 4;
const isWindows = process.platform === 'win32';

if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  process.stdout.write('pane-ends-app-integration: SKIPPED (Linux with no display; run it under xvfb-run -a). It runs on Windows CI.\n');
  process.exit(0);
}

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}\n`); failed++; }
}

async function until(pred, ms) {
  const end = Date.now() + ms;
  let v;
  while (!(v = await pred()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return v;
}

/** One run; returns { opened, ended, exit, ms } or null when it broke. how: 'quit', 'window' or 'planted'. */
async function run(how) {
  let seen = null;
  const r = await runScenario({
    id: `pane-ends-${how}`, steps: [], rows: ['S74'], title: `closing Mako with ${PANES} panes open: ${how}`,
    async run(ctx) {
      if (!isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'), '#!/bin/sh\nPS1="PS > " exec /bin/sh -i\n', { mode: 0o755 });
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
      const file = path.join(ctx.paths.root, 'ends.json');
      const m = await ctx.launch();
      await m.app.evaluate(({ app }, o) => {
        const lib = process.mainModule.require(o.lib); // main.js calls its spawn by name, each time
        const real = lib.spawn;
        const count = { opened: 0, ended: 0 };
        lib.spawn = (...args) => { const p = real(...args); count.opened += 1; p.onExit(() => { count.ended += 1; }); return p; };
        app.on('quit', () => process.mainModule.require('fs').writeFileSync(o.file, JSON.stringify(count)));
        // main.js registers the wait last, so it is the last listener.
        if (o.planted) app.removeListener('will-quit', app.listeners('will-quit').pop());
      }, { file, lib: require.resolve('@lydell/node-pty'), planted: how === 'planted' });
      await m.page.click('.tab[data-tab="terminals"]');
      for (let n = 1; n <= PANES; n += 1) {
        await m.page.click('#newTermShell');
        // Each pane shows its prompt before the next one opens: all of them really run.
        const up = await until(() => m.page.evaluate((want) => [...terms.values()].filter((t) => {
          const b = t && t.term && t.term.buffer && t.term.buffer.active;
          for (let i = 0; b && i < b.length; i += 1) { const l = b.getLine(i); if (l && /^PS .*>/.test(l.translateToString(true))) return true; }
          return false;
        }).length === want, n), 45000);
        if (!up) throw new Error(`+ Shell pane ${n} showed no prompt`);
      }
      const proc = m.app.process();
      const t0 = Date.now();
      // The answer can be lost with the window: that Mako really closed is checked below.
      m.app.evaluate(({ app, BrowserWindow }, byWindow) => { setImmediate(() => (byWindow ? BrowserWindow.getAllWindows()[0].close() : app.quit())); }, how === 'window').catch(() => {});
      const gone = await until(() => proc.exitCode !== null || proc.signalCode !== null, 20000);
      const ms = Date.now() - t0;
      await m.close().catch((e) => { if (!gone) throw e; });
      if (!gone) throw new Error('Mako did not close by itself within 20 seconds');
      if (!fs.existsSync(file)) throw new Error('Electron\'s last event never came');
      seen = { ...JSON.parse(fs.readFileSync(file, 'utf8')), exit: `exit code ${proc.exitCode}, signal ${proc.signalCode}`, clean: proc.exitCode === 0, ms, late: m.mainOut.includes("didn't report their end") };
    },
  }, { artifactsDir: null, keep: false });
  // The planted run may abort: that is the fault itself. Its exit is printed, never judged.
  const bad = r.checks.filter((c) => !c.ok);
  assert(seen && !r.error && !r.skipped && !bad.length, `${how}: the run went through`, r.error || r.skipped || bad);
  if (seen) process.stdout.write(`    ${how}: ${seen.ended} of ${seen.opened} ends had arrived; ${seen.exit}; closed in ${seen.ms} ms\n`);
  return seen;
}

(async () => {
  for (const how of ['quit', 'window']) {
    const s = await run(how);
    if (!s) continue;
    assert(s.opened === PANES && s.ended === PANES, `${how}: every pane's end arrived before Mako's process went`, s);
    assert(s.clean && !s.late, `${how}: Mako ended without a crash and without giving up on a pane`, s);
  }
  const p = await run('planted');
  if (p) assert(p.opened === PANES && p.ended < PANES, 'planted: without the wait, ends are missing', p);
  process.stdout.write(`\npane-ends-app-integration: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
