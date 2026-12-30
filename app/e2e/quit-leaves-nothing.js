'use strict';
// Run: node app/quit-leaves-nothing-app-integration.test.js   (npm test runs it; Linux: under xvfb-run -a)
//
// S74: what is still running after Blue closes a pane or Mako itself. An agent starts programs of its own
// (a test run, a dev server); one that lives on keeps its port and holds the agent's folder open, unseen.
// The real Mako runs as the dev copy in a fresh `mako-e2e-*` profile, with a stub `claude` that starts such
// programs (stubs/tree-stub.js). Each run opens panes and looks at the real list of processes:
//   window    one Claude pane is closed with its ✕: all of its programs end, and the other pane's go on.
//             Then a second ✕ and, at once, the window's own ✕, with a + Shell busy too: nothing is left;
//   quit      the same end through app.quit(), as the menu's Exit does it;
//   planted   Mako can't find taskkill, nor PowerShell for pane-jobs.js, so only the panes' screens are closed:
//             the servers and orphans live on, and the check must say so, both times (Windows only).
// The orphan (a program whose starter has already ended) is out of reach of taskkill's tree; pane-jobs.js
// ends it (issue #1244).

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const { processListCommand, parseProcessRows, descendants, listingFailure, PROCESS_LIST_TIMEOUT_MS } = require('./close-diagnostics.js');

const STEP_MS = 20000;
const PROMPT_MS = 45000;
const GONE_MS = 20000;
// In the planted run the program never ends, so waiting longer only costs time.
const PLANTED_GONE_MS = 6000;
const isWindows = process.platform === 'win32';
const STUB = path.join(__dirname, 'stubs', 'tree-stub.js');
// Mako ends a pane's programs by their tree only on Windows (process-tree.js). Elsewhere the closing
// terminal ends what shares its screen, and a program cut loose lives on.
const MUST_END = isWindows ? ['agent', 'child', 'server', 'orphan', 'typed'] : ['agent', 'child', 'typed'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(200);
  return v;
}

/** Every process now, as { pid, ppid, name }. Throws when the list can't be read: never "none left". */
function listProcesses() {
  const cmd = processListCommand(process.platform);
  const rows = parseProcessRows(helpers.execFileSync(cmd.file, cmd.args, { encoding: 'utf8', timeout: PROCESS_LIST_TIMEOUT_MS, windowsHide: true }));
  if (!rows.some((r) => r.pid === process.pid)) throw new Error('the process list is incomplete: this program is not in it');
  return rows;
}

/** Lists until `good(rows)` holds or the time is up: the last list read. Throws when none could be read. */
async function listUntil(good, ms) {
  const end = Date.now() + ms;
  let rows = null;
  let error = null;
  for (let extra = 2; ;) {
    // PowerShell can trip over a process that ends while it is read: that listing is tried again.
    try { rows = listProcesses(); error = null; if (good(rows)) return rows; } catch (e) { error = listingFailure(e); }
    if (Date.now() >= end && (!error || extra-- <= 0)) break; // a failed last listing gets two more tries
    await sleep(500);
  }
  if (!rows || error) throw new Error(`the process list could not be read: ${error}`);
  return rows;
}

/** Which of `known` still run. A process is its ID and name together: Windows gives a freed ID away again. */
const running = (known, rows) => known.filter((k) => rows.some((r) => r.pid === k.pid && r.name === k.name));

/** The programs of one end, judged: { left, others (running, not judged) } as short words. Pure, so the test checks it. */
function judge(programs, rows, mustEnd) {
  const on = running(programs, rows);
  const words = (list) => list.map((p) => `${p.kind} ${p.name} ${p.pid}`);
  return { left: words(on.filter((p) => mustEnd.includes(p.kind))), others: words(on.filter((p) => !mustEnd.includes(p.kind))) };
}

/** `S` takes what the run saw. how: 'window' or 'quit'. */
function scenario(S, how, planted) {
  const id = `quit-leaves-nothing-${planted ? 'planted' : how}`;
  return {
    id, steps: [], rows: ['S74'],
    title: planted ? 'planted: Mako can\'t end a pane\'s programs, which must be noticed'
      : `programs an agent started, after its pane's ✕ and after ${how === 'window' ? 'the window\'s ✕' : 'Exit'}`,
    async run(ctx) {
      try { await steps(ctx); } finally { if (ctx.endStubs) await ctx.endStubs(); }
    },
  };
  async function steps(ctx) {
    const goneMs = planted ? PLANTED_GONE_MS : GONE_MS;
    const mustEnd = MUST_END.concat('shell', 'other');
    const calls = ctx.installClaudeStub(); // sets MAKO_E2E_CLAUDE_LOG for every launch
    if (isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'claude.cmd'), `@node "${STUB}" %*\r\n`);
    else {
      fs.writeFileSync(path.join(ctx.paths.bin, 'claude'), `#!/bin/sh\nexec node "${STUB}" "$@"\n`, { mode: 0o755 });
      // A shell pane gets no -Command; a Claude pane's is the last argument.
      fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
        '#!/bin/sh\n[ "$*" = "-NoLogo -NoProfile" ] && PS1="PS > " exec /bin/sh -i\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
    }
    const treeFile = path.join(ctx.paths.root, 'claude-stub.log.tree');
    const tree = () => (fs.existsSync(treeFile) ? fs.readFileSync(treeFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    const repo = ctx.repo('alpha');
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
    ctx.agentWorktree(repo, 'first-task');
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${id}-${name}.png`), timeout: 10000 });
    };
    const openView = async (m, tab) => {
      await m.page.click(`.tab[data-tab="${tab}"]`);
      await m.waitFor((t) => document.querySelector(`.tab[data-tab="${t}"]`).classList.contains('active'), tab, `the ${tab} view`);
    };
    // Windows keeps the ID of a parent that is long gone and may give it to Mako: a program that was here
    // before Mako is never taken for one of Mako's.
    let seen = [];
    const already = await listUntil(() => true, STEP_MS);

    const m = await ctx.launch();
    // What lives on in the end is ended here, also after a failed step: the run's own stubs, by ID and name.
    ctx.endStubs = async () => {
      const stubs = tree().map((p) => ({ ...p, name: (seen.find((r) => r.pid === p.pid) || {}).name })).filter((p) => p.name);
      const bad = [];
      for (const p of running(stubs, await listUntil(() => true, STEP_MS))) try { process.kill(p.pid); } catch (e) { if (e.code !== 'ESRCH') bad.push(`${p.kind} ${p.pid}: ${e.code}`); }
      ctx.check('the programs that lived on were ended', bad.length === 0, bad.join(', '));
    };
    const mainPid = await m.app.evaluate(() => process.pid);
    if (planted) await m.app.evaluate(() => {
      const h = process.mainModule.require('./helper-programs');
      const real = h.path;
      h.path = (name) => { if (name === 'taskkill' || name === 'powershell') throw Object.assign(new Error(`${name}-not-found`), { code: `${name}-not-found` }); return real(name); };
    });
    const openClaude = async () => {
      await openView(m, 'agents');
      const had = tree().filter((p) => p.kind === 'agent').length;
      await m.page.click('#agentGrid [data-act="claude"]');
      const agent = await until(() => tree().filter((p) => p.kind === 'agent')[had]);
      const all = agent && await until(() => ['child', 'server', 'orphan'].every((k) => tree().some((p) => p.pane === agent.pane && p.kind === k)));
      if (!all) throw new Error(`the stub agent and its programs did not start: ${JSON.stringify(tree())}; ${calls().length} start(s)`);
      return agent.pane;
    };
    // Each program of one pane by its real name, and the shell the pane started the agent from.
    const programsOf = (pane, rows) => {
      const list = tree().filter((p) => p.pane === pane).map((p) => ({ ...p, name: (rows.find((r) => r.pid === p.pid) || {}).name }));
      const mine = descendants(rows, mainPid);
      let r = mine.find((x) => x.pid === (list.find((p) => p.kind === 'agent' || p.kind === 'typed') || {}).pid);
      while (r && r.ppid !== mainPid) { r = mine.find((x) => x.pid === r.ppid); if (r && !list.some((p) => p.pid === r.pid)) list.push({ kind: 'shell', pane, pid: r.pid, name: r.name }); }
      return list;
    };
    // Mako's own list of panes, in the order they were opened, and what each one is here.
    const ids = () => m.page.evaluate(() => [...terms.keys()]);
    const panes = [];
    // The ✕ of the pane in front. Which one that was is read from Mako's list: { name, id }.
    const closeOne = async () => {
      const had = await ids();
      await m.page.locator('#terminalGrid .term-pane .x, #terminalDock .term-pane .x').first().click();
      const gone = await until(async () => { const now = await ids(); return had.filter((i) => !now.includes(i))[0]; });
      if (gone === undefined) throw new Error('the ✕ closed no pane');
      return panes[had.indexOf(gone)];
    };

    await openView(m, 'terminals');
    await m.page.click('#newTermShell');
    const prompt = await until(() => m.page.evaluate(() => [...terms.values()].some((t) => {
      const b = t && t.term && t.term.buffer && t.term.buffer.active;
      for (let i = 0; b && i < b.length; i += 1) { const l = b.getLine(i); if (l && /^PS .*>/.test(l.translateToString(true))) return true; }
      return false;
    })), PROMPT_MS);
    if (!prompt) throw new Error('the + Shell pane showed no prompt');
    await m.page.locator('.term-pane .xterm-screen').last().click();
    await m.page.keyboard.type(`node "${STUB}" --as typed shell`, { delay: 5 });
    await m.page.keyboard.press('Enter');
    if (!await until(() => ['typed', 'child', 'server'].every((k) => tree().some((p) => p.pane === 'shell' && p.kind === k)))) throw new Error('the program typed into the + Shell pane did not start');
    panes.push('shell');
    for (let i = 0; i < 3; i += 1) panes.push(await openClaude());
    await openView(m, 'terminals');
    await shot(m, 'open');

    // 1. One pane's ✕.
    const before = await listUntil(() => true, STEP_MS);
    seen = before;
    const programs = new Map(panes.map((p) => [p, programsOf(p, before)]));
    S.found = [...programs.values()].flat().filter((p) => !p.name).map((p) => `${p.kind} ${p.pid}`); // never seen running
    S.shells = panes.map((p) => programs.get(p).filter((x) => x.kind === 'shell').length);
    const closed = await closeOne();
    if (!programs.has(closed) || closed === 'shell') throw new Error(`the ✕ closed ${closed}, not an agent's pane`);
    const first = programs.get(closed);
    const others = panes.filter((p) => p !== closed).flatMap((p) => programs.get(p));
    const afterPane = await listUntil((rows) => !judge(first, rows, mustEnd).left.length, goneMs);
    S.pane = judge(first, afterPane, mustEnd);

    // 2. A second ✕ and, at once, the end of Mako.
    const now = await listUntil(() => true, STEP_MS); // a listing later, so a late end shows too
    S.stopped = others.filter((p) => p.name && !running([p], now).length).map((p) => `${p.kind} ${p.name} ${p.pid}`);
    const mine = descendants(now.filter((r) => !running([r], already).length), mainPid)
      .filter((r) => !first.concat(others).some((p) => p.pid === r.pid)).map((r) => ({ kind: 'other', pid: r.pid, name: r.name }));
    const all = others.concat(mine);
    S.counted = all.length;
    const cutLoose = (list) => list.filter((p) => p.kind === 'server' || p.kind === 'orphan').map((p) => `${p.kind} ${p.name} ${p.pid}`);
    S.cutLoose = { pane: cutLoose(first), quit: cutLoose(others) };
    const proc = m.app.process(); // taken now: Playwright can't give it once Mako is gone
    panes.splice(panes.indexOf(closed), 1);
    await closeOne();
    if (how === 'window') {
      // The window's own ✕. Playwright's answer is lost with the window, so only Mako's end counts.
      await m.app.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].close()); });
      S.ended = !!await until(() => proc.exitCode !== null || proc.signalCode !== null);
      await m.close().catch((e) => { if (!S.ended) throw e; });
    } else {
      await m.close(); // Playwright's close is app.quit(); it fails the run when Mako doesn't end in time
      S.ended = proc.exitCode !== null || proc.signalCode !== null;
    }
    S.clean = proc.exitCode === 0 && proc.signalCode === null; // a crash while closing is an end too
    S.exit = `exit code ${proc.exitCode}, signal ${proc.signalCode}`;
    const afterQuit = await listUntil((rows) => !judge(all, rows, mustEnd).left.length, goneMs);
    S.quit = judge(all, afterQuit, mustEnd);
    S.log = m.mainOut.split(/\r?\n/).filter((l) => /\[(process-tree|pane-jobs)\]/.test(l)).map((l) => l.slice(0, 200));

    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  }
}

module.exports = { scenario, judge, running, isWindows };
