'use strict';
// Run: node app/e2e/window-crash.js [--only <id>] [--artifacts <dir>] [--keep]
//
// S74: Mako's window crashes while an agent works (app/window-crash.js). The real Mako, as the dev copy in
// a fresh `mako-e2e-*` profile (cut-checks.js's harness), with the stub `claude`:
//   1. an agent runs in a pane, and the window's page process is crashed for real;
//   2. Mako asks, in Windows' own dialog, and says how many panes still run; the agent is still running;
//   3. "Not now" changes nothing: Mako and the agent live on;
//   4. a second crash asks again, and "Restart Mako" stops the agent and starts a new Mako on the same
//      profile, whose window is up and offers the pane under Resume.
// A second run takes the crash listener out and must notice that nothing is asked.
//
// Two things stand in for the real ones. The dialog is answered here, because nothing can click a native
// dialog: what it is asked to show is checked, not how Windows draws it. And the new Mako gets this
// file's own arguments: Playwright starts Mako through a loader that waits for Playwright, which a
// relaunched copy never hears from. Electron's own app.relaunch still does the restarting.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine, PRELOAD } = require('./cut-checks.js');
const { NOT_NOW, RESTART } = require('../window-crash.js');

const APP_DIR = path.resolve(__dirname, '..');
const STEP_MS = 20000;
const RESTART_MS = 30000;
const QUIET_MS = 3000; // how long "nothing happens" is watched

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(200);
  return v;
}
/** Is this process there? Only "no such process" is a no; any other answer means it is. */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
function killTree(pid) {
  // A failure is only said: the check after it asks whether the process is still there.
  try {
    if (process.platform === 'win32') helpers.execFileSync(helpers.path('taskkill'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 20000 });
    else process.kill(pid, 'SIGKILL');
  } catch (e) { process.stdout.write(`    ! ending process ${pid}: ${oneLine(e)}\n`); }
}

// The stub `claude`, which also writes down its process ID.
function installStub(ctx) {
  const calls = ctx.installClaudeStub();
  const { bin, root } = ctx.paths;
  const pidFile = path.join(root, 'agent-pids');
  const stub = path.join(bin, 'claude-with-pid.js');
  fs.writeFileSync(stub, `require('fs').appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n');\nrequire(${JSON.stringify(path.join(__dirname, 'stubs', 'claude-stub.js'))});\n`);
  if (ctx.isWindows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${stub}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${stub}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'powershell.exe'), '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  }
  return { calls, pid: () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) : 0) };
}

// In Mako's main: keep each question instead of showing it, until answer() gives the reply.
const holdQuestions = (m) => m.app.evaluate(({ dialog }) => {
  global.makoAsked = [];
  dialog.showMessageBox = (_win, options) => new Promise((resolve) => { global.makoAsked.push({ options, resolve }); });
});
const asked = (m) => m.app.evaluate(() => global.makoAsked.map((q) => q.options));
const answer = (m, n, response) => m.app.evaluate((_e, a) => { global.makoAsked[a.n].resolve({ response: a.response }); }, { n, response });
const crash = (m) => m.app.evaluate(async ({ BrowserWindow }) => {
  const { webContents } = BrowserWindow.getAllWindows()[0];
  const gone = new Promise((r) => webContents.once('render-process-gone', (_e, d) => r(d.reason)));
  webContents.forcefullyCrashRenderer();
  return gone;
});

async function openAgent(ctx, m, stub, folder) {
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  const pid = await until(() => stub.pid());
  const memory = path.join(ctx.userData(), 'session-memory.json');
  const open = await until(() => (fs.existsSync(memory) ? ctx.readJson(memory).records : []).find((r) => r.stoppedAt === null && r.worktree));
  return ctx.check('an agent runs in a pane', !!pid && alive(pid) && !!open && path.basename(open.worktree) === path.basename(folder), JSON.stringify({ pid, open })) ? pid : 0;
}
function setUp(ctx) {
  const stub = installStub(ctx);
  const beta = ctx.repo('beta');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: beta });
  return { stub, folder: ctx.agentWorktree(beta, 'crash-task') };
}

const real = {
  id: 'window-crash',
  steps: [],
  rows: ['S74'],
  title: 'the window crashes while an agent works: Mako says so, and a restart brings the pane back',
  async run(ctx) {
    const { stub, folder } = setUp(ctx);
    const m = await ctx.launch();
    const mainPid = await m.app.evaluate(() => process.pid);
    const proc = m.app.process(); // taken now: Playwright can't give it once Mako has ended
    const agent = await openAgent(ctx, m, stub, folder);
    if (!agent) return;
    await holdQuestions(m);

    ctx.check('1: the window\'s page process really crashed', ['crashed', 'killed', 'abnormal-exit'].includes(await crash(m)));
    const first = await until(async () => (await asked(m))[0]);
    ctx.check('2: Mako says the window crashed and that 1 pane still runs, and offers to restart',
      !!first && /window crashed/.test(first.message) && /can't see or stop it: 1 pane\./.test(first.detail) && first.buttons[RESTART] === 'Restart Mako' && first.defaultId === NOT_NOW,
      JSON.stringify(first));
    ctx.check('2: the agent is still running meanwhile', alive(agent));

    if (!first) return;
    await answer(m, 0, NOT_NOW);
    await sleep(QUIET_MS);
    ctx.check('3: after "Not now", Mako and the agent run on, and nothing more is asked', alive(mainPid) && alive(agent) && (await asked(m)).length === 1);

    // The page is loaded again only to have one that can crash a second time.
    await m.app.evaluate(({ BrowserWindow }) => new Promise((r) => { const w = BrowserWindow.getAllWindows()[0].webContents; w.once('did-finish-load', r); w.reload(); }));
    await crash(m);
    ctx.check('4: a second crash asks again', !!(await until(async () => (await asked(m)).length === 2)));

    // The new Mako writes down its process ID first of all, so it can be ended whatever happens later.
    const pidFile = path.join(ctx.paths.root, 'restarted-pid');
    const preload = path.join(ctx.paths.root, 'restarted.js');
    fs.writeFileSync(preload, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nrequire(${JSON.stringify(PRELOAD)});\n`);
    const newPid = () => (fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0);
    const portFile = path.join(ctx.userData(), 'DevToolsActivePort');
    fs.rmSync(portFile, { force: true });
    await m.app.evaluate(({ app }, args) => {
      const relaunch = app.relaunch.bind(app);
      app.relaunch = () => relaunch({ args });
    }, ['-r', preload, APP_DIR, '--dev-instance', '--remote-debugging-port=0', ...(ctx.isWindows ? [] : ['--no-sandbox'])]);
    let browser = null;
    try {
      // Mako may end before Playwright hears back from this call, so its own error says nothing.
      await answer(m, 1, RESTART).catch(() => {});
      ctx.check('4: "Restart Mako" ends this Mako', !!(await until(() => proc.exitCode !== null || proc.signalCode !== null, RESTART_MS)), `exit ${proc.exitCode}, signal ${proc.signalCode}`);
      ctx.check('4: and stops the agent first, so none is left behind', !!(await until(() => !alive(agent))));
      // The harness asks Playwright for a process that has ended, which throws; expected only once it has.
      await m.close().catch((e) => { if (proc.exitCode === null && proc.signalCode === null) throw e; });

      const port = await until(() => (fs.existsSync(portFile) ? Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]) : 0), RESTART_MS);
      if (!ctx.check('4: a new Mako has started by itself', !!port && !!newPid() && newPid() !== mainPid)) return;
      browser = await require('playwright-core').chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      const page = await until(() => browser.contexts().flatMap((c) => c.pages())[0]);
      const offered = await page.waitForFunction(() => {
        const b = document.getElementById('resumeBannerBtn');
        return !!b && b.offsetParent !== null && b.textContent;
      }, null, { timeout: STEP_MS }).then((h) => h.jsonValue(), oneLine);
      ctx.check('4: its window is up and says "1 pane to resume"', offered === '1 pane to resume', offered);
      await page.click('.tab[data-tab="terminals"]');
      const rows = await page.$$eval('#resumeHost .resume-row', (ns) => ns.map((n) => n.textContent));
      ctx.check('4: and the pane it offers is the agent\'s', rows.length === 1 && rows[0].includes(path.basename(folder)), JSON.stringify(rows));
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'window-crash-restarted.png'), timeout: 10000 });
      }
    } finally {
      // Disconnects only; the new Mako is ours to end.
      if (browser) await browser.close().catch((e) => process.stdout.write(`    ! disconnecting: ${oneLine(e)}\n`));
      const pid = newPid();
      if (pid && alive(pid)) killTree(pid);
      if (pid) ctx.check('the new Mako has ended with the check', !!(await until(() => !alive(pid))), `process ${pid}`);
    }
  },
};

const planted = {
  id: 'window-crash-planted',
  steps: [],
  rows: ['S74'],
  title: 'a planted break: Mako no longer hears that its window crashed, and this check notices',
  async run(ctx) {
    const { stub, folder } = setUp(ctx);
    const m = await ctx.launch();
    const agent = await openAgent(ctx, m, stub, folder);
    if (!agent) return;
    await holdQuestions(m);
    await m.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.removeAllListeners('render-process-gone'); });
    await crash(m);
    await sleep(QUIET_MS);
    ctx.check('nothing is asked, though an agent still runs: the fault this file is for', (await asked(m)).length === 0 && alive(agent));
  },
};

const SCENARIOS = [real, planted];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  let chosen = SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) opts.artifactsDir = path.resolve(argv[++i]);
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && SCENARIOS.some((s) => s.id === argv[i + 1])) { i++; chosen = SCENARIOS.filter((s) => s.id === argv[i]); }
    else { process.stderr.write(`window-crash: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nwindow crash: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`window-crash crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS };
