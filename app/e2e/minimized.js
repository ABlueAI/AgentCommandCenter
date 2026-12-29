'use strict';
// Run: node app/e2e/minimized.js [--only <id>] [--artifacts <dir>] [--keep]
//
// S74: Mako minimized while agents work, as Blue leaves it for hours. The real Mako (the stable copy, which
// has pane status, in a fresh `mako-e2e-*` profile) with two stand-in agents (stubs/away-stub.js):
//   1. minimized, its page is hidden and Chromium slows its timers to one a second, then to one a minute;
//   2. the panes still take in what the agents print;
//   3. an agent that asks puts the red dot on the taskbar and shows a Windows notification;
//   4. when Blue comes back, the panes are up to date, a big burst included, and the question's card is there.
// A second run plants a pane that hands its output on with the next frame, and must fail check 2 and nothing else.
//
// The driving happens inside Mako (minimized-driver.js says why Playwright can't do it). Not covered: a real
// hour away, a window that is covered but not minimized, the PC going to sleep, a real Claude Code, and that
// Windows really draws the dot and the notification.
// Off Windows the window is hidden instead, and step 3 is left out: pane status needs Windows.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine, PRELOAD } = require('./cut-checks.js');

const APP_DIR = path.resolve(__dirname, '..');
const DRIVER = path.join(__dirname, 'minimized-driver.js');
const RUN_MS = 210000; // leaves cut-checks.js's 240 seconds room for the set-up, so the report is still read
const PLANTED = Object.freeze(['behind']);
// Every check a run must have made, so one that ends early can't pass.
const WANT = Object.freeze(['before', 'awake', 'hidden', 'slowed', 'minute', 'behind', 'flowing', 'back', 'kept', 'bounded']);
const WANT_WINDOWS = Object.freeze(['dot', 'toast', 'still', 'card']);

/** The driver's report from Mako's output: { checks, notes, done }. A line that can't be read throws. */
function readReport(out) {
  const said = out.split(/\r?\n/).filter((l) => l.startsWith('MAKO-AWAY ')).map((l) => JSON.parse(l.slice(10)));
  return { checks: said.filter((s) => s.id), notes: said.filter((s) => s.note).map((s) => s.note), done: said.some((s) => s.done) };
}

/** What is wrong with a planted run: null, or a sentence. */
function plantedProblem(checks) {
  const failed = checks.filter((c) => !c.ok).map((c) => c.id);
  return failed.join() === PLANTED.join() ? null : `failed: ${failed.join(', ') || 'nothing'}; should fail: ${PLANTED.join(', ')}`;
}

/** The checks a real run should have made and didn't. */
function missingChecks(checks, isWindows) {
  return [...WANT, ...(isWindows ? WANT_WINDOWS : [])].filter((id) => !checks.some((c) => c.id === id));
}

function environment(ctx, planted, picture) {
  const { root, appData, home, local, bin } = ctx.paths;
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(PATH|ELECTRON_RUN_AS_NODE|MAKO_E2E_.*)$/i.test(k)) env[k] = v;
  const own = Object.entries(process.env).find(([k]) => /^PATH$/i.test(k));
  Object.assign(env, {
    MAKO_E2E_APPDATA: appData, MAKO_E2E_HOME: home, USERPROFILE: home, HOME: home, APPDATA: appData, LOCALAPPDATA: local,
    PATH: [bin, own ? own[1] : ''].join(path.delimiter), MAKO_E2E_CLAUDE_LOG: path.join(root, 'claude-stub.log'),
  });
  if (planted) env.MAKO_E2E_AWAY_PLANTED = '1';
  if (picture) env.MAKO_E2E_AWAY_PICTURE = picture;
  return env;
}

function installStub(ctx) {
  const stub = path.join(__dirname, 'stubs', 'away-stub.js');
  const { bin } = ctx.paths;
  if (ctx.isWindows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${stub}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${stub}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'powershell.exe'), '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  }
}

/** Starts Mako with the driver in it and waits for it to end: { out, err, ended, code }. */
function runMako(env) {
  return new Promise((resolve, reject) => {
    const args = ['-r', PRELOAD, '-r', DRIVER, APP_DIR];
    if (process.platform === 'linux') args.unshift('--no-sandbox');
    const child = helpers.spawn(require('electron'), args, { cwd: APP_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => child.kill();
    process.on('exit', stop); // never leaves this Mako behind
    let out = '';
    let err = '';
    let ended = true;
    child.stdout.setEncoding('utf8').on('data', (s) => { out += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { err += s; });
    const timer = setTimeout(() => { ended = false; stop(); }, RUN_MS);
    const finish = (code) => { clearTimeout(timer); process.off('exit', stop); resolve({ out, err, ended, code }); };
    child.on('error', (e) => { clearTimeout(timer); process.off('exit', stop); reject(e); });
    // `close` comes once all output is read; a program left behind may hold it open, so not for ever.
    child.on('close', finish);
    child.on('exit', (code) => { setTimeout(finish, 5000, code).unref(); });
  });
}

function scenario(planted) {
  return {
    id: planted ? 'minimized-planted' : 'minimized',
    steps: [],
    rows: ['S74'],
    title: planted ? 'a planted fault, which must be noticed: output that waits for the next frame'
      : 'minimized for long, Mako takes in its agents\' output, tells Blue one asks, and is up to date when he is back',
    async run(ctx) {
      installStub(ctx);
      const repo = ctx.repo('away');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo }, 'stable');
      for (const task of ['asks', 'works']) ctx.agentWorktree(repo, task);
      const dir = ctx.opts.artifactsDir;
      if (dir) fs.mkdirSync(dir, { recursive: true });
      const { out, err, ended, code } = await runMako(environment(ctx, planted, dir && path.join(dir, `${this.id}.png`)));
      const tail = () => process.stdout.write([out, err].flatMap((t) => t.split(/\r?\n/).slice(-30)).map((l) => `        ${l.slice(0, 300)}\n`).join(''));
      let report;
      try { report = readReport(out); } catch (e) { tail(); throw e; }
      const { checks, notes, done } = report;
      for (const n of notes) process.stdout.write(`    . ${n}\n`);
      if (planted) {
        for (const c of checks) process.stdout.write(`    . ${c.ok ? 'holds' : 'fails'}: ${c.label}${c.ok ? '' : ` (${c.detail})`}\n`);
        const wrong = plantedProblem(checks);
        ctx.check('exactly the check the planted fault should trip failed', wrong === null, wrong);
      } else {
        for (const c of checks) ctx.check(c.label, c.ok, c.detail);
        const missing = missingChecks(checks, ctx.isWindows);
        ctx.check('every check was made', missing.length === 0, missing.join(', '));
      }
      ctx.check('Mako then closed by itself', done && ended && code === 0, `report ended: ${done}, closed in time: ${ended}, exit code ${code}`);
      if (ctx.checks.some((c) => !c.ok)) tail();
    },
  };
}

const SCENARIOS = [scenario(false), scenario(true)];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  let chosen = SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && SCENARIOS.some((s) => s.id === argv[i + 1])) { chosen = SCENARIOS.filter((s) => s.id === argv[i + 1]); i++; }
    else { process.stderr.write(`minimized: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nminimized: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`minimized crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS, PLANTED, WANT, WANT_WINDOWS, readReport, plantedProblem, missingChecks };
