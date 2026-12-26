'use strict';
// S06 PROCESS-TREE CLEANUP (pure; main.js injects the helper launcher, platform and logger).
//
// The 1.0 limitation (docs/RELEASE-NOTES-1.0.md, "Leftover processes"): closing a pane or Mako could
// leave claude.exe or node.exe running. node-pty's Windows kill() lists the console's processes from
// a forked helper (asynchronously, up to 5 s) and only then kills them one by one. Two holes follow:
//   1. On quit, Electron exits before that list arrives, so only the shell is killed.
//   2. A descendant without that console (a detached node.exe, an MCP server) is never on the list.
// The fix is Windows' own taskkill, which walks the parent-PID tree from the pane's shell:
// `taskkill /T /F /PID <shell pid>`. It must run while the shell is still alive, because /T finds
// descendants through it, so callers run this BEFORE pty.kill().
//
// Hardening: taskkill is run by its absolute System32 path (never a PATH lookup, so a planted
// taskkill.exe in a worktree can't be picked up), with execFile (no shell), and every PID must be a
// positive safe integer. A process whose parent already exited is no longer in the tree; that gap is
// recorded in the S06 PR. Every outcome is logged; nothing is swallowed silently.
function isPid(value) { return Number.isSafeInteger(value) && value > 0; }

// Mako start-up fix (4): signal 0 only tests a PID. ESRCH means it is gone and EPERM that it exists
// but isn't ours to signal; any other error is thrown, so the caller logs that the check failed
// instead of reading it as "stopped".
function pidIsRunning(pid, kill) {
  try { kill(pid, 0); return true; }
  catch (e) {
    if (e && e.code === 'ESRCH') return false;
    if (e && e.code === 'EPERM') return true;
    throw e;
  }
}

// ['/T', '/F', '/PID', '123', '/PID', '456'], or null when no valid PID is given.
function taskkillArgs(pids) {
  const list = [...new Set((pids || []).filter(isPid))];
  if (list.length === 0) return null;
  const args = ['/T', '/F'];
  for (const pid of list) args.push('/PID', String(pid));
  return args;
}

// #776: the callers of killTree other than a pane close, each with the label its log lines use.
const CALLERS = Object.freeze({
  'video-scout': Object.freeze({ where: 'Video Scout', noun: '1 process', fallback: 'its direct child kill' }),
  'replay': Object.freeze({ where: 'Composer replay', noun: '1 process', fallback: 'its direct child kill' }),
});

function createProcessTreeKiller(deps) {
  const platform = deps && deps.platform;
  const resolveTaskkill = deps && deps.resolveTaskkill;
  const execFile = deps && deps.execFile;
  const execFileSync = deps && deps.execFileSync;
  const log = (deps && deps.log) || (() => {});
  // Mako start-up fix (4): whether a PID still names a live process (signal 0 only tests; it kills
  // nothing). Injected in the tests.
  const isRunning = (deps && deps.isRunning) || ((pid) => pidIsRunning(pid, process.kill));
  if (typeof platform !== 'string') throw new Error('process-tree: platform must be a string.');
  if (typeof execFile !== 'function' || typeof execFileSync !== 'function') {
    throw new Error('process-tree: execFile and execFileSync must be functions.');
  }
  const windows = platform === 'win32';
  if (windows && typeof resolveTaskkill !== 'function') throw new Error('process-tree: resolveTaskkill is required.');
  const opts = { windowsHide: true };

  // Returns { args } when taskkill should run, or { skip } with a constant reason.
  function plan(pids) {
    if (!windows) return { skip: 'not-windows' };
    const args = taskkillArgs(pids);
    if (!args) return { skip: 'no-valid-pid' };
    return { args };
  }
  // #776: a successful kill is routine, so its line avoids the Logs tab's error words ("killed" is
  // one, app/main-log-level.js) and shows as "[main]"; an already-exited process is routine too.
  // A taskkill failure keeps its error words. `noun` names what was stopped: panes, or one process
  // for a caller that isn't a pane (a Video Scout run, a Composer replay command).
  function note(where, count, err, noun, fallback) {
    // taskkill exits 128 when a PID is already gone; that is a clean outcome, not a failure.
    const code = err && typeof err.status === 'number' ? err.status : (err && err.code);
    const what = noun || `${count} pane(s)`;
    if (!err) log(`[process-tree] ${where}: process tree stopped for ${what}`);
    else if (code === 128) log(`[process-tree] ${where}: already exited (${what})`);
    else log(`[process-tree] ${where}: taskkill FAILED (${String(code || 'error').slice(0, 40)}); falling back to ${fallback || 'pty.kill()'} only`);
  }

  // #776: a caller other than a pane close names itself (Video Scout, the Composer replay), so its line doesn't
  // say "pane close" or "pty.kill()". Only the labels in CALLERS are accepted; any other value is
  // logged as an error and the kill still runs, under the label "unnamed caller".
  function labelFor(caller) {
    if (caller === undefined) return { where: 'pane close' };
    if (Object.prototype.hasOwnProperty.call(CALLERS, caller)) return CALLERS[caller];
    log(`[process-tree] refused an unknown caller label (${typeof caller}); the kill still runs, logged as "unnamed caller"`, 'error');
    return { where: 'unnamed caller', noun: '1 process', fallback: "the caller's own kill" };
  }

  // Pane close: kill the pane's tree, then call `done` (the caller's pty.kill()). Off Windows, or when
  // there is nothing to run, `done` is called at once, so behaviour there is unchanged.
  function killTree(pid, done, caller) {
    const finish = typeof done === 'function' ? done : () => {};
    const p = plan([pid]);
    if (p.skip === 'not-windows') { finish(); return; }
    const { where, noun, fallback } = labelFor(caller);
    if (p.skip) {
      log(`[process-tree] ${where}: skipped (${p.skip}); ${fallback || 'pty.kill()'} only`, 'error');
      finish();
      return;
    }
    try {
      execFile(resolveTaskkill(), p.args, Object.assign({ timeout: 5000 }, opts), (err) => { note(where, 1, err, noun, fallback); finish(); });
    } catch (err) {
      note(where, 1, err, noun, fallback);
      finish();
    }
  }

  // Quit: one synchronous taskkill for every pane, because the process is about to exit and an
  // asynchronous kill would never finish. Bounded by a timeout so a hung taskkill can't hold quit.
  function killTreesSync(pids, timeoutMs) {
    const p = plan(pids);
    if (p.skip) {
      if (p.skip !== 'not-windows' && p.skip !== 'no-valid-pid') log(`[process-tree] shutdown: skipped (${p.skip}); pty.kill() only`, 'error');
      return;
    }
    const count = (p.args.length - 2) / 2;
    try {
      execFileSync(resolveTaskkill(), p.args, Object.assign({ timeout: timeoutMs || 5000, stdio: 'ignore' }, opts));
      note('shutdown', count, null);
    } catch (err) {
      if (count === 1) { note('shutdown', count, err); return; }
      // Mako start-up fix (4): with several panes, taskkill's one exit code (128 when any PID was
      // already gone) can't say whether the others stopped, so each shell is checked, and any still
      // running is named by its PID. Only the shells are checked, not their child processes, and
      // taskkill's own code stays in every failure line.
      const code = typeof err.status === 'number' ? err.status : (err && err.code);
      const codeText = String(code || 'error').slice(0, 40);
      const pids = [];
      for (let i = 3; i < p.args.length; i += 2) pids.push(Number(p.args[i]));
      let still;
      try { still = pids.filter((pid) => isRunning(pid)); }
      catch (checkErr) {
        log(`[process-tree] shutdown: taskkill FAILED (${codeText}) for ${count} pane(s) and they could not be checked (${String((checkErr && checkErr.code) || 'error').slice(0, 40)}); pty.kill() only`, 'error');
        return;
      }
      if (still.length > 0) log(`[process-tree] shutdown: taskkill FAILED (${codeText}) for ${still.length} of ${count} pane(s); still running when checked: PID ${still.join(', PID ')}; falling back to pty.kill() only`, 'error');
      // 128 (a PID already gone) with no shell left: taskkill's own clean answer, as before.
      else if (code === 128) note('shutdown', count, err);
      else log(`[process-tree] shutdown: taskkill FAILED (${codeText}) for ${count} pane(s); no pane's shell is still running, but their child processes were not checked; falling back to pty.kill() only`, 'error');
    }
  }

  return { killTree, killTreesSync };
}

module.exports = { createProcessTreeKiller, taskkillArgs, pidIsRunning, CALLERS };
