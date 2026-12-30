'use strict';
// Run: node app/e2e/brain-tab.js [--artifacts <dir>] [--keep]
//
// S18 (the brain tab), "Done when": "Live task nodes from real panes; ... Ctrl+F finds a node".
// The real Mako, started as the dev copy in a fresh `mako-e2e-*` profile through cut-checks.js's
// harness (isolated-profile.js, no real GitHub), with two real shell panes in a made-up repository:
//   1. both panes show on the brain tab's stage as live task nodes, one node each, in that repo;
//   2. a word the second pane's shell prints, as its latest line, reaches its node: Ctrl+F, then the word, finds that pane
//      and only that one, marks its node and says which pane it shows; Enter moves the keyboard to
//      the node;
//   3. the pane closed from its ✕ leaves the stage, the other stays, and Ctrl+F still finds the
//      closed one, marked finished (nothing disappears).
// With --artifacts it takes one picture of the stage after the find (brain-tab-find.png).
// Every check fails the run visibly; nothing is skipped. What it doesn't cover: a Claude pane's
// hook status (the shell panes report none, so both nodes read "Status unknown") and a card answer, which
// needs a pane that asks; both are named in the PR.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const FIND_WORD = 'makofindword42';
const STEP_MS = 20000;
// The stage redraws on a pane's status and every 5 s while the brain tab shows (renderer/app.js).
const STAGE_MS = 15000;

const SCENARIO = {
  id: 'brain-tab-live-nodes',
  steps: [],
  title: 'S18: real panes show as live nodes on the brain tab, and Ctrl+F finds one by what it printed',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    const repo = ctx.repo('alpha');
    // A shell pane runs powershell.exe (app/main.js, pty-start). Off Windows, so the scenario can run
    // on a Linux or Mac PC too, a stand-in of that name first on PATH starts /bin/sh; CI runs it on
    // Windows with the real PowerShell.
    if (process.platform !== 'win32') {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, '#!/bin/sh\nexec /bin/sh -i\n');
      fs.chmodSync(shim, 0o755);
    }
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
    const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp') });

    // The control room's Terminals view, then two plain shell panes in the seeded repo. Panes are
    // tabs in the control room's dock, so only the one in front is in the page: each new pane comes
    // to the front, and main's Logs line counts the shells started.
    const PANE = '.term-pane';
    const started = async () => ((await m.log()).match(/pty-start: pty\.spawn END ok/g) || []).length;
    await m.page.click('.tab[data-tab="terminals"]');
    for (let i = 1; i <= 2; i++) {
      await m.page.click('#newTermShell');
      const end = Date.now() + STEP_MS;
      while (await started() < i && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
      const up = await started() >= i && await m.waitFor((sel) => !!document.querySelector(`${sel} .xterm`), PANE, `shell pane ${i}`, STEP_MS).then(() => true, () => false);
      ctx.check(`shell pane ${i} opened`, up, (await m.log()).split(/\r?\n/).filter((l) => /pty|refus/i.test(l)).slice(-6).join(' / '));
      if (!up) { await m.close(); return; }
    }
    // Type into the pane in front (the second): a word only it prints, which stays its latest line
    // (the find reads a pane's title, repo, branch and latest line), as a running program's last
    // output does. The same command line works in PowerShell and in a Unix shell.
    const front = m.page.locator(PANE).first();
    await front.locator('.xterm').click();
    await m.page.keyboard.type(`echo ${FIND_WORD}; sleep 120`);
    await m.page.keyboard.press('Enter');

    // ---- 1. live nodes on the brain tab ----
    const NODES = '#makoStageField .mk-node[data-task]';
    const nodes = () => m.page.$$eval(NODES, (ns) => ns.map((n) => ({ id: n.getAttribute('data-task'), state: n.getAttribute('data-state'), text: n.textContent, hit: n.classList.contains('mk-node-hit') })));
    await m.page.click('#makoTab-brain');
    const nodesUp = await m.waitFor((sel) => document.querySelectorAll(sel).length === 2, NODES, 'two nodes', STAGE_MS).then(() => true, () => false);
    const seen = await nodes();
    ctx.check('1: each of the two shell panes has its own node on the stage', nodesUp && seen.length === 2 && seen[0].id !== seen[1].id, JSON.stringify(seen));
    ctx.check('1: both nodes are live (a pane state word, not finished)', seen.length === 2 && seen.every((n) => n.state && n.state !== 'exited'), JSON.stringify(seen));
    ctx.check('1: each node names the made-up repo', seen.length === 2 && seen.every((n) => n.text.includes('alpha')), JSON.stringify(seen));

    // ---- 2. Ctrl+F finds the pane by what it printed ----
    await m.page.locator('#makoPanel-brain').click({ position: { x: 5, y: 5 } });
    await m.page.keyboard.press('Control+F');
    const inBox = await m.waitFor(() => document.activeElement && document.activeElement.id === 'makoStageFind', null, 'the find box', 5000).then(() => true, () => false);
    ctx.check('2: Ctrl F puts the keyboard in the stage\'s find box', inBox);
    await m.page.keyboard.type(FIND_WORD);
    const status = () => m.page.evaluate(() => (document.getElementById('makoStageFindStatus') || {}).textContent || '');
    // The word reaches the node with the stage's next read of the pane (at most 5 s).
    const found = await m.waitFor((sel) => document.querySelectorAll(`${sel}.mk-node-hit`).length > 0, NODES, 'a hit', STAGE_MS).then(() => true, () => false);
    const afterFind = await nodes();
    const hits = afterFind.filter((n) => n.hit);
    ctx.check('2: exactly one node is marked as found', found && hits.length === 1 && afterFind.length === 2, `${await status()} ${JSON.stringify(afterFind)}`);
    // The find line is written only when the find box changes (brain-stage.js find), not when a
    // later read of the pane brings the match: so the word is typed again, as Blue would, and the
    // line is waited for.
    await m.page.fill('#makoStageFind', FIND_WORD);
    await m.waitFor(() => /^1 found; showing \S/.test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), null, 'the find line', 5000)
      .then(() => true, () => false);
    const said = await status();
    ctx.check('2: the find line says one task was found and shows it', /^1 found; showing \S/.test(said), said);
    const hitId = hits.length === 1 ? hits[0].id : null;
    const otherId = hitId ? (afterFind.find((n) => n.id !== hitId) || {}).id : null;
    await m.page.keyboard.press('Enter');
    const focused = await m.waitFor((id) => !!id && !!document.activeElement && document.activeElement.getAttribute('data-task') === id, hitId, 'the node focus', 5000).then(() => true, () => false);
    ctx.check('2: Enter moves the keyboard to the found node', focused,
      await m.page.evaluate(() => (document.activeElement ? `${document.activeElement.tagName} ${document.activeElement.getAttribute('data-task')}` : 'nothing')));
    await shot(m, 'brain-tab-find.png');

    // ---- 3. the closed pane leaves the stage, and Ctrl+F still finds it ----
    // Blue's own close: the ✕ of the pane that printed the word, still in front in the control room.
    await m.page.click('#makoTab-control');
    await m.page.click('.tab[data-tab="terminals"]');
    // Each pane has a tab in the control room's dock, in front or not: one tab less is a real close.
    const TABS = '.dv-tab';
    const tabsBefore = await m.page.evaluate((sel) => document.querySelectorAll(sel).length, TABS);
    await front.locator('.term-head .x').click();
    const closed = tabsBefore === 2 && await m.waitFor((sel) => document.querySelectorAll(sel).length === 1, TABS, 'the pane to close', STEP_MS).then(() => true, () => false);
    ctx.check('3: the pane closed from its ✕ (its dock tab is gone)', closed,
      `${tabsBefore} tab(s) before, ${await m.page.evaluate((sel) => document.querySelectorAll(sel).length, TABS)} after`);
    // The stage is redrawn when a pane closes; off screen it must add no line, as nobody would hear it.
    const hiddenLine = await m.page.evaluate(() => (document.getElementById('makoStageSpoken') || { textContent: 'no region' }).textContent);
    ctx.check('3: nothing is said about it while the brain tab is hidden', !/Closed|no region/.test(hiddenLine), hiddenLine);
    await m.page.click('#makoTab-brain');
    const gone = await m.waitFor(([sel, a, b]) => !!a && !!b && !document.querySelector(`${sel}[data-task="${a}"]`) && !!document.querySelector(`${sel}[data-task="${b}"]`),
      [NODES, hitId, otherId], 'the closed node to leave', STAGE_MS).then(() => true, () => false);
    ctx.check('3: the found node (the closed pane) left the stage, and the other pane\'s node stayed', gone, JSON.stringify(await nodes()));
    // Brief 3.6: the pane was closed with this tab hidden; the line is added to the page's polite live
    // region, itself out of sight, once the tab is on screen.
    await m.waitFor(() => /: Closed\.$/.test((document.getElementById('makoStageSpoken') || {}).textContent || ''), null, 'the closed line', 10000).then(() => true, () => false);
    const spoken = await m.page.evaluate(() => {
      const r = document.getElementById('makoStageSpoken');
      const b = r ? r.getBoundingClientRect() : null;
      return r ? { live: r.getAttribute('aria-live'), last: r.lastElementChild ? r.lastElementChild.textContent : '', w: b.width, h: b.height, shown: getComputedStyle(r).display !== 'none' } : null;
    });
    ctx.check('3: the closed agent is named in the screen reader\'s region once the tab is shown', !!spoken && spoken.live === 'polite' && spoken.shown && spoken.w === 1 && spoken.h === 1 && /: Closed\.$/.test(spoken.last), JSON.stringify(spoken));
    await m.page.fill('#makoStageFind', FIND_WORD);
    const finished = await m.waitFor(() => /^1 found, all finished: \S/.test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), null, 'the finished find', 5000)
      .then(() => true, () => false);
    ctx.check('3: Ctrl F still finds the closed pane, marked finished', finished, await status());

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
    else { process.stderr.write(`brain-tab: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const result = await runScenario(SCENARIO, opts);
  const v = verdict([result], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain tab: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-tab crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, FIND_WORD };
