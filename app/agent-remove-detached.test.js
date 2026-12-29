'use strict';
// Run: node app/agent-remove-detached.test.js
// Issue #817, item 5: Remove keeps the commits an agent left on no branch. Real Git repositories in a
// temp folder, through both of Remove's own paths.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const rm = require('./agent-remove');
const { keepDetachedCommits, KEPT_PREFIX, MAX_KEPT } = require('./agent-remove-detached');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const runGit = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let failOn = null;
const refWrites = [];
let failAfter = 0;   // this many calls with failOn still work
const git = async (args, cwd, env) => {
  if (args.includes('update-ref')) refWrites.push(args);
  if (failOn && args.includes(failOn) && failAfter-- <= 0) throw Object.assign(new Error('Command failed'), { code: 128, stderrExcerpt: `fatal: planted ${failOn} failure` });
  try { return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { throw Object.assign(new Error(`Command failed: git ${args.join(' ')}`), { code: e.status, stderrExcerpt: String(e.stderr || '').slice(0, 2000) }); }
};
const realpath = (p) => fs.realpathSync.native(p);
const folderKey = (p) => require('./agent-storage').folderKey(p, { realpath });
const listWorktrees = (repo) => runGit(['worktree', 'list', '--porcelain'], repo)
  .split('\n').filter((l) => l.startsWith('worktree ')).map((l) => ({ path: l.slice(9) }));

const top = realpath(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-remove-detached-')));
const origin = path.join(top, 'origin.git');
const repo = path.join(top, 'repo');
const root = path.join(top, 'worktrees');

let n = 0;
function makeAgent() {
  const id = `agent${'abcdefghijkl'[n++]}xy`;
  const worktree = path.join(root, 'repo-12345678', id);
  runGit(['worktree', 'add', '-q', '-b', `agent/${id}`, worktree, 'origin/main'], repo);
  return { id, worktree: realpath(worktree), repo, branch: `agent/${id}` };
}
function commit(dir, name) {
  fs.writeFileSync(path.join(dir, `${name}.txt`), name);
  runGit(['add', '.'], dir);
  runGit(['commit', '-q', '-m', name], dir);
  return runGit(['rev-parse', 'HEAD'], dir).trim();
}
// One commit on no branch, then back to the agent's branch.
function leaveBehind(a, name) {
  runGit(['checkout', '-q', '--detach'], a.worktree);
  const sha = commit(a.worktree, name);
  runGit(['checkout', '-q', a.branch], a.worktree);
  return sha;
}
const notes = new Set();
const inProgress = { has: (k) => notes.has(k), mark: (k) => { notes.add(k); }, clear: (k) => { notes.delete(k); } };
let said = [];
const deps = (a, over = {}) => Object.assign({
  id: a.id, repoDir: repo, records: [a], root, git, listWorktrees, mergedHeads: [], folderKey, realpath,
  paneInFolder: () => false, inProgress, onKept: (t) => said.push(t),
}, over);
const keptRefs = () => runGit(['for-each-ref', '--format=%(refname) %(objectname)', KEPT_PREFIX], repo).split(/\r?\n/).filter(Boolean);
const reset = () => { said = []; for (const l of keptRefs()) runGit(['update-ref', '-d', l.split(' ')[0]], repo); };

(async () => {
  try {
    runGit(['init', '-q', '--bare', origin], top);
    runGit(['init', '-q', '-b', 'main', repo], top);
    runGit(['config', 'user.email', 'test@invalid'], repo);
    runGit(['config', 'user.name', 'test'], repo);
    runGit(['config', 'commit.gpgsign', 'false'], repo);
    runGit(['config', 'gpg.format', 'openpgp'], repo);
    commit(repo, 'init');
    runGit(['remote', 'add', 'origin', origin], repo);
    runGit(['push', '-q', '-u', 'origin', 'main'], repo);
    runGit(['remote', 'set-head', 'origin', 'main'], repo);
    fs.mkdirSync(path.join(root, 'repo-12345678'), { recursive: true });

    // The fault: the commit was gone for good after Remove and Git's own clean-up.
    {
      const a = makeAgent();
      const sha = leaveBehind(a, 'left-behind');
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && !fs.existsSync(a.worktree), `an agent that left a commit on no branch is still removed (got ${JSON.stringify(res)})`);
      runGit(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all'], repo);
      runGit(['gc', '-q', '--prune=now'], repo);
      let text = '';
      try { text = runGit(['show', `${sha}:left-behind.txt`], repo); } catch { text = ''; }
      assert(text === 'left-behind', 'its commit, and the file in it, are still there after Git cleans up');
      assert(keptRefs().join() === `${KEPT_PREFIX}${sha} ${sha}`, `one ref keeps it (got ${keptRefs().join()})`);
      // The hardening turns off the hooks the folder's own config names, so the one write must run there.
      assert(refWrites.length === 1 && refWrites[0][refWrites[0].indexOf('-C') + 1] === a.worktree, 'the mark is written from the agent\'s folder, whose config Mako hardened');
      assert(!runGit(['branch', '-a'], repo).includes(sha), 'no branch list shows it');
      assert(said.length === 1 && said[0].includes('kept 1 commit') && said[0].includes(sha) && said[0].includes('git branch <name> <commit>'),
        `Logs get one line with the commit and how to get it back (got ${JSON.stringify(said)})`);
      reset();
    }

    // Nothing is kept when nothing would be lost.
    {
      const a = makeAgent();
      runGit(['checkout', '-q', '--detach'], a.worktree);
      runGit(['checkout', '-q', a.branch], a.worktree);
      runGit(['checkout', '-q', '--detach'], a.worktree);
      commit(a.worktree, 'made-a-branch');
      runGit(['checkout', '-q', '-b', 'saved-by-the-agent'], a.worktree);
      runGit(['checkout', '-q', a.branch], a.worktree);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && keptRefs().length === 0 && said.length === 0,
        `a look around on no branch, and a commit the agent put on a branch, keep nothing and say nothing (got ${JSON.stringify([res, keptRefs(), said])})`);
      reset();
    }

    // Several, one of them held only by a ref Git deletes with the folder.
    {
      const a = makeAgent();
      const one = leaveBehind(a, 'one');
      const two = leaveBehind(a, 'two');
      runGit(['update-ref', 'refs/worktree/mine', two], a.worktree);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && keptRefs().length === 2 && [one, two].every((s) => keptRefs().includes(`${KEPT_PREFIX}${s} ${s}`)),
        `each one is kept, also one that only the folder's own ref held (got ${keptRefs().join()})`);
      assert(said.length === 1 && said[0].includes('kept 2 commits'), 'and Logs count them');
      reset();
    }

    // Git can't write the ref: nothing is removed. A second click, once it can, removes.
    {
      const a = makeAgent();
      const sha = leaveBehind(a, 'cannot-keep');
      failOn = 'update-ref';
      const res = await rm.removeRecordedAgent(deps(a));
      failOn = null;
      assert(res.ok === false && /could not keep, commits this agent left on no branch/.test(res.error) && /planted update-ref failure/.test(res.error)
        && fs.existsSync(a.worktree) && notes.size === 0, `a commit that can't be kept stops Remove, with Git's words (got ${JSON.stringify(res)})`);
      failOn = '--walk-reflogs';
      const unread = await rm.removeRecordedAgent(deps(a));
      failOn = null;
      assert(unread.ok === false && fs.existsSync(a.worktree), 'and so does a HEAD log Git can\'t read');
      const again = await rm.removeRecordedAgent(deps(a));
      assert(again.ok === true && keptRefs().join().includes(sha), 'the next Remove keeps it and goes on');
      reset();
    }

    // The second of two marks fails: the first is still named, and the next click names the second.
    {
      const a = makeAgent();
      const ids = [leaveBehind(a, 'first'), leaveBehind(a, 'second')];
      failOn = 'update-ref'; failAfter = 1;
      const res = await rm.removeRecordedAgent(deps(a));
      failOn = null; failAfter = 0;
      assert(res.ok === false && fs.existsSync(a.worktree) && said.length === 1 && said[0].includes('kept 1 commit'), 'a failure part way stops Remove and still names what was kept');
      const again = await rm.removeRecordedAgent(deps(a));
      assert(again.ok === true && ids.every((s) => said.join().includes(s)), 'after the next Remove every commit has been named');
      reset();
    }

    // Logs name every id, however many.
    {
      const a = makeAgent();
      const ids = ['w', 'x', 'y', 'z'].map((name) => leaveBehind(a, name));
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && said.length === 1 && ids.every((s) => said[0].includes(s)), 'four commits: all four ids are in the line');
      reset();
    }

    // Another agent's folder on the same commit, on no branch, doesn't count as holding it.
    {
      const a = makeAgent();
      const b = makeAgent();
      const sha = leaveBehind(a, 'shared');
      runGit(['checkout', '-q', sha], b.worktree);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && keptRefs().join().includes(sha), 'a commit only another folder\'s HEAD is on is kept');
      reset();
    }

    // A symbolic ref planted at the mark's name is replaced, never written through.
    {
      const a = makeAgent();
      const sha = leaveBehind(a, 'planted-ref');
      runGit(['branch', 'victim', 'main'], repo);
      const before = runGit(['rev-parse', 'victim'], repo);
      runGit(['symbolic-ref', `${KEPT_PREFIX}${sha}`, 'refs/heads/victim'], repo);
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && runGit(['rev-parse', 'victim'], repo) === before && keptRefs().join() === `${KEPT_PREFIX}${sha} ${sha}`,
        `the branch it pointed at doesn't move (got ${keptRefs().join()})`);
      reset();
    }

    // The folder's config can't make Git run a program while Mako reads the log.
    {
      const a = makeAgent();
      const sha = leaveBehind(a, 'signed');
      const ran = path.join(top, 'program-ran');
      const program = path.join(top, 'gpg-planted.sh');
      fs.writeFileSync(program, `#!/bin/sh\ntouch "${ran.replace(/\\/g, '/')}"\n`, { mode: 0o755 });
      const body = runGit(['cat-file', 'commit', sha], a.worktree).replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n planted\n -----END PGP SIGNATURE-----\n\n');
      const file = path.join(top, 'signed-commit');
      fs.writeFileSync(file, body);
      const signed = runGit(['hash-object', '-t', 'commit', '-w', file], a.worktree).trim();
      runGit(['checkout', '-q', signed], a.worktree);
      runGit(['checkout', '-q', a.branch], a.worktree);
      runGit(['config', 'log.showSignature', 'true'], a.worktree);
      runGit(['config', 'gpg.program', program.replace(/\\/g, '/')], a.worktree);
      runGit(['log', '--walk-reflogs', '--format=%gs', 'HEAD', '--'], a.worktree);
      assert(fs.existsSync(ran), 'a plain git log there does run the planted program (so the next check proves something)');
      fs.rmSync(ran, { force: true });
      const res = await rm.removeRecordedAgent(deps(a));
      runGit(['config', '--unset', 'log.showSignature'], repo);
      runGit(['config', '--unset', 'gpg.program'], repo);
      assert(res.ok === true && !fs.existsSync(ran) && keptRefs().join().includes(signed), `Remove keeps the commit and never runs it (got ${JSON.stringify(res)})`);
      reset();
    }

    // No HEAD log, and a commit Git has already cleaned up, never stop Remove.
    {
      const a = makeAgent();
      fs.rmSync(path.resolve(a.worktree, runGit(['rev-parse', '--git-path', 'logs/HEAD'], a.worktree).trim()));
      const res = await rm.removeRecordedAgent(deps(a));
      assert(res.ok === true && keptRefs().length === 0, `no HEAD log: removed as before (got ${JSON.stringify(res)})`);
      const b = makeAgent();
      const log = path.resolve(b.worktree, runGit(['rev-parse', '--git-path', 'logs/HEAD'], b.worktree).trim());
      const head = runGit(['rev-parse', 'HEAD'], b.worktree).trim();
      fs.appendFileSync(log, `${head} ${head} test <test@invalid> 1700000000 +0000\tcheckout: moving from ${'1'.repeat(40)} to ${b.branch}\n`);
      const gone = await rm.removeRecordedAgent(deps(b));
      assert(gone.ok === true && keptRefs().length === 0, `a commit that no longer exists: removed as before (got ${JSON.stringify(gone)})`);
    }

    // The old path (an agent folder beside the repository) keeps them too.
    {
      const task = 'old-task';
      const dir = path.join(top, `repo-${task}`);
      runGit(['worktree', 'add', '-q', '-b', `agent/${task}`, dir, 'origin/main'], repo);
      const sha = leaveBehind({ worktree: dir, branch: `agent/${task}` }, 'old-left-behind');
      const oldDeps = { repoDir: repo, task, git, listWorktrees, folderKey, realpath, paneInFolder: () => false, onKept: (t) => said.push(t) };
      failOn = 'update-ref';
      const no = await rm.checkOldAgentFolder(oldDeps);
      failOn = null;
      assert(no.ok === false && /could not keep, commits/.test(no.error), 'old path: a mark that can\'t be written refuses, so the script never starts');
      const res = await rm.checkOldAgentFolder(oldDeps);
      assert(res.ok === true && keptRefs().join() === `${KEPT_PREFIX}${sha} ${sha}` && said.length === 1, `old path: the commit is kept before the script runs (got ${JSON.stringify(res)})`);
      reset();
    }

    // Many: the ids are asked in groups, so a Windows command line never gets too long.
    {
      const ids = Array.from({ length: 450 }, (_, i) => i.toString(16).padStart(40, '0'));
      const asked = [];
      const written = [];
      const kept = await keepDetachedCommits(
        async (args) => {
          if (args[0] === 'update-ref') { written.push(args[2]); return ''; }
          return ids.map((s) => `checkout: moving from ${s} to main`).join('\r\n');
        },
        async (args) => {
          const some = args.filter((x) => /^[0-9a-f]{40}$/.test(x));
          asked.push(some.length);
          return some.join('\n');
        });
      assert(asked.join() === '200,200,50' && kept.length === 450 && new Set(written).size === 450, `450 commits are asked in groups of 200 and all kept (got ${asked.join()})`);
    }

    {
      const ids = Array.from({ length: MAX_KEPT + 1 }, (_, i) => i.toString(16).padStart(40, '0'));
      let wrote = 0;
      let error = null;
      try {
        await keepDetachedCommits(async (args) => { if (args[0] === 'update-ref') wrote += 1; return ids.map((s) => `checkout: moving from ${s} to main`).join('\n'); },
          async (args) => args.join('\n'));
      } catch (e) { error = e; }
      assert(error && /1001 of them, more than the 1000/.test(error.message) && wrote === 0, 'more than the limit: it stops before the first mark');
    }

    // Main sends the line to Logs on both paths.
    {
      const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
      assert((main.match(/onKept: \(text\) => tlog\(`remove-agent: \$\{text\}`\),/g) || []).length === 2, 'main.js logs what was kept, on both Remove paths');
    }
  } catch (e) {
    process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
    failed++;
  } finally {
    try { fs.rmSync(top, { recursive: true, force: true }); } catch { /* best effort */ }
    process.stdout.write(`\nagent-remove-detached: ${passed} passed, ${failed} failed\n`);
    process.exit(failed ? 1 : 0);
  }
})();
