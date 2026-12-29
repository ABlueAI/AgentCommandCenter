'use strict';
// Run: node app/agent-remove.test.js
// Issue #405: Remove for an agent in Mako's own worktrees folder. Real Git repositories in a temp
// folder; a planted junction (a plain directory symlink off Windows) checks that removal never
// follows a link out of the folder.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const rm = require('./agent-remove');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const runGit = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const gitCalls = [];
// Fails the way main's runHelper does: the exit code on `code`, Git's stderr on `stderrExcerpt`.
const git = async (args, cwd, env) => {
  gitCalls.push({ args, env });
  try { return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { throw Object.assign(new Error(`Command failed: git ${args.join(' ')}`), { code: e.status, stderrExcerpt: String(e.stderr || '').slice(0, 2000) }); }
};
const realpath = (p) => fs.realpathSync.native(p);
// main's own folderKey (agent-storage.js), which resolves links: the checks must hold with it.
const folderKey = (p) => require('./agent-storage').folderKey(p, { realpath });
const listWorktrees = (repo) => runGit(['worktree', 'list', '--porcelain'], repo)
  .split('\n').filter((l) => l.startsWith('worktree ')).map((l) => ({ path: l.slice(9) }));
const junction = (target, at) => fs.symlinkSync(target, at, 'junction');   // 'junction' is ignored off Windows

const top = realpath(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-agent-remove-')));
const origin = path.join(top, 'origin.git');
const repo = path.join(top, 'repo');
const root = path.join(top, 'worktrees');
const key = path.join(root, 'repo-12345678');
const mainCopy = path.join(top, 'main-node_modules');   // what an agent's node_modules junction points at
const sentinel = path.join(mainCopy, 'keep-me.txt');

let n = 0;
function makeAgent({ commit = false, nested = false } = {}) {
  n += 1;
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const id = `agent${letters[n % 26]}${n < 26 ? 'xy' : `${letters[Math.floor(n / 26)]}z`}`.slice(0, 8);
  const worktree = path.join(key, id);
  runGit(['worktree', 'add', '-q', '-b', `agent/${id}`, worktree, 'origin/main'], repo);
  junction(mainCopy, path.join(worktree, 'node_modules'));
  if (nested) {
    // Mako's own layout: app/node_modules, one level down, and one two levels down.
    fs.mkdirSync(path.join(worktree, 'app', 'deep'), { recursive: true });
    junction(mainCopy, path.join(worktree, 'app', 'node_modules'));
    junction(mainCopy, path.join(worktree, 'app', 'deep', 'node_modules'));
  }
  if (commit) {
    fs.writeFileSync(path.join(worktree, `${id}.txt`), id);
    runGit(['add', '.'], worktree);
    runGit(['commit', '-q', '-m', id], worktree);
  }
  return { id, worktree: realpath(worktree), repo, branch: `agent/${id}` };
}
// Main's store of removes in progress (a file in userData there), in memory here.
const notes = new Set();
const inProgress = { has: (k) => notes.has(k), mark: (k) => { notes.add(k); }, clear: (k) => { notes.delete(k); } };
function deps(record, over = {}) {
  return Object.assign({
    id: record.id, repoDir: repo, records: [record], root, git, listWorktrees, mergedHeads: [], folderKey, realpath,
    paneInFolder: () => false, inProgress,
  }, over);
}

(async () => {
  try {
    runGit(['init', '-q', '--bare', origin], top);
    runGit(['init', '-q', '-b', 'main', repo], top);
    runGit(['config', 'user.email', 'test@invalid'], repo);
    runGit(['config', 'user.name', 'test'], repo);
    // dist/, build/ and out/ as in Mako's own root .gitignore.
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n.env\n*.log\ndist/\nbuild/\nout/\n.claude/worktrees/\nmedia/\n.cache/\n');
    runGit(['add', '.'], repo);
    runGit(['commit', '-q', '-m', 'init'], repo);
    runGit(['remote', 'add', 'origin', origin], repo);
    runGit(['push', '-q', '-u', 'origin', 'main'], repo);
    runGit(['remote', 'set-head', 'origin', 'main'], repo);
    fs.mkdirSync(key, { recursive: true });
    fs.mkdirSync(mainCopy);
    fs.writeFileSync(sentinel, 'the main copy');

    // findLinks never enters a link.
    {
      const a = makeAgent({ nested: true });
      const links = (await rm.findLinks(a.worktree)).sort();
      assert(JSON.stringify(links) === JSON.stringify(['app/deep/node_modules', 'app/node_modules', 'node_modules']),
        `findLinks finds every junction, nested ones included, and enters none (got ${JSON.stringify(links)})`);
      runGit(['config', 'filter.planted.clean', 'planted-program'], a.worktree);   // the shared config an agent can write
      gitCalls.length = 0;
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true, `a clean agent with no commits of its own is removed (got ${JSON.stringify(res)})`);
      const after = gitCalls.slice(1);
      assert(after.length > 0 && after.every((c) => Object.keys(c.env).some((k) => /^GIT_CONFIG_KEY_/.test(k) && c.env[k] === 'filter.planted.clean'
        && c.env[k.replace('KEY', 'VALUE')] === '')), 'a filter the agent set in its worktree config is emptied on every later Git call, worktree remove included');
      assert(!fs.existsSync(a.worktree), 'its folder is gone');
      assert(fs.existsSync(sentinel) && fs.readFileSync(sentinel, 'utf8') === 'the main copy' && fs.readdirSync(mainCopy).length === 1,
        'the folder its three node_modules junctions pointed at, and the file in it, are untouched');
      assert(runGit(['branch', '--list', a.branch], repo).trim() !== '', 'its branch is kept');
      // Issue #366 hardening: every Git call carries git-hardening.js's environment, and every call
      // after the config read empties the filter the agent named in its worktree config.
      assert(gitCalls.length > 0 && gitCalls.every((c) => c.env && c.env.GIT_CONFIG_COUNT && c.env.GIT_OPTIONAL_LOCKS === '0'),
        'every Git call runs with the hardened environment');
      // Issue #767: a successful Remove runs `git status` twice (the first check and the check again
      // before the cut), and both skip submodules, never only the first one.
      const statusCalls = gitCalls.filter((c) => c.args.includes('status'));
      assert(statusCalls.length >= 2 && statusCalls.every((c) => c.args.includes('--ignore-submodules=all')),
        `every status call of a successful Remove, the check again before the cut included, ignores submodules (got ${statusCalls.length} calls)`);

    }

    // Uncommitted work is refused, saying why.
    {
      const a = makeAgent();
      fs.writeFileSync(path.join(a.worktree, 'draft.txt'), 'unsaved');
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /1 uncommitted or untracked file/.test(res.error), `uncommitted work is refused with its count (got ${res.error})`);
      assert(fs.existsSync(path.join(a.worktree, 'draft.txt')) && fs.existsSync(path.join(a.worktree, 'node_modules')), 'nothing is removed, the junction included');
    }

    // A commit no merged PR holds is refused; the same commit as a merged PR's head is removed.
    {
      const a = makeAgent({ commit: true });
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /1 commit no merged PR holds/.test(res.error), `an unmerged commit is refused (got ${res.error})`);
      assert(fs.existsSync(a.worktree), 'and the folder is kept');
      runGit(['push', '-q', 'origin', a.branch], repo);
      const pushed = await rm.removeRecordedAgent(deps(a));
      assert(pushed.ok === false && /1 commit no merged PR holds/.test(pushed.error), 'a commit pushed to a branch but in no merged PR is still refused');
      assert(pushed.error.includes(rm.MERGED_LIST_AGE_TEXT) && /up to 20 minutes old/.test(pushed.error),
        'and it says Mako\'s list of merged PRs can be up to 20 minutes old');
      const head = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      const clean = makeAgent();
      const cleanNoData = await rm.removeRecordedAgent(deps(clean, { mergedHeads: null }));
      assert(cleanNoData.ok === true && !fs.existsSync(clean.worktree),
        `with every commit on the default branch, no PR data is needed and the agent is removed (got ${JSON.stringify(cleanNoData)})`);
      const noData = await rm.removeRecordedAgent(deps(a, { mergedHeads: null }));
      assert(noData.ok === false && /GitHub PR data is unavailable/.test(noData.error), 'without PR data nothing is removed, and it says why');
      const merged = await rm.removeRecordedAgent(deps(a, { mergedHeads: ['0'.repeat(40), head] }));
      assert(merged.ok === true && !fs.existsSync(a.worktree), `a commit that is a merged PR's head is held, so the agent is removed (got ${JSON.stringify(merged)})`);
      assert(fs.existsSync(sentinel), 'the junction target is still untouched');
    }

    // Two commits, with only the older one a merged PR's head: the newer one is still unheld.
    {
      const a = makeAgent({ commit: true });
      const first = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      fs.writeFileSync(path.join(a.worktree, 'second.txt'), 'two');
      runGit(['add', '.'], a.worktree);
      runGit(['commit', '-q', '-m', 'second'], a.worktree);
      const second = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      const part = await rm.removeRecordedAgent(deps(a, { mergedHeads: [first] }));
      assert(part.ok === false && /1 commit no merged PR holds/.test(part.error) && fs.existsSync(a.worktree),
        `a merged head below HEAD holds only the commits under it (got ${part.error})`);
      const all = await rm.removeRecordedAgent(deps(a, { mergedHeads: [first, second] }));
      assert(all.ok === true && !fs.existsSync(a.worktree), 'with HEAD merged too, the agent is removed');
    }

    // A worktree whose .git file points at a Git directory the agent wrote is refused.
    {
      const a = makeAgent();
      const fake = path.join(top, `fake-${a.id}`);
      runGit(['init', '-q', '-b', 'main', fake], top);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x'], fake);
      // Windows refuses to open a hidden file with 'w' (EPERM): truncate it, then write in place.
      const dotGit = path.join(a.worktree, '.git');
      fs.truncateSync(dotGit, 0);
      fs.writeFileSync(dotGit, `gitdir: ${path.join(fake, '.git')}\n`, { flag: 'r+' });
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /Git directory is elsewhere/.test(res.error) && fs.existsSync(a.worktree),
        `a repointed .git file is refused and the folder kept (got ${res.error})`);
    }

    // A worktree with a submodule is refused before any status call (Git would run inside it).
    {
      const a = makeAgent();
      const sub = path.join(a.worktree, 'vendor', 'sub');
      fs.mkdirSync(sub, { recursive: true });
      runGit(['init', '-q', '-b', 'main', sub], top);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'sub'], sub);
      const subHead = runGit(['rev-parse', 'HEAD'], sub).trim();
      runGit(['update-index', '--add', '--cacheinfo', `160000,${subHead},vendor/sub`], a.worktree);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'add a submodule'], a.worktree);
      const before = gitCalls.length;
      const res = await rm.removeRecordedAgent(deps(a));
      const statusRan = gitCalls.slice(before).some((c) => c.args.includes('status'));
      assert(res.ok === false && /has a submodule \(vendor\/sub\)/.test(res.error) && fs.existsSync(sub),
        `a worktree with a submodule is refused and its folder kept (got ${res.error})`);
      assert(!statusRan, 'and no git status ran before the refusal');
      assert(res.error.includes(`cmd /c rmdir "${path.join(a.worktree, 'node_modules')}"`) && /git worktree prune/.test(res.error),
        'its "by hand" steps name the node_modules link to remove first');
      const statusCalls = gitCalls.filter((c) => c.args.includes('status'));
      assert(statusCalls.length > 0 && statusCalls.every((c) => c.args.includes('--ignore-submodules=all')),
        `every status call recorded so far ignores submodules, not only the first (got ${statusCalls.length} calls)`);
    }

    // A Git remove that fails while Git keeps the folder's record: Git's words are shown and the
    // links Mako unlinked are put back, so the folder is as it was (issue #405, item d).
    {
      const a = makeAgent({ nested: true });
      const failing = async (args, cwd, env) => {
        if (args.includes('worktree') && args.includes('remove')) {
          throw Object.assign(new Error('Command failed: git worktree remove'), { code: 128, stderrExcerpt: "fatal: cannot remove: Permission denied\n" });
        }
        return git(args, cwd, env);
      };
      const res = await rm.removeRecordedAgent(deps(a, { git: failing }));
      assert(res.ok === false && /^Not removed: Git said: fatal: cannot remove: Permission denied/.test(res.error), `Git's reason is shown (got ${res.error})`);
      assert(/put back the links it had unlinked \(/.test(res.error) && !/already unlinked/.test(res.error), 'and it says the links were put back');
      for (const rel of ['node_modules', 'app/node_modules', 'app/deep/node_modules']) {
        const at = path.join(a.worktree, ...rel.split('/'));
        assert(fs.lstatSync(at).isSymbolicLink() && fs.existsSync(path.join(at, 'keep-me.txt')), `${rel} is a link to the main copy again`);
      }
      assert((await rm.removeRecordedAgent(deps(a))).ok === true && fs.existsSync(sentinel), 'and a later Remove works');
    }
    // Issue #818: a link that can't be put back is named in the refusal, never left out.
    {
      const a = makeAgent();
      const failing = async (args, cwd, env) => {
        if (args.includes('worktree') && args.includes('remove')) {
          throw Object.assign(new Error('Command failed: git worktree remove'), { code: 128, stderrExcerpt: "fatal: cannot remove: Permission denied\n" });
        }
        return git(args, cwd, env);
      };
      const noLinks = Object.assign(Object.create(fs), { symlinkSync: () => { throw Object.assign(new Error('perm'), { code: 'EPERM' }); } });
      const res = await rm.removeRecordedAgent(deps(a, { git: failing, fsImpl: noLinks }));
      assert(res.ok === false && /already unlinked these links in the folder \(their targets untouched\): node_modules\./.test(res.error)
        && !/put back the links it had unlinked/.test(res.error) && fs.existsSync(sentinel),
        `a link not put back is named, its target untouched (got ${res.error})`);
      junction(mainCopy, path.join(a.worktree, 'node_modules'));
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'and a later Remove works');
    }
    // Codex's P2 on #920: a link that leads through another link (app/node_modules -> the
    // agent's own node_modules, itself a link) is read before any cut and checked only once every
    // link is back, so a failed Git remove puts both back.
    {
      const a = makeAgent();
      fs.mkdirSync(path.join(a.worktree, 'app'), { recursive: true });
      junction(path.join(a.worktree, 'node_modules'), path.join(a.worktree, 'app', 'node_modules'));
      const failing = async (args, cwd, env) => {
        if (args.includes('worktree') && args.includes('remove')) {
          throw Object.assign(new Error('Command failed: git worktree remove'), { code: 128, stderrExcerpt: "fatal: cannot remove: Permission denied\n" });
        }
        return git(args, cwd, env);
      };
      const res = await rm.removeRecordedAgent(deps(a, { git: failing }));
      assert(res.ok === false && /put back the links it had unlinked \(/.test(res.error) && !/already unlinked/.test(res.error) && !/check them by hand/.test(res.error),
        `a link that leads through another link is put back too (got ${res.error})`);
      for (const rel of ['node_modules', 'app/node_modules']) {
        const at = path.join(a.worktree, ...rel.split('/'));
        assert(fs.lstatSync(at).isSymbolicLink() && fs.existsSync(path.join(at, 'keep-me.txt')), `${rel} leads to the main copy again`);
      }
      assert((await rm.removeRecordedAgent(deps(a))).ok === true && fs.existsSync(sentinel), 'and a later Remove works');
    }
    // A link put back wrong that can't be unlinked again is named as such, with why, never as unlinked.
    {
      const a = makeAgent();
      const failing = async (args, cwd, env) => {
        if (args.includes('worktree') && args.includes('remove')) {
          throw Object.assign(new Error('Command failed: git worktree remove'), { code: 128, stderrExcerpt: "fatal: cannot remove: Permission denied\n" });
        }
        return git(args, cwd, env);
      };
      const other = path.join(top, `other-${a.id}`);
      fs.mkdirSync(other);
      let madeBack = false;
      const wrongFs = Object.assign(Object.create(fs), {
        symlinkSync: (t, p, type) => { madeBack = true; fs.symlinkSync(other, p, type); },
        unlinkSync: (p) => { if (madeBack) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.unlinkSync(p); },
        rmdirSync: (p) => { if (madeBack) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.rmdirSync(p); },
      });
      const res = await rm.removeRecordedAgent(deps(a, { git: failing, fsImpl: wrongFs }));
      assert(res.ok === false && /did not match the old ones and Mako could not undo it, so check them by hand: node_modules \(other target; unlinking it again failed: EBUSY\)\./.test(res.error)
        && !/already unlinked/.test(res.error) && !/put back the links it had unlinked/.test(res.error) && fs.existsSync(sentinel),
        `a wrong link left in place is named for a check by hand (got ${res.error})`);
      rm.unlinkOnly(path.join(a.worktree, 'node_modules'));
      junction(mainCopy, path.join(a.worktree, 'node_modules'));
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'and a later Remove works');
    }

    // A locked worktree is refused before any link is touched (item d).
    {
      const a = makeAgent();
      runGit(['worktree', 'lock', '--reason', 'e2e', a.worktree], repo);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /Git has locked this worktree/.test(res.error) && /git worktree unlock/.test(res.error), `a locked worktree is refused, saying how to unlock it (got ${res.error})`);
      assert(fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink(), 'and its node_modules link is untouched');
      runGit(['worktree', 'unlock', a.worktree], repo);
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'once unlocked it is removed');
    }

    // Files Git ignores: packages, caches and log files may go; anything else is refused by name (item e).
    {
      const a = makeAgent();
      fs.writeFileSync(path.join(a.worktree, 'run.log'), 'log');
      fs.mkdirSync(path.join(a.worktree, '.cache'));
      fs.writeFileSync(path.join(a.worktree, '.cache', 'x.bin'), 'x');
      fs.writeFileSync(path.join(a.worktree, '.env'), 'SECRET=1');
      fs.mkdirSync(path.join(a.worktree, '.claude', 'worktrees', 'nested'), { recursive: true });
      fs.writeFileSync(path.join(a.worktree, '.claude', 'worktrees', 'nested', 'work.txt'), 'w');
      fs.mkdirSync(path.join(a.worktree, 'media'));
      fs.writeFileSync(path.join(a.worktree, 'media', 'clip.mp4'), 'v');
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /files Git ignores that Remove would delete: /.test(res.error)
        && /\.env/.test(res.error) && /\.claude\/worktrees\//.test(res.error) && /media\//.test(res.error),
        `a .env, a nested worktree and media/ are refused by name (got ${res.error})`);
      assert(!/run\.log|\.cache\/|node_modules/.test(res.error), 'log files, caches and packages are not named');
      assert(fs.existsSync(path.join(a.worktree, '.env')) && fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink(), 'nothing is removed');
      fs.rmSync(path.join(a.worktree, '.env'));
      fs.rmSync(path.join(a.worktree, '.claude'), { recursive: true });
      fs.rmSync(path.join(a.worktree, 'media'), { recursive: true });
      const ok = await rm.removeRecordedAgent(deps(a));
      assert(ok.ok === true && !fs.existsSync(a.worktree) && fs.existsSync(sentinel), `with only log files, caches and packages left it is removed (got ${JSON.stringify(ok)})`);
      assert(notes.size === 0, 'and its in-progress note is cleared');
      assert(rm.isDisposableIgnored('app/node_modules/') && rm.isDisposableIgnored('x/y.log') && rm.isDisposableIgnored('.cache/')
        && !rm.isDisposableIgnored('build/') && !rm.isDisposableIgnored('dist/') && !rm.isDisposableIgnored('out/')
        && !rm.isDisposableIgnored('logs/') && !rm.isDisposableIgnored('coverage/')
        && !rm.isDisposableIgnored('.env') && !rm.isDisposableIgnored('outputs/') && !rm.isDisposableIgnored('.blue/')
        && !rm.isDisposableIgnored('settings.local') && !rm.isDisposableIgnored(''), 'isDisposableIgnored keeps .env, outputs/, .blue/ and *.local');
      assert(!rm.isDisposableIgnored('tools/out/') && !rm.isDisposableIgnored('logs/key.pem') && rm.isDisposableIgnored('node_modules'),
        'an ignored out/ folder is never disposable: Git names it once and what is inside is never seen');
    }

    // Item a (PR #764): an ignored out/, dist/ or build/ folder holding a .env and a report is
    // refused by name, with real Git (which prints only "!! out/", never the files inside it).
    {
      const a = makeAgent();
      for (const d of ['out', 'dist', 'build']) {
        fs.mkdirSync(path.join(a.worktree, d, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(a.worktree, d, '.env'), 'SECRET=1');
        fs.writeFileSync(path.join(a.worktree, d, 'sub', 'report.pdf'), 'report');
      }
      const status = runGit(['status', '--porcelain=v1', '--ignored=matching', '--untracked-files=all'], a.worktree);
      assert(/^!! out\/$/m.test(status) && !/out\/\.env|report\.pdf/.test(status), `Git names the ignored out/ once and nothing inside it (got ${JSON.stringify(status)})`);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /files Git ignores that Remove would delete: /.test(res.error) && /out\//.test(res.error)
        && /dist\//.test(res.error) && /build\//.test(res.error), `out/, dist/ and build/ are refused by name (got ${res.error})`);
      assert(fs.readFileSync(path.join(a.worktree, 'out', '.env'), 'utf8') === 'SECRET=1' && fs.existsSync(path.join(a.worktree, 'out', 'sub', 'report.pdf')),
        'and the .env and the report are kept');
      for (const d of ['out', 'dist', 'build']) fs.rmSync(path.join(a.worktree, d), { recursive: true });
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'once they are moved away it is removed');
    }

    // Item b: a file saved while the first link walk runs is caught by the second status check,
    // before any link is cut.
    {
      const a = makeAgent();
      let walks = 0;
      const slowFs = Object.assign({}, fs, { promises: Object.assign({}, fs.promises, {
        readdir: async (p, o) => {
          if (p === a.worktree) {
            walks += 1;
            if (walks === 1) { fs.mkdirSync(path.join(a.worktree, 'out')); fs.writeFileSync(path.join(a.worktree, 'out', '.env'), 'late'); }
          }
          return fs.promises.readdir(p, o);
        },
      }) });
      const res = await rm.removeRecordedAgent(deps(a, { fsImpl: slowFs }));
      assert(res.ok === false && /files Git ignores that Remove would delete: out\//.test(res.error) && walks === 2,
        `an .env saved during the first walk is refused by the second check (got ${res.error}; walks ${walks})`);
      assert(fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink() && fs.existsSync(path.join(a.worktree, 'out', '.env'))
        && notes.size === 0, 'no link is cut, the file is kept, and no in-progress note is left');
      fs.rmSync(path.join(a.worktree, 'out'), { recursive: true });
      walks = 0;
      const tracked = await rm.removeRecordedAgent(deps(a, { fsImpl: Object.assign({}, fs, { promises: Object.assign({}, fs.promises, {
        readdir: async (p, o) => { if (p === a.worktree && ++walks === 1) fs.writeFileSync(path.join(a.worktree, 'late.txt'), 'late'); return fs.promises.readdir(p, o); },
      }) }) }));
      assert(tracked.ok === false && /1 uncommitted or untracked file, saved while Mako checked it/.test(tracked.error), `an untracked file saved meanwhile is refused too (got ${tracked.error})`);
      fs.rmSync(path.join(a.worktree, 'late.txt'));
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'once it is gone it is removed');
    }

    // Item c: a remove that never ended (Mako closed, the PC restarted), noted in main's own store.
    {
      // Git's link to the folder is gone: half deleted, with the steps to finish by hand.
      const a = makeAgent({ nested: true });
      notes.add(folderKey(a.worktree));
      fs.rmSync(path.join(a.worktree, '.git'));
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /a remove was interrupted; this folder is half deleted: /.test(res.error) && res.error.includes(a.worktree)
        && !/not a worktree|uncommitted/.test(res.error), `an interrupted remove says so, not "not a worktree" (got ${res.error})`);
      assert(/cmd \/c rmdir "/.test(res.error) && res.error.includes(path.join(a.worktree, 'app', 'node_modules')) && /git worktree prune/.test(res.error),
        'it names the links to remove first with cmd /c rmdir, then the prune');
      assert(fs.existsSync(sentinel) && fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink(), 'and it touches nothing');
      fs.rmSync(path.join(a.worktree, 'node_modules')); fs.rmSync(path.join(a.worktree, 'app', 'node_modules')); fs.rmSync(path.join(a.worktree, 'app', 'deep', 'node_modules'));
      fs.rmSync(a.worktree, { recursive: true }); runGit(['worktree', 'prune'], repo);
      const done = await rm.removeRecordedAgent(deps(a));
      assert(done.ok === false && /nothing left to remove/.test(done.error) && !notes.has(folderKey(a.worktree)), `once finished by hand, the next click clears the note (got ${done.error})`);
      const gone = await rm.removeRecordedAgent(deps(a));
      assert(gone.ok === false && /no longer exists/.test(gone.error) && !/interrupted/.test(gone.error), 'and after that it no longer speaks of it');

      // Git still has the folder: every check runs, and the refusal says the count may include
      // files the interrupted remove deleted.
      const c = makeAgent();
      notes.add(folderKey(c.worktree));
      fs.writeFileSync(path.join(c.worktree, 'kept.txt'), 'work');
      const still = await rm.removeRecordedAgent(deps(c));
      assert(still.ok === false && /1 uncommitted or untracked file/.test(still.error) && still.error.includes(rm.INTERRUPTED_NOTE.trim()),
        `the checks still run, and the refusal says a remove was interrupted (got ${still.error})`);
      fs.rmSync(path.join(c.worktree, 'kept.txt'));
      assert((await rm.removeRecordedAgent(deps(c))).ok === true && !notes.has(folderKey(c.worktree)), 'with nothing at risk it is removed and the note cleared');

      // A file an agent plants beside a folder (the old marker's name) changes nothing.
      const d = makeAgent();
      fs.writeFileSync(`${d.worktree}.mako-remove-interrupted`, 'planted');
      fs.writeFileSync(path.join(d.worktree, 'work.txt'), 'work');
      const planted = await rm.removeRecordedAgent(deps(d));
      assert(planted.ok === false && /1 uncommitted or untracked file/.test(planted.error) && !/interrupted/.test(planted.error),
        `a planted file beside the folder skips no check (got ${planted.error})`);
      fs.rmSync(path.join(d.worktree, 'work.txt'));
      assert((await rm.removeRecordedAgent(deps(d))).ok === true, 'and the agent is removed normally');

      // No store, or one that can't be read: refused, visibly.
      const e = makeAgent();
      const noStore = await rm.removeRecordedAgent(deps(e, { inProgress: undefined }));
      assert(noStore.ok === false && /could not check whether an earlier remove/.test(noStore.error), 'without the store nothing is removed');
      const bad = await rm.removeRecordedAgent(deps(e, { inProgress: Object.assign({}, inProgress, { has: () => { throw new Error('bad json'); } }) }));
      assert(bad.ok === false && /record of removes in progress could not be read \(bad json\)/.test(bad.error) && fs.existsSync(e.worktree), 'an unreadable store refuses, saying why');
      assert((await rm.removeRecordedAgent(deps(e))).ok === true, 'with the store it is removed');

      // A Git failure part way keeps the note, so a later click says the folder is half deleted.
      const b = makeAgent();
      const failing = async (args, cwd, env) => {
        if (args.includes('remove')) {
          fs.rmSync(path.join(b.worktree, '.git'));
          runGit(['worktree', 'prune'], repo);
          throw Object.assign(new Error('git failed'), { code: 1, stderrExcerpt: 'error: failed to delete' });
        }
        return git(args, cwd, env);
      };
      const partly = await rm.removeRecordedAgent(deps(b, { git: failing }));
      assert(partly.ok === false && partly.partly === true && notes.has(folderKey(b.worktree)), `a part removal keeps the note (got ${partly.error})`);
      const later = await rm.removeRecordedAgent(deps(b));
      assert(later.ok === false && /a remove was interrupted; this folder is half deleted/.test(later.error), 'and a later click says the folder is half deleted');
      fs.rmSync(b.worktree, { recursive: true, force: true }); notes.clear();

      // #817, item 6: a note that can't be cleared is said, never passed over.
      const brokenClear = Object.assign({}, inProgress, { clear: () => { throw new Error('disk full'); } });
      // Finished by hand, but the note can't be cleared: it doesn't claim it was.
      const f = makeAgent();
      notes.add(folderKey(f.worktree));
      fs.rmSync(f.worktree, { recursive: true, force: true }); runGit(['worktree', 'prune'], repo);
      const kept = await rm.removeRecordedAgent(deps(f, { inProgress: brokenClear }));
      assert(kept.ok === false && /nothing left to remove/.test(kept.error) && /could not clear its note of that \(disk full\)/.test(kept.error)
        && !/has cleared its note/.test(kept.error) && notes.has(folderKey(f.worktree)), `a note that can't be cleared isn't called cleared (got ${kept.error})`);
      notes.clear();
      // Git refuses its remove with nothing changed (links put back): with a working store the note
      // goes and nothing more is said; with a broken one the refusal says the note is left.
      const g = makeAgent();
      const refusing = async (args, cwd, env) => {
        if (args.includes('remove')) throw Object.assign(new Error('git failed'), { code: 1, stderrExcerpt: 'fatal: cannot remove a locked working tree' });
        return git(args, cwd, env);
      };
      const plain = await rm.removeRecordedAgent(deps(g, { git: refusing }));
      assert(plain.ok === false && !plain.partly && /^Not removed: Git said: fatal: cannot remove/.test(plain.error)
        && !plain.error.includes(rm.NOTE_LEFT_TEXT) && !notes.has(folderKey(g.worktree)), `a refused remove clears its note and says nothing of it (got ${plain.error})`);
      const left = await rm.removeRecordedAgent(deps(g, { git: refusing, inProgress: brokenClear }));
      assert(left.ok === false && !left.partly && left.error.endsWith(`${rm.NOTE_LEFT_TEXT} (disk full)`) && notes.has(folderKey(g.worktree)),
        `a refused remove whose note can't be cleared says so (got ${left.error})`);
      notes.clear();
      // An unreadable store's refusal says what to do with the file.
      const unreadable = await rm.removeRecordedAgent(deps(g, { inProgress: Object.assign({}, inProgress, { has: () => { throw new Error('C:\\u\\agent-removes-in-progress.json is not valid JSON (x)'); } }) }));
      assert(unreadable.ok === false && unreadable.error.includes('C:\\u\\agent-removes-in-progress.json is not valid JSON') && /move it aside and press Remove again/.test(unreadable.error),
        `the refusal names the file and what to do (got ${unreadable.error})`);
      assert((await rm.removeRecordedAgent(deps(g))).ok === true, 'and with a working store the agent is then removed normally');
    }

    // #817, items 7 and 8: main's store of removes in progress, on a real file.
    {
      const file = path.join(top, 'userData', 'agent-removes-in-progress.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const store = rm.makeRemovesInProgressStore({ file });
      assert(store.has('k') === false && !fs.existsSync(file), 'no file yet: nothing is in progress, and reading writes nothing');
      store.mark('k'); store.mark('k'); store.mark('j');
      assert(JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))) === JSON.stringify({ version: 1, folders: ['k', 'j'] }) && store.has('k') && store.has('j'),
        'mark writes each folder once, in the expected form');
      store.clear('k'); store.clear('missing');
      assert(!store.has('k') && store.has('j') && fs.readdirSync(path.dirname(file)).length === 1, 'clear drops only that folder, and no temporary file is left');
      const thrown = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
      fs.writeFileSync(file, '{ not json');
      const bad = thrown(() => store.has('j'));
      assert(bad && bad.startsWith(`${file} is not valid JSON (`), `a damaged file throws, naming its full path (got ${bad})`);
      assert(thrown(() => store.mark('x')) && fs.readFileSync(file, 'utf8') === '{ not json', 'mark on a damaged file throws and overwrites nothing');
      fs.writeFileSync(file, JSON.stringify({ version: 2, folders: [] }));
      assert(thrown(() => store.has('j')) === `${file} is not in the expected form`, 'a file in another form throws, naming its full path');
      fs.writeFileSync(file, JSON.stringify({ version: 1, folders: [3] }));
      assert(thrown(() => store.has('j')) === `${file} is not in the expected form`, 'a folder that is not text is refused too');
      fs.rmSync(file);
      const dirStore = rm.makeRemovesInProgressStore({ file: path.dirname(file) });
      const unread = thrown(() => dirStore.has('j'));
      assert(unread && unread.startsWith(`${path.dirname(file)} could not be read (`), `an unreadable file throws, naming its path (got ${unread})`);
      const noWrite = rm.makeRemovesInProgressStore({ file, fsImpl: Object.assign({}, fs, { renameSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } }) });
      assert(thrown(() => noWrite.mark('j')) === `${file} could not be written (EBUSY)` && fs.readdirSync(path.dirname(file)).length === 0,
        'a write that fails throws, naming the file and the code, and leaves no temporary file');
      // The real store, damaged, in a real Remove: refused, naming the file and what to do; the folder kept.
      const a = makeAgent();
      fs.writeFileSync(file, '{ not json');
      const damaged = await rm.removeRecordedAgent(deps(a, { inProgress: rm.makeRemovesInProgressStore({ file }) }));
      assert(damaged.ok === false && damaged.error.includes(`${file} is not valid JSON`) && /move it aside and press Remove again/.test(damaged.error) && fs.existsSync(a.worktree),
        `a damaged note file refuses the remove, naming the file (got ${damaged.error})`);
      fs.rmSync(file);
      const real = rm.makeRemovesInProgressStore({ file });
      assert((await rm.removeRecordedAgent(deps(a, { inProgress: real }))).ok === true && !fs.existsSync(a.worktree) && real.has(folderKey(a.worktree)) === false,
        'once it is moved aside the remove goes ahead, and its note is cleared');
      assert(thrown(() => rm.makeRemovesInProgressStore({})) !== null, 'the store needs a file');
    }

    // Local edits Git hides from status (skip-worktree, assume-unchanged) are refused by name.
    {
      const a = makeAgent({ commit: true });
      const head = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      const file = `${a.id}.txt`;
      runGit(['update-index', '--skip-worktree', file], a.worktree);
      fs.writeFileSync(path.join(a.worktree, file), 'hidden edit');
      const res = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head] }));
      assert(res.ok === false && /skip-worktree or assume-unchanged/.test(res.error) && res.error.includes(file), `a skip-worktree edit is refused by name (got ${res.error})`);
      runGit(['update-index', '--no-skip-worktree', file], a.worktree);
      runGit(['checkout', '--', file], a.worktree);
      runGit(['update-index', '--assume-unchanged', file], a.worktree);
      const au = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head] }));
      assert(au.ok === false && /skip-worktree or assume-unchanged/.test(au.error), 'and so is an assume-unchanged file');
      runGit(['update-index', '--no-assume-unchanged', file], a.worktree);
      assert((await rm.removeRecordedAgent(deps(a, { mergedHeads: [head] }))).ok === true, 'once Git looks at them again it is removed');
    }

    // Item e: "by hand" names each link and the cmd /c rmdir to remove it first.
    {
      const steps = rm.byHandSteps('C:\\w\\a', ['app/node_modules', 'node_modules'], path.win32);
      assert(steps.startsWith('check it holds nothing you need, then remove each link in it first, on its own, with cmd /c rmdir')
        && steps.includes('cmd /c rmdir "C:\\w\\a\\app\\node_modules"') && steps.includes('cmd /c rmdir "C:\\w\\a\\node_modules"')
        && /main checkout's packages/.test(steps) && /then delete the folder C:\\w\\a and run "git worktree prune"/.test(steps)
        && steps.indexOf('git worktree prune') < steps.indexOf('Its links:'), `the by-hand steps come first and name each link last (got ${steps})`);
      assert(/^it has no link or junction: check it holds nothing you need, delete the folder/.test(rm.byHandSteps('/w/a', [])), 'with no link it says so');
      // Main cuts a remove-by-id refusal at 1200 characters (REMOVE_RECORDED_REASON_MAX): with a real
      // Windows worktree path and three links, the folder, the prune and the first link all fit.
      const wt = 'D:\\Profiles-of-a-long-user-name\\AppData\\Local\\Mako\\worktrees\\AgentCommandCenter-1a2b3c4d\\abcdefgh';
      const win = rm.byHandSteps(wt, ['app/node_modules', 'node_modules', 'tools/node_modules', 'x/node_modules'], path.win32);
      const shown = `Not removed: a remove was interrupted; this folder is half deleted: ${wt}. Git's link to it is gone, so Mako can't check it again. Once it is finished by hand, press Remove once more to clear Mako's note. To finish by hand, ${win}`;
      const mainSrc = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
      const cap = Number((/const REMOVE_RECORDED_REASON_MAX = (\d+);/.exec(mainSrc) || [])[1]);
      assert(cap === 1200 && /sliceWhole\(cleanLogLine\(res\.error\), REMOVE_RECORDED_REASON_MAX\)/.test(mainSrc), 'main cuts a remove-by-id refusal at REMOVE_RECORDED_REASON_MAX, 1200');
      assert(shown.length <= cap && shown.slice(0, cap).includes('git worktree prune') && shown.slice(0, cap).includes(`cmd /c rmdir "${wt}\\app\\node_modules"`),
        `the interrupted refusal for a real Windows path keeps every step within main's cut (${shown.length} characters)`);
    }
    {
      assert(rm.isDisposableIgnored('.agent-review.diff') && rm.isDisposableIgnored('.agent-review-delta.diff')
        && rm.isDisposableIgnored('.claude/ralph-loop.local.md') && !rm.isDisposableIgnored('sub/.agent-review.diff'),
        'the files Mako itself writes in an agent\'s folder (the Review diff, a goal loop\'s state) may go');
    }

    // A live Mako pane in the folder: refused, nothing touched (item a).
    {
      const a = makeAgent();
      const asked = [];
      const res = await rm.removeRecordedAgent(deps(a, { paneInFolder: (w) => { asked.push(w); return true; } }));
      assert(res.ok === false && /Close its pane first/.test(res.error) && asked[0] === a.worktree, `an open pane refuses Remove (got ${res.error})`);
      assert(fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink(), 'and the link is untouched');
      const noCheck = await rm.removeRecordedAgent(deps(a, { paneInFolder: undefined }));
      assert(noCheck.ok === false && /could not check whether a pane is open/.test(noCheck.error) && fs.existsSync(a.worktree), 'without the pane check nothing is removed');
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'with the pane closed it is removed');
    }

    // Windows' "is the folder held" check, with a stand-in file system.
    {
      const err = (code) => Object.assign(new Error(code), { code });
      const base = { lstatSync: () => { throw err('ENOENT'); } };
      let msg = '';
      let tries = 0;
      const sleeps = [];
      try { await rm.checkNotHeld('C:\\w\\a', { platform: 'win32', retryMs: 40, stepMs: 10, sleep: async (ms) => { sleeps.push(ms); await new Promise((r) => setTimeout(r, ms)); }, fsImpl: Object.assign({}, base, { renameSync: () => { tries += 1; throw err('EBUSY'); } }) }); } catch (e) { msg = e.message; }
      assert(/another program has the folder or a file in it open \(Windows said EBUSY\)/.test(msg) && tries > 1 && sleeps.length === tries - 1,
        `a held folder is tried again for a while, then refused (got ${msg}; ${tries} tries)`);
      tries = 0;
      const moved = [];
      await rm.checkNotHeld('C:\\w\\a', { platform: 'win32', sleep: async () => {}, fsImpl: Object.assign({}, base, {
        renameSync: (f, t) => { tries += 1; if (tries <= 2) throw err('EBUSY'); moved.push([f, t]); },
      }) });
      assert(tries === 4 && moved.length === 2, 'a folder Mako\'s own Git call held a moment ago passes once it is free');
      const moves = [];
      msg = '';
      try {
        await rm.checkNotHeld('C:\\w\\a', { platform: 'win32', fsImpl: Object.assign({}, base, {
          renameSync: (from, to) => { moves.push([from, to]); if (moves.length === 2) throw err('EPERM'); },
        }) });
      } catch (e) { msg = e.message; }
      assert(/could not name it back/.test(msg) && /Rename it back to C:\\w\\a by hand/.test(msg), `a failed rename back says where the folder is (got ${msg})`);
      moves.length = 0;
      await rm.checkNotHeld('C:\\w\\a', { platform: 'win32', fsImpl: Object.assign({}, base, { renameSync: (f, t) => moves.push([f, t]) }) });
      assert(JSON.stringify(moves) === JSON.stringify([['C:\\w\\a', 'C:\\w\\a.mako-remove-check'], ['C:\\w\\a.mako-remove-check', 'C:\\w\\a']]), 'a free folder is renamed aside and back');
      msg = '';
      try { await rm.checkNotHeld('C:\\w\\a', { platform: 'win32', fsImpl: { lstatSync: () => ({}), renameSync: () => moves.push('x') } }); } catch (e) { msg = e.message; }
      assert(/in the way of Mako's check/.test(msg), 'a leftover folder in the way is refused, not overwritten');
      moves.length = 0;
      await rm.checkNotHeld('/w/a', { platform: 'linux', fsImpl: { renameSync: () => moves.push('x') } });
      assert(moves.length === 0, 'off Windows nothing is renamed');
    }

    // Windows CI: a real program holding a file open. Mako's own check refuses first; with that
    // check left out, Git really fails part way, and Remove says "Partly removed" with the path.
    if (process.platform === 'win32') {
      const { spawn } = require('child_process');
      const hold = (file) => new Promise((resolve, reject) => {
        const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `$f = [System.IO.File]::Open('${file.replace(/'/g, "''")}', 'Open', 'Read', 'None'); Write-Output ready; [Console]::In.ReadLine() | Out-Null; $f.Close()`],
        { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
        ps.stdout.on('data', (b) => { if (/ready/.test(String(b))) resolve(ps); });
        ps.on('error', reject);
        ps.on('exit', (c) => reject(new Error(`the holder exited early (${c})`)));
      });
      const a = makeAgent();
      fs.mkdirSync(path.join(a.worktree, 'sub'));
      fs.writeFileSync(path.join(a.worktree, 'sub', 'held.txt'), 'held');
      fs.writeFileSync(path.join(a.worktree, 'sub', 'other.txt'), 'other');
      runGit(['add', '.'], a.worktree);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'held'], a.worktree);
      const head = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      // The files were committed this same second, so Git can't trust their saved times and would
      // read held.txt again (Windows CI on 84373222), which the holder forbids: a second later, the
      // index is written again, so Git trusts them and reads only the times.
      await new Promise((r) => setTimeout(r, 1500));
      runGit(['update-index', '--really-refresh'], a.worktree);
      const holder = await hold(path.join(a.worktree, 'sub', 'held.txt'));
      try {
        const refused = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head] }));
        const seen = () => { try { return JSON.stringify(runGit(['status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching'], a.worktree)); } catch (e) { return `status failed: ${e.message}`; } };
        assert(refused.ok === false && /another program has the folder or a file in it open/.test(refused.error),
          `with a file held open, Remove refuses before cutting a link (got ${refused.error}; Git's status: ${seen()})`);
        assert(fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink() && listWorktrees(repo).some((w) => folderKey(w.path) === folderKey(a.worktree)),
          'and the link and Git\'s record are kept');
        // The same, with the rename check skipped (platform "linux"), so Git meets the held file.
        rm.unlinkOnly(path.join(a.worktree, 'node_modules'));   // off "win32" the junction would need no rmdir fallback
        const partly = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head], platform: 'linux' }));
        const stillListed = listWorktrees(repo).some((w) => folderKey(w.path) === folderKey(a.worktree));
        assert(partly.ok === false && partly.partly === true && /^Partly removed/.test(partly.error) && partly.error.includes(a.worktree),
          `a real Git failure part way says "Partly removed" with the folder's path (got ${partly.error}; Git still lists it: ${stillListed})`);
        assert(fs.existsSync(path.join(a.worktree, 'sub', 'held.txt')), 'the held file is still there');
      } finally {
        holder.stdin.end('\n');
        await new Promise((r) => { holder.removeAllListeners('exit'); holder.on('exit', r); setTimeout(r, 5000); });
      }
      try { runGit(['worktree', 'prune'], repo); fs.rmSync(a.worktree, { recursive: true, force: true }); } catch { /* the temp folder is removed at the end */ }
    }

    // No origin/HEAD: refused, saying how to fix it.
    {
      const a = makeAgent();
      runGit(['remote', 'set-head', 'origin', '-d'], repo);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === false && /set-head origin --auto/.test(res.error) && fs.existsSync(a.worktree), `a missing origin/HEAD is refused, saying how to set it (got ${res.error})`);
      runGit(['remote', 'set-head', 'origin', 'main'], repo);
      assert((await rm.removeRecordedAgent(deps(a))).ok === true, 'and removed once it is set');
    }

    // Records and paths come from main, and each wrong one is refused.
    {
      const a = makeAgent();
      const none = await rm.removeRecordedAgent(deps(a, { records: [] }));
      assert(none.ok === false && /not in Mako's agent records/.test(none.error), 'an id with no record is refused');
      const other = await rm.removeRecordedAgent(deps(Object.assign({}, a, { repo: path.join(top, 'other') })));
      assert(other.ok === false && /another repository/.test(other.error), 'a record for another repository is refused');
      const outside = path.join(top, 'outside');
      fs.mkdirSync(outside);
      const out = await rm.removeRecordedAgent(deps(Object.assign({}, a, { worktree: outside })));
      assert(out.ok === false && /not inside Mako's worktrees folder/.test(out.error), 'a folder outside the worktrees folder is refused');
      const plain = path.join(key, 'plainfld');
      fs.mkdirSync(plain);
      const notWt = await rm.removeRecordedAgent(deps(Object.assign({}, a, { worktree: plain })));
      assert(notWt.ok === false && /not a worktree of this repository/.test(notWt.error) && fs.existsSync(plain), 'a folder Git does not list is refused and kept');
      // A record whose folder is a junction inside the root, pointing at the real worktree elsewhere.
      const viaLink = path.join(key, 'linkedwt');
      junction(a.worktree, viaLink);
      const linked = await rm.removeRecordedAgent(deps(Object.assign({}, a, { worktree: viaLink })));
      assert(linked.ok === false && /is a link or junction/.test(linked.error) && fs.existsSync(a.worktree),
        `a recorded folder that is itself a link is refused, with main's link-resolving folderKey, and the real folder kept (got ${linked.error})`);
      // The same, when the junction points at another agent's worktree inside the root.
      const c = makeAgent();
      const aliasPath = path.join(key, 'aliasfld');
      junction(c.worktree, aliasPath);
      const alias = await rm.removeRecordedAgent(deps(Object.assign({}, c, { id: 'aliasfld', worktree: aliasPath }), { id: 'aliasfld' }));
      assert(alias.ok === false && fs.existsSync(c.worktree), 'a record whose folder is a junction to another agent inside the root is refused');
      // A link between the root and the folder.
      const elsewhere = path.join(top, 'elsewhere');
      fs.mkdirSync(elsewhere);
      const b = makeAgent();
      const moved = path.join(elsewhere, b.id);
      runGit(['worktree', 'move', b.worktree, moved], repo);
      const hop = path.join(root, 'hop');
      junction(elsewhere, hop);
      const hopped = await rm.removeRecordedAgent(deps(Object.assign({}, b, { worktree: path.join(hop, b.id) })));
      assert(hopped.ok === false && /hop is a link or junction/.test(hopped.error) && fs.existsSync(moved),
        `a folder reached through a junction in the worktrees folder is refused (got ${hopped.error})`);
      let between = '';
      try { rm.checkNoLinkBetween(root, path.join(hop, b.id)); } catch (e) { between = e.message; }
      assert(/is a link or junction/.test(between), 'checkNoLinkBetween refuses a junction between the root and the folder');
      rm.unlinkOnly(path.join(moved, 'node_modules'));   // never leave a junction for Git's own remove
      runGit(['worktree', 'remove', moved], repo);
      fs.rmSync(aliasPath); fs.rmSync(viaLink);
      assert((await rm.removeRecordedAgent(deps(c))).ok === true, 'the other agent is still removable on its own record');
      // The real one still goes.
      const okRes = await rm.removeRecordedAgent(deps(a));
      assert(okRes.ok === true && !fs.existsSync(a.worktree) && fs.existsSync(sentinel), 'the real recorded agent is still removed afterwards');
    }

    // On Windows, a link at a path Git tracks is refused (security: "Remove leaves a link at a
    // tracked path to Git"). The main branch gets a tracked link; off Windows "win32" is passed in.
    {
      const target = path.join(top, 'tracked-target');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'keep.txt'), 'keep');
      const a = makeAgent();
      const at = path.join(a.worktree, 'linked');
      junction(target, at);
      // Off Windows Git tracks it as a link; on Windows (no core.symlinks) Git sees a changed or new
      // path, and either refusal must hold.
      runGit(['add', 'linked'], a.worktree);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'a tracked link'], a.worktree);
      const head = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
      const res = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head], platform: 'win32' }));
      assert(res.ok === false && /(a link or junction sits at a path Git tracks \(linked\))|uncommitted or untracked/.test(res.error),
        `a link at a tracked path is refused on Windows (got ${res.error})`);
      assert(fs.lstatSync(at).isSymbolicLink() && fs.lstatSync(path.join(a.worktree, 'node_modules')).isSymbolicLink()
        && fs.existsSync(path.join(target, 'keep.txt')), 'and no link is cut, and its target is untouched');
      // A junction Git reads through as a tracked folder (what Git for Windows does) is refused too.
      const b = makeAgent();
      fs.mkdirSync(path.join(b.worktree, 'pkg'));
      fs.writeFileSync(path.join(b.worktree, 'pkg', 'keep.txt'), 'keep');
      runGit(['add', 'pkg'], b.worktree);
      runGit(['-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'a tracked folder'], b.worktree);
      const bHead = runGit(['rev-parse', 'HEAD'], b.worktree).trim();
      fs.rmSync(path.join(b.worktree, 'pkg'), { recursive: true });
      const pkgTarget = path.join(top, 'pkg-target');
      fs.mkdirSync(pkgTarget);
      fs.writeFileSync(path.join(pkgTarget, 'keep.txt'), 'keep');
      junction(pkgTarget, path.join(b.worktree, 'pkg'));
      const dirRes = await rm.removeRecordedAgent(deps(b, { mergedHeads: [bHead], platform: 'win32' }));
      assert(dirRes.ok === false && /(sits at a path Git tracks \(pkg\))|uncommitted or untracked/.test(dirRes.error)
        && fs.lstatSync(path.join(b.worktree, 'pkg')).isSymbolicLink() && fs.existsSync(path.join(pkgTarget, 'keep.txt')),
        `a junction in place of a tracked folder is refused on Windows, nothing cut (got ${dirRes.error})`);
      if (process.platform !== 'win32') {
        const off = await rm.removeRecordedAgent(deps(a, { mergedHeads: [head] }));
        assert(off.ok === true && fs.existsSync(path.join(target, 'keep.txt')), 'off Windows Git removes a tracked link as a link');
      }
    }

    // Issue #818: a link is put back exactly as it was (same target, same kind), or named as not put back.
    {
      const d = path.join(top, 'putback');
      fs.mkdirSync(path.join(d, 'sub'), { recursive: true });
      const dirTarget = path.join(top, 'putback-dir');
      fs.mkdirSync(dirTarget); fs.writeFileSync(path.join(dirTarget, 'in.txt'), 'x');
      const fileTarget = path.join(top, 'putback-file.txt');
      fs.writeFileSync(fileTarget, 'y');
      const cut = (rel) => {
        const abs = path.join(d, ...rel.split('/'));
        const kind = rm.linkKind(abs);
        return { rel, kind, target: rm.unlinkOnly(abs) };
      };
      // The junction Mako's agents use (a plain directory symlink off Windows), with a full path.
      junction(dirTarget, path.join(d, 'abs-dir'));
      const items = [cut('abs-dir')];
      if (process.platform !== 'win32') {
        // Relative targets and a link to a file are put back exactly (off Windows the link type is
        // ignored, so this pins the read-back; the Windows type choice is the fake file system test below).
        fs.symlinkSync(path.relative(path.join(d, 'sub'), dirTarget), path.join(d, 'sub', 'rel-dir'));
        fs.symlinkSync(path.relative(path.join(d, 'sub'), fileTarget), path.join(d, 'sub', 'rel-file'));
        items.push(cut('sub/rel-dir'), cut('sub/rel-file'));
        const cwd = process.cwd();
        process.chdir(os.tmpdir());   // a working folder where the relative targets lead nowhere
        let notBack;
        try { notBack = rm.restoreLinks(d, items, { stuck: [] }); } finally { process.chdir(cwd); }
        assert(notBack.length === 0, `every link is put back (not back: ${notBack.join(', ')})`);
        assert(fs.readlinkSync(path.join(d, 'sub', 'rel-dir')) === items[1].target
          && fs.existsSync(path.join(d, 'sub', 'rel-dir', 'in.txt')), 'a relative folder link comes back with its own relative target');
        assert(fs.readlinkSync(path.join(d, 'sub', 'rel-file')) === items[2].target
          && fs.statSync(path.join(d, 'sub', 'rel-file')).isFile(), 'a link to a file comes back as a link to that file');
      } else {
        const notBack = rm.restoreLinks(d, items, { stuck: [] });
        assert(notBack.length === 0, `the junction is put back (not back: ${notBack.join(', ')})`);
      }
      assert(fs.lstatSync(path.join(d, 'abs-dir')).isSymbolicLink() && fs.existsSync(path.join(d, 'abs-dir', 'in.txt')),
        'the full-path folder link is a link to the same folder again');
      // A link whose recorded kind (a file) no longer matches what its target is (a folder) is not
      // put back as if it were the old link.
      rm.unlinkOnly(path.join(d, 'abs-dir'));   // the link only, never what it points at
      const late = { rel: 'abs-dir', target: items[0].target, kind: 'file' };
      const notBack = rm.restoreLinks(d, [late], { stuck: [] });
      assert(notBack.join() === 'abs-dir' && !fs.existsSync(path.join(d, 'abs-dir')),
        'a link that would lead to another kind of thing is unlinked again and named as not put back');
      if (process.platform === 'win32') {
        assert(rm.restoreLinks(d, [{ rel: 'never', target: dirTarget, kind: null }], { stuck: [] }).join() === 'never'
          && !fs.existsSync(path.join(d, 'never')), 'on Windows a link whose kind was never read is not guessed');
      } else {
        fs.symlinkSync(path.join(top, 'putback-gone'), path.join(d, 'dangling'));
        const dangling = cut('dangling');
        assert(dangling.kind === null && rm.restoreLinks(d, [dangling], { stuck: [] }).length === 0
          && fs.readlinkSync(path.join(d, 'dangling')) === dangling.target, 'off Windows a dangling link comes back as it was');
      }
    }
    // Which type each link comes back with on Windows, and how Windows targets are compared.
    {
      const w = path.win32;
      assert(rm.restoreType('C:\\main\\node_modules', 'dir', { pathImpl: w, platform: 'win32' }) === 'junction'
        && rm.restoreType('..\\main', 'dir', { pathImpl: w, platform: 'win32' }) === 'dir'
        && rm.restoreType('C:\\main\\x.txt', 'file', { pathImpl: w, platform: 'win32' }) === 'file'
        && rm.restoreType('C:\\main', null, { pathImpl: w, platform: 'win32' }) === null
        && rm.restoreType('D:\\data\\nm', 'other-drive', { pathImpl: w, platform: 'win32' }) === 'junction',
        'on Windows: a full-path folder link is a junction, a relative one a folder link, a file link a file link, an unknown kind none, a link to another drive a junction');
      assert(rm.sameTarget('C:\\Main\\node_modules\\', 'c:\\main\\node_modules', { pathImpl: w, platform: 'win32' })
        && !rm.sameTarget('C:\\other', 'C:\\main', { pathImpl: w, platform: 'win32' })
        && !rm.sameTarget('/a/B', '/a/b', { pathImpl: path.posix, platform: 'linux' }),
        'targets compare as Windows does on Windows, exactly elsewhere');
      const calls = [];
      const fakeFs = {
        symlinkSync: (t, p, type) => { calls.push(`symlink ${type}`); },
        lstatSync: () => ({ isSymbolicLink: () => true }),
        readlinkSync: () => 'D:\\elsewhere',
        statSync: () => ({ isDirectory: () => true }),
        unlinkSync: () => { calls.push('unlink'); },
      };
      const nb = rm.restoreLinks('C:\\wt', [{ rel: 'node_modules', target: 'C:\\main\\node_modules', kind: 'dir' }],
        { fsImpl: fakeFs, pathImpl: w, platform: 'win32', stuck: [] });
      assert(nb.join() === 'node_modules' && calls.join(',') === 'symlink junction,unlink',
        'a put-back link that reads back with another target is unlinked again and named');
      const fake = (over) => Object.assign({}, fakeFs, { readlinkSync: () => 'C:\\main\\node_modules' }, over);
      const one = [{ rel: 'node_modules', target: 'C:\\main\\node_modules', kind: 'dir' }];
      const opts = (f, stuck = []) => ({ fsImpl: f, pathImpl: w, platform: 'win32', stuck });
      calls.length = 0;
      assert(rm.restoreLinks('C:\\wt', one, opts(fake({ statSync: () => ({ isDirectory: () => false }) }))).join() === 'node_modules'
        && calls.join(',') === 'symlink junction,unlink', 'a put-back link that leads to a file where a folder was is unlinked again and named');
      const notLink = fake({ lstatSync: () => ({ isSymbolicLink: () => false }) });
      const notLinkStuck = [];
      assert(rm.restoreLinks('C:\\wt', one, opts(notLink, notLinkStuck)).length === 0 && notLinkStuck.length === 1
        && /not a link; what is there now is not a link Mako can unlink, so Mako left it alone/.test(notLinkStuck[0].why)
        && !/Not removed/.test(notLinkStuck[0].why), 'a put-back that does not read back as a link is reported for a check by hand, in plain words');
      let threw = '';
      try { rm.restoreLinks('C:\\wt', one, { fsImpl: fake({}), pathImpl: w, platform: 'win32' }); } catch (e) { threw = e.message; }
      assert(/needs a stuck list/.test(threw), 'restoreLinks refuses to run without a stuck list');
      const unc = Object.assign({}, fakeFs, { readlinkSync: () => '\\\\host\\share', statSync: () => { throw new Error('followed'); } });
      assert(rm.linkKind('C:\\wt\\x', { fsImpl: unc }) === null, 'a link to a network path is never followed to read its kind');
      const uncSlash = Object.assign({}, fakeFs, { readlinkSync: () => '//host/share', statSync: () => { throw new Error('followed'); } });
      assert(rm.linkKind('/wt/x', { fsImpl: uncSlash }) === null, 'nor one written with forward slashes');
      // Codex's P1 on 54174e2: a link that reaches a network path through another link, a linked
      // folder in its target, or another drive is never followed either. A fake Windows file system
      // where each path is a link, a folder or a file; every path Mako touches is recorded.
      {
        const touched = [];
        const winFs = (table) => ({
          lstatSync: (p) => {
            touched.push(p);
            const e = table[p.toLowerCase()];
            if (!e) throw Object.assign(new Error('no such path'), { code: 'ENOENT' });
            return { isSymbolicLink: () => e.link !== undefined, isDirectory: () => e.dir === true };
          },
          readlinkSync: (p) => table[p.toLowerCase()].link,
          statSync: () => { throw new Error('followed by the operating system'); },
        });
        const base = { 'c:\\wt': { dir: true }, 'c:\\main': { dir: true }, 'c:\\main\\nm': { dir: true }, 'c:\\main\\f.txt': {} };
        const kindOf = (extra) => { touched.length = 0; return rm.linkKind('C:\\wt\\x', { fsImpl: winFs(Object.assign({}, base, extra)), pathImpl: w }); };
        const neverLeft = () => touched.every((p) => /^c:\\/i.test(p));
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\wt\\y' }, 'c:\\wt\\y': { link: '\\\\host\\share' } }) === null && neverLeft(),
          'a link to a link to a network path is never followed');
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\wt\\y\\sub' }, 'c:\\wt\\y': { link: '\\\\?\\UNC\\host\\share' } }) === null && neverLeft(),
          'nor a link whose target passes through a linked folder that leads to a network path');
        assert(kindOf({ 'c:\\wt\\x': { link: 'Z:\\share' } }) === 'other-drive' && neverLeft(),
          'nor a link to another drive, which may be a mapped network drive: it reads as another drive, nothing on it touched');
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\wt\\y' }, 'c:\\wt\\y': { link: 'D:\\data\\nm' } }) === 'other-drive' && neverLeft(),
          'a chain of links that ends on another drive reads as another drive, without touching it');
        // Worker E's queue item 3 (Mako main, 2026-12-25): after a failed Remove, a link from C: to
        // a folder on D:, as on Blue's laptop, comes back as a junction, read back without following it.
        {
          const table = Object.assign({}, base);
          const made = [];
          const fsD = Object.assign(winFs(table), {
            symlinkSync: (t, p, type) => { made.push(type); table[p.toLowerCase()] = { link: t }; },
            unlinkSync: (p) => { made.push('unlink'); delete table[p.toLowerCase()]; },
          });
          touched.length = 0;
          const stuck = [];
          const notBack = rm.restoreLinks('C:\\wt', [{ rel: 'x', target: 'D:\\data\\nm', kind: 'other-drive' }],
            { fsImpl: fsD, pathImpl: w, platform: 'win32', stuck });
          assert(notBack.length === 0 && stuck.length === 0 && made.join() === 'junction'
            && table['c:\\wt\\x'].link === 'D:\\data\\nm' && neverLeft(),
            `a link to a folder on another drive is put back as a junction to it, and nothing on D: is read (made: ${made.join()}; touched: ${touched.join(' ')})`);
          delete table['c:\\wt\\x'];
          made.length = 0;
          const swapped = Object.assign({}, fsD, { readlinkSync: (p) => (p.toLowerCase() === 'c:\\wt\\x' ? 'C:\\main\\nm' : table[p.toLowerCase()].link) });
          assert(rm.restoreLinks('C:\\wt', [{ rel: 'x', target: 'D:\\data\\nm', kind: 'other-drive' }],
            { fsImpl: swapped, pathImpl: w, platform: 'win32', stuck: [] }).join() === 'x' && made.join() === 'junction,unlink',
            'one that reads back with another target is still unlinked again and named');
        }
        assert(kindOf({ 'c:\\wt\\x': { link: '\\\\?\\D:\\data' } }) === null && neverLeft(),
          'a device path to another drive is still never followed and has an unknown kind');
        assert(kindOf({ 'c:\\wt\\x': { link: 'y' }, 'c:\\wt\\y': { link: 'x' } }) === null, 'a loop of links gives an unknown kind, not a hang');
        assert(kindOf({ 'c:\\wt\\x': { link: '..\\main\\nm' } }) === 'dir', 'a relative link to a local folder reads as a folder');
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\wt\\y' }, 'c:\\wt\\y': { link: 'c:\\MAIN\\f.txt' } }) === 'file', 'a chain of local links to a file reads as a file');
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\main\\gone' } }) === null, 'a dangling link gives an unknown kind');
        assert(kindOf({ 'c:\\wt\\x': { link: 'C:\\main\\f.txt\\deeper' } }) === null, 'a target that runs through a file gives an unknown kind');
      }
      const stuck = [];
      const cannotCut = fake({
        statSync: () => ({ isDirectory: () => false }),
        unlinkSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); },
        rmdirSync: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); },
      });
      const out = rm.restoreLinks('C:\\wt', one, opts(cannotCut, stuck));
      assert(out.length === 0 && stuck.length === 1 && stuck[0].rel === 'node_modules' && /other kind; unlinking it again failed: EBUSY/.test(stuck[0].why),
        'a wrong link that cannot be unlinked again is reported as stuck, with why, never as unlinked');
      assert(rm.sameTarget('..\\main\\x', '../main/x', { pathImpl: w, platform: 'win32' })
        && !rm.sameTarget('..\\main', 'C:\\main', { pathImpl: w, platform: 'win32' }), 'on Windows relative targets compare with either slash');
    }

    // The walk stops at its limit.
    {
      const d = path.join(top, 'walk');
      fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'a'), ''); fs.writeFileSync(path.join(d, 'b'), '');
      let msg = '';
      try { await rm.findLinks(d, { maxEntries: 1 }); } catch (e) { msg = e.message; }
      assert(/more than 1 files and folders/.test(msg), 'findLinks refuses past its entry limit');
    }

    // The old path (agents made before S73, in a sibling folder <repo>-<task>): the new path's
    // refusals run before scripts/remove-agent.ps1 (checkOldAgentFolder).
    {
      let t = 0;
      const makeOld = () => {
        t += 1;
        const task = `old-task-${t}`;
        const dir = path.join(top, `repo-${task}`);
        runGit(['worktree', 'add', '-q', '-b', `agent/${task}`, dir, 'origin/main'], repo);
        return { task, dir: realpath(dir) };
      };
      const oldDeps = (task, over = {}) => Object.assign({ repoDir: repo, task, git, listWorktrees, folderKey, realpath, paneInFolder: () => false }, over);
      const statusIgnored = (dir) => runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=all'], dir)
        .split('\0').filter((e) => e.startsWith('!! ')).map((e) => e.slice(3));

      const clean = makeOld();
      junction(mainCopy, path.join(clean.dir, 'node_modules'));
      fs.writeFileSync(path.join(clean.dir, 'debug.log'), 'log');
      let r = await rm.checkOldAgentFolder(oldDeps(clean.task));
      assert(r.ok === true && r.worktree === clean.dir, 'old path: a clean sibling worktree with a node_modules link and a log passes');
      assert(r.ok && r.ignoredDigest === rm.ignoredDigest(statusIgnored(clean.dir)) && /^[0-9a-f]{64}$/.test(r.ignoredDigest),
        'old path: the digest is the SHA-256 of the ignored paths Git names, in its order');
      assert(rm.ignoredDigest([]) === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'ignoredDigest of no paths is the SHA-256 of the empty text (the script hashes the same)');
      // The same constants scripts/agent-worktrees.Tests.ps1 pins, so both languages are held to one join.
      assert(rm.ignoredDigest(['node_modules/']) === 'f1a9a09b226cf8e98a4286200c5d9ebd5c28924707ac3317947f8ecf06ab167b'
        && rm.ignoredDigest(['node_modules/', '.env']) === '89cf264e02627eee9aac1991bb6a4faaeea5fcefd8e3bac9e649c97172661ffd',
        'ignoredDigest pins the paths joined by "\\n" (the constants the Pester cases use)');
      assert(r.ok && r.ignoredCount === statusIgnored(clean.dir).length, 'old path: the count of ignored paths Mako saw goes with the digest');
      fs.writeFileSync(path.join(clean.dir, '.env'), 'x');
      assert(rm.ignoredDigest(statusIgnored(clean.dir)) !== r.ignoredDigest, 'old path: an ignored file saved after the check changes the digest the script compares');
      fs.rmSync(path.join(clean.dir, '.env'));

      const env = makeOld();
      fs.writeFileSync(path.join(env.dir, '.env'), 'SECRET=1');
      r = await rm.checkOldAgentFolder(oldDeps(env.task));
      assert(!r.ok && /files Git ignores that Remove would delete: \.env/.test(r.error) && fs.existsSync(path.join(env.dir, '.env')),
        'old path: an ignored .env is refused by name and kept');

      const out = makeOld();
      fs.mkdirSync(path.join(out.dir, 'out')); fs.writeFileSync(path.join(out.dir, 'out', 'report.txt'), 'r');
      fs.mkdirSync(path.join(out.dir, 'media')); fs.writeFileSync(path.join(out.dir, 'media', 'clip.mp4'), 'v');
      r = await rm.checkOldAgentFolder(oldDeps(out.task));
      assert(!r.ok && /files Git ignores that Remove would delete: .*out\//.test(r.error) && /media\//.test(r.error), 'old path: ignored out/ and media/ are refused by name');

      const pane = makeOld();
      let asked = null;
      r = await rm.checkOldAgentFolder(oldDeps(pane.task, { paneInFolder: (w) => { asked = w; return true; } }));
      assert(!r.ok && /Close its pane first/.test(r.error) && asked === pane.dir, 'old path: an open Mako pane in the folder is refused with "Close its pane first"');
      r = await rm.checkOldAgentFolder(oldDeps(pane.task, { paneInFolder: undefined }));
      assert(!r.ok && /could not check whether a pane is open/.test(r.error), 'old path: no pane check given refuses');

      const locked = makeOld();
      runGit(['worktree', 'lock', '--reason', 'test', locked.dir], repo);
      r = await rm.checkOldAgentFolder(oldDeps(locked.task));
      assert(!r.ok && /Git has locked this worktree/.test(r.error), 'old path: a locked worktree is refused');
      runGit(['worktree', 'unlock', locked.dir], repo);

      const hidden = makeOld();
      runGit(['update-index', '--skip-worktree', '.gitignore'], hidden.dir);
      r = await rm.checkOldAgentFolder(oldDeps(hidden.task));
      assert(!r.ok && /look away from these tracked files/.test(r.error), 'old path: a skip-worktree file is refused');

      r = await rm.checkOldAgentFolder(oldDeps('no-such-task'));
      assert(!r.ok && /no worktree found/.test(r.error), 'old path: a missing folder is refused');
      const plain = path.join(top, 'repo-plain-folder');
      fs.mkdirSync(plain);
      r = await rm.checkOldAgentFolder(oldDeps('plain-folder'));
      assert(!r.ok && /is not a worktree of this repository/.test(r.error), 'old path: a sibling folder Git does not list is refused');
      const linked = path.join(top, 'repo-linked-task');
      junction(clean.dir, linked);
      r = await rm.checkOldAgentFolder(oldDeps('linked-task'));
      assert(!r.ok && /is itself a link or junction/.test(r.error), 'old path: a sibling that is a link is refused, never followed');
      fs.unlinkSync(linked);
      for (const bad of ['..', '../x', 'a/b', '']) {
        r = await rm.checkOldAgentFolder(oldDeps(bad));
        assert(!r.ok && /task name is not one Mako removes/.test(r.error), `old path: task name ${JSON.stringify(bad)} is refused`);
      }
      // No other program holds the folder (Windows), as the new path checks (worker E's queue, 2026-12-24).
      {
        const held = makeOld();
        const moves = [];
        const busy = Object.assign({}, fs, {
          lstatSync: (p) => (p === `${held.dir}.mako-remove-check` ? (() => { const e = new Error('no'); e.code = 'ENOENT'; throw e; })() : fs.lstatSync(p)),
          renameSync: (f, t2) => { moves.push([f, t2]); const e = new Error('busy'); e.code = 'EBUSY'; throw e; },
        });
        r = await rm.checkOldAgentFolder(oldDeps(held.task, { fsImpl: busy, platform: 'win32', heldOptions: { retryMs: 0, sleep: async () => {} } }));
        assert(!r.ok && /another program has the folder or a file in it open \(Windows said EBUSY\)/.test(r.error) && moves.length >= 1 && moves[0][0] === held.dir,
          'old path: on Windows, a folder another program holds is refused, as on the new path');
        assert(fs.existsSync(held.dir), 'old path: a held folder is kept');
        const free = Object.assign({}, fs, {
          lstatSync: (p) => (p === `${held.dir}.mako-remove-check` ? (() => { const e = new Error('no'); e.code = 'ENOENT'; throw e; })() : fs.lstatSync(p)),
          renameSync: (f, t2) => moves.push(['ok', f, t2]),
        });
        moves.length = 0;
        r = await rm.checkOldAgentFolder(oldDeps(held.task, { fsImpl: free, platform: 'win32' }));
        assert(r.ok === true && moves.length === 2 && moves[0][1] === held.dir && moves[1][2] === held.dir,
          'old path: on Windows, a folder no program holds is renamed aside and named back, then passes');
        moves.length = 0;
        let pane2 = 0;
        r = await rm.checkOldAgentFolder(oldDeps(held.task, { fsImpl: busy, platform: 'win32', paneInFolder: () => { pane2 += 1; return true; } }));
        assert(!r.ok && /Close its pane first/.test(r.error) && moves.length === 0 && pane2 === 1,
          'old path: an open pane is refused before the folder is ever renamed');
        moves.length = 0;
        r = await rm.checkOldAgentFolder(oldDeps(held.task, { fsImpl: busy, platform: 'linux' }));
        assert(r.ok === true && moves.length === 0, 'old path: off Windows nothing is renamed');
      }
      assert(fs.existsSync(path.join(mainCopy, 'keep-me.txt')), 'old path: the check never touches what a link points at');
    }

    // Pure helpers.
    assert(rm.isStrictlyInside(root, path.join(root, 'a')) && !rm.isStrictlyInside(root, root)
      && !rm.isStrictlyInside(root, path.join(top, 'worktrees-evil', 'a')), 'isStrictlyInside: strict, and a sibling with the same prefix is outside');
    {
      const calls = [];
      const fakeFs = {
        lstatSync: () => ({ isSymbolicLink: () => true }),
        unlinkSync: () => { calls.push('unlink'); throw Object.assign(new Error('perm'), { code: 'EPERM' }); },
        rmdirSync: () => { calls.push('rmdir'); },
      };
      rm.unlinkOnly('C:\\x\\node_modules', { fsImpl: fakeFs, platform: 'win32' });
      assert(calls.join(',') === 'unlink,rmdir', 'on Windows a junction unlink refused with EPERM falls back to rmdir of the link only (never a recursive remove)');
    }
  } catch (e) {
    process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
    failed++;
  } finally {
    try { fs.rmSync(top, { recursive: true, force: true }); } catch { /* best effort */ }
    process.stdout.write(`\nagent-remove: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  }
})();
