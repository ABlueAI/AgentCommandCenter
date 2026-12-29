'use strict';
// Run: node app/e2e/update-profile.js --old <folder of an older Mako> [--only <id>] [--artifacts <dir>] [--keep]
//
// S74: what Blue finds after an update. He merges, opens Mako again, and the new version reads files the
// version before it wrote. Every other restart check opens the same version twice. Two real copies of Mako
// share one fresh `mako-e2e-*` profile (cut-checks.js's harness), as the stable copy, with the stub `claude`:
//   1. the OLD one, a second checkout of this repository, is used as Blue would: an authority level, a Quick
//      Link and a build mode are set by clicks, a Claude pane is opened, and Mako is closed with it open;
//   2. the NEW one, this checkout, opens on that profile: the level, the repository, the link and the mode are
//      still there, the pane is offered, Resume brings its session back, and Logs name no saved file that
//      can't be read;
//   3. the new one changes the level, which must be saved, with the rest of the old settings kept.
// A second run damages the old files between the two (PLANTED) and must fail exactly the checks it should
// trip, with a Logs line for each damaged file. A damage that goes unnoticed fails the run.
// A third run does step 1's clicks in THIS checkout's own Mako. The next change uses them as its old ones, so
// a change that moves a button (or renames what the planted run damages) without updating them must fail
// here, not on every change after it.
//
// In CI the old one is the commit this change is merged onto (HEAD^1), so each change is checked against the
// `main` Blue has just before it. The clicks in the old Mako are the old checkout's own (its copy of `useMako`),
// so a change may move a button if it updates `useMako` too; the first change that has this file uses its own.
//
// Not covered: a jump over many versions, going back to an older Mako, keys and the safe phrase (Windows
// encrypts them for the user), agents made in the New agent window, and the vault.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const STEP_MS = 20000;
const LEVEL = 'high'; // not the default (medium), so a lost setting shows
const NEXT_LEVEL = 'minimum';
const LINK = Object.freeze({ label: 'Made-up link', url: 'https://example.com/made-up' });
const DAY_MS = 86400000;
const PLANTED = Object.freeze(['level', 'link', 'mode', 'offer', 'resume', 'logs']);
// Settings the clicks don't touch, with values that aren't the defaults (app/main.js SETTING_KEYS).
const OTHER_SETTINGS = Object.freeze({ ttsSpeed: 1.25, uiSharkLook: 'orion', agentGroupsOpen: ['finished'] });
// How Logs names each saved file it can't use. `damaged`: the planted run damages that file.
const UNUSABLE = "(could not (be )?read|couldn't read|can't be read|not recognised|unreadable|invalid|malformed|refused)";
const FILES = Object.freeze([
  { name: 'settings.json', damaged: true, says: new RegExp(`\\[(authority|settings)\\].*${UNUSABLE}`, 'i') },
  { name: 'settings.json (the look)', damaged: false, says: /\[(shell|brain)\] stored .*not recognised/i },
  { name: 'quick-links.json', damaged: true, says: new RegExp(`\\[quick-links(-ui)?\\].*${UNUSABLE}`, 'i') },
  { name: 'build-modes.json', damaged: true, says: new RegExp(`\\[build-mode\\].*${UNUSABLE}`, 'i') },
  { name: 'session-memory.json', damaged: true, says: new RegExp(`(\\[(session-memory|resume|hygiene)\\]|Session memory).*${UNUSABLE}`, 'i') },
  { name: 'the saved pane layout', damaged: false, says: /\[dockview-layout\].*refused/i },
  { name: 'pane-status-install-id', damaged: false, says: /pane status: .*(couldn't (read|save)|didn't hold a valid id)/i },
  { name: 'agent-records.json', damaged: false, says: /agent records refused/i },
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(200);
  return v;
}
const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };

/** Did the planted run fail exactly the checks it should? Returns null, or what is wrong. */
function plantedProblem(failed, want) {
  const missed = want.filter((id) => !failed.includes(id));
  const extra = failed.filter((id) => !want.includes(id));
  if (!missed.length && !extra.length) return null;
  return [missed.length ? `not noticed: ${missed.join(', ')}` : '', extra.length ? `also failed: ${extra.join(', ')}` : ''].filter(Boolean).join('; ');
}

/** The Logs lines that say a saved file can't be used, each with the file: [{ name, line }]. */
const unreadable = (log) => String(log).split('\n').flatMap((line) => FILES.filter((f) => f.says.test(line)).map((f) => ({ name: f.name, line })));
/** The damaged files Logs says nothing about. */
const unsaid = (found) => FILES.filter((f) => f.damaged && !found.some((x) => x.name === f.name)).map((f) => f.name);

/** The older checkout's `app` folder, refused when it isn't one or is this very checkout. */
function oldApp(dir) {
  if (typeof dir !== 'string' || !dir) throw new Error('--old needs the folder of an older Mako checkout');
  const app = path.join(path.resolve(dir), 'app');
  for (const f of ['main.js', path.join('e2e', 'cut-checks.js'), path.join('node_modules', 'electron')]) {
    if (!fs.existsSync(path.join(app, f))) throw new Error(`no older Mako at ${dir}: app/${f.split(path.sep).join('/')} is missing`);
  }
  if (fs.realpathSync.native(app) === fs.realpathSync.native(path.join(__dirname, '..'))) throw new Error('--old names this checkout itself, so nothing would be updated');
  return app;
}

const openView = async (m, tab) => {
  await m.page.click(`.tab[data-tab="${tab}"]`);
  await m.waitFor((t) => document.querySelector(`.tab[data-tab="${t}"]`).classList.contains('active'), tab, `the ${tab} view`);
};

/**
 * Uses a running Mako as Blue would. Run from the OLD checkout's copy of this file when it has one, so
 * its arguments and what it returns ({ sessionId }) must stay as they are.
 */
async function useMako({ ctx, m, calls, level, link, ends }) {
  await openView(m, 'terminals');
  await m.page.selectOption('#authoritySelect', level);
  if (!await until(() => ctx.readSettings('stable').authority === level)) throw new Error('the old Mako did not save the authority level');
  await m.waitFor(() => !document.getElementById('quickLinksManage').disabled, null, 'Quick Links loading');
  await m.page.click('#quickLinksManage');
  await m.page.click('#quickLinksAdd');
  const row = m.page.locator('#quickLinksRows .ql-edit-row').last();
  await row.locator('input').nth(0).fill(link.label);
  await row.locator('input').nth(1).fill(link.url);
  await m.page.click('#quickLinksSave');
  await m.waitFor((label) => Array.from(document.querySelectorAll('#quickLinksList button.ql-open')).some((n) => n.textContent === label), link.label, 'the saved Quick Link');
  await m.page.click('#makoBuildMode');
  await m.page.selectOption('#makoBuildModeSelect', 'full_tilt');
  await m.page.fill('#makoBuildModeEnds', ends);
  await m.page.click('#makoBuildModeSave');
  await m.waitFor(() => !document.getElementById('makoBuildModeDialog').open, null, 'the build mode to be saved');
  await openView(m, 'agents');
  await m.page.click('#agentGrid [data-act="claude"]');
  const sessionId = await until(() => calls()[0] && argAfter(calls()[0].argv, '--session-id'));
  const file = path.join(ctx.userData('stable'), 'session-memory.json');
  if (!await until(() => sessionId && fs.existsSync(file) && ctx.readJson(file).records.some((r) => r.sessionId === sessionId))) throw new Error('the old Mako did not record the Claude pane');
  return { sessionId };
}

/** The same files as a version with other formats might leave them. */
function damage(ctx) {
  const at = (name) => path.join(ctx.userData('stable'), name);
  ctx.writeSettings(Object.assign(ctx.readSettings('stable'), { authority: 'level-3' }), 'stable');
  // The names each version gives the part that is damaged. A change that renames one adds its new name here
  // and keeps the old: the planted run damages the old Mako's files, the clicks run this one's.
  for (const [name, keys] of [['quick-links.json', ['entries']], ['build-modes.json', ['repos']], ['session-memory.json', ['records']]]) {
    const doc = ctx.readJson(at(name));
    const key = keys.find((k) => doc[k]);
    if (!key) throw new Error(`${name} has no ${keys.join(' or ')} to damage: add its new name to damage() and keep the old one`);
    doc[`old_${key}`] = doc[key];
    delete doc[key];
    ctx.writeJson(at(name), doc);
  }
}

async function shot(ctx, m, name) {
  if (!ctx.opts.artifactsDir) return;
  fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
  await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
}

/** The folders and settings both kinds of run start from. */
function seed(ctx) {
  ctx.repo('alpha');
  const repo = ctx.repo('beta');
  const folder = ctx.agentWorktree(repo, 'update-task');
  ctx.writeSettings(Object.assign({ projectsRoot: ctx.paths.projects, selectedRepo: repo }, OTHER_SETTINGS), 'stable');
  return { repo, folder };
}
const endDate = () => new Date(Date.now() + 30 * DAY_MS).toISOString().slice(0, 10);

function installStub(ctx) {
  const calls = ctx.installClaudeStub(); // sets MAKO_E2E_CLAUDE_LOG for this copy's launches
  // Elsewhere than Windows a stand-in for PowerShell runs the same command, enough to work on this file.
  if (!ctx.isWindows) fs.writeFileSync(path.join(ctx.paths.bin, 'powershell.exe'), '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  return calls;
}

function scenario(planted) {
  return {
    id: planted ? 'update-profile-planted' : 'update-profile',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted damage, which must be noticed: the old files are in a form the new Mako can\'t read'
      : 'the new Mako opens on a profile the version before it wrote: settings, links, mode and the open pane are kept',
    async run(ctx) {
      const failed = [];
      // In the planted run a failing check is what is wanted: it is kept and judged at the end.
      const check = (id, label, ok, detail) => {
        if (!planted) return ctx.check(label, ok, detail);
        if (!ok) failed.push(id);
        process.stdout.write(`    . ${ok ? 'holds' : 'fails'}: ${label}${ok ? '' : ` (${detail})`}\n`);
        return !!ok;
      };
      const { repo, folder } = seed(ctx);

      // 1. The old Mako, by its own harness on the same folders.
      const app = oldApp(ctx.opts.old);
      const harness = require(path.join(app, 'e2e', 'cut-checks.js'));
      const own = path.join(app, 'e2e', 'update-profile.js');
      const clicks = fs.existsSync(own) ? require(own).useMako : useMako;
      if (typeof clicks !== 'function') throw new Error('the older checkout has this check but no useMako to use its Mako with');
      const old = harness.createContext(`${ctx.id}-old`, ctx.paths.root, ctx.opts);
      // When this run is timed out or closed, so is the old copy.
      Object.defineProperty(old, 'cancelled', { get: () => ctx.cancelled });
      const closeNew = ctx.closeAll;
      ctx.closeAll = async () => { await old.closeAll(); await closeNew(); };
      let sessionId;
      let before;
      const ends = endDate();
      let m0 = null;
      try {
        const calls = installStub(old);
        const m = m0 = await old.launch({ instance: 'stable' });
        before = m.title;
        ({ sessionId } = await clicks({ ctx: old, m, calls, level: LEVEL, link: LINK, ends }));
        await shot(old, m, 'done');
        await m.close();
        if (m.pageErrors.length) throw new Error(`the old Mako had an error of its own: ${m.pageErrors[0]}`);
      } catch (e) {
        // The harness only takes pictures of its own copies, so the old one's is taken here.
        if (ctx.opts.artifactsDir) { fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true }); await old.screenshotAll(ctx.opts.artifactsDir); }
        if (m0 && m0.pageErrors.length) process.stdout.write(`    ! errors in the old Mako's page: ${m0.pageErrors.join(' | ')}\n`);
        throw e;
      } finally {
        await old.closeAll();
        // Its harness kept its own list: a dialog, or a close that failed, belongs to this run.
        for (const c of old.checks) if (!c.ok) ctx.check(`the old Mako: ${c.label}`, false, c.detail);
      }
      if (planted) damage(ctx);
      const kept = ctx.readSettings('stable');
      const idFile = path.join(ctx.userData('stable'), 'pane-status-install-id');
      const installId = () => (fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8') : null);
      const oldId = installId();

      // 2. The new Mako.
      const calls = installStub(ctx);
      const m = await ctx.launch({ instance: 'stable' });
      ctx.check('two different versions of Mako ran', !!before && before !== m.title, `both say "${m.title}"`);
      process.stdout.write(`    . old: ${before}; new: ${m.title}\n`);
      const now = () => m.page.evaluate(() => ({
        level: document.getElementById('authoritySelect').value, repo: document.getElementById('repoSelect').value,
        links: Array.from(document.querySelectorAll('#quickLinksList button.ql-open')).map((n) => n.textContent),
        mode: document.getElementById('makoBuildMode').textContent,
        banner: (() => { const b = document.getElementById('resumeBanner'); return b && !b.hidden && b.offsetParent !== null ? document.getElementById('resumeBannerBtn').textContent : ''; })(),
      }));
      // Everything is read from files at start-up: wait until all of it is there, or say what is not.
      await until(async () => { const s = await now(); return s.links.length && /^Full tilt/.test(s.mode) && s.banner; }, planted ? 5000 : STEP_MS);
      const seen = await now();
      await shot(ctx, m, 'new');
      check('level', `2: the authority level is still ${LEVEL}`, seen.level === LEVEL, seen.level);
      check('repo', '2: the selected repository is still selected', path.basename(seen.repo) === path.basename(repo), seen.repo);
      check('link', '2: the Quick Link is still there', seen.links.includes(LINK.label), JSON.stringify(seen.links));
      const month = new Date(`${ends}T12:00:00`).toLocaleString('en-US', { month: 'short' });
      check('mode', '2: the build mode is still full tilt, with its end date', seen.mode.startsWith(`Full tilt to ${month} ${Number(ends.slice(8))}`), seen.mode);
      check('offer', '2: the pane that was open is offered', seen.banner === '1 pane to resume', seen.banner || 'nothing is offered');
      await openView(m, 'terminals');
      const n = calls().length;
      const button = m.page.locator('#resumeHost button:text-is("Resume")');
      const shown = await button.count();
      if (shown) { await button.first().click(); await until(() => calls().length > n); }
      const call = calls()[n];
      check('resume', '2: Resume starts it again with its own session, in its own folder', !!call && argAfter(call.argv, '--resume') === sessionId && path.basename(call.cwd) === path.basename(folder), call ? JSON.stringify(call) : shown ? `Resume was clicked, and no agent started within ${STEP_MS / 1000} seconds` : 'there is no Resume button');

      // 3. The new Mako saves into the old file.
      await m.page.selectOption('#authoritySelect', NEXT_LEVEL);
      const saved = await until(() => ctx.readSettings('stable').authority === NEXT_LEVEL);
      const after = ctx.readSettings('stable');
      const lost = Object.keys(kept).filter((k) => k !== 'authority' && JSON.stringify(kept[k]) !== JSON.stringify(after[k]));
      check('save', '3: a new level is saved, and every other setting of the old Mako is kept', saved && !lost.length, `saved: ${!!saved}; changed or lost: ${lost.join(', ') || 'none'}`);
      check('id', '3: the ID Claude Code\'s status hooks were installed under is the same', !!oldId && installId() === oldId, `${oldId} to ${installId()}`);
      // Last, so a line that comes late, or from Resume or the save, counts too.
      const lines = unreadable(`${await m.log()}\n${m.mainOut}`);
      check('logs', '3: Logs name no saved file that can\'t be read', lines.length === 0, lines.slice(0, 3).map((x) => x.line).join(' | '));
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      if (planted) {
        const wrong = plantedProblem(failed, PLANTED);
        ctx.check('exactly the checks the planted damage should trip failed', wrong === null, wrong);
        const silent = unsaid(lines);
        ctx.check('Logs name each damaged file', silent.length === 0, `nothing about: ${silent.join(', ')}`);
      }
    },
  };
}

const ownClicks = {
  id: 'update-profile-clicks',
  steps: [],
  rows: ['S74'],
  title: 'this Mako can be used by this file\'s own clicks, as the next change will do',
  async run(ctx) {
    seed(ctx);
    const calls = installStub(ctx);
    const m = await ctx.launch({ instance: 'stable' });
    const { sessionId } = await useMako({ ctx, m, calls, level: LEVEL, link: LINK, ends: endDate() });
    ctx.check('useMako works on this Mako (if not, update it: every later change needs it)', typeof sessionId === 'string' && !!sessionId, sessionId);
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
    await m.close();
    damage(ctx); // throws when a file no longer has what the planted run damages
    ctx.check('the planted run still knows how to damage this Mako\'s files', true);
  },
};

const SCENARIOS = [scenario(false), scenario(true), ownClicks];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false, old: null };
  let chosen = SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
    if (argv[i] === '--artifacts' && value) { opts.artifactsDir = path.resolve(value); i++; }
    else if (argv[i] === '--old' && value) { opts.old = value; i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && SCENARIOS.some((s) => s.id === value)) { chosen = SCENARIOS.filter((s) => s.id === value); i++; }
    else { process.stderr.write(`update-profile: unknown argument: ${argv[i]}\n`); return 2; }
  }
  try { oldApp(opts.old); } catch (e) { process.stderr.write(`update-profile: ${oneLine(e)}\n`); return 2; }
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nupdate over an old profile: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`update-profile crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS, PLANTED, useMako, oldApp, plantedProblem, unreadable, unsaid };
