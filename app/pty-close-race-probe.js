'use strict';
// Child process for app/pty-close-race.test.js. Not a test file itself: run-tests.js runs only
// *.test.js files.
//
//   node pty-close-race-probe.js close <rounds> <panes>
//     Windows only. Each round opens <panes> real PowerShell panes through @lydell/node-pty (the
//     package and the shell Mako's pty-start uses), waits until each has printed, then closes them
//     the way Mako's window-all-closed does: one taskkill /T for every pane's tree at once
//     (killTreesSync, as killPaneTreesOnShutdown calls it), then pty.kill() on each. node-pty
//     1.2.0-beta.12 aborted the whole process here ("Assertion failed!", conpty.cc line 106,
//     remove_pty_baton) when two panes' exit threads changed its shared list at the same moment.
//     Prints "round <n> ok" per round and "probe done" at the end; exits 1 on any failure.
//
//   node pty-close-race-probe.js crash <userDataDir> <sessionId>...
//     Takes the session-memory lease, records one open Claude pane per session ID, then kills the
//     process without closing them, as the conpty assertion did. The test then starts again on the
//     same folder and checks the panes are offered under Resume.

const path = require('path');

function fail(msg) {
  console.error('probe failed: ' + msg);
  process.exit(1);
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error(what + ' timed out after ' + ms + ' ms')), ms); }),
  ]).finally(() => clearTimeout(t));
}

async function closeRounds(rounds, panes) {
  if (process.platform !== 'win32') fail('close mode runs on Windows only');
  const pty = require('@lydell/node-pty');
  const { execFile, execFileSync } = require('child_process');
  const { createProcessTreeKiller } = require('./process-tree');
  const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const logs = [];
  const killer = createProcessTreeKiller({
    platform: 'win32', resolveTaskkill: () => taskkill, execFile, execFileSync,
    log: (line) => logs.push(line),
  });
  for (let round = 1; round <= rounds; round++) {
    const open = [];
    for (let i = 0; i < panes; i++) {
      const p = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NoExit'], {
        name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
      });
      const printed = new Promise((resolve) => { const d = p.onData(() => { d.dispose(); resolve(); }); });
      const exited = new Promise((resolve) => { p.onExit(resolve); });
      open.push({ p, printed, exited });
    }
    await withTimeout(Promise.all(open.map((o) => o.printed)), 30000, 'round ' + round + ': panes printing');
    // The order window-all-closed uses: every tree in one synchronous taskkill, then each pty.kill().
    killer.killTreesSync(open.map((o) => o.p.pid));
    for (const o of open) { try { o.p.kill(); } catch { /* already gone, as main.js tolerates */ } }
    await withTimeout(Promise.all(open.map((o) => o.exited)), 30000, 'round ' + round + ': panes exiting');
    const bad = logs.filter((l) => /FAILED|skipped/.test(l));
    if (bad.length) fail('round ' + round + ': taskkill reported: ' + bad.join(' | '));
    logs.length = 0;
    console.log('round ' + round + ' ok');
  }
  console.log('probe done');
}

function crashMidClose(userDataDir, sessionIds) {
  const { acquireProfileLease, createSessionMemoryStore } = require('./session-memory');
  const lease = acquireProfileLease(userDataDir);
  if (!lease.ok) fail('lease: ' + lease.reason);
  const store = createSessionMemoryStore({ userDataDir });
  sessionIds.forEach((sessionId, i) => {
    const r = store.recordStart({ sessionId, paneId: 'p' + (i + 1), role: null, cli: 'claude', worktree: userDataDir });
    if (!r.ok) fail('recordStart: ' + r.reason);
  });
  console.log('recorded ' + sessionIds.length);
  // Ended from outside, like the conpty assertion's abort: no before-quit, no closeOpen, the lease
  // left held. A kill rather than process.abort(), so Windows shows no crash dialog on CI.
  process.kill(process.pid, 'SIGKILL');
}

const [mode, ...args] = process.argv.slice(2);
if (mode === 'close') {
  const rounds = Number(args[0]);
  const panes = Number(args[1]);
  if (!(Number.isInteger(rounds) && rounds > 0 && Number.isInteger(panes) && panes > 1)) fail('usage: close <rounds> <panes>=2+>');
  closeRounds(rounds, panes).then(() => process.exit(0), (e) => fail(e && e.message ? e.message : String(e)));
} else if (mode === 'crash') {
  crashMidClose(args[0], args.slice(1));
} else {
  fail('unknown mode ' + JSON.stringify(mode));
}
