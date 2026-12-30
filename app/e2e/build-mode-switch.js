'use strict';
// Used by app/build-mode-switch-app-integration.test.js (part of `npm test`).
//
// S74: the build mode switch in the top bar, in the running app. The real Mako (the dev copy in a fresh
// `mako-e2e-*` profile, cut-checks.js's harness) runs with three projects. By real clicks and keys:
//   1. a project never set shows Steady, and the dialog asks for no end date;
//   2. Full tilt with no end date, and with one in the past, is refused on screen, and no file is written;
//   3. Enter in the date saves it, once when held down, and on the calendar's icon or the list it saves nothing;
//      the button says so, and Esc on a later visit changes nothing;
//   4. a second project still shows Steady and gets its own mode; so does one named "Café R&D (old)";
//   5. build-mode-read.js, which Mako main runs outside the app, reads the same modes from the file;
//   6. after a restart each project shows its own mode;
//   7. main's clock is moved past the end day: the button drops to Steady and says why;
//   8. a damaged file shows Steady with a notice, and Save refuses and leaves the file as it is;
//   9. Mako started after the end day has passed shows the drop too.
// Planted: a Mako that gives every project the first one's mode and never ends it.
//
// Not covered: the re-read each minute (the page's focus event stands in for it; the timer is in
// build-mode-switch.test.js), Windows' own date picker, and what a mode does to lanes
// (composer/dispatch-server.test.js).

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs');

const STEP_MS = 15000;
const DAY_MS = 86400000;
const ODD = 'Café R&D (old)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(100);
  return v;
}
// Days far enough from today that no time zone changes the answer.
const day = (n) => new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10);

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const is = (c, word, ends) => !!c && c.text.startsWith(word) && !/notice|not readable/.test(c.text) && c.title.includes(ends || '');
  const dropped = (c, on) => !!c && c.text === 'Steady (notice)' && c.title.includes(`Full tilt ended on ${on}`);
  need(is(S.first, 'Steady') && S.steadyAsksDate === false, 'not-steady-first');
  need(/Full tilt needs an end date/.test(S.noDate) && /has already passed/.test(S.pastDate) && S.fileAfterRefusals === false, 'bad-date-taken');
  need(is(S.set.alpha, 'Full tilt to ', S.ends.alpha) && S.set.alpha.title.includes('6 lanes'), 'full-tilt-not-shown');
  need(S.dialogAfterEnter === false, 'enter-does-nothing');
  need(S.icon.open && S.icon.saved === false, 'enter-on-calendar-saves');
  need(S.heldEnter.open === false && S.heldEnter.text === S.set.alpha.text, 'held-enter');
  need(S.listEnter.open && S.listEnter.kept, 'enter-on-list-saves');
  need(S.escKeeps, 'esc-changes');
  need(is(S.betaBefore, 'Steady') && is(S.set.beta, 'Off to ', S.ends.beta), 'mode-shared');
  need(is(S.set[ODD], 'Off to ', S.ends[ODD]), 'odd-name-refused');
  need(JSON.stringify(S.reader) === JSON.stringify([['full_tilt', S.ends.alpha], ['off', S.ends.beta], ['off', S.ends[ODD]]]), 'reader-differs');
  need(is(S.restarted.alpha, 'Full tilt to ', S.ends.alpha) && is(S.restarted.beta, 'Off to ', S.ends.beta) && is(S.restarted[ODD], 'Off to ', S.ends[ODD]), 'lost-at-restart');
  need(dropped(S.passed, S.ends.alpha), 'end-not-kept');
  need(S.damaged.chip.text === 'Steady (notice)' && /could not be read/.test(S.damaged.chip.title), 'damage-hidden');
  need(/can't be changed/.test(S.damaged.result) && S.damaged.kept, 'damaged-file-overwritten');
  need(dropped(S.startedLate, S.endedOn), 'end-missed-while-closed');
  need(S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'build-mode-switch-planted' : 'build-mode-switch',
    steps: [],
    rows: ['S74', 'S95'],
    title: planted ? 'planted: one mode for every project, and no end' : 'the build mode switch: set, refused, per project, and its end',
    async run(ctx) {
      Object.assign(S, { set: {}, ends: { alpha: day(3), beta: day(9), [ODD]: day(12) }, pageErrors: [] });
      const names = ['alpha', 'beta', ODD];
      for (const n of names) ctx.repo(n);
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: path.join(ctx.paths.projects, 'alpha') });
      const file = path.join(ctx.userData(), 'build-modes.json');

      let m;
      const chip = () => m.page.$eval('#makoBuildMode', (n) => ({ text: n.textContent, title: n.title }));
      const result = () => m.page.$eval('#makoBuildModeResult', (n) => n.textContent);
      const isOpen = () => m.page.$eval('#makoBuildModeDialog', (n) => n.open);
      const reread = () => m.page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const picture = async (name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      // The button has answered once it no longer says what it says before its first read. A project
      // change reads again; the mode shown until then is the old project's, so wait for main's answer.
      const settle = async () => {
        await m.page.evaluate((name) => window.cc.buildModeGet(name), names[0]);
        await until(async () => (await chip()).text !== 'Build mode', 5000);
        await sleep(200);
      };
      const choose = async (name) => {
        await m.page.selectOption('#repoSelect', path.join(ctx.paths.projects, name));
        await settle();
        return chip();
      };
      const save = async () => {
        await m.page.click('#makoBuildModeSave');
        await until(async () => !(await isOpen()) || /^Not set/.test(await result()), 5000);
      };
      const setMode = async (mode, ends) => {
        await m.page.click('#makoBuildMode');
        await m.page.selectOption('#makoBuildModeSelect', mode);
        if (ends) await m.page.fill('#makoBuildModeEnds', ends);
      };
      const closeDialog = async () => { if (await isOpen()) await m.page.click('#makoBuildModeCancel'); };
      const end = async () => { S.pageErrors.push(...m.pageErrors); await m.close(); };
      const plant = () => m.app.evaluate(({ ipcMain }, ends) => {
        ipcMain.removeHandler('build-mode-get');
        ipcMain.handle('build-mode-get', () => ({ ok: true, mode: 'full_tilt', label: 'Full tilt', ends, line: `Full tilt until ${ends}`, notice: null, lanes: 6 }));
      }, S.ends.alpha);

      m = await ctx.launch();
      await settle();
      S.first = await chip();
      await m.page.click('#makoBuildMode');
      S.steadyAsksDate = await m.page.isVisible('#makoBuildModeEnds');
      await m.page.selectOption('#makoBuildModeSelect', 'full_tilt');
      await save();
      S.noDate = await result();
      await picture('refused');
      await m.page.fill('#makoBuildModeEnds', '2020-01-01');
      await m.page.click('#makoBuildModeSave');
      await until(async () => /passed/.test(await result()), 5000);
      S.pastDate = await result();
      S.fileAfterRefusals = fs.existsSync(file);

      await m.page.fill('#makoBuildModeEnds', S.ends.alpha);
      // Tab goes over the month, day and year to the calendar's own icon; Enter there is the browser's.
      await m.page.focus('#makoBuildModeEnds');
      for (let i = 0; i < 3; i++) await m.page.keyboard.press('Tab');
      await m.page.keyboard.press('Enter');
      await sleep(500);
      S.icon = { open: await isOpen(), saved: fs.existsSync(file) };
      await m.page.keyboard.press('Escape'); // closes the calendar, or the dialog when none shows
      await sleep(300);
      if (!(await isOpen())) await setMode('full_tilt', S.ends.alpha);
      await m.page.focus('#makoBuildModeEnds');
      await m.page.keyboard.press('Enter');
      await until(async () => !(await isOpen()), 3000);
      S.dialogAfterEnter = await isOpen();
      if (S.dialogAfterEnter) await save();
      S.set.alpha = await chip();
      await picture('full-tilt');
      // Enter held down, on the same date: it saves once and doesn't open the dialog again.
      await setMode('full_tilt', S.ends.alpha);
      await m.page.focus('#makoBuildModeEnds');
      for (let i = 0; i < 10; i++) { await m.page.keyboard.down('Enter'); await sleep(40); }
      await m.page.keyboard.up('Enter');
      await sleep(300);
      S.heldEnter = { open: await isOpen(), text: (await chip()).text };
      await closeDialog();
      const before = fs.readFileSync(file, 'utf8');
      // Off picked in the open list with Enter, and Enter on the closed list: neither saves.
      await m.page.click('#makoBuildMode');
      await m.page.focus('#makoBuildModeSelect');
      for (const key of ['Space', 'ArrowDown', 'Enter', 'Enter']) { await m.page.keyboard.press(key); await sleep(300); }
      S.listEnter = { open: await isOpen(), kept: fs.readFileSync(file, 'utf8') === before };
      await closeDialog();
      await setMode('off');
      await m.page.keyboard.press('Escape');
      await until(async () => !(await isOpen()), 3000);
      S.escKeeps = !(await isOpen()) && (await chip()).text === S.set.alpha.text && fs.readFileSync(file, 'utf8') === before;
      await closeDialog();
      if (planted) await plant();

      for (const name of ['beta', ODD]) {
        const shown = await choose(name);
        if (name === 'beta') S.betaBefore = shown;
        await setMode('off', S.ends[name]);
        await save();
        S.set[name] = await chip();
        await picture(name === 'beta' ? 'beta' : 'odd-name');
        await closeDialog();
      }
      const args = [path.join(__dirname, '..', 'build-mode-read.js'), '--file', file];
      for (const n of names) args.push('--repo', n);
      const read = helpers.spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 20000 });
      // 1: no mode was given as applied, so its answer is "not ready".
      if (read.error || read.status !== 1) throw new Error(`build-mode-read.js: ${read.error ? read.error.message : `exit ${read.status} ${read.signal || ''} ${read.stderr || read.stdout}`}`.slice(0, 300));
      S.reader = JSON.parse(read.stdout).repos.map((r) => [r.inForce, r.ends]);
      await end();

      m = await ctx.launch();
      if (planted) await plant();
      S.restarted = {};
      for (const name of ['beta', ODD, 'alpha']) S.restarted[name] = await choose(name);
      // Mako's own clock, five days on: the end day is over.
      await m.app.evaluate((_electron, ms) => {
        const Real = Date;
        globalThis.Date = class extends Real {
          constructor(...a) { if (a.length) super(...a); else super(Real.now() + ms); }
          static now() { return Real.now() + ms; }
        };
      }, 5 * DAY_MS);
      await reread();
      await until(async () => /notice/.test((await chip()).text), 3000);
      S.passed = await chip();
      await picture('ended');

      const whole = fs.readFileSync(file, 'utf8');
      const broken = whole.slice(0, whole.length >> 1);
      fs.writeFileSync(file, broken);
      await reread();
      await until(async () => /could not be read/.test((await chip()).title), 3000);
      S.damaged = { chip: await chip() };
      await setMode('steady');
      await save();
      S.damaged.result = await result();
      S.damaged.kept = fs.readFileSync(file, 'utf8') === broken;
      await picture('damaged');
      await closeDialog();
      await end();

      // As if Mako had been closed since: the end day in the file is over when it starts.
      const doc = JSON.parse(whole);
      S.endedOn = day(-3);
      doc.repos.alpha.ends = S.endedOn;
      ctx.writeJson(file, doc);
      m = await ctx.launch();
      if (planted) { await plant(); await reread(); }
      await settle();
      S.startedLate = await chip();
      await end();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems };
