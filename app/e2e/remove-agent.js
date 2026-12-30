'use strict';
// Run: node app/e2e/remove-agent.js [--artifacts <dir>] [--keep]
//
// Issue #405 (PR #764): Remove for an agent in Mako's own worktrees folder, pressed for real. The
// real Mako starts as the dev copy in a fresh `mako-e2e-*` profile through cut-checks.js's harness
// (isolated-profile.js, the stub `claude`, no real GitHub), with a throwaway repository and nine
// agents made the way new-agent makes them (a folder in Mako's worktrees folder, named by its id,
// and a record in agent-records.json). Each agent's Remove button is clicked in the Agents view, and
// the disk says what happened:
//   1. cleanagt  a merged agent: a commit of its own, merged into the default branch, and its
//                app/node_modules a junction to a dummy packages folder (Mako's own layout):
//                removed, and every file in the dummy folder survives;
//   2. paneagnt  a Claude pane (the stub) open in its folder: refused, "Close its pane first";
//   3. lockagnt  locked with `git worktree lock`: refused, folder kept;
//   4. envagent  holds a .env file Git ignores: refused, naming .env, the file kept;
//   5. asaragnt  holds a real node_modules with Electron's default_app.asar (as any `npm ci` of
//                Electron does): removed. Inside Electron, `fs` opens a .asar as a folder and keeps it
//                open, which used to make Windows refuse the delete (EBUSY); this case shows that
//                agent-remove.js uses original-fs;
//   6. outagent  holds an ignored out/ folder with an .env and a report in it (Git names only
//                "out/"): refused, naming out/, both files kept;
//   7-9. rowagnta, rowagntb, rowagntc  clean, removed one right after another (Mako's own
//                20-second branch-status read may overlap one by chance; it is not timed to).
// Then five OLD agents, made before S73: a sibling folder alpha-<task> beside the repository, no
// record, removed through scripts/remove-agent.ps1 after app/agent-remove.js's checkOldAgentFolder:
//   10. oldclean  clean, every commit on a remote branch, app/node_modules a junction to the dummy
//                 packages folder: removed (the script's digest of Git's ignored paths matches
//                 Mako's), and every file in the dummy folder survives. Needs Windows (the script);
//   11. oldpane   a Claude pane open in its folder: refused, "Close its pane first" (Windows);
//   12. oldlock   locked: refused, folder kept;
//   13. oldenv    holds a .env Git ignores: refused, naming .env, the file kept;
//   14. oldout    holds an ignored out/ with a report in it: refused, naming out/, the file kept.
// Last, asideagt (#817, item 1): Mako closed in the moment its folder was renamed aside for the "does a
// program hold it" check, so Mako starts with the folder missing. Its Remove names the folder back and
// removes it, with no alert that sends Blue to "git worktree prune". Needs Windows (only there it is renamed).
// "Git no longer lists it" compares the path text Git prints, so it fails if the folder is still
// listed after it is gone. Every check fails the run visibly. Case 2 needs Windows (a pane starts Windows PowerShell); off
// Windows it says "skipped" and CI (Windows) runs it. CI runs this file in the e2e job.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');
const agentStorage = require('../agent-storage.js');
const { ASIDE_SUFFIX } = require('../agent-remove-aside.js');
const ASIDE_ID = 'asideagt';

const STEP_MS = 30000;
const SETTLE_MS = 500;
// `old`: an agent made before S73, in the sibling folder alpha-<id> (its id is its task name).
const CASES = Object.freeze([
  { id: 'cleanagt', want: 'removed' },
  { id: 'paneagnt', want: 'refused', says: /Close its pane first/ },
  { id: 'lockagnt', want: 'refused', says: /Git has locked this worktree/ },
  { id: 'envagent', want: 'refused', says: /files Git ignores that Remove would delete: \.env/ },
  { id: 'asaragnt', want: 'removed' },
  { id: 'outagent', want: 'refused', says: /files Git ignores that Remove would delete: out\// },
  { id: 'rowagnta', want: 'removed' },
  { id: 'rowagntb', want: 'removed' },
  { id: 'rowagntc', want: 'removed' },
  { id: 'oldclean', old: true, want: 'removed', windowsOnly: true },
  { id: 'oldpane', old: true, want: 'refused', says: /Close its pane first/ },
  { id: 'oldlock', old: true, want: 'refused', says: /Git has locked this worktree/ },
  { id: 'oldenv', old: true, want: 'refused', says: /files Git ignores that Remove would delete: \.env/ },
  { id: 'oldout', old: true, want: 'refused', says: /files Git ignores that Remove would delete: out\// },
]);
// Waits until a pressed Remove has ended: an alert says why (a refusal), or the folder is gone (a removal) and
// still gone SETTLE_MS later, which also catches a late alert. One look isn't enough: Mako's check that no program
// holds the folder names it aside and back at once (app/agent-remove.js), so a look in that moment misses it while
// the remove still runs. False when STEP_MS ran out first; the caller's own checks say what is on disk.
async function removeSettled({ alerted, present, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const end = now() + STEP_MS;
  while (now() < end) {
    if (alerted() || !present()) {
      await sleep(SETTLE_MS);
      if (alerted() || !present()) return true;
    }
    await sleep(200);
  }
  return false;
}
const DUMMY_FILES = Object.freeze(['a.txt', 'b.txt', path.join('sub', 'c.txt')]);

const SCENARIO = {
  id: 'remove-agent-on-disk',
  steps: [],
  title: 'Remove, pressed in the real Mako: a merged agent with an app/node_modules junction, an open pane, a lock, a .env, a .asar, an ignored out/, three in a row; and old sibling agents: clean, a pane, a lock, a .env, an ignored out/',
  async run(ctx) {
    const helpers = require('../helper-programs.js');
    const git = (args, cwd) => String(helpers.execFileSync(helpers.path('git'),
      ['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', ...args],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })).trim();
    const real = (p) => fs.realpathSync.native(p);
    const calls = ctx.installClaudeStub();

    // The throwaway repository: a .gitignore for packages and .env, and origin/main with origin/HEAD
    // set as a fetch would, so "every commit is on the default branch" holds without GitHub.
    const repo = real(ctx.repo('alpha'));
    // No trailing slash, as Mako's own .gitignore: a junction named node_modules is ignored too.
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n.env\nout/\n');
    fs.writeFileSync(path.join(repo, 'README.md'), 'e2e\n');
    git(['add', '.'], repo);
    git(['commit', '-q', '-m', 'e2e files'], repo);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo);
    git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], repo);

    // Mako's worktrees folder, worked out as main does (agent-storage.js), with the scenario's own
    // temp folder so it isn't refused as inside the temp folder.
    const tempDir = path.join(ctx.paths.root, 'tmp');
    fs.mkdirSync(tempDir, { recursive: true });
    const rootRes = agentStorage.resolveWorktreeRoot({
      platform: process.platform, env: { LOCALAPPDATA: ctx.paths.local }, userDataDir: ctx.userData(),
      tmpDir: tempDir, extraTempDirs: [tempDir], projectsRoot: ctx.paths.projects, appDirName: 'Mako-dev',
    });
    if (!rootRes.ok) throw new Error(`the worktrees folder was refused: ${rootRes.reason}`);
    const dummy = path.join(ctx.paths.root, 'dummy-packages');
    for (const f of DUMMY_FILES) { fs.mkdirSync(path.dirname(path.join(dummy, f)), { recursive: true }); fs.writeFileSync(path.join(dummy, f), f); }
    const asarSource = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'resources', 'default_app.asar');
    if (!fs.existsSync(asarSource)) throw new Error(`Electron's default_app.asar is missing at ${asarSource}`);

    const records = [];
    const folders = {};
    for (const c of CASES) {
      if (c.old) {
        // As the old new-agent script made them: beside the repository, branch agent/<task>, no record.
        const dir = path.join(path.dirname(repo), `${path.basename(repo)}-${c.id}`);
        git(['worktree', 'add', '-q', '-b', `agent/${c.id}`, dir, 'origin/main'], repo);
        folders[c.id] = real(dir);
        continue;
      }
      const target = agentStorage.worktreePathFor(rootRes.root, repo, c.id);
      if (!target.ok) throw new Error(`no worktree path for ${c.id}: ${target.reason}`);
      fs.mkdirSync(path.dirname(target.dir), { recursive: true });
      git(['worktree', 'add', '-q', '-b', target.branch, target.dir, 'origin/main'], repo);
      const dir = real(target.dir);
      folders[c.id] = dir;
      records.push({ id: c.id, repo, worktree: dir, branch: target.branch, name: null, taskText: null, provider: null, createdAt: new Date().toISOString(), automatic: false });
    }
    // The last agent, left as a Mako that closed between the two renames leaves it.
    const asideDir = agentStorage.worktreePathFor(rootRes.root, repo, ASIDE_ID).dir;
    git(['worktree', 'add', '-q', '-b', `agent/${ASIDE_ID}`, asideDir, 'origin/main'], repo);
    const asideReal = real(asideDir);
    records.push({ id: ASIDE_ID, repo, worktree: asideReal, branch: `agent/${ASIDE_ID}`, name: null, taskText: null, provider: null, createdAt: new Date().toISOString(), automatic: false });
    fs.renameSync(asideReal, asideReal + ASIDE_SUFFIX);
    // Case 1, a merged agent: its own commit, merged into the default branch (as its PR's merge
    // would put it there), and app/node_modules a junction to the dummy packages folder.
    fs.writeFileSync(path.join(folders.cleanagt, 'work.txt'), 'merged work\n');
    git(['add', 'work.txt'], folders.cleanagt);
    git(['commit', '-q', '-m', 'cleanagt work'], folders.cleanagt);
    git(['merge', '-q', '--no-ff', '-m', 'merge cleanagt', 'agent/cleanagt'], repo);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo);
    fs.mkdirSync(path.join(folders.cleanagt, 'app'));
    fs.symlinkSync(dummy, path.join(folders.cleanagt, 'app', 'node_modules'), 'junction');
    fs.mkdirSync(path.join(folders.outagent, 'out'));
    fs.writeFileSync(path.join(folders.outagent, 'out', '.env'), 'E2E=1\n');
    fs.writeFileSync(path.join(folders.outagent, 'out', 'report.txt'), 'report\n');
    git(['worktree', 'lock', '--reason', 'e2e', folders.lockagnt], repo);
    git(['worktree', 'lock', '--reason', 'e2e', folders.oldlock], repo);
    fs.mkdirSync(path.join(folders.oldclean, 'app'));
    fs.symlinkSync(dummy, path.join(folders.oldclean, 'app', 'node_modules'), 'junction');
    fs.writeFileSync(path.join(folders.oldenv, '.env'), 'E2E=1\n');
    fs.mkdirSync(path.join(folders.oldout, 'out'));
    fs.writeFileSync(path.join(folders.oldout, 'out', 'report.txt'), 'report\n');
    fs.writeFileSync(path.join(folders.envagent, '.env'), 'E2E=1\n');
    const asarAt = path.join(folders.asaragnt, 'node_modules', 'electron', 'dist', 'resources');
    fs.mkdirSync(asarAt, { recursive: true });
    fs.copyFileSync(asarSource, path.join(asarAt, 'default_app.asar'));
    ctx.writeJson(path.join(ctx.userData(), 'agent-records.json'), { version: 1, records });
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });

    // By the path text Git prints (never realpath, which throws once the folder is gone and would
    // make a folder Git still lists look unlisted). Windows paths compare without case.
    const sameText = (a, b) => (ctx.isWindows ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
    const listed = (dir) => git(['worktree', 'list', '--porcelain'], repo).split('\n')
      .filter((l) => l.startsWith('worktree ')).some((l) => sameText(l.slice(9), dir));
    ctx.check('the path-text check sees a listed folder', CASES.every((c) => listed(folders[c.id])));
    const m = await ctx.launch({ tempDir });
    await m.page.click('.tab[data-tab="agents"]');
    // Each card's folder line ends in its folder's name (the id, or alpha-<task> for an old agent);
    // wait until all of them show a working Remove.
    const nameOf = (c) => path.basename(folders[c.id]);
    const cardsUp = await m.waitFor((names) => names.every((name) => [...document.querySelectorAll('#agentGrid .card')].some((card) => {
      const meta = card.querySelector('.meta');
      const rmBtn = card.querySelector('[data-act="rm"]');
      const text = meta ? meta.textContent : '';
      return /[\\/]$/.test(text.slice(0, -name.length)) && text.endsWith(name) && rmBtn && !rmBtn.disabled;
    })), CASES.map(nameOf), `the ${CASES.length} agent cards`, STEP_MS).then(() => true, () => false);
    ctx.check(`the Agents view shows all ${CASES.length} agents with a working Remove`, cardsUp,
      JSON.stringify(await m.page.$$eval('#agentGrid .card .meta', (ns) => ns.map((n) => n.textContent))));
    if (!cardsUp) { await m.close(); return; }
    const clickCard = (name, act) => m.page.evaluate(({ name: want, act: a }) => {
      const card = [...document.querySelectorAll('#agentGrid .card')].find((c) => {
        const text = (c.querySelector('.meta') || {}).textContent || '';
        return text.endsWith(want) && /[\\/]$/.test(text.slice(0, -want.length));
      });
      card.querySelector(`[data-act="${a}"]`).click();
    }, { name, act });
    const clickIn = (id, act) => clickCard(path.basename(folders[id]), act);

    // Cases 2 and 11's panes: a Claude pane (the stub) in the agent's folder.
    const paneOpen = {};
    for (const [n, id] of [[2, 'paneagnt'], [11, 'oldpane']]) {
      paneOpen[id] = false;
      if (!ctx.isWindows) {
        process.stdout.write(`    - ${n}: skipped off Windows (a pane starts Windows PowerShell); CI runs it on Windows\n`);
        continue;
      }
      const before = calls().length;
      await clickIn(id, 'claude');
      const end = Date.now() + STEP_MS;
      while (!paneOpen[id] && Date.now() < end) {
        paneOpen[id] = calls().slice(before).some((c) => { try { return real(c.cwd) === folders[id]; } catch { return false; } });
        if (!paneOpen[id]) await new Promise((r) => setTimeout(r, 200));
      }
      ctx.check(`${n}: a Claude pane (the stub) runs in ${id}'s folder`, paneOpen[id], JSON.stringify(calls().slice(before)));
      await m.page.click('.tab[data-tab="agents"]');
    }

    const results = [];
    for (const c of CASES) {
      if (c.id in paneOpen && !paneOpen[c.id]) { results.push(`${c.id}: not run`); continue; }
      if (c.windowsOnly && !ctx.isWindows) {
        process.stdout.write(`    - ${c.id}: skipped off Windows (scripts/remove-agent.ps1 needs Windows PowerShell); CI runs it on Windows\n`);
        results.push(`${c.id}: not run`);
        continue;
      }
      const dialogsBefore = m.dialogs.length;
      await clickIn(c.id, 'rm');
      const settled = await removeSettled({ alerted: () => m.dialogs.length > dialogsBefore, present: () => fs.existsSync(folders[c.id]) });
      const said = m.dialogs.length > dialogsBefore ? m.takeDialog().message : null;
      while (m.dialogs.length > dialogsBefore) m.takeDialog();
      const gone = !fs.existsSync(folders[c.id]);
      const stillListed = listed(folders[c.id]);
      const n = CASES.indexOf(c) + 1;
      results.push(`${n}. ${c.id}: ${gone ? 'folder gone' : 'folder kept'}, ${stillListed ? 'Git lists it' : 'Git does not list it'}${said ? `, Mako said "${said.replace(/\s+/g, ' ').slice(0, 220)}"` : ', no alert'}${settled ? '' : `, still not over after ${STEP_MS / 1000} s`}`);
      if (c.want === 'removed') {
        ctx.check(`${n}: ${c.id} is removed: no alert, its folder is gone and Git no longer lists it`, !said && gone && !stillListed, results[results.length - 1]);
      } else {
        ctx.check(`${n}: ${c.id} is refused, saying why, and its folder is kept and still listed`,
          !!said && c.says.test(said) && !gone && stillListed, results[results.length - 1]);
      }
    }
    if (ctx.isWindows) {
      const before = m.dialogs.length;
      await clickCard(ASIDE_ID, 'rm');
      const left = () => [asideReal, asideReal + ASIDE_SUFFIX].filter((d) => fs.existsSync(d));
      const end = Date.now() + STEP_MS;
      while (m.dialogs.length === before && (left().length || listed(asideReal)) && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
      await new Promise((r) => setTimeout(r, 500));   // a late alert, and main clearing its note
      const said = m.dialogs.length > before ? m.takeDialog().message : null;
      results.push(`${ASIDE_ID}: ${left().length ? `still there: ${left().map((d) => path.basename(d)).join(', ')}` : 'folder gone'}${said ? `, Mako said "${said.replace(/\s+/g, ' ').slice(0, 220)}"` : ', no alert'}`);
      ctx.check('an agent whose folder Mako had left under its other name is named back and removed in one click', !said && !left().length && !listed(asideReal), results[results.length - 1]);
    } else process.stdout.write(`    - ${ASIDE_ID}: skipped off Windows (only there Remove renames the folder); CI runs it on Windows\n`);

    const survivors = DUMMY_FILES.filter((f) => fs.existsSync(path.join(dummy, f)) && fs.readFileSync(path.join(dummy, f), 'utf8') === f);
    ctx.check('1 and 10: every file in the dummy packages folder the junctions pointed at survives', survivors.length === DUMMY_FILES.length,
      `${survivors.length} of ${DUMMY_FILES.length}`);
    ctx.check('13: the old agent\'s .env file is still there', fs.existsSync(path.join(folders.oldenv, '.env')));
    ctx.check('14: the report in the old agent\'s ignored out/ is still there', fs.existsSync(path.join(folders.oldout, 'out', 'report.txt')));
    ctx.check('4: the .env file is still there', fs.existsSync(path.join(folders.envagent, '.env')));
    ctx.check('6: the .env and the report in the ignored out/ are still there',
      fs.existsSync(path.join(folders.outagent, 'out', '.env')) && fs.existsSync(path.join(folders.outagent, 'out', 'report.txt')));
    const notes = (() => { try { return JSON.parse(fs.readFileSync(path.join(ctx.userData(), 'agent-removes-in-progress.json'), 'utf8')).folders; } catch (e) { return e.code === 'ENOENT' ? [] : null; } })();
    ctx.check('no remove left its in-progress note', Array.isArray(notes) && notes.length === 0, JSON.stringify(notes));
    const lockedCount = (git(['worktree', 'list', '--porcelain'], repo).match(/^locked/gm) || []).length;
    ctx.check('3 and 12: both locked agents are still locked', lockedCount === 2, `${lockedCount} locked`);
    ctx.check('every agent\'s branch is kept', CASES.every((c) => git(['branch', '--list', `agent/${c.id}`], repo) !== ''));
    process.stdout.write(`    results on disk:\n${results.map((r) => `      ${r}\n`).join('')}`);
    if (ctx.opts.artifactsDir) {
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      fs.writeFileSync(path.join(ctx.opts.artifactsDir, 'remove-agent-results.txt'), results.join('\n') + '\n');
    }
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
    // Unlock, so the scenario's folder can be removed afterwards.
    for (const id of ['lockagnt', 'oldlock']) {
      try { git(['worktree', 'unlock', folders[id]], repo); } catch { /* the temp folder is removed anyway */ }
    }
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`remove-agent: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const result = await runScenario(SCENARIO, opts);
  const v = verdict([result], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nremove agent: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`remove-agent crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, CASES, removeSettled };
