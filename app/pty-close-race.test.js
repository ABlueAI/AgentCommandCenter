'use strict';
// Run: node app/pty-close-race.test.js
//
// "Closing Mako with several agents open can crash it." On 2026-12-23 a test copy of main stopped
// with "Assertion failed!" from conpty.node (conpty.cc line 106, remove_pty_baton(baton->id)) in 1
// of 6 closes with two or more panes open. In @lydell/node-pty 1.2.0-beta.12 every pane's exit
// thread removed itself from one shared list with no lock, so two panes ending at the same moment
// (Mako's shutdown kills every pane's tree in one taskkill) could corrupt it. node-pty 1.2.0-beta.14
// and later guard that list with a mutex (g_ptyHandlesMutex); Mako now pins 1.2.0-beta.19.
//
// 1. The pin: package.json and every node-pty entry in package-lock.json name 1.2.0-beta.19 exactly.
// 2. Windows: the installed conpty binary carries the lock (its symbols name g_ptyHandlesMutex and
//    no longer remove_pty_baton).
// 3. Windows: a child process opens 4 real PowerShell panes and closes them all at once, the way
//    window-all-closed does, 25 times; it must never abort.
// 4. Everywhere: after a crash in the middle of a close (the process is killed with panes open and the
//    session-memory lease held), the next start gets the lease and offers those panes under Resume.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const PINNED = '1.2.0-beta.19';
const ROUNDS = 25;
const PANES = 4;
// The child process, run with `node -e` from this folder so app/helper-programs.test.js (which keeps
// every helper and PTY launch in the app behind the shared process boundary) doesn't count a test
// probe as app code. process.argv is [node, mode, ...args].
//
//   close <rounds> <panes>: Windows only. Each round opens <panes> real PowerShell panes through
//     @lydell/node-pty (the package and shell pty-start uses), waits until each has printed, then
//     closes them as window-all-closed does: one taskkill /T for every pane's tree at once
//     (killTreesSync, as killPaneTreesOnShutdown calls it), then pty.kill() on each. beta.12 aborted
//     the whole process here. Prints "round <n> ok" per round and "probe done"; exits 1 on a failure.
//     A smoke check of the close path: the pin and the binary's symbols above are the guard against a
//     downgrade, since this probe was never run against beta.12 (no second install on CI).
//   crash <userDataDir> <sessionId>...: takes the session-memory lease, records one open Claude pane
//     per ID, then kills its own process without closing them, as the conpty assertion's abort did.
function probe() {
  const path = require('path');
  const fail = (msg) => { console.error('probe failed: ' + msg); process.exit(1); };
  const withTimeout = (promise, ms, what) => {
    let t;
    return Promise.race([promise, new Promise((_, reject) => {
      t = setTimeout(() => reject(new Error(what + ' timed out after ' + ms + ' ms')), ms);
    })]).finally(() => clearTimeout(t));
  };
  const [mode, ...args] = process.argv.slice(1);
  if (mode === 'close') {
    const rounds = Number(args[0]);
    const panes = Number(args[1]);
    if (process.platform !== 'win32') fail('close mode runs on Windows only');
    if (!(Number.isInteger(rounds) && rounds > 0 && Number.isInteger(panes) && panes > 1)) fail('usage: close <rounds> <panes, 2 or more>');
    const pty = require('@lydell/node-pty');
    const { execFile, execFileSync } = require('child_process');
    const { createProcessTreeKiller } = require(path.join(process.cwd(), 'process-tree'));
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const logs = [];
    const killer = createProcessTreeKiller({
      platform: 'win32', resolveTaskkill: () => taskkill, execFile, execFileSync, log: (line) => logs.push(line),
    });
    (async () => {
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
        // window-all-closed's order: every tree in one synchronous taskkill, then each pty.kill().
        killer.killTreesSync(open.map((o) => o.p.pid));
        for (const o of open) { try { o.p.kill(); } catch { /* already gone, as main.js tolerates */ } }
        await withTimeout(Promise.all(open.map((o) => o.exited)), 30000, 'round ' + round + ': panes exiting');
        // Exactly one taskkill outcome line, and a clean one: the tree kill really ran this round.
        const want = '[process-tree] shutdown: process tree stopped for ' + panes + ' pane(s)';
        const alsoOk = '[process-tree] shutdown: already exited (' + panes + ' pane(s))';
        if (logs.length !== 1 || (logs[0] !== want && logs[0] !== alsoOk)) fail('round ' + round + ': taskkill logged: ' + JSON.stringify(logs));
        logs.length = 0;
        console.log('round ' + round + ' ok');
      }
      console.log('probe done');
    })().then(() => process.exit(0), (e) => fail(e && e.message ? e.message : String(e)));
  } else if (mode === 'crash') {
    const { acquireProfileLease, createSessionMemoryStore } = require(path.join(process.cwd(), 'session-memory'));
    const userDataDir = args[0];
    const lease = acquireProfileLease(userDataDir);
    if (!lease.ok) fail('lease: ' + lease.reason);
    const store = createSessionMemoryStore({ userDataDir });
    args.slice(1).forEach((sessionId, i) => {
      const r = store.recordStart({ sessionId, paneId: 'p' + (i + 1), role: null, cli: 'claude', worktree: userDataDir });
      if (!r.ok) fail('recordStart: ' + r.reason);
    });
    console.log('recorded ' + (args.length - 1));
    // Ended from outside, like the abort: no before-quit, no closeOpen, the lease left held. A kill
    // rather than process.abort(), so Windows shows no crash dialog on CI.
    process.kill(process.pid, 'SIGKILL');
  } else {
    fail('unknown mode ' + JSON.stringify(mode));
  }
}
const PROBE = '(' + probe.toString() + ')()';

let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; console.log('  ok ' + msg); }

console.log('pin');
{
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  ok(pkg.dependencies['@lydell/node-pty'] === PINNED, 'package.json pins @lydell/node-pty to exactly ' + PINNED + ' (no range)');
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
  ok(lock.packages[''].dependencies['@lydell/node-pty'] === PINNED, 'the lockfile root asks for ' + PINNED);
  const entries = Object.entries(lock.packages).filter(([k]) => k.startsWith('node_modules/@lydell/node-pty'));
  ok(entries.length === 7, 'the lockfile has the wrapper and its 6 platform packages');
  for (const [k, e] of entries) {
    const name = k.slice('node_modules/'.length);
    assert(e.version === PINNED, k + ' is ' + e.version);
    assert(e.resolved === 'https://registry.npmjs.org/' + name + '/-/' + name.split('/')[1] + '-' + PINNED + '.tgz', k + ' resolves from npm: ' + e.resolved);
    assert(/^sha512-/.test(e.integrity), k + ' has a sha512 integrity');
    for (const v of Object.values(e.optionalDependencies || {})) assert(v === PINNED, k + ' wants ' + v);
  }
  ok(true, 'every node-pty lockfile entry is ' + PINNED + ', from npm, with a sha512 integrity');
}

if (process.platform === 'win32') {
  console.log('the installed binary has the lock');
  {
    // The platform package's exports don't include package.json, so read it from node_modules.
    const dir = path.join(__dirname, 'node_modules', '@lydell', 'node-pty-' + process.platform + '-' + process.arch);
    const installed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    ok(installed === PINNED, 'the installed platform package is ' + PINNED + ' (found ' + installed + ')');
    const pdb = fs.readFileSync(path.join(dir, 'prebuilds', process.platform + '-' + process.arch, 'conpty.pdb'));
    ok(pdb.includes('g_ptyHandlesMutex'), "conpty's symbols name g_ptyHandlesMutex, the lock around the pane list");
    ok(!pdb.includes('remove_pty_baton'), "and no longer remove_pty_baton, beta.12's unlocked removal");
  }

  console.log('closing ' + PANES + ' panes at once, ' + ROUNDS + ' times');
  {
    const r = spawnSync(process.execPath, ['-e', PROBE, 'close', String(ROUNDS), String(PANES)], {
      cwd: __dirname, encoding: 'utf8', timeout: 10 * 60 * 1000, windowsHide: true,
    });
    const out = (r.stdout || '') + (r.stderr || '');
    if (r.status !== 0) console.error(out.slice(-4000));
    ok(!/Assertion failed/i.test(out), 'no "Assertion failed!" from conpty');
    ok(r.error === undefined && r.signal === null && r.status === 0, 'the probe exited 0 (status ' + r.status + ', signal ' + r.signal + ', error ' + (r.error && r.error.message) + ')');
    const rounds = (out.match(/^round \d+ ok$/gm) || []).length;
    ok(rounds === ROUNDS && /^probe done$/m.test(out), 'all ' + ROUNDS + ' rounds closed every pane (' + rounds + ' rounds)');
  }
} else {
  console.log('SKIPPED off Windows (' + process.platform + '): the installed-binary check and the ' + ROUNDS + '-round close run only on Windows, where CI runs them');
}

console.log('after a crash in the middle of a close, the panes are offered under Resume');
{
  const { acquireProfileLease, createSessionMemoryStore, STOP_REASON } = require('./session-memory');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-close-crash-'));
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const r = spawnSync(process.execPath, ['-e', PROBE, 'crash', dir, ...ids], {
    cwd: __dirname, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  ok(r.status !== 0 && /recorded 3/.test(r.stdout || ''), 'the child recorded 3 open panes, then was killed (status ' + r.status + ', signal ' + r.signal + (r.stderr && r.stderr.includes('probe failed') ? ', ' + r.stderr.trim().slice(0, 400) : '') + ')');
  // The next start, in the order main.js uses: take the lease, close what is open as `unknown`, offer.
  const lease = acquireProfileLease(dir);
  ok(lease.ok, 'the next start gets the session-memory lease the crashed run held (' + (lease.reason || 'ok') + ')');
  const store = createSessionMemoryStore({ userDataDir: dir });
  const boot = store.closeOpen(STOP_REASON.UNKNOWN);
  ok(boot.ok && boot.closed === 3, 'it closes the 3 panes as unknown');
  const offer = store.resumeOffer();
  ok(offer.ok && offer.records.map((x) => x.sessionId).sort().join() === [...ids].sort().join(), 'and offers all 3 under Resume');
  lease.release();
  fs.rmSync(dir, { recursive: true, force: true });
}

const failed = 0; // ok() throws on the first failure, so reaching here means none failed
console.log(`\npty-close-race: ${passed} passed, ${failed} failed`);
