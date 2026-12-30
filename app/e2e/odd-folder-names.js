'use strict';
// Used by app/odd-folder-names-app-integration.test.js (part of `npm test`).
//
// S74: projects whose folder names hold what people really type: spaces, commas, #, $, ;,
// accents and Japanese. Every other running-app check calls its project "alpha". The real Mako (the dev
// copy in a fresh `mako-e2e-*` profile, cut-checks.js's harness, the stub `claude`) does with each one
// what Blue does with any project:
//   1. it is picked in the repository list, and + Shell opens in it and shows its name unspoiled;
//   2. an agent whose own folder carries the project's name (made before S73, `<project>-<task>` beside
//      it) gets a Claude pane, which starts in exactly that folder;
//   3. New agent makes a new one, and its pane starts in the new folder (Windows: new-agent.ps1);
//   4. Remove refuses while a new file with an accent in its name is there, and keeps it,
//      and removes the agent once the file is gone (by remove-agent.ps1 for the old agent, Windows; not
//      tried for an old agent with an accent in its folder name, which that script can't find: issue #1275);
//   5. Mako is closed with a pane open and opened again: the project is still picked, and Resume starts
//      the same session in the same folder.
// And projects whose names hold signs Mako refuses (an apostrophe, & and round brackets; square brackets,
// issue #1272): + Shell and New agent say so on screen, naming the folder and the signs, and leave no
// pane behind.
// The planted run opens every pane in another project, which the folder checks must notice.
//
// Off Windows a stand-in for PowerShell starts the panes, and 3 and the old agent's Remove are left out.
// Not covered: a Windows user name with such letters, a network or OneDrive folder, a real Claude Code.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const agentStorage = require('../agent-storage.js');

const STEP_MS = 20000;
const PROMPT_MS = 45000;
const PROJECTS = Object.freeze([
  'Acme - Web, Inc. v2.0 #1',
  'Café Müller 日本',
  'neu $HOME; a, b=c + ~x!',
]);
// Mako refuses these signs in any folder it works in (app/launchers.js, FORBIDDEN_DIR_CHARS).
const REFUSED = Object.freeze(["Client's site & shop (2026)", '[neu] shop']);
const STRAY = 'Übersicht für Zoë.txt';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(200);
  return v;
}
const real = (p) => fs.realpathSync.native(p);
/** The same folder on disk? A folder that isn't there is not the same folder. */
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const f = (p) => (process.platform === 'win32' ? real(p).toLowerCase() : real(p));
  try { return f(a) === f(b); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}
const bare = (s) => String(s).replace(/\s+/g, '');
const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };

function installStub(ctx) {
  const calls = ctx.installClaudeStub();
  if (!ctx.isWindows) {
    // A shell pane gets no -Command; a Claude pane's is the last argument.
    fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'),
      '#!/bin/sh\n[ "$*" = "-NoLogo -NoProfile" ] && PS1=\'PS $PWD> \' exec /bin/sh -i\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  }
  return calls;
}

/** S collects what happened; the test file judges it. */
function scenario(S, planted) {
  return {
    id: planted ? 'odd-folder-names-planted' : 'odd-folder-names',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: every pane opens in another project' : 'projects with spaces, signs and accents in their folder names',
    async run(ctx) {
      const git = (args, cwd) => String(helpers.execFileSync(helpers.path('git'),
        ['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', ...args],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })).trim();
      const calls = installStub(ctx);
      const projectsRoot = real(ctx.paths.projects);
      const names = planted ? PROJECTS.slice(1, 2) : PROJECTS;
      S.projects = names.map((name) => ({ name }));
      for (const p of S.projects) {
        p.dir = real(ctx.repo(p.name));
        git(['remote', 'set-url', 'origin', 'https://github.com/mako-e2e/odd.git'], p.dir);
        git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], p.dir);
        git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], p.dir);
        p.old = real(ctx.agentWorktree(p.dir, 'old-task'));
      }
      const refused = REFUSED.map((name) => real(ctx.repo(name)));
      for (const dir of refused) git(['remote', 'set-url', 'origin', 'https://github.com/mako-e2e/odd.git'], dir);
      ctx.writeSettings({ projectsRoot, selectedRepo: refused[0] });
      // main's new-agent refuses a worktree folder inside the temp folder, so the temp folder moves.
      const tempDir = path.join(ctx.paths.root, 'tmp');

      const openView = async (m, tab) => {
        await m.page.click(`.tab[data-tab="${tab}"]`);
        await m.waitFor((t) => document.querySelector(`.tab[data-tab="${t}"]`).classList.contains('active'), tab, `the ${tab} view`);
      };
      const shot = async (m, name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      const paneCount = (m) => m.page.evaluate(() => terms.size); // every open pane; only the front tab is in the page
      const closePanes = async (m) => {
        await openView(m, 'terminals');
        for (let n = await paneCount(m); n > 0; n = await paneCount(m)) {
          await m.page.click('#terminalGrid .term-pane .x, #terminalDock .term-pane .x');
          if (!await until(async () => (await paneCount(m)) < n)) throw new Error(`a pane did not close; Logs end with: ${(await m.log()).slice(-1500)}`);
        }
      };
      // An agent's card is known by its folder's own name at the end of its folder line.
      const inCard = (m, dir, act) => m.page.evaluate(({ base, a }) => {
        const card = [...document.querySelectorAll('#agentGrid .card')].find((c) => ((c.querySelector('.meta') || {}).textContent || '').endsWith(base));
        const b = card && card.querySelector(`[data-act="${a}"]`);
        if (!b || b.disabled) return false;
        if (a !== 'look') b.click();
        return true;
      }, { base: path.basename(dir), a: act });
      const clickCard = async (m, dir, act) => {
        await openView(m, 'agents');
        if (!await until(() => inCard(m, dir, act))) throw new Error(`no working "${act}" button for ${path.basename(dir)}`);
      };
      const nextCall = async (n) => (await until(() => calls().length > n)) ? calls()[n] : null;
      const worktrees = (repo) => git(['worktree', 'list', '--porcelain'], repo).split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
      // Press Remove; done when an alert says why not, or the folder is gone. Returns the alert's text or null.
      const remove = async (m, dir) => {
        const n = m.dialogs.length;
        await clickCard(m, dir, 'rm');
        await until(() => m.dialogs.length > n || !fs.existsSync(dir), STEP_MS * 2);
        await sleep(500);
        return m.dialogs.length > n ? m.dialogs.splice(n).map((d) => d.message).join(' | ') : null;
      };

      let m = await ctx.launch({ tempDir });
      if (planted) {
        await m.page.evaluate((other) => {
          const open = window.openInAppTerminal;
          window.openInAppTerminal = (o) => open({ ...o, worktree: other });
        }, real(ctx.repo('plain')));
      }
      if (!planted) {
        const said = async () => { await until(() => m.dialogs.length > 0); return m.dialogs.splice(0).map((d) => d.message); };
        S.refused = [];
        for (const dir of refused) {
          await m.page.selectOption('#repoSelect', dir);
          const picked = !!await until(() => samePath(ctx.readSettings().selectedRepo, dir));
          await openView(m, 'terminals');
          await m.page.click('#newTermShell');
          const no = { name: path.basename(dir), picked, shell: await said(), panes: await paneCount(m) };
          S.refused.push(no);
          await shot(m, `refused-${S.refused.length}`);
          await openView(m, 'agents');
          await m.page.click('#openVscode');
          no.vscode = await said();
          await m.page.click('#newAgent');
          await m.page.click('.role-choices .choice[data-role="plain"]');
          await m.page.fill('#taskName', 'refused');
          await m.page.click('#modalCreate');
          no.agent = await said();
          no.started = calls().length;
          await m.page.keyboard.press('Escape');
          await m.page.evaluate(() => { if (!document.getElementById('modal').classList.contains('hidden')) closeModal(); });
        }
      }
      for (const p of S.projects) {
        // 1. The project in the list, and a shell in it.
        await m.page.selectOption('#repoSelect', p.dir);
        p.picked = !!await until(() => samePath(ctx.readSettings().selectedRepo, p.dir));
        await openView(m, 'terminals');
        await m.page.click('#newTermShell');
        const screen = () => m.page.evaluate(() => [...terms.values()].map((t) => {
          const b = t && t.term && t.term.buffer && t.term.buffer.active;
          const rows = [];
          for (let i = 0; b && i < b.length; i += 1) { const l = b.getLine(i); if (l) rows.push(l.translateToString(true)); }
          return rows.join('');
        }).join('\n'));
        // The prompt, "PS <folder>>", may run over several rows, so it is compared without its spaces.
        await until(async () => /PS\S*.*>/.test(await screen()), PROMPT_MS);
        p.prompt = (await screen()).slice(0, 400);
        p.shellHere = bare(p.prompt).includes(`${bare(p.name)}>`);
        await shot(m, `shell-${S.projects.indexOf(p) + 1}`);

        // 2. A Claude pane in the agent folder that carries the project's name.
        let n = calls().length;
        await clickCard(m, p.old, 'claude');
        const oldCall = await nextCall(n);
        p.oldCwd = oldCall && oldCall.cwd;
        p.oldHere = !!oldCall && samePath(oldCall.cwd, p.old);
        if (planted) { await closePanes(m); continue; }

        // 3. New agent.
        if (ctx.isWindows) {
          const before = worktrees(p.dir);
          n = calls().length;
          await openView(m, 'agents');
          await m.page.click('#newAgent');
          await m.waitFor(() => { const d = document.getElementById('modal'); return !!d && !d.classList.contains('hidden'); }, null, 'the New Agent dialog');
          await m.page.click('.role-choices .choice[data-role="plain"]');
          await m.page.fill('#taskName', "Zoë's task");
          const dialogs = m.dialogs.length;
          await m.page.click('#modalCreate');
          const call = await nextCall(n);
          p.newSaid = m.dialogs.splice(dialogs).map((d) => d.message).join(' | ');
          p.made = worktrees(p.dir).filter((d) => !before.includes(d));
          p.newCwd = call && call.cwd;
          p.newHere = !!call && p.made.length === 1 && samePath(call.cwd, p.made[0]);
        }
        await closePanes(m);

        // 4. Remove: first with a stray file, then without.
        // An old agent's folder with an accent in its name waits for the fix of issue #1275.
        p.oldLeftOut = /[^\x20-\x7e]/.test(p.name);
        const targets = ctx.isWindows ? (p.oldLeftOut ? [] : [p.old]).concat(p.made.map(real)) : [];
        p.removes = [];
        for (const dir of targets) {
          fs.writeFileSync(path.join(dir, STRAY), 'x\n');
          const refused = await remove(m, dir);
          const keptIt = fs.existsSync(path.join(dir, STRAY));
          if (keptIt) fs.unlinkSync(path.join(dir, STRAY));
          const said = keptIt ? await remove(m, dir) : 'not tried: the folder was already gone';
          p.removes.push({ dir: path.basename(dir), refused, keptIt, said, gone: !fs.existsSync(dir) && !worktrees(p.dir).some((d) => path.basename(d) === path.basename(dir)) });
        }
      }

      // 5. Closed with a pane open in the last project's folder, and opened again.
      const last = S.projects[S.projects.length - 1];
      if (!planted) {
        const back = ctx.isWindows ? real(ctx.agentWorktree(last.dir, 'open-task')) : last.old;
        await openView(m, 'agents');
        await m.page.click('#refresh');
        const n = calls().length;
        await clickCard(m, back, 'claude');
        const open = await nextCall(n);
        const id = open && argAfter(open.argv, '--session-id');
        const memory = path.join(ctx.userData(), 'session-memory.json');
        await until(() => fs.existsSync(memory) && ctx.readJson(memory).records.some((r) => r.sessionId === id));
        S.errors = (await m.log()).split(/\r?\n/).filter((l) => l.startsWith('[main error]'));
        S.pageErrors = m.pageErrors.slice();
        await m.close();
        m = await ctx.launch({ tempDir });
        S.stillPicked = samePath(await m.page.evaluate(() => document.getElementById('repoSelect').value), last.dir);
        await openView(m, 'terminals');
        const rowsNow = () => m.page.$$eval('#resumeHost .resume-row', (ns) => ns.map((x) => x.textContent));
        await until(async () => (await rowsNow()).length > 0);
        S.resumeRows = await rowsNow();
        S.resumeName = path.basename(back);
        await shot(m, 'resume');
        const k = calls().length;
        if (S.resumeRows.length) await m.page.locator('#resumeHost button:text-is("Resume")').first().click();
        const again = S.resumeRows.length ? await nextCall(k) : null;
        S.resumed = !!again && !!id && argAfter(again.argv, '--resume') === id && samePath(again.cwd, back);
        S.resumedCall = again;
        S.pageErrors.push(...m.pageErrors);
        S.errors.push(...(await m.log()).split(/\r?\n/).filter((l) => l.startsWith('[main error]')));
      }
      ctx.check('the steps ran to their end', true);
      await m.close();
    },
  };
}

module.exports = { scenario, PROJECTS, REFUSED };
