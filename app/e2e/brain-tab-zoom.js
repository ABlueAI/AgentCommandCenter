'use strict';
// Run: node app/e2e/brain-tab-zoom.js [--artifacts <dir>] [--keep]
// (CI runs it through app/e2e/brain-tab.js, after that script's other scenarios.)
//
// S81 (the zoom web, docs/COMPOSER-V1.md V8), "Done when": "Ctrl F finds a node after zoom". Until now
// only tests with made-up tasks folded the stage. The real Mako, the dev copy in a fresh `mako-e2e-*`
// profile through cut-checks.js's harness, with nine real shell panes in two made-up repositories,
// one more than the stage shows one by one:
//   1. the nine tasks fold into one node per repo, each with its count and a short preview;
//   2. a click on a repo's node fans its tasks out on the same stage, and the other repo folds;
//   3. Ctrl+F, then a word only a pane inside the folded repo printed, opens that repo and marks that
//      one node; Enter moves the keyboard to it;
//   4. "Group by kind" folds all nine into one node; a click on it lists them in the right panel, a
//      click in that list opens the task's card, and "Back to Right now" folds them again; "No
//      grouping" shows nine separate nodes, inside the stage and each clickable;
//   5. Pause keeps the stage as it is while a pane closes; Resume takes the closed one off, and the
//      eight that are left show one by one although "Group by repo" is chosen again.
// With --artifacts it takes brain-zoom-folded.png, brain-zoom-found.png and brain-zoom-all.png.
// Every check fails the run visibly; nothing is skipped. Not covered: groups coloured by a task that
// needs Blue (shell panes report no status, so every node here reads "Status unknown").

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const PANES = Object.freeze({ alpha: 5, beta: 4 });
const TOTAL = 9;
const FIND_WORD = 'makozoomword57';
const STEP_MS = 20000;
// The stage redraws on a pane's status and every 5 s while the brain tab shows (renderer/app.js).
const STAGE_MS = 15000;
// Longer than one such redraw, so a stage that did not freeze would have changed.
const FROZEN_MS = 7000;

const SCENARIO = {
  id: 'brain-tab-zoom',
  steps: [],
  rows: ['S81'],
  title: 'S81: nine real panes fold by repo, fan out on a click, and Ctrl+F finds one inside a folded repo',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    const repos = { alpha: ctx.repo('alpha'), beta: ctx.repo('beta') };
    // Off Windows a stand-in named powershell.exe starts /bin/sh, as brain-tab.js does.
    if (process.platform !== 'win32') {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, '#!/bin/sh\nexec /bin/sh -i\n');
      fs.chmodSync(shim, 0o755);
    }
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repos.alpha });
    const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });
    const settled = (fn, arg, label, ms) => m.waitFor(fn, arg, label, ms || STAGE_MS).then(() => true, () => false);

    // ---- five shell panes in alpha, four in beta ----
    const started = async () => ((await m.log()).match(/pty-start: pty\.spawn END ok/g) || []).length;
    let n = 0;
    for (const repo of Object.keys(PANES)) {
      if (repo !== 'alpha') {
        await m.page.click(`#makoRail button[aria-label="${repo}"]`);
        const on = await settled((want) => document.getElementById('repoSelect').value === want, repos[repo], 'the repo switch');
        ctx.check(`the ${repo} emblem switches to that repo`, on);
        if (!on) return;
      }
      await m.page.click('.tab[data-tab="terminals"]');
      for (let i = 0; i < PANES[repo]; i++) {
        await m.page.click('#newTermShell');
        n += 1;
        const end = Date.now() + STEP_MS;
        while (await started() < n && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
        if (await started() < n) {
          ctx.check(`shell pane ${n} opened`, false, (await m.log()).split(/\r?\n/).filter((l) => /pty|refus/i.test(l)).slice(-6).join(' / '));
          return;
        }
      }
    }
    ctx.check(`${TOTAL} shell panes opened, one after another`, n === TOTAL, String(n));
    // The pane in front is the newest, in beta: a word only it prints, which stays its latest line.
    await m.page.locator('.term-pane .xterm').first().click();
    await m.page.keyboard.type(`echo ${FIND_WORD}; sleep 200`);
    await m.page.keyboard.press('Enter');

    // ---- 1. folded ----
    await m.page.click('#makoTab-brain');
    const FIELD = '#makoStageField';
    const stage = () => m.page.evaluate((f) => ({
      groups: [...document.querySelectorAll(`${f} [data-group]`)].map((b) => ({ key: b.getAttribute('data-group'), text: b.textContent, preview: (b.querySelector('[data-preview]') || {}).textContent || '' })),
      tasks: [...document.querySelectorAll(`${f} .mk-node[data-task]`)].map((b) => ({ id: b.getAttribute('data-task'), text: b.textContent, hit: b.classList.contains('mk-node-hit') })),
    }), FIELD);
    const drawn = (groups, tasks) => settled(([f, g, t]) => document.querySelectorAll(`${f} [data-group]`).length === g && document.querySelectorAll(`${f} .mk-node[data-task]`).length === t,
      [FIELD, groups, tasks], `${groups} groups and ${tasks} tasks`);
    const group = (s, key) => s.groups.find((g) => g.key === key);
    const folded = await drawn(2, 0);
    let s = await stage();
    ctx.check('1: nine tasks fold into one node per repo', folded && !!group(s, 'alpha') && !!group(s, 'beta'), JSON.stringify(s));
    if (!folded) return;
    ctx.check('1: each node counts its repo\'s tasks', Object.keys(PANES).every((r) => group(s, r).text.includes(`${r} · ${PANES[r]}`)), JSON.stringify(s.groups));
    ctx.check('1: and previews one of them', s.groups.every((g) => /^Top: \S/.test(g.preview)), JSON.stringify(s.groups));
    await shot(m, 'brain-zoom-folded.png');

    // ---- 2. a click fans one repo out ----
    // beta first, until the card of its newest pane shows the word as that pane's latest line: a match
    // the stage reads only after the search was typed is named on the find line but opens nothing
    // (#876), and a PowerShell on a busy machine can take seconds to print it.
    await m.page.click(`${FIELD} [data-group="beta"]`);
    const betaUp = await drawn(1, PANES.beta);
    s = await stage();
    ctx.check('2: a click on beta shows its four tasks, and alpha stays folded', betaUp && !!group(s, 'alpha'), JSON.stringify(s));
    if (!betaUp) return;
    const newest = s.tasks.map((t) => t.id).sort((x, y) => Number(x.replace(/\D/g, '')) - Number(y.replace(/\D/g, ''))).pop();
    await m.page.click(`${FIELD} [data-task="${newest}"]`);
    const cardText = () => m.page.evaluate(() => (document.querySelector('#makoBrainRight .mk-infocus') || {}).textContent || '');
    const printed = await settled((w) => ((document.querySelector('#makoBrainRight .mk-infocus') || {}).textContent || '').includes(w), FIND_WORD, 'the printed word', 40000);
    ctx.check('2: the newest one\'s card shows the word its pane printed', printed, (await cardText()).slice(0, 300));
    if (!printed) return;
    await m.page.click(`${FIELD} [data-group="alpha"]`);
    const fanned = await drawn(1, PANES.alpha);
    s = await stage();
    ctx.check('2: a click on alpha shows its five tasks and folds beta', fanned && !!group(s, 'beta'), JSON.stringify(s));
    if (!fanned) return;
    const alphaIds = s.tasks.map((t) => t.id);
    await m.page.click(`${FIELD} [data-task="${alphaIds[0]}"]`);
    const card = await cardText();
    ctx.check('2: a click on one of them opens its card, which names alpha', card.includes('alpha') && !card.includes('beta'), card.slice(0, 200));

    // ---- 3. Ctrl+F reaches into the folded repo ----
    await m.page.keyboard.press('Control+F');
    ctx.check('3: Ctrl F puts the keyboard in the find box', await settled(() => document.activeElement === document.getElementById('makoStageFind'), null, 'the find box', 5000));
    const said = () => m.page.evaluate(() => (document.getElementById('makoStageFindStatus') || {}).textContent || '');
    await m.page.keyboard.type(FIND_WORD);
    const found = await settled(() => /^1 found; showing \S/.test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), null, 'the find');
    const opened = await drawn(1, PANES.beta);
    s = await stage();
    const hits = s.tasks.filter((t) => t.hit);
    ctx.check('3: the word opens beta and folds alpha', found && opened && !!group(s, 'alpha'), `${await said()} ${JSON.stringify(s)}`);
    ctx.check('3: exactly one node is marked as found, one that was folded away', hits.length === 1 && !alphaIds.includes(hits[0].id), JSON.stringify(s.tasks));
    if (hits.length !== 1) return;
    const hitId = hits[0].id;
    await shot(m, 'brain-zoom-found.png');
    await m.page.keyboard.press('Enter');
    ctx.check('3: Enter moves the keyboard to the found node', await settled((id) => !!document.activeElement && document.activeElement.getAttribute('data-task') === id, hitId, 'the found node\'s focus', 5000));
    await m.page.fill('#makoStageFind', '');

    // ---- 4. the other two groupings ----
    await m.page.selectOption('#makoStageGroup', 'kind');
    const byKind = await drawn(1, 0);
    s = await stage();
    ctx.check('4: Group by kind folds the nine shells into one node', byKind && s.groups[0].text.includes(` · ${TOTAL}`), JSON.stringify(s));
    if (!byKind) return;
    // A click on that node fans its tasks out and lists them in the right panel (design brief 4.1,
    // the panel's "Category" state); a click in the list opens that task's card.
    // The card from step 2 is still open and hides the list (brain-stage.js drawCategory), so it is
    // closed first.
    await m.page.click('#makoBrainRight .mk-infocus [data-action="backToRightNow"]');
    await m.page.click(`${FIELD} [data-group]`);
    const kindOut = await drawn(0, TOTAL);
    const listed = () => m.page.evaluate(() => ({ title: (document.getElementById('makoCategoryTitle') || {}).textContent || '', ids: [...document.querySelectorAll('#makoCategory [data-task]')].map((b) => b.getAttribute('data-task')) }));
    s = await stage();
    let cat = await listed();
    const same = (x, y) => x.length === y.length && new Set(x).size === x.length && x.every((id) => y.includes(id));
    ctx.check('4: a click on it lists the same nine tasks in the right panel', kindOut && cat.title.endsWith(` · ${TOTAL} tasks`) && same(cat.ids, s.tasks.map((t) => t.id)), JSON.stringify({ cat, tasks: s.tasks }));
    if (!kindOut || !cat.ids.length) return;
    // The pane that printed the word: its card is the only one that can show it.
    await m.page.click(`#makoCategory [data-task="${hitId}"]`);
    const itsCard = await cardText();
    ctx.check('4: a click on one in the list opens its own card', itsCard.includes(FIND_WORD) && (await listed()).ids.length === 0, itsCard.slice(0, 300));
    await m.page.click('#makoBrainRight .mk-infocus [data-action="backToRightNow"]');
    cat = await listed();
    ctx.check('4: closing the card brings the list back', cat.ids.length === TOTAL, JSON.stringify(cat));
    if (cat.ids.length !== TOTAL) return;
    await m.page.click('#makoBrainRight [data-action="categoryBack"]');
    const foldedAgain = await drawn(1, 0);
    ctx.check('4: "Back to Right now" folds the group and closes the list', foldedAgain && (await listed()).ids.length === 0 && await m.page.evaluate(() => !!document.getElementById('makoRightNow')), JSON.stringify(await stage()));
    await m.page.selectOption('#makoStageGroup', 'none');
    const all = await drawn(0, TOTAL);
    ctx.check('4: No grouping shows nine separate nodes', all, JSON.stringify(await stage()));
    if (!all) return;
    // Inside the stage, and the mouse can reach each: some point of it is not covered by another.
    const reach = await m.page.evaluate((f) => {
      const box = document.querySelector(f).getBoundingClientRect();
      return [...document.querySelectorAll(`${f} .mk-node[data-task]`)].map((b) => {
        const r = b.getBoundingClientRect();
        let points = 0;
        for (let x = r.left + 2; x < r.right; x += 4) if (b.contains(document.elementFromPoint(x, r.top + r.height / 2))) points += 1;
        return { inside: r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1, points, left: Math.round(r.left), width: Math.round(r.width) };
      });
    }, FIELD);
    ctx.check('4: every node is inside the stage and can be clicked', reach.length === TOTAL && reach.every((r) => r.inside && r.points > 0), JSON.stringify(reach));
    await shot(m, 'brain-zoom-all.png');

    // ---- 5. Pause, a pane closes, Resume ----
    await m.page.click('#makoStagePause');
    ctx.check('5: Pause says the view is paused', await settled(() => /^Paused/.test((document.getElementById('makoStageLive') || {}).textContent || ''), null, 'the paused line', 5000),
      await m.page.evaluate(() => (document.getElementById('makoStageLive') || {}).textContent));
    // Blue's own close: the ✕ of the pane in front in the control room, the one that printed the word.
    await m.page.click('#makoTab-control');
    await m.page.click('.tab[data-tab="terminals"]');
    const tabs = () => m.page.evaluate(() => document.querySelectorAll('.dv-tab').length);
    const tabsBefore = await tabs();
    await m.page.locator('.term-pane').first().locator('.term-head .x').click();
    const closed = await settled((want) => document.querySelectorAll('.dv-tab').length === want, TOTAL - 1, 'the pane to close', STEP_MS);
    ctx.check('5: a pane closed from its ✕', tabsBefore === TOTAL && closed, `${tabsBefore} dock tabs before, ${await tabs()} after`);
    await m.page.click('#makoTab-brain');
    await new Promise((r) => setTimeout(r, FROZEN_MS));
    s = await stage();
    ctx.check('5: the paused stage still shows all nine', s.groups.length === 0 && s.tasks.length === TOTAL, JSON.stringify(s));
    await m.page.click('#makoStagePause');
    const resumed = await drawn(0, TOTAL - 1);
    s = await stage();
    ctx.check('5: Resume takes the closed pane off, and only that one', resumed && !s.tasks.some((t) => t.id === hitId), JSON.stringify(s));
    await m.page.selectOption('#makoStageGroup', 'repo');
    await new Promise((r) => setTimeout(r, 500));
    s = await stage();
    ctx.check('5: eight tasks show one by one with "Group by repo" chosen', s.groups.length === 0 && s.tasks.length === TOTAL - 1, JSON.stringify(s));

    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`brain-tab-zoom: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const v = verdict([await runScenario(SCENARIO, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain tab zoom: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-tab-zoom crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, PANES, TOTAL, FIND_WORD };
