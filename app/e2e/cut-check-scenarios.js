'use strict';
// S74 (a): the cut-check scenarios run by app/e2e/cut-checks.js. Each names the BLUE-CHECKLIST.md
// steps it covers (the 16 PC checks Blue cut on 2026-12-01, D-095; issue #388's table) and checks
// what Blue would have looked at, as far as a GitHub Windows runner can. What a runner can't do (a
// real microphone, Claude sign-in, real hooks) stays in the PR's "not covered" line and in S74 (b).
//
// Every scenario gets `ctx` from cut-checks.js: its own temporary folders (ctx.paths), seeds
// (ctx.repo, ctx.writeSettings, ctx.writeJson), ctx.launch() for a real Mako copy, and ctx.check().

const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;
const STEP_MS = 20000;
// How long a "nothing started" check watches before it passes.
const MAXIMUM_WATCH_MS = 5000;

// What the cut checks name, written out so a scenario never takes its expected value from the code
// it tests. BLUE-CHECKLIST.md step 29 (the Mako bundle) and step 41 (Pause runner).
const EXPECTED_BUNDLE = [
  { label: 'Claude desktop', url: 'claude://claude.ai/new' },
  { label: 'Codex app', url: 'codex://threads/new' },
  { label: 'Mako PRs', url: 'https://github.com/ABlueAI/AgentCommandCenter/pulls' },
  { label: 'Project board', url: 'https://github.com/users/ABlueAI/projects' },
  { label: 'Obsidian vault', url: 'obsidian://open' },
  { label: 'Hermes docs', url: 'https://hermes-agent.nousresearch.com/docs/' },
  { label: 'Dodaios docs', url: 'https://github.com/Dodaios/Dodaios/tree/main/docs' },
];
const EXPECTED_ROUTINES_URL = 'https://claude.ai/code/routines';

// ---- shared page helpers ---------------------------------------------------------------------------

// The view buttons of the control room ("Agents", "Terminals", "Library", "Logs").
async function openView(m, tab) {
  await m.page.click(`.tab[data-tab="${tab}"]`);
  await m.waitFor((t) => {
    const b = document.querySelector(`.tab[data-tab="${t}"]`);
    return !!b && b.classList.contains('active');
  }, tab, `the ${tab} view`);
}

// Record what main would hand to the operating system instead of opening it.
async function stubOpenExternal(m) {
  await m.app.evaluate(({ shell }) => {
    globalThis.__makoE2eOpened = [];
    shell.openExternal = async (url) => { globalThis.__makoE2eOpened.push(String(url)); };
  });
  return () => m.app.evaluate(() => globalThis.__makoE2eOpened.slice());
}

// Chromium probes permissions while a page loads; media-permission-policy.js denies those checks
// and logs each kind once, by design (its decideMediaCheck comment). Only these lines are expected;
// any other [main error] line fails the scenario. Requests (getUserMedia itself) are never excused.
// Chromium's page-load permission probes, which media-permission-policy.js denies by design. A
// policy-error (the policy itself threw) is never excused.
const EXPECTED_MAIN_ERRORS = [/^\[main error\] \[audio-permission\] denied check: (?!policy-error\b)[a-z-]+( \([a-z-]+\))?$/];
// S73: the agent list asks `gh` for pull-request data in the background whenever a repository is
// selected. A test profile has no gh sign-in, so Mako says so once per repository by design (the
// failure is cached for 5 minutes) and the list works without it. Only that exact line is excused,
// and only once per repository: a repeat is reported by mainErrors() like any other line.
// A test profile has no gh sign-in, and its repositories have no origin on github.com: main says once
// per repository what of the PR data it could not read (fix four, item 3, main.js fetchAgentPrsWithoutGh).
// Only the reason a test repository gives (no fetched default branch, GitHub unreachable) is excused.
const NO_PR_DATA = /^\[main error\] \[TIMING \+\d+ms\] agent-prs: PR data for ([^\s()]+) is incomplete: [^\r\n]* \(git: (?:ok|no-default-branch, [^;\r\n]*); GitHub: network-error\)$/;
// Wait until at least `count` links were handed to the stub (or 5 seconds pass), and return them all.
async function waitForOpened(opened, count) {
  const end = Date.now() + 5000;
  let list = await opened();
  while (list.length < count && Date.now() < end) { await new Promise((r) => setTimeout(r, 100)); list = await opened(); }
  return list;
}

async function mainErrors(m, alsoExpected) {
  const log = await m.log();
  const ok = EXPECTED_MAIN_ERRORS.concat(alsoExpected || []);
  const prDataSaid = new Set();
  return log.split(/\r?\n/).filter((l) => {
    if (!l.startsWith('[main error]') || ok.some((re) => re.test(l))) return false;
    const noPrData = NO_PR_DATA.exec(l);
    if (noPrData && !prDataSaid.has(noPrData[1])) { prDataSaid.add(noPrData[1]); return false; }
    return true;
  });
}

function sessionRecord(sessionId, worktree, ageMs, extra) {
  const at = new Date(Date.now() - ageMs).toISOString();
  return Object.assign({
    sessionId, paneId: null, role: null, cli: 'claude', worktree,
    startedAt: new Date(Date.now() - ageMs - 60000).toISOString(),
    stoppedAt: at, stopReason: 'mako-closed', offered: false,
  }, extra || {});
}

// ---- the scenarios ----------------------------------------------------------------------------------

// Step 40: what each local authority level passes to a Claude pane (AGENTS.md "Authority levels";
// docs/AUTHORITY-LEVELS.md, whose table #457 changed to path-scoped rules). Written out here, not
// read from authority-level.js, so a change there has to change this check too. Every level also
// denies the safe-phrase hash file (S79, docs/COMPOSER-CONTRACTS.md "The safe phrase"), in the
// pane's one list. app/authority-level.test.js checks this table against authorityArgs() in the
// ordinary suite, so a drift fails `npm test` and not only the Windows E2E job (#643).
const PHRASE = 'Read(//**/mako-safe-phrase.json),Edit(//**/mako-safe-phrase.json)';
const EXPECTED_LEVEL_ARGS = Object.freeze({
  minimum: Object.freeze({ mode: 'plan', allowed: 'Read(/**),TodoWrite', disallowed: `Edit,Write,NotebookEdit,${PHRASE}` }),
  medium: Object.freeze({ mode: 'acceptEdits', allowed: 'Read(/**),TodoWrite,Edit(/**)', disallowed: PHRASE }),
  high: Object.freeze({ mode: 'auto', allowed: 'Read(/**),TodoWrite,Edit(/**)', disallowed: PHRASE }),
});

const SCENARIOS = [
  {
    id: 'window-and-dictation',
    steps: [97, 15],
    title: 'the window keeps sandbox on and webview off, and dictation captures from a (fake) microphone',
    async run(ctx) {
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const m = await ctx.launch({ fakeMedia: true });
      ctx.check('the dev copy booted to its build label', /^Mako \(dev\)/.test(m.title), m.title);
      const prefs = await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .filter((w) => /\/renderer\/index\.html$/.test(w.webContents.getURL().replace(/\\/g, '/')))
        .map((w) => {
          const p = w.webContents.getLastWebPreferences() || {};
          return { sandbox: p.sandbox, webviewTag: p.webviewTag, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration };
        }));
      ctx.check('exactly one main window shows the trusted page', prefs.length === 1, JSON.stringify(prefs));
      const p = prefs[0] || {};
      ctx.check('its webPreferences have sandbox: true', p.sandbox === true, JSON.stringify(p));
      ctx.check('its webPreferences have webviewTag: false', p.webviewTag === false, JSON.stringify(p));
      ctx.check('its webPreferences have contextIsolation: true and nodeIntegration: false',
        p.contextIsolation === true && p.nodeIntegration === false, JSON.stringify(p));

      // Dictation needs a pane to type into: a plain shell pane in the seeded repo.
      await openView(m, 'terminals');
      await m.page.click('#newTermShell');
      const paneUp = await m.waitFor(() => !!document.querySelector('#terminalGrid .xterm, #terminalDock .xterm'), null, 'a shell pane')
        .then(() => true, () => false);
      ctx.check('a shell pane opened for dictation to type into', paneUp, (await m.log()).slice(-400));
      if (!paneUp) return;
      await m.page.click('#terminalGrid .xterm, #terminalDock .xterm');
      await m.page.click('#sttMic');
      const recording = await m.waitFor(() => /^recording/.test((document.getElementById('sttStatus') || {}).textContent || ''), null, 'recording')
        .then(() => true, () => false);
      const status = await m.page.evaluate(() => (document.getElementById('sttStatus') || {}).textContent || '');
      ctx.check('Dictate opened the microphone and started recording', recording, `status "${status}"`);
      const log = await m.log();
      ctx.check('no "microphone unavailable" refusal', !/microphone unavailable/.test(log + status), status);
      const errs = await mainErrors(m);
      ctx.check('no [main error] line in Logs (beyond the permission-probe denials the policy expects)', errs.length === 0, errs.join(' | '));
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    },
  },
  {
    id: 'three-tab-shell',
    steps: [81],
    title: 'the three tabs, Ctrl K to Logs, Esc, a repo emblem, and the old-layout setting held after a restart',
    async run(ctx) {
      const alpha = ctx.repo('alpha');
      const beta = ctx.repo('beta');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: alpha });
      let m = await ctx.launch();
      const root = () => m.page.evaluate(() => ({
        layout: document.documentElement.getAttribute('data-mako-layout'),
        tab: document.documentElement.getAttribute('data-mako-tab'),
        selected: (document.querySelector('[role=tab][aria-selected=true]') || {}).id || null,
      }));
      ctx.check('it opens in the three-tab layout on the control room', JSON.stringify(await root()) === JSON.stringify({ layout: 'tabs', tab: 'control', selected: 'makoTab-control' }), JSON.stringify(await root()));
      for (const t of ['brain', 'aquarium', 'control']) {
        await m.page.click(`#makoTab-${t}`);
        const r = await root();
        const panelShown = await m.page.locator(`[role=tabpanel][aria-labelledby="makoTab-${t}"]`).first().isVisible();
        ctx.check(`clicking the ${t} tab selects it and shows its panel`, r.tab === t && r.selected === `makoTab-${t}` && panelShown, JSON.stringify(Object.assign(r, { panelShown })));
      }

      await m.page.keyboard.press('Control+K');
      const paletteOpen = await m.waitFor(() => {
        const b = document.getElementById('makoPaletteBackdrop');
        return b && !b.hidden && document.activeElement === document.getElementById('makoPaletteInput');
      }, null, 'the palette').then(() => true, () => false);
      ctx.check('Ctrl K opens the command palette with the cursor in it', paletteOpen);
      await m.page.keyboard.type('logs');
      const first = await m.page.evaluate(() => (document.querySelector('#makoPaletteList [aria-selected=true]') || {}).textContent || '');
      ctx.check('typing "logs" puts "Open Logs" first', /Open Logs/.test(first), first);
      await m.page.keyboard.press('Enter');
      const onLogs = await m.waitFor(() => {
        const b = document.querySelector('.tab[data-tab="logs"]');
        const closed = document.getElementById('makoPaletteBackdrop').hidden;
        return closed && b && b.classList.contains('active') && document.getElementById('logView').offsetParent !== null;
      }, null, 'the Logs view').then(() => true, () => false);
      ctx.check('Enter closes the palette and lands on Logs', onLogs);
      await m.page.keyboard.press('Control+K');
      await m.waitFor(() => !document.getElementById('makoPaletteBackdrop').hidden, null, 'the palette again');
      await m.page.keyboard.press('Escape');
      const escClosed = await m.waitFor(() => document.getElementById('makoPaletteBackdrop').hidden, null, 'Esc')
        .then(() => true, () => false);
      ctx.check('Esc closes the palette', escClosed);

      const emblem = m.page.locator('#makoRail button[aria-label="beta"]');
      ctx.check('the emblem rail shows a button for each repo', await m.page.locator('#makoRail button.mk-emblem').count() === 2);
      await emblem.click();
      const switched = await m.waitFor((want) => document.getElementById('repoSelect').value === want, beta, 'the repo switch')
        .then(() => true, () => false);
      ctx.check('clicking the "beta" emblem switches the repo picker to beta', switched,
        await m.page.evaluate(() => document.getElementById('repoSelect').value));
      const current = await m.page.getAttribute('#makoRail button[aria-label="beta"]', 'aria-current');
      ctx.check('the beta emblem is marked current', current === 'true', current);

      await m.page.click('#makoSettingsOpen');
      await m.page.check('#makoOldLayout');
      const oldNow = await m.waitFor(() => document.documentElement.getAttribute('data-mako-layout') === 'old', null, 'the old layout')
        .then(() => true, () => false);
      ctx.check('ticking "Use the old layout" switches to the old layout at once', oldNow);
      const saved = await m.waitFor(() => /Old layout on/.test(document.getElementById('makoLayoutStatus').textContent), null, 'the save')
        .then(() => true, () => false);
      ctx.check('the setting says it was saved', saved);
      await m.close();
      let stored = null;
      try { stored = ctx.readSettings().uiLayout; } catch (e) { stored = `unreadable: ${e.message}`; }
      ctx.check('settings.json holds uiLayout "old"', stored === 'old', stored);

      m = await ctx.launch();
      const after = await root();
      ctx.check('after a restart it opens in the old layout', after.layout === 'old', JSON.stringify(after));
      ctx.check('after a restart the tab bar is hidden', !(await m.page.locator('#makoTab-control').isVisible()));
      await m.page.keyboard.press('Control+K');
      const paletteInOld = await m.waitFor(() => !document.getElementById('makoPaletteBackdrop').hidden, null, 'the palette in the old layout')
        .then(() => true, () => false);
      ctx.check('Ctrl K still works in the old layout', paletteInOld);
      await m.page.keyboard.press('Escape');
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    },
  },
  {
    id: 'idle-sessions-and-resume-offer',
    steps: [83, 44],
    title: 'the daily idle-sessions list, a done-when that holds after a restart, and Not now on the Resume offer',
    async run(ctx) {
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const a = '11111111-1111-4111-8111-111111111111';
      const b = '22222222-2222-4222-8222-222222222222';
      const memory = path.join(ctx.userData(), 'session-memory.json');
      const first = sessionRecord(a, repo, 4 * DAY_MS);
      // Both records share one stop time, so main offers them as one batch (session-memory.js).
      ctx.writeJson(memory, { version: 1, records: [first, Object.assign({}, first, { sessionId: b, role: 'builder' })] });

      let m = await ctx.launch();
      await openView(m, 'terminals');
      const listed = await m.waitFor(() => document.querySelectorAll('#hygieneHost .hygiene-row').length === 2, null, 'the idle list')
        .then(() => true, () => false);
      const rows = await m.page.$$eval('#hygieneHost .hygiene-row', (ns) => ns.map((n) => n.textContent));
      ctx.check('the Terminals tab lists both sessions idle 3 days or more', listed, JSON.stringify(rows));
      const head = await m.page.evaluate(() => (document.querySelector('#hygieneHost .hygiene-head') || {}).textContent || '');
      ctx.check('its heading says "2 Claude sessions have been idle 3 days or more."', /2 Claude sessions have been idle 3 days or more\./.test(head), head);
      ctx.check('the Claude row reads "Claude · alpha", idle 4 days, waiting, owner Blue (assumed)',
        rows.some((r) => /^Claude · alpha/.test(r) && /idle 4 days · waiting for Resume or Start fresh · owner Blue \(assumed\)/.test(r) && /No done-when set/.test(r)), JSON.stringify(rows));
      ctx.check('the builder row names the Builder role', rows.some((r) => /Builder · alpha/.test(r)), JSON.stringify(rows));

      const offered = await m.page.$$eval('#resumeHost button', (ns) => ns.map((n) => n.textContent));
      ctx.check('the Resume or Start fresh offer lists both panes', offered.filter((t) => t === 'Resume').length === 2
        && offered.filter((t) => t === 'Start fresh').length === 2 && offered.includes('Not now'), JSON.stringify(offered));

      const row = m.page.locator('#hygieneHost .hygiene-row', { hasText: 'Claude · alpha' });
      await row.locator('input.hygiene-done-when').fill('the PR is merged');
      await row.locator('button', { hasText: 'Save' }).click();
      const savedRow = await m.waitFor(() => Array.from(document.querySelectorAll('#hygieneHost .hygiene-row'))
        .some((r) => /Claude · alpha/.test(r.textContent) && /Done when: the PR is merged/.test(r.textContent)), null, 'the saved done-when')
        .then(() => true, () => false);
      ctx.check('Save shows "Done when: the PR is merged" on the row', savedRow);
      await m.close();
      const rec = ctx.readJson(memory).records.find((r) => r.sessionId === a) || {};
      ctx.check('session-memory.json holds the done-when', rec.doneWhen === 'the PR is merged', JSON.stringify(rec));

      m = await ctx.launch();
      await openView(m, 'terminals');
      const held = await m.waitFor(() => Array.from(document.querySelectorAll('#hygieneHost .hygiene-row'))
        .some((r) => /Claude · alpha/.test(r.textContent) && /Done when: the PR is merged/.test(r.textContent)
          && r.querySelector('input').value === 'the PR is merged'), null, 'the done-when after a restart')
        .then(() => true, () => false);
      ctx.check('after a restart the row still shows the done-when', held);

      await m.page.click('#resumeHost button:text-is("Not now")');
      const gone = await m.waitFor(() => !document.querySelector('#resumeHost button'), null, 'the offer closing')
        .then(() => true, () => false);
      ctx.check('Not now closes the offer', gone);
      // Each dismissal is one IPC: wait until main has written both before closing.
      for (const until = Date.now() + STEP_MS; Date.now() < until;) {
        if (ctx.readJson(memory).records.every((r) => r.offered === true)) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      await m.close();
      const after = ctx.readJson(memory).records;
      ctx.check('session-memory.json marks both sessions answered', after.length === 2 && after.every((r) => r.offered === true), JSON.stringify(after.map((r) => r.offered)));

      m = await ctx.launch();
      await openView(m, 'terminals');
      // Main answers the boot's offer request with "[session-memory] resume offer: N pane(s)" on its
      // console: wait for that answer, so "no buttons" below is checked after the offer step ran.
      let offerLine = null;
      for (const until = Date.now() + STEP_MS; !offerLine && Date.now() < until;) {
        offerLine = (m.mainOut.match(/\[session-memory\] resume offer: (\d+) pane\(s\)/) || [])[0] || null;
        if (!offerLine) await new Promise((r) => setTimeout(r, 250));
      }
      ctx.check('after a restart main answers the offer with nothing to offer', offerLine === '[session-memory] resume offer: 0 pane(s)', offerLine || 'no answer');
      await m.page.waitForTimeout(500);
      const again = await m.page.$$eval('#resumeHost button', (ns) => ns.length);
      ctx.check('after a restart, Not now held: no Resume offer', again === 0, `${again} button(s)`);
      const log = await m.log();
      ctx.check('Logs say nothing is offered', !/\[resume\] \d+ Claude pane\(s\) were open/.test(log));
      ctx.check('Logs show the offer step read session memory', !/\[resume\] could not read what to offer/.test(log));
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    },
  },
  {
    id: 'quick-links-bundle',
    steps: [29],
    title: 'Manage, + Add Mako bundle, Save: the seven links show, held after a restart, and each opens its own target',
    async run(ctx) {
      // The expected links are written out here (checklist step 29), not read back from Mako, so a
      // wrong label or URL in quick-links-view.js fails this scenario.
      const { BUNDLE_ENTRIES } = require('../renderer/quick-links-view.js');
      const mako = JSON.stringify(BUNDLE_ENTRIES.map((e) => [e.label, e.url]));
      ctx.check('Mako\'s bundle is the seven links of checklist step 29',
        mako === JSON.stringify(EXPECTED_BUNDLE.map((e) => [e.label, e.url])), mako);
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      let m = await ctx.launch();
      await m.waitFor(() => !document.getElementById('quickLinksManage').disabled, null, 'Quick Links loading');
      const before = await m.page.$$eval('#quickLinksList button.ql-open', (ns) => ns.map((n) => n.textContent));
      await m.page.click('#quickLinksManage');
      await m.page.click('#quickLinksAddBundle');
      await m.page.click('#quickLinksSave');
      const want = EXPECTED_BUNDLE.map((e) => e.label);
      const shown = await m.waitFor((labels) => {
        const have = Array.from(document.querySelectorAll('#quickLinksList button.ql-open')).map((n) => n.textContent);
        return labels.every((l) => have.includes(l)) && !document.getElementById('quickLinksList').classList.contains('hidden');
      }, want, 'the saved bundle').then(() => true, () => false);
      const after = await m.page.$$eval('#quickLinksList button.ql-open', (ns) => ns.map((n) => n.textContent));
      ctx.check('after Save the list shows all seven bundle links', shown, JSON.stringify(after));
      ctx.check('the links that were there before are kept', before.every((l) => after.includes(l)), JSON.stringify({ before, after }));
      await m.close();

      m = await ctx.launch();
      await m.waitFor(() => !document.getElementById('quickLinksManage').disabled, null, 'Quick Links loading');
      const reloaded = await m.page.$$eval('#quickLinksList button.ql-open', (ns) => ns.map((n) => n.textContent));
      ctx.check('after a restart the seven links are still there', want.every((l) => reloaded.includes(l)), JSON.stringify(reloaded));
      const opened = await stubOpenExternal(m);
      for (const e of EXPECTED_BUNDLE) {
        const n = (await opened()).length;
        let button = null;
        for (const b of await m.page.$$('#quickLinksList button.ql-open')) {
          if ((await b.textContent()) === e.label) { button = b; break; }
        }
        ctx.check(`a "${e.label}" button is shown`, button !== null);
        if (!button) continue;
        await button.click();
        const got = (await waitForOpened(opened, n + 1))[n];
        ctx.check(`"${e.label}" opens ${e.url}`, got === e.url, got);
      }
      const errs = await mainErrors(m);
      ctx.check('no [main error] line in Logs', errs.length === 0, errs.join(' | '));
    },
  },
  {
    id: 'usage-warning',
    steps: [41],
    title: 'a usage file at 95% shows the red "90%+ used" warning, and Pause runner opens the routines page',
    async run(ctx) {
      const usageFile = require('../usage/usage-file.js');
      const file = usageFile.defaultUsageFilePath({ env: { LOCALAPPDATA: ctx.paths.local }, homedir: ctx.paths.home, platform: process.platform });
      const nowS = Math.floor(Date.now() / 1000);
      ctx.writeJson(file, {
        v: usageFile.SNAPSHOT_VERSION, captured_at: Date.now(),
        five_hour: { used_percentage: 95, resets_at: nowS + 2 * 3600 },
        seven_day: { used_percentage: 40, resets_at: nowS + 3 * 86400 },
      });
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const m = await ctx.launch();
      const warned = await m.waitFor(() => document.getElementById('usagePanel').classList.contains('usage-warn'), null, 'the usage warning')
        .then(() => true, () => false);
      const view = await m.page.evaluate(() => ({
        five: document.getElementById('usageFive').textContent,
        note: document.getElementById('usageNote').textContent,
        visible: document.getElementById('usagePanel').offsetParent !== null,
      }));
      ctx.check('the usage panel turns to its warning style', warned, JSON.stringify(view));
      ctx.check('it is on screen', view.visible === true);
      ctx.check('the five-hour figure reads 95%', /95%/.test(view.five), view.five);
      ctx.check('the note says "⚠ 90%+ used: pause the runner"', view.note === '⚠ 90%+ used: pause the runner', view.note);
      const log = await m.log();
      ctx.check('Logs record the warning once', (log.match(/\[usage\] .*90% or more of a plan limit used/g) || []).length === 1, log.slice(-300));
      const opened = await stubOpenExternal(m);
      await m.page.click('#usageRoutines');
      const list = await waitForOpened(opened, 1);
      // Written out here (checklist step 41), not read from usage-view.js, so a wrong URL there fails.
      ctx.check(`Pause runner opens ${EXPECTED_ROUTINES_URL}`, list.length === 1 && list[0] === EXPECTED_ROUTINES_URL, JSON.stringify(list));
    },
  },
  {
    id: 'stable-and-dev-side-by-side',
    steps: [38],
    title: 'the stable and dev copies run side by side with their own titles and settings',
    async run(ctx) {
      const alpha = ctx.repo('alpha');
      for (const inst of ['dev', 'stable']) ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: alpha }, inst);
      const dev = await ctx.launch({ instance: 'dev' });
      const stable = await ctx.launch({ instance: 'stable' });
      ctx.check('the dev copy is titled "Mako (dev) …"', /^Mako \(dev\) /.test(dev.title), dev.title);
      ctx.check('the stable copy is titled "Mako …" without "(dev)"', /^Mako /.test(stable.title) && !/\(dev\)/.test(stable.title), stable.title);
      const ud = async (m) => m.app.evaluate(({ app }) => app.getPath('userData'));
      const devUd = await ud(dev);
      const stableUd = await ud(stable);
      ctx.check('each copy keeps its own settings folder', devUd !== stableUd && path.basename(devUd) === 'command-center-dev'
        && path.basename(stableUd) === 'command-center', `${devUd} | ${stableUd}`);
      const startedAsDev = await stable.app.evaluate(() => process.argv.includes('--dev-instance'));
      ctx.check('the stable copy was started without --dev-instance', startedAsDev === false);

      await dev.page.click('#makoSettingsOpen');
      await dev.page.check('#makoOldLayout');
      await dev.waitFor(() => /Old layout on/.test(document.getElementById('makoLayoutStatus').textContent), null, 'the dev save');
      ctx.check('the dev copy saved the old layout', ctx.readSettings('dev').uiLayout === 'old');
      ctx.check('the stable copy\'s settings.json did not change', ctx.readSettings('stable').uiLayout === undefined, JSON.stringify(ctx.readSettings('stable')));
      await stable.page.reload();
      await stable.waitFor(() => !!document.documentElement.getAttribute('data-mako-layout'), null, 'the stable reload');
      const stableLayout = await stable.page.evaluate(() => document.documentElement.getAttribute('data-mako-layout'));
      ctx.check('the stable copy still shows the three-tab layout after a reload', stableLayout === 'tabs', stableLayout);
      ctx.check('no uncaught page error in either copy', dev.pageErrors.length + stable.pageErrors.length === 0,
        dev.pageErrors.concat(stable.pageErrors).join(' | '));
    },
  },
  {
    id: 'page-reader-refuses-localhost',
    steps: [76, 89],
    title: 'New Agent > Page refuses https://localhost/, and the deployed fence hook refuses it too',
    skipReason: () => (process.platform === 'win32' ? null : 'needs Windows PowerShell to deploy the roles with scripts/sync-roles.ps1'),
    async run(ctx) {
      // Deploy the roles and the fence hook into the scenario's own profile, as Blue's PC has them.
      const script = path.join(__dirname, '..', '..', 'scripts', 'sync-roles.ps1');
      // Through Mako's shared process boundary: System32's Windows PowerShell, no shell.
      const helpers = require('../helper-programs.js');
      const spawnSync = helpers.spawnSync;
      const r = spawnSync(helpers.path('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { encoding: 'utf8', timeout: 60000, windowsHide: true, env: Object.assign({}, process.env, { USERPROFILE: ctx.paths.home }) });
      const hook = path.join(ctx.paths.home, '.claude', 'hooks', 'fence-write.js');
      const role = path.join(ctx.paths.home, '.claude', 'agents', 'page-reader.md');
      ctx.check('sync-roles.ps1 deployed the page-reader role and the fence hook into the scenario profile',
        r.status === 0 && fs.existsSync(hook) && fs.existsSync(role), `exit ${r.status}: ${String(r.stderr || r.stdout || (r.error && r.error.message) || '').slice(0, 300)}`);

      // Step 89's open half: the DEPLOYED hook, with Mako's own URL check, refuses localhost.
      const policy = path.join(__dirname, '..', 'page-reader.js');
      const hookRun = (url) => spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ tool_name: 'mcp__playwright__browser_navigate', tool_input: { url }, cwd: ctx.paths.root }),
        encoding: 'utf8', timeout: 20000, env: Object.assign({}, process.env, { BLUE_HELM_PAGE_READER_POLICY: policy }),
      });
      for (const url of ['https://localhost/', 'https://127.0.0.1/', 'https://[::1]/']) {
        const h = hookRun(url);
        ctx.check(`the deployed fence hook refuses ${url} ("Blocked by Mako page fence", [fence-page-denied])`,
          h.status === 2 && /Blocked by Mako page fence/.test(h.stderr) && /\[fence-page-denied\]/.test(h.stderr), `exit ${h.status}: ${h.stderr}`);
      }
      const ok = hookRun('https://example.com/');
      ctx.check('the deployed fence hook lets a public page through (https://example.com/)', ok.status === 0, `exit ${ok.status}: ${ok.stderr}`);

      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const m = await ctx.launch();
      await m.waitFor(() => typeof document.getElementById('newAgent').onclick === 'function', null, 'New agent');
      await m.page.click('#newAgent');
      await m.page.click('.role-choices .choice[data-role="page-reader"]');
      await m.page.fill('#taskName', 'https://localhost/');
      const n = m.dialogs.length;
      await m.page.click('#modalCreate');
      const end = Date.now() + STEP_MS;
      while (m.dialogs.length === n && Date.now() < end) await new Promise((res) => setTimeout(res, 100));
      // The one dialog this scenario expects; any other still fails it when the copy closes.
      const d = (m.dialogs.length > n && m.dialogs.splice(n, 1)[0]) || { message: '(no dialog)' };
      ctx.check('Mako refuses with "The Page Reader reads public web pages only, never this PC or your local network."',
        /Could not start the Page Reader/.test(d.message) && /reads public web pages only, never this PC or your local network/.test(d.message), d.message);
      // Logs are flushed on the next animation frame, which the alert() holds back until it is
      // dismissed: wait for the line rather than read the log once.
      const refusedLogged = await m.waitFor(() => /\[page-reader\] refused: page-url-\S+/.test((document.getElementById('logView') || {}).textContent || ''),
        null, 'the [page-reader] refused line').then(() => true, () => false);
      const log = await m.log();
      ctx.check('Logs say "[page-reader] refused: page-url-…"', refusedLogged, log.slice(-300));
      const panes = await m.page.$$eval('#terminalGrid .xterm, #terminalDock .xterm', (ns) => ns.length);
      ctx.check('no pane opened', panes === 0, `${panes} pane(s)`);
    },
  },
  {
    id: 'claude-panes-stub',
    steps: [39, 40, 44],
    title: 'Claude panes with a stub claude: each authority level\'s flags, the session record, Maximum to the cloud, Resume and Start fresh',
    async run(ctx) {
      const calls = ctx.installClaudeStub();
      const main = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main });
      // The Agents grid lists agent worktrees; Claude opens in this one.
      const repo = ctx.agentWorktree(main, 'e2e-task');
      const memory = path.join(ctx.userData(), 'session-memory.json');
      const records = () => (fs.existsSync(memory) ? ctx.readJson(memory).records : []);
      const samePath = (a, b) => {
        // .native expands Windows 8.3 short names (the runner's temp folder has one).
        const f = (p) => { try { p = fs.realpathSync.native(p); } catch { /* compare as given */ } return process.platform === 'win32' ? p.toLowerCase() : p; };
        return typeof a === 'string' && typeof b === 'string' && f(a) === f(b);
      };
      const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      const waitCalls = async (n) => {
        const end = Date.now() + STEP_MS;
        while (calls().length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 150));
        return calls();
      };
      const waitRecord = async (pred) => {
        const end = Date.now() + STEP_MS;
        let rec;
        while (!(rec = records().find(pred)) && Date.now() < end) await new Promise((r) => setTimeout(r, 150));
        return rec;
      };
      // S19 (2026-12-23): the agent's row and card show its real branch status, not "status
      // unavailable". Every request failed on Blue's PC ("execFile is not defined" in main's handler)
      // while every unit test passed, so this reads it from the real window. One changed file makes
      // the expected text exact. A picture of the Agents view goes to --artifacts, pass or fail.
      fs.writeFileSync(path.join(repo, 'e2e-change.txt'), 'changed\n');
      let m = await ctx.launch();
      await openView(m, 'agents');
      const branchShown = await m.waitFor(() => {
        const nodes = [...document.querySelectorAll('#agentGrid .branch-status')];
        return nodes.length > 0 && nodes.every((n) => !['loading', 'error'].includes(n.getAttribute('data-state')));
      }, null, 'the agent\'s branch status').then(() => true, () => false);
      const branchNodes = await m.page.$$eval('.branch-status', (ns) => ns.map((n) => ({ state: n.getAttribute('data-state'), text: n.textContent, title: n.getAttribute('title') })));
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'claude-panes-stub-branch-status.png'), timeout: 10000 });
      }
      ctx.check('the agent card shows a real branch status, not "status unavailable"', branchShown
        && branchNodes.length > 0 && branchNodes.every((n) => n.state !== 'error' && !/status unavailable/.test(n.text)), JSON.stringify(branchNodes));
      ctx.check('it counts the agent\'s one changed file', branchNodes.some((n) => /1 changed/.test(n.text)), JSON.stringify(branchNodes));
      const setLevel = async (level) => {
        await openView(m, 'terminals');
        await m.page.selectOption('#authoritySelect', level);
      };
      const openClaude = async () => {
        await openView(m, 'agents');
        await m.page.click('#agentGrid [data-act="claude"]');
      };

      // Step 40: what each local level passes to the pane (EXPECTED_LEVEL_ARGS above), and step
      // 39: the session record each pane leaves.
      for (const [level, want] of Object.entries(EXPECTED_LEVEL_ARGS)) {
        await setLevel(level);
        const before = calls().length;
        await openClaude();
        const call = (await waitCalls(before + 1))[before];
        if (!ctx.check(`${level}: a Claude pane started the stub claude`, !!call, `${calls().length} call(s)`)) continue;
        const argv = call.argv;
        ctx.check(`${level}: --permission-mode ${want.mode}`, argAfter(argv, '--permission-mode') === want.mode, argv.join(' '));
        ctx.check(`${level}: --allowedTools ${want.allowed}`, argAfter(argv, '--allowedTools') === want.allowed, argv.join(' '));
        ctx.check(`${level}: --disallowedTools ${want.disallowed}`,
          argAfter(argv, '--disallowedTools') === want.disallowed, argv.join(' '));
        ctx.check(`${level}: exactly one --disallowedTools`,
          argv.filter((a) => a === '--disallowedTools').length === 1, argv.join(' '));
        ctx.check(`${level}: the pane runs in the agent's worktree`, samePath(call.cwd, repo), `${call.cwd} vs ${repo}`);
        const sid = argAfter(argv, '--session-id');
        ctx.check(`${level}: Mako gave the pane a --session-id`, UUID.test(sid || ''), argv.join(' '));
        const open = await waitRecord((r) => r.sessionId === sid && r.stoppedAt === null);
        ctx.check(`${level}: session-memory.json records the open pane (Claude, in that worktree)`,
          !!open && open.cli === 'claude' && samePath(open.worktree, repo), JSON.stringify(open || records()));
        await openView(m, 'terminals');
        await m.page.click('#terminalGrid .term-pane .x, #terminalDock .term-pane .x');
        const closed = await waitRecord((r) => r.sessionId === sid && r.stoppedAt !== null);
        ctx.check(`${level}: closing the pane records it as closed`, !!closed && closed.stopReason === 'closed', JSON.stringify(closed || records().find((r) => r.sessionId === sid)));
      }

      // Maximum starts no local Claude pane: it opens a cloud session instead.
      const opened = await stubOpenExternal(m);
      await setLevel('maximum');
      const beforeMax = calls().length;
      const recordsBeforeMax = records().length;
      const panesNow = () => m.page.$$eval('#terminalGrid .term-pane, #terminalDock .term-pane', (ns) => ns.length);
      const panesBeforeMax = await panesNow();
      await openClaude();
      const list = await waitForOpened(opened, 1);
      ctx.check('maximum: opens https://claude.ai/code instead of a pane', list.length === 1 && list[0] === 'https://claude.ai/code', JSON.stringify(list));
      // A pane shows in the page at once and main records the session right after it spawns the
      // shell, long before a cold PowerShell reaches the stub; so watch all three for a while.
      let maxStarted = null;
      for (const until = Date.now() + MAXIMUM_WATCH_MS; !maxStarted && Date.now() < until;) {
        const [p, r, c] = [await panesNow(), records().length, calls().length];
        if (p > panesBeforeMax || r > recordsBeforeMax || c > beforeMax) maxStarted = `${p - panesBeforeMax} pane(s), ${r - recordsBeforeMax} record(s), ${c - beforeMax} stub call(s)`;
        else await new Promise((res) => setTimeout(res, 200));
      }
      ctx.check('maximum: no local pane, session record or claude started', maxStarted === null, maxStarted);
      await m.close();
      ctx.check('the level is saved in settings.json', ctx.readSettings().authority === 'maximum', JSON.stringify(ctx.readSettings()));

      m = await ctx.launch();
      await openView(m, 'terminals');
      const shown = await m.page.inputValue('#authoritySelect');
      ctx.check('after a restart the level is still Maximum', shown === 'maximum', shown);

      // Step 44: two panes open when Mako closes come back as one Resume or Start fresh offer.
      await setLevel('medium');
      const base = calls().length;
      await openClaude();
      await waitCalls(base + 1);
      await openClaude();
      const two = (await waitCalls(base + 2)).slice(base);
      const ids = two.map((c) => argAfter(c.argv, '--session-id'));
      ctx.check('two Claude panes are open', two.length === 2 && ids.every((x) => UUID.test(x || '')), JSON.stringify(ids));
      await m.close();
      const leftOpen = records().filter((r) => ids.includes(r.sessionId));
      ctx.check('closing Mako with them open records "mako-closed"', leftOpen.length === 2 && leftOpen.every((r) => r.stopReason === 'mako-closed'),
        JSON.stringify(leftOpen.map((r) => r.stopReason)));

      m = await ctx.launch();
      await openView(m, 'terminals');
      const rowsUp = await m.waitFor(() => document.querySelectorAll('#resumeHost button').length >= 4, null, 'the offer')
        .then(() => true, () => false);
      ctx.check('after a restart the offer lists both panes', rowsUp, JSON.stringify(await m.page.$$eval('#resumeHost button', (ns) => ns.map((n) => n.textContent))));
      const afterOffer = calls().length;
      await m.page.locator('#resumeHost button:text-is("Resume")').first().click();
      const resumed = (await waitCalls(afterOffer + 1))[afterOffer];
      const resumedId = resumed && argAfter(resumed.argv, '--resume');
      ctx.check('Resume reopens one of them with claude --resume <its session ID>', !!resumed && ids.includes(resumedId),
        resumed ? resumed.argv.join(' ') : 'no call');
      ctx.check('Resume passes no new --session-id', !!resumed && argAfter(resumed.argv, '--session-id') === undefined, resumed ? resumed.argv.join(' ') : '');
      ctx.check('Resume opens it in the same folder', !!resumed && samePath(resumed.cwd, repo), resumed && resumed.cwd);
      const remaining = await m.waitFor(() => document.querySelectorAll('#resumeHost button').length >= 2, null, 'the remaining row')
        .then(() => true, () => false);
      ctx.check('after Resume the other pane is still offered', remaining, JSON.stringify(await m.page.$$eval('#resumeHost button', (ns) => ns.map((n) => n.textContent))));
      await m.page.locator('#resumeHost button:text-is("Start fresh")').first().click();
      const fresh = (await waitCalls(afterOffer + 2))[afterOffer + 1];
      const freshId = fresh && argAfter(fresh.argv, '--session-id');
      const otherId = ids.find((x) => x !== resumedId);
      ctx.check('Start fresh opens the other one with a new --session-id and no --resume',
        !!fresh && UUID.test(freshId || '') && !ids.includes(freshId) && argAfter(fresh.argv, '--resume') === undefined, fresh ? fresh.argv.join(' ') : 'no call');
      const answered = await waitRecord((r) => r.sessionId === otherId && r.offered === true);
      ctx.check('Start fresh stops offering the old session', !!answered, JSON.stringify(records().find((r) => r.sessionId === otherId)));
      const reopened = await waitRecord((r) => r.sessionId === resumedId && r.stoppedAt === null);
      ctx.check('the resumed session\'s record is open again', !!reopened, JSON.stringify(records().find((r) => r.sessionId === resumedId)));
      // S19 (2026-12-23): after the restart, both panes are open in the real window and the agent card
      // still shows a real branch status. Each pane's status badge is checked in the stable copy below:
      // the dev copy's pane-status controller is a stub that sends no view (app/instance-profile.js).
      // Pictures of each view go to --artifacts, pass or fail.
      // Panes are Dockview tabs, and Dockview keeps only the shown tab's content in the page, so each
      // pane is read by clicking its tab. A tab whose content is not a Claude pane (the Library) is skipped.
      const PANES = '#terminalGrid .term-pane, #terminalDock .term-pane';
      const readPanes = async () => {
        const out = [];
        const tabs = await m.page.$$('.dv-tab');
        // The old grid layout has no tabs: every pane is in the page, so one read takes them all.
        for (const tab of (tabs.length ? tabs : [null])) {
          if (tab) { await tab.click(); await new Promise((r) => setTimeout(r, 300)); }
          const shown = await m.page.$$eval('.term-pane', (ps) => ps.filter((p) => p.offsetParent !== null).map((p) => {
            const b = p.querySelector('.pane-status-badge');
            return { name: ((p.querySelector('.name') || {}).textContent || ''),
              badge: b ? { state: b.getAttribute('data-pane-status'), title: b.getAttribute('title') } : null };
          }));
          out.push(...shown.filter((x) => /^claude · /.test(x.name)));
        }
        return { tabs: tabs.length, panes: out };
      };
      const paneFacts = async () => ({
        anywhere: await m.page.$$eval('.term-pane', (ns) => ns.map((n) => `${(n.querySelector('.name') || {}).textContent || '?'}@${(n.parentElement || {}).id || (n.parentElement || {}).className || '?'}`)),
        stubCalls: calls().length,
        log: ((await m.log()).match(/^\[(pty|resume|pane-status)[^\n]*/gm) || []).slice(-12),
      });
      await openView(m, 'terminals');
      await m.waitFor((sel) => document.querySelectorAll(sel).length >= 1, PANES, 'a pane after the restart').catch(() => {});
      const devPanes = await readPanes();
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'claude-panes-stub-after-restart-panes.png'), timeout: 10000 });
      }
      ctx.check('after the restart both panes are open, each in its own tab (the resumed one and the fresh one)', devPanes.panes.length === 2,
        JSON.stringify({ devPanes, facts: await paneFacts() }));
      await openView(m, 'agents');
      const branchAgain = await m.waitFor(() => {
        const nodes = [...document.querySelectorAll('#agentGrid .branch-status')];
        return nodes.length > 0 && nodes.every((n) => !['loading', 'error'].includes(n.getAttribute('data-state')));
      }, null, 'the agent\'s branch status after the restart').then(() => true, () => false);
      const branchAfter = await m.page.$$eval('#agentGrid .branch-status', (ns) => ns.map((n) => ({ state: n.getAttribute('data-state'), text: n.textContent, title: n.getAttribute('title') })));
      if (ctx.opts.artifactsDir) {
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'claude-panes-stub-after-restart-agents.png'), timeout: 10000 });
      }
      ctx.check('after the restart the agent card still shows a real branch status, not "status unavailable"', branchAgain
        && branchAfter.length > 0 && branchAfter.every((n) => n.state !== 'error' && !/status unavailable/.test(n.text)), JSON.stringify(branchAfter));
      ctx.check('after the restart it still counts the agent\'s one changed file', branchAfter.some((n) => /1 changed/.test(n.text)), JSON.stringify(branchAfter));
      // A test profile holds no ABlueAgent token, and Mako says so once on an agent pane (S06).
      const NO_TOKEN = /^\[main error\] Agent pane started WITHOUT the ABlueAgent token: /;
      ctx.check('Logs warn once that the agent pane has no ABlueAgent token (none in a test profile)',
        ((await m.log()).match(/Agent pane started WITHOUT the ABlueAgent token/g) || []).length === 1);
      const errs = await mainErrors(m, [NO_TOKEN]);
      ctx.check('no other [main error] line in Logs', errs.length === 0, errs.join(' | '));
      await m.close();

      // S19 (2026-12-23): the same restart in the stable copy, the one Blue runs, whose real
      // pane-status controller gives every pane a view. With the hooks not set up in this profile,
      // the true state of each resumed or restarted pane is `unknown`, because it was opened without
      // them (pane-status-controller.js refuseEnrollment). A pane with no badge, or with a state
      // carried over from before the restart, fails here.
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' }, 'stable');
      const stableMemory = path.join(ctx.userData('stable'), 'session-memory.json');
      const stableRecords = () => (fs.existsSync(stableMemory) ? ctx.readJson(stableMemory).records : []);
      m = await ctx.launch({ instance: 'stable' });
      await setLevel('medium');
      const sBase = calls().length;
      await openClaude();
      await waitCalls(sBase + 1);
      await openClaude();
      const sTwo = (await waitCalls(sBase + 2)).slice(sBase);
      const sIds = sTwo.map((c) => argAfter(c.argv, '--session-id'));
      ctx.check('stable: two Claude panes are open', sTwo.length === 2 && sIds.every((x) => UUID.test(x || '')), JSON.stringify(sIds));
      await m.close();
      ctx.check('stable: closing Mako with them open records "mako-closed"',
        stableRecords().filter((r) => sIds.includes(r.sessionId) && r.stopReason === 'mako-closed').length === 2, JSON.stringify(stableRecords().map((r) => r.stopReason)));
      m = await ctx.launch({ instance: 'stable' });
      await openView(m, 'terminals');
      const sOffer = await m.waitFor(() => document.querySelectorAll('#resumeHost button').length >= 4, null, 'the stable offer')
        .then(() => true, () => false);
      ctx.check('stable: after a restart the offer lists both panes', sOffer, JSON.stringify(await m.page.$$eval('#resumeHost button', (ns) => ns.map((n) => n.textContent))));
      if (sOffer) {
        const sAfter = calls().length;
        await m.page.locator('#resumeHost button:text-is("Resume")').first().click();
        await waitCalls(sAfter + 1);
        await m.page.locator('#resumeHost button:text-is("Start fresh")').first().click();
        await waitCalls(sAfter + 2);
      }
      await m.waitFor((sel) => document.querySelectorAll(sel).length >= 1, PANES, 'a stable pane after the restart').catch(() => {});
      const stablePanes = await readPanes();
      const badges = stablePanes.panes.map((x) => x.badge);
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'claude-panes-stub-stable-after-restart.png'), timeout: 10000 });
      }
      ctx.check('stable: after the restart each of the two panes shows its own status badge', badges.length === 2 && badges.every(Boolean),
        JSON.stringify({ stablePanes, facts: await paneFacts() }));
      ctx.check('stable: each badge says what is true: unknown, because the pane was opened without the hooks',
        badges.length === 2 && badges.every((b) => b && b.state === 'unknown' && /opened while pane status was not on/.test(b.title || '')), JSON.stringify(badges));
      const sErrs = await mainErrors(m, [NO_TOKEN]);
      ctx.check('stable: no [main error] line in Logs beyond the token warning', sErrs.length === 0, sErrs.join(' | '));
    },
  },
];

module.exports = { SCENARIOS, EXPECTED_LEVEL_ARGS, EXPECTED_MAIN_ERRORS, NO_PR_DATA, EXPECTED_BUNDLE, EXPECTED_ROUTINES_URL, sessionRecord, stubOpenExternal, openView, mainErrors };
