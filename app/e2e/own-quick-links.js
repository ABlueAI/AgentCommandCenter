'use strict';
// Used by app/own-quick-links-app-integration.test.js (part of `npm test`).
//
// S74: Blue's own Quick Links, in the running app. The real Mako (the dev copy in a fresh `mako-e2e-*`
// profile, cut-checks.js's harness) runs, and by real clicks and keys:
//   1. + Add link puts the cursor in the new link's label, so name, Tab, address and Enter add a link;
//   2. an address Mako refuses is said on screen, by the link's place and name; nothing is written, and
//      the typed text stays to be put right;
//   3. a renamed link, a changed address and a removed link hold; Cancel drops the same kind of change;
//   4. at 12 links + Add link is greyed out; Enter held down in a field saves once;
//   5. a click opens exactly that link's address, once, outside Mako, and Mako's own window stays;
//   6. after a restart the links are the same, in the same order;
//   7. an address made bad in the file while Mako runs opens nothing, and the message says which link;
//   8. a damaged file is said on screen at the start, Manage is greyed out and the file is left as it is.
// Planted: a Mako whose links all open the first one's address and whose Save keeps the old list.
//
// `shell.openExternal` is recorded in main, so no browser opens. Not covered: the browser itself, the
// Firefox presets (quick-links-presets.test.js), and the Mako bundle (`quick-links-bundle` in
// cut-check-scenarios.js).

const fs = require('fs');
const path = require('path');
const { stubOpenExternal, mainErrors } = require('./cut-check-scenarios.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || 5000);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(50);
  return v;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Labels as Blue might type them; & and ? in an address must arrive whole.
const TYPED = ['Café & R&D', 'https://example.com/a?x=1&y=caf%C3%A9#top'];
const RENAMED = 'Mail';
const MOVED = 'https://example.com/mail';

// The refusals this scenario asks for, and two lines about the machine it runs on: no pull-request data
// from GitHub, and no safe storage on Linux.
const EXPECTED_ERRORS = [
  /^\[main error\] \[quick-links\] operation=(save|open) result=refused reason=url-protocol-not-allowed$/,
  /^\[main error\] \[quick-links\] operation=list result=refused reason=invalid-json$/,
  /^\[main error\] (\[[^\]]*\] )?agent-prs: gh gave no PR data for /,
  /^\[main error\] \[safe-phrase\] Tier 3 refused: Windows-protected storage \(safeStorage\) is not available/,
];

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const labels = (list) => (list || []).map((e) => e[0]);
  need(S.first.length === 2 && same(labels(S.first), S.firstShown), 'no-first-links');
  need(S.cursor === 'Quick Link label', 'cursor-not-in-new-link');
  need(S.enter.closed && same(S.enter.file, [...S.first, TYPED]) && same(S.enter.shown, labels(S.enter.file)), 'typed-link-not-saved');
  need(/link 4/.test(S.refused.text) && S.refused.text.includes('"Bad"') && S.refused.error && S.refused.open, 'refusal-not-said');
  need(S.refused.kept && same(S.refused.typed, ['Bad', 'htps://example.com']), 'refused-link-written-or-lost');
  need(S.cancelled.kept && !S.cancelled.open, 'cancel-keeps-changes');
  need(same(S.edited.file, [[RENAMED, MOVED], TYPED]) && same(S.edited.shown, [RENAMED, TYPED[0]]), 'edit-not-saved');
  need(S.cursorAfterRemove === `Remove ${RENAMED}`, 'cursor-lost-after-remove');
  need(S.held.closed && S.held.saves === 1, 'held-enter');
  need(S.full.rows === 12 && S.full.addOff, 'more-than-12');
  need(same(S.opened, [MOVED, TYPED[1]]) && S.windowStays, 'wrong-address-opened');
  need(same(S.restarted, [RENAMED, TYPED[0]]), 'lost-at-restart');
  need(S.badOnDisk.opened === 0 && /link 1/.test(S.badOnDisk.text) && S.badOnDisk.error, 'bad-address-on-disk');
  need(/is damaged/.test(S.damaged.text) && S.damaged.manageOff && S.damaged.kept, 'damage-hidden');
  need(same(S.cursors, { enter: 'quickLinksManage', refused: 'htps://example.com', cancel: 'quickLinksManage' }), 'cursor-lost-after-save');
  need(S.pageErrors.length === 0, 'page-error');
  need(S.mainErrors.length === 0, 'main-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'own-quick-links-planted' : 'own-quick-links',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: every link opens the first address, and Save keeps the old list' : 'Quick Links: add, refuse, edit, remove, open, restart and a damaged file',
    async run(ctx) {
      Object.assign(S, { pageErrors: [], mainErrors: [], cursors: {} });
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
      const file = path.join(ctx.userData(), 'quick-links.json');
      const text = () => fs.readFileSync(file, 'utf8');
      const saved = () => JSON.parse(text()).entries.map((e) => [e.label, e.url]);

      let m;
      const start = async () => {
        m = await ctx.launch();
        await m.waitFor(() => !/Loading/.test(document.getElementById('quickLinksStatus').textContent)
          && !/Loading/.test(document.getElementById('quickLinksList').textContent), null, 'Quick Links loading');
      };
      const end = async () => { S.mainErrors.push(...await mainErrors(m, EXPECTED_ERRORS)); S.pageErrors.push(...m.pageErrors); await m.close(); };
      const shown = () => m.page.$$eval('#quickLinksList button.ql-open', (ns) => ns.map((n) => n.textContent));
      const status = () => m.page.$eval('#quickLinksStatus', (n) => ({ text: n.textContent, error: n.classList.contains('ql-error') }));
      const isOpen = () => m.page.isVisible('#quickLinksEditor');
      const focus = () => m.page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id || document.activeElement.tagName);
      const input = (row, nth) => m.page.locator('#quickLinksRows .ql-edit-row').nth(row).locator('input').nth(nth);
      const picture = async (name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.locator('.quick-links').screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      const save = async () => {
        await m.page.click('#quickLinksSave');
        await until(async () => !(await isOpen()) || (await status()).error);
      };

      await start();
      if (planted) {
        await m.app.evaluate(({ ipcMain, shell }, f) => {
          const read = () => JSON.parse(process.getBuiltinModule('fs').readFileSync(f, 'utf8'));
          ipcMain.removeHandler('quick-links-save');
          ipcMain.handle('quick-links-save', () => ({ ok: true, config: read() }));
          ipcMain.removeHandler('quick-links-open');
          ipcMain.handle('quick-links-open', async () => { await shell.openExternal(read().entries[0].url); return { ok: true }; });
        }, file);
      }
      S.first = saved();
      S.firstShown = await shown();

      await m.page.click('#quickLinksManage');
      await m.page.click('#quickLinksAdd');
      S.cursor = await focus();
      if (S.cursor !== 'Quick Link label') await input(2, 0).focus();
      await m.page.keyboard.type(TYPED[0]);
      await m.page.keyboard.press('Tab');
      await m.page.keyboard.type(TYPED[1]);
      await picture('typed');
      await m.page.keyboard.press('Enter');
      await until(async () => !(await isOpen()), 3000);
      S.enter = { closed: !(await isOpen()) };
      S.cursors.enter = await focus();
      if (!S.enter.closed) await save();
      Object.assign(S.enter, { file: saved(), shown: await shown() });
      await picture('saved');

      const before = text();
      const rows = async () => m.page.locator('#quickLinksRows .ql-edit-row').count();
      await m.page.click('#quickLinksManage');
      await m.page.click('#quickLinksAdd');
      const last = (await rows()) - 1;
      await input(last, 0).fill('Bad');
      await input(last, 1).fill('htps://example.com');
      await save();
      S.refused = { ...(await status()), open: await isOpen(), kept: text() === before };
      S.refused.typed = S.refused.open ? [await input(last, 0).inputValue(), await input(last, 1).inputValue()] : null;
      S.cursors.refused = await m.page.evaluate(() => document.activeElement.value || document.activeElement.tagName);
      await picture('refused');
      // The same draft, with another link changed too: Cancel drops all of it.
      if (S.refused.open) {
        await input(0, 0).fill('Changed');
        await m.page.click('#quickLinksCancel');
      }
      S.cursors.cancel = await focus();
      S.cancelled = { open: await isOpen(), kept: text() === before && same(await shown(), S.enter.shown) };

      await m.page.click('#quickLinksManage');
      await input(1, 0).fill(RENAMED);
      await input(1, 1).fill(`  ${MOVED} `);
      await m.page.locator('#quickLinksRows .ql-remove').nth(0).click();
      S.cursorAfterRemove = await focus();
      await save();
      S.edited = { file: saved(), shown: await shown() };

      await m.page.click('#quickLinksManage');
      for (let i = 0; i < 12 && await m.page.isEnabled('#quickLinksAdd'); i++) await m.page.click('#quickLinksAdd');
      S.full = { rows: await rows(), addOff: await m.page.isDisabled('#quickLinksAdd') };
      await picture('twelve');
      await m.page.click('#quickLinksCancel');

      // Enter held down in a field: one save, and the editor doesn't open again.
      await m.page.click('#quickLinksManage');
      const savesInLogs = async () => (await m.log()).split('operation=save result=ok').length;
      const savesBefore = await savesInLogs();
      await input(0, 0).focus();
      for (let i = 0; i < 10; i++) { await m.page.keyboard.down('Enter'); await sleep(40); }
      await m.page.keyboard.up('Enter');
      await until(async () => !(await isOpen()));
      await sleep(300); // a second save would show by now
      S.held = { closed: !(await isOpen()), saves: (await savesInLogs()) - savesBefore };
      if (!S.held.closed) await m.page.click('#quickLinksCancel');

      const opened = await stubOpenExternal(m);
      const url = m.page.url();
      const buttons = m.page.locator('#quickLinksList button.ql-open');
      for (const n of [0, 1]) {
        await buttons.nth(n).click();
        await until(async () => (await opened()).length > n);
      }
      await sleep(300); // a second opening would show by now
      S.opened = await opened();
      S.windowStays = m.page.url() === url && await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length) === 1;

      const whole = text();
      fs.writeFileSync(file, whole.replace(saved()[0][1], 'javascript:alert(1)'));
      await buttons.nth(0).click();
      await until(async () => (await status()).error, 3000);
      S.badOnDisk = { ...(await status()), opened: (await opened()).length - S.opened.length };
      await picture('bad-on-disk');
      fs.writeFileSync(file, whole);
      await end();

      await start();
      S.restarted = await shown();
      await end();

      const broken = whole.slice(0, whole.length >> 1);
      fs.writeFileSync(file, broken);
      await start();
      S.damaged = { ...(await status()), manageOff: await m.page.isDisabled('#quickLinksManage') };
      await picture('damaged');
      await end();
      S.damaged.kept = text() === broken;
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems };
