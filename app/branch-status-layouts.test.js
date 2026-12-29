'use strict';
// Run: node app/branch-status-layouts.test.js
//
// S19 / S47 piece 3: "status unavailable" next to agents whose folders are fine (Blue, 2026-12-22).
// app/branch-status.test.js drives answerBranchStatus with a stubbed listing and a stubbed realpath;
// nothing ran the whole channel the way main.js wires it. This suite does: real git, real folders,
// the real async listing (listAuthorizedDirs), the launchers' real authorizer with fs.realpathSync.native
// and the platform's own case folding, and the renderer's view of each answer. The paths asked for are
// the ones the agent list holds: `git worktree list --porcelain` of the selected repo (main's
// list-worktrees), without the primary checkout. On Windows CI that means C:/... paths from git.
//
// Layouts, each one Blue's agents use:
//   - an S73 agent under the worktree store (%LOCALAPPDATA%\Mako\worktrees\<repo-key>\<id>)
//   - an old <repo>-<task> sibling in the projects folder
//   - a Claude desktop worktree inside the repo (<repo>/.claude/worktrees/<name>)
//   - a Codex app worktree outside both (~/.codex/worktrees/<id>/<repo>)
//   - a folder with a space and non-ASCII letters
//   - more agents than the listing's and the read's concurrency (CONCURRENCY), in one batch
//   - beside them, a second repo, a plain folder, and a broken sibling whose `git worktree list` fails

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { gitEnv, CONCURRENCY } = require('./branch-status');
const view = require('./renderer/branch-status-view');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }

const GIT_ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const g = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: Object.assign({}, process.env, GIT_ID),
});

// The real handler: app/main.js is evaluated with Electron and node-pty stubbed (the way
// admission-main-startup.test.js does it), and the function main registered for
// 'worktree-branch-status' is called with a trusted sender. Nothing is copied from main.js, so a
// handler that fails before git starts fails here. (S19, 2026-12-23: the copy this replaced supplied
// its own child_process.execFile, so it passed 47 of 47 while main's handler named an `execFile`
// main.js never defined and every agent card on Blue's PC said "status unavailable".)
const Module = require('module');
const MAIN_PATH = path.join(__dirname, 'main.js');
const ENTRY_URL = require('url').pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString();

function electronStub(userDataDir, handled) {
  const webContents = {
    mainFrame: { url: ENTRY_URL },
    on() {}, once() {}, isDestroyed: () => false, setWindowOpenHandler() {}, openDevTools() {}, send() {},
    session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
  };
  class BrowserWindow {
    constructor() {
      const w = { webContents, isDestroyed: () => false, isMinimized: () => false };
      return new Proxy(w, { get(t, k) { return k in t ? t[k] : () => {}; } });
    }
    static getAllWindows() { return []; }
  }
  return {
    webContents,
    stub: {
      app: {
        whenReady: () => Promise.resolve(),
        getPath: (name) => (name === 'userData' ? userDataDir : os.tmpdir()),
        setAppUserModelId() {}, on() {}, quit() {},
        requestSingleInstanceLock() { throw new Error('main.js must not request the single-instance lock'); },
      },
      BrowserWindow,
      ipcMain: { handle(ch, fn) { handled.set(ch, fn); }, on() {} },
      shell: { openExternal: async () => {}, openPath: async () => {} },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
      safeStorage: { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s, 'utf8'), decryptString: (b) => Buffer.from(b).toString('utf8') },
      clipboard: { readText: () => '', writeText: () => {} },
    },
  };
}

// Boot main.js once with projectsRoot in its settings; returns the handler main registered.
async function bootMainHandler(userDataDir, projectsRoot) {
  fs.writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ projectsRoot, selectedRepo: '' }));
  const handled = new Map();
  const { stub, webContents } = electronStub(userDataDir, handled);
  const ptyStub = { spawn() { throw new Error('pty.spawn must not run in this test'); } };
  const realLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return stub;
    if (request === '@lydell/node-pty') return ptyStub;
    if (request === './claude-switch-check') return require('./test-helpers/new-enough-claude');
    return realLoad.apply(this, arguments);
  };
  try {
    require(MAIN_PATH);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  } finally {
    Module._load = realLoad;
  }
  const fn = handled.get('worktree-branch-status');
  if (typeof fn !== 'function') throw new Error("main.js registered no 'worktree-branch-status' handler");
  const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
  return (paths) => fn(trusted, paths);
}

let mainAnswer = null;

// main.js's list-worktrees, the paths only.
function agentPaths(repo) {
  return g(repo, 'worktree', 'list', '--porcelain').split('\n')
    .filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)).slice(1);
}

function why(res) { return res ? `${res.error}${res.detail ? ` (${res.detail})` : ''}` : 'no answer'; }

async function main() {
  // A short base folder: Windows' 260-character limit applies to git's own paths too.
  const BASE = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mbsl-')));
  const projects = path.join(BASE, 'projects');
  const store = path.join(BASE, 'local', 'Mako', 'worktrees', 'alpha-0123abcd');
  const codexHome = path.join(BASE, 'home', '.codex', 'worktrees');
  try {
    fs.mkdirSync(projects, { recursive: true });
    fs.mkdirSync(store, { recursive: true });
    const bare = path.join(BASE, 'origin.git');
    const alpha = path.join(projects, 'alpha');
    g(BASE, 'init', '-q', '--bare', '-b', 'main', bare);
    g(BASE, 'clone', '-q', bare, alpha);
    g(alpha, 'checkout', '-q', '-b', 'main');
    fs.writeFileSync(path.join(alpha, '.gitignore'), 'node_modules/\n.claude/worktrees/\n');
    fs.writeFileSync(path.join(alpha, 'a.txt'), 'a\n');
    g(alpha, 'add', '.');
    g(alpha, 'commit', '-q', '-m', 'one');
    g(alpha, 'push', '-q', '-u', 'origin', 'main');

    const beta = path.join(projects, 'beta');
    g(projects, 'init', '-q', '-b', 'main', beta);
    fs.mkdirSync(path.join(projects, 'notes'));
    // A sibling whose .git file points at a worktree record that no longer exists: its listing fails.
    const broken = path.join(projects, 'alpha-gone');
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, '.git'), `gitdir: ${path.join(alpha, '.git', 'worktrees', 'gone')}\n`);

    const layouts = {
      s73: path.join(store, 'kq2v7xaa'),
      sibling: path.join(projects, 'alpha-fix-635'),
      claudeDesktop: path.join(alpha, '.claude', 'worktrees', 'jolly-pare'),
      codexApp: path.join(codexHome, '1a2b', 'alpha'),
      spaced: path.join(store, 'Blue Ünï agent'),
    };
    let n = 0;
    for (const [name, dir] of Object.entries(layouts)) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      g(alpha, 'worktree', 'add', '-q', '-b', `agent/${name}-${n++}`, dir);
    }
    const extra = [];
    for (let i = 0; i < CONCURRENCY * 3; i++) {
      const dir = path.join(store, `extra${String(i).padStart(2, '0')}`);
      g(alpha, 'worktree', 'add', '-q', '-b', `agent/extra-${i}`, dir);
      extra.push(dir);
    }
    // Each agent has done some work: a change, an untracked file, an ignored node_modules.
    fs.writeFileSync(path.join(layouts.s73, 'a.txt'), 'changed\n');
    fs.writeFileSync(path.join(layouts.sibling, 'new.txt'), 'new\n');
    fs.mkdirSync(path.join(layouts.codexApp, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(layouts.codexApp, 'node_modules', 'x', 'i.js'), '');

    section('the real handler from main.js');
    const userData = path.join(BASE, 'userData');
    fs.mkdirSync(userData);
    const handler = await bootMainHandler(userData, projects);
    mainAnswer = (_root, p) => handler(p);
    assert(typeof handler === 'function', 'main.js evaluates and registers worktree-branch-status');

    const paths = agentPaths(alpha);
    section('the agent list holds every worktree');
    assert(paths.length === Object.keys(layouts).length + extra.length, `git lists ${paths.length} agent worktrees`);

    section('every agent whose folder is fine gets a branch status (git\'s own paths)');
    const res = await mainAnswer(projects, paths);
    paths.forEach((p, i) => {
      const v = view.describeBranchStatus(res[i]);
      assert(res[i] && res[i].ok === true && v.state !== view.STATE.ERROR, `${p}: ${res[i] && res[i].ok ? v.text : why(res[i])}`);
    });
    const at = (dir) => res[paths.findIndex((p) => fs.realpathSync.native(p) === fs.realpathSync.native(dir))];
    assert(at(layouts.s73) && at(layouts.s73).changed === 1, 'the S73 agent shows its one changed file');
    assert(at(layouts.sibling) && at(layouts.sibling).untracked === 1, 'the sibling shows its untracked file');
    assert(at(layouts.codexApp) && at(layouts.codexApp).changed === 0, 'an ignored node_modules is not counted');

    section('the same folders as the renderer may also hold them');
    const native = paths.map((p) => path.resolve(p));
    const res2 = await mainAnswer(projects, native);
    native.forEach((p, i) => assert(res2[i] && res2[i].ok === true, `${p}: ${res2[i] && res2[i].ok ? 'ok' : why(res2[i])}`));
    if (process.platform === 'win32') {
      const upper = native.map((p) => p.toUpperCase());
      const res3 = await mainAnswer(projects, upper);
      assert(res3.every((r) => r && r.ok === true), `upper-case Windows paths: ${res3.filter((r) => !r || !r.ok).map(why).join('; ') || 'all ok'}`);
    }

    section('branch status reads every config file the user\'s own git reads');
    // A separate miscount, not the cause of Blue's "status unavailable" (that was main's undefined
    // `execFile`, 2026-12-23, checked above through the real handler). Branch status used to run git
    // with the system config switched off, which drops Git for Windows' core.autocrlf (every clean
    // agent read "2 changed" on Windows CI) and any safe.directory exception set there. Git for
    // Windows always has a system config, so on Windows CI this fails if the system scope is dropped again.
    const scopes = (env) => {
      const out = execFileSync('git', ['-C', alpha, 'config', '--list', '--show-scope', '--name-only', '-z'],
        { encoding: 'utf8', windowsHide: true, env });
      const f = out.split('\0'); f.pop();
      const s = new Set();
      for (let i = 0; i < f.length; i += 2) if (f[i] === 'system' || f[i] === 'global') s.add(f[i]);
      return s;
    };
    const own = scopes(process.env);
    const ours = scopes(gitEnv(process.env));
    assert([...own].every((sc) => ours.has(sc)), `scopes the user's git reads (${[...own].join(', ') || 'none'}) are all read by branch status (${[...ours].join(', ') || 'none'})`);
    if (process.platform === 'win32') assert(own.has('system'), 'Git for Windows has a system config here, so the check above is a real one');

    section('21 agents: how long one refresh takes (issues #366 and #809: three git runs per folder)');
    // Blue's laptop held 21 agent folders on 2026-12-23, read in about a second with #760. Each
    // folder now costs a config listing and then the status, so this times the real handler on 21
    // folders against a control that runs only the status (one git run per folder, at the
    // concurrency #760 shipped, 4), and prints both, so Windows CI shows the cost on Windows' process start.
    for (let i = 0; agentPaths(alpha).length < 21; i++) g(alpha, 'worktree', 'add', '-q', '-b', `agent/timing-${i}`, path.join(store, `timing${i}`));
    const many = agentPaths(alpha).slice(0, 21);
    const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const timeIt = async (fn) => { const t = []; for (let k = 0; k < 5; k++) { const s = Date.now(); await fn(); t.push(Date.now() - s); } return median(t); };
    let allOk = true;
    const hardenedMs = await timeIt(async () => { const r = await mainAnswer(projects, many); if (!r.every((x) => x && x.ok)) allOk = false; });
    const { execFile } = require('child_process');
    const { STATUS_ARGS } = require('./branch-status');
    const statusOnce = (dir) => new Promise((resolve, reject) => execFile('git', ['-C', dir, ...STATUS_ARGS],
      { encoding: 'utf8', windowsHide: true, env: gitEnv(process.env) }, (err) => (err ? reject(err) : resolve())));
    const controlMs = await timeIt(async () => {
      let next = 0;
      await Promise.all(Array.from({ length: 4 }, async () => { while (next < many.length) await statusOnce(many[next++]); }));
    });
    process.stdout.write(`  timing (${process.platform}, ${os.cpus().length} CPUs): ${many.length} folders, the real handler ${hardenedMs} ms at ${CONCURRENCY} at once, status only ${controlMs} ms at 4 (median of 5)\n`);
    assert(many.length === 21 && allOk, `all ${many.length} agents get a branch status in the timed runs`);
    assert(hardenedMs < 5000, `one refresh of ${many.length} folders stays well inside the 20-second poll (${hardenedMs} ms)`);

    section('a folder that is not an agent still refuses visibly');
    const res4 = await mainAnswer(projects, [path.join(projects, 'notes'), path.join(store, 'missing')]);
    assert(res4[0].ok === false && view.describeBranchStatus(res4[0]).text === 'status unavailable', `a plain folder: ${why(res4[0])}`);
    assert(res4[1].ok === false && res4[1].error === 'unresolved-path', `a missing folder: ${why(res4[1])}`);
  } finally {
    try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (e) { process.stderr.write(`cleanup: ${e.message}\n`); }
  }
}

main().then(() => {
  process.stdout.write(`\nbranch-status-layouts: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}, (e) => {
  process.stderr.write(`x FAIL: ${e && e.stack || e}\n`);
  process.exit(1);
});
