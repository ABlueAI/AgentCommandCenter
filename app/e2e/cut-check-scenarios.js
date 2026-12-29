'use strict';
// S74 (a): the cut-check scenarios run by app/e2e/cut-checks.js. Each names the BLUE-CHECKLIST.md
// steps it covers (the 16 PC checks Blue cut on 2026-12-01, D-095; issue #388's table) and checks
// what Blue would have looked at, as far as a GitHub Windows runner can; a few instead name the plan
// rows whose "Done when" they check in the running app (`rows`, such as S62's restart check). What a runner can't do (a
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

// Two paths name the same folder. .native expands Windows 8.3 short names (the runner's temp
// folder has one).
function samePath(a, b) {
  const f = (p) => { try { p = fs.realpathSync.native(p); } catch { /* compare as given */ } return process.platform === 'win32' ? p.toLowerCase() : p; };
  return typeof a === 'string' && typeof b === 'string' && f(a) === f(b);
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
    title: 'the two tabs (the aquarium hidden, #728), Ctrl K to Logs, Esc, a repo emblem, and the old-layout setting held after a restart',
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
      ctx.check('it opens in the tab layout on the control room', JSON.stringify(await root()) === JSON.stringify({ layout: 'tabs', tab: 'control', selected: 'makoTab-control' }), JSON.stringify(await root()));
      // #728: the aquarium tab is hidden by default (D-163), so only two tabs are there.
      const tabIds = await m.page.evaluate(() => Array.from(document.querySelectorAll('[role=tab]')).map((b) => b.getAttribute('data-mako-tab')));
      ctx.check('the tab bar holds the brain tab and the control room, with no aquarium', JSON.stringify(tabIds) === JSON.stringify(['brain', 'control']), JSON.stringify(tabIds));
      for (const t of ['brain', 'control']) {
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
  // S62's "Done when" in the running app (docs/DECISIONS.md, worker E's line approved with #738: a
  // later audit judges S62 "in the running app, not only by a passing test"). Three merges are
  // seeded into S62's store (merge-history.json beneath userData) with PR numbers no real merge has,
  // so only the store can list them. The test copy is cut off from GitHub and CI's checkout has no
  // origin/main, so GitHub's closed-PR listing is answered from a fixture of three more merges
  // (isolated-profile.js, MAKO_E2E_GITHUB_PULLS; review run 3 on #856): on each start the app reads
  // it through brain-right.js's real GitHub path and records those merges itself. The brain tab
  // lists every merge once; after a restart on the same settings folder, which reads and records
  // the same fixture merges again, the same merges are listed, each still once, and the file holds
  // each seeded and each fixture merge once. A start where GitHub isn't read fails visibly.
  {
    id: 'merge-history-after-restart',
    steps: [],
    rows: ['S62'],
    title: 'the brain tab lists each merge once, and the same merges once each after a restart (S62)',
    async run(ctx) {
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const store = path.join(ctx.userData(), 'merge-history.json');
      const hour = 60 * 60 * 1000;
      const seeded = [9000001, 9000002, 9000003].map((number, i) => ({
        repo: 'ABlueAI/AgentCommandCenter',
        number,
        mergeSha: String(i + 1).repeat(40),
        mergedAt: new Date(Date.now() - (i + 1) * hour).toISOString(),
        title: `S62: e2e seeded merge ${i + 1}`,
        branch: `claude/s62-e2e-seed-${i + 1}`,
        session: 'S62',
        recordedAt: new Date(Date.now() - (i + 1) * hour).toISOString(),
      })).reverse();
      ctx.writeJson(store, { version: 1, records: seeded });
      // GitHub's answer, in its own shape (only the fields brain-right.js reads).
      const fixture = [9000011, 9000012, 9000013].map((number, i) => ({
        number,
        title: `S62: e2e GitHub merge ${i + 1}`,
        merge_commit_sha: String.fromCharCode(97 + i).repeat(40),
        merged_at: new Date(Date.now() - (i + 4) * hour).toISOString(),
        updated_at: new Date(Date.now() - (i + 4) * hour).toISOString(),
        base: { ref: 'main' },
        head: { ref: `claude/s62-e2e-github-${i + 1}` },
      }));
      const pulls = path.join(ctx.paths.root, 'github-pulls.json');
      ctx.writeJson(pulls, fixture);

      // The brain tab's "Merged this week" once main has answered (both sources tried), every merge
      // shown ("Show all" when there are more than five), as PR numbers in the order listed.
      const listed = async (m, when) => {
        await m.page.click('#makoTab-brain');
        const answered = await m.waitFor(() => {
          const n = document.getElementById('makoRightMerges');
          return !!n && n.textContent.length > 0 && !n.textContent.includes('not read yet');
        // brain-right.js answers once git and GitHub were tried. GitHub's answer is the local fixture
        // (at once) and git fails fast where there is no origin/main, as on CI; 60 s leaves room
        // for a slow runner inside the scenario's own limit (review run 3 on #856, LOW).
        }, null, `the merge list ${when}`, 60000).then(() => true, () => false);
        const text = await m.page.evaluate(() => (document.getElementById('makoRightMerges') || {}).textContent || '');
        ctx.check(`${when}, the brain tab's "Merged this week" has an answer`, answered, text.slice(0, 200));
        ctx.check(`${when}, the store itself was read (no "could not be listed")`, !/could not be listed/.test(text), text.slice(0, 200));
        const read = await m.page.$$eval('#makoRightMerges [data-source]', (ns) => ns.map((n) => n.textContent));
        const github = await m.page.$$eval('#makoRightMerges [data-source="github"]', (ns) => ns.map((n) => n.textContent));
        ctx.check(`${when}, Mako read GitHub's listing (the fixture) through its own path ("GitHub: read")`, github.length === 1 && /: read /.test(github[0]), JSON.stringify(read));
        const more = m.page.locator('#makoMergesMore');
        if (await more.count() && (await more.getAttribute('aria-expanded')) === 'false') {
          await more.click();
          await m.waitFor(() => (document.getElementById('makoMergesMore') || {}).getAttribute?.('aria-expanded') === 'true', null, `Show all ${when}`).catch(() => {});
        }
        return m.page.$$eval('#makoRightMergeList li[data-pr]', (ns) => ns.map((n) => ({ pr: Number(n.getAttribute('data-pr')), text: n.textContent })));
      };
      const onceEach = (items) => {
        const seen = new Map();
        for (const it of items) seen.set(it.pr, (seen.get(it.pr) || 0) + 1);
        return Array.from(seen).filter(([, n]) => n !== 1).map(([pr, n]) => `#${pr} x${n}`);
      };

      let m = await ctx.launch({ githubPulls: pulls });
      const before = await listed(m, 'on the first start');
      for (const s of seeded) {
        const rows = before.filter((it) => it.pr === s.number);
        ctx.check(`on the first start #${s.number} (seeded) is listed once, with its title`, rows.length === 1 && rows[0].text.includes(s.title), JSON.stringify(rows));
      }
      for (const f of fixture) {
        const rows = before.filter((it) => it.pr === f.number);
        ctx.check(`on the first start #${f.number} (from GitHub) is listed once, with its title`, rows.length === 1 && rows[0].text.includes(f.title), JSON.stringify(rows));
      }
      ctx.check('on the first start no merge is listed twice', onceEach(before).length === 0, onceEach(before).join(', '));
      ctx.check('no uncaught page error on the first start', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();

      let file = null;
      try { file = ctx.readJson(store); } catch (e) { file = { error: e.message }; }
      const recs = Array.isArray(file && file.records) ? file.records : [];
      for (const s of seeded) {
        const r = recs.filter((x) => x.number === s.number);
        ctx.check(`merge-history.json holds #${s.number} once, with its merge commit`, r.length === 1 && r[0].mergeSha === s.mergeSha, JSON.stringify(r).slice(0, 200));
      }
      for (const f of fixture) {
        const r = recs.filter((x) => x.number === f.number);
        ctx.check(`merge-history.json holds #${f.number} (recorded by the app from GitHub) once, with its merge commit`, r.length === 1 && r[0].mergeSha === f.merge_commit_sha, JSON.stringify(r).slice(0, 200));
      }
      const keys = recs.map((x) => `${String(x.repo).toLowerCase()}#${x.number}`);
      ctx.check('merge-history.json holds no merge twice', new Set(keys).size === keys.length, `${keys.length} records, ${new Set(keys).size} distinct`);

      m = await ctx.launch({ githubPulls: pulls });
      const after = await listed(m, 'after a restart');
      // Only merges well inside the 7-day window: one near its edge may rightly drop off between
      // the two reads, which recompute the window each time.
      const inside = new Set(recs.filter((x) => Date.parse(x.mergedAt) > Date.now() - 6 * 24 * hour).map((x) => x.number));
      const missing = before.filter((b) => inside.has(b.pr) && !after.some((a) => a.pr === b.pr)).map((b) => `#${b.pr}`);
      ctx.check('after a restart every merge listed before (and under 6 days old) is still listed', missing.length === 0, missing.join(', '));
      for (const s of seeded) {
        const rows = after.filter((it) => it.pr === s.number);
        ctx.check(`after a restart #${s.number} (seeded) is listed once`, rows.length === 1 && rows[0].text.includes(s.title), JSON.stringify(rows));
      }
      for (const f of fixture) {
        const rows = after.filter((it) => it.pr === f.number);
        ctx.check(`after a restart #${f.number} (from GitHub, recorded again) is listed once`, rows.length === 1 && rows[0].text.includes(f.title), JSON.stringify(rows));
      }
      ctx.check('after a restart no merge is listed twice', onceEach(after).length === 0, onceEach(after).join(', '));
      ctx.check('no uncaught page error after a restart', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();
      let again = null;
      try { again = ctx.readJson(store).records; } catch (e) { again = []; }
      const keys2 = again.map((x) => `${String(x.repo).toLowerCase()}#${x.number}`);
      ctx.check('after the restart merge-history.json still holds each merge once', new Set(keys2).size === keys2.length
        && seeded.concat(fixture).every((s) => again.filter((x) => x.number === s.number).length === 1), `${keys2.length} records, ${new Set(keys2).size} distinct`);
    },
  },
  // S74 (worker B's queue, refilled by Mako main on 2026-12-24: more real-window checks of Blue's most-clicked
  // controls, outside D-168's "Done when" parts): Pause all and Resume all, clicked for real in the top bar and the banner.
  // Pause all shows its banner and turns nothing new on: + Shell is refused before a pane is made,
  // in the notice and in Logs. The pause is saved, so a restart opens paused, says it restored it,
  // sends no Esc and still refuses + Shell. Resume all hides the banner, says so, and + Shell makes
  // a pane again; the next start opens unpaused. The expected words are written out here, not read
  // from pause-all.js or shell-nav.js, so a change there has to change this check too. Not covered:
  // the one Esc a working Claude pane gets (it needs a real hook's `working` status; pause-all.test.js
  // covers it with no window).
  {
    id: 'pause-all-and-resume',
    steps: [],
    rows: ['S74'],
    title: 'Pause all by a real click: its banner, + Shell refused, held after a restart with no Esc sent, and Resume all lets a pane start again (S74)',
    async run(ctx) {
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const PAUSED_BANNER = /^Paused since \S/;
      const PAUSED_NOTICE = 'Paused. Esc requested for 0 working pane(s); nothing was killed.';
      const REFUSED_NOTICE = 'Pause all is on, so nothing new starts. Choose Resume all first.';
      const RESUMED_NOTICE = 'Resumed. New panes can start again.';
      const REFUSED_LOG = '[pause-all] refused to start a shell: Pause all is on (paused)';
      const RESTORED_LOG = '[pause-all] paused state restored at startup; nothing sent';
      const PAUSED_LOG = '[pause-all] paused: Esc requested for 0 working pane(s)';
      const RESUMED_LOG = '[pause-all] resumed: nothing sent; panes go on when you type';
      const count = (text, line) => text.split(line).length - 1;
      let m = null;
      const shown = () => m.page.evaluate(() => {
        const b = document.getElementById('makoPauseAll');
        const banner = document.getElementById('makoPausedBanner');
        const notice = document.getElementById('makoNotice');
        return {
          root: document.documentElement.getAttribute('data-mako-paused'),
          pressed: b ? b.getAttribute('aria-pressed') : null,
          enabled: !!b && !b.disabled,
          banner: !!banner && !banner.hidden,
          bannerText: banner ? (banner.querySelector('.mk-banner-text') || {}).textContent || '' : '',
          notice: notice && !notice.hidden ? notice.textContent : '',
          empty: !!document.getElementById('termEmpty'),
        };
      });
      const waitNotice = (want, label) => m.waitFor((w) => {
        const n = document.getElementById('makoNotice');
        return !!n && !n.hidden && n.textContent === w;
      }, want, label).then(() => true, () => false);
      // + Shell while paused: the notice says why, Logs gets one more refusal line, and no pane is made
      // (#termEmpty, which the first pane removes, is still there).
      const shellRefused = async (when) => {
        const before = count(await m.log(), REFUSED_LOG);
        await openView(m, 'terminals');
        await m.page.evaluate(() => { const n = document.getElementById('makoNotice'); if (n) { n.hidden = true; n.textContent = ''; } });
        await m.page.click('#newTermShell');
        ctx.check(`${when}: + Shell shows "${REFUSED_NOTICE}"`, await waitNotice(REFUSED_NOTICE, 'the refusal notice'), (await shown()).notice);
        const after = count(await m.log(), REFUSED_LOG);
        ctx.check(`${when}: Logs says "${REFUSED_LOG}" once more`, after === before + 1, `${before} then ${after}`);
        ctx.check(`${when}: no pane was made (the empty-terminals note is still there, and no terminal is drawn)`, (await shown()).empty && await m.page.locator('.xterm').count() === 0);
      };

      // Before each close: no uncaught page error and no [main error] line in that launch's Logs, since
      // each launch gets its own Logs, and the launches that click are where an error would show.
      const noErrors = async (launch) => {
        ctx.check(`no uncaught page error (${launch})`, m.pageErrors.length === 0, m.pageErrors.join(' | '));
        const errs = await mainErrors(m);
        ctx.check(`no [main error] line in Logs, beyond the ones the harness expects (${launch})`, errs.length === 0, errs.join(' | '));
      };

      m = await ctx.launch();
      const ready = await m.waitFor(() => { const b = document.getElementById('makoPauseAll'); return !!b && !b.disabled; }, null, 'Pause all enabled')
        .then(() => true, () => false);
      ctx.check('the top bar\'s Pause all is enabled once the app has started', ready);
      const first = await shown();
      ctx.check('it starts unpaused: no banner, Pause all not pressed', first.root === 'off' && first.pressed === 'false' && !first.banner, JSON.stringify(first));
      await m.page.click('#makoPauseAll');
      const on = await m.waitFor(() => { const b = document.getElementById('makoPausedBanner'); return !!b && !b.hidden; }, null, 'the paused banner')
        .then(() => true, () => false);
      const p1 = await shown();
      ctx.check('clicking Pause all shows the "Paused since" banner and presses the button', on && p1.root === 'on' && p1.pressed === 'true' && PAUSED_BANNER.test(p1.bannerText), JSON.stringify(p1));
      ctx.check(`it says "${PAUSED_NOTICE}"`, await waitNotice(PAUSED_NOTICE, 'the paused notice'), p1.notice);
      ctx.check(`Logs says "${PAUSED_LOG}", once`, count(await m.log(), PAUSED_LOG) === 1);
      await shellRefused('paused');
      const bannerBefore = (await shown()).bannerText;
      await noErrors('launch 1, which clicks Pause all and refuses + Shell');
      await m.close();
      let stored = null;
      try { stored = ctx.readSettings().uiPausedSince; } catch (e) { stored = `unreadable: ${e.message}`; }
      ctx.check('settings.json holds the pause as the time it started', typeof stored === 'string' && !Number.isNaN(Date.parse(stored)), String(stored));

      m = await ctx.launch();
      const p2 = await m.waitFor(() => { const b = document.getElementById('makoPausedBanner'); return !!b && !b.hidden; }, null, 'the paused banner after a restart')
        .then(() => shown(), () => shown());
      ctx.check('after a restart it opens paused, with the same "Paused since" time', p2.root === 'on' && p2.pressed === 'true' && p2.banner && p2.bannerText === bannerBefore, JSON.stringify(p2));
      const log2 = await m.log();
      ctx.check(`after a restart Logs says "${RESTORED_LOG}"`, count(log2, RESTORED_LOG) === 1);
      ctx.check('after a restart no Esc is requested again', count(log2, PAUSED_LOG) === 0);
      await shellRefused('after a restart');

      await m.page.click('#makoResumeAll');
      const off = await m.waitFor(() => { const b = document.getElementById('makoPausedBanner'); return !!b && b.hidden; }, null, 'the banner gone')
        .then(() => true, () => false);
      const p3 = await shown();
      ctx.check('clicking Resume all hides the banner and releases Pause all', off && p3.root === 'off' && p3.pressed === 'false', JSON.stringify(p3));
      ctx.check(`it says "${RESUMED_NOTICE}"`, await waitNotice(RESUMED_NOTICE, 'the resumed notice'), p3.notice);
      ctx.check(`Logs says "${RESUMED_LOG}", once`, count(await m.log(), RESUMED_LOG) === 1);
      const refusals = count(await m.log(), REFUSED_LOG);
      await m.page.click('#newTermShell');
      const made = await m.waitFor(() => !document.getElementById('termEmpty'), null, 'a pane made').then(() => true, () => false);
      ctx.check('after Resume all, + Shell makes a pane', made);
      ctx.check('and Logs has no new refusal', count(await m.log(), REFUSED_LOG) === refusals);
      await noErrors('launch 2, which restores the pause, refuses + Shell, resumes and makes a pane');
      await m.close();
      try { stored = ctx.readSettings().uiPausedSince; } catch (e) { stored = `unreadable: ${e.message}`; }
      ctx.check('settings.json holds no pause after Resume all', stored === null || stored === undefined, String(stored));

      m = await ctx.launch();
      const p4 = await shown();
      ctx.check('the next start opens unpaused', p4.root === 'off' && p4.pressed === 'false' && !p4.banner, JSON.stringify(p4));
      await noErrors('launch 3, which reads the state with no click');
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
  // S74 (worker B's queue, 2026-12-24): opening a new agent, what Blue clicks most, by
  // real clicks. New agent > Builder with a typed name and task, then Create & Launch: main runs
  // scripts/new-agent.ps1, so a worktree on its own agent/<id> branch appears in Mako's own worktrees
  // folder (S73), its record keeps the name and task exactly as typed, the stub `claude` starts in
  // that worktree as the builder role, and the Agents list shows the name in quotation marks. After
  // a restart on the same settings folder the agent is still listed, once. First, a name one
  // character too long is refused by main with its reason, and nothing is made: that proves the
  // worktree, record and pane checks below read the real disk and the real pane, not a guess.
  {
    id: 'open-agent-from-dialog',
    steps: [],
    rows: ['S74'],
    title: 'New agent > Builder by real clicks: the worktree, its record, the pane and the list row, a too-long name refused, the agent still listed after a restart',
    skipReason: () => (process.platform === 'win32' ? null : 'needs Windows PowerShell, which runs scripts/new-agent.ps1'),
    async run(ctx) {
      const helpers = require('../helper-programs.js');
      const agentStorage = require('../agent-storage.js');
      const git = (args, cwd) => String(helpers.execFileSync(helpers.path('git'), args,
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })).trim();
      const NAME = 'Search bar';
      const TASK = 'Add a search bar to the Library';
      const calls = ctx.installClaudeStub();
      const repo = fs.realpathSync.native(ctx.repo('alpha'));
      // The Builder pane runs the deployed builder role, as on Blue's PC (screen-fixes.js does the same).
      const sync = helpers.spawnSync(helpers.path('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, '..', '..', 'scripts', 'sync-roles.ps1')],
      { encoding: 'utf8', timeout: 60000, windowsHide: true, env: Object.assign({}, process.env, { USERPROFILE: ctx.paths.home }) });
      ctx.check('sync-roles.ps1 deployed the builder role into the scenario profile',
        sync.status === 0 && fs.existsSync(path.join(ctx.paths.home, '.claude', 'agents', 'builder.md')),
        `exit ${sync.status}: ${String(sync.stderr || sync.stdout || (sync.error && sync.error.message) || '').slice(0, 300)}`);
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' });
      // Mako's own worktrees folder, worked out as main does (agent-storage.js), with the scenario's
      // own temp folder, so main doesn't refuse it as inside the temp folder (remove-agent.js does the same).
      const tempDir = path.join(ctx.paths.root, 'tmp');
      fs.mkdirSync(tempDir, { recursive: true });
      const rootRes = agentStorage.resolveWorktreeRoot({
        platform: process.platform, env: { LOCALAPPDATA: ctx.paths.local }, userDataDir: ctx.userData(),
        tmpDir: tempDir, extraTempDirs: [tempDir], projectsRoot: ctx.paths.projects, appDirName: 'Mako-dev',
      });
      if (!rootRes.ok) throw new Error(`the worktrees folder was refused: ${rootRes.reason}`);
      const recordsFile = path.join(ctx.userData(), 'agent-records.json');
      const records = () => (fs.existsSync(recordsFile) ? (ctx.readJson(recordsFile).records || []) : []);
      // Every worktree Git lists for the repository other than the repository itself, as [{ dir, branch }].
      const worktrees = () => git(['worktree', 'list', '--porcelain'], repo).split(/\r?\n\r?\n/).map((b) => {
        const lines = b.split(/\r?\n/);
        const w = lines.find((l) => l.startsWith('worktree '));
        const br = lines.find((l) => l.startsWith('branch '));
        return { dir: w ? w.slice(9) : '', branch: br ? br.slice(7) : null };
      }).filter((w) => w.dir && !samePath(w.dir, repo));
      const panesNow = (m) => m.page.$$eval('#terminalGrid .term-pane, #terminalDock .term-pane', (ns) => ns.length);
      const listText = (m) => m.page.evaluate(() => (document.getElementById('agentList') || {}).textContent || '');
      const create = async (m, name) => {
        await m.page.click('#newAgent');
        await m.waitFor(() => { const d = document.getElementById('modal'); return !!d && !d.classList.contains('hidden'); }, null, 'the New Agent dialog');
        const role = await m.page.evaluate(() => { const b = document.querySelector('.role-choices .choice.active'); return b ? b.getAttribute('data-role') : null; });
        ctx.check(`the dialog opens on Builder (for "${name.slice(0, 20)}…")`, role === 'builder', role);
        await m.page.fill('#taskName', name);
        await m.page.fill('#agentTaskText', TASK);
        await m.page.click('#modalCreate');
      };

      let m = await ctx.launch({ tempDir });
      await openView(m, 'agents');
      await m.waitFor(() => typeof document.getElementById('newAgent').onclick === 'function', null, 'New agent');
      ctx.check('before: Git lists no agent worktree', worktrees().length === 0, JSON.stringify(worktrees()));
      ctx.check(`before: the Agents list doesn't show \u201c${NAME}\u201d`, !(await listText(m)).includes(`\u201c${NAME}\u201d`), await listText(m));

      // 1. A name one character over main's limit (80, app/task-name.js): main refuses it and makes nothing.
      const tooLong = 'x'.repeat(81);
      const n = m.dialogs.length;
      await create(m, tooLong);
      const end = Date.now() + STEP_MS;
      while (m.dialogs.length === n && Date.now() < end) await new Promise((res) => setTimeout(res, 100));
      const d = (m.dialogs.length > n && m.dialogs.splice(n, 1)[0]) || { message: '(no dialog)' };
      ctx.check('a too-long name is refused with main\'s reason ("Name is too long (max 80 characters, got 81).")',
        /Could not create the worktree/.test(d.message) && /Name is too long \(max 80 characters, got 81\)/.test(d.message), d.message);
      ctx.check('the refused name made no worktree', worktrees().length === 0, JSON.stringify(worktrees()));
      ctx.check('the refused name left no record', records().length === 0, JSON.stringify(records()));
      ctx.check('the refused name started no claude and opened no pane', calls().length === 0 && (await panesNow(m)) === 0,
        `${calls().length} call(s), ${await panesNow(m)} pane(s)`);

      // 2. The same dialog with a real name: the agent is made and its Builder pane starts.
      await create(m, NAME);
      const callEnd = Date.now() + STEP_MS * 2;
      while (calls().length < 1 && Date.now() < callEnd) await new Promise((res) => setTimeout(res, 200));
      const call = calls()[0];
      const made = worktrees();
      const tree = made.length === 1 ? made[0] : null;
      ctx.check('Git lists exactly one new worktree, on its own agent/<id> branch', !!tree && /^refs\/heads\/agent\/[a-z0-9]+$/.test(tree.branch || ''),
        JSON.stringify(made));
      const inRoot = !!tree && (() => { const rel = path.relative(fs.realpathSync.native(rootRes.root), fs.realpathSync.native(tree.dir)); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); })();
      ctx.check('the worktree is in Mako\'s own worktrees folder, not beside the repository (S73)', inRoot, `${tree && tree.dir} vs ${rootRes.root}`);
      const rec = records();
      ctx.check('agent-records.json holds one record with the name and task exactly as typed, in that worktree',
        rec.length === 1 && rec[0].name === NAME && rec[0].taskText === TASK && !!tree && samePath(rec[0].worktree, tree.dir) && samePath(rec[0].repo, repo),
        JSON.stringify(rec));
      ctx.check('the stub claude started once, in the new worktree', calls().length === 1 && !!call && !!tree && samePath(call.cwd, tree.dir),
        JSON.stringify(calls()));
      const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
      ctx.check('it started as the builder role (--agent builder)', !!call && argAfter(call.argv, '--agent') === 'builder', call ? call.argv.join(' ') : 'no call');
      ctx.check('one pane is open', (await panesNow(m)) === 1, `${await panesNow(m)} pane(s)`);
      await openView(m, 'agents');
      const shown = await m.waitFor((t) => ((document.getElementById('agentList') || {}).textContent || '').includes(t), `\u201c${NAME}\u201d`, 'the agent\'s row')
        .then(() => true, () => false);
      ctx.check(`the Agents list shows the agent as \u201c${NAME}\u201d`, shown, await listText(m));
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'open-agent-from-dialog.png'), timeout: 10000 });
      }
      // Step 1's refusal is logged twice by design (refuseLaunch in main.js: the timing line and the
      // error line); only those two are excused, and both must be there.
      const REFUSED = /^\[main error\] (?:\[TIMING \+\d+ms\] )?New agent refused: Name is too long \(max 80 characters, got 81\)\.$/;
      const refusedLines = (await m.log()).split(/\r?\n/).filter((l) => REFUSED.test(l));
      ctx.check('Logs show the too-long name\'s refusal (its timing line and its error line)', refusedLines.length === 2, refusedLines.join(' | '));
      // A test profile holds no ABlueAgent token, and Mako says so once on an agent pane (S06), as in claude-panes-stub.
      const NO_TOKEN = /^\[main error\] Agent pane started WITHOUT the ABlueAgent token: /;
      ctx.check('Logs warn once that the agent pane has no ABlueAgent token (none in a test profile)',
        ((await m.log()).match(/Agent pane started WITHOUT the ABlueAgent token/g) || []).length === 1);
      const errs = await mainErrors(m, [REFUSED, NO_TOKEN]);
      ctx.check('no other [main error] line in Logs while the agent was made', errs.length === 0, errs.join(' | '));
      // What step 3 compares after the restart: the whole record, and the worktree's folder and branch.
      const recBefore = JSON.stringify(rec);
      const treeBefore = tree;
      await m.close();

      // 3. After a restart on the same settings folder: still listed, once, and nothing new made.
      m = await ctx.launch({ tempDir });
      await openView(m, 'agents');
      const again = await m.waitFor((t) => ((document.getElementById('agentList') || {}).textContent || '').includes(t), `\u201c${NAME}\u201d`, 'the agent\'s row after a restart')
        .then(() => true, () => false);
      const text = await listText(m);
      ctx.check(`after a restart the Agents list still shows \u201c${NAME}\u201d, once`, again && text.split(`\u201c${NAME}\u201d`).length === 2, text);
      const treesAfter = worktrees();
      ctx.check('after a restart Git still lists that one worktree, in the same folder on the same branch',
        treesAfter.length === 1 && !!treeBefore && samePath(treesAfter[0].dir, treeBefore.dir) && treesAfter[0].branch === treeBefore.branch,
        `${JSON.stringify(treesAfter)} vs ${JSON.stringify(treeBefore)}`);
      ctx.check('after a restart the record is unchanged, field for field', JSON.stringify(records()) === recBefore,
        `${JSON.stringify(records())} vs ${recBefore}`);
      // A cold PowerShell reaches the stub well after the window shows, so a late start would be
      // missed by one read: watch the stub, the panes and the records, as the other "nothing started" checks do.
      let started = null;
      for (const until = Date.now() + MAXIMUM_WATCH_MS; !started && Date.now() < until;) {
        const [p, r, c] = [await panesNow(m), records().length, calls().length];
        if (p > 0 || r > 1 || c > 1) started = `${p} pane(s), ${r} record(s), ${c} stub call(s)`;
        else await new Promise((res) => setTimeout(res, 200));
      }
      ctx.check('a restart starts no claude, opens no pane and adds no record by itself', started === null, started);
      const errsAfter = await mainErrors(m);
      ctx.check('no [main error] line in Logs after the restart', errsAfter.length === 0, errsAfter.join(' | '));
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
      // The first screen, before any click, shows "2 panes to resume" (Blue, 2026-12-23: "there is
      // nothing to resume", when the offer was only on the Terminals screen). Its click opens the offer.
      const bannerUp = await m.waitFor(() => {
        const b = document.getElementById('resumeBanner');
        const btn = document.getElementById('resumeBannerBtn');
        return !!b && !b.hidden && b.offsetParent !== null && !!btn && btn.textContent === '2 panes to resume';
      }, null, 'the first screen\'s resume button').then(() => true, () => false);
      ctx.check('the first screen shows "2 panes to resume" before any click', bannerUp,
        await m.page.evaluate(() => { const b = document.getElementById('resumeBanner'); return b ? `hidden=${b.hidden} text=${b.textContent.trim()}` : 'no #resumeBanner'; }));
      // Its click works from the brain tab and from Settings, and focuses a Resume button, never the
      // offer's "Not now" (Enter there would dismiss both panes for good).
      const where = () => m.page.evaluate(() => {
        const t = document.querySelector('.tab.active');
        const f = document.activeElement;
        return `tab=${document.documentElement.getAttribute('data-mako-tab')} view=${document.documentElement.getAttribute('data-mako-view')} screen=${t ? t.dataset.tab : 'none'} focus=${f ? f.textContent : 'none'}`;
      });
      const landed = () => m.waitFor(() => {
        const root = document.documentElement;
        const t = document.querySelector('.tab[data-tab="terminals"]');
        const f = document.activeElement;
        return root.getAttribute('data-mako-view') !== 'settings' && root.getAttribute('data-mako-tab') !== 'brain'
          && !!t && t.classList.contains('active') && !!f && f.textContent === 'Resume' && !!f.closest('#resumeHost .resume-row');
      }, null, 'the offer after the button').then(() => true, () => false);
      const bannerShown = () => m.waitFor(() => {
        const b = document.getElementById('resumeBanner');
        return !!b && !b.hidden && b.offsetParent !== null;
      }, null, 'the resume button').then(() => true, () => false);
      await m.page.click('#makoTab-brain');
      ctx.check('on the brain tab the resume button still shows', await bannerShown(), await where());
      await m.page.click('#resumeBannerBtn');
      ctx.check('clicking it from the brain tab opens Terminals with a Resume button focused, not "Not now"', await landed(), await where());
      await m.page.click('#makoSettingsOpen');
      ctx.check('with Settings open the resume button still shows', await bannerShown(), await where());
      await m.page.click('#resumeBannerBtn');
      ctx.check('clicking it from Settings closes Settings and opens Terminals with a Resume button focused', await landed(), await where());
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
      const bannerGone = await m.waitFor(() => document.getElementById('resumeBanner').hidden === true, null, 'the resume button going away')
        .then(() => true, () => false);
      ctx.check('once both are answered the first screen\'s resume button is gone', bannerGone,
        await m.page.evaluate(() => document.getElementById('resumeBannerBtn').textContent));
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
  // S74 (worker B's queue, 2026-12-24: something Blue clicks often that no test clicks; builder's
  // reading, not Blue's words): typing to a pane. No cut-check scenario typed into a pane before
  // (dictation stops at "recording", claude-panes-stub only opens and closes panes), and brain-tab.js
  // types a shell line only to find its word, checking no output and no agent's pane. Here a + Shell pane gets a PowerShell line by
  // real key presses, and only the shell running it prints its joined result; an agent's Claude pane
  // (the stub) gets a line typed, and the stub's own record of what reached its input must hold that
  // line exactly once. Each pane is then closed with its ✕: it leaves the page, and the Claude pane's
  // session is recorded as closed. Not covered: a real Claude answering (no sign-in on a runner).
  {
    id: 'type-to-a-pane',
    steps: [],
    rows: ['S74'],
    skipReason: () => (process.platform === 'win32' ? null : 'needs Windows: a pane runs Windows PowerShell, and the typed line is a PowerShell command'),
    title: 'typing to a pane by real key presses: a + Shell pane runs the typed line, an agent\'s Claude pane (the stub) receives it once, and each closes with its ✕ (S74)',
    async run(ctx) {
      const calls = ctx.installClaudeStub();
      const main = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main });
      const repo = ctx.agentWorktree(main, 'e2e-typing');
      const memory = path.join(ctx.userData(), 'session-memory.json');
      const records = () => (fs.existsSync(memory) ? ctx.readJson(memory).records : []);
      // The typed command never contains its own output: only PowerShell joining the parts prints it.
      const SHELL_LINE = "Write-Output ('mako-e2e-' + 'typed-' + (6000 + 1234))";
      const SHELL_OUTPUT = 'mako-e2e-typed-7234';
      const AGENT_LINE = 'hello from the typing check 7731';
      const until = async (pred, ms) => {
        const end = Date.now() + (ms || STEP_MS);
        let v;
        while (!(v = await pred()) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
        return v;
      };
      const m = await ctx.launch();
      // xterm draws on a canvas, so each pane's text is read from its own buffer (as screen-fixes.js does);
      // a long line that wraps onto the next rows (isWrapped) is joined back into one line.
      const paneLines = () => m.page.evaluate(() => [...terms.values()].map((t) => {
        const b = t && t.term && t.term.buffer && t.term.buffer.active;
        const out = [];
        if (!b) return out;
        for (let i = 0; i < b.length; i += 1) {
          const l = b.getLine(i);
          if (!l) continue;
          const next = b.getLine(i + 1);
          const text = l.translateToString(!(next && next.isWrapped));
          if (l.isWrapped && out.length) out[out.length - 1] += text; else out.push(text);
        }
        return out;
      }));
      const shows = async (test) => (await paneLines()).some((ls) => ls.some(test));
      const panes = () => m.page.$$eval('#terminalGrid .term-pane, #terminalDock .term-pane', (ns) => ns.length);
      const typeInto = async (text) => {
        await m.page.click('#terminalGrid .xterm, #terminalDock .xterm');
        await m.page.keyboard.type(text, { delay: 15 });
        await m.page.keyboard.press('Enter');
      };
      const seen = async () => JSON.stringify(await paneLines()).slice(-600);

      // 1. A + Shell pane: wait for PowerShell's prompt, type the line, and see its result.
      await openView(m, 'terminals');
      await m.page.click('#newTermShell');
      const prompt = await until(() => shows((l) => /^PS .*>/.test(l)), 45000);
      if (!ctx.check('a + Shell pane opened and PowerShell showed its prompt', !!prompt, await seen())) return;
      await typeInto(SHELL_LINE);
      const ran = await until(() => shows((l) => l.trim() === SHELL_OUTPUT));
      ctx.check(`the shell ran the typed line: "${SHELL_OUTPUT}" is printed on a line of its own`, !!ran, await seen());
      ctx.check('the line reached the shell as typed (it shows after the prompt)', await shows((l) => /^PS .*>/.test(l) && l.includes(SHELL_LINE)), await seen());
      await m.page.click('#terminalGrid .term-pane .x, #terminalDock .term-pane .x');
      ctx.check('its ✕ closes the shell pane', !!(await until(async () => (await panes()) === 0)), `${await panes()} pane(s)`);

      // 2. The agent's Claude pane (the stub claude): type a line and see the stub receive it once.
      await openView(m, 'agents');
      const before = calls().length;
      await m.page.click('#agentGrid [data-act="claude"]');
      const call = (await until(async () => calls().length > before)) ? calls()[before] : null;
      if (!ctx.check('the agent\'s Claude button started the stub claude in its worktree', !!call && samePath(call.cwd, repo), JSON.stringify(call))) return;
      const i = call.argv.indexOf('--session-id');
      const sid = i >= 0 ? call.argv[i + 1] : null;
      await openView(m, 'terminals');
      const up = await until(() => shows((l) => l.includes('mako-e2e claude stub ready')), 45000);
      if (!ctx.check('the Claude pane shows the stub running', !!up, await seen())) return;
      await typeInto(AGENT_LINE);
      const got = await until(async () => calls.typed().some((t) => t.text === AGENT_LINE));
      ctx.check(`the stub received "${AGENT_LINE}" on its input`, !!got, JSON.stringify(calls.typed()));
      ctx.check('the pane shows the stub\'s answer', !!(await until(() => shows((l) => l.includes(`stub got "${AGENT_LINE}"`)))), await seen());
      // Read again after the answer, so a repeated key that lands a moment later is counted too.
      ctx.check('it received that line once and nothing else (no lost or repeated keys)',
        JSON.stringify(calls.typed().map((t) => t.text)) === JSON.stringify([AGENT_LINE]), JSON.stringify(calls.typed()));
      await m.page.click('#terminalGrid .term-pane .x, #terminalDock .term-pane .x');
      ctx.check('its ✕ closes the Claude pane', !!(await until(async () => (await panes()) === 0)), `${await panes()} pane(s)`);
      const closed = await until(async () => records().find((r) => r.sessionId === sid && r.stoppedAt !== null));
      ctx.check('session-memory.json records the Claude pane as closed', !!closed && closed.stopReason === 'closed', JSON.stringify(closed || records()));
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      // A test profile holds no ABlueAgent token, so the agent's Claude pane warns once, as in
      // claude-panes-stub; that one line is expected, and any other [main error] line fails.
      const NO_TOKEN = /^\[main error\] Agent pane started WITHOUT the ABlueAgent token: /;
      const warned = ((await m.log()).match(/Agent pane started WITHOUT the ABlueAgent token/g) || []).length;
      ctx.check('Logs warn once that the agent pane has no ABlueAgent token (none in a test profile)', warned === 1, `${warned} time(s)`);
      const errs = await mainErrors(m, [NO_TOKEN]);
      ctx.check('no other [main error] line in Logs (beyond the ones the harness expects)', errs.length === 0, errs.join(' | '));
    },
  },
  {
    // Issue #388: the one part of cut step 73 a runner can do. Step 73 asked Blue to "close its pane
    // while it is downloading" and check "that no mako-claude-video- folder is left in %TEMP%". The
    // real chain runs here: the pane's ✕, the cancel IPC, main's abort, taskkill on the downloader's
    // tree and the folder's removal. Only the helper programs are stubs (stubs/video-tools-stub.cs).
    id: 'video-scout-close-cleans-up',
    steps: [73],
    title: 'closing a Claude Video Scout pane while it downloads stops the downloader and leaves no mako-claude-video- folder',
    skipReason: () => (process.platform === 'win32' ? null : 'needs Windows: Video Scout finds its tools only at fixed .exe paths, and the stub is compiled with Windows PowerShell'),
    async run(ctx) {
      const helpers = require('../helper-programs.js');
      const build = path.join(ctx.paths.root, 'stub-build');
      fs.mkdirSync(build, { recursive: true });
      const exe = path.join(build, 'video-tools-stub.exe');
      const source = path.join(__dirname, 'stubs', 'video-tools-stub.cs');
      // Single quotes in PowerShell take the paths literally; a quote inside one is doubled.
      const q = (p) => `'${p.replace(/'/g, "''")}'`;
      const r = helpers.spawnSync(helpers.path('powershell'), ['-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference = 'Stop'; Add-Type -Path ${q(source)} -OutputAssembly ${q(exe)} -OutputType ConsoleApplication`],
      { encoding: 'utf8', timeout: 120000, windowsHide: true });
      if (!ctx.check('Windows PowerShell compiled the stub helper program', r.status === 0 && fs.existsSync(exe),
        `exit ${r.status}: ${String(r.stderr || r.stdout || (r.error && r.error.message) || '').slice(0, 300)}`)) return;
      // The first fixed paths app/helper-programs.js looks at: claude under the scenario's own
      // USERPROFILE (ctx.launch points it there), the others under the scenario's own first Program
      // Files root (programRoot below), so a yt-dlp or FFmpeg installed on the PC is never run.
      // FFmpeg is only looked up, never run: the run is closed during the download.
      const programRoot = path.join(ctx.paths.root, 'program-files');
      const claudeDir = path.join(ctx.paths.home, '.local', 'bin');
      const ytDir = path.join(programRoot, 'yt-dlp');
      const ffDir = path.join(programRoot, 'FFmpeg', 'bin');
      const stubs = [[claudeDir, 'claude'], [ytDir, 'yt-dlp'], [ffDir, 'ffprobe'], [ffDir, 'ffmpeg']];
      for (const [dir, name] of stubs) {
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(exe, path.join(dir, `${name}.exe`));
      }
      // The same lookup main makes, with the folders ctx.launch gives it (cut-checks.js, programRoot):
      // each tool must be a stub, and Git must still be found outside the scenario's folder.
      const env = Object.fromEntries(Object.entries(process.env)
        .filter(([k]) => !/^(ProgramW6432|ProgramFiles|ProgramFiles\(x86\))$/i.test(k)));
      Object.assign(env, { USERPROFILE: ctx.paths.home, LOCALAPPDATA: ctx.paths.local, APPDATA: ctx.paths.appData,
        ProgramW6432: programRoot, ProgramFiles: programRoot, 'ProgramFiles(x86)': require('./cut-checks.js').programFiles64() });
      const lookup = helpers.createHelperPrograms({ env });
      const found = stubs.map(([dir, name]) => [name, path.join(dir, `${name}.exe`), lookup.path(name)]);
      if (!ctx.check('Mako finds the stub copy of each Video Scout tool first', found.every(([, want, got]) => samePath(want, got)),
        JSON.stringify(found))) return;
      const git = lookup.resolve('git');
      if (!ctx.check('Mako still finds the real Git, outside the scenario folder', git.ok && !samePath(path.dirname(path.dirname(path.dirname(git.exe))), programRoot),
        JSON.stringify(git))) return;
      const stubCalls = () => [claudeDir, ytDir, ffDir].flatMap((dir) => {
        const file = path.join(dir, 'video-stub.log');
        if (!fs.existsSync(file)) return [];
        // Only whole lines: a stub may be half-way through writing the last one.
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
        lines.pop();
        return lines.filter(Boolean).map((l) => {
          const [name, pid, cwd, args] = l.split('\t');
          return { name, pid: Number(pid), cwd, args: args || '' };
        });
      });
      const temp = path.join(ctx.paths.root, 'temp');
      fs.mkdirSync(temp, { recursive: true });
      const runFolders = () => fs.readdirSync(temp).filter((n) => n.startsWith('mako-claude-video-'));

      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      const m = await ctx.launch({ tempDir: temp, programRoot });
      // os.tmpdir() reads TEMP and TMP, as app.getPath('temp') does; require isn't a global there.
      const tmpdir = await m.app.evaluate(({ app }) => app.getPath('temp'));
      ctx.check('the copy uses the scenario\'s own temporary folder', samePath(tmpdir, temp), tmpdir);
      await m.waitFor(() => typeof document.getElementById('newAgent').onclick === 'function', null, 'New agent');
      await m.page.click('#newAgent');
      await m.page.click('.role-choices .choice[data-role="video-scout"]');
      await m.page.selectOption('#videoProviderSelect', 'claude');
      await m.page.fill('#taskName', 'https://www.youtube.com/watch?v=aqz-KE-bpKQ');
      await m.page.click('#modalCreate');

      // Wait for the stub downloader's line in the log (the download has `-o`; the lookup has --simulate).
      let download = null;
      for (const until = Date.now() + STEP_MS; !download && Date.now() < until;) {
        download = stubCalls().find((c) => c.name === 'yt-dlp' && !/--simulate/.test(c.args) && / -o /.test(` ${c.args} `)) || null;
        if (!download) await new Promise((res) => setTimeout(res, 200));
      }
      const paneText = () => m.page.evaluate(() => Array.from(document.querySelectorAll('.term-pane'))
        .map((p) => p.textContent).join(' | ').slice(-600));
      if (!ctx.check('the run reached the download (the stub yt-dlp was started without --simulate)', !!download,
        `stub calls ${JSON.stringify(stubCalls())}; panes: ${await paneText()}`)) return;
      const calls = stubCalls();
      ctx.check('Video Scout checked the Claude sign-in first (claude auth status --json)',
        calls.some((c) => c.name === 'claude' && /\bauth status --json\b/.test(c.args)), JSON.stringify(calls));
      const folders = runFolders();
      ctx.check('one mako-claude-video- folder exists while it downloads', folders.length === 1, JSON.stringify(folders));
      ctx.check('the downloader works inside it', folders.length === 1 && samePath(download.cwd, path.join(temp, folders[0], 'download')), download.cwd);

      // Only a downloader still running proves the close stops it, so check that first. ESRCH alone
      // means gone; any other error (a bad process ID) fails the check instead of passing it.
      const alive = (pid) => {
        try { process.kill(pid, 0); return true; } catch (e) {
          if (e.code === 'EPERM') return true;
          if (e.code === 'ESRCH') return false;
          throw e;
        }
      };
      if (!ctx.check('the stub downloader is still running before the close', Number.isInteger(download.pid) && download.pid > 0 && alive(download.pid),
        JSON.stringify(download))) return;
      let partial = false;
      for (const until = Date.now() + STEP_MS; !partial && Date.now() < until;) {
        partial = fs.existsSync(path.join(download.cwd, 'video.mp4.part'));
        if (!partial) await new Promise((res) => setTimeout(res, 200));
      }
      if (!ctx.check('its partial download is in the run folder', partial, download.cwd)) return;

      // What Blue would do: open the Terminals view and click the Video Scout pane's ✕.
      await openView(m, 'terminals');
      const scoutPanes = m.page.locator('.term-pane', { has: m.page.locator('.term-head', { hasText: 'Video Scout' }) });
      if (!ctx.check('one Video Scout pane is open', (await scoutPanes.count()) === 1, await paneText())) return;
      await scoutPanes.first().locator('.term-head .x').first().click();
      let state = null;
      for (const until = Date.now() + STEP_MS; Date.now() < until;) {
        state = { folders: runFolders(), downloaderAlive: alive(download.pid) };
        if (state.folders.length === 0 && !state.downloaderAlive) break;
        await new Promise((res) => setTimeout(res, 200));
      }
      ctx.check('closing the pane stops the stub downloader (its process is gone)', state && !state.downloaderAlive, JSON.stringify(state));
      ctx.check('no mako-claude-video- folder is left in the temporary folder', state && state.folders.length === 0, JSON.stringify(state));
      const panes = await scoutPanes.count();
      ctx.check('the pane is gone', panes === 0, `${panes} pane(s)`);
      ctx.check('nothing was sent to Claude (claude ran only for its sign-in check)',
        stubCalls().filter((c) => c.name === 'claude').every((c) => /\bauth status --json\b/.test(c.args)), JSON.stringify(stubCalls()));
      // One line says the downloader's tree was stopped. On main today it is a [main error] line,
      // because "killed" is one of Logs' error words; #792 (issue #776) makes it a routine [main] line
      // that names Video Scout. Either form, exactly once, so this check holds whichever merges
      // first. Only that line is excused from the [main error] check below; nothing else is.
      const KILLED = /^\[main error\] \[TIMING \+\d+ms\] \[process-tree\] pane close: tree killed for 1 pane\(s\)$/;
      const STOPPED = /^\[main\] \[TIMING \+\d+ms\] \[process-tree\] Video Scout: process tree stopped for 1 process$/;
      const log = await m.log();
      const killLines = log.split(/\r?\n/).filter((l) => KILLED.test(l) || STOPPED.test(l));
      ctx.check('Logs say the downloader\'s process tree was stopped, once ("[process-tree] pane close: tree killed for 1 pane(s)", or after #776 "[process-tree] Video Scout: process tree stopped for 1 process")',
        killLines.length === 1, log.slice(-400));
      const errs = await mainErrors(m, [KILLED]);
      ctx.check('no other [main error] line in Logs (a cancel by the user is not an error)', errs.length === 0, errs.join(' | '));
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    },
  },
  // S74 (Blue, 2026-12-22, on #674: "build them in a new PR"; his most-clicked controls with no
  // real-window test): hide and show the shark. The brain tab's shark draws only while that tab is
  // showing and the window is visible (app.js startShark, brief 3.6). Here the tabs are clicked for
  // real and Settings is opened: the shark's clock counts every frame it draws, so a
  // hidden shark that keeps drawing (a GPU cost Blue never sees) or a shown one that stays still
  // (a blank stage) fails. The frame counts are read from the clock's own state(); the rule (no
  // frame while hidden, frames again once shown) is written out here, not read from shark-shape.js.
  // Not covered: a real GPU (CI draws with Chromium's software WebGL), reduced motion (one still
  // frame per state; shark-shape.test.js covers it with no window), and a minimized window: on
  // Windows CI (#905's first run) a real minimize left document.hidden false and the shark still
  // drew, so that check waits for the app fix (issue #906).
  {
    id: 'shark-hide-and-show',
    steps: [],
    rows: ['S74'],
    title: 'hide and show the shark by real clicks: it draws on the brain tab, stops on the control room and in Settings, and draws again each time it shows (S74)',
    async run(ctx) {
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      // Long enough for a 30 fps clock to draw several frames even on a slow software-GL runner.
      const WATCH_MS = 1500;
      const MIN_FRAMES_SHOWN = 3;
      const m = await ctx.launch({ softwareGl: true });
      const clock = () => m.page.evaluate(() => {
        // `sharkClock` is app.js's top-level binding; null until the brain tab first shows.
        const c = typeof sharkClock !== 'undefined' && sharkClock ? sharkClock.state() : null;
        const canvas = document.querySelector('.mk-shark-canvas');
        return {
          clock: c,
          hidden: document.hidden,
          tab: document.documentElement.getAttribute('data-mako-tab'),
          canvasShown: !!canvas && canvas.offsetParent !== null,
          reduced: !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
        };
      });
      const watch = async () => {
        const a = await clock();
        await new Promise((r) => setTimeout(r, WATCH_MS));
        const b = await clock();
        const drawn = a.clock && b.clock ? b.clock.frames - a.clock.frames : null;
        return { drawn, before: a, after: b };
      };
      const detail = (w) => JSON.stringify({ drawn: w.drawn, after: w.after });
      const drawing = (w) => typeof w.drawn === 'number' && w.drawn >= MIN_FRAMES_SHOWN && w.after.clock.running === true && !w.after.clock.failed;
      const still = (w) => w.drawn === 0 && w.after.clock && w.after.clock.running === false && !w.after.clock.failed;

      const first = await clock();
      ctx.check('it opens on the control room, and the shark has not started (no WebGL until the brain tab shows)', first.tab === 'control' && first.clock === null, JSON.stringify(first));

      await m.page.click('#makoTab-brain');
      const started = await m.waitFor(() => typeof sharkClock !== 'undefined' && !!sharkClock, null, 'the shark clock', STEP_MS)
        .then(() => true, () => false);
      const startNote = started ? '' : await m.page.evaluate(() => (document.querySelector('.mk-shark-note, [data-mako-shark-note]') || {}).textContent || '');
      ctx.check('clicking the brain tab starts the shark (the renderer drew with software WebGL)', started, startNote || (await m.log()).slice(-400));
      if (!started) return;
      const reduced = (await clock()).reduced;
      ctx.check('the runner does not ask for reduced motion (that holds the shark still on purpose)', reduced === false, String(reduced));
      if (reduced) return;
      const w1 = await watch();
      ctx.check(`on the brain tab the shark draws (at least ${MIN_FRAMES_SHOWN} frames in ${WATCH_MS} ms) and its canvas shows`, drawing(w1) && w1.after.canvasShown, detail(w1));

      await m.page.click('#makoTab-control');
      await m.waitFor(() => document.documentElement.getAttribute('data-mako-tab') === 'control', null, 'the control room');
      const w2 = await watch();
      ctx.check(`on the control room the shark draws nothing (0 frames in ${WATCH_MS} ms) and its clock is stopped`, still(w2), detail(w2));

      await m.page.click('#makoTab-brain');
      await m.waitFor(() => document.documentElement.getAttribute('data-mako-tab') === 'brain', null, 'the brain tab again');
      const w3 = await watch();
      ctx.check('back on the brain tab it draws again', drawing(w3) && w3.after.canvasShown, detail(w3));

      await m.page.click('#makoSettingsOpen');
      await m.waitFor(() => { const s = document.getElementById('makoSettings'); return !!s && !s.hidden; }, null, 'the Settings page')
        .catch(() => { /* the check below says what it saw */ });
      const w4 = await watch();
      ctx.check('with the Settings page open the shark draws nothing', still(w4), detail(w4));
      await m.page.click('#makoTab-brain');
      await m.waitFor(() => { const s = document.getElementById('makoSettings'); return !s || s.hidden; }, null, 'Settings closed by the brain tab')
        .catch(() => { /* the check below says what it saw */ });
      const w5 = await watch();
      ctx.check('clicking the brain tab from Settings shows the shark drawing again', drawing(w5) && w5.after.canvasShown, detail(w5));

      const sharkLines = (await m.log()).split(/\r?\n/).filter((l) => /^\[shark\] REFUSED/.test(l));
      ctx.check('no "[shark] REFUSED" line in Logs', sharkLines.length === 0, sharkLines.join(' | '));
      const errs = await mainErrors(m);
      ctx.check('no [main error] line in Logs (beyond the ones the harness expects)', errs.length === 0, errs.join(' | '));
      ctx.check('no uncaught page error', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    },
  },
];

module.exports = { SCENARIOS, EXPECTED_LEVEL_ARGS, EXPECTED_MAIN_ERRORS, NO_PR_DATA, EXPECTED_BUNDLE, EXPECTED_ROUTINES_URL, sessionRecord, stubOpenExternal, openView, mainErrors };
