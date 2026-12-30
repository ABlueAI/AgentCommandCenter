'use strict';
// Used by app/reviewer-button-app-integration.test.js (part of `npm test`).
//
// S74: the Review button on an agent's card, in the real Mako (the dev copy in a fresh `mako-e2e-*`
// profile, cut-checks.js's harness, the stub `claude`), by real clicks. Four agents of one project:
//   one    has a commit and an unsaved edit; after it started, someone else's work went into main;
//   two    has taken in a main that this PC hasn't pulled yet (it is on origin only);
//   three  has a file Git doesn't know: Review says which file, and starts nothing;
//   four   has changed nothing.
// What is read: the change set Mako writes for the Reviewer holds the agent's own work, all of it, and
// nobody else's; the Reviewer starts in that agent's folder with the opening line and may not edit.
// Planted: the change set as `main` made it before this test (against main's tip), which the same
// checks must notice.
//
// Off Windows a stand-in for PowerShell starts the panes. Not covered: what a real Claude Code makes of
// the change set, and a project whose main branch has another name.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');

const STEP_MS = 20000;
const PANE_MS = 45000;
const DIFF = '.agent-review.diff';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(150);
  return v;
}

/** The files a saved change set names, sorted. */
function filesIn(text) {
  return [...String(text).matchAll(/^diff --git a\/(.+) b\/\1$/gm)].map((m) => m[1]).sort();
}

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const started = (r) => !!r && !!r.call && r.call.cwd === r.dir;
  const opening = (r) => {
    const tag = (/\[BEGIN-UNTRUSTED-([0-9a-f]+) /.exec(r.diff || '') || [])[1];
    const line = started(r) ? r.call.argv.join(' ') : '';
    return !!tag && line.includes(`./${DIFF} (this branch vs main, ${filesIn(r.diff).length} file(s))`) && line.includes(`BEGIN-UNTRUSTED-${tag}`);
  };
  const locked = (r) => started(r) && r.call.argv[r.call.argv.indexOf('--agent') + 1] === 'reviewer';
  need(started(S.one) && started(S.two), 'reviewer-not-started');
  need(S.one && /^\+committed by one$/m.test(S.one.diff) && /^\+unsaved edit by one$/m.test(S.one.diff), 'own-work-missing');
  need(S.one && !filesIn(S.one.diff).includes('someone-else.txt'), 'others-work-as-undone');
  need(S.two && filesIn(S.two.diff).includes('two.txt') && !filesIn(S.two.diff).includes('not-pulled.txt'), 'others-work-as-own');
  need(opening(S.one) && opening(S.two), 'opening-line');
  need(locked(S.one) && locked(S.two), 'not-the-reviewer');
  if (S.planted) return out;
  need(S.three && /"forgotten\.txt"/.test(S.three.said) && S.three.started === 0 && !S.three.wrote, 'unknown-file-unsaid');
  need(started(S.four) && S.four.call.argv.join(' ').includes('There are no changes versus main to review') && S.four.diff === '', 'nothing-to-review');
  need(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'reviewer-button-planted' : 'reviewer-button',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: the change set is made against main\'s tip' : 'the Review button hands the Reviewer the agent\'s own work',
    async run(ctx) {
      S.planted = !!planted;
      const calls = ctx.installClaudeStub();
      if (!ctx.isWindows) {
        fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
          '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
      }
      // The Reviewer runs only with its role file in place, as sync-roles.ps1 puts it.
      const roles = path.join(ctx.paths.home, '.claude', 'agents');
      fs.mkdirSync(roles, { recursive: true });
      fs.copyFileSync(path.join(__dirname, '..', '..', 'agent-roles', 'reviewer.md'), path.join(roles, 'reviewer.md'));

      const git = (dir, ...args) => {
        const r = helpers.spawnSync(helpers.path('git'), ['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', '-c', 'core.autocrlf=false', ...args],
          { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000 });
        if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed: ${String((r.error && r.error.code) || r.stderr).trim().slice(0, 200)}`);
        return r.stdout.trim();
      };
      const save = (dir, name, text) => { fs.writeFileSync(path.join(dir, name), text); git(dir, 'add', name); git(dir, 'commit', '-q', '-m', name); };

      const repo = ctx.repo('alpha');
      save(repo, 'shared.txt', 'first line\n');
      const dirs = {};
      for (const task of ['one', 'two', 'three', 'four']) dirs[task] = ctx.agentWorktree(repo, task);
      save(dirs.one, 'one.txt', 'committed by one\n');
      fs.writeFileSync(path.join(dirs.one, 'shared.txt'), 'first line\nunsaved edit by one\n');
      fs.writeFileSync(path.join(dirs.three, 'forgotten.txt'), 'new\n');
      // Merged on GitHub and fetched, but this PC's own main is behind; agent two has taken it in.
      git(repo, 'checkout', '-q', '-b', 'merged-elsewhere');
      save(repo, 'not-pulled.txt', 'merged on GitHub\n');
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      git(repo, 'checkout', '-q', 'main');
      git(repo, 'branch', '-q', '-D', 'merged-elsewhere');
      git(dirs.two, 'merge', '-q', 'origin/main');
      save(dirs.two, 'two.txt', 'committed by two\n');
      // Someone else's work reaches this PC's main after agent one started.
      save(repo, 'someone-else.txt', 'not by one\n');

      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' });
      const m = await ctx.launch();
      if (planted) {
        await m.app.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('review-diff');
          ipcMain.handle('review-diff', (e, req) => {
            const need = process.mainModule.require.bind(process.mainModule);
            const h = need('./helper-programs.js');
            const diff = h.execFileSync(h.path('git'), ['-C', req.worktree, 'diff', 'refs/heads/main', '--'], { encoding: 'utf8' });
            const tag = '0123456789abcdef';
            need('fs').writeFileSync(need('path').join(req.worktree, '.agent-review.diff'),
              `[BEGIN-UNTRUSTED-${tag} source=code]\n${diff}\n[END-UNTRUSTED-${tag}]\n`);
            return { ok: true, fileName: '.agent-review.diff', files: (diff.match(/^diff --git /gm) || []).length, bytes: diff.length, tag, notices: [] };
          });
        });
      }

      const click = async (task) => {
        await m.page.click('.tab[data-tab="agents"]');
        const card = m.page.locator('#agentGrid .card', { hasText: `agent/${task}` });
        await card.locator('[data-act="review"]').click({ timeout: STEP_MS });
      };
      const saved = (task) => { try { return fs.readFileSync(path.join(dirs[task], DIFF), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
      const review = async (task) => {
        const n = calls().length;
        await click(task);
        await until(() => calls().length > n, PANE_MS);
        const call = calls()[n];
        return {
          dir: fs.realpathSync.native(dirs[task]),
          call: call ? { argv: call.argv, cwd: fs.realpathSync.native(call.cwd) } : null,
          diff: saved(task),
          said: m.dialogs.map((d) => d.message),
        };
      };

      S.one = await review('one');
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}.png`), timeout: 10000 });
      }
      S.two = await review('two');
      if (!planted) {
        const n = calls().length;
        await click('three');
        const d = await until(() => m.takeDialog());
        S.three = { said: d ? d.message : '', wrote: saved('three') !== '' };
        // Agent four's Reviewer starts next, so one started for agent three would be counted by then.
        S.four = await review('four');
        S.three.started = calls().slice(n).filter((c) => fs.realpathSync.native(c.cwd) === fs.realpathSync.native(dirs.three)).length;
      }
      S.pageErrors = [...m.pageErrors];
      await m.close();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems, filesIn };
