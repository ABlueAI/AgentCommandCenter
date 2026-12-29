'use strict';
// Run: node app/e2e/crash-recovery.js [--only <id>] [--artifacts <dir>] [--keep]
//
// S74: what Blue finds after Mako itself dies: a crash, or "End task" in Task Manager. Every other
// restart check closes Mako properly first, so main always got to stop its panes and write its records;
// here it never does. The real Mako, as the dev copy in a fresh `mako-e2e-*` profile (cut-checks.js's
// harness), with the stub `claude` (stubs/crash-stub.js):
//   1. Blue picks an authority level, opens two Claude panes, closes one with its ✕, and opens a + Shell;
//   2. Mako's main process alone is killed, with the panes open. Nothing is told to stop;
//   3. every program it had started (window, shells, the agent) must end by itself: one that lives on
//      keeps working unseen and holds the agent's folder open;
//   4. Mako is opened again on the same profile: it takes over the session history (no "in use"), keeps
//      the level, and offers exactly the pane that was open, as "Mako stopped unexpectedly";
//   5. Resume starts it again with its own session ID in its own folder, and a proper close then
//      records it as usual.
// A second run plants two faults (PLANTED) and must fail exactly the checks they should trip: a program
// that outlives the crash, and a record that says the pane was closed. A plant that goes unnoticed fails.
//
// On Windows the panes run the real PowerShell. Elsewhere a stand-in of that name starts the same
// commands, which is enough to work on this file; only Windows says how Windows ends the programs.
// Not covered: a power cut or a file half written at that moment (session-memory.test.js and
// settings-file.test.js cover how those files are written), a real Claude Code, and a second crash.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');
const { REASON } = require('../session-memory.js');
const { processListCommand, parseProcessRows, descendants, PROCESS_LIST_TIMEOUT_MS } = require('./close-diagnostics.js');

const STEP_MS = 20000;
const PROMPT_MS = 45000;
// How long the programs get to end after Mako was killed.
const GONE_MS = 20000;
// In the planted run one program never ends, so waiting longer only costs time.
const PLANTED_GONE_MS = 5000;
const NODE = process.platform === 'win32' ? 'node.exe' : 'node'; // the stub agent's program
const LEVEL = 'high'; // not the default (medium), so a lost setting shows
const PLANTED = Object.freeze(['nothing-left', 'offer', 'unexpected', 'resume', 'recorded', 'reopened']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(200);
  return v;
}

/** Every process now, as { pid, ppid, name }. Throws when the list can't be read: never "none left". */
function listProcesses() {
  const cmd = processListCommand(process.platform);
  const rows = parseProcessRows(helpers.execFileSync(cmd.file, cmd.args, { encoding: 'utf8', timeout: PROCESS_LIST_TIMEOUT_MS, windowsHide: true }));
  if (!rows.some((r) => r.pid === process.pid)) throw new Error('the process list is incomplete: this program is not in it');
  return rows;
}

/**
 * List the processes until `good(rows)` holds or the time is up: { rows, error }. One listing that fails
 * is tried again (PowerShell can trip over a process that ends while it is read). rows is the last list
 * that was read, or null when none was; the caller must take null as a failure, never as "none left".
 */
async function processesUntil(good, ms, list) {
  const end = Date.now() + ms;
  let rows = null;
  let error = null;
  for (;;) {
    try { rows = (list || listProcesses)(); error = null; if (good(rows)) break; } catch (e) { error = oneLine(e); }
    if (Date.now() >= end) break;
    await sleep(500);
  }
  return { rows, error };
}
async function processesNow() {
  const { rows, error } = await processesUntil(() => true, STEP_MS);
  if (!rows) throw new Error(`the process list could not be read: ${error}`);
  return rows;
}

/**
 * Which of `before` (Mako's processes just before the kill) are in `now`. A process is known by its ID
 * and name together: Windows gives a freed ID to a new program. Its parent isn't compared, because
 * outside Windows an orphan gets a new one.
 */
function leftOver(before, now) {
  return before.filter((b) => now.some((n) => n.pid === b.pid && n.name === b.name));
}

/** Did the planted run fail exactly the checks it should? Returns null, or what is wrong. */
function plantedProblem(failed, want) {
  const missed = want.filter((id) => !failed.includes(id));
  const extra = failed.filter((id) => !want.includes(id));
  if (!missed.length && !extra.length) return null;
  return [missed.length ? `not noticed: ${missed.join(', ')}` : '', extra.length ? `also failed: ${extra.join(', ')}` : ''].filter(Boolean).join('; ');
}

function installStub(ctx) {
  const calls = ctx.installClaudeStub(); // sets MAKO_E2E_CLAUDE_LOG for every launch
  const { bin, root } = ctx.paths;
  const stub = path.join(__dirname, 'stubs', 'crash-stub.js');
  if (ctx.isWindows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${stub}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${stub}" "$@"\n`, { mode: 0o755 });
    // A shell pane gets no -Command; a Claude pane's is the last argument.
    fs.writeFileSync(path.join(bin, 'powershell.exe'),
      '#!/bin/sh\n[ "$*" = "-NoLogo -NoProfile" ] && PS1="PS > " exec /bin/sh -i\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  }
  const pids = () => { try { return fs.readFileSync(path.join(root, 'claude-stub.log.pids'), 'utf8').split('\n').filter(Boolean).map(Number); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  return { calls, pids };
}

const argAfter = (argv, flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const samePath = (a, b) => {
  const f = (p) => { const r = fs.realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
  // A folder that isn't there is not the same folder: the check that asked says so with its values.
  try { return typeof a === 'string' && typeof b === 'string' && f(a) === f(b); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
const openView = async (m, tab) => {
  await m.page.click(`.tab[data-tab="${tab}"]`);
  await m.waitFor((t) => document.querySelector(`.tab[data-tab="${t}"]`).classList.contains('active'), tab, `the ${tab} view`);
};

function scenario(planted) {
  return {
    id: planted ? 'crash-recovery-planted' : 'crash-recovery',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted faults, which must be noticed: a program outlives the crash, and the open pane is recorded as closed'
      : 'Mako is killed with panes open: nothing keeps running, and the next start offers the open pane',
    async run(ctx) {
      const failed = [];
      // In the planted run a failing check is what is wanted: it is kept and judged at the end.
      const check = (id, label, ok, detail) => {
        if (!planted) return ctx.check(label, ok, detail);
        if (!ok) failed.push(id);
        process.stdout.write(`    . ${ok ? 'holds' : 'fails'}: ${label}${ok ? '' : ` (${detail})`}\n`);
        return !!ok;
      };
      const { calls, pids } = installStub(ctx);
      const alpha = ctx.repo('alpha');
      const beta = ctx.repo('beta');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: beta });
      const folder = ctx.agentWorktree(beta, 'crash-task');
      const memory = path.join(ctx.userData(), 'session-memory.json');
      const record = (id) => (fs.existsSync(memory) ? ctx.readJson(memory).records : []).find((r) => r.sessionId === id);
      const shot = async (m, name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };
      // The harness cuts a check's detail at 300 characters, so the end of Logs gets its own lines.
      const sayLog = async (m) => process.stdout.write(`      Logs end with:\n${(await m.log()).slice(-1200).replace(/^/gm, '        ')}\n`);
      const openClaude = async (m) => {
        await openView(m, 'agents');
        const n = calls().length;
        await m.page.click('#agentGrid [data-act="claude"]');
        await until(() => calls().length > n && pids().length > n);
        const id = calls()[n] && argAfter(calls()[n].argv, '--session-id');
        await until(() => id && record(id));
        return { id, pid: pids()[n] };
      };

      // Windows keeps the ID of a parent that is long gone, and may give that ID to Mako: a program that
      // was here before Mako started is never taken for one of Mako's.
      const already = await processesNow();

      // 1. A working Mako. These are the set-up, so a failure here ends the run.
      const m = await ctx.launch();
      await openView(m, 'terminals');
      await m.page.selectOption('#authoritySelect', LEVEL);
      const saved = await until(() => ctx.readSettings().authority === LEVEL);
      const first = await openClaude(m);
      await openView(m, 'terminals');
      await m.page.click('#terminalGrid .term-pane .x, #terminalDock .term-pane .x');
      const closed = await until(() => (record(first.id) || {}).stopReason === 'closed');
      const open = await openClaude(m);
      await openView(m, 'terminals');
      await m.page.click('#newTermShell');
      const prompt = await until(() => m.page.evaluate(() => [...terms.values()].some((t) => {
        const b = t && t.term && t.term.buffer && t.term.buffer.active;
        for (let i = 0; b && i < b.length; i += 1) { const l = b.getLine(i); if (l && /^PS .*>/.test(l.translateToString(true))) return true; }
        return false;
      })), PROMPT_MS);
      if (!ctx.check('1: a level is picked, one Claude pane was closed, and a Claude pane and a shell are open',
        saved && closed && open.id && open.pid && (record(open.id) || {}).stoppedAt === null && prompt,
        JSON.stringify({ saved: !!saved, closed: !!closed, prompt: !!prompt, pid: open.pid, stoppedAt: (record(open.id) || {}).stoppedAt }))) { await sayLog(m); return; }
      // The closed pane's agent isn't below Mako any more if only its shell ended, so it is looked for by ID.
      const alive = (rows) => leftOver([{ pid: first.pid, name: NODE }], rows).length > 0;
      const gone = await processesUntil((rows) => !alive(rows), STEP_MS);
      ctx.check('1: the agent of the closed pane has ended', !!first.pid && !!gone.rows && !alive(gone.rows), `process ${first.pid}; ${gone.error || 'still listed'}`);
      const mainPid = await m.app.evaluate(() => process.pid);
      const proc = m.app.process(); // taken now: Playwright can't give it once Mako is dead
      let outliver = null;
      if (planted) {
        outliver = helpers.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
        outliver.on('error', (e) => process.stdout.write(`    ! the planted program did not start: ${oneLine(e)}\n`));
      }
      try {
        await shot(m, 'before'); // before the list, so nothing started meanwhile is missing from it
        const now = await processesNow();
        const before = descendants(now.filter((r) => !leftOver([r], already).length), mainPid).concat(now.filter((r) => outliver && r.pid === outliver.pid));
        const names = before.map((r) => `${r.name} ${r.pid}`).join(', ');
        const shells = before.filter((r) => (ctx.isWindows ? /^powershell\.exe$/i : /^(sh|dash|bash)$/).test(r.name)).length;
        if (!ctx.check('1: Mako\'s own programs were found before the kill, the agent and the shells among them',
          before.some((r) => r.pid === mainPid) && before.some((r) => r.pid === open.pid) && shells >= (ctx.isWindows ? 2 : 1), names)) return;

        // 2. The kill: the main process alone, at once, with no chance to tidy up.
        process.kill(mainPid, 'SIGKILL');
        const died = await until(() => proc.exitCode !== null || proc.signalCode !== null);
        const left = record(open.id);
        ctx.check('2: Mako is gone and never got to say so (the pane\'s record is still open)', died && !!left && left.stoppedAt === null,
          JSON.stringify({ died: !!died, exitCode: proc.exitCode, signal: proc.signalCode, stoppedAt: left && left.stoppedAt }));

        // 3. What it had started.
        const goneMs = planted ? PLANTED_GONE_MS : GONE_MS;
        const seen = await processesUntil((rows) => !leftOver(before, rows).length, goneMs);
        const over = seen.rows ? leftOver(before, seen.rows) : before;
        check('nothing-left', `3: within ${goneMs / 1000} seconds every program Mako had started has ended`, over.length === 0,
          `${seen.error ? `last listing failed: ${seen.error}; ` : ''}still running: ${over.map((r) => `${r.name} ${r.pid}`).join(', ')}; before: ${names}`);
        if (planted) ctx.check('the planted program is what was still running, and nothing else', over.length === 1 && over[0].pid === outliver.pid, JSON.stringify(over));
      } finally {
        if (outliver) outliver.kill();
      }
      // The harness forgets this copy and checks its dialogs, then asks Playwright for a process that is
      // already dead, which throws. That throw is expected only here, after step 2 saw it die.
      await m.close().catch((e) => { if (proc.exitCode === null && proc.signalCode === null) throw e; });
      if (planted) {
        const doc = ctx.readJson(memory);
        Object.assign(doc.records.find((r) => r.sessionId === open.id), { stoppedAt: new Date().toISOString(), stopReason: 'closed' });
        ctx.writeJson(memory, doc);
      }

      // 4. The next start.
      const again = await ctx.launch();
      const offered = await again.waitFor(() => {
        const b = document.getElementById('resumeBanner');
        return !!b && !b.hidden && b.offsetParent !== null && document.getElementById('resumeBannerBtn').textContent === '1 pane to resume';
      }, null, 'the resume button').then(() => true, () => false);
      check('offer', '4: opened again, the first screen says "1 pane to resume"', offered, (await again.log()).slice(-300));
      await openView(again, 'terminals');
      const rows = await again.page.$$eval('#resumeHost .resume-row', (ns) => ns.map((n) => n.textContent));
      check('unexpected', '4: the one row names the agent\'s folder and says "Mako stopped unexpectedly"',
        rows.length === 1 && rows[0].includes(path.basename(folder)) && rows[0].includes('Mako stopped unexpectedly'), JSON.stringify(rows));
      const log = await again.log();
      check('history', '4: it took over the session history the killed Mako held', ![REASON.PROFILE_BUSY, REASON.PROFILE_LOCK_FAILED].some((why) => (log + again.mainOut).includes(why)), log.slice(-300));
      const kept = await again.page.evaluate(() => ({ level: document.getElementById('authoritySelect').value, repo: document.getElementById('repoSelect').value }));
      check('settings', '4: the picked level and repository are still set', kept.level === LEVEL && samePath(kept.repo, beta) && !samePath(kept.repo, alpha), JSON.stringify(kept));
      await shot(again, 'after');

      // 5. Resume.
      const n = calls().length;
      if (rows.length) await again.page.locator('#resumeHost button:text-is("Resume")').first().click();
      if (rows.length) await until(() => calls().length > n);
      const call = calls()[n];
      check('resume', '5: Resume starts the agent again with its own session ID, in its own folder',
        !!call && argAfter(call.argv, '--resume') === open.id && samePath(call.cwd, folder), JSON.stringify(call || null));
      if (!call && !planted) await sayLog(again);
      await shot(again, 'resumed');
      const reopened = await until(() => (record(open.id) || {}).stoppedAt === null, call ? STEP_MS : 1);
      check('reopened', '5: its record is open again', reopened, JSON.stringify(record(open.id)));
      ctx.check('no uncaught error in the page, before or after', m.pageErrors.concat(again.pageErrors).length === 0, m.pageErrors.concat(again.pageErrors).join(' | '));
      await again.close();
      check('recorded', '5: a proper close then records it as closed with Mako', (record(open.id) || {}).stopReason === 'mako-closed', JSON.stringify(record(open.id)));
      if (planted) {
        const wrong = plantedProblem(failed, PLANTED);
        ctx.check('exactly the checks the planted faults should trip failed', wrong === null, wrong);
      }
    },
  };
}

const SCENARIOS = [scenario(false), scenario(true)];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  let chosen = SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && SCENARIOS.some((s) => s.id === argv[i + 1])) { chosen = SCENARIOS.filter((s) => s.id === argv[i + 1]); i++; }
    else { process.stderr.write(`crash-recovery: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\ncrash recovery: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`crash-recovery crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS, PLANTED, leftOver, plantedProblem, processesUntil };
