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
  const id = `agent${'abcdefghijklmnop'[n]}xy`.slice(0, 8);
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
function deps(record, over = {}) {
  return Object.assign({
    id: record.id, repoDir: repo, records: [record], root, git, listWorktrees, mergedHeads: [], folderKey, realpath,
  }, over);
}

(async () => {
  try {
    runGit(['init', '-q', '--bare', origin], top);
    runGit(['init', '-q', '-b', 'main', repo], top);
    runGit(['config', 'user.email', 'test@invalid'], repo);
    runGit(['config', 'user.name', 'test'], repo);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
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
      const head = runGit(['rev-parse', 'HEAD'], a.worktree).trim();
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
      const statusCall = gitCalls.find((c) => c.args.includes('status'));
      assert(statusCall && statusCall.args.includes('--ignore-submodules=all'), 'every status call ignores submodules');
    }

    // Git's own words reach the refusal, and links already unlinked are named.
    {
      const a = makeAgent();
      const failing = async (args, cwd, env) => {
        if (args.includes('worktree') && args.includes('remove')) {
          throw Object.assign(new Error('Command failed: git worktree remove'), { code: 128, stderrExcerpt: "fatal: cannot remove: Permission denied\n" });
        }
        return git(args, cwd, env);
      };
      const res = await rm.removeRecordedAgent(deps(a, { git: failing }));
      assert(res.ok === false && /Git said: fatal: cannot remove: Permission denied/.test(res.error), `Git's reason is shown (got ${res.error})`);
      assert(/already unlinked these links[^:]*: node_modules\./.test(res.error), 'and the refusal says the node_modules link was already unlinked');
      assert(fs.existsSync(a.worktree) && fs.existsSync(sentinel), 'the folder and the junction target are kept');
      runGit(['worktree', 'remove', a.worktree], repo);   // its junction was already unlinked by Mako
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

    // The walk stops at its limit.
    {
      const d = path.join(top, 'walk');
      fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'a'), ''); fs.writeFileSync(path.join(d, 'b'), '');
      let msg = '';
      try { await rm.findLinks(d, { maxEntries: 1 }); } catch (e) { msg = e.message; }
      assert(/more than 1 files and folders/.test(msg), 'findLinks refuses past its entry limit');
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
