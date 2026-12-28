'use strict';
// Run: node app/held-file-retry.test.js
//
// Issue #1107: a file held for a moment (a virus scanner on Windows) no longer costs Mako a session
// record. First the bounded wait on its own, then the real session-memory store on a real temp
// folder, with the file system's answers changed only for the call under test.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { retryHeldFile, RETRY_CODES, WAITS_MS } = require('./held-file-retry');
const { createSessionMemoryStore, FILENAME, STOP_REASON, REASON } = require('./session-memory');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function section(t) { process.stdout.write('\n' + t + '\n'); }
const held = (code) => Object.assign(new Error('held'), { code });
const id = () => crypto.randomUUID();

section('retryHeldFile: only the codes of a held file, four tries at most');
for (const code of RETRY_CODES) {
  const slept = [];
  let calls = 0;
  const value = retryHeldFile(() => { calls++; if (calls < 4) throw held(code); return 'done'; }, { sleepSync: (ms) => slept.push(ms) });
  assert(value === 'done' && calls === 4 && slept.join() === WAITS_MS.join(), `${code}: the fourth try's value is returned, after ${WAITS_MS.join(', ')} ms`);
}
{
  const slept = [];
  let calls = 0, thrown = null;
  try { retryHeldFile(() => { calls++; throw held('EBUSY'); }, { sleepSync: (ms) => slept.push(ms) }); } catch (e) { thrown = e; }
  assert(thrown && thrown.code === 'EBUSY' && calls === 4 && slept.length === 3, 'a file that stays held throws its own error after four tries');
}
for (const [label, error] of [['ENOENT', held('ENOENT')], ['ENOSPC', held('ENOSPC')], ['an error with no code', new Error('x')]]) {
  let calls = 0, slept = 0, thrown = null;
  try { retryHeldFile(() => { calls++; throw error; }, { sleepSync: () => { slept++; } }); } catch (e) { thrown = e; }
  assert(thrown === error && calls === 1 && slept === 0, `${label} is thrown at once, with no second try`);
}

{
  // The real wait, not a stand-in: without it, four tries back to back would outrun any real hold.
  let calls = 0;
  const from = process.hrtime.bigint();
  retryHeldFile(() => { calls++; if (calls < 4) throw held('EBUSY'); });
  const ms = Number(process.hrtime.bigint() - from) / 1e6;
  assert(ms >= 150, `the real wait lets time pass between tries (${Math.round(ms)} ms)`);
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-held-file-'));
let n = 0;
// A store on a fresh folder with one open Claude pane, then a second store on the same folder whose
// `method` fails `times` times with `code` before it works.
function storeWithOpenPane(method, times, code) {
  const dir = path.join(ROOT, 'u' + (++n));
  fs.mkdirSync(dir);
  const sid = id();
  createSessionMemoryStore({ userDataDir: dir }).recordStart({ sessionId: sid, paneId: 'p1', role: 'builder', cli: 'claude', worktree: 'D:\\w\\one' });
  let fails = 0;
  const fsImpl = Object.assign({}, fs, { [method](...args) { if (fails < times) { fails++; throw held(code); } return fs[method](...args); } });
  return { dir, sid, store: createSessionMemoryStore({ userDataDir: dir, fsImpl }), read: () => createSessionMemoryStore({ userDataDir: dir }).list().records, fails: () => fails };
}

try {
  for (const method of ['renameSync', 'readFileSync', 'lstatSync']) {
    section(`the session store, with ${method} held for a moment`);
    {
      const t = storeWithOpenPane(method, 3, 'EPERM');
      const r = t.store.closeOpen(STOP_REASON.MAKO_CLOSED);
      const rec = t.read()[0];
      assert(r.ok && r.closed === 1 && t.fails() === 3 && rec.stopReason === 'mako-closed' && rec.stoppedAt !== null,
        'closing Mako still records that the pane was closed');
      assert(fs.readdirSync(t.dir).join() === FILENAME, 'and leaves no temporary file');
    }
    {
      const t = storeWithOpenPane(method, 1, 'EBUSY');
      const second = id();
      const r = t.store.recordStart({ sessionId: second, paneId: 'p2', role: 'builder', cli: 'claude', worktree: 'D:\\w\\two' });
      t.store.closeOpen(STOP_REASON.MAKO_CLOSED);
      assert(r.ok && t.store.resumeOffer().records.some((x) => x.sessionId === second), 'a pane started just then is still offered for Resume');
    }
  }

  section('a session file that stays held is still refused, and kept');
  {
    const t = storeWithOpenPane('renameSync', Infinity, 'EPERM');
    const before = fs.readFileSync(path.join(t.dir, FILENAME), 'utf8');
    const r = t.store.closeOpen(STOP_REASON.MAKO_CLOSED);
    assert(!r.ok && r.reason === REASON.WRITE_FAILED && r.cause === 'EPERM' && t.fails() === WAITS_MS.length + 1, 'the refusal names the cause, for Logs');
    assert(fs.readFileSync(path.join(t.dir, FILENAME), 'utf8') === before && fs.readdirSync(t.dir).length === 1, 'the file is unchanged and no temporary file is left');
  }
  {
    const t = storeWithOpenPane('readFileSync', Infinity, 'EACCES');
    const before = fs.readFileSync(path.join(t.dir, FILENAME), 'utf8');
    const r = t.store.closeOpen(STOP_REASON.MAKO_CLOSED);
    assert(!r.ok && r.reason === REASON.READ_FAILED && fs.readFileSync(path.join(t.dir, FILENAME), 'utf8') === before, 'a file that can\'t be read is never overwritten');
  }
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}

process.stdout.write('\nheld-file-retry: ' + passed + ' passed, ' + failed + ' failed\n');
process.exit(failed ? 1 : 0);
