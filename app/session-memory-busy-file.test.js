'use strict';
// Run: node app/session-memory-busy-file.test.js
//
// Issue #1107: closing Mako sometimes left the panes' records without a stop time, because the one
// save at quit gives up when another program holds session-memory.json for a moment. The first
// sections use a stand-in file system; the last one, on Windows only, has a real second program hold
// the real file.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createSessionMemoryStore, STOP_REASON, REASON } = require('./session-memory');
const { retryBusy, busyRetryFs, BUSY_CODES, BUSY_WAITS_MS } = require('./busy-file');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const busy = (code) => Object.assign(new Error('held by another program'), { code });

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-busy-file-'));
let n = 0;
// Two open panes, recorded the usual way.
function twoOpenPanes() {
  const dir = path.join(ROOT, 'u' + (++n));
  fs.mkdirSync(dir);
  const store = createSessionMemoryStore({ userDataDir: dir });
  for (const paneId of ['p1', 'p2']) {
    if (!store.recordStart({ sessionId: crypto.randomUUID(), paneId }).ok) throw new Error(`fixture: ${paneId} was not recorded`);
  }
  return { dir, file: store.filePath(), reasons: () => createSessionMemoryStore({ userDataDir: dir }).list().records.map((r) => r.stopReason) };
}
// An fs whose `name` call fails with `code` the first `times` times.
function failing(name, code, times) {
  const seen = { calls: 0 };
  return { seen, fsImpl: Object.assign({}, fs, { [name](...args) {
    if (seen.calls++ < times) throw busy(code);
    return fs[name](...args);
  } }) };
}

section('at quit, a file held for a moment is still saved');
for (const name of ['renameSync', 'readFileSync', 'lstatSync']) {
  for (const code of BUSY_CODES) {
    const p = twoOpenPanes();
    const { seen, fsImpl } = failing(name, code, 2);
    const res = createSessionMemoryStore({ userDataDir: p.dir, fsImpl }).closeOpen(STOP_REASON.MAKO_CLOSED);
    const reasons = p.reasons();
    assert(res.ok && res.closed === 2 && reasons.length === 2 && reasons.every((r) => r === 'mako-closed') && seen.calls >= 3,
      `${name} busy twice (${code}): both panes read "mako-closed" (${JSON.stringify(reasons)}, ${seen.calls} tries)`);
  }
}

section('a file that stays held is refused, with its cause, and left as it was');
for (const [name, reason] of [['renameSync', REASON.WRITE_FAILED], ['readFileSync', REASON.READ_FAILED], ['lstatSync', REASON.READ_FAILED]]) {
  const p = twoOpenPanes();
  const before = fs.readFileSync(p.file, 'utf8');
  const { seen, fsImpl } = failing(name, 'EBUSY', Infinity);
  const from = process.hrtime.bigint();
  const res = createSessionMemoryStore({ userDataDir: p.dir, fsImpl }).closeOpen(STOP_REASON.MAKO_CLOSED);
  const ms = Number(process.hrtime.bigint() - from) / 1e6;
  assert(!res.ok && res.reason === reason && res.cause === 'EBUSY', `${name}: refused with the cause (${JSON.stringify(res)})`);
  assert(seen.calls === BUSY_WAITS_MS.length + 1, `after ${BUSY_WAITS_MS.length + 1} tries (${seen.calls})`);
  assert(ms >= 150, `having really waited between them (${Math.round(ms)} ms)`); // a lower bound only: a slow machine can't fail it
  assert(fs.readFileSync(p.file, 'utf8') === before && fs.readdirSync(p.dir).length === 1, 'the old file is whole and no temporary file is left');
}

section('any other error is not tried again');
for (const code of ['ENOSPC', 'ENOENT', undefined]) {
  const p = twoOpenPanes();
  const { seen, fsImpl } = failing('renameSync', code, Infinity);
  const res = createSessionMemoryStore({ userDataDir: p.dir, fsImpl }).closeOpen(STOP_REASON.MAKO_CLOSED);
  assert(!res.ok && res.reason === REASON.WRITE_FAILED && seen.calls === 1, `${code || 'no code'}: one try, then refused (${seen.calls})`);
}

section('the waits');
{
  const waits = [];
  let threw = null;
  try { retryBusy(() => { throw busy('EPERM'); }, (ms) => waits.push(ms)); } catch (e) { threw = e; }
  assert(threw && threw.code === 'EPERM' && waits.join() === '20,50,100', `the last error is thrown after ${waits.join(', ')} ms`);
  const plain = { lstatSync() {}, readFileSync() {}, renameSync() {}, rmSync: () => 'mine' };
  assert(busyRetryFs(plain).rmSync() === 'mine', 'every other call is the given one');
}

// A real program holds the real file, as a scanner does, and lets go once the first try has failed.
// It lets go on a signal, not a timer, so a slow machine can't change the result; a real scanner may
// add a busy try of its own.
section('Windows: a real second program holds the file');
if (process.platform !== 'win32') {
  process.stdout.write('  (skipped: only Windows refuses to rename or read a file another program holds)\n');
} else {
  for (const [name, share] of [['renameSync', 'ReadWrite'], ['readFileSync', 'None']]) {
    const p = twoOpenPanes();
    const mark = (m) => path.join(ROOT, `${name}.${m}`);
    const until = (m) => {
      for (const end = Date.now() + 60000; !fs.existsSync(mark(m));) { if (Date.now() > end) return false; wait(20); }
      return true;
    };
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $s = [IO.File]::Open($env:HOLD_FILE, 'Open', 'Read', '${share}')
      [IO.File]::WriteAllText($env:HOLD_MARK + '.held', '')
      $end = (Get-Date).AddSeconds(90)
      while (-not [IO.File]::Exists($env:HOLD_MARK + '.release') -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 20 }
      $s.Close()
      [IO.File]::WriteAllText($env:HOLD_MARK + '.released', '')`],
    { env: { ...process.env, HOLD_FILE: p.file, HOLD_MARK: path.join(ROOT, name) }, stdio: 'ignore', windowsHide: true })
      .on('error', () => {}); // never seen: the script ends without returning to the event loop, and "held" below fails
    assert(until('held'), `${name}: the other program holds the file`);
    const codes = [];
    const fsImpl = Object.assign({}, fs, { [name](...args) {
      try { return fs[name](...args); }
      catch (error) {
        codes.push(error.code);
        fs.writeFileSync(mark('release'), '');
        if (!until('released')) process.stderr.write('  the other program never let go\n');
        throw error;
      }
    } });
    const res = createSessionMemoryStore({ userDataDir: p.dir, fsImpl }).closeOpen(STOP_REASON.MAKO_CLOSED);
    assert(codes.length >= 1 && codes.every((c) => BUSY_CODES.includes(c)), `${name}: Windows refused the first try with a busy code (${codes.join()})`);
    assert(res.ok && res.closed === 2 && p.reasons().length === 2 && p.reasons().every((r) => r === 'mako-closed'), `${name}: the next try saved both panes (${JSON.stringify(p.reasons())})`);
    fs.writeFileSync(mark('release'), ''); // if nothing was refused, let the other program end
  }
}

try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* the system clears its temp folder */ }
process.stdout.write('\nsession-memory-busy-file: ' + passed + ' passed, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
