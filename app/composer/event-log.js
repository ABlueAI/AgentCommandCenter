'use strict';

// S76: the Composer's event log (docs/COMPOSER-V1.md "V5"; record format in contracts.js and
// docs/COMPOSER-CONTRACTS.md "The event log").
//
// One JSON object per line, append only. The app writes the record BEFORE the side effect it
// describes (intent first), so a kill at any point leaves a log that says what was about to happen.
// Each append is one write of the whole line followed by an fsync, so a kill can tear at most the
// last line.
//
// Reading back never hides a problem (docs/PLAN-1.1.md "S51 details", S76's failure paths):
//   - a torn last record (a kill during an append) is named `torn_last_record`;
//   - a line that isn't JSON, doesn't fit the record schema, or whose `seq` doesn't rise is named
//     `corrupt_record` with its line number;
//   - a log that won't open or read is `unreadable` with the reason, never read as an empty log.
// Every good record is still returned, so the other tasks' true states still show. The file is
// never rewritten or truncated: before the next append after a torn line, a newline closes it off,
// so the fragment stays in the file (as evidence) on a line of its own.
//
// A log that keeps growing is moved aside before it reaches the read limit, never deleted or rewritten:
// archive() renames the whole file to event-log.<UTC time>.jsonl in the same folder and the next
// append starts a new file at seq 1 ("seq" rises within one file). The app calls it at start-up, and
// only when the recovery card shows nothing to restart (app/composer/startup.js), because restart
// recovery folds the records of the current file and an archived task would vanish from the card.
//
// Dependencies are passed in (fs, clock), so the tests can simulate kills and failing disks.

const path = require('path');
const { CONTRACT_VERSION, schemas, describeIssues } = require('./contracts');

const LOG_FILE = 'event-log.jsonl';
const MAX_LINE_BYTES = 64 * 1024; // far above any record the schema allows; a longer line is corrupt
const MAX_LOG_BYTES = 64 * 1024 * 1024; // read back at most this much; a larger log is refused visibly
const ROTATE_AT_BYTES = 48 * 1024 * 1024; // the app archives a log this big at start-up, well before the limit

const PROBLEM = Object.freeze({
  TORN: 'torn_last_record',
  CORRUPT: 'corrupt_record',
  UNREADABLE: 'unreadable',
  WRITE_FAILED: 'write_failed',
  ARCHIVE_FAILED: 'archive_failed',
  NEAR_LIMIT: 'log_near_limit', // set by the start-up step when a big log was not archived
});

function errText(e) {
  if (!e) return 'unknown error';
  return e.code ? `${e.code}: ${e.message}` : String(e.message || e);
}

// Parses the text of a log file. Pure. Returns { records, problems, lastSeq, endsWithNewline }.
function parseLogText(text) {
  const records = [];
  const problems = [];
  let lastSeq = 0;
  if (text === '') return { records, problems, lastSeq, endsWithNewline: true };
  const endsWithNewline = text.endsWith('\n');
  const lines = text.split('\n');
  if (endsWithNewline) lines.pop(); // the empty string after the final newline
  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const isLast = i === lines.length - 1;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    // A last line with no newline is a write that was cut off, unless it is a whole, valid record.
    const torn = isLast && !endsWithNewline;
    const bad = (reason) => problems.push({ kind: torn ? PROBLEM.TORN : PROBLEM.CORRUPT, line: lineNo, reason });
    if (line.trim() === '') { bad('empty line'); return; }
    if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) { bad(`line longer than ${MAX_LINE_BYTES} bytes`); return; }
    let value;
    // The parser's own message quotes the line's text, so it is not repeated in the problem.
    try { value = JSON.parse(line); } catch { bad('not JSON'); return; }
    const parsed = schemas.EventRecord.safeParse(value);
    if (!parsed.success) { bad(`does not fit the event record: ${describeIssues(parsed.error)}`); return; }
    if (parsed.data.seq <= lastSeq) { bad(`seq ${parsed.data.seq} does not rise after ${lastSeq}`); return; }
    lastSeq = parsed.data.seq;
    records.push({ ...parsed.data, line: lineNo });
  });
  return { records, problems, lastSeq, endsWithNewline };
}

/**
 * createEventLog({ dir, fs, now, onProblem })
 *
 *   dir        the folder that holds event-log.jsonl (the app passes <userData>/composer)
 *   fs         Node's fs (or a test double with the same sync calls)
 *   now        () => Date
 *   onProblem  (problem) => void, called for every problem found or hit, so the app's error log
 *              names each one (a throw inside it is caught, never lost silently: it is added to
 *              the problems list)
 *
 * readBack() must run once before append(). Returns:
 *   { state: 'ok', records, problems }            problems may list torn or corrupt lines
 *   { state: 'unreadable', reason, records: [], problems: [{ kind: 'unreadable', reason }] }
 * After an unreadable read-back, append() refuses: the app must not start anything whose intent it
 * can't record.
 */
function createEventLog(options) {
  const o = options || {};
  if (typeof o.dir !== 'string' || !o.dir) throw new TypeError('createEventLog needs a dir');
  const fs = o.fs || require('fs');
  const now = typeof o.now === 'function' ? o.now : () => new Date();
  const onProblem = typeof o.onProblem === 'function' ? o.onProblem : null;
  const file = path.join(o.dir, LOG_FILE);

  let ready = false; // readBack ran and the log is usable
  let lastSize = 0; // the size of the file when readBack last looked
  let refusedReason = 'the event log was not read back yet';
  let lastSeq = 0;
  let needsNewline = false; // the file ends in a torn line that the next append must close off
  const problems = [];

  function report(problem) {
    problems.push(problem);
    if (!onProblem) return;
    try { onProblem(problem); }
    catch (e) { problems.push({ kind: PROBLEM.UNREADABLE, reason: `the problem reporter failed: ${errText(e)}` }); }
  }

  function readBack() {
    problems.length = 0;
    ready = false;
    lastSize = 0;
    let text;
    try {
      fs.mkdirSync(o.dir, { recursive: true });
      let size = 0;
      try { size = fs.statSync(file).size; }
      catch (e) { if (e && e.code === 'ENOENT') size = -1; else throw e; }
      if (size === -1) text = ''; // first run: no log yet, which is an empty log, not an error
      else if (size > MAX_LOG_BYTES) throw new Error(`the log is ${size} bytes, over the ${MAX_LOG_BYTES}-byte read limit`);
      else { lastSize = size; text = fs.readFileSync(file, 'utf8'); }
    } catch (e) {
      refusedReason = `the event log could not be read (${errText(e)})`;
      const problem = { kind: PROBLEM.UNREADABLE, reason: refusedReason, file };
      report(problem);
      return { state: 'unreadable', reason: refusedReason, file, records: [], problems: problems.slice() };
    }
    const parsed = parseLogText(text);
    for (const p of parsed.problems) report({ ...p, file });
    lastSeq = parsed.lastSeq;
    needsNewline = !parsed.endsWithNewline;
    ready = true;
    refusedReason = null;
    return { state: 'ok', file, size: lastSize, records: parsed.records, problems: problems.slice() };
  }

  // Moves the whole log file aside as event-log.<UTC time>.jsonl and starts the next file empty.
  // Nothing is deleted, rewritten or truncated. Returns { ok: true, archivedTo } or { ok: false,
  // reason }: a failure is reported (kind archive_failed) and leaves the log exactly as it was, still
  // usable. It refuses before readBack, on an unreadable log, and when the archive name is taken.
  function archive() {
    if (!ready) return { ok: false, reason: refusedReason || 'the event log is not open' };
    const to = path.join(o.dir, `event-log.${now().toISOString().replace(/[:.]/g, '-')}.jsonl`);
    try {
      // Best effort: the name check and the rename are two steps, and a rename replaces an existing file
      // on every platform. Only the Mako that holds the profile lease writes this folder, and the name
      // has millisecond precision, so a file taking the name in between is not expected.
      let taken = true;
      try { fs.statSync(to); } catch (e) { if (e && e.code === 'ENOENT') taken = false; else throw e; }
      if (taken) throw new Error(`${to} already exists`);
      fs.renameSync(file, to);
    } catch (e) {
      const reason = `the event log could not be archived (${errText(e)})`;
      report({ kind: PROBLEM.ARCHIVE_FAILED, reason, file });
      return { ok: false, reason };
    }
    lastSeq = 0;
    needsNewline = false;
    lastSize = 0;
    return { ok: true, archivedTo: to };
  }

  // Appends one record. `event` is the record without v, seq and at, which are filled in here.
  // Returns { ok: true, record } once the line is on disk (fsync), or { ok: false, reason } and
  // writes nothing the caller can mistake for success.
  function append(event) {
    if (!ready) return { ok: false, reason: refusedReason || 'the event log is not open' };
    if (!event || typeof event !== 'object' || Array.isArray(event)) return { ok: false, reason: 'not an event' };
    const record = { ...event, v: CONTRACT_VERSION, seq: lastSeq + 1, at: now().toISOString() };
    const parsed = schemas.EventRecord.safeParse(record);
    if (!parsed.success) return { ok: false, reason: `does not fit the event record: ${describeIssues(parsed.error)}` };
    const line = (needsNewline ? '\n' : '') + JSON.stringify(parsed.data) + '\n';
    let fd = null;
    try {
      fd = fs.openSync(file, 'a');
    } catch (e) {
      // Nothing was written, so the file's ending and the seq are unchanged.
      const reason = `the event log could not be opened for writing (${errText(e)})`;
      report({ kind: PROBLEM.WRITE_FAILED, reason, file });
      return { ok: false, reason };
    }
    // From here the line may reach the disk whatever happens next, so its seq is used up even on a
    // failure: a later record always gets a higher seq, and a record the caller was told failed
    // can never take the place of one it was told succeeded.
    lastSeq = parsed.data.seq;
    try {
      const want = Buffer.byteLength(line, 'utf8');
      const wrote = fs.writeSync(fd, line);
      if (wrote !== want) throw Object.assign(new Error(`short write: ${wrote} of ${want} bytes`), { code: 'ESHORTWRITE' });
      fs.fsyncSync(fd);
    } catch (e) {
      // The line may be partly or wholly on disk: the next append starts on a new line, and the
      // next read-back names a partial line. The log stays usable for later appends.
      needsNewline = true;
      const reason = `the event log could not be written (${errText(e)})`;
      report({ kind: PROBLEM.WRITE_FAILED, reason, file });
      return { ok: false, reason };
    } finally {
      try { fs.closeSync(fd); } catch { /* the write already succeeded or was reported */ }
    }
    needsNewline = false;
    return { ok: true, record: parsed.data };
  }

  return {
    file,
    readBack,
    append,
    archive,
    problems: () => problems.slice(),
    isReady: () => ready,
  };
}

module.exports = { LOG_FILE, MAX_LINE_BYTES, MAX_LOG_BYTES, ROTATE_AT_BYTES, PROBLEM, parseLogText, createEventLog };
