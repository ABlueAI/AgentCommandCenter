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
//   - more agents than the listing's and the read's concurrency (4), in one batch
//   - beside them, a second repo, a plain folder, and a broken sibling whose `git worktree list` fails

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { answerBranchStatus, listAuthorizedDirs, gitEnv, CONCURRENCY } = require('./branch-status');
const { createLauncherAuthorizer } = require('./launcher-authz');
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

// main.js's worktree-branch-status handler, deps for deps: the same listing, authorizer and env.
function mainAnswer(projectsRoot, paths) {
  const env = gitEnv(process.env);
  return answerBranchStatus({
    listAuthorizedDirs: () => listAuthorizedDirs({ projectsRoot, readdir: fs.promises.readdir, exists: fs.existsSync, execFile, env }),
    createAuthorizer: (listFn) => {
      const real = new Map();
      return createLauncherAuthorizer({
        realpath: (p) => { if (!real.has(p)) { try { real.set(p, fs.realpathSync.native(p)); } catch (e) { real.set(p, e); } } const r = real.get(p); if (r instanceof Error) throw r; return r; },
        isDirectory: (p) => fs.statSync(p).isDirectory(),
        listAuthorizedDirs: listFn,
      });
    },
    execFile,
    env,
  }, paths);
}

// mainAnswer mirrors main.js's handler; this pins the parts it copies, so a change there fails here.
function checkMirror() {
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = src.indexOf("handleTrustedIpc('worktree-branch-status'");
  const handler = start === -1 ? '' : src.slice(start, src.indexOf('\n});', start));
  assert(/const env = branchStatusGitEnv\(process\.env\);/.test(handler), 'main.js: git gets branchStatusGitEnv(process.env), as mainAnswer does');
  assert(/listBranchStatusDirs\(\{ projectsRoot, readdir: fs\.promises\.readdir, exists: fs\.existsSync, execFile, env \}\)/.test(handler), 'main.js: the listing gets the same deps as mainAnswer');
  assert(/fs\.realpathSync\.native\(p\)/.test(handler) && /isDirectory: \(p\) => fs\.statSync\(p\)\.isDirectory\(\)/.test(handler), 'main.js: the authorizer resolves with realpathSync.native and fs.statSync, as mainAnswer does');
  assert(/execFile,\s*\n\s*env,\s*\n\s*\}, worktrees\)/.test(handler), 'main.js: the read gets the same execFile and env');
}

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
  section('mainAnswer is still main.js\'s wiring');
  checkMirror();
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
    // The cause found here (S19, 2026-12-22): branch status ran git with the system config switched
    // off, so a safe.directory exception set there (or Git for Windows' core.autocrlf) applied to
    // the agent list's git and to Blue's own git, but not to this read, which then said "status
    // unavailable" (git: "detected dubious ownership"). Git for Windows always has a system config,
    // so on Windows CI this fails if the system scope is dropped again.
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
