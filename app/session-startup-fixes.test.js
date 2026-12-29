'use strict';
// Run: node app/session-startup-fixes.test.js
//
// Mako start-up and sessions (worker B queue item 5, faults found on main 60eff540):
// (1) the profile lock is tried again for about 10 seconds, without blocking, while the Mako that
//     was just closed still holds it; (2) a full store drops finished records first and reports a
//     resumable one it had to drop; (3) a record found open after a crash keeps the last time it was
//     known to be alive, and the Resume row shows that, never the time Mako opened again; (4) a
//     failed stop of several panes checks each one and names any still running.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const {
  createSessionMemoryStore, MAX_RECORDS, STOP_REASON, REASON, acquireProfileLease, acquireProfileLeaseWithRetry, PROFILE_WAIT_MS,
} = require('./session-memory');
const { offerView } = require('./session-resume');
const { createProcessTreeKiller, pidIsRunning } = require('./process-tree');

let passed = 0, failed = 0;
// Every check this file makes; fewer means the run stopped early (see the end of the file).
const EXPECTED_CHECKS = 52;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-session-startup-'));
let n = 0;
function freshDir() { const d = path.join(ROOT, 'u' + (++n)); fs.mkdirSync(d); return d; }
const id = () => crypto.randomUUID();

async function main() {
  section('(1) the profile lock is tried again while the old Mako finishes closing');
  {
    // Busy three times, then free: one lease, four tries, and every wait is a timer, not a block.
    let calls = 0;
    const sleeps = [];
    let t = 0;
    const lease = await acquireProfileLeaseWithRetry('unused', {
      acquire: () => (++calls <= 3 ? { ok: false, reason: REASON.PROFILE_BUSY } : { ok: true, release() {} }),
      sleep: async (ms) => { sleeps.push(ms); t += ms; },
      clock: () => t,
    });
    assert(lease.ok === true && lease.tries === 4, 'a lock that frees after three busy answers is taken on the fourth try');
    assert(sleeps.length === 3 && sleeps.every((ms) => ms === 250), 'it waits 250 ms between tries');
  }
  {
    // Busy the whole time: it gives up after about 10 seconds with the busy reason and the wait.
    let t = 0;
    let calls = 0;
    const lease = await acquireProfileLeaseWithRetry('unused', {
      acquire: () => { calls++; return { ok: false, reason: REASON.PROFILE_BUSY }; },
      sleep: async (ms) => { t += ms; },
      clock: () => t,
    });
    assert(PROFILE_WAIT_MS === 10000, 'the wait is 10 seconds');
    assert(!lease.ok && lease.reason === REASON.PROFILE_BUSY && lease.waitedMs >= 10000 && lease.waitedMs < 10250,
      'a lock still held after 10 seconds is refused as busy, with how long it waited');
    assert(calls === 41, 'it tried once at once and then every 250 ms (41 tries)');
  }
  {
    // A lock that can't be made at all is not waited on.
    let calls = 0;
    const lease = await acquireProfileLeaseWithRetry('unused', {
      acquire: () => { calls++; return { ok: false, reason: REASON.PROFILE_LOCK_FAILED, cause: 'EACCES' }; },
      sleep: async () => { throw new Error('no wait expected'); },
    });
    assert(!lease.ok && lease.reason === REASON.PROFILE_LOCK_FAILED && calls === 1, 'a lock failure other than busy is answered at once');
  }
  {
    // A real second OS process holds the lock for about 1 second, as a closing Mako would: the retry
    // gets it once that process lets go, and the event loop keeps running meanwhile.
    const dir = freshDir();
    const modulePath = path.join(__dirname, 'session-memory.js');
    const holder = childProcess.spawn(process.execPath, ['-e', `
      const m = require(${JSON.stringify(modulePath)});
      const l = m.acquireProfileLease(${JSON.stringify(dir)});
      process.stdout.write(l.ok ? 'held\\n' : 'not-held\\n');
      setTimeout(() => { if (l.ok) l.release(); process.exit(0); }, 1000);
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    // Run 1 MEDIUM (pr-test-analyzer): settle on the helper's first line, its exit, an error or a
    // timeout, so a helper that dies early fails here instead of ending the run as a quiet pass.
    const first = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 15000);
      const done = (v) => { clearTimeout(timer); resolve(v); };
      holder.stdout.once('data', (d) => done(String(d).trim()));
      holder.once('exit', (c) => done(`exit ${c}`));
      holder.once('error', (e) => done(`error ${e && e.code}`));
    });
    assert(first === 'held', `the other process holds the lock (it said: ${first})`);
    assert(acquireProfileLease(dir).reason === REASON.PROFILE_BUSY, 'the lock is busy while the other process holds it');
    let ticks = 0;
    const ticker = setInterval(() => { ticks++; }, 50);
    const started = Date.now();
    const lease = await acquireProfileLeaseWithRetry(dir);
    clearInterval(ticker);
    assert(lease.ok === true && lease.tries > 1, 'the retry takes the lock once the other process lets go');
    assert(Date.now() - started < PROFILE_WAIT_MS, 'within the 10 seconds');
    assert(ticks >= 5, 'the event loop ran during the wait (nothing blocked)');
    if (lease.ok) lease.release();
  }
  {
    // main.js: a busy first try starts the background wait, the Resume offer waits for it, and the
    // records are recovered only once the lock is known.
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const boot = main.slice(main.indexOf('const firstLease = sessionMemoryMod.acquireProfileLease('), main.indexOf('// K8 media-permission hardening'));
    assert(/firstLease\.reason !== sessionMemoryMod\.REASON\.PROFILE_BUSY/.test(boot) && /acquireProfileLeaseWithRetry\(/.test(boot),
      'main.js tries the lock again only when it was busy');
    assert(!/closeOpen\(/.test(boot) && /startSessionMemoryOwner\(\)/.test(boot),
      'the crash recovery runs from startSessionMemoryOwner, after the lock is known');
    assert(/the old Mako is still closing after/.test(boot), 'a lock still held after the wait is said plainly');
    // A line said after the wait goes at once only once the page has loaded and its queue was sent;
    // before then it is queued (noteCredential). It reads a flag, not webContents.isLoading.
    const now = main.slice(main.indexOf('function sendStartupNoticeNow('), main.indexOf('function startSessionMemoryOwner('));
    assert(/if \(!credentialNoticesFlushed \|\| !win \|\| win\.isDestroyed\(\)\) return false;/.test(now) && !/isLoading/.test(now)
      && /if \(!sendStartupNoticeNow\(line\)\) noteCredential\(line\);/.test(now),
      'a start-up line is queued until the page has loaded, then sent at once');
    assert(/function flushCredentialNotices\(send\) \{\r?\n  credentialNoticesFlushed = true;/.test(main)
      && /once\('did-finish-load', \(\) => flushCredentialNotices\(/.test(main),
      'the flag is set where the queue is sent, once the page has loaded');
    const offer = main.slice(main.indexOf("ipcMain.handle('session-resume-offer'"), main.indexOf("ipcMain.handle('session-resume-dismiss'"));
    const helper = main.slice(main.indexOf('async function resumeOfferAfterLeaseWait()'), main.indexOf("ipcMain.handle('session-resume-offer'"));
    assert(/async \(e\)/.test(offer) && /await resumeOfferAfterLeaseWait\(\)/.test(offer)
      && /if \(sessionMemoryLeaseWait\) await sessionMemoryLeaseWait;/.test(helper) && /resumeOffer\(\)/.test(helper),
      'the Resume offer waits for the lock instead of reading as unreadable');
    assert(/R\.PROFILE_WAITING/.test(main) && /not recorded for Resume/.test(main), 'a pane opened during the wait is told it is not recorded');
  }

  section('(2) a full store drops finished records first');
  {
    const dir = freshDir();
    const s = createSessionMemoryStore({ userDataDir: dir });
    // The oldest record is one still offered for Resume (Mako closed with it open), then 199 finished ones.
    const resumable = id();
    s.recordStart({ sessionId: resumable, cli: 'claude' });
    s.recordStop(resumable, STOP_REASON.MAKO_CLOSED);
    const finished = [];
    for (let i = 1; i < MAX_RECORDS; i++) {
      const sid = id(); finished.push(sid);
      s.recordStart({ sessionId: sid, cli: 'claude' });
      s.recordStop(sid, STOP_REASON.CLOSED);
    }
    const r = s.recordStart({ sessionId: id(), cli: 'claude' });
    const ids = s.list().records.map((x) => x.sessionId);
    assert(r.ok && ids.includes(resumable), 'the session still offered for Resume stays');
    assert(!ids.includes(finished[0]) && r.dropped && r.dropped.sessionId === finished[0] && r.dropped.resumable === false,
      'the oldest finished one made room, and the result says it was not resumable');
    assert(s.resumeOffer().records.some((x) => x.sessionId === resumable), 'Resume still offers it');
  }
  {
    // No finished record at all: the oldest closed one goes, and the result says it was resumable.
    const s = createSessionMemoryStore({ userDataDir: freshDir() });
    const first = id();
    for (let i = 0; i < MAX_RECORDS; i++) {
      const sid = i === 0 ? first : id();
      s.recordStart({ sessionId: sid, cli: 'claude' });
      s.recordStop(sid, STOP_REASON.MAKO_CLOSED);
    }
    const r = s.recordStart({ sessionId: id(), cli: 'claude' });
    assert(r.ok && r.dropped && r.dropped.sessionId === first && r.dropped.resumable === true,
      'with nothing finished, the oldest closed one goes and is reported as resumable');
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert(/onDropped: \(dropped\) => \{\s*if \(dropped\.resumable\) tlog\(/.test(main) && /still offered for Resume, was dropped/.test(main),
      'main.js logs a resumable session it had to drop');
  }
  {
    // onDropped hears each drop once, after the write.
    const heard = [];
    const s = createSessionMemoryStore({ userDataDir: freshDir(), onDropped: (d) => heard.push(d) });
    for (let i = 0; i < MAX_RECORDS; i++) { const sid = id(); s.recordStart({ sessionId: sid }); s.recordStop(sid, STOP_REASON.MAKO_CLOSED); }
    assert(heard.length === 0, 'nothing is heard while there is room');
    s.recordStart({ sessionId: id() });
    assert(heard.length === 1 && heard[0].resumable === true, 'onDropped hears the resumable drop once');
  }
  {
    const s = createSessionMemoryStore({ userDataDir: freshDir() });
    for (let i = 0; i < 3; i++) s.recordStart({ sessionId: id() });
    assert(s.recordStart({ sessionId: id() }).dropped === null, 'below the limit nothing is dropped');
  }

  section('(3) after a crash, the Resume row shows when the session was last known alive');
  {
    const dir = freshDir();
    const crashed = createSessionMemoryStore({ userDataDir: dir, now: () => new Date('2026-12-25T08:00:00Z') });
    const sid = id();
    crashed.recordStart({ sessionId: sid, cli: 'claude', worktree: 'D:\\w' });
    const file = crashed.filePath();
    // The crashed Mako last wrote the file at 09:30; Mako opens again at 14:00.
    fs.utimesSync(file, new Date('2026-12-25T09:30:00Z'), new Date('2026-12-25T09:30:00Z'));
    const reopened = createSessionMemoryStore({ userDataDir: dir, now: () => new Date('2026-12-25T14:00:00Z') });
    assert(reopened.closeOpen(STOP_REASON.UNKNOWN).closed === 1, 'the open record is closed as unknown at start-up');
    const rec = reopened.list().records[0];
    assert(rec.stoppedAt === '2026-12-25T14:00:00.000Z', 'its stoppedAt stays the start-up time (it groups one Mako run for Resume)');
    assert(rec.lastAliveAt === '2026-12-25T09:30:00.000Z', 'its last known alive time is the file\'s last write, when Mako ran with it open');
    const offer = reopened.resumeOffer();
    assert(offer.ok && offer.records.length === 1, 'it is offered for Resume');
    const row = offerView(offer.records, { exists: () => true, now: () => new Date('2026-12-25T14:00:00Z') })[0];
    assert(row.stoppedAt === '2026-12-25T09:30:00.000Z', 'the Resume row\'s time is the last known alive time, not 14:00');
  }
  {
    // A later activity than the file's write can't happen, but a start or activity newer than an old
    // file time wins, since the latest time is taken.
    const dir = freshDir();
    const s = createSessionMemoryStore({ userDataDir: dir, now: () => new Date('2026-12-25T10:00:00Z') });
    const sid = id();
    s.recordStart({ sessionId: sid, cli: 'claude' });
    s.touch(sid);
    fs.utimesSync(s.filePath(), new Date('2026-12-25T09:00:00Z'), new Date('2026-12-25T09:00:00Z'));
    createSessionMemoryStore({ userDataDir: dir, now: () => new Date('2026-12-25T15:00:00Z') }).closeOpen(STOP_REASON.UNKNOWN);
    assert(s.list().records[0].lastAliveAt === '2026-12-25T10:00:00.000Z', 'the latest of start, activity and file time is kept');
  }
  {
    // A Mako-closed record has a real stop time; an unknown one with no alive time reads "unknown".
    const rows = offerView([
      { sessionId: id(), cli: 'claude', role: null, worktree: 'D:\\w', startedAt: '2026-12-25T08:00:00Z', stoppedAt: '2026-12-25T12:00:00Z', stopReason: 'mako-closed' },
      { sessionId: id(), cli: 'claude', role: null, worktree: 'D:\\w', startedAt: '2026-12-25T08:01:00Z', stoppedAt: '2026-12-25T14:00:00Z', stopReason: 'unknown' },
    ], { exists: () => true, now: () => new Date('2026-12-25T14:00:00Z') });
    assert(rows[0].stoppedAt === '2026-12-25T12:00:00Z', 'a pane Mako closed shows its real stop time');
    assert(rows[1].stoppedAt === null, 'an unknown stop with no known alive time shows no time (the view says "unknown time")');
    assert(rows[1].mayBeExpired === false, 'and its expiry is still judged from the record');
  }
  {
    // Resuming clears the old alive time; a record with a bad one is refused like any bad field.
    const dir = freshDir();
    const s = createSessionMemoryStore({ userDataDir: dir });
    const sid = id();
    s.recordStart({ sessionId: sid, cli: 'claude' });
    createSessionMemoryStore({ userDataDir: dir }).closeOpen(STOP_REASON.UNKNOWN);
    assert(typeof s.list().records[0].lastAliveAt === 'string', 'the crashed record has an alive time');
    assert(s.recordResume({ sessionId: sid, paneId: 'p2' }).ok && s.list().records[0].lastAliveAt === undefined,
      'a resumed record drops the old alive time');
    const doc = JSON.parse(fs.readFileSync(s.filePath(), 'utf8'));
    doc.records[0].lastAliveAt = 'not a time';
    fs.writeFileSync(s.filePath(), JSON.stringify(doc));
    assert(s.list().reason === REASON.INVALID, 'a bad lastAliveAt makes the file invalid (refused, never repaired)');
  }

  section('(4) a failed stop of several panes checks each and names any still running');
  function killer(over) {
    const logs = [];
    const k = createProcessTreeKiller(Object.assign({
      platform: 'win32', resolveTaskkill: () => 'C:\\Windows\\System32\\taskkill.exe',
      execFile: () => {}, execFileSync: () => { throw Object.assign(new Error('x'), { status: 128 }); },
      log: (line, kind) => logs.push({ line, kind }),
    }, over));
    return { k, logs };
  }
  {
    const { k, logs } = killer({ isRunning: (pid) => pid === 12 });
    k.killTreesSync([11, 12, 13]);
    assert(logs.length === 1 && /FAILED \(128\) for 1 of 3 pane\(s\); still running when checked: PID 12;/.test(logs[0].line) && logs[0].kind === 'error',
      'exit 128 with one shell still running is a failure naming that PID, not "already exited"');
    assert(!/already exited/.test(logs[0].line), 'it does not say "already exited"');
  }
  {
    const { k, logs } = killer({ isRunning: () => false });
    k.killTreesSync([11, 12]);
    assert(logs.length === 1 && logs[0].line === '[process-tree] shutdown: already exited (2 pane(s))' && logs[0].kind !== 'error',
      'exit 128 with every shell gone keeps taskkill\'s own routine line');
  }
  {
    // Run 1 MEDIUM (silent-failure-hunter): any other taskkill failure stays a failure, with its code,
    // even when every shell is gone (their child processes were not checked).
    for (const err of [{ code: 'ETIMEDOUT' }, { status: 1 }, { code: 'taskkill-not-found' }]) {
      const { k, logs } = killer({ isRunning: () => false, execFileSync: () => { throw Object.assign(new Error('x'), err); } });
      k.killTreesSync([11, 12]);
      const want = String(err.code || err.status);
      assert(logs.length === 1 && logs[0].kind === 'error' && logs[0].line.includes(`taskkill FAILED (${want}) for 2 pane(s)`)
        && /child processes were not checked/.test(logs[0].line) && !/already exited|stopped or/.test(logs[0].line),
        `taskkill ${want} with no shell left is an error naming the code, never routine`);
    }
  }
  {
    const { k, logs } = killer({ isRunning: (pid) => pid !== 11, execFileSync: () => { throw Object.assign(new Error('x'), { status: 1 }); } });
    k.killTreesSync([11, 12, 13]);
    assert(/FAILED \(1\) for 2 of 3 pane\(s\); still running when checked: PID 12, PID 13;/.test(logs[0].line), 'a taskkill error names its code and every shell still running');
  }
  {
    const { k, logs } = killer({ isRunning: () => { throw Object.assign(new Error('x'), { code: 'ENOSYS' }); } });
    k.killTreesSync([11, 12]);
    assert(/FAILED \(128\) for 2 pane\(s\) and they could not be checked \(ENOSYS\)/.test(logs[0].line) && logs[0].kind === 'error', 'a check that fails is logged as an error, never as stopped');
  }
  {
    // Run 1 MEDIUM (silent-failure-hunter): the built-in check reads only ESRCH as gone; EPERM is
    // running, and any other error is thrown, so it reaches the "could not be checked" error line.
    const thrower = (code) => () => { throw Object.assign(new Error('x'), { code }); };
    assert(pidIsRunning(5, thrower('ESRCH')) === false, 'ESRCH: the process is gone');
    assert(pidIsRunning(5, thrower('EPERM')) === true, 'EPERM: it exists but is not ours, so running');
    assert(pidIsRunning(5, () => true) === true, 'no error: running');
    let threw = null;
    try { pidIsRunning(5, thrower('EINVAL')); } catch (e) { threw = e.code; }
    assert(threw === 'EINVAL', 'any other error is thrown, never read as "not running"');
  }
  {
    // One pane: unchanged (taskkill's own answer is about that one process).
    const checked = [];
    const { k, logs } = killer({ isRunning: (pid) => { checked.push(pid); return false; } });
    k.killTreesSync([11]);
    assert(checked.length === 0 && /already exited \(1 pane\(s\)\)/.test(logs[0].line), 'one pane keeps taskkill\'s own answer, unchecked');
  }
  {
    // The real check, on this machine: this test's own PID runs, a spent one doesn't.
    const dead = childProcess.spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    const deadPid = Number(dead.stdout);
    const { k, logs } = killer({});
    k.killTreesSync([process.pid, deadPid]);
    assert(new RegExp(`still running when checked: PID ${process.pid};`).test(logs[0].line) && !logs[0].line.includes(`PID ${deadPid}`),
      'the default check finds a running PID and not an exited one');
  }
}

main().catch((e) => { failed++; process.stderr.write('  x FAIL: threw ' + (e && e.stack) + '\n'); }).finally(() => {
  try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
  // Run 1 MEDIUM (pr-test-analyzer): a run that stopped early is a failure, not a short pass.
  if (passed + failed < EXPECTED_CHECKS) { failed++; process.stderr.write(`  x FAIL: only ${passed + failed} of ${EXPECTED_CHECKS} checks ran\n`); }
  process.stdout.write('\nsession-startup-fixes: ' + passed + ' passed, ' + failed + ' failed\n');
  process.exit(failed ? 1 : 0);
});
