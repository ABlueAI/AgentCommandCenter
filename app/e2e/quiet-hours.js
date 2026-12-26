'use strict';
// Run: node app/e2e/quiet-hours.js [--artifacts <dir>] [--keep]
//
// Worker D's item 3b, "Quiet hours can't be switched on": the switch was drawn in the top bar but
// never turned on (renderer/app.js turned on only Pause all). The real Mako, started as the dev copy
// in a fresh `mako-e2e-*` profile through cut-checks.js's harness (isolated-profile.js, no real
// GitHub), with one made-up repository:
//   1. once Mako has started, the top bar's Quiet hours switch is on (not disabled);
//   2. a real mouse click on it turns quiet hours on: the switch shows pressed, the banner says
//      "Quiet hours since ...", and settings.json holds uiQuietSince;
//   3. after a restart quiet hours are still on, with the same start time;
//   4. a real click on the banner's End now turns them off, and settings.json holds null.
// With --artifacts it takes one picture with quiet hours on (quiet-hours-on.png). Every check fails
// the run visibly; nothing is skipped. What it doesn't cover: a real Windows pop-up held and shown
// after (main's side is covered by app/pane-status/pane-status-notifications.test.js), and read aloud
// while quiet (it never reads the quiet state: app/quiet-hours-switch.test.js).
// It is its own file, not a step of cut-check-scenarios.js, because several open PRs change that one.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const STEP_MS = 20000;
const BANNER_RE = /^Quiet hours since .+\. Agents keep working\.End now$/;

const SCENARIO = {
  id: 'quiet-hours-switch',
  steps: [],
  title: 'Quiet hours: turned on by a real click, kept after a restart, ended by End now',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    const stored = () => { try { return ctx.readSettings().uiQuietSince; } catch (e) { return `unreadable: ${e.message}`; } };
    const repo = ctx.repo('alpha');
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });

    const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });
    const enabled = await m.waitFor(() => { const b = document.getElementById('makoQuiet'); return !!b && b.disabled === false; }, null, 'the Quiet hours switch turned on', STEP_MS).then(() => true, () => false);
    ctx.check('1: once Mako has started, the Quiet hours switch can be clicked', enabled);
    if (!enabled) { await m.close(); return; }
    ctx.check('1: quiet hours start off', await m.page.evaluate(() => document.getElementById('makoQuiet').getAttribute('aria-pressed') === 'false' && document.getElementById('makoQuietBanner').hidden === true));

    await m.page.click('#makoQuiet');
    const on = await m.waitFor(() => document.getElementById('makoQuiet').getAttribute('aria-pressed') === 'true' && document.getElementById('makoQuietBanner').hidden === false, null, 'quiet hours on', STEP_MS).then(() => true, () => false);
    ctx.check('2: a real click turns quiet hours on (the switch is pressed and the banner shows)', on);
    const text = await m.page.evaluate(() => document.getElementById('makoQuietBanner').textContent);
    ctx.check('2: the banner says since when, that agents keep working, and offers End now', BANNER_RE.test(text), text);
    const savedAt = await new Promise((resolve) => {
      const end = Date.now() + STEP_MS;
      const tick = () => { const v = stored(); if ((typeof v === 'string' && !v.startsWith('unreadable')) || Date.now() > end) resolve(v); else setTimeout(tick, 200); };
      tick();
    });
    ctx.check('2: settings.json holds the time quiet hours started', typeof savedAt === 'string' && !Number.isNaN(Date.parse(savedAt)), String(savedAt));
    await shot(m, 'quiet-hours-on.png');
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();

    const m2 = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });
    const kept = await m2.waitFor(() => document.getElementById('makoQuiet') && document.getElementById('makoQuiet').getAttribute('aria-pressed') === 'true' && document.getElementById('makoQuietBanner').hidden === false, null, 'quiet hours after a restart', STEP_MS).then(() => true, () => false);
    ctx.check('3: after a restart quiet hours are still on, with the banner', kept);
    const after = await new Promise((resolve) => {
      const end = Date.now() + STEP_MS;
      const tick = () => { const v = stored(); if (v === savedAt || Date.now() > end) resolve(v); else setTimeout(tick, 200); };
      tick();
    });
    ctx.check('3: with the same start time', after === savedAt, `${after} vs ${savedAt}`);
    const clickable = await m2.waitFor(() => document.getElementById('makoQuiet').disabled === false, null, 'the switch after a restart', STEP_MS).then(() => true, () => false);
    ctx.check('3: the switch can still be clicked after the restart', clickable);

    await m2.page.click('#makoQuietEnd');
    const off = await m2.waitFor(() => document.getElementById('makoQuiet').getAttribute('aria-pressed') === 'false' && document.getElementById('makoQuietBanner').hidden === true, null, 'quiet hours off', STEP_MS).then(() => true, () => false);
    ctx.check('4: a real click on End now turns quiet hours off', off);
    const cleared = await new Promise((resolve) => {
      const end = Date.now() + STEP_MS;
      const tick = () => { const v = stored(); if (v === null || Date.now() > end) resolve(v); else setTimeout(tick, 200); };
      tick();
    });
    ctx.check('4: settings.json holds null for quiet hours', cleared === null, String(cleared));
    ctx.check('no uncaught error in the page after the restart', m2.pageErrors.length === 0, m2.pageErrors.join(' | '));
    await m2.close();
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`quiet-hours: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const result = await runScenario(SCENARIO, opts);
  const v = verdict([result], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nquiet hours: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`quiet-hours crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, BANNER_RE };
