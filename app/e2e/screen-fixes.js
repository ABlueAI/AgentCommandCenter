'use strict';
// Run: node app/e2e/screen-fixes.js [--artifacts <dir>] [--keep]
//
// Fix four (the PR "Fix four things on Mako's screen"): the real Mako, started as the dev copy in a
// fresh `mako-e2e-*` profile through cut-checks.js's harness (isolated-profile.js, the stub
// `claude`, no real GitHub), with made-up notes and agents, checks each of the four fixes as Blue
// would see it, and with --artifacts takes one picture of each:
//   1. four-1-whole-summary.png  "What Mako knows" with a 45-line evening summary, scrolled to its
//                                last line (the "Still blocked" list a 14-line cut used to drop);
//   2. four-2-shark-click.png    the panel opened by a real mouse click on the shark's body (a click
//                                on empty water, checked first, leaves it closed);
//   3. four-3-finished.png       an agent under "Finished" with no gh sign-in, from git's merge
//                                commit alone, and the one plain line saying GitHub could not be read;
//   4. four-4-crew-task.png      a crew's Builder pane, whose stub `claude` prints the opening message
//                                it was started with: the crew's task.
// And the shark after the merged-work history was read (#1050): seven-history-open.png and
// seven-history-closed.png, each after a real click on the shark's body.
//
// And the brain tab's stage view (Blue, 2026-12-23: "i need the ability to hid the shark"), picked in
// the brain tab's own top bar, one picture of each choice:
//   5. five-shark.png, five-glow.png, five-stars.png  the shark with its stars and glow, the stars and
//                                glow alone, the stars alone; with the shark hidden the Mako button
//                                still opens "What Mako knows", a pane's box stays on top and
//                                clickable, reduced motion still holds the picture still, and the
//                                choice holds after a restart.
// And the shark's inner glow, set on the Settings page's real colour pickers and slider
// (Blue, 2026-12-19: "so i can set the internal glow color and appearance to be hidden /100% transparent"):
//   6. six-glow-dusk.png, six-settings.png, six-glow-hidden.png, six-glow-blue.png  Dusk's glow, the
//                                Shark section at 0%, the shark with the glow hidden, and a blue glow
//                                at 150%; each reaches the running shark, and the glow holds after a restart.
// Every check fails the run visibly; nothing is skipped. CI runs it on Windows (the e2e job).

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');
const { openView } = require('./cut-check-scenarios.js');

const SUMMARY_LINES = 45;
const LAST_LINE = 'S99 waits for Blue on the apps guard';
const CREW_TASK = "Write the tests for the lead builder's change";
const STEP_MS = 20000;
// Item 6 (issue #873), picture six-stage-nodes.png: the crew's two panes as nodes on the brain tab's
// stage, each drawn inside it at 1280, 1600 and 1920 wide (the picture at 1280). The window widths the nodes must fit at, written out here, as the S18 smoke
// writes its right panel's widths; and how long the stage may take to draw a new pane (it redraws
// on a pane's status and every 5 s while the brain tab shows, renderer/app.js).
const NODE_WIDTHS = Object.freeze([1280, 1600, 1920]);
const STAGE_MS = 15000;

function localDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// A made-up 45-line evening summary: a heading, 38 merged PRs, then "Still blocked" with its four.
function summaryNote(date) {
  const lines = [`# Evening summary, ${date}`, '## Merged today'];
  for (let i = 1; i <= 38; i += 1) lines.push(`- #${600 + i} "Made-up change ${i}"`);
  lines.push('## Still blocked', '- S80 waits for the role prompt', '- R6 parked by Blue', '- #652 needs its final security check', `- ${LAST_LINE}`);
  if (lines.length !== SUMMARY_LINES) throw new Error(`the fixture summary has ${lines.length} lines, not ${SUMMARY_LINES}`);
  return `---\ngithub: ok\n---\n${lines.join('\n')}\n`;
}

const SCENARIO = {
  id: 'four-screen-fixes',
  steps: [],
  title: 'Fix four: whole notes, the shark click, Finished without gh, a crew pane\'s task',
  async run(ctx) {
    const shot = async (m, name) => {
      if (!ctx.opts.artifactsDir) return;
      fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
      await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
    };
    // Through Mako's shared process boundary (absolute path, no shell), as cut-checks.js runs git.
    const helpers = require('../helper-programs.js');
    const git = (args, cwd) => String(helpers.execFileSync(helpers.path('git'), ['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
    const calls = ctx.installClaudeStub();
    // Item 3's repository: an agent's worktree with a commit of its own, merged into main by a
    // GitHub-style merge commit, and origin/main moved there as a fetch would. A fresh worktree cut
    // after the merge has no commits of its own. The origin is on github.com, which the e2e preload
    // makes unreachable, so the titles can't be read and the list says so.
    const repo = ctx.repo('alpha');
    const done = ctx.agentWorktree(repo, 'done-task');
    fs.writeFileSync(path.join(done, 'work.txt'), 'done\n');
    git(['add', 'work.txt'], done);
    git(['commit', '-q', '-m', 'the agent\'s own work'], done);
    git(['merge', '-q', '--no-ff', '-m', 'Merge pull request #12 from mako-e2e/agent/done-task', 'agent/done-task'], repo);
    git(['update-ref', 'refs/remotes/origin/main', 'HEAD'], repo);
    const fresh = ctx.agentWorktree(repo, 'fresh-task');

    // Item 1's vault: the same summary as today's and yesterday's, so the panel shows it at any hour.
    const vault = path.join(ctx.paths.root, 'vault');
    const now = new Date();
    for (const d of [now, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12)]) {
      const f = path.join(vault, 'Mako', 'Summaries', `${localDate(d)}.md`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, summaryNote(localDate(d)));
    }

    // Item 4's crew: a Builder pane with a task, and a Plain Claude pane with one (it can't take it).
    ctx.writeJson(path.join(ctx.userData(), 'crew-presets.json'), { schemaVersion: 1, crews: [{
      id: 'e2e-crew', label: 'E2E crew', panes: [
        { role: 'builder', name: 'Tests', task: CREW_TASK },
        { role: 'plain', cli: 'claude', name: 'Plain', task: 'A plain pane task' },
      ] }] });
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, vaultDir: vault, authority: 'medium' });
    // Item 7's merges: twelve in S62's store (merge-history.json), with numbers no real merge has, so
    // the brain tab's right panel has a history to open.
    const DAY_MS = 24 * 60 * 60 * 1000;
    ctx.writeJson(path.join(ctx.userData(), 'merge-history.json'), { version: 1, records: Array.from({ length: 12 }, (_, i) => {
      const at = new Date(now.getTime() - (12 - i) * DAY_MS).toISOString();
      return { repo: 'ABlueAI/AgentCommandCenter', number: 9000101 + i, mergeSha: (i + 1).toString(16).repeat(40), mergedAt: at,
        title: `S62: a made-up merge ${i + 1}`, branch: `claude/s62-e2e-shark-${i + 1}`, session: 'S62', recordedAt: at };
    }) });
    // A Builder pane runs the deployed builder role, as on Blue's PC: deploy the roles into the
    // scenario's own profile with scripts/sync-roles.ps1, as cut-check-scenarios.js's page-reader
    // scenario does (Windows only, like item 4).
    if (process.platform === 'win32') {
      const script = path.join(__dirname, '..', '..', 'scripts', 'sync-roles.ps1');
      const r = helpers.spawnSync(helpers.path('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { encoding: 'utf8', timeout: 60000, windowsHide: true, env: Object.assign({}, process.env, { USERPROFILE: ctx.paths.home }) });
      ctx.check('4: sync-roles.ps1 deployed the builder role into the scenario profile',
        r.status === 0 && fs.existsSync(path.join(ctx.paths.home, '.claude', 'agents', 'builder.md')),
        `exit ${r.status}: ${String(r.stderr || r.stdout || (r.error && r.error.message) || '').slice(0, 300)}`);
    }

    const m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp'), softwareGl: true });

    // ---- 3. Finished with no gh ----
    await m.page.click('.tab[data-tab="agents"]');
    const finishedHead = '#agentList .agent-group-head[data-group="finished"]';
    const headUp = await m.waitFor((sel) => !!document.querySelector(sel), finishedHead, 'the Finished group', STEP_MS).then(() => true, () => false);
    ctx.check('3: the agent list has a Finished group, with gh not signed in', headUp,
      await m.page.evaluate(() => (document.getElementById('agentList') || {}).textContent || 'no list'));
    if (headUp) {
      const open = await m.page.evaluate((sel) => document.querySelector(sel).getAttribute('aria-expanded'), finishedHead);
      if (open !== 'true') await m.page.click(finishedHead);
      const rows = await m.page.$$eval('#agentList .agent-group .agent-group-body', (ns) => ns.map((n) => n.textContent));
      ctx.check('3: the merged worktree is under Finished', rows.some((t) => /done-task/.test(t)), JSON.stringify(rows));
      ctx.check('3: the fresh worktree (no commits of its own) is not', !rows.some((t) => /fresh-task/.test(t)), JSON.stringify(rows));
    }
    const live = await m.page.$$eval('#agentList .agent-live', (ns) => ns.map((n) => n.textContent).join(' '));
    ctx.check('3: the fresh worktree stays in the live list', /fresh-task/.test(live), live);
    const note = await m.page.evaluate(() => { const n = document.getElementById('agentPrsNote'); return n ? n.textContent : ''; });
    ctx.check('3: one plain line in the list says GitHub could not be read, and Finished comes from git',
      /GitHub could not be reached\. Finished, and merged PRs. titles, still come from git\./.test(note), note || 'no line');
    await shot(m, 'four-3-finished.png');
    void fresh;

    // ---- 4. a crew pane's task ----
    // A crew makes new worktrees through scripts/new-agent.ps1, which needs Windows PowerShell (Mako
    // knows no powershell off Windows), so this part runs on Windows only: CI's e2e job runs it.
    if (process.platform !== 'win32') {
      process.stdout.write('    - 4: skipped off Windows (new-agent runs Windows PowerShell); CI runs it on Windows\n');
    } else {
    await m.page.click('#newAgent');
    const crewUp = await m.waitFor(() => { const r = document.getElementById('crewRow'); return !!r && !r.classList.contains('hidden'); }, null, 'the crew row', STEP_MS).then(() => true, () => false);
    ctx.check('4: the New Agent dialog shows the saved crew', crewUp);
    const hint = await m.page.evaluate(() => (document.getElementById('crewHint') || {}).textContent || '');
    ctx.check('4: before launch, the Plain pane says it opens without its task', /Plain claude "Plain": A plain pane task \(opens without its task\)/.test(hint), hint);
    const before = calls().length;
    if (crewUp) await m.page.click('#crewLaunch');
    const end = Date.now() + STEP_MS * 2;
    while (calls().length < before + 2 && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
    const two = calls().slice(before);
    const builder = two[0];
    const plain = two[1];
    ctx.check('4: the crew started both panes', two.length === 2, JSON.stringify(two.map((c) => c.argv)));
    ctx.check('4: the Builder pane got its task as its opening message', !!builder && builder.argv.includes(CREW_TASK), builder ? builder.argv.join(' ') : 'no call');
    ctx.check('4: the Plain pane got no opening message', !!plain && !plain.argv.includes('A plain pane task'), plain ? plain.argv.join(' ') : 'no call');
    await m.page.click('.tab[data-tab="terminals"]');
    // xterm draws on a canvas, so the pane's text is read from each terminal's own buffer.
    const printed = await m.waitFor((task) => [...terms.values()].some((t) => {
      const b = t && t.term && t.term.buffer && t.term.buffer.active;
      if (!b) return false;
      let text = '';
      // A long line wraps onto the next rows (isWrapped): those join with no break and keep their spaces.
      for (let i = 0; i < b.length; i += 1) {
        const l = b.getLine(i);
        const next = b.getLine(i + 1);
        const wraps = !!(next && next.isWrapped);
        if (l) text += l.translateToString(!wraps) + (wraps ? '' : '\n');
      }
      return text.includes(`opening message "${task}"`);
    }), CREW_TASK, 'the pane\'s line', STEP_MS)
      .then(() => true, () => false);
    ctx.check('4: the pane shows the opening message it started with', printed);
    await shot(m, 'four-4-crew-task.png');
    }

    // ---- 1. the whole summary ----
    await m.page.click('#makoTab-brain');
    await m.waitFor(() => { const t = document.getElementById('makoTab-brain'); return !!t && t.getAttribute('aria-selected') === 'true'; }, null, 'the brain tab', STEP_MS);
    await m.page.click('#makoShark');
    const knowsUp = await m.waitFor(() => { const k = document.getElementById('makoKnows'); return !!k && !k.hidden && !!k.querySelector('[data-section="summary"] li'); }, null, 'the panel', STEP_MS).then(() => true, () => false);
    ctx.check('1: the Mako button opens "What Mako knows" (the keyboard way stays)', knowsUp);
    const sum = await m.page.evaluate(() => [...document.querySelectorAll('#makoKnows [data-section="summary"] .mk-knows-list > li .mk-knows-text')].map((n) => ({ text: n.textContent, heading: n.getAttribute('role') === 'heading' })));
    ctx.check(`1: all ${SUMMARY_LINES} lines of the summary are shown`, sum.length === SUMMARY_LINES, `${sum.length} lines`);
    // Today's summary, or yesterday's before 22:00 (the fixture writes both with their own dates).
    const heads = sum.filter((l) => l.heading).map((l) => l.text);
    const dates = [localDate(now), localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12))];
    ctx.check('1: its headings stay headings', dates.some((dt) => heads.join(' | ') === `Evening summary, ${dt} | Merged today | Still blocked`), JSON.stringify(heads));
    // Scroll the panel to the summary's last line, and check it is in view inside the panel.
    const inView = await m.page.evaluate((last) => {
      const k = document.getElementById('makoKnows');
      const n = [...k.querySelectorAll('[data-section="summary"] .mk-knows-text')].find((x) => x.textContent === last);
      if (!n) return 'missing';
      n.scrollIntoView({ block: 'center' });
      const a = k.getBoundingClientRect(); const b = n.getBoundingClientRect();
      return b.top >= a.top && b.bottom <= a.bottom ? 'in view' : `out of view (${Math.round(b.top)} vs ${Math.round(a.top)}..${Math.round(a.bottom)})`;
    }, LAST_LINE);
    ctx.check('1: the last line ("Still blocked") scrolls into view inside the panel', inView === 'in view', inView);
    await shot(m, 'four-1-whole-summary.png');
    await m.page.click('#makoShark');
    await m.waitFor(() => document.getElementById('makoKnows').hidden === true, null, 'the panel to close', STEP_MS);

    // ---- 6. issue #873: every node inside the stage ----
    // Item 4's crew gives the stage its two live nodes (both in one row, so one sits at each edge,
    // as in the picture #873 was filed from). At 1280, 1600 and 1920 wide, with the right panel
    // open, every node's box must be inside the stage's field, and nothing may scroll sideways.
    if (process.platform !== 'win32') {
      process.stdout.write('    - 6: skipped off Windows (its panes come from item 4\'s crew); CI runs it on Windows\n');
    } else {
      const NODES = '#makoStageField .mk-node[data-task]';
      const nodesUp = await m.waitFor((sel) => document.querySelectorAll(sel).length >= 2, NODES, 'two nodes on the stage', STAGE_MS).then(() => true, () => false);
      ctx.check('6: the crew\'s two panes are nodes on the brain tab\'s stage', nodesUp,
        await m.page.evaluate((sel) => `${document.querySelectorAll(sel).length} node(s)`, NODES));
      const size = await m.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      for (const width of NODE_WIDTHS) {
        await m.page.setViewportSize({ width, height: 860 });
        // Bounded, so a stalled frame names item 6 and the width rather than the whole scenario.
        let stall;
        const r = await Promise.race([new Promise((resolve) => { stall = setTimeout(() => resolve({ error: `no frame drawn within ${STAGE_MS} ms` }), STAGE_MS); }), m.page.evaluate((sel) => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
          const field = document.getElementById('makoStageField');
          const right = document.getElementById('makoBrainRight');
          if (!field) { resolve({ error: 'no #makoStageField' }); return; }
          const f = field.getBoundingClientRect();
          const out = [];
          const nodes = [...document.querySelectorAll(sel)];
          const at = [];
          for (const n of nodes) {
            const b = n.getBoundingClientRect();
            at.push({ x: Number(n.getAttribute('data-x')), l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), full: n.querySelector('.mk-node-label') ? n.querySelector('.mk-node-label').scrollWidth <= n.querySelector('.mk-node-label').clientWidth + 1 || Math.round(b.width) >= 219 : true });
            if (b.left < f.left - 1 || b.right > f.right + 1 || b.top < f.top - 1 || b.bottom > f.bottom + 1) {
              out.push(`"${n.textContent.trim().slice(0, 40)}" ${Math.round(b.left)}..${Math.round(b.right)} x ${Math.round(b.top)}..${Math.round(b.bottom)}, field ${Math.round(f.left)}..${Math.round(f.right)} x ${Math.round(f.top)}..${Math.round(f.bottom)}`);
            }
          }
          resolve({ nodes: nodes.length, out, at, rightOpen: !!right && !right.hidden && right.getBoundingClientRect().width > 0, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 });
        }))), NODES)]).finally(() => clearTimeout(stall));
        ctx.check(`6: at ${width} wide every node is drawn inside the stage (${r.nodes || 0} nodes)`, !r.error && r.nodes >= 2 && r.out.length === 0, r.error || r.out.join(' | '));
        // The case #873 was filed from must be on screen, or the check above proves nothing: a node
        // placed near each edge (layoutItems puts two nodes in one row at 0.06 and 0.94).
        const xs = (r.at || []).map((a) => a.x);
        ctx.check(`6: at ${width} wide a node sits near each edge (x up to 0.1 and from 0.9), as in #873`, xs.some((x) => x <= 0.1) && xs.some((x) => x >= 0.9), JSON.stringify(r.at || r.error));
        // And no node covers another (Codex on #883: the later one would paint over its label and
        // take its clicks).
        const at = r.at || [];
        const overlaps = [];
        for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
          if (at[i].l < at[j].r - 1 && at[j].l < at[i].r - 1 && at[i].t < at[j].b - 1 && at[j].t < at[i].b - 1) overlaps.push(`${i} and ${j}`);
        }
        ctx.check(`6: at ${width} wide no node covers another`, at.length >= 2 && overlaps.length === 0, `${overlaps.join(', ')} ${JSON.stringify(at)}`);
        // And a node near the right edge keeps its own width: its label is not squeezed short.
        ctx.check(`6: at ${width} wide no node's label is squeezed short by the edge`, (r.at || []).length >= 2 && r.at.every((a) => a.full), JSON.stringify(r.at || r.error));
        ctx.check(`6: at ${width} wide the right panel is open and the window doesn't scroll sideways`, !r.error && r.rightOpen && !r.sideways, JSON.stringify(r));
        if (width === NODE_WIDTHS[0]) await shot(m, 'six-stage-nodes.png');
      }
      await m.page.setViewportSize(size);
    }

    // ---- 2. a click on the shark's body ----
    const drawn = await m.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, null, 'the shark renderer', STEP_MS).then(() => true, () => false);
    ctx.check('2: the shark renderer started (WebGL is available)', drawn,
      await m.page.evaluate(() => (document.getElementById('makoSharkNote') || {}).textContent || ''));
    // A point on the shark's body now (it swims), by the renderer's own hit test, or null.
    const findBody = () => m.page.evaluate(() => {
      const c = document.querySelector('.mk-shark-canvas');
      const r = c.getBoundingClientRect();
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      // From the middle outwards, so the point is well inside the body, not on a fin's edge.
      for (let d = 0; d < Math.max(r.width, r.height) / 2; d += 6) {
        for (const [x, y] of [[cx + d, cy], [cx - d, cy], [cx, cy + d], [cx, cy - d]]) {
          if (document.elementFromPoint(x, y) === c && sharkRenderer.hitShark(x, y)) return { x, y };
        }
      }
      return null;
    });
    if (drawn) {
      // Find a point on the shark's body and one on empty water, with the renderer's own hit test.
      const points = await m.page.evaluate(() => {
        const c = document.querySelector('.mk-shark-canvas');
        const r = c.getBoundingClientRect();
        let body = null;
        let water = null;
        for (let y = r.top + 4; y < r.bottom - 4 && !body; y += 6) {
          for (let x = r.left + 4; x < r.right - 4; x += 6) {
            const top = document.elementFromPoint(x, y);
            if (top !== c) continue;
            if (sharkRenderer.hitShark(x, y)) { body = { x, y }; break; }
            if (!water) water = { x, y };
          }
        }
        return { body, water };
      });
      ctx.check('2: a point on the shark\'s body and one on empty water were found', !!points.body && !!points.water, JSON.stringify(points));
      if (points.water) {
        await m.page.mouse.click(points.water.x, points.water.y);
        await new Promise((r) => setTimeout(r, 700));
        ctx.check('2: a click on empty water does not open the panel', await m.page.evaluate(() => document.getElementById('makoKnows').hidden === true));
      }
      if (points.body) {
        const near = await findBody();
        if (near) { await m.page.mouse.move(near.x - 1, near.y); await m.page.mouse.move(near.x, near.y); }
        ctx.check('2: the pointer shows a hand over the shark', await m.page.evaluate(() => getComputedStyle(document.querySelector('.mk-shark-canvas')).cursor === 'pointer'));
        await m.page.mouse.dblclick(points.body.x, points.body.y);
        await new Promise((r) => setTimeout(r, 700));
        ctx.check('2: a double-click (the view reset) does not open it', await m.page.evaluate(() => document.getElementById('makoKnows').hidden === true));
        await m.page.mouse.move(points.body.x, points.body.y);
        await m.page.mouse.down();
        await m.page.mouse.move(points.body.x + 60, points.body.y + 20, { steps: 5 });
        await m.page.mouse.up();
        await new Promise((r) => setTimeout(r, 700));
        ctx.check('2: a drag that turns the shark does not open it', await m.page.evaluate(() => document.getElementById('makoKnows').hidden === true));
        // The drag turned the shark: find the body again, then click it.
        const again = await findBody();
        if (again) await m.page.mouse.click(again.x, again.y);
        const opened = await m.waitFor(() => document.getElementById('makoKnows').hidden === false, null, 'the panel', 5000).then(() => true, () => false);
        ctx.check('2: a click on the shark\'s body opens "What Mako knows"', !!again && opened, JSON.stringify(again));
        await m.page.evaluate(() => { document.getElementById('makoKnows').scrollTop = 0; });
        await shot(m, 'four-2-shark-click.png');
      }
    }
    // ---- 7. the merged-work history and the shark (#1050) ----
    // The way Blue does it: open the history in the right panel, read on to its end with the wheel,
    // then click the shark, with nothing scrolled back first. Then the same with the history folded.
    if (drawn) {
      const closeKnows = async () => {
        if (await m.page.evaluate(() => document.getElementById('makoKnows').hidden)) return;
        await m.page.click('#makoShark');
        await m.waitFor(() => document.getElementById('makoKnows').hidden === true, null, 'the panel to close', STEP_MS);
      };
      const where = () => m.page.evaluate(() => {
        const box = (sel) => { const n = document.querySelector(sel); if (!n) return null; const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); };
        const scrolled = [];
        for (let n = document.querySelector('.mk-shark-canvas'); n; n = n.parentElement) if (n.scrollTop) scrolled.push(`${n.id || n.className} ${Math.round(n.scrollTop)}`);
        return JSON.stringify({ shark: box('.mk-shark-canvas'), right: box('#makoBrainRight'), scrolled });
      });
      await closeKnows();
      const historyUp = await m.waitFor(() => !!document.getElementById('makoHistoryMore'), null, 'the merged-work history', 60000).then(() => true, () => false);
      ctx.check('7: the right panel offers the merged-work history', historyUp, await m.page.evaluate(() => (document.getElementById('makoRightHistory') || {}).textContent || 'no history'));
      for (const state of historyUp ? ['open', 'closed'] : []) {
        await m.page.click('#makoHistoryMore');
        if (state === 'open') await m.page.click('#makoRightHistoryList li[data-session="S62"] > button');
        const shown = await m.page.evaluate(() => !!document.getElementById('makoRightHistorySession'));
        ctx.check(`7 (history ${state}): it is ${state}`, shown === (state === 'open'));
        const r = await m.page.evaluate(() => { const b = document.getElementById('makoBrainRight').getBoundingClientRect(); return { x: (b.left + b.right) / 2, y: (Math.max(b.top, 0) + Math.min(b.bottom, innerHeight)) / 2 }; });
        await m.page.mouse.move(r.x, r.y);
        // Wheel until the panel (or, before #1050's fix, the page) has settled: a redraw every 5 s can
        // cut one smooth scroll short, so one wheel isn't enough.
        for (let i = 0, last = null; i < 8; i += 1) {
          await m.page.mouse.wheel(0, 5000);
          await new Promise((done2) => setTimeout(done2, 500));
          const at = await m.page.evaluate(() => { const b = document.getElementById('makoBrainRight'); return `${Math.round(b.scrollTop)} ${Math.round(b.parentElement.parentElement.scrollTop)} ${b.scrollHeight}`; });
          if (at === last) break;
          last = at;
        }
        const body = await findBody();
        ctx.check(`7 (history ${state}): the shark's body is there to click after reading the panel to its end`, !!body, await where());
        if (!body) continue;
        const page = await m.page.evaluate(() => { const f = document.querySelector('.mk-brain').parentElement; const r = document.getElementById('makoBrainRight'); return { spill: f.scrollHeight - f.clientHeight, atEnd: r.scrollHeight - r.clientHeight - r.scrollTop <= 2, scrolls: r.scrollHeight > r.clientHeight }; });
        ctx.check(`7 (history ${state}): the right panel scrolled by itself to its end, and the tab around it has nothing to scroll`, page.scrolls && page.atEnd && page.spill <= 0, JSON.stringify(page));
        await m.page.mouse.click(body.x, body.y);
        const opened = await m.waitFor(() => document.getElementById('makoKnows').hidden === false, null, 'the panel', 5000).then(() => true, () => false);
        ctx.check(`7 (history ${state}): one click on it opens "What Mako knows"`, opened, JSON.stringify(body));
        await shot(m, `seven-history-${state}.png`);
        await closeKnows();
      }
    }
    // ---- 5. the stage view: hide the shark ----
    if (drawn) {
      // A plain shell pane, so the stage has a box to read and click with the shark hidden.
      await m.page.click('#makoTab-control');
      await openView(m, 'terminals');
      await m.page.click('#newTermShell');
      const paneUp = await m.waitFor(() => !!document.querySelector('#terminalGrid .xterm, #terminalDock .xterm'), null, 'a shell pane', STEP_MS).then(() => true, () => false);
      ctx.check('5: a shell pane opened, for a box on the stage', paneUp);
      await m.page.click('#makoTab-brain');
      const nodeUp = await m.waitFor(() => !!document.querySelector('#makoStageField .mk-node[data-task]'), null, 'its box on the stage', STEP_MS).then(() => true, () => false);
      ctx.check('5: the pane has its box on the stage', nodeUp);
      if (!(await m.page.evaluate(() => document.getElementById('makoKnows').hidden))) await m.page.click('#makoShark');
      const want = { shark: { shark: true, glow: true, stars: true }, glow: { shark: false, glow: true, stars: true }, stars: { shark: false, glow: false, stars: true } };
      const options = await m.page.$$eval('#makoStageLook option', (os) => os.map((o) => [o.value, o.textContent]));
      ctx.check('5: the brain tab\'s top bar offers the three choices', JSON.stringify(options) === JSON.stringify([['shark', 'Shark, stars and glow'], ['glow', 'Stars and glow'], ['stars', 'Stars only']]), JSON.stringify(options));
      for (const view of ['shark', 'glow', 'stars']) {
        await m.page.selectOption('#makoStageLook', view);
        const shown = await m.waitFor((w) => JSON.stringify(sharkRenderer.settings().show) === w, JSON.stringify(want[view]), `the ${view} view`, 5000).then(() => true, () => false);
        ctx.check(`5 (${view}): the drawing takes it`, shown, JSON.stringify(await m.page.evaluate(() => sharkRenderer.settings().show)));
        // The stage's top bar keeps every control inside the stage (it wraps rather than spill).
        const inside = await m.page.evaluate(() => {
          const s = document.getElementById('makoStage').getBoundingClientRect();
          return [...document.querySelectorAll('#makoStage .mk-stage-top > *')].every((n) => { const r = n.getBoundingClientRect(); return r.left >= s.left - 1 && r.right <= s.right + 1; });
        });
        ctx.check(`5 (${view}): the top bar's controls stay inside the stage`, inside);
        // The picture shows the picker in the stage's top bar, above the stage.
        await m.page.evaluate(() => document.getElementById('makoStageLook').scrollIntoView({ block: 'start' }));
        await new Promise((r) => setTimeout(r, 600));
        await shot(m, `five-${view}.png`);
        // The same scan of the canvas finds the body with the shark shown, and none with it hidden.
        const hit = await m.page.evaluate(() => {
          const r = document.querySelector('.mk-shark-canvas').getBoundingClientRect();
          let tried = 0;
          for (let y = r.top + 4; y < r.bottom - 4; y += 6) for (let x = r.left + 4; x < r.right - 4; x += 6) { tried += 1; if (sharkRenderer.hitShark(x, y)) return { found: true, tried }; }
          return { found: false, tried };
        });
        if (view === 'shark') { ctx.check('5 (shark): the scan finds the shark\'s body to click', hit.found === true, JSON.stringify(hit)); continue; }
        ctx.check(`5 (${view}): the hidden shark has no body to click`, hit.found === false && hit.tried > 1000, JSON.stringify(hit));
        // The Mako button: one visible click opens "What Mako knows", a second closes it.
        const visible = await m.page.isVisible('#makoShark');
        await m.page.click('#makoShark');
        const opened = await m.waitFor(() => document.getElementById('makoKnows').hidden === false, null, 'the panel', 5000).then(() => true, () => false);
        ctx.check(`5 (${view}): the Mako button shows and one click on it opens "What Mako knows"`, visible && opened);
        await m.page.click('#makoShark');
        const closed = await m.waitFor(() => document.getElementById('makoKnows').hidden === true, null, 'the panel to close', 5000).then(() => true, () => false);
        ctx.check(`5 (${view}): a second click on the Mako button closes it`, closed);
        if (nodeUp) {
          // The box is on top where it is drawn (nothing covers it) and a click focuses it.
          const top = await m.page.evaluate(() => {
            const n = document.querySelector('#makoStageField .mk-node[data-task]');
            const r = n.getBoundingClientRect();
            const at = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            return !!at && n.contains(at) && r.width > 40 && r.height > 16;
          });
          ctx.check(`5 (${view}): the pane's box is on top and readable`, top);
          // Back to Right now first, so the click below is what brings the box into focus.
          if (await m.page.$('[data-action="backToRightNow"]')) await m.page.click('[data-action="backToRightNow"]');
          const unfocused = await m.waitFor(() => !document.querySelector('#makoStageField .mk-node-focus'), null, 'no box in focus', 5000).then(() => true, () => false);
          ctx.check(`5 (${view}): before the click no box is in focus`, unfocused);
          await m.page.click('#makoStageField .mk-node[data-task]');
          const focused = await m.waitFor(() => !!document.querySelector('#makoStageField .mk-node-focus'), null, 'the box in focus', 5000).then(() => true, () => false);
          ctx.check(`5 (${view}): a click on the box brings it into focus`, focused);
        }
      }
      // Reduced motion: a change still redraws once, then the picture holds still.
      await m.page.emulateMedia({ reducedMotion: 'reduce' });
      await m.page.selectOption('#makoStageLook', 'shark');
      // An element screenshot captures whatever covers the canvas, and a focused box's words can
      // change over it, so the pictures mask the boxes and the top bar (Playwright paints them one
      // flat colour) and the pointer stays off the stage: what is compared is the canvas itself.
      await m.page.mouse.move(1, 1);
      await new Promise((r) => setTimeout(r, 800));
      const cover = { mask: [m.page.locator('#makoStageField .mk-node'), m.page.locator('#makoStage .mk-stage-top')], timeout: 10000 };
      const canvas = m.page.locator('.mk-shark-canvas');
      const a = await canvas.screenshot(cover);
      await m.page.selectOption('#makoStageLook', 'stars');
      await new Promise((r) => setTimeout(r, 800));
      const b = await canvas.screenshot(cover);
      await new Promise((r) => setTimeout(r, 1500));
      const c = await canvas.screenshot(cover);
      ctx.check('5: under reduced motion a change of view still redraws', !a.equals(b));
      ctx.check('5: under reduced motion the stars-only picture holds still', b.equals(c));
      await m.page.emulateMedia({ reducedMotion: null });

      // ---- 6. the inner glow, set on the Settings page (Blue, 2026-12-19: "so i can set the
      // internal glow color and appearance to be hidden /100% transparent") ----
      await m.page.selectOption('#makoStageLook', 'shark');
      await m.page.mouse.move(1, 1);
      const glowShot = async () => { await new Promise((r) => setTimeout(r, 800)); return canvas.screenshot(cover); };
      const before = await glowShot();
      await shot(m, 'six-glow-dusk.png');
      const openSettings = async () => {
        await m.page.click('#makoSettingsOpen');
        await m.waitFor(() => !document.getElementById('makoSettings').hidden, null, 'the Settings page', 5000);
        await m.page.evaluate(() => document.getElementById('makoSettings-shark').scrollIntoView({ block: 'start' }));
      };
      const closeSettings = async () => {
        await m.page.click('#makoSettingsClose');
        await m.waitFor(() => document.getElementById('makoSettings').hidden, null, 'the Settings page to close', 5000);
        await m.page.mouse.move(1, 1);
      };
      const core = () => m.page.evaluate(() => { const s = sharkRenderer.settings(); return { hot: s.hot, deep: s.deep, core: s.core }; });
      await openSettings();
      const inputs = await m.page.evaluate(() => ['makoSharkGlowHot', 'makoSharkGlowDeep', 'makoSharkGlowStrength'].map((id) => { const n = document.getElementById(id); return n ? [n.type, n.value] : null; }));
      ctx.check('6: the Shark section has the glow\'s two colours and its strength, on Dusk\'s', JSON.stringify(inputs) === JSON.stringify([['color', '#ffb04a'], ['color', '#ff5a6a'], ['range', '100']]), JSON.stringify(inputs));
      await m.page.fill('#makoSharkGlowStrength', '0');
      const hidden = await m.waitFor(() => sharkRenderer.settings().core === 0, null, 'core 0', 5000).then(() => true, () => false);
      const said = await m.page.textContent('#makoSharkGlowStrengthText');
      ctx.check('6: strength 0 on the real slider reaches the running shark (core 0) and says hidden', hidden && said === '0% (hidden)', `${JSON.stringify(await core())} ${said}`);
      await shot(m, 'six-settings.png');
      await closeSettings();
      const off = await glowShot();
      await shot(m, 'six-glow-hidden.png');
      ctx.check('6: with the glow at 0% the shark is drawn differently from Dusk\'s glow', !before.equals(off));
      await openSettings();
      await m.page.fill('#makoSharkGlowStrength', '150');
      await m.page.fill('#makoSharkGlowHot', '#40a8ff');
      await m.page.fill('#makoSharkGlowDeep', '#7a3cff');
      const blue = await m.waitFor(() => { const s = sharkRenderer.settings(); return s.hot === '#40a8ff' && s.deep === '#7a3cff' && s.core === 1.13; }, null, 'the blue glow', 5000).then(() => true, () => false);
      ctx.check('6: the colour pickers and 150% reach the running shark', blue, JSON.stringify(await core()));
      await closeSettings();
      const coloured = await glowShot();
      await shot(m, 'six-glow-blue.png');
      ctx.check('6: the blue glow is drawn differently from the hidden one', !coloured.equals(off));
      // Back to stars only, the view 5's restart check expects.
      await m.page.selectOption('#makoStageLook', 'stars');
      await new Promise((r) => setTimeout(r, 400));
    }
    const pageErrors = m.pageErrors.slice();
    ctx.check('no uncaught error in the page', pageErrors.length === 0, pageErrors.join(' | '));
    await m.close();
    if (drawn) {
      // 5: the choice holds after a restart.
      let stored = null;
      try { stored = ctx.readSettings().uiSharkView; } catch (e) { stored = `unreadable: ${e.message}`; }
      ctx.check('5: settings.json holds uiSharkView "stars"', stored === 'stars', stored);
      const m2 = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp'), softwareGl: true });
      await m2.page.click('#makoTab-brain');
      const held = await m2.waitFor(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer && document.getElementById('makoStageLook').value === 'stars'
        && sharkRenderer.settings().show.shark === false && sharkRenderer.settings().show.glow === false, null, 'the saved view', STEP_MS).then(() => true, () => false);
      ctx.check('5: after a restart the brain tab opens on stars only, and the shark is drawn that way', held);
      let glow = null;
      try { glow = ctx.readSettings().uiSharkGlow; } catch (e) { glow = `unreadable: ${e.message}`; }
      ctx.check('6: settings.json holds the blue glow at 150%', JSON.stringify(glow) === JSON.stringify({ hot: '#40a8ff', deep: '#7a3cff', strength: 150 }), JSON.stringify(glow));
      const glowHeld = await m2.waitFor(() => { const s = sharkRenderer.settings(); return s.hot === '#40a8ff' && s.deep === '#7a3cff' && s.core === 1.13; }, null, 'the saved glow', STEP_MS).then(() => true, () => false);
      ctx.check('6: after a restart the shark is drawn with the saved glow', glowHeld);
      ctx.check('no uncaught error in the page after the restart', m2.pageErrors.length === 0, m2.pageErrors.join(' | '));
      await m2.close();
    }
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`screen-fixes: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const result = await runScenario(SCENARIO, opts);
  const v = verdict([result], { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nscreen fixes: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`screen-fixes crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, SUMMARY_LINES, LAST_LINE, CREW_TASK, NODE_WIDTHS, summaryNote };
