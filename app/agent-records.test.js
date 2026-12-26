'use strict';
// Run: node app/agent-records.test.js
// S73: main's record of each agent worktree it creates. Malformed data is refused and kept as it is.

const fs = require('fs');
const os = require('os');
const path = require('path');
const rec = require('./agent-records');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-agent-records-'));
const abs = (p) => path.join(dir, p);
const good = (over) => rec.makeRecord(Object.assign({
  id: 'abcdefgh', repo: abs('repo'), worktree: abs('wt/abcdefgh'), name: 'Search bar', taskText: 'Add a search bar',
  provider: 'claude', createdAt: '2026-12-03T10:00:00.000Z',
}, over));
try {
  const store = rec.createAgentRecordStore({ userDataDir: dir });
  const file = store.filePath();
  assert(path.dirname(file) === dir && path.basename(file) === rec.FILENAME, 'the file is fixed beneath userData');
  const empty = store.list();
  assert(empty.ok && empty.records.length === 0, 'no file yet: an empty list, not a refusal');

  const r1 = good();
  assert(r1.ok && r1.record.branch === 'agent/abcdefgh' && r1.record.automatic === false, 'makeRecord builds the branch from the id; automatic defaults to false');
  assert(store.add(r1.record).ok, 'a valid record is stored');
  const listed = store.list();
  assert(listed.ok && listed.records.length === 1 && listed.records[0].name === 'Search bar', 'and listed back');
  assert(store.add(r1.record).reason === rec.REASON.DUPLICATE, 'the same id twice is refused');
  const noName = good({ id: 'bcdefghi', worktree: abs('wt/bcdefghi'), name: null, taskText: null, provider: null });
  assert(noName.ok && store.add(noName.record).ok, 'name, task text and provider are optional (null)');

  // Records are refused at the boundary, never cleaned up.
  assert(good({ id: 'ABCDEFGH' }).reason === rec.REASON.BAD_RECORD, 'a malformed id is refused');
  assert(good({ name: ' padded ' }).reason === rec.REASON.BAD_RECORD, 'an untrimmed name is refused');
  assert(good({ name: 'two\nlines' }).reason === rec.REASON.BAD_RECORD, 'a name with a newline is refused');
  assert(good({ taskText: 'rtl ‮ trick' }).reason === rec.REASON.BAD_RECORD, 'task text with a bidi control is refused');
  assert(good({ provider: 'qwen' }).reason === rec.REASON.BAD_RECORD, 'an unknown provider is refused');
  assert(good({ worktree: 'relative/path' }).reason === rec.REASON.BAD_RECORD, 'a relative worktree path is refused');
  assert(good({ createdAt: 'yesterday' }).reason === rec.REASON.BAD_RECORD, 'a non-ISO time is refused');
  assert(store.add(Object.assign({}, r1.record, { id: 'cdefghij', extra: 1 })).reason === rec.REASON.BAD_RECORD, 'an extra field is refused');

  // Malformed files are refused and preserved byte for byte.
  const cases = [
    ['not json', '{nope'],
    ['wrong version', JSON.stringify({ version: 2, records: [] })],
    ['records not a list', JSON.stringify({ version: 1, records: {} })],
    ['a bad record', JSON.stringify({ version: 1, records: [Object.assign({}, r1.record, { branch: 'main' })] })],
    ['duplicate ids', JSON.stringify({ version: 1, records: [r1.record, r1.record] })],
  ];
  for (const [what, text] of cases) {
    fs.writeFileSync(file, text);
    const res = store.list();
    assert(!res.ok && res.reason === rec.REASON.INVALID, `${what}: refused (${res.reason})`);
    const add = store.add(good({ id: 'defghijk', worktree: abs('wt/defghijk') }).record);
    assert(!add.ok && fs.readFileSync(file, 'utf8') === text, `${what}: an add is refused and the file is kept as it was`);
  }
  fs.writeFileSync(file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  assert(store.list().reason === rec.REASON.INVALID_UTF8, 'invalid UTF-8 is refused');
  fs.writeFileSync(file, 'x'.repeat(rec.MAX_FILE_BYTES + 1));
  assert(store.list().reason === rec.REASON.TOO_LARGE, 'an oversized file is refused before it is parsed');
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert(store.list().reason === rec.REASON.NOT_REGULAR_FILE, 'a folder in its place is refused');
  fs.rmdirSync(file);
  // A file link needs a privilege Windows CI may lack; a directory junction does not, and Node's
  // lstat reports both as links, so on Windows the junction keeps this case running.
  let linkKind = null;
  try { fs.symlinkSync(abs('elsewhere.json'), file); linkKind = 'symbolic link'; }
  catch (e) {
    if (process.platform !== 'win32') throw e;
    fs.mkdirSync(abs('elsewhere-dir'), { recursive: true });
    fs.symlinkSync(abs('elsewhere-dir'), file, 'junction');
    linkKind = 'junction';
  }
  assert(store.list().reason === rec.REASON.REPARSE_POINT, `a link in its place is refused (${linkKind})`);
  if (linkKind === 'junction') fs.rmdirSync(file); else fs.rmSync(file);

  // Read and write failures carry the error's code, so Logs can say which.
  const failing = (method, code) => new Proxy(fs, { get: (t, k) => (k === method ? () => { throw Object.assign(new Error(code), { code }); } : t[k]) });
  fs.writeFileSync(file, JSON.stringify({ version: 1, records: [] }));
  const readFail = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: failing('readFileSync', 'EACCES') }).list();
  assert(!readFail.ok && readFail.reason === rec.REASON.READ_FAILED && readFail.code === 'EACCES', `a read failure carries its code (got ${JSON.stringify(readFail)})`);
  const statFail = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: failing('lstatSync', 'EPERM') }).list();
  assert(!statFail.ok && statFail.reason === rec.REASON.READ_FAILED && statFail.code === 'EPERM', 'a stat failure carries its code');
  const writeFail = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: failing('openSync', 'EBUSY') }).add(good({ id: 'efghijkl', worktree: abs('wt/efghijkl') }).record);
  assert(!writeFail.ok && writeFail.reason === rec.REASON.WRITE_FAILED && writeFail.code === 'EBUSY', `a write failure carries its code (got ${JSON.stringify(writeFail)})`);
  fs.rmSync(file);

  // A virus scanner or indexer that briefly holds the file on Windows fails the rename with EPERM,
  // EACCES or EBUSY: the rename is tried again after a short wait, and only those codes are.
  const tempsLeft = () => fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'));
  const renameFailing = (codes) => {
    const calls = { renames: 0 };
    const impl = new Proxy(fs, { get: (t, k) => (k === 'renameSync' ? (from, to) => {
      const code = codes[calls.renames++];
      if (code) throw Object.assign(new Error(code), { code });
      return fs.renameSync(from, to);
    } : t[k]) });
    return { impl, calls };
  };
  {
    const { impl, calls } = renameFailing(['EPERM', 'EBUSY']);
    const waits = [];
    const s = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: impl, sleepSync: (ms) => waits.push(ms) });
    const res = s.add(good({ id: 'ijklmnop', worktree: abs('wt/ijklmnop') }).record);
    assert(res.ok && calls.renames === 3, `a rename that fails twice then works saves the record (got ${JSON.stringify(res)}, ${calls.renames} renames)`);
    assert(waits.length === 2 && waits.every((ms) => ms > 0 && ms <= 200), `it waits a short time before each retry (waited ${JSON.stringify(waits)})`);
    assert(store.list().records.some((r) => r.id === 'ijklmnop'), 'and the record is in the file');
    assert(tempsLeft().length === 0, 'and no temporary file is left');
    fs.rmSync(file);
  }
  {
    const { impl, calls } = renameFailing(new Array(50).fill('EACCES'));
    const waits = [];
    const s = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: impl, sleepSync: (ms) => waits.push(ms) });
    const res = s.add(good({ id: 'mnopqrst', worktree: abs('wt/mnopqrst') }).record);
    assert(!res.ok && res.reason === rec.REASON.WRITE_FAILED && res.code === 'EACCES', `a rename that always fails is refused with its code (got ${JSON.stringify(res)})`);
    assert(calls.renames > 1 && calls.renames <= 5 && waits.length === calls.renames - 1, `after a few tries, not forever (${calls.renames} renames, ${waits.length} waits)`);
    assert(waits.reduce((a, b) => a + b, 0) <= 500, `the waits add up to half a second at most (${waits.reduce((a, b) => a + b, 0)} ms)`);
    assert(tempsLeft().length === 0, 'and leaves no temporary file');
    assert(!fs.existsSync(file), 'and writes no record file');
  }
  {
    const { impl, calls } = renameFailing(['ENOSPC', 'ENOSPC']);
    const waits = [];
    const s = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: impl, sleepSync: (ms) => waits.push(ms) });
    const res = s.add(good({ id: 'qrstuvwx', worktree: abs('wt/qrstuvwx') }).record);
    assert(!res.ok && res.code === 'ENOSPC' && calls.renames === 1 && waits.length === 0, `a full disk (ENOSPC) is not retried (got ${JSON.stringify(res)}, ${calls.renames} renames)`);
    assert(tempsLeft().length === 0, 'and leaves no temporary file');
  }
  {
    const t0 = Date.now();
    const { impl } = renameFailing(['EBUSY']);
    const res = rec.createAgentRecordStore({ userDataDir: dir, fsImpl: impl }).add(good({ id: 'uvwxyzab', worktree: abs('wt/uvwxyzab') }).record);
    assert(res.ok && Date.now() - t0 < 1000, `the default wait is real but short (${Date.now() - t0} ms)`);
    fs.rmSync(file);
  }

  // Size cap: the oldest record drops off first.
  const many = [];
  for (let i = 0; i < rec.MAX_RECORDS; i++) {
    const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
    let id = '', n = i;
    for (let k = 0; k < 7; k++) { id = B32[n & 31] + id; n >>= 5; }
    id = 'a' + id;
    many.push(Object.assign({}, r1.record, { id, branch: `agent/${id}`, worktree: abs(`wt/${i}`) }));
  }
  fs.writeFileSync(file, JSON.stringify({ version: 1, records: many }));
  assert(store.list().ok, `a full file (${rec.MAX_RECORDS} records) is valid`);
  const extra = good({ id: 'zzzzzzzz', worktree: abs('wt/zzzzzzzz') }).record;
  assert(store.add(extra).ok, 'adding past the cap succeeds');
  const after = store.list().records;
  assert(after.length === rec.MAX_RECORDS && after[0].id === many[1].id && after[after.length - 1].id === 'zzzzzzzz', 'and the oldest record dropped off');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

process.stdout.write(`\nagent-records: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
