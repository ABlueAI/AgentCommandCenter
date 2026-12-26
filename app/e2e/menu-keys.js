'use strict';
// Run: node app/e2e/menu-keys.js [--artifacts <dir>] [--keep]
//
// Ctrl+R and Ctrl+W (queue item 2; found in Blue's real window on 2026-12-24). The real Mako, started
// as the dev copy in a fresh `mako-e2e-*` profile through cut-checks.js's harness (isolated-profile.js,
// no real GitHub), with one real shell pane in a made-up repository, and the keyboard outside the
// terminal, as Blue had it:
//   1. Ctrl+R, Ctrl+Shift+R and F5 leave the page as it is: the same page (a mark set on it is still
//      there) and the shell pane still in it;
//   2. Ctrl+W leaves Mako's window open, with the pane;
//   3. the keys reach the window's menu at all: the test puts a menu holding Electron's Reload and an
//      item on Ctrl+W that only counts it in Mako's place (through Electron, in main, not Mako's
//      code); then Ctrl+W reaches that item and Ctrl+R reloads, so checks 1 and 2 pass because
//      Mako's menu has no Reload or Close, not because the keys never arrive. Every key goes in
//      through webContents.sendInputEvent, as the operating system's would;
//   4. after that reload the page lists the shell pane as still running, by the name its header
//      showed, with a Stop button (a pane the new page has none for), and Stop ends it: main lists
//      nothing left running afterwards and the box goes.
// With --artifacts it takes one picture of the list (menu-keys-left-running.png).
// Every check fails the run visibly; nothing is skipped. CI runs it on Windows (the e2e job).

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const STEP_MS = 20000;
// How long a reload or a close would take to show, if a key started one.
const SETTLE_MS = 2500;
const MARK = 'makoKeysMark42';

const SCENARIO = {
  id: 'menu-keys-reload-close',
  steps: [],
  title: 'Ctrl+R and Ctrl+W leave Mako and its panes as they are; a reload lists the agents left running',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const repo = ctx.repo('alpha');
    // A shell pane runs powershell.exe (app/main.js, pty-start). Off Windows, a stand-in of that name
    // first on PATH starts /bin/sh, as brain-tab.js does; CI runs it on Windows with the real one.
    if (process.platform !== 'win32') {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, '#!/bin/sh\nexec /bin/sh -i\n');
      fs.chmodSync(shim, 0o755);
    }
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
    const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });

    const PANE = '.term-pane';
    const started = async () => ((await m.log()).match(/pty-start: pty\.spawn END ok/g) || []).length;
    await m.page.click('.tab[data-tab="terminals"]');
    await m.page.click('#newTermShell');
    const end = Date.now() + STEP_MS;
    while (await started() < 1 && Date.now() < end) await sleep(200);
    const up = await started() >= 1 && await m.waitFor((sel) => !!document.querySelector(`${sel} .xterm`), PANE, 'the shell pane', STEP_MS).then(() => true, () => false);
    ctx.check('a shell pane opened', up, (await m.log()).split(/\r?\n/).filter((l) => /pty|refus/i.test(l)).slice(-6).join(' / '));
    if (!up) { await m.close(); return; }

    // The pane's name as its own header shows it, which the list after a reload must repeat.
    const paneName = await m.page.evaluate((sel) => ((document.querySelector(`${sel} .term-head .name`) || {}).textContent || '').trim(), PANE);
    ctx.check('the shell pane\'s header names it', paneName.length > 0, JSON.stringify(paneName));

    // The keyboard outside the terminal, as Blue had it: on the page's body, nothing focused.
    const keyboardOutside = async () => {
      await m.page.evaluate(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); });
      return m.page.evaluate(() => !document.activeElement || document.activeElement === document.body || !document.activeElement.closest('.xterm'));
    };
    // Keys go in through Electron's webContents.sendInputEvent in main, as the operating system's
    // would, so an unhandled one reaches the window's menu. (Playwright's page.keyboard doesn't reach
    // the menu at all: measured on this test's first run, a menu holding Reload didn't reload on it.)
    const press = (keyCode, modifiers) => m.app.evaluate(({ BrowserWindow }, k) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers });
    }, { keyCode, modifiers });
    await m.page.evaluate((mark) => { window[mark] = true; }, MARK);
    const samePage = () => m.page.evaluate((mark) => window[mark] === true, MARK).catch(() => false);
    const paneThere = () => m.page.evaluate((sel) => !!document.querySelector(`${sel} .xterm`), PANE).catch(() => false);

    // ---- 1. the reload keys do nothing ----
    for (const [key, keyCode, modifiers] of [['Ctrl+R', 'R', ['control']], ['Ctrl+Shift+R', 'R', ['control', 'shift']], ['F5', 'F5', []]]) {
      const outside = await keyboardOutside();
      await press(keyCode, modifiers);
      await sleep(SETTLE_MS);
      ctx.check(`1: ${key} with the keyboard outside a terminal leaves the same page`, outside && await samePage(), `keyboard outside a terminal: ${outside}`);
      ctx.check(`1: after ${key} the shell pane is still there`, await paneThere());
    }

    // ---- 2. Ctrl+W leaves the window open ----
    {
      const outside = await keyboardOutside();
      await press('W', ['control']);
      await sleep(SETTLE_MS);
      const windows = await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length).catch((e) => `error: ${oneLine(e)}`);
      ctx.check('2: Ctrl+W with the keyboard outside a terminal leaves Mako\'s window open', outside && windows === 1 && await samePage(), `windows open: ${windows}`);
      ctx.check('2: after Ctrl+W the shell pane is still there', await paneThere());
    }

    // ---- 3. the keys do reach a window menu that has a Reload ----
    // Electron's own Menu API in main, so Mako's code is unchanged; only its menu is replaced.
    // Ctrl+W goes to an item that only counts it, so the window stays for the rest of the run.
    await m.app.evaluate(({ Menu }) => {
      globalThis.makoE2eCtrlW = 0;
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'View', submenu: [
        { role: 'reload' },
        { label: 'Count Ctrl+W', accelerator: 'CmdOrCtrl+W', click: () => { globalThis.makoE2eCtrlW += 1; } },
      ] }]));
    });
    await keyboardOutside();
    await press('W', ['control']);
    await sleep(SETTLE_MS);
    const ctrlW = await m.app.evaluate(() => globalThis.makoE2eCtrlW).catch((e) => `error: ${oneLine(e)}`);
    ctx.check('3: with a menu holding a Ctrl+W item, Ctrl+W reaches it (the key reaches the menu)', ctrlW === 1, `count: ${ctrlW}`);
    const navigated = m.page.waitForEvent('load', { timeout: STEP_MS }).then(() => true, () => false);
    await press('R', ['control']);
    const reloaded = await navigated;
    ctx.check('3: with a menu holding Reload, Ctrl+R reloads (the keys reach the menu)', reloaded && !(await samePage()));
    if (!reloaded) { await m.close(); return; }

    // ---- 4. the new page lists the shell pane as still running, and Stop ends it ----
    const BOX = '#leftRunning';
    const listed = await m.waitFor((sel) => {
      const box = document.querySelector(sel);
      return !!box && box.querySelectorAll('.left-running-row').length === 1;
    }, BOX, 'the left-running list', STEP_MS).then(() => true, () => false);
    const boxText = await m.page.evaluate((sel) => (document.querySelector(sel) || {}).textContent || '', BOX);
    ctx.check('4: after the reload the page lists the one agent still running, by the name its pane had', listed && /1 agent is still running/.test(boxText) && paneName.length > 0 && boxText.includes(paneName), `${JSON.stringify(paneName)} in ${boxText.slice(0, 300)}`);
    ctx.check('4: the new page has no pane for it', !(await paneThere()));
    const before = await m.page.evaluate(() => window.cc.ptyLeftRunning()).catch((e) => ({ error: oneLine(e) }));
    ctx.check('4: main lists it too', !!before && before.ok === true && before.panes.length === 1, JSON.stringify(before));
    await shot(m, 'menu-keys-left-running.png');
    if (listed) {
      await m.page.click(`${BOX} .left-running-stop`);
      const gone = await m.waitFor((sel) => !document.querySelector(sel), BOX, 'the list to go', STEP_MS).then(() => true, () => false);
      ctx.check('4: Stop closes the list once its one agent is stopped', gone);
      let after = null;
      const until = Date.now() + STEP_MS;
      while (Date.now() < until) {
        after = await m.page.evaluate(() => window.cc.ptyLeftRunning()).catch((e) => ({ error: oneLine(e) }));
        if (after && after.ok === true && after.panes.length === 0) break;
        await sleep(300);
      }
      ctx.check('4: after Stop, main lists nothing left running', !!after && after.ok === true && after.panes.length === 0, JSON.stringify(after));
      ctx.check('4: the stop is in Logs', (await m.log()).includes(`[left running] asked main to stop ${paneName}`));
      // The page asks main again 3 s after the last Stop, and says what main answered.
      const confirmEnd = Date.now() + 10000;
      let confirmed = false;
      while (!confirmed && Date.now() < confirmEnd) { confirmed = (await m.log()).includes('[left running] main confirms 1 agent(s) stopped'); if (!confirmed) await sleep(300); }
      ctx.check('4: the page checked with main, and main confirms the agent stopped', confirmed);
    }

    const pageErrors = m.pageErrors.slice();
    ctx.check('no uncaught error in the page', pageErrors.length === 0, pageErrors.join(' | '));
    await m.close();
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`menu-keys: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const result = await runScenario(SCENARIO, opts);
  const v = verdict([result], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nmenu keys: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`menu-keys crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO };
