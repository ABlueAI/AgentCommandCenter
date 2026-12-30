'use strict';
// Run: node app/e2e/cut-checks.js [--only <id,id>] [--list] [--keep] [--artifacts <dir>]
//
// S74 (a): the PC checks Blue cut on 2026-12-01 (D-095), as far as GitHub's Windows runners can run
// them (issue #388). Each scenario starts the REAL Mako (app/main.js through the pinned Electron,
// as S72's first-window smoke does) as the dev copy, drives its real window with Playwright's
// `_electron.launch`, and checks what Blue would have looked at. The scenarios are in
// cut-check-scenarios.js; each names the checklist steps it covers, or the plan rows whose "Done
// when" it checks in the running app.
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
// first on PATH for the scenarios that open Claude panes. Claude Video Scout finds its helper programs
// only at fixed .exe paths, so its scenario compiles stubs/video-tools-stub.cs and puts the copies at
// those paths inside the scenario's own profile folders. Nothing inside Mako's own code is changed.
//
// Failing visibly (AGENTS.md "Failures refuse visibly"): a failed check, a scenario that throws or
// passes its timeout, and Playwright's own breakage all fail the run with the scenario and check
// named. A scenario that can't run on this OS says "skipped" with its reason; on a CI runner
// (GITHUB_ACTIONS=true) a skipped scenario fails the run, so CI never passes by skipping.

const fs = require('fs');
const os = require('os');
const path = require('path');
// Helper programs go through Mako's shared process boundary (absolute path, no shell), as the app's
// own launches do (helper-programs.test.js).
const helpers = require('../helper-programs.js');
const smoke = require('./first-window-smoke.js');
const closeDiagnostics = require('./close-diagnostics.js');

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

// What a scenario covers: the cut checklist steps it stands in for, or the plan rows whose "Done
// when" it checks in the running app (S62, D-168's audit).
function coverage(s) {
  const parts = [];
  if (s.steps.length) parts.push(`checklist step${s.steps.length > 1 ? 's' : ''} ${s.steps.join(', ')}`);
  if (Array.isArray(s.rows) && s.rows.length) parts.push(`plan row${s.rows.length > 1 ? 's' : ''} ${s.rows.join(', ')}`);
  return parts.join('; ');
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

// name: a helper helper-programs.js knows (git), run by its resolved absolute path.
function run(name, args, opts) {
  const cmd = helpers.path(name);
  const r = helpers.spawnSync(cmd, args, Object.assign({ encoding: 'utf8', windowsHide: true, timeout: 60000 }, opts));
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
// The PC's 64-bit Program Files, read from this runner's own environment, whatever the spelling.
function programFiles64() {
  const get = (name) => { const k = Object.keys(process.env).find((x) => x.toUpperCase() === name.toUpperCase()); return k ? process.env[k] : ''; };
  return get('ProgramW6432') || get('ProgramFiles');
}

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
    cancelled: false,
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
      const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
      const calls = () => lines(claudeLog);
      // The lines typed into a stub pane (claude-stub.js keeps them in its log's .typed twin).
      calls.typed = () => lines(`${claudeLog}.typed`);
      return calls;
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
      // A scenario may move the temp folders into its own folder (lo.tempDir): main's new-agent,
      // which refuses a worktree folder inside the temp folder, can then create worktrees there, and
      // a scenario can check what the copy leaves there (issue #388). os.tmpdir() reads TEMP and TMP
      // on Windows, TMPDIR elsewhere; any other spelling of those names is removed first.
      if (lo.tempDir) {
        fs.mkdirSync(lo.tempDir, { recursive: true });
        for (const k of Object.keys(env)) if (/^(TEMP|TMP|TMPDIR)$/i.test(k)) delete env[k];
        Object.assign(env, { TEMP: lo.tempDir, TMP: lo.tempDir, TMPDIR: lo.tempDir });
      }
      // A scenario may put its own folder first among the Program Files roots app/helper-programs.js
      // looks under (lo.programRoot, as ProgramW6432): a stub there wins over a tool installed on the
      // PC. Windows gives a 64-bit child ProgramFiles from ProgramW6432 (CI on a3d4805: Git was then
      // not found), so the real 64-bit Program Files goes in ProgramFiles(x86), the third root, and
      // Git is still found. Any other spelling of the three names is removed first.
      if (lo.programRoot) {
        const real = programFiles64();
        for (const k of Object.keys(env)) if (/^(ProgramW6432|ProgramFiles|ProgramFiles\(x86\))$/i.test(k)) delete env[k];
        Object.assign(env, { ProgramW6432: lo.programRoot, ProgramFiles: lo.programRoot, 'ProgramFiles(x86)': real });
      }
      // A scenario that draws the shark asks for Chromium's software WebGL (isolated-profile.js).
      if (lo.softwareGl) env.MAKO_E2E_SOFTWARE_GL = '1'; else delete env.MAKO_E2E_SOFTWARE_GL;
      if (lo.fakeMedia) env.MAKO_E2E_FAKE_MEDIA = '1'; else delete env.MAKO_E2E_FAKE_MEDIA;
      // A recording the fake microphone plays once (isolated-profile.js), only for the launch that asks.
      if (lo.fakeAudio) env.MAKO_E2E_FAKE_AUDIO = lo.fakeAudio; else delete env.MAKO_E2E_FAKE_AUDIO;
      if (claudeLog) env.MAKO_E2E_CLAUDE_LOG = claudeLog; else delete env.MAKO_E2E_CLAUDE_LOG;
      // A scenario may answer GitHub's closed-PR listing from its own fixture file (lo.githubPulls,
      // isolated-profile.js); without it every api.github.com read is refused.
      if (lo.githubPulls) env.MAKO_E2E_GITHUB_PULLS = lo.githubPulls; else delete env.MAKO_E2E_GITHUB_PULLS;
      // The same for any other listing, by its exact path and query (lo.githubAnswers).
      if (lo.githubAnswers) env.MAKO_E2E_GITHUB_ANSWERS = lo.githubAnswers; else delete env.MAKO_E2E_GITHUB_ANSWERS;
      const args = ['-r', PRELOAD, APP_DIR];
      if (instance === 'dev') args.push('--dev-instance');
      if (ctx.cancelled) throw new Error('the scenario timed out; no new launch');
      const app = await electron.launch({ executablePath, args, cwd: APP_DIR, env, timeout: LAUNCH_TIMEOUT_MS });
      const m = { instance, app, page: null, dialogs: [], pageErrors: [], mainOut: '' };
      launched.add(m);
      // Set before anything below can throw, so closeAll and a late launch can always close it.
      m.close = async () => {
        if (!launched.has(m)) return;
        launched.delete(m);
        ctx.check(`${instance} copy showed no unexpected dialog`, m.dialogs.length === 0, JSON.stringify(m.dialogs));
        const proc = app.process();
        const closed = await Promise.race([
          app.close().then(() => null, (e) => `close failed: ${oneLine(e)}`),
          new Promise((r) => setTimeout(() => r('close timed out'), CLOSE_TIMEOUT_MS)),
        ]);
        if (closed === null) return;
        // #571: say what was still alive BEFORE the kill, so a one-off timeout names its cause.
        // A report that fails must never stop the kill below: it says so and the kill still runs.
        let diag = null;
        if (proc && proc.exitCode === null) {
          try {
            let windowUrls = null;
            let windowsError = null;
            try { windowUrls = app.windows().map((w) => w.url()); } catch (e) { windowsError = oneLine(e); }
            diag = closeDiagnostics.describeStuckClose({ pid: proc.pid, windowUrls, windowsError, mainOut: m.mainOut });
            process.stdout.write(`    ${instance} copy did not close (${closed}); what was still running:\n`);
            for (const line of diag.lines) process.stdout.write(`      ${line}\n`);
          } catch (e) {
            diag = { summary: `close report failed: ${oneLine(e)}`, lines: [] };
          }
        }
        let killed = 'it had already exited';
        if (proc && proc.exitCode === null) {
          try { proc.kill(); killed = 'killed it'; } catch (e) { killed = `could not kill it: ${oneLine(e)}`; }
        }
        ctx.check(`${instance} copy closed cleanly`, false, `${closed}; ${killed}${diag ? `; ${diag.summary}` : ''}`);
      };
      // Main's own console lines (tlog), for checks that need main's word rather than the screen's.
      const out = app.process() && app.process().stdout;
      if (out) out.on('data', (b) => { m.mainOut = (m.mainOut + b.toString('utf8')).slice(-200000); });
      m.page = await app.firstWindow({ timeout: LAUNCH_TIMEOUT_MS });
      m.page.on('pageerror', (err) => m.pageErrors.push(oneLine(err)));
      // Mako refuses visibly through alert(): every dialog is recorded, and one no scenario takes
      // (m.takeDialog) fails the scenario when the copy closes. Dismissing can only fail if the page
      // is already gone, and then there is nothing left to answer.
      m.page.on('dialog', (d) => { m.dialogs.push({ type: d.type(), message: d.message() }); d.dismiss().catch(() => {}); });
      m.takeDialog = () => m.dialogs.shift();
      // The -r preload must have moved every profile folder into this scenario's own folder. This
      // runs right after the first window opens, when main has already read its profile: so a failed
      // isolation stops the run after one launch, not before it. The preload's own refusal (it
      // throws before main.js runs) is the guard that acts first.
      const where = await app.evaluate(({ app: a }) => ['appData', 'userData', 'home'].map((k) => [k, a.getPath(k)]));
      const inside = (p) => { const rel = path.relative(paths.root, p); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
      const outside = where.filter(([, p]) => !inside(p));
      if (outside.length) {
        launched.delete(m);
        try { app.process().kill(); } catch { /* the throw below reports it */ }
        throw new Error(`profile isolation did not take effect: ${outside.map(([k, p]) => `${k} is ${p}`).join(', ')}`);
      }
      if (ctx.cancelled) { await m.close(); throw new Error('the scenario timed out; closed a late launch'); }
      const titleRe = instance === 'dev' ? smoke.BOOTED_TITLE : /^Mako( \S+)? · (?!build unknown)\S/;
      await m.page.waitForFunction((src) => new RegExp(src).test(document.title), titleRe.source, { timeout: BOOT_TIMEOUT_MS });
      m.title = await m.page.title();
      // Mako flushes Logs on the next animation frame (renderer/app.js appendLog): wait two frames
      // so a line written just before is in the text, for "says" and "never says" checks alike.
      m.log = () => m.page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(
        (document.getElementById('logView') || {}).textContent || '')))));
      m.waitFor = (fn, arg, label, ms) => withTimeout(
        m.page.waitForFunction(fn, arg, { timeout: ms || STEP_TIMEOUT_MS }), (ms || STEP_TIMEOUT_MS) + 2000, label || 'waitFor');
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
  process.stdout.write(`\n${s.id}: ${s.title} (${coverage(s)})\n`);
  const skip = typeof s.skipReason === 'function' ? s.skipReason() : null;
  if (skip) { result.skipped = skip; process.stdout.write(`    - skipped: ${skip}\n`); return result; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-e2e-'));
  let ctx = null;
  try {
    ctx = createContext(s.id, root, opts);
    result.checks = ctx.checks;
    await withTimeout(s.run(ctx), s.timeoutMs || SCENARIO_TIMEOUT_MS, s.id);
  } catch (e) {
    // A timed-out run keeps going in the background: stop it launching another copy. (A check it
    // still adds can only add a failure to a scenario that has already failed.)
    if (ctx) ctx.cancelled = true;
    // Playwright names what it was waiting for on a later line ("waiting for locator(...)"), and puts
    // its call log (Electron's stderr included) below that, which no screenshot shows, so print it here.
    const lines = String((e && e.message) || e).replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const waiting = lines.find((l) => /waiting for/.test(l));
    result.error = `threw: ${oneLine(e)}${waiting && waiting !== lines[0] ? ` [${waiting.slice(0, 200)}]` : ''}`;
    process.stdout.write(`    x ${result.error}\n`);
    if (lines.length > 1) process.stdout.write(lines.slice(1, 41).map((l) => `        ${l.slice(0, 300)}\n`).join(''));
  }
  let failed = !!result.error || result.checks.some((c) => !c.ok);
  if (ctx) {
    if (failed && opts.artifactsDir) {
      try { fs.mkdirSync(opts.artifactsDir, { recursive: true }); await ctx.screenshotAll(opts.artifactsDir); } catch { /* best effort */ }
    }
    try { await ctx.closeAll(); } catch (e) { result.checks.push({ label: 'every copy closed', ok: false, detail: oneLine(e) }); }
    ctx.cancelled = true;
    // A copy that would not close, or an unexpected dialog, fails it too: keep its folder then.
    failed = failed || result.checks.some((c) => !c.ok);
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
    for (const s of SCENARIOS) process.stdout.write(`${s.id}\t${coverage(s)}\t${s.title}\n`);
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

// Exported before main() runs: a scenario's run is called before main's first await, so a scenario
// that reaches this file's exports before its own first await (video-scout-close-cleans-up calls
// programFiles64() at once) would otherwise find them empty when it runs first, as with --only.
module.exports = { programFiles64, parseArgs, verdict, oneLine, createContext, runScenario, PRELOAD };

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`cut-checks crashed: ${(e && e.stack) || e}\n`);
    process.exit(1);
  });
}
