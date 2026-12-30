'use strict';
// Used by app/projects-folder-gone-app-integration.test.js (part of `npm test`).
//
// S74: the projects folder isn't there, as when its drive isn't connected. The real Mako (the dev copy
// in a fresh `mako-e2e-*` profile, cut-checks.js's harness, the stub `claude`) runs with the second of
// two projects chosen and a Claude pane open, and is closed. The folder is renamed away and Mako starts
// again. What is read, by real clicks:
//   1. a line on every tab names the folder; the saved project is untouched; the pane's row says its
//      folder can't be found and offers no Resume;
//   2. Look again with the folder still away: the line stays, and a short notice answers the click;
//   3. the folder is back and Look again is pressed: the line goes, the chosen project and its agent
//      show, and the row offers Resume, without a restart;
//   4. the folder goes away while Mako is open (⟳): the same line, the same choice kept; Choose folder
//      takes the place it was moved to, with the same project chosen, and then the old place again;
//   5. Resume starts Claude in the agent's folder with that session.
// Planted: a Mako that forgets the project and says nothing on screen (two of `main`'s faults), which
// the same checks must notice.
//
// Off Windows a stand-in for PowerShell starts the panes. Not covered: a real drive pulled out (a
// renamed folder stands in for it), a folder that is there but can't be read, a pane still running
// when its folder goes, Windows' own folder window (its answer is given in its place).

const fs = require('fs');
const path = require('path');

const STEP_MS = 20000;
const PANE_MS = 45000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(150);
  return v;
}

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const says = (t) => typeof t === 'string' && t.startsWith("Mako can't find your projects folder, ") && t.includes(S.root) && t.includes('Look again');
  need(says(S.start.line) && says(S.start.lineOnBrain), 'says-nothing');
  need(S.start.saved === S.chosen, 'choice-forgotten');
  need(/can't be found/.test(S.start.row || '') && S.start.resume === 0, 'row-while-away');
  need(S.back.repo === S.chosen && S.back.agents === 1, 'other-project-after');
  need(S.back.line === '', 'line-stays');
  need(S.back.resume === 1, 'resume-still-refused');
  if (S.planted) return out;
  need(says(S.still.line) && /still can't open/.test(S.still.notice), 'click-unanswered');
  need(says(S.midRun.line) && S.midRun.saved === S.chosen, 'gone-while-open');
  need(S.moved.line === '' && S.moved.projects === 2 && S.moved.root === S.awayRoot && S.moved.repo === path.join(S.awayRoot, 'beta'), 'moved-folder');
  need(S.returned.line === '' && S.returned.projects === 2 && S.returned.root === S.root && S.returned.repo === S.chosen, 'moved-back');
  need(S.resumed && S.resumed.cwd === S.agentDir && S.resumed.id === S.sessionId, 'resume-lost');
  need(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'projects-folder-gone-planted' : 'projects-folder-gone',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: a Mako that forgets the project and says nothing' : 'the projects folder is not there, and comes back',
    async run(ctx) {
      S.planted = !!planted;
      const calls = ctx.installClaudeStub();
      if (!ctx.isWindows) {
        fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
          '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
      }
      ctx.repo('alpha');
      S.chosen = ctx.repo('beta');
      S.agentDir = ctx.agentWorktree(S.chosen, 'one');
      S.root = ctx.paths.projects;
      S.awayRoot = `${S.root}-away`;
      ctx.writeSettings({ projectsRoot: S.root, selectedRepo: S.chosen, authority: 'medium' });

      const tab = (m, name) => m.page.click(`.tab[data-tab="${name}"]`);
      const line = (m) => m.page.evaluate(() => { const n = document.getElementById('makoProjectsLost'); return n && n.offsetParent ? n.textContent : ''; });
      const resumeButtons = (m) => m.page.$$eval('#resumeHost .resume-row button.accent', (ns) => ns.length);
      const repo = (m) => m.page.$eval('#repoSelect', (n) => n.value);
      const projects = (m) => m.page.$$eval('#repoSelect option', (ns) => ns.filter((n) => n.value).length);
      const cards = (m) => m.page.$$eval('#agentGrid .card', (ns) => ns.length);
      const press = (m, label) => m.page.click(`#makoProjectsLost button:text-is("${label}")`);
      const picture = async (m, name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      // Windows refuses a rename while a program that is just ending still holds the folder.
      const move = async (from, to) => {
        let last;
        const done = await until(() => { try { fs.renameSync(from, to); return true; } catch (e) { last = e; return false; } });
        if (!done) throw new Error(`the projects folder could not be renamed (${last && last.code})`);
      };

      const first = await ctx.launch();
      await tab(first, 'agents');
      await until(() => first.page.evaluate(() => {
        const b = document.querySelector('#agentGrid .card [data-act="claude"]');
        if (!b || b.disabled) return false;
        b.click();
        return true;
      }));
      if (!await until(() => calls().length > 0, PANE_MS)) throw new Error('the Claude pane did not start');
      const { argv } = calls()[0];
      S.sessionId = argv[argv.indexOf('--session-id') + 1];
      const memory = path.join(ctx.userData(), 'session-memory.json');
      await until(() => { try { return ctx.readJson(memory).records.length > 0; } catch { return false; } });
      S.pageErrors = [...first.pageErrors];
      await first.close();

      await move(S.root, S.awayRoot);
      const m = await ctx.launch();
      await tab(m, 'terminals');
      await until(() => m.page.evaluate(() => document.querySelectorAll('#resumeHost .resume-row').length > 0));
      await until(async () => await line(m) !== '', 5000);
      if (planted) {
        await m.page.evaluate(async () => {
          document.getElementById('makoProjectsLost')?.remove();
          await window.cc.saveSettings({ selectedRepo: '' });
        });
      }
      S.start = {
        line: await line(m),
        saved: ctx.readSettings().selectedRepo,
        row: await m.page.$eval('#resumeHost', (n) => n.textContent),
        resume: await resumeButtons(m),
      };
      await picture(m, 'away');
      await m.page.click('#makoTab-brain');
      S.start.lineOnBrain = await line(m);
      await m.page.click('#makoTab-control');

      if (!planted) {
        await press(m, 'Look again');
        const notice = () => m.page.$eval('#makoNotice', (n) => (n.hidden ? '' : n.textContent));
        await until(async () => await notice() !== '', 5000);
        S.still = { line: await line(m), notice: await notice() };
      }

      await move(S.awayRoot, S.root);
      if (planted) await m.page.click('#refresh'); else await press(m, 'Look again');
      await until(async () => await projects(m) === 2);
      await tab(m, 'agents');
      await until(async () => await cards(m) > 0, 8000);
      await until(async () => await resumeButtons(m) > 0, 8000);
      S.back = { line: await line(m), repo: await repo(m), agents: await cards(m), resume: await resumeButtons(m) };
      if (planted) { ctx.check('the steps ran to their end', true); return; }
      await tab(m, 'terminals');
      await picture(m, 'back');

      await move(S.root, S.awayRoot);
      await m.page.click('#refresh');
      await until(async () => await line(m) !== '');
      // Main's answer comes after any save sent before it, so a wrong save is in the file by now.
      await m.page.evaluate(() => window.cc.getSettings());
      S.midRun = { line: await line(m), saved: ctx.readSettings().selectedRepo };
      // The folder window is Windows' own; its answer is given in its place.
      const answer = (dir) => m.app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [d] }); }, dir);
      const now = async () => ({ line: await line(m), projects: await projects(m), repo: await repo(m), root: ctx.readSettings().projectsRoot });
      await answer(S.awayRoot);
      await press(m, 'Choose folder');
      await until(async () => await projects(m) === 2);
      S.moved = await now();
      await move(S.awayRoot, S.root);
      await m.page.click('#refresh');
      await until(async () => await line(m) !== '');
      await answer(S.root);
      await press(m, 'Choose folder');
      await until(async () => await projects(m) === 2);
      S.returned = await now();

      const n = calls().length;
      await m.page.click('#resumeHost .resume-row button.accent');
      if (await until(() => calls().length > n, PANE_MS)) {
        const c = calls()[n];
        S.resumed = { cwd: fs.realpathSync.native(c.cwd), id: c.argv[c.argv.indexOf('--resume') + 1] };
      }
      S.agentDir = fs.realpathSync.native(S.agentDir);
      S.pageErrors.push(...m.pageErrors);
      await m.close();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems };
