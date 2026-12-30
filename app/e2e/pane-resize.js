'use strict';
// Run: node app/pane-resize-app-integration.test.js   (npm test runs it; Linux: under xvfb-run -a)
//
// S74: the text in a terminal pane while Mako's window gets higher and lower, in the running app. Each run
// opens a + Shell pane, prints numbered rows, changes the window's height three times, prints more after
// each, and reads back every row the pane still holds:
//   program       a command that only prints (Enter makes it print more);
//   shell         PowerShell's own prompt, which draws itself again after a change of size (Windows only);
//   both          the first again, with the window's width changing too, as when Blue maximizes it;
//   planted...    the first two with the pane's windowsPty setting taken away, which is how Mako was: on
//                 GitHub's Windows 26100 it then lost 52 of its 75 rows.
// On Windows the pane is what Blue's is: Windows PowerShell on Windows' own console layer (ConPTY).
// Elsewhere a small shell script stands in for powershell.exe.

const fs = require('fs');
const path = require('path');

const isWindows = process.platform === 'win32';
const WIDTH = 1000, NARROW = 760, LOW = 480, HIGH = 740; // inside the 1024 x 768 screen of GitHub's machines
const FIRST = 60, MORE = 5;
const RUNS = Object.freeze({ program: {}, both: { both: true }, plantedProgram: { planted: true }, ...(isWindows ? { shell: { shell: true }, plantedShell: { shell: true, planted: true } } : {}) });

const LOOP = `$n = 0; while ($true) { $k = if ($n) { ${MORE} } else { ${FIRST} }; for ($i = 0; $i -lt $k; $i++) { $n++; [Console]::WriteLine('row ' + $n + ' end') }; [void][Console]::ReadLine() }`;
const STAND_IN = `#!/bin/sh\nn=0; k=${FIRST}; echo 'PS stand-in>'; read -r x\nwhile :; do i=0; while [ $i -lt $k ]; do n=$((n+1)); i=$((i+1)); echo "row $n end"; done; k=${MORE}; read -r x; done\n`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms) {
  for (const end = Date.now() + (ms || 20000); Date.now() < end;) { const v = await fn(); if (v) return v; await sleep(100); }
  throw new Error(`waited too long for ${label}`);
}

/** Which rows the pane lost, and which it holds twice, from the numbers it still shows. Pure. */
function compare(held, printed) {
  const want = Array.from({ length: printed }, (_, i) => i + 1);
  return {
    printed,
    missing: want.filter((n) => !held.includes(n)),
    twice: want.filter((n) => held.filter((x) => x === n).length > 1),
    inOrder: held.every((n, i) => i === 0 || n >= held[i - 1]),
  };
}

/* global terms */
async function one(m, { shell, planted, both }) {
  const { page } = m;
  const text = () => page.evaluate(() => { const t = [...terms.values()][0]; if (!t) return []; const b = t.term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)); });
  const held = async () => (await text()).map((l) => /^row (\d+) end$/.exec(l)).filter(Boolean).map((x) => Number(x[1]));
  const width = () => page.evaluate(() => [...terms.values()][0].term.cols);
  const height = () => page.evaluate(() => { const t = [...terms.values()][0]; return t ? t.term.rows : 0; });
  const setHeight = (h) => m.app.evaluate(({ BrowserWindow }, [w, x]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(200, 200); win.setSize(w, x); }, [both && h === LOW ? NARROW : WIDTH, h]);
  const enter = async (line) => { if (line) await page.keyboard.type(line); await page.keyboard.press('Enter'); };

  await page.evaluate((bare) => {
    const T = window.makoTerminal || (window.makoTerminal = window.Terminal);
    window.Terminal = bare ? class extends T { constructor(o) { super({ ...o, windowsPty: {} }); } } : T;
  }, !!planted);
  await setHeight(LOW);
  await page.click('.tab[data-tab="terminals"]');
  await page.click('#newTermShell');
  await until(async () => (await text()).some((l) => /^PS .*>/.test(l)), 'the prompt', 45000);
  await page.click('.term-pane .xterm');
  let last = 0;
  const print = async (n) => {
    if (shell) await enter(`${last + 1}..${last + n} | % { 'row ' + $_ + ' end' }`);
    else await enter(!last && isWindows ? LOOP : '');
    last += n;
    await until(async () => (await held()).includes(last), `row ${last}`);
    await sleep(400);
  };
  await print(FIRST);
  const heights = [await height()], widths = [await width()];
  const setting = await page.evaluate(() => [...terms.values()][0].term.options.windowsPty);
  for (const h of [HIGH, LOW, HIGH]) {
    await setHeight(h);
    await until(async () => (await height()) !== heights.at(-1), `the pane to change from ${heights.at(-1)} rows`);
    await sleep(1500); // the console layer draws its screen again a moment later
    heights.push(await height()); widths.push(await width());
    await print(MORE);
  }
  const out = { heights, widths, setting, ...compare(await held(), last), text: await text() };
  await page.click('.term-pane .x');
  await until(async () => (await height()) === 0, 'the pane to close');
  return out;
}

/** The scenario; what each run found goes into `results` by name. */
const scenario = (results) => ({
  id: 'pane-resize',
  steps: [],
  rows: ['S74'],
  title: 'a pane that gets higher and lower keeps every line',
  async run(ctx) {
    if (!isWindows) {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, STAND_IN);
      fs.chmodSync(shim, 0o755);
    }
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
    const m = await ctx.launch();
    await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.6)); // more rows on a small screen
    for (const [name, how] of Object.entries(RUNS)) {
      try { results[name] = await one(m, how); } catch (e) {
        // What the pane held says more than the step that waited for it.
        const text = await m.page.evaluate(() => { const t = [...terms.values()][0]; if (!t) return ['no pane']; const b = t.term.buffer.active; return [`${t.term.cols}x${t.term.rows}`, ...Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true))]; }).catch((x) => [String(x)]);
        process.stderr.write(`${name} stopped; its pane held:\n${text.map((l) => `    | ${l}`).join('\n')}\n`);
        throw e;
      }
    }
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  },
});

module.exports = { scenario, compare, RUNS };
