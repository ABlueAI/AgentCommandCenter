'use strict';
// Run: node app/e2e/brain-tab-buttons.js [--artifacts <dir>] [--keep]
// (CI runs it through app/e2e/brain-tab.js, after that script's own scenario.)
//
// S18 (the brain tab), "Automated end-to-end tests for the tab pass": the buttons that reached main
// without a real click. The real Mako, started as the stable copy in a fresh `mako-e2e-*` profile
// through cut-checks.js's harness, with the stub `claude` in two agents' panes and made-up answers in
// place of GitHub (isolated-profile.js):
//   1. Peek (#992) on a pane's In-focus card shows what that pane printed and says it only reads;
//      Read again keeps it, Hide peek takes it away;
//   2. Open PR (#998) on a finished agent's card opens that branch's own PR; a click the page makes
//      itself opens nothing; an agent whose branch has no PR says so in words and opens nothing;
//   3. "Marked ready on GitHub" (#1010) lists five PRs, "Show all" the rest, never a draft or one
//      that waits for Blue; a click on a row opens that PR.
// No link is ever opened: Electron's own shell.openExternal is replaced in the running copy before
// the first click, and every address it is given is recorded and compared.
// The stage view picker after a restart (#837) is checked in screen-fixes.js, item 5.
// With --artifacts it takes brain-buttons-peek.png, brain-buttons-open-pr.png and
// brain-buttons-ready.png. Every check fails the run visibly; nothing is skipped.
//
// "Turn ended" comes from pane status on Windows, set up from its own button, with the stub running
// the Stop hook as Claude Code does. Pane status talks over a Windows named pipe, so off Windows (a
// builder's Linux or Mac machine, never CI) the script sends the page that one status itself.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const STEP_MS = 20000;
const STAGE_MS = 20000;
// The panel's first answer comes before GitHub's; the next is at most 30 s later (renderer/app.js).
const READY_MS = 45000;
const STUB_LINE = 'mako-e2e claude stub ready';
const PR_NUMBER = 41;
const PR_URL = `https://github.com/mako-e2e/alpha/pull/${PR_NUMBER}`;
const READY_SHOWN = 5;
const READY = Object.freeze([801, 802, 803, 804, 805, 806, 807]);
const NOT_READY = Object.freeze({ draft: 808, waitsForBlue: 809 });
const makoPrUrl = (n) => `https://github.com/ABlueAI/AgentCommandCenter/pull/${n}`;

// The GitHub answers, by exact path and query, in the shape GitHub's REST API gives.
function githubAnswers(headSha) {
  const pr = (repo, number, ref, o) => Object.assign({
    number, title: `Made-up PR ${number}`, state: 'open', draft: false, merged_at: null, labels: [],
    user: { login: 'ABlueAgent' }, base: { ref: 'main' }, head: { ref, sha: headSha, repo: { full_name: repo } },
  }, o);
  const mako = 'ABlueAI/AgentCommandCenter';
  return {
    // Mako's reader of a repo's open PRs asks for the whole list, or page by page (#1225): both get it.
    '/repos/mako-e2e/alpha/pulls?state=open&per_page=100': [pr('mako-e2e/alpha', PR_NUMBER, 'agent/has-pr', { draft: true })],
    '/repos/mako-e2e/alpha/pulls?state=open&per_page=100&page=1': [pr('mako-e2e/alpha', PR_NUMBER, 'agent/has-pr', { draft: true })],
    '/repos/mako-e2e/alpha/pulls?state=closed&sort=updated&direction=desc&per_page=100': [],
    [`/repos/${mako}/pulls?state=open&base=main&per_page=100&page=1`]: [
      ...READY.map((n) => pr(mako, n, `claude/made-up-${n}`)),
      pr(mako, NOT_READY.draft, 'claude/made-up-draft', { draft: true }),
      pr(mako, NOT_READY.waitsForBlue, 'claude/made-up-asks', { labels: [{ name: 'needs-blue' }] }),
    ],
  };
}

const SCENARIO = {
  id: 'brain-tab-buttons',
  steps: [],
  rows: ['S18'],
  title: 'S18: Peek, Open PR and the "Marked ready on GitHub" rows, clicked for real',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    const helpers = require('../helper-programs.js');
    const git = (args, cwd) => String(helpers.execFileSync(helpers.path('git'), args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();

    // ---- the made-up world: two agents, one with a PR on its branch ----
    const calls = ctx.installClaudeStub();
    // The stub runs the hook through app/helper-programs.js, found beside it (brain-card-answer.js).
    const stubJs = path.join(__dirname, 'stubs', 'claude-stub.js');
    if (ctx.isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'claude.cmd'), `@node "${stubJs}" %*\r\n`);
    else {
      // A Claude pane starts through powershell.exe (app/main.js, pty-start); a stand-in of that name
      // starts the stub itself (as brain-tab.js does for a shell pane).
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, `#!/bin/sh\nexec node "${stubJs}"\n`);
      fs.chmodSync(shim, 0o755);
    }
    const stubLog = path.join(ctx.paths.root, 'claude-stub.log');
    if (ctx.isWindows) fs.writeFileSync(`${stubLog}.turns.json`, '{}\n');
    const hookEvents = () => (fs.existsSync(`${stubLog}.events.jsonl`) ? fs.readFileSync(`${stubLog}.events.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    const repo = ctx.repo('alpha');
    const AGENTS = ['has-pr', 'no-pr'];
    for (const a of AGENTS) ctx.agentWorktree(repo, a);
    // Merged work is read from git's origin/main, which a real clone always has.
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo);
    const answers = path.join(ctx.paths.root, 'github-answers.json');
    ctx.writeJson(answers, githubAnswers(git(['rev-parse', 'HEAD'], repo)));
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' }, 'stable');
    const m = await ctx.launch({ instance: 'stable', githubAnswers: answers });

    // ---- links are recorded, never opened ----
    const recording = await m.app.evaluate(({ shell }) => {
      globalThis.makoE2eLinks = [];
      const record = async (url) => { globalThis.makoE2eLinks.push(String(url)); };
      shell.openExternal = record;
      return shell.openExternal === record;
    });
    ctx.check('links are recorded instead of opened', recording);
    // A failed step just returns: runScenario takes the failure's picture, then closes the copy.
    if (!recording) return;
    const links = () => m.app.evaluate(() => globalThis.makoE2eLinks.slice());
    // The links after `n` of them, once there are more or `ms` has passed.
    const linksAfter = async (n, ms) => {
      const end = Date.now() + ms;
      let all = await links();
      while (all.length <= n && Date.now() < end) { await new Promise((r) => setTimeout(r, 100)); all = await links(); }
      return all.slice(n);
    };

    // ---- pane status on (Windows), then a Claude pane in each agent's folder ----
    if (ctx.isWindows) {
      await m.page.click('.tab[data-tab="terminals"]');
      const SETUP = '#paneStatusHost .pane-status-setup';
      await m.page.click(`${SETUP}.ps-setup-off .pane-status-setup-action`, { timeout: STEP_MS });
      const on = await m.waitFor((sel) => !!document.querySelector(`${sel}.ps-setup-on`), SETUP, 'pane status on', 30000).then(() => true, () => false);
      ctx.check('pane status is on, from its own button', on, (await m.log()).split(/\r?\n/).filter((l) => /pane-status/.test(l)).slice(-4).join(' / '));
      if (!on) return;
    }
    for (const [i, a] of AGENTS.entries()) {
      await m.page.click('.tab[data-tab="agents"]');
      await m.page.locator('#agentGrid .card', { hasText: `alpha-${a}` }).locator('[data-act="claude"]').click({ timeout: STEP_MS });
      const end = Date.now() + STEP_MS;
      while (calls().length <= i && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
      ctx.check(`the Claude button on ${a}'s card started a pane in its folder`, calls().length === i + 1 && path.basename(calls()[i].cwd) === `alpha-${a}`, JSON.stringify(calls().map((c) => c.cwd)));
      if (calls().length !== i + 1) return;
    }

    // ---- the brain tab: each pane's node, by its branch ----
    await m.page.click('#makoTab-brain');
    const NODES = '#makoStageField .mk-node[data-task]';
    const nodesUp = await m.waitFor((sel) => document.querySelectorAll(sel).length === 2, NODES, 'two nodes', STAGE_MS).then(() => true, () => false);
    ctx.check('both panes have a node on the stage', nodesUp);
    if (!nodesUp) return;
    const CARD = '#makoBrainRight .mk-infocus';
    const card = () => m.page.evaluate((sel) => { const c = document.querySelector(sel); return c ? { state: c.getAttribute('data-state'), text: c.textContent } : null; }, CARD);
    const ids = await m.page.$$eval(NODES, (ns) => ns.map((n) => n.getAttribute('data-task')));
    const nodeOf = {};
    for (const id of ids) {
      await m.page.click(`${NODES}[data-task="${id}"]`);
      const c = await card();
      const a = AGENTS.find((x) => c && c.text.includes(`agent/${x}`));
      if (a) nodeOf[a] = `${NODES}[data-task="${id}"]`;
    }
    ctx.check('a click on each node opens its card, which names its branch', AGENTS.every((a) => nodeOf[a]), JSON.stringify(nodeOf));
    if (!AGENTS.every((a) => nodeOf[a])) return;

    // ---- 1. Peek ----
    const peek = () => m.page.evaluate(() => { const p = document.getElementById('makoPeek'); return p ? { read: !!p.querySelector('[data-peek="read"]'), says: p.textContent, lines: (document.getElementById('makoPeekLines') || {}).textContent || '' } : null; });
    await m.page.click(nodeOf['has-pr']);
    ctx.check('1: nothing is peeked at before the click', await peek() === null);
    await m.page.click(`${CARD} [data-action="peek"]`);
    let p = await peek();
    ctx.check('1: Peek shows the line the pane printed', !!p && p.read && p.lines.includes(STUB_LINE), JSON.stringify(p));
    ctx.check('1: and says it only reads', !!p && /Read only: nothing is sent to it\./.test(p.says), JSON.stringify(p));
    await shot(m, 'brain-buttons-peek.png');
    // Marked first: Read again draws a new box from a new read, so the mark is gone only if it worked.
    await m.page.evaluate(() => document.getElementById('makoPeek').setAttribute('data-e2e-old', '1'));
    await m.page.click('#makoPeek [data-action="peekAgain"]');
    const redrawn = await m.page.evaluate(() => { const b = document.getElementById('makoPeek'); return !!b && !b.hasAttribute('data-e2e-old'); });
    p = await peek();
    ctx.check('1: Read again reads the pane again', redrawn && !!p && p.read && p.lines.includes(STUB_LINE), JSON.stringify(p));
    await m.page.click('#makoPeek [data-action="peekHide"]');
    ctx.check('1: Hide peek takes it away', await peek() === null && await card() !== null);

    // ---- 2. Open PR on finished agents ----
    if (ctx.isWindows) fs.writeFileSync(`${stubLog}.end-turn`, '\n');
    else {
      process.stdout.write('    (off Windows: this script sends "turn ended" to the page; no hook ran)\n');
      await m.app.evaluate(({ BrowserWindow }, panes) => {
        for (const paneId of panes) BrowserWindow.getAllWindows()[0].webContents.send('pane-status-view', { paneId, state: 'turn ended', reason: null });
      }, ids);
    }
    const ended = await m.waitFor((sel) => { const ns = [...document.querySelectorAll(sel)]; return ns.length === 2 && ns.every((n) => n.getAttribute('data-state') === 'ended'); }, NODES, 'both turns ended', STAGE_MS).then(() => true, () => false);
    ctx.check('2: both agents\' turns ended', ended, `${JSON.stringify(await m.page.$$eval(NODES, (ns) => ns.map((n) => n.getAttribute('data-state'))))} / hook: ${JSON.stringify(hookEvents())}`);
    if (!ended) return;
    const said = () => m.page.evaluate(() => (document.getElementById('makoStageFindStatus') || {}).textContent || '');
    const saidMatches = (re) => m.waitFor((src) => new RegExp(src).test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), re.source, 'the line', 5000).then(() => true, () => false);
    const OPEN_PR = `${CARD}[data-state="finished"] [data-action="openPr"]`;

    await m.page.click(nodeOf['has-pr']);
    await m.page.evaluate((sel) => document.querySelector(sel).click(), OPEN_PR);
    ctx.check('2: a click the page made itself is refused in words', await saidMatches(/^Not opened: not-blue\. /), await said());
    await new Promise((r) => setTimeout(r, 1000));
    ctx.check('2: and opens nothing', (await links()).length === 0, JSON.stringify(await links()));
    await m.page.click(OPEN_PR);
    const opened = await linksAfter(0, 5000);
    ctx.check('2: Open PR opens the PR on that agent\'s own branch', opened.length === 1 && opened[0] === PR_URL, `${JSON.stringify(opened)} / ${await said()}`);
    ctx.check('2: and says which PR it opens', await saidMatches(new RegExp(`^Opening PR #${PR_NUMBER} for `)), await said());
    await shot(m, 'brain-buttons-open-pr.png');

    await m.page.click(nodeOf['no-pr']);
    await m.page.click(OPEN_PR);
    ctx.check('2: an agent whose branch has no PR says so', await saidMatches(/^Not opened: no-pr\. This pane's branch has no PR /), await said());
    await new Promise((r) => setTimeout(r, 1000));
    ctx.check('2: and opens nothing', (await links()).length === 1, JSON.stringify(await links()));

    // ---- 3. "Marked ready on GitHub" ----
    await m.page.click(`${CARD} [data-action="backToRightNow"]`);
    const ROWS = '#makoRightReadyList [data-pr]';
    const rows = () => m.page.$$eval(ROWS, (bs) => bs.map((b) => Number(b.getAttribute('data-pr'))));
    const listed = await m.waitFor((sel) => document.querySelectorAll(sel).length > 0, ROWS, 'the ready list', READY_MS).then(() => true, () => false);
    ctx.check('3: the list shows the first five', listed && JSON.stringify(await rows()) === JSON.stringify(READY.slice(0, READY_SHOWN)),
      `${JSON.stringify(await rows())} / ${await m.page.evaluate(() => (document.getElementById('makoRightReady') || {}).textContent || 'no list')}`);
    if (!listed) return;
    const more = () => m.page.evaluate(() => { const b = document.getElementById('makoReadyMore'); return b ? `${b.textContent} ${b.getAttribute('aria-expanded')}` : 'no button'; });
    ctx.check('3: with a button for the rest', await more() === `Show all ${READY.length} false`, await more());
    await m.page.click('#makoReadyMore');
    ctx.check('3: Show all shows every ready PR, and no draft or PR that waits for Blue', JSON.stringify(await rows()) === JSON.stringify(READY), JSON.stringify(await rows()));
    await shot(m, 'brain-buttons-ready.png');
    const last = READY[READY.length - 1];
    const before = (await links()).length;
    await m.page.click(`#makoRightReadyList [data-pr="${last}"]`);
    const got = await linksAfter(before, 5000);
    ctx.check('3: a click on a row that was hidden opens that PR', got.length === 1 && got[0] === makoPrUrl(last), JSON.stringify(got));
    await m.page.click('#makoReadyMore');
    ctx.check('3: Show fewer goes back to five', (await rows()).length === READY_SHOWN && await more() === `Show all ${READY.length} false`, `${JSON.stringify(await rows())} ${await more()}`);

    ctx.check('only the two links Blue clicked were asked for', JSON.stringify(await links()) === JSON.stringify([PR_URL, makoPrUrl(last)]), JSON.stringify(await links()));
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
    else { process.stderr.write(`brain-tab-buttons: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const v = verdict([await runScenario(SCENARIO, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain tab buttons: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-tab-buttons crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, githubAnswers, STUB_LINE, PR_NUMBER, PR_URL, READY, READY_SHOWN, NOT_READY };
