'use strict';
// Run: node app/e2e/brain-tab-actions.js [--artifacts <dir>] [--keep]
// (CI runs it through app/e2e/brain-tab.js, after that script's other scenarios.)
//
// S18 and S81 (the brain tab), "Automated end-to-end tests for the tab pass": controls no test had
// clicked for real. The real Mako, the stable copy in a fresh `mako-e2e-*` profile through
// cut-checks.js's harness, with the stub `claude` in two agents' panes:
//   1. Interrupt (Esc) on a working agent's card sends one Esc to that agent and nothing to the other;
//      a click the page makes itself sends nothing; an agent that isn't working gets no Esc;
//   2. Open pane and Terminal on a card bring that agent's pane to the front of the control room with
//      the keyboard in it: what is typed next reaches that agent only;
//   3. the Settings page's shark colours and frame rate reach the running shark, are saved, and hold
//      after a restart (S81's Settings "Shark" section).
// With --artifacts it takes brain-actions-interrupt.png and brain-actions-orion.png.
// Every check fails the run visibly; nothing is skipped.
//
// "Working" is sent to the page by this script on every system, not by a hook: what is tested is the
// path from the click to the agent's terminal. brain-card-answer.js covers the hook's path on Windows.
// The stub logs every key it gets, without saying which pane, and echoes it into its own pane, so
// Peek tells which agent got it. A real Claude Code's answer to the Esc is not covered here.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const STEP_MS = 20000;
const STAGE_MS = 15000;
const ESC = '\u001b';
const GOT = 'claude stub: got key ';
const AGENTS = Object.freeze(['busy', 'other']);
const LOOK = Object.freeze({ id: 'orion', hot: '#ffd1e8', deep: '#ff3fa4', core: 0.8 });
const RATE = '60';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const SCENARIO = {
  id: 'brain-tab-actions',
  steps: [],
  rows: ['S18', 'S81'],
  title: 'S18 and S81: Interrupt, Open pane, Terminal and the shark\'s settings, clicked for real',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    // ---- two agents' panes, each running the stub, which logs every key it gets ----
    const calls = ctx.installClaudeStub();
    const stubJs = path.join(__dirname, 'stubs', 'claude-stub.js');
    if (ctx.isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'claude.cmd'), `@node "${stubJs}" %*\r\n`);
    else {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, `#!/bin/sh\nexec node "${stubJs}"\n`);
      fs.chmodSync(shim, 0o755);
    }
    const stubLog = path.join(ctx.paths.root, 'claude-stub.log');
    fs.writeFileSync(`${stubLog}.menu.json`, JSON.stringify({ question: 'Working on it', options: [] }));
    const keys = () => (fs.existsSync(`${stubLog}.keys.jsonl`) ? fs.readFileSync(`${stubLog}.keys.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
    const keysAfter = async (n) => {
      const end = Date.now() + STEP_MS;
      while (keys().length <= n && Date.now() < end) await pause(100);
      await pause(1000); // a second key would be a fault, so give it time to show
      return keys().slice(n);
    };
    const repo = ctx.repo('alpha');
    for (const a of AGENTS) ctx.agentWorktree(repo, a);
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' }, 'stable');
    const launch = { instance: 'stable', softwareGl: true, tempDir: path.join(ctx.paths.root, 'tmp') };
    let m = await ctx.launch(launch);
    const settled = (fn, arg, label, ms) => m.waitFor(fn, arg, label, ms || STAGE_MS).then(() => true, () => false);
    for (const [i, a] of AGENTS.entries()) {
      await m.page.click('.tab[data-tab="agents"]');
      await m.page.locator('#agentGrid .card', { hasText: `alpha-${a}` }).locator('[data-act="claude"]').click({ timeout: STEP_MS });
      const end = Date.now() + STEP_MS;
      while (calls().length <= i && Date.now() < end) await pause(200);
      const ok = calls().length === i + 1 && path.basename(calls()[i].cwd) === `alpha-${a}`;
      ctx.check(`the Claude button on ${a}'s card started a pane in its folder`, ok, JSON.stringify(calls().map((c) => c.cwd)));
      if (!ok) return;
    }

    await m.page.click('#makoTab-brain');
    const NODES = '#makoStageField .mk-node[data-task]';
    const CARD = '#makoBrainRight .mk-infocus';
    const nodesUp = await settled((sel) => document.querySelectorAll(sel).length === 2, NODES, 'two nodes');
    ctx.check('both panes have a node on the stage', nodesUp);
    if (!nodesUp) return;
    const cardText = () => m.page.evaluate((sel) => (document.querySelector(sel) || {}).textContent || '', CARD);
    const idOf = {};
    for (const id of await m.page.$$eval(NODES, (ns) => ns.map((n) => n.getAttribute('data-task')))) {
      await m.page.click(`${NODES}[data-task="${id}"]`);
      const text = await cardText();
      const a = AGENTS.find((x) => text.includes(`agent/${x}`));
      if (a) idOf[a] = id;
    }
    ctx.check('each node\'s card names its agent\'s branch', AGENTS.every((a) => idOf[a]), JSON.stringify(idOf));
    if (!AGENTS.every((a) => idOf[a])) return;
    const focus = (a) => m.page.click(`${NODES}[data-task="${idOf[a]}"]`);
    // What Peek shows of a pane: the stub's own echo says which agent got a key.
    const peeked = async (a) => {
      await focus(a);
      await m.page.click(`${CARD} [data-action="peek"]`);
      const text = await m.page.evaluate(() => (document.getElementById('makoPeekLines') || {}).textContent || '');
      await m.page.click('#makoPeek [data-action="peekHide"]');
      return text;
    };
    const said = () => m.page.evaluate(() => (document.getElementById('makoStageFindStatus') || {}).textContent || '');
    const saidMatches = (re) => settled((src) => new RegExp(src).test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), re.source, 'the line', 5000);

    // ---- 1. Interrupt ----
    await m.app.evaluate(({ BrowserWindow }, paneId) => { BrowserWindow.getAllWindows()[0].webContents.send('pane-status-view', { paneId, state: 'working', reason: null }); }, idOf.busy);
    const working = await settled(([sel, id]) => { const n = document.querySelector(`${sel}[data-task="${id}"]`); return !!n && n.getAttribute('data-state') === 'working'; }, [NODES, idOf.busy], 'the busy node to work');
    ctx.check('1: the busy agent\'s node reads "working"', working);
    if (!working) return;
    const INTERRUPT = `${CARD} [data-action="interrupt"]`;
    await focus('busy');
    await m.page.evaluate((sel) => document.querySelector(sel).click(), INTERRUPT);
    ctx.check('1: a click the page made itself is refused in words', await saidMatches(/^Not sent: not-blue\. /), await said());
    await pause(1000);
    ctx.check('1: and sends no key', keys().length === 0, JSON.stringify(keys()));
    await m.page.click(INTERRUPT);
    let got = await keysAfter(0);
    ctx.check('1: Interrupt sends exactly one Esc', got.length === 1 && got[0] === ESC, JSON.stringify(got));
    ctx.check('1: and says the key was sent', await saidMatches(/^Key sent to /), await said());
    const seen = { busy: await peeked('busy'), other: await peeked('other') };
    ctx.check('1: the busy agent got it, the other did not', seen.busy.includes(GOT) && !seen.other.includes(GOT), JSON.stringify(seen));
    await focus('busy');
    await shot(m, 'brain-actions-interrupt.png');
    await focus('other');
    await m.page.click(INTERRUPT);
    ctx.check('1: an agent that isn\'t working is not interrupted, and Mako says why', await saidMatches(/^Not sent: not-working\. /), await said());
    await pause(1000);
    ctx.check('1: and gets no key', keys().length === 1, JSON.stringify(keys()));

    // ---- 2. Open pane and Terminal ----
    // The pane in front is the newest ("other"), so opening "busy" has to bring it forward.
    const front = () => m.page.evaluate(() => ({
      tab: document.documentElement.getAttribute('data-mako-tab'),
      panes: [...document.querySelectorAll('.term-pane')].filter((p) => p.offsetParent !== null).map((p) => ({ branch: (p.querySelector('.branch-tag') || {}).textContent || '', keyboard: p.contains(document.activeElement) })),
    }));
    for (const [n, [action, a, key]] of [['openPane', 'busy', 'p'], ['terminal', 'other', 't']].entries()) {
      await m.page.click('#makoTab-brain');
      await focus(a);
      await m.page.click(`${CARD} [data-action="${action}"]`);
      const up = await settled((branch) => document.documentElement.getAttribute('data-mako-tab') === 'control'
        && [...document.querySelectorAll('.term-pane')].some((p) => p.offsetParent !== null && ((p.querySelector('.branch-tag') || {}).textContent || '').includes(branch) && p.contains(document.activeElement)), `agent/${a}`, `${a}'s pane in front`, 5000);
      ctx.check(`2: ${action === 'terminal' ? 'Terminal' : 'Open pane'} brings ${a}'s pane to the front with the keyboard in it`, up, JSON.stringify(await front()));
      if (!up) return;
      const before = keys().length;
      await m.page.keyboard.press(key);
      got = await keysAfter(before);
      ctx.check(`2: what is typed next goes to an agent once (${n + 1} of 2)`, got.length === 1 && got[0] === key, JSON.stringify(got));
    }
    await m.page.click('#makoTab-brain');
    const typed = { busy: await peeked('busy'), other: await peeked('other') };
    ctx.check('2: and each key reached the agent whose card was clicked', typed.busy.includes(`${GOT}"p"`) && !typed.busy.includes(`${GOT}"t"`) && typed.other.includes(`${GOT}"t"`) && !typed.other.includes(`${GOT}"p"`), JSON.stringify(typed));

    // ---- 3. the shark's colours and frame rate ----
    const shark = () => m.page.evaluate(() => {
      const s = typeof sharkRenderer !== 'undefined' && sharkRenderer ? sharkRenderer.settings() : null;
      return { hot: s && s.hot, deep: s && s.deep, core: s && s.core, rate: typeof sharkClock !== 'undefined' && sharkClock ? sharkClock.state().mode : null,
        colours: (document.getElementById('makoSharkColours') || {}).value, rateShown: (document.getElementById('makoSharkFrameRate') || {}).value };
    });
    const isLook = (s) => s.hot === LOOK.hot && s.deep === LOOK.deep && s.core === LOOK.core && s.rate === RATE && s.colours === LOOK.id && s.rateShown === RATE;
    const drawing = await settled(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, null, 'the shark', STEP_MS);
    ctx.check('3: the shark is drawing, not in the look to pick', drawing && !isLook(await shark()), JSON.stringify(await shark()));
    if (!drawing) return;
    await m.page.click('#makoSettingsOpen');
    await m.page.selectOption('#makoSharkColours', LOOK.id);
    await m.page.selectOption('#makoSharkFrameRate', RATE);
    let s = await shark();
    ctx.check('3: Orion and 60 fps reach the running shark at once', isLook(s), JSON.stringify(s));
    const lines = () => m.page.evaluate(() => ['makoSharkLookStatus', 'makoSharkStatus'].map((id) => document.getElementById(id).textContent));
    const saved = () => { try { const x = ctx.readSettings('stable'); return { look: x.uiSharkLook, rate: x.uiSharkFrameRate }; } catch (e) { return { error: e.message }; } };
    const end = Date.now() + 5000;
    while ((saved().look !== LOOK.id || saved().rate !== RATE) && Date.now() < end) await pause(100);
    ctx.check('3: both are saved, with no error on the page', saved().look === LOOK.id && saved().rate === RATE && (await lines()).every((t) => t === ''), `${JSON.stringify(saved())} ${JSON.stringify(await lines())}`);
    await m.page.click('#makoSettingsClose');
    await shot(m, 'brain-actions-orion.png');
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();

    m = await ctx.launch(launch);
    await m.page.click('#makoTab-brain');
    await settled(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, null, 'the shark after a restart', STEP_MS);
    s = await shark();
    ctx.check('3: after a restart the shark and the Settings page still have both', isLook(s), JSON.stringify(s));
    ctx.check('no uncaught error in the page after the restart', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
  },
};
async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`brain-tab-actions: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const v = verdict([await runScenario(SCENARIO, opts)], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain tab actions: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-tab-actions crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, AGENTS, LOOK, RATE, ESC, GOT };
