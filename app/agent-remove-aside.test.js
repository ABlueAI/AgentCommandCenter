'use strict';
// Run: node app/agent-remove-aside.test.js
// Issue #817, item 1: on Windows, Remove renames an agent's folder aside for a moment to see whether a
// program holds it. If it can't be named back (or Mako closes in that moment), the work sits under the
// other name. Remove must keep trying, and the next Remove must name it back first: it never says the
// folder is gone, and never tells Blue to run "git worktree prune", which would cut the folder off from Git.
// Real folders and a real Git repository; `platform: 'win32'` runs the Windows branch on any machine.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const rm = require('./agent-remove');
const { ASIDE_SUFFIX, takeBackAside } = require('./agent-remove-aside');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const err = (code) => Object.assign(new Error(code), { code });
const runGit = (args, cwd, env) => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const git = async (args, cwd, env) => {
  try { return runGit(args, cwd, env); }
  catch (e) { throw Object.assign(new Error(`Command failed: git ${args.join(' ')}`), { code: e.status, stderrExcerpt: String(e.stderr || '').slice(0, 2000) }); }
};
const realpath = (p) => fs.realpathSync.native(p);
const folderKey = (p) => require('./agent-storage').folderKey(p, { realpath });
// As main's listGitWorktrees: a folder Git finds missing is left out.
const listWorktrees = (repo) => runGit(['worktree', 'list', '--porcelain', '-z'], repo).split('\0\0').map((r) => r.split('\0'))
  .filter((f) => f[0].startsWith('worktree ') && !f.some((x) => x.startsWith('prunable'))).map((f) => ({ path: path.normalize(f[0].slice(9)) }));
const failure = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const top = realpath(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-remove-aside-')));
const repo = path.join(top, 'repo');
const root = path.join(top, 'worktrees');
const quick = { retryMs: 40, stepMs: 5 };   // for a rename that never works: it must run out of time
const patient = { stepMs: 5 };             // else the usual two seconds, so a slow PC can't fail a test

function makeAgent(id) {
  const worktree = path.join(root, 'repo-12345678', id);
  runGit(['worktree', 'add', '-q', '-b', `agent/${id}`, worktree, 'origin/main'], repo);
  return { id, repo, worktree: realpath(worktree), branch: `agent/${id}` };
}
const notes = new Set();
const inProgress = { has: (k) => notes.has(k), mark: (k) => { notes.add(k); }, clear: (k) => { notes.delete(k); } };
const remove = (a, over = {}) => rm.removeRecordedAgent(Object.assign({
  id: a.id, repoDir: repo, records: [a], root, git, listWorktrees, mergedHeads: [], folderKey, realpath,
  paneInFolder: () => false, inProgress, platform: 'win32', heldOptions: patient,
}, over));
// The file system, with the rename from the aside name failing for its first `times` tries.
function stuckBack(times, code = 'EBUSY') {
  let left = times;
  const seen = { tries: 0 };
  const fsImpl = Object.assign({}, fs, {
    renameSync: (from, to) => {
      if (String(from).endsWith(ASIDE_SUFFIX)) { seen.tries += 1; if (left > 0) { left -= 1; throw err(code); } }
      fs.renameSync(from, to);
    },
  });
  return { fsImpl, seen };
}

(async () => {
  try {
    runGit(['init', '-q', '-b', 'main', repo], top);
    runGit(['config', 'user.name', 'test'], repo);
    runGit(['config', 'user.email', 'test@invalid'], repo);
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    runGit(['add', '.'], repo);
    runGit(['commit', '-q', '-m', 'first'], repo);
    runGit(['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo);
    runGit(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo);

    // 1. Naming back is tried again, as naming aside is.
    {
      const a = makeAgent('brieflya');
      const { fsImpl, seen } = stuckBack(3);
      const res = await remove(a, { fsImpl });
      assert(res.ok === true && seen.tries === 4, `a folder a program held for a moment is named back and removed (got ${res.error || 'ok'}; ${seen.tries} tries)`);
      assert(!fs.existsSync(a.worktree) && !fs.existsSync(a.worktree + ASIDE_SUFFIX), 'and nothing is left under either name');
    }

    // 2. It can't be named back at all: the refusal says where the work is; the next Remove brings it back.
    {
      const a = makeAgent('stuckaaa');
      fs.writeFileSync(path.join(a.worktree, 'work.txt'), 'not saved in Git yet\n');
      let msg = await failure(() => rm.checkNotHeld(a.worktree, { fsImpl: stuckBack(Infinity).fsImpl, platform: 'win32', ...quick }));
      const aside = a.worktree + ASIDE_SUFFIX;
      assert(!!msg && msg.includes(aside) && /press Remove again/.test(msg) && /Nothing in it is lost/.test(msg), `the refusal names the folder's place and the way out (got ${msg})`);
      assert(fs.existsSync(path.join(aside, 'work.txt')) && !fs.existsSync(a.worktree), 'the work is under the other name');

      // Still held on the next click: the same truth, never "no longer exists" or "git worktree prune".
      msg = (await remove(a, { fsImpl: stuckBack(Infinity).fsImpl, heldOptions: quick })).error;
      assert(msg.includes(aside) && /EBUSY/.test(msg) && !/no longer exists/.test(msg) && /Don't run "git worktree prune"/.test(msg), `a second Remove that can't name it back says the same (got ${msg})`);
      assert(fs.existsSync(path.join(aside, 'work.txt')), 'and the work is still there');

      const res = await remove(a);
      assert(res.ok === false && /1 uncommitted or untracked file/.test(res.error), `once it is free, the next Remove names it back and every check runs on it (got ${res.error})`);
      assert(fs.readFileSync(path.join(a.worktree, 'work.txt'), 'utf8') === 'not saved in Git yet\n' && !fs.existsSync(aside), 'the folder is back under its own name, with the work in it');
      assert(runGit(['status', '--porcelain'], a.worktree).trim() === '?? work.txt', 'and Git works in it');
      fs.unlinkSync(path.join(a.worktree, 'work.txt'));
      assert((await remove(a)).ok === true, 'with the work saved elsewhere it is removed');
    }

    // 3. Mako closed between the two renames: a clean folder left aside is named back and removed in one click.
    {
      const a = makeAgent('closedaa');
      fs.renameSync(a.worktree, a.worktree + ASIDE_SUFFIX);
      const res = await remove(a);
      assert(res.ok === true && !fs.existsSync(a.worktree) && !fs.existsSync(a.worktree + ASIDE_SUFFIX), `a clean folder left aside is removed in one click (got ${res.error || 'ok'})`);
      assert(!runGit(['worktree', 'list', '--porcelain'], repo).includes(a.id), 'and Git no longer lists it');
    }

    // 4. The same with an earlier remove's note still there: not called half deleted.
    {
      const a = makeAgent('notedaaa');
      fs.renameSync(a.worktree, a.worktree + ASIDE_SUFFIX);
      notes.add(folderKey(a.worktree));
      const res = await remove(a);
      assert(res.ok === true, `with an interrupted remove's note it is named back too (got ${res.error || 'ok'})`);
      assert(notes.size === 0, 'and the note is cleared');
    }

    // 5. What is not the agent's folder is left alone.
    {
      const a = makeAgent('linkaaaa');
      const aside = a.worktree + ASIDE_SUFFIX;
      const elsewhere = path.join(top, 'elsewhere');
      fs.renameSync(a.worktree, elsewhere);
      fs.symlinkSync(elsewhere, aside, 'junction');
      let res = await remove(a);
      assert(res.ok === false && /is not a folder/.test(res.error) && res.error.includes(aside), `a link under the other name is refused (got ${res.error})`);
      assert(fs.lstatSync(aside).isSymbolicLink() && !fs.existsSync(a.worktree), 'and not renamed');
      fs.unlinkSync(aside);
      res = await remove(a);
      assert(/no longer exists/.test(res.error) && /git worktree prune/.test(res.error), `with nothing under either name the old message stands (got ${res.error})`);
      fs.renameSync(elsewhere, a.worktree);
      fs.mkdirSync(aside);
      res = await remove(a);
      assert(res.ok === false && /in the way of Mako's check/.test(res.error) && fs.existsSync(a.worktree) && fs.existsSync(aside), 'with both names taken nothing is renamed');
      fs.rmdirSync(aside);
      // The work left aside, and a program that was using the folder made it anew.
      fs.renameSync(a.worktree, aside);
      fs.mkdirSync(a.worktree);
      notes.add(folderKey(a.worktree));
      res = await remove(a);
      assert(res.ok === false && res.error.includes(`the agent's work is in ${aside}`) && /Don't run "git worktree prune"/.test(res.error) && !/half deleted/.test(res.error), `a new folder in the way: it says where the work is (got ${res.error})`);
      assert(fs.existsSync(path.join(aside, 'README.md')) && fs.readdirSync(a.worktree).length === 0, 'and touches neither');
      notes.clear();
      fs.rmdirSync(a.worktree);
      fs.renameSync(aside, a.worktree);
      const blind = Object.assign({}, fs, { lstatSync: (p, o) => { if (String(p).endsWith(ASIDE_SUFFIX)) throw err('EACCES'); return fs.lstatSync(p, o); } });
      fs.renameSync(a.worktree, aside);
      res = await remove(a, { fsImpl: blind });
      assert(res.ok === false && /could not be read \(EACCES\)/.test(res.error) && !/prune/.test(res.error), `a name that can't be read is said, not taken for missing (got ${res.error})`);
      const moves = [];
      const off = await takeBackAside(a.worktree, { platform: 'linux', fsImpl: Object.assign({}, fs, { renameSync: () => moves.push('x') }) });
      assert(off === false && moves.length === 0, 'off Windows nothing is renamed');
      const guarded = await failure(() => takeBackAside(a.worktree, { platform: 'win32', fsImpl: fs, before: () => { throw new Error('a link above it'); } }));
      assert(guarded === 'a link above it' && fs.existsSync(aside), 'the caller\'s own check comes before the rename');
      fs.renameSync(aside, a.worktree);
      // The folder that holds the agent's folder is itself a link.
      const held = path.dirname(a.worktree);
      fs.renameSync(a.worktree, aside);
      fs.renameSync(held, `${held}-real`);
      fs.symlinkSync(`${held}-real`, held, 'junction');
      res = await remove(a);
      assert(res.ok === false && /is a link or junction, so Mako will not follow it/.test(res.error) && fs.existsSync(aside) && !fs.existsSync(a.worktree), `nothing is named back through a link (got ${res.error})`);
      fs.unlinkSync(held);
      fs.renameSync(`${held}-real`, held);
      fs.renameSync(aside, a.worktree);
    }

    // 5b. Three more ways it can go, with a stand-in file system: how often it renames, and what it says.
    {
      const at = async (over) => {
        let renames = 0;
        const fsImpl = { lstatSync: (p) => { if (p === 'C:\\w\\a') throw err('ENOENT'); return { isSymbolicLink: () => false, isDirectory: () => true }; }, renameSync: () => {}, ...over };
        const inner = fsImpl.renameSync;
        fsImpl.renameSync = (...x) => { renames += 1; return inner(...x); };
        let back = null;
        const said = await failure(async () => { back = await takeBackAside('C:\\w\\a', { platform: 'win32', fsImpl, ...patient }); });
        return { back, said, renames };
      };
      let t = await at({ lstatSync: () => { throw err('EACCES'); } });
      assert(t.back === false && t.renames === 0, 'a folder that can\'t be read is not taken for missing: nothing is renamed');
      t = await at({ lstatSync: (p) => { if (p === 'C:\\w\\a') throw err('ENOENT'); return { isSymbolicLink: () => false, isDirectory: () => false }; } });
      assert(/is not a folder Mako can name back/.test(t.said) && t.renames === 0, `a file under the other name is refused (got ${t.said})`);
      t = await at({ renameSync: () => { throw err('EXDEV'); } });
      assert(/could not be named back \(EXDEV\)/.test(t.said) && t.renames === 1, `a failure that waiting won't cure is not tried again (got ${t.said}; ${t.renames} tries)`);
      t = await at({ renameSync: () => { throw err('ENOENT'); } });
      assert(/under neither of its names/.test(t.said) && !/Nothing in it is lost/.test(t.said), `a folder that vanished meanwhile is not called safe (got ${t.said})`);
      let looks = 0;
      t = await at({ renameSync: () => { throw err('ENOENT'); }, lstatSync: (p) => { if (p === 'C:\\w\\a' && (looks += 1) === 1) throw err('ENOENT'); return { isSymbolicLink: () => false, isDirectory: () => true }; } });
      assert(t.said === null && t.back === true, `a folder someone else named back meanwhile counts as back (got ${t.said})`);
    }

    // 6. An agent made before S73, in the sibling folder <repo>-<task>.
    {
      const dir = path.join(top, 'repo-oldtask');
      runGit(['worktree', 'add', '-q', '-b', 'agent/oldtask', dir, 'origin/main'], repo);
      fs.renameSync(dir, dir + ASIDE_SUFFIX);
      const old = (over) => rm.checkOldAgentFolder(Object.assign({
        repoDir: repo, task: 'oldtask', git, listWorktrees, folderKey, realpath, paneInFolder: () => false, platform: 'win32', heldOptions: patient,
      }, over));
      let res = await old({ fsImpl: stuckBack(Infinity).fsImpl, heldOptions: quick });
      assert(res.ok === false && res.error.includes(dir + ASIDE_SUFFIX) && !/no worktree found/.test(res.error), `old path: still held, it says where the folder is (got ${res.error})`);
      res = await old();
      assert(res.ok === true && fs.existsSync(dir) && !fs.existsSync(dir + ASIDE_SUFFIX), `old path: the folder is named back and passes the checks (got ${res.error || 'ok'})`);
    }
  } catch (e) {
    failed++;
    process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
  } finally {
    fs.rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  process.stdout.write(`\nagent-remove-aside: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
