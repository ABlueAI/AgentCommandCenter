'use strict';
// Run: node app/composer/event-log.test.js
//
// S76: the Composer's event log (app/composer/event-log.js). Appends are one fsynced line each and
// fill in v, seq and at; a record that doesn't fit the contract is refused and nothing is written;
// the log survives a restart (a new log object over the same folder reads every record back); and
// each failure path refuses visibly (docs/PLAN-1.1.md "S51 details", S76): a torn last record, a
// corrupt record and a log that won't open are each named, reported to the error-log hook, never
// read as an empty log, and the other records still come back. A torn line is closed off, never
// rewritten. An unreadable log refuses appends, so nothing starts without its intent on record.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEventLog, parseLogText, LOG_FILE, PROBLEM } = require('./event-log');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-event-log-'));
let n = 0;
const freshDir = () => path.join(tmpRoot, `case-${++n}`);
const clock = () => new Date('2026-12-07T01:00:00.000Z');

const START = { kind: 'intent', action: 'start', task_id: 'task-a', lane_id: 'lane-1', provider: 'claude',
  model: 'opus-5.5', effort: 'high', tier: 1, session_id: '0b6f3a52-6c1e-4d0e-9b5a-0d6a3f1e2c4b', repo: 'AgentCommandCenter' };
const STATE = { kind: 'state', task_id: 'task-a', pane_id: 'pane-7', to: 'working' };

process.stdout.write('Appending\n');
{
  const dir = freshDir();
  const log = createEventLog({ dir, now: clock });
  assert(log.append(START).ok === false, 'append before readBack is refused');
  const rb = log.readBack();
  assert(rb.state === 'ok' && rb.records.length === 0 && rb.problems.length === 0, 'a first run with no log reads as an empty log with no problems');
  const a = log.append(START);
  const b = log.append(STATE);
  assert(a.ok && a.record.seq === 1 && a.record.v === 1 && a.record.at === '2026-12-07T01:00:00.000Z', 'append fills in v, seq and at');
  assert(b.ok && b.record.seq === 2, 'seq rises by one per record');
  const text = fs.readFileSync(path.join(dir, LOG_FILE), 'utf8');
  assert(text.split('\n').length === 3 && text.endsWith('\n'), 'one line per record, each ending in a newline');
  const bad = log.append({ kind: 'intent', action: 'kill', task_id: 'task-a', lane_id: 'lane-1' });
  assert(!bad.ok && /does not fit/.test(bad.reason), 'a record that does not fit the contract is refused with the reason');
  assert(fs.readFileSync(path.join(dir, LOG_FILE), 'utf8') === text, 'a refused record writes nothing');
  assert(!log.append({ ...STATE, planted: 'run this' }).ok, 'an extra field (a planted instruction) is refused');
  assert(!log.append(null).ok && !log.append([]).ok, 'a non-object is refused');

  process.stdout.write('\nThe log survives a restart\n');
  const again = createEventLog({ dir, now: clock });
  const rb2 = again.readBack();
  assert(rb2.state === 'ok' && rb2.records.length === 2 && rb2.problems.length === 0, 'a new log over the same folder reads both records back');
  assert(rb2.records[0].kind === 'intent' && rb2.records[0].session_id === START.session_id, 'the intent comes back whole, session id included');
  const c = again.append({ kind: 'pause', by: 'button' });
  assert(c.ok && c.record.seq === 3, 'after a restart, seq carries on from the last record');
}

process.stdout.write('\nA torn last record (a kill during an append)\n');
{
  const dir = freshDir();
  const seed = createEventLog({ dir, now: clock });
  seed.readBack();
  seed.append(START);
  seed.append(STATE);
  fs.appendFileSync(path.join(dir, LOG_FILE), '{"v":1,"seq":3,"at":"2026-12-07T01:00:00Z","kind":"st');
  const seen = [];
  const log = createEventLog({ dir, now: clock, onProblem: (p) => seen.push(p) });
  const rb = log.readBack();
  assert(rb.state === 'ok' && rb.records.length === 2, 'the two whole records still come back');
  assert(rb.problems.length === 1 && rb.problems[0].kind === PROBLEM.TORN && rb.problems[0].line === 3, 'the torn line is named torn_last_record with its line number');
  assert(seen.length === 1 && seen[0].kind === PROBLEM.TORN, 'the torn line is reported to the error log');
  const d = log.append({ kind: 'resume', by: 'button' });
  assert(d.ok && d.record.seq === 3, 'the next append still works');
  const lines = fs.readFileSync(path.join(dir, LOG_FILE), 'utf8').split('\n');
  assert(lines[2].endsWith('"kind":"st') && JSON.parse(lines[3]).kind === 'resume', 'the torn fragment is closed off on its own line, never rewritten');
  const rb2 = createEventLog({ dir, now: clock }).readBack();
  assert(rb2.records.length === 3 && rb2.problems.length === 1 && rb2.problems[0].kind === PROBLEM.CORRUPT && rb2.problems[0].line === 3,
    'read back again, the old fragment is a named corrupt line and every whole record comes back');
}
{
  const dir = freshDir();
  fs.mkdirSync(dir, { recursive: true });
  const whole = JSON.stringify({ ...START, v: 1, seq: 1, at: '2026-12-07T01:00:00Z' });
  fs.writeFileSync(path.join(dir, LOG_FILE), whole); // whole record, newline lost
  const log = createEventLog({ dir, now: clock });
  const rb = log.readBack();
  assert(rb.records.length === 1 && rb.problems.length === 0, 'a whole last record that only lost its newline is kept');
  log.append(STATE);
  const rb2 = createEventLog({ dir, now: clock }).readBack();
  assert(rb2.records.length === 2 && rb2.problems.length === 0, 'and the next append starts on a new line');
}

process.stdout.write('\nCorrupt records\n');
{
  const rec = (o) => JSON.stringify({ v: 1, at: '2026-12-07T01:00:00Z', ...o });
  const text = [
    rec({ ...START, seq: 1 }),
    'not json at all',
    rec({ seq: 2, kind: 'state', pane_id: 'pane-7', to: 'exploded' }),
    rec({ seq: 2, kind: 'pause', by: 'button' }),
    rec({ seq: 2, kind: 'pause', by: 'button' }),
    rec({ seq: 3, v: 2, kind: 'pause', by: 'button' }),
    '',
    rec({ seq: 9, kind: 'resume', by: 'phrase' }),
  ].join('\n') + '\n';
  const r = parseLogText(text);
  assert(r.records.map((x) => x.seq).join(',') === '1,2,9', 'only the good records come back, in order');
  const byLine = Object.fromEntries(r.problems.map((p) => [p.line, p]));
  assert(r.problems.every((p) => p.kind === PROBLEM.CORRUPT), 'each bad line is a corrupt_record');
  assert(/not JSON/.test(byLine[2].reason), 'a line that is not JSON is named');
  assert(/does not fit/.test(byLine[3].reason), 'a line with an unknown state is named');
  assert(/does not rise/.test(byLine[5].reason), 'a repeated seq is named');
  assert(/does not fit/.test(byLine[6].reason), 'a record of another version is named');
  assert(/empty line/.test(byLine[7].reason), 'an empty line is named');
  assert(r.lastSeq === 9, 'seq carries on from the highest good record');
  const long = rec({ seq: 1, kind: 'message', from: 'blue', text: 'x'.repeat(70 * 1024) });
  assert(/longer than/.test(parseLogText(long + '\n').problems[0].reason), 'an over-long line is named without parsing it');
  assert(parseLogText(rec({ ...START, seq: 1 }) + '\r\n').records.length === 1, 'a Windows line ending is read');
}

process.stdout.write('\nA log that will not open\n');
{
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, LOG_FILE), { recursive: true }); // a folder where the file should be
  const seen = [];
  const log = createEventLog({ dir, now: clock, onProblem: (p) => seen.push(p) });
  const rb = log.readBack();
  assert(rb.state === 'unreadable' && /could not be read/.test(rb.reason), 'a log that cannot be read is unreadable with the reason, not an empty log');
  assert(rb.problems.length === 1 && rb.problems[0].kind === PROBLEM.UNREADABLE && seen.length === 1, 'it is named and reported to the error log');
  const a = log.append(START);
  assert(!a.ok && /could not be read/.test(a.reason), 'an unreadable log refuses appends, so nothing starts without its intent on record');
}
{
  const failing = {
    mkdirSync() {}, statSync() { const e = new Error('permission denied'); e.code = 'EACCES'; throw e; },
    readFileSync() { throw new Error('unreachable'); },
  };
  const rb = createEventLog({ dir: '/nowhere', fs: failing }).readBack();
  assert(rb.state === 'unreadable' && /EACCES/.test(rb.reason), 'a permission error is named with its code');
  const huge = { mkdirSync() {}, statSync() { return { size: 65 * 1024 * 1024 }; }, readFileSync() { throw new Error('read anyway'); } };
  const rb2 = createEventLog({ dir: '/big', fs: huge }).readBack();
  assert(rb2.state === 'unreadable' && /read limit/.test(rb2.reason), 'a log over the read limit is refused by name, not read');
}
{
  const dir = freshDir();
  const real = require('fs');
  let failWrite = false;
  const flaky = { ...real, writeSync(fd, s) { if (failWrite) { real.writeSync(fd, s.slice(0, 5)); throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } return real.writeSync(fd, s); } };
  const seen = [];
  const log = createEventLog({ dir, fs: flaky, now: clock, onProblem: (p) => seen.push(p) });
  log.readBack();
  log.append(START);
  failWrite = true;
  const bad = log.append(STATE);
  assert(!bad.ok && /ENOSPC/.test(bad.reason) && seen.length === 1, 'a failed write is refused with the reason and reported');
  failWrite = false;
  const ok = log.append(STATE);
  assert(ok.ok && ok.record.seq === 3, 'the next append works, with a seq above the failed one (a failed append uses up its seq)');
  const rb = createEventLog({ dir, now: clock }).readBack();
  assert(rb.records.length === 2 && rb.problems.length === 1 && rb.problems[0].kind === PROBLEM.CORRUPT,
    'the partial line the failed write left is named on read-back, and both good records come back');
}
{
  const dir = freshDir();
  const log = createEventLog({ dir, now: clock, onProblem: () => { throw new Error('logger broke'); } });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, LOG_FILE), 'garbage\n');
  const rb = log.readBack();
  assert(rb.problems.some((p) => /problem reporter failed/.test(p.reason)), 'a problem reporter that throws is itself named, never lost');
}
{
  // The whole line reaches the disk, then fsync fails: the caller is told it failed and does nothing.
  const dir = freshDir();
  const real = require('fs');
  let failSync = false;
  const flaky = { ...real, fsyncSync(fd) { if (failSync) { failSync = false; throw Object.assign(new Error('I/O error'), { code: 'EIO' }); } return real.fsyncSync(fd); } };
  const seen = [];
  const log = createEventLog({ dir, fs: flaky, now: clock, onProblem: (p) => seen.push(p) });
  log.readBack();
  log.append(START);
  failSync = true;
  const bad = log.append({ ...STATE, pane_id: 'pane-refused' });
  assert(!bad.ok && /EIO/.test(bad.reason) && seen[0].kind === PROBLEM.WRITE_FAILED, 'an fsync failure after a full write is refused and named write_failed');
  const good = log.append({ ...STATE, pane_id: 'pane-real' });
  assert(good.ok && good.record.seq === 3, 'the next append takes a higher seq than the refused one');
  const rb = createEventLog({ dir, now: clock }).readBack();
  const real3 = rb.records.find((r) => r.seq === 3);
  assert(real3 && real3.pane_id === 'pane-real', 'on read-back the record the caller was told succeeded is there, never replaced by the refused one');
  assert(rb.problems.every((p) => p.kind === PROBLEM.CORRUPT && /empty line/.test(p.reason)), 'the only damage named is the empty line that closed off the uncertain write');
}
{
  // writeSync returns fewer bytes than asked, without throwing.
  const dir = freshDir();
  const real = require('fs');
  let shortOnce = false;
  const shorty = { ...real, writeSync(fd, str) { if (shortOnce) { shortOnce = false; real.writeSync(fd, str.slice(0, 7)); return 7; } return real.writeSync(fd, str); } };
  const log = createEventLog({ dir, fs: shorty, now: clock });
  log.readBack();
  log.append(START);
  shortOnce = true;
  const bad = log.append(STATE);
  assert(!bad.ok && /short write/.test(bad.reason), 'a short write is refused, never reported as on disk');
  assert(log.append(STATE).ok, 'and the next append works');
  const rb = createEventLog({ dir, now: clock }).readBack();
  assert(rb.records.length === 2 && rb.problems.length === 1 && rb.problems[0].kind === PROBLEM.CORRUPT, 'the fragment is named and both good records come back');
}
{
  // openSync fails: nothing was written, so no newline is owed.
  const dir = freshDir();
  const real = require('fs');
  let failOpen = false;
  const noopen = { ...real, openSync(...a) { if (failOpen) { failOpen = false; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } return real.openSync(...a); } };
  const log = createEventLog({ dir, fs: noopen, now: clock });
  log.readBack();
  log.append(START);
  failOpen = true;
  const bad = log.append(STATE);
  assert(!bad.ok && /EBUSY/.test(bad.reason), 'a log that cannot be opened for writing is refused with the reason');
  assert(log.append(STATE).ok && createEventLog({ dir, now: clock }).readBack().problems.length === 0, 'and leaves no false empty line behind');
}
process.stdout.write('\nArchiving a log that has grown (issue #618)\n');
{
  const dir = freshDir();
  const seen = [];
  const log = createEventLog({ dir, now: clock, onProblem: (p) => seen.push(p) });
  assert(log.archive().ok === false, 'archive before readBack is refused');
  log.readBack();
  log.append(START); log.append(STATE);
  const before = fs.readFileSync(path.join(dir, LOG_FILE), 'utf8');
  const rb = createEventLog({ dir, now: clock }).readBack();
  assert(rb.size === Buffer.byteLength(before, 'utf8'), 'readBack reports the log\'s size in bytes');
  const done = log.archive();
  assert(done.ok && path.basename(done.archivedTo) === 'event-log.2026-12-07T01-00-00-000Z.jsonl' && path.dirname(done.archivedTo) === dir,
    'archive moves the log to event-log.<UTC time>.jsonl in the same folder');
  assert(fs.readFileSync(done.archivedTo, 'utf8') === before && !fs.existsSync(path.join(dir, LOG_FILE)), 'the archive holds every byte of the old log, and the log file is gone until the next append');
  const next = log.append(STATE);
  assert(next.ok && next.record.seq === 1, 'the next append starts a new file at seq 1');
  const fresh = createEventLog({ dir, now: clock }).readBack();
  assert(fresh.state === 'ok' && fresh.records.length === 1 && fresh.problems.length === 0, 'a read-back of the new file sees only the new record, with no problem');
  assert(parseLogText(fs.readFileSync(done.archivedTo, 'utf8')).records.length === 2, 'and the archive still reads back as 2 records');
  // The same name twice (two archives in one millisecond) never overwrites the first.
  const again = log.archive();
  assert(again.ok === false && /already exists/.test(again.reason) && seen.some((p) => p.kind === PROBLEM.ARCHIVE_FAILED),
    'a second archive at the same instant is refused and reported, never overwriting the first');
  assert(log.append(STATE).ok, 'and the log is still usable after the refused archive');
}
{
  // A log that ends in a torn line: the torn fragment goes to the archive with the rest, and the new file starts clean.
  const dir = freshDir();
  const log = createEventLog({ dir, now: clock });
  log.readBack();
  log.append(START);
  fs.appendFileSync(path.join(dir, LOG_FILE), '{"v":1,"seq":3');
  const torn = log.readBack();
  assert(torn.problems.length === 1 && torn.problems[0].kind === PROBLEM.TORN, 'the log ends in a torn fragment before the archive');
  const done = log.archive();
  assert(done.ok && fs.readFileSync(done.archivedTo, 'utf8').endsWith('{"v":1,"seq":3'), 'the archive keeps the torn fragment as evidence');
  assert(log.append(STATE).ok, 'the first append after the archive works');
  const fresh = createEventLog({ dir, now: clock }).readBack();
  assert(fresh.records.length === 1 && fresh.problems.length === 0, 'the new file has exactly that record and no problem: the fragment did not leak into it');
}
{
  // A rename that fails leaves the log as it was, usable, with the reason reported.
  const dir = freshDir();
  const seen = [];
  const failing = { ...fs, renameSync() { throw Object.assign(new Error('file is in use'), { code: 'EBUSY' }); } };
  const log = createEventLog({ dir, fs: failing, now: clock, onProblem: (p) => seen.push(p) });
  log.readBack();
  log.append(START);
  const res = log.archive();
  assert(res.ok === false && /EBUSY/.test(res.reason) && seen.some((p) => p.kind === PROBLEM.ARCHIVE_FAILED && /EBUSY/.test(p.reason)),
    'a failing rename is refused with the reason and reported as archive_failed');
  assert(log.append(STATE).ok && createEventLog({ dir, now: clock }).readBack().records.length === 2, 'the log keeps its records and its seq after a failed archive');
  // A disk that won't answer whether the archive name is free: refused, never a guess.
  const deaf = { ...fs, statSync(p, ...rest) {
    if (/event-log\.2026/.test(String(p))) throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return fs.statSync(p, ...rest);
  } };
  const bad = createEventLog({ dir: freshDir(), fs: deaf, now: clock });
  bad.readBack();
  bad.append(START);
  const refused = bad.archive();
  assert(refused.ok === false && /EACCES/.test(refused.reason) && bad.append(STATE).ok, 'an archive that cannot check its target name is refused with the reason, and the log stays usable');
}
let threw = null;
try { createEventLog({}); } catch (e) { threw = e; }
assert(threw && /needs a dir/.test(threw.message), 'a log with no folder is refused at creation');

fs.rmSync(tmpRoot, { recursive: true, force: true });
process.stdout.write(`\ncomposer-event-log: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
