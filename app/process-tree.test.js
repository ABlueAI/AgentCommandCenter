'use strict';
// Run: node app/process-tree.test.js
// Plain Node.js — no framework. Proves S06's process-tree cleanup: taskkill is run by its absolute
// System32 path with /T /F and only valid PIDs, before the caller's pty.kill(); off Windows nothing
// runs and pty.kill() happens at once; every failure is logged. On Windows (CI) it also kills a real
// tree: a node parent with a DETACHED node grandchild, the case node-pty's own kill() misses.

const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const { createProcessTreeKiller, taskkillArgs } = require('./process-tree');
const { CHANNEL, channelFor } = require('./main-log-level');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const TASKKILL = 'C:\\Windows\\System32\\taskkill.exe';

function makeKiller(over, onLog = () => {}) {
  const calls = [];
  const logs = [];
  const killer = createProcessTreeKiller(Object.assign({
    platform: 'win32',
    resolveTaskkill: () => TASKKILL,
    execFile: (exe, args, opts, cb) => { calls.push({ kind: 'async', exe, args, opts }); cb(null); },
    execFileSync: (exe, args, opts) => { calls.push({ kind: 'sync', exe, args, opts }); return ''; },
    log: (line, kind) => { logs.push(line); onLog(line, kind); },
  }, over || {}));
  return { killer, calls, logs };
}

// --- argument and path building ----------------------------------------------------------------
{
  assert(JSON.stringify(taskkillArgs([1234])) === JSON.stringify(['/T', '/F', '/PID', '1234']),
    'one PID gives /T /F /PID <pid>');
  assert(JSON.stringify(taskkillArgs([5, 6, 5])) === JSON.stringify(['/T', '/F', '/PID', '5', '/PID', '6']),
    'several PIDs are de-duplicated, one /PID each');
  assert(taskkillArgs([0, -1, 1.5, '7', NaN, undefined, null]) === null, 'non-integer, zero, negative and string PIDs are dropped');
  assert(taskkillArgs([]) === null && taskkillArgs(undefined) === null, 'no PID gives no command');
}

// --- constructor validation --------------------------------------------------------------------
{
  let threw = false;
  try { createProcessTreeKiller({ platform: 'win32', execFile() {} }); } catch { threw = true; }
  assert(threw, 'constructor throws when execFileSync is missing');
}

{
  const { throws } = require('node:assert/strict');
  throws(() => createProcessTreeKiller({ platform: null }), /platform must be a string/);
  const { killer, calls, logs } = makeKiller({
    resolveTaskkill() { throw Object.assign(new Error('missing'), { code: 'taskkill-not-found' }); },
  });
  let done = 0;
  killer.killTree(4321, () => { done += 1; });
  killer.killTreesSync([4321]);
  assert(done === 1 && calls.length === 0, 'missing taskkill path still completes pane cleanup without launching a process');
  assert(logs.length === 2 && logs.every((line) => line.includes('taskkill-not-found')),
    'both missing-path cases explain the limited cleanup');
}
{
  const { killer, logs } = makeKiller({ execFileSync: () => {
    throw Object.assign(new Error('fixture process exited'), { status: 128, code: 'FIXTURE' });
  } });
  killer.killTreesSync([4321]);
  assert(logs.length === 1 && logs[0] === '[process-tree] shutdown: already exited (1 pane(s))',
    'shutdown treats numeric exit status 128 as already exited');
}

// --- pane close: taskkill first, then pty.kill() -------------------------------------------------
{
  const { killer, calls } = makeKiller();
  const order = [];
  killer.killTree(4321, () => order.push('pty.kill'));
  assert(calls.length === 1 && calls[0].kind === 'async', 'pane close runs one asynchronous taskkill');
  assert(calls[0].exe === TASKKILL, 'it uses the absolute taskkill path');
  assert(JSON.stringify(calls[0].args) === JSON.stringify(['/T', '/F', '/PID', '4321']), 'it kills the pane shell\'s whole tree');
  assert(calls[0].opts.windowsHide === true && calls[0].opts.timeout === 5000, 'it hides the console and has a timeout');
  assert(!('shell' in calls[0].opts), 'it never asks for a shell');
  assert(order.join() === 'pty.kill', 'pty.kill() runs after taskkill finishes');
}
{
  // The tree kill must run BEFORE pty.kill(): done is not called until execFile calls back.
  let pending = null;
  const { killer } = makeKiller({ execFile: (exe, args, opts, cb) => { pending = cb; } });
  let ptyKilled = false;
  killer.killTree(99, () => { ptyKilled = true; });
  assert(ptyKilled === false, 'pty.kill() waits for taskkill (the tree is walked through the live shell)');
  pending(null);
  assert(ptyKilled === true, 'pty.kill() runs once taskkill returns');
}
{
  const { killer, logs } = makeKiller({ execFile: (exe, args, opts, cb) => cb(Object.assign(new Error('x'), { code: 128 })) });
  let done = false;
  killer.killTree(77, () => { done = true; });
  assert(done && logs.some((l) => /already exited/.test(l)), 'exit code 128 (already gone) is logged as a clean outcome');
}
{
  const { killer, logs } = makeKiller({ execFile: (exe, args, opts, cb) => cb(Object.assign(new Error('x'), { code: 1 })) });
  let done = false;
  killer.killTree(77, () => { done = true; });
  assert(done && logs.some((l) => /taskkill FAILED \(1\)/.test(l)), 'a taskkill failure is logged visibly and pty.kill() still runs');
}
{
  const { killer, logs } = makeKiller({ execFile: () => { throw new Error('spawn EACCES'); } });
  let done = false;
  killer.killTree(77, () => { done = true; });
  assert(done && logs.some((l) => /taskkill FAILED/.test(l)), 'a throwing execFile is logged and pty.kill() still runs');
}
{
  const { killer, calls, logs } = makeKiller({}, (line, kind = 'routine') => {
    assert(channelFor(line, kind) === CHANNEL.ERROR, 'a skipped pane-close taskkill is shown as a failure');
  });
  let done = false;
  killer.killTree(undefined, () => { done = true; });
  assert(done && calls.length === 0 && logs.some((l) => /skipped \(no-valid-pid\)/.test(l)),
    'a pane without a valid PID skips taskkill visibly and still calls pty.kill()');
}
{
  const channels = [];
  const { killer, calls, logs } = makeKiller(
    { resolveTaskkill() { throw Object.assign(new Error('missing'), { code: 'taskkill-not-found' }); } },
    (line, kind = 'routine') => channels.push(channelFor(line, kind)));
  let done = false;
  killer.killTree(10, () => { done = true; });
  assert(done && calls.length === 0 && logs.some((l) => /taskkill-not-found/.test(l)),
    'without SystemRoot, nothing runs, the skip is logged, and pty.kill() still runs');
  killer.killTreesSync([10]);
  assert(channels.length === 2 && channels[0] === CHANNEL.ERROR && channels[1] === CHANNEL.ERROR
    && /shutdown: taskkill FAILED \(taskkill-not-found\)/.test(logs[1]),
  'a taskkill that cannot be found is shown as a failure, at pane close and at shutdown');
}
{
  const { killer, calls, logs } = makeKiller({ platform: 'linux' });
  let done = false;
  killer.killTree(10, () => { done = true; });
  assert(done && calls.length === 0 && logs.length === 0, 'off Windows nothing runs and pty.kill() happens at once');
}

// --- #776: a successful kill is routine in Logs, and the caller names itself ----------------------
{
  // Every routine outcome goes out as a routine line (main.js's tlog default) and must show as
  // "[main]"; a failure must still show as "[main error]".
  const lines = [];
  const { killer } = makeKiller({}, (line, kind = 'routine') => lines.push({ line, channel: channelFor(line, kind) }));
  killer.killTree(4321, () => {});
  killer.killTreesSync([11, 12]);
  assert(lines.length === 2 && lines.every((l) => l.channel === CHANNEL.INFO),
    '#776: a successful kill, at pane close and at shutdown, shows as [main], not [main error]');
  assert(lines[0].line === '[process-tree] pane close: process tree stopped for 1 pane(s)',
    '#776: the pane-close line, word for word');
}
{
  const lines = [];
  const { killer } = makeKiller({ execFile: (exe, args, opts, cb) => cb(Object.assign(new Error('gone'), { status: 128 })) },
    (line, kind = 'routine') => lines.push(channelFor(line, kind)));
  killer.killTree(4321, () => {});
  assert(lines.length === 1 && lines[0] === CHANNEL.INFO, '#776: an already-exited process is routine too');
}
{
  const lines = [];
  const { killer } = makeKiller({ execFile: (exe, args, opts, cb) => cb(Object.assign(new Error('denied'), { status: 1 })) },
    (line, kind = 'routine') => lines.push(channelFor(line, kind)));
  killer.killTree(4321, () => {});
  assert(lines.length === 1 && lines[0] === CHANNEL.ERROR, '#776: a failed taskkill still shows as [main error]');
}
{
  // Every caller in CALLERS: success and already-exited lines are routine and name the caller.
  const { CALLERS } = require('./process-tree');
  const names = Object.keys(CALLERS);
  assert(names.length >= 2 && names.includes('video-scout') && names.includes('replay'), '#776: CALLERS lists Video Scout and the Composer replay');
  for (const name of names) {
    for (const [status, text] of [[null, 'process tree stopped for 1 process'], [128, 'already exited (1 process)']]) {
      const lines = [];
      const { killer, calls } = makeKiller(status === null ? {} : {
        execFile: (exe, args, opts, cb) => { calls.push(args); cb(Object.assign(new Error('gone'), { status })); },
      }, (line, kind = 'routine') => lines.push({ line, channel: channelFor(line, kind) }));
      let done = 0;
      killer.killTree(4321, () => { done += 1; }, name);
      assert(done === 1 && calls.length === 1 && lines.length === 1
        && lines[0].line === `[process-tree] ${CALLERS[name].where}: ${text}` && lines[0].channel === CHANNEL.INFO,
        `#776: ${name}, ${status === null ? 'a clean kill' : 'already exited'}: routine, names ${CALLERS[name].where}`);
    }
  }
  assert(CALLERS['video-scout'].where === 'Video Scout', '#776: a Video Scout kill names Video Scout, not a pane');
}
{
  // A Video Scout failure names Video Scout and its own fallback, never pty.kill(), as an error.
  const lines = [];
  const failing = makeKiller({ resolveTaskkill() { throw Object.assign(new Error('x'), { code: 'taskkill-not-found' }); } },
    (line, kind = 'routine') => lines.push({ line, channel: channelFor(line, kind) }));
  failing.killer.killTree(4321, () => {}, 'video-scout');
  assert(lines.length === 1 && lines[0].line.startsWith('[process-tree] Video Scout: taskkill FAILED')
    && /falling back to its direct child kill only$/.test(lines[0].line) && lines[0].channel === CHANNEL.ERROR,
    '#776: a Video Scout taskkill that cannot run names Video Scout and its own fallback, as an error');
  const skipLines = [];
  const skipped = makeKiller({}, (line, kind = 'routine') => skipLines.push({ line, channel: channelFor(line, kind) }));
  let done = 0;
  skipped.killer.killTree(-1, () => { done += 1; }, 'video-scout');
  assert(done === 1 && skipped.calls.length === 0 && skipLines.length === 1
    && skipLines[0].line === '[process-tree] Video Scout: skipped (no-valid-pid); its direct child kill only'
    && skipLines[0].channel === CHANNEL.ERROR,
    '#776: on Windows, a labelled kill with no valid PID is skipped as an error that names Video Scout');
  const offWindows = makeKiller({ platform: 'linux' });
  let offDone = 0;
  offWindows.killer.killTree(4321, () => { offDone += 1; }, 'not-a-caller');
  assert(offDone === 1 && offWindows.logs.length === 0 && offWindows.calls.length === 0,
    '#776: off Windows a kill logs nothing, even with an unknown label, as before');
}
for (const odd of ['not-a-caller', '__proto__', 'constructor', 'toString', 'hasOwnProperty', null, 42, {}]) {
  const lines = [];
  const k = makeKiller({}, (line, kind = 'routine') => lines.push({ line, channel: channelFor(line, kind) }));
  let done = 0;
  k.killer.killTree(4321, () => { done += 1; }, odd);
  const label = typeof odd === 'string' ? odd : String(odd && typeof odd);
  assert(done === 1 && k.calls.length === 1, `#776: an unknown caller label (${label}) still kills the tree`);
  assert(lines.length === 2 && lines[0].channel === CHANNEL.ERROR && /unknown caller label/.test(lines[0].line)
    && !(typeof odd === 'string' && lines[0].line.includes(odd)),
    `#776: an unknown caller label (${label}) is logged as an error, without echoing the value`);
  assert(lines[1] && lines[1].line === '[process-tree] unnamed caller: process tree stopped for 1 process',
    `#776: and the kill (${label}) is logged as "unnamed caller"`);
}
{
  const vs = require('fs').readFileSync(path.join(__dirname, 'claude-video-scout.js'), 'utf8');
  assert(/killTree\(child\.pid, \(\) => \{[\s\S]{0,400}?\}, 'video-scout'\)/.test(vs), '#776: Video Scout passes its own label to killTree');
  const rp = require('fs').readFileSync(path.join(__dirname, 'composer', 'replay', 'replay.js'), 'utf8');
  const kills = rp.match(/processTree\.killTree\(/g) || [];
  assert(kills.length === 1 && /processTree\.killTree\(child\.pid, \(\) => \{[^\n]*\}, 'replay'\)/.test(rp), '#776: the Composer replay passes its own label to killTree');
  const mainSrc = require('fs').readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(/killTree: processTree\.killTree[,\s]/.test(mainSrc), '#776: main.js hands Video Scout killTree itself, so its label is not dropped by a wrapper');
}

// --- shutdown: one synchronous taskkill for every pane -------------------------------------------
{
  const { killer, calls, logs } = makeKiller();
  killer.killTreesSync([11, 12, undefined, 13]);
  assert(calls.length === 1 && calls[0].kind === 'sync', 'shutdown runs one synchronous taskkill');
  assert(JSON.stringify(calls[0].args) === JSON.stringify(['/T', '/F', '/PID', '11', '/PID', '12', '/PID', '13']),
    'it covers every pane with a valid PID');
  assert(calls[0].opts.timeout === 5000 && calls[0].opts.stdio === 'ignore', 'it is bounded by a timeout and prints nothing');
  assert(logs.some((l) => /shutdown: process tree stopped for 3 pane/.test(l)), 'the shutdown kill is logged');
}
{
  const { killer, logs } = makeKiller({ execFileSync: () => { throw Object.assign(new Error('t'), { code: 'ETIMEDOUT' }); } });
  let threw = false;
  try { killer.killTreesSync([11]); } catch { threw = true; }
  assert(!threw && logs.some((l) => /taskkill FAILED \(ETIMEDOUT\)/.test(l)), 'a timed-out shutdown kill is logged and never throws');
}
{
  const { killer, calls } = makeKiller();
  killer.killTreesSync([]);
  assert(calls.length === 0, 'no panes, no taskkill');
}

// --- main.js wiring (source tripwires) ----------------------------------------------------------
{
  const src = require('fs').readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const kill = src.slice(src.indexOf("ipcMain.on('pty-kill'"));
  const killBody = kill.slice(0, kill.indexOf('\n});'));
  const retire = src.slice(src.indexOf('function retirePtyPane('), src.indexOf("ipcMain.on('pty-kill'"));
  assert(killBody.includes('retirePtyPane(id, sessionMemoryMod.STOP_REASON.CLOSED)')
    && retire.includes('processTree.killTree(p.pid, () => finishPendingPaneKill(p))')
    && !/\bp\.kill\(\)/.test(retire),
    'pty-kill kills the tree and calls pty.kill() only from the callback');
  const wac = src.slice(src.indexOf("app.on('window-all-closed'"));
  const wacBody = wac.slice(0, wac.indexOf('\n});'));
  assert(wacBody.indexOf('killPaneTreesOnShutdown()') !== -1 &&
    wacBody.indexOf('killPaneTreesOnShutdown()') < wacBody.indexOf('closeControlledRunOnShutdown()') &&
    wacBody.indexOf('killPaneTreesOnShutdown()') < wacBody.indexOf('p.kill()'),
    'window-all-closed kills the trees before any pty.kill()');
  const bq1 = src.indexOf("app.on('before-quit', () => { killPaneTreesOnShutdown(); });");
  const bq2 = src.indexOf("app.on('before-quit', () => { closeControlledRunOnShutdown(); });");
  assert(bq1 !== -1 && bq2 !== -1 && bq1 < bq2, 'before-quit registers the tree kill ahead of the controlled-run closure');
}

// --- Windows only: a real tree with a detached grandchild ----------------------------------------
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function realTree() {
  if (process.platform !== 'win32') {
    process.stdout.write('  - skipped: real process-tree kill (Windows only; runs in Windows CI)\n');
    return;
  }
  // The parent spawns a DETACHED grandchild that would outlive it, prints its PID, and waits.
  const parentCode = [
    "const { spawn } = require('child_process');",
    "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true });",
    "g.unref(); process.stdout.write(String(g.pid) + '\\n'); setInterval(() => {}, 1000);",
  ].join(' ');
  const parent = spawn(process.execPath, ['-e', parentCode], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const grandchild = await new Promise((resolve) => {
    let buf = '';
    parent.stdout.on('data', (d) => { buf += d; const m = buf.match(/(\d+)\n/); if (m) resolve(Number(m[1])); });
    setTimeout(() => resolve(null), 10000);
  });
  assert(Number.isSafeInteger(grandchild) && alive(parent.pid) && alive(grandchild), 'Windows: parent and detached grandchild are running');
  const logs = [];
  const killer = createProcessTreeKiller({ platform: process.platform, resolveTaskkill: () => require('./helper-programs').path('taskkill'), execFile, execFileSync, log: (l) => logs.push(l) });
  killer.killTreesSync([parent.pid]);
  await new Promise((r) => setTimeout(r, 1000));
  assert(!alive(parent.pid), 'Windows: the parent is gone');
  assert(!alive(grandchild), 'Windows: the detached grandchild is gone too (no leftover node.exe)');
  assert(logs.some((l) => /process tree stopped for 1 pane/.test(l)), 'Windows: the kill was logged');
  if (grandchild && alive(grandchild)) { try { process.kill(grandchild); } catch {} }
  if (alive(parent.pid)) { try { parent.kill(); } catch {} }
}

realTree().then(() => {
  process.stdout.write(`\nprocess-tree: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
});
