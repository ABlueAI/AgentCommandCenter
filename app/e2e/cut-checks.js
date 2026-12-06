'use strict';
// Run: node app/e2e/cut-checks.js [--only <id,id>] [--list] [--keep] [--artifacts <dir>]
//
// S74 (a): the PC checks Blue cut on 2026-12-01 (D-095), as far as GitHub's Windows runners can run
// them (issue #388). Each scenario starts the REAL Mako (app/main.js through the pinned Electron,
// as S72's first-window smoke does) as the dev copy, drives its real window with Playwright's
// `_electron.launch`, and checks what Blue would have looked at. The scenarios are in
// cut-check-scenarios.js; each names the checklist steps it covers.
//
// Isolation. Every scenario gets a fresh `mako-e2e-*` temporary folder. isolated-profile.js (loaded
// with `-r` before main.js) points Electron's appData and home into it, and the child's USERPROFILE,
// HOME, APPDATA and LOCALAPPDATA point there too, so Mako's settings, session records, Quick Links,
// usage file and Claude Code settings are the scenario's own, never a real copy's. A relaunch reuses
// the same folder, which is how "it held after a restart" is checked. The folder is removed after a
// passing scenario (kept with --keep, or when it failed and --artifacts is given).
//
// Stubs sit only at the process boundary: `shell.openExternal` is replaced in main through
// `electronApp.evaluate` where a scenario must see which link would open, and a stub `claude` is put
// first on PATH for the scenarios that open Claude panes. Nothing inside Mako's own code is changed.
//
// Failing visibly (AGENTS.md "Failures refuse visibly"): a failed check, a scenario that throws or
// passes its timeout, and Playwright's own breakage all fail the run with the scenario and check
// named. A scenario that can't run on this OS says "skipped" with its reason; on a CI runner
// (GITHUB_ACTIONS=true) a skipped scenario fails the run, so CI never passes by skipping.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const smoke = require('./first-window-smoke.js');

const APP_DIR = path.resolve(__dirname, '..');
const PRELOAD = path.join(__dirname, 'isolated-profile.js');
const LAUNCH_TIMEOUT_MS = 60000;
const BOOT_TIMEOUT_MS = 60000;
const STEP_TIMEOUT_MS = 20000;
const SCENARIO_TIMEOUT_MS = 240000;
const CLOSE_TIMEOUT_MS = 15000;

function oneLine(e) {
  const s = (e && e.message) || String(e);
  return s.split(/\r?\n/)[0].slice(0, 300);
}

function parseArgs(argv) {
  const out = { only: null, list: false, keep: false, artifactsDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') out.list = true;
    else if (a === '--keep') out.keep = true;
    else if (a === '--only' || a === '--artifacts') {
      const v = argv[i + 1];
      if (typeof v !== 'string' || v.startsWith('--') || !v) throw new Error(`${a} needs a value`);
      if (a === '--only') out.only = v.split(',').map((s) => s.trim()).filter(Boolean);
      else out.artifactsDir = path.resolve(v);
      i++;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

// The run's verdict from the scenario results; pure, so app/e2e-cut-checks.test.js checks it.
// results: [{ id, checks: [{ label, ok, detail }], error, skipped }]
function verdict(results, { ci }) {
  const failures = [];
  if (!Array.isArray(results) || results.length === 0) failures.push('no scenario ran');
  for (const r of results || []) {
    if (r.skipped) {
      if (ci) failures.push(`${r.id}: skipped on a CI runner (${r.skipped})`);
      continue;
    }
    if (r.error) failures.push(`${r.id}: ${r.error}`);
    const checks = Array.isArray(r.checks) ? r.checks : [];
    if (!r.error && checks.length === 0) failures.push(`${r.id}: made no checks`);
    for (const c of checks) if (!c.ok) failures.push(`${r.id}: ${c.label}${c.detail ? ` (${c.detail})` : ''}`);
  }
  return { ok: failures.length === 0, failures };
}

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([
    p,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms} ms: ${label}`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ encoding: 'utf8', windowsHide: true, timeout: 60000 }, opts));
  if (r.error) throw new Error(`${path.basename(cmd)} did not run: ${oneLine(r.error)}`);
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args[0] || ''} exited ${r.status}: ${oneLine(r.stderr || r.stdout)}`);
  return r.stdout;
}

function loadElectron() {
  let electron;
  try { ({ _electron: electron } = require('playwright-core')); }
  catch (e) { throw new Error(`playwright-core did not load: ${oneLine(e)}`); }
  if (!electron || typeof electron.launch !== 'function') {
    throw new Error('playwright-core has no _electron.launch (its experimental Electron API changed)');
  }
  let executablePath;
  try { executablePath = require(path.join(APP_DIR, 'node_modules', 'electron')); }
  catch (e) { throw new Error(`the pinned Electron did not load: ${oneLine(e)}`); }
  return { electron, executablePath };
}

// One scenario's world: its folders, its seeds, its launches and its checks.
function createContext(id, root, opts) {
  const paths = {
    root,
    appData: path.join(root, 'appdata'),
    home: path.join(root, 'home'),
    local: path.join(root, 'local'),
    projects: path.join(root, 'projects'),
    bin: path.join(root, 'bin'),
  };
  for (const p of Object.values(paths)) fs.mkdirSync(p, { recursive: true });
  const checks = [];
  const launched = new Set();
  let claudeLog = null;
  const { electron, executablePath } = loadElectron();

  const ctx = {
    id, paths, checks, isWindows: process.platform === 'win32',
    check(label, ok, detail) {
      checks.push({ label, ok: !!ok, detail: ok ? '' : (detail === undefined ? '' : String(detail).slice(0, 300)) });
      process.stdout.write(`    ${ok ? '✓' : 'x'} ${label}${ok || detail === undefined ? '' : ` (${String(detail).slice(0, 300)})`}\n`);
      return !!ok;
    },
    userData(instance) { return path.join(paths.appData, instance === 'stable' ? 'command-center' : 'command-center-dev'); },
    writeJson(file, value) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
    },
    readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); },
    writeSettings(value, instance) { ctx.writeJson(path.join(ctx.userData(instance), 'settings.json'), value); },
    readSettings(instance) { return ctx.readJson(path.join(ctx.userData(instance), 'settings.json')); },
    // A git repository in the scenario's projects folder, with one commit, as Mako lists repos.
    repo(name) {
      const dir = path.join(paths.projects, name);
      fs.mkdirSync(dir, { recursive: true });
      const git = (args) => run('git', args, { cwd: dir });
      git(['init', '-q', '-b', 'main']);
      git(['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', 'commit', '-q', '--allow-empty', '-m', 'e2e seed']);
      // Blue's repos have a GitHub origin; without one Mako says so in Logs (repo-github-url).
      git(['remote', 'add', 'origin', `https://github.com/mako-e2e/${name}.git`]);
      return dir;
    },
    // An agent worktree beside the repo, named as scripts/new-agent.ps1 names them
    // (<repo>-<task> on branch agent/<task>), so it shows in the Agents grid.
    agentWorktree(repoDir, task) {
      const dir = path.join(path.dirname(repoDir), `${path.basename(repoDir)}-${task}`);
      run('git', ['worktree', 'add', '-q', '-b', `agent/${task}`, dir], { cwd: repoDir });
      return dir;
    },
    // Put the stub `claude` (app/e2e/stubs) first on PATH for every later launch. Returns a reader
    // of what each stub run was asked: [{ argv, cwd, at }], oldest first.
    installClaudeStub() {
      const stubs = path.join(__dirname, 'stubs');
      // Windows gets claude.cmd only: an extensionless `claude` beside it could shadow it there.
      const files = process.platform === 'win32' ? ['claude-stub.js', 'claude.cmd'] : ['claude-stub.js', 'claude'];
      for (const f of files) fs.copyFileSync(path.join(stubs, f), path.join(paths.bin, f));
      if (process.platform !== 'win32') fs.chmodSync(path.join(paths.bin, 'claude'), 0o755);
      claudeLog = path.join(paths.root, 'claude-stub.log');
      return () => (fs.existsSync(claudeLog) ? fs.readFileSync(claudeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    },
    // Launch Mako. instance: 'dev' (default) or 'stable'. Resolves once the boot title shows.
    async launch(o) {
      const lo = o || {};
      const instance = lo.instance === 'stable' ? 'stable' : 'dev';
      const env = Object.assign({}, process.env, {
        MAKO_E2E_APPDATA: paths.appData,
        MAKO_E2E_HOME: paths.home,
        USERPROFILE: paths.home,
        HOME: paths.home,
        APPDATA: paths.appData,
        LOCALAPPDATA: paths.local,
        PATH: [paths.bin, process.env.PATH || process.env.Path || ''].join(path.delimiter),
      });
      delete env.Path;
      delete env.ELECTRON_RUN_AS_NODE;
      if (lo.fakeMedia) env.MAKO_E2E_FAKE_MEDIA = '1'; else delete env.MAKO_E2E_FAKE_MEDIA;
      if (claudeLog) env.MAKO_E2E_CLAUDE_LOG = claudeLog; else delete env.MAKO_E2E_CLAUDE_LOG;
      const args = ['-r', PRELOAD, APP_DIR];
      if (instance === 'dev') args.push('--dev-instance');
      const app = await electron.launch({ executablePath, args, cwd: APP_DIR, env, timeout: LAUNCH_TIMEOUT_MS });
      const m = { instance, app, page: null, dialogs: [], pageErrors: [] };
      launched.add(m);
      m.page = await app.firstWindow({ timeout: LAUNCH_TIMEOUT_MS });
      m.page.on('pageerror', (err) => m.pageErrors.push(oneLine(err)));
      m.page.on('dialog', (d) => { m.dialogs.push({ type: d.type(), message: d.message() }); d.dismiss().catch(() => {}); });
      const titleRe = instance === 'dev' ? smoke.BOOTED_TITLE : /^Mako( \S+)? · (?!build unknown)\S/;
      await m.page.waitForFunction((src) => new RegExp(src).test(document.title), titleRe.source, { timeout: BOOT_TIMEOUT_MS });
      m.title = await m.page.title();
      m.log = () => m.page.evaluate(() => (document.getElementById('logView') || {}).textContent || '');
      m.waitFor = (fn, arg, label, ms) => withTimeout(
        m.page.waitForFunction(fn, arg, { timeout: ms || STEP_TIMEOUT_MS }), (ms || STEP_TIMEOUT_MS) + 2000, label || 'waitFor');
      m.close = async () => {
        if (!launched.has(m)) return;
        launched.delete(m);
        const proc = app.process();
        const closed = await Promise.race([
          app.close().then(() => true, () => false),
          new Promise((r) => setTimeout(() => r(false), CLOSE_TIMEOUT_MS)),
        ]);
        if (!closed && proc && proc.exitCode === null) { try { proc.kill(); } catch { /* reported below */ } }
        if (!closed) ctx.check(`${instance} copy closed cleanly`, false, 'close timed out; killed');
      };
      return m;
    },
    async closeAll() { for (const m of Array.from(launched)) await m.close(); },
    async screenshotAll(dir) {
      let n = 0;
      for (const m of launched) {
        try { await m.page.screenshot({ path: path.join(dir, `${id}-${m.instance}-${++n}.png`), timeout: 10000 }); } catch { /* best effort */ }
      }
    },
    opts,
  };
  return ctx;
}

async function runScenario(s, opts) {
  const result = { id: s.id, steps: s.steps, title: s.title, checks: [], error: null, skipped: null };
  process.stdout.write(`\n${s.id}: ${s.title} (checklist step${s.steps.length > 1 ? 's' : ''} ${s.steps.join(', ')})\n`);
  const skip = typeof s.skipReason === 'function' ? s.skipReason() : null;
  if (skip) { result.skipped = skip; process.stdout.write(`    - skipped: ${skip}\n`); return result; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  let ctx = null;
  try {
    ctx = createContext(s.id, root, opts);
    result.checks = ctx.checks;
    await withTimeout(s.run(ctx), SCENARIO_TIMEOUT_MS, s.id);
  } catch (e) {
    // Playwright names what it was waiting for on a later line ("waiting for locator(...)").
    const lines = String((e && e.message) || e).replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const waiting = lines.find((l) => /waiting for/.test(l));
    result.error = `threw: ${oneLine(e)}${waiting && waiting !== lines[0] ? ` [${waiting.slice(0, 200)}]` : ''}`;
    process.stdout.write(`    x ${result.error}\n`);
  }
  const failed = !!result.error || result.checks.some((c) => !c.ok);
  if (ctx) {
    if (failed && opts.artifactsDir) {
      try { fs.mkdirSync(opts.artifactsDir, { recursive: true }); await ctx.screenshotAll(opts.artifactsDir); } catch { /* best effort */ }
    }
    try { await ctx.closeAll(); } catch (e) { result.checks.push({ label: 'every copy closed', ok: false, detail: oneLine(e) }); }
  }
  if (!opts.keep && !(failed && opts.artifactsDir)) {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); }
    catch (e) { process.stderr.write(`  ! could not remove ${root}: ${oneLine(e)}\n`); }
  } else process.stdout.write(`    (kept ${root})\n`);
  return result;
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { process.stderr.write(`cut-checks: ${e.message}\n`); process.exit(2); }
  const { SCENARIOS } = require('./cut-check-scenarios.js');
  if (opts.list) {
    for (const s of SCENARIOS) process.stdout.write(`${s.id}\tsteps ${s.steps.join(', ')}\t${s.title}\n`);
    return 0;
  }
  let chosen = SCENARIOS;
  if (opts.only) {
    const unknown = opts.only.filter((id) => !SCENARIOS.some((s) => s.id === id));
    if (unknown.length) { process.stderr.write(`cut-checks: unknown scenario(s): ${unknown.join(', ')}\n`); return 2; }
    chosen = SCENARIOS.filter((s) => opts.only.includes(s.id));
  }
  const started = Date.now();
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  const secs = Math.round((Date.now() - started) / 1000);
  process.stdout.write(`\ncut checks: ${v.ok ? 'PASS' : 'FAIL'} in ${secs} s, ${results.length} scenario(s)\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  if (opts.artifactsDir) {
    try {
      fs.mkdirSync(opts.artifactsDir, { recursive: true });
      fs.writeFileSync(path.join(opts.artifactsDir, 'cut-checks-report.json'),
        JSON.stringify({ ok: v.ok, failures: v.failures, seconds: secs, results }, null, 2) + '\n');
    } catch (e) { process.stderr.write(`  ! could not write the report: ${oneLine(e)}\n`); }
  }
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`cut-checks crashed: ${(e && e.stack) || e}\n`);
    process.exit(1);
  });
}

module.exports = { parseArgs, verdict, oneLine, createContext, PRELOAD };
