'use strict';
// Used by app/opened-twice-app-integration.test.js (part of `npm test`).
//
// S74: Mako opened twice, as a second double-click does. The real Mako (the dev copy in a fresh
// `mako-e2e-*` profile, cut-checks.js's harness, the stub `claude`) runs with a Claude pane open, and
// a second one starts on the same profile. What is read, by clicks and real key presses:
//   1. the second window says on screen that Mako is already open, also after its own Pause all and
//      Resume all notices have come and gone; the first one says nothing;
//   2. the first one's running session is left alone: still open on record, not offered for Resume;
//   3. a setting changed in each window: the file keeps both;
//   4. Pause all holds only the window it is pressed in, both ways (what the line says);
//   5. the second closes: the first one's agent still gets what is typed, once;
//   6. after both are closed, the next Mako offers the first one's session, and only that, for Resume.
// Planted: a second Mako that ends the first one's session on record and says nothing on screen, which
// the same checks must notice.
//
// Off Windows a stand-in for PowerShell starts the panes. Not covered: two Makos started in the same
// instant, a reopen while the old Mako is still closing (the same busy lock), the apps pane and the Composer in the second one, a real Claude Code.

const fs = require('fs');
const path = require('path');
const { createSessionMemoryStore, STOP_REASON } = require('../session-memory.js');

const STEP_MS = 20000;
const PANE_MS = 45000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(150);
  return v;
}

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  need(/^Mako is already open.*Pause all.*open Mako again\.$/.test(S.secondNotice || ''), 'second-says-nothing');
  need(S.asked === true, 'offer-never-answered');
  need(S.secondLog === true, 'logs-say-nothing');
  need(S.firstNotice === '', 'first-says-something');
  need(S.openAfterSecond === true, 'first-session-ended-on-record');
  need(S.secondOffers === 0, 'running-session-offered');
  if (S.planted) return out;
  need(S.kept && S.kept.paused === true && S.kept.authority === 'high', 'a-setting-was-lost');
  need(S.pausedFirst === true && S.pausedSecond === false && !!S.secondId, 'pause-reach');
  need(S.back && S.back.pausedSecond === true && S.back.pausedFirst === false, 'pause-reach-back');
  need(S.noticeLater === S.secondNotice, 'line-went-away');
  need(S.openAfterClose === true, 'first-session-ended-when-second-closed');
  need(JSON.stringify(S.typed) === JSON.stringify([S.line]), 'typing-lost');
  need(S.closed && S.closed.first === 'mako-closed' && S.closed.second === false, 'record-after-close');
  need(S.next && S.next.offers === 1 && S.next.notice === '', 'resume-lost');
  need(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'opened-twice-planted' : 'opened-twice',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: a second Mako that ends the first one\'s session and says nothing' : 'Mako opened twice on one profile',
    async run(ctx) {
      S.planted = !!planted;
      const calls = ctx.installClaudeStub();
      if (!ctx.isWindows) {
        fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
          '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
      }
      const repo = ctx.repo('alpha');
      ctx.agentWorktree(repo, 'one');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' });
      const memory = path.join(ctx.userData(), 'session-memory.json');
      // No file yet, or one being replaced, reads as no record; the polls below ask again.
      const record = (id) => { try { return ctx.readJson(memory).records.find((r) => r.sessionId === id) || null; } catch { return null; } };
      const isOpen = (id) => { const r = record(id); return !!r && r.stoppedAt === null; };
      const tab = (m, name) => m.page.click(`.tab[data-tab="${name}"]`);
      const notice = (m) => m.page.evaluate(() => { const n = document.getElementById('makoProfileInUse'); return n && n.offsetParent ? n.textContent : ''; });
      const offers = (m) => m.page.$$eval('#resumeHost .resume-row', (ns) => ns.length);
      const isPaused = (m) => m.page.evaluate(() => document.documentElement.getAttribute('data-mako-paused') === 'on');
      // Opens the agent's Claude pane from its card; returns the session id the stub was given, or null.
      const openPane = async (m, ms) => {
        const n = calls().length;
        await tab(m, 'agents');
        const clicked = await until(() => m.page.evaluate(() => {
          const b = document.querySelector('#agentGrid .card [data-act="claude"]');
          if (!b || b.disabled) return false;
          b.click();
          return true;
        }));
        if (!clicked || !await until(() => calls().length > n, ms || PANE_MS)) return null;
        const { argv } = calls()[n];
        return argv[argv.indexOf('--session-id') + 1];
      };

      // Pause all or Resume all, by its button, until the window shows it and the file holds it: the two
      // windows' saves then come one after the other, as two clicks of Blue's do.
      const pressPause = async (m, on) => {
        await m.page.click('#makoPauseAll');
        await until(async () => await isPaused(m) === on && (typeof ctx.readSettings().uiPausedSince === 'string') === on);
      };

      const first = await ctx.launch();
      const id = await openPane(first);
      if (!id || !await until(() => isOpen(id))) throw new Error('the first Mako\'s Claude pane did not start or was not recorded');

      const second = await ctx.launch();
      // Its Resume offer has been answered once Logs says so (a refused offer writes a line).
      S.asked = !!await until(async () => /\[resume\] /.test(await second.log()));
      await until(async () => (await notice(second)) !== '', 5000);
      if (planted) {
        // What a second Mako with no lock would do at its start, through Mako's own store.
        createSessionMemoryStore({ userDataDir: ctx.userData() }).closeOpen(STOP_REASON.UNKNOWN);
        await second.page.evaluate(() => { document.getElementById('makoProfileInUse')?.remove(); });
      }
      S.secondNotice = await notice(second);
      S.firstNotice = await notice(first);
      S.secondLog = /profile-in-use/.test(await second.log());
      S.openAfterSecond = isOpen(id);
      S.secondOffers = await offers(second);
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await second.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-second.png`), timeout: 10000 });
      }
      if (planted) { ctx.check('the steps ran to their end', true); return; }

      // A setting in each window: Pause all in the first, the authority level in the second.
      await pressPause(first, true);
      await tab(second, 'terminals');
      await second.page.selectOption('#authoritySelect', 'high');
      await until(() => ctx.readSettings().authority === 'high');
      const kept = ctx.readSettings();
      S.kept = { paused: typeof kept.uiPausedSince === 'string', authority: kept.authority };
      S.pausedFirst = await isPaused(first);
      S.pausedSecond = await isPaused(second);
      S.secondId = await openPane(second);
      await pressPause(first, false);
      // The other way round, and the line is still there once the notices of both clicks are gone.
      await pressPause(second, true);
      S.back = { pausedSecond: await isPaused(second), pausedFirst: await isPaused(first) };
      await pressPause(second, false);
      await until(() => second.page.$eval('#makoNotice', (n) => n.hidden));
      S.noticeLater = await notice(second);
      await second.close();
      // The second one's panes end with it; the first one's must not.
      await sleep(1000);
      S.openAfterClose = isOpen(id);
      S.line = 'still here after the second one 4417';
      await tab(first, 'terminals');
      await first.page.click('#terminalGrid .xterm, #terminalDock .xterm');
      await first.page.keyboard.type(S.line, { delay: 15 });
      await first.page.keyboard.press('Enter');
      await until(() => calls.typed().length > 0);
      await sleep(500);
      S.typed = calls.typed().map((t) => t.text);
      S.pageErrors = [...first.pageErrors, ...second.pageErrors];
      await first.close();
      S.closed = { first: (record(id) || {}).stopReason, second: record(S.secondId) !== null };

      const next = await ctx.launch();
      await tab(next, 'terminals');
      await until(async () => await offers(next) > 0);
      S.next = { offers: await offers(next), notice: await notice(next) };
      S.pageErrors.push(...next.pageErrors);
      await next.close();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems };
