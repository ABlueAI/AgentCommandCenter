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
    const dir = path.dirname(require.resolve('@lydell/node-pty-' + process.platform + '-' + process.arch + '/package.json'));
    const installed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
    ok(installed === PINNED, 'the installed platform package is ' + PINNED + ' (found ' + installed + ')');
    const pdb = fs.readFileSync(path.join(dir, 'prebuilds', process.platform + '-' + process.arch, 'conpty.pdb'));
    ok(pdb.includes('g_ptyHandlesMutex'), "conpty's symbols name g_ptyHandlesMutex, the lock around the pane list");
    ok(!pdb.includes('remove_pty_baton'), "and no longer remove_pty_baton, beta.12's unlocked removal");
  }

  console.log('closing ' + PANES + ' panes at once, ' + ROUNDS + ' times');
  {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'pty-close-race-probe.js'), 'close', String(ROUNDS), String(PANES)], {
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
  const r = spawnSync(process.execPath, [path.join(__dirname, 'pty-close-race-probe.js'), 'crash', dir, ...ids], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  ok(r.status !== 0 && /recorded 3/.test(r.stdout || ''), 'the child recorded 3 open panes, then was killed (status ' + r.status + ', signal ' + r.signal + ')');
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

console.log('\npty-close-race: ' + passed + ' passed');
