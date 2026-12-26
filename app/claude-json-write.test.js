'use strict';
// Run: node app/claude-json-write.test.js
// app/claude-json-write.js against a real temporary folder, with Claude Code's own writes simulated
// by a file system wrapper that changes the file between Mako's read and its rename.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeClaudeJson, DEFAULT_ATTEMPTS } = require('./claude-json-write');
const trust = require('./claude-trust');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-cjw-'));
const file = path.join(home, '.claude.json');
let n = 0;
const tmpPath = () => `${file}.${process.pid}.${++n}.tmp`;
const tmpLeft = () => fs.readdirSync(home).filter((f) => f.endsWith('.tmp'));
const SANDBOX = path.join(home, 'outputs', 'web-scout-1');
const addTrust = (raw) => trust.withTrust(raw, [SANDBOX]);

// A wrapper that runs `onFsync` once per fsync: the moment between Mako's flush and its second read.
function fsWith(hooks) {
  const counts = { fsync: 0, open: 0, rename: 0 };
  const wrapped = Object.create(fs);
  wrapped.fsyncSync = (fd) => { counts.fsync++; fs.fsyncSync(fd); if (hooks.onFsync) hooks.onFsync(counts.fsync); };
  wrapped.openSync = (...a) => { counts.open++; return fs.openSync(...a); };
  wrapped.renameSync = (a, b) => { counts.rename++; if (hooks.onRename) hooks.onRename(); return fs.renameSync(a, b); };
  return { wrapped, counts };
}

// 1. Plain write: flushed, renamed, rest of the file kept.
{
  fs.writeFileSync(file, JSON.stringify({ keep: 1, projects: {} }));
  const { wrapped, counts } = fsWith({});
  const res = writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(res.attempts === 1 && data.keep === 1 && trust.isTrusted(JSON.stringify(data), SANDBOX), 'one try: the folder is trusted and the rest is kept');
  assert(counts.fsync === 1 && counts.rename === 1, 'the temporary copy is flushed (fsync) before the one rename');
  assert(tmpLeft().length === 0, 'no temporary file is left');
}

// 2. Claude Code writes between Mako's read and its rename: Mako starts again from the new content.
{
  fs.writeFileSync(file, JSON.stringify({ projects: {} }));
  const { wrapped, counts } = fsWith({ onFsync: (k) => { if (k === 1) fs.writeFileSync(file, JSON.stringify({ claudeCodeWrote: 'yes', projects: {} })); } });
  const res = writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(data.claudeCodeWrote === 'yes', "Claude Code's change made mid-cycle is kept (it was lost before)");
  assert(trust.isTrusted(JSON.stringify(data), SANDBOX) && res.attempts === 2 && counts.rename === 1, "Mako's entry is written on the second try, with one rename");
  assert(tmpLeft().length === 0, 'the first, stale copy is removed');
}

// 3. The file appears mid-cycle (it was missing at the first read): counts as a change.
{
  fs.rmSync(file, { force: true });
  const { wrapped } = fsWith({ onFsync: (k) => { if (k === 1) fs.writeFileSync(file, JSON.stringify({ appeared: true })); } });
  const res = writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(res.attempts === 2 && data.appeared === true && trust.isTrusted(JSON.stringify(data), SANDBOX), 'a file that appears mid-cycle is read again, not overwritten');
}

// 4. It keeps changing: refuse after the set number of tries and leave the file as Claude Code left it.
{
  fs.writeFileSync(file, JSON.stringify({ v: 0 }));
  const { wrapped, counts } = fsWith({ onFsync: (k) => fs.writeFileSync(file, JSON.stringify({ v: k })) });
  let err = null;
  try { writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath }); } catch (e) { err = e; }
  assert(err && err.code === 'CHANGED_DURING_WRITE' && err.attempts === DEFAULT_ATTEMPTS && /kept changing/.test(err.message), 'it refuses with its own code and the number of tries');
  assert(counts.rename === 0 && JSON.parse(fs.readFileSync(file, 'utf8')).v === DEFAULT_ATTEMPTS, "nothing is renamed: the file holds Claude Code's last write");
  assert(tmpLeft().length === 0, 'no temporary file is left after the refusal');
}

// 5. Unreadable JSON: refused before any write, file untouched.
{
  fs.writeFileSync(file, '{broken');
  const { wrapped, counts } = fsWith({});
  let err = null;
  try { writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath }); } catch (e) { err = e; }
  assert(err && err.code === 'UNPARSEABLE' && counts.open === 0 && fs.readFileSync(file, 'utf8') === '{broken', 'a broken file refuses with UNPARSEABLE and nothing is written');
}

// 6. A read error other than "missing" is thrown as it is, not treated as an empty file.
{
  fs.writeFileSync(file, JSON.stringify({ keep: 1 }));
  const wrapped = Object.create(fs);
  wrapped.readFileSync = () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); };
  let err = null;
  try { writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath }); } catch (e) { err = e; }
  assert(err && err.code === 'EBUSY' && JSON.parse(fs.readFileSync(file, 'utf8')).keep === 1, 'EBUSY on the read refuses with its code; the file is kept');
}

// 7. A failed rename removes the temporary copy and passes the error on.
{
  fs.writeFileSync(file, JSON.stringify({ keep: 1 }));
  const { wrapped } = fsWith({ onRename: () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); } });
  let err = null;
  try { writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath }); } catch (e) { err = e; }
  assert(err && err.code === 'EPERM' && !err.tmpLeft && tmpLeft().length === 0, 'EPERM on the rename refuses with its code and leaves no temporary file');
}

// 8. A brief hold on the second read (EBUSY) counts as a change: the next try writes it.
{
  fs.writeFileSync(file, JSON.stringify({ keep: 1, projects: {} }));
  let reads = 0;
  const wrapped = Object.create(fs);
  wrapped.readFileSync = (...a) => { reads++; if (reads === 2) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return fs.readFileSync(...a); };
  const res = writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(res.attempts === 2 && data.keep === 1 && trust.isTrusted(JSON.stringify(data), SANDBOX) && tmpLeft().length === 0, 'EBUSY on the second read starts again, and the second try writes it');
}

// 9. The copy is written with writeFileSync on the open file, which writes every byte.
{
  fs.writeFileSync(file, JSON.stringify({ projects: {} }));
  const seen = [];
  const wrapped = Object.create(fs);
  wrapped.writeSync = () => { throw new Error('writeSync must not be used: it can write only part'); };
  wrapped.writeFileSync = (target, data, ...rest) => { seen.push(typeof target); return fs.writeFileSync(target, data, ...rest); };
  writeClaudeJson({ fs: wrapped, filePath: file, transform: addTrust, tmpPath });
  assert(seen.includes('number') && trust.isTrusted(fs.readFileSync(file, 'utf8'), SANDBOX), 'the copy is written whole through writeFileSync(fd, ...)');
}

fs.rmSync(home, { recursive: true, force: true });
process.stdout.write(`\nclaude-json-write: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
