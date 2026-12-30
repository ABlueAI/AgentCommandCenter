'use strict';
// Used by app/damaged-files-app-integration.test.js (part of `npm test`).
//
// S74: Mako's own saved files after a power cut or a failing disk. The real Mako (the dev copy in a
// fresh `mako-e2e-*` profile, cut-checks.js's harness, the stub `claude`) runs once with a Claude pane,
// is closed, and then finds settings.json and session-memory.json zero-filled and agent-records.json cut
// short. Blue's way back is by clicks in the window:
//   1. the window says its settings can't be read; "Start with fresh settings" makes it start;
//   2. a line each for the sessions and the agent names; "Start a new list" puts each right;
//   3. every damaged file is kept, byte for byte, under another name;
//   4. a Claude pane opened then is recorded, and after a restart it is offered for Resume and no line
//      is left.
// The second run presses Later (nothing changes, and the next start says it again), and then, planted,
// a button that sets nothing aside, which the checks must notice.
//
// Off Windows a stand-in for PowerShell starts the panes. Not covered: a file another program holds open
// (app/damaged-files.test.js checks that it is never renamed), a real power cut.

const fs = require('fs');
const path = require('path');

const STEP_MS = 20000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(150);
  return v;
}

/** S collects what happened; the test file judges it. */
function scenario(S, planted) {
  return {
    id: planted ? 'damaged-files-planted' : 'damaged-files',
    steps: [],
    rows: ['S74'],
    title: planted ? 'Later, and planted: a button that sets nothing aside' : "Mako's own saved files damaged, and put right by clicks",
    async run(ctx) {
      const calls = ctx.installClaudeStub();
      if (!ctx.isWindows) {
        fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
          '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
      }
      const repo = ctx.repo('alpha');
      ctx.agentWorktree(repo, 'one');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const at = (name) => path.join(ctx.userData(), name);
      const lines = (m) => m.page.$$eval('.damaged-file', (ns) => ns.filter((n) => n.offsetParent).map((n) => n.querySelector('span').textContent));
      const lineOf = (m, name) => m.page.locator('.damaged-file', { hasText: name });
      const shot = async (m, name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      // Opens the agent's Claude pane from its card and returns the session id the stub was given.
      const openPane = async (m) => {
        const n = calls().length;
        await m.page.click('.tab[data-tab="agents"]');
        const clicked = await until(() => m.page.evaluate(() => {
          const b = document.querySelector('#agentGrid .card [data-act="claude"]');
          if (!b || b.disabled) return false;
          b.click();
          return true;
        }));
        if (!clicked || !await until(() => calls().length > n)) throw new Error('the agent\'s Claude pane did not start');
        const { argv } = calls()[n];
        return argv[argv.indexOf('--session-id') + 1];
      };
      const recorded = (id) => {
        try { return ctx.readJson(at('session-memory.json')).records.some((r) => r.sessionId === id); } catch { return false; }
      };
      const damage = (name, bytes) => { fs.writeFileSync(at(name), bytes); return bytes; };
      const zeros = (name) => damage(name, Buffer.alloc(fs.statSync(at(name)).size));

      let m = await ctx.launch();
      const first = await openPane(m);
      S.healthy = { recorded: !!await until(() => recorded(first)), lines: await lines(m) };
      await m.close();

      if (planted) {
        const bytes = zeros('session-memory.json');
        const same = () => fs.readFileSync(at('session-memory.json')).equals(bytes);
        m = await ctx.launch();
        await until(async () => (await lines(m)).length > 0);
        await lineOf(m, 'session-memory.json').getByRole('button', { name: 'Later' }).click();
        S.later = { lines: await lines(m), untouched: same() };
        await m.close();
        m = await ctx.launch();
        await until(async () => (await lines(m)).length > 0);
        S.again = await lines(m);
        await m.page.evaluate(() => { window.setDamagedAside = async () => true; });
        await lineOf(m, 'session-memory.json').getByRole('button', { name: 'Start a new list' }).click();
        const id = await openPane(m);
        await sleep(2000);
        S.planted = { recorded: recorded(id), stillDamaged: same() };
        await m.close();
        ctx.check('the steps ran to their end', true);
        return;
      }

      const was = {
        'settings.json': zeros('settings.json'),
        'session-memory.json': zeros('session-memory.json'),
        'agent-records.json': damage('agent-records.json', Buffer.from('{\n  "version": 1,\n  "records": [\n    {\n      "id": "on')),
      };
      m = await ctx.launch({
        beforeBoot: async (early) => {
          await early.page.waitForSelector('.damaged-file', { timeout: STEP_MS });
          S.settingsLines = await lines(early);
          await shot(early, '1-settings');
          await early.page.getByRole('button', { name: 'Start with fresh settings' }).click();
        },
      });
      await until(async () => (await lines(m)).length >= 2);
      S.lines = await lines(m);
      S.view = await m.page.evaluate(() => document.querySelector('.tab.active').dataset.tab);
      await shot(m, '2-lists');
      for (const name of ['session-memory.json', 'agent-records.json']) {
        await lineOf(m, name).getByRole('button', { name: 'Start a new list' }).click();
        await until(async () => await lineOf(m, name).count() === 0);
      }
      S.done = await lines(m);
      for (let n = await m.page.locator('.damaged-file').count(); n > 0; n -= 1) await m.page.locator('.damaged-file button').first().click();
      S.left = await lines(m);
      S.kept = Object.keys(was).map((name) => {
        const copies = fs.readdirSync(ctx.userData()).filter((f) => f.startsWith(`${name}.damaged-`));
        return { name, copies, same: copies.length === 1 && fs.readFileSync(at(copies[0])).equals(was[name]) };
      });

      // Fresh settings know no projects folder of this test's: it is chosen as the folder button does.
      await m.page.evaluate(async (s) => { await window.cc.saveSettings(s); await refreshRepos(); }, { projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const id = await openPane(m);
      S.recorded = !!await until(() => recorded(id));
      S.pageErrors = m.pageErrors.slice();
      await m.close();

      m = await ctx.launch();
      await m.page.click('.tab[data-tab="terminals"]');
      const rows = () => m.page.$$eval('#resumeHost .resume-row', (ns) => ns.length);
      await until(async () => await rows() > 0);
      S.resumeRows = await rows();
      S.after = await lines(m);
      S.pageErrors.push(...m.pageErrors);
      await m.close();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario };
