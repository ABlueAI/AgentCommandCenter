'use strict';

// S73 agent records: a main-owned record of each agent worktree Mako creates (its short id, repo,
// worktree folder, branch, optional name and task text, the CLI chosen at creation, and when it was
// made). list-worktrees joins these to `git worktree list` by folder, so a row can show the name the
// user typed and a Claude or Codex badge without running git once per row.
//
// The path is fixed beneath Electron userData (so the S07 dev copy keeps its own file); callers never
// supply a path. Malformed data is preserved and refused, never repaired or replaced, the same rule
// as session-memory.js and quick-links-store.js. Records are only ever added: removing a worktree
// leaves its record (a later list simply doesn't match it), and at the cap the oldest record drops.

const fs = require('fs');
const path = require('path');
const { validateTask, validateDisplayName, validateTaskText } = require('./task-name');

const FILENAME = 'agent-records.json';
const VERSION = 1;
const MAX_RECORDS = 1000;          // oldest records drop off first
const MAX_FILE_BYTES = 2097152;    // 2 MiB; 1000 records are well under it
const MAX_PATH_LENGTH = 1024;
const PROVIDERS = Object.freeze(['claude', 'codex', 'gemini']);
const ID_RE = /^[a-z][a-z2-7]{7}$/;
// Issue (item 3a, 2026-12-25 audit): on Windows a virus scanner or indexer that briefly holds the
// record file fails the rename with EPERM, EACCES or EBUSY. Those codes, and only those, are tried
// again after a short wait: four tries, 170 ms at most, then the refusal carries the last code.
const RENAME_RETRY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_WAITS_MS = Object.freeze([20, 50, 100]);
// The store is synchronous (main calls add() inline), so the wait blocks this thread for its few ms.
function defaultSleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

const REASON = Object.freeze({
  READ_FAILED: 'agent-records-read-failed',
  REPARSE_POINT: 'agent-records-reparse-point-refused',
  NOT_REGULAR_FILE: 'agent-records-not-regular-file',
  TOO_LARGE: 'agent-records-too-large',
  INVALID_UTF8: 'agent-records-invalid-utf8',
  INVALID: 'agent-records-invalid',
  WRITE_FAILED: 'agent-records-write-failed',
  BAD_RECORD: 'agent-records-bad-record',
  DUPLICATE: 'agent-records-duplicate',
});

// A read or write failure carries the error's code (EACCES, EBUSY, ...) so Logs can say which.
function refuse(reason, error) {
  const out = { ok: false, reason };
  if (error && typeof error.code === 'string') out.code = error.code;
  return out;
}

function isPath(v) { return typeof v === 'string' && v.length > 0 && v.length <= MAX_PATH_LENGTH && !v.includes('\0') && path.isAbsolute(v); }
function isIsoTime(v) { return typeof v === 'string' && v.length <= 40 && ISO_RE.test(v) && !Number.isNaN(Date.parse(v)); }
function optionalName(v) { return v === null || (typeof v === 'string' && validateDisplayName(v).ok); }
function optionalTaskText(v) { return v === null || (typeof v === 'string' && validateTaskText(v).ok); }

const KEYS = ['id', 'repo', 'worktree', 'branch', 'name', 'taskText', 'provider', 'createdAt', 'automatic'];

function validRecord(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const keys = Object.keys(r);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return false;
  return typeof r.id === 'string' && ID_RE.test(r.id) && validateTask(r.id).ok
    && isPath(r.repo) && isPath(r.worktree)
    && r.branch === `agent/${r.id}`
    && optionalName(r.name) && optionalTaskText(r.taskText)
    && (r.provider === null || PROVIDERS.includes(r.provider))
    && isIsoTime(r.createdAt)
    && typeof r.automatic === 'boolean';
}

function parseText(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { return refuse(REASON.INVALID); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.version !== VERSION || !Array.isArray(doc.records)) {
    return refuse(REASON.INVALID);
  }
  if (doc.records.length > MAX_RECORDS || !doc.records.every(validRecord)) return refuse(REASON.INVALID);
  if (new Set(doc.records.map((r) => r.id)).size !== doc.records.length) return refuse(REASON.INVALID);
  return { ok: true, records: doc.records };
}

/** Build a record from the creation request; null fields stay null. Returns { ok, record } or a refusal. */
function makeRecord({ id, repo, worktree, name = null, taskText = null, provider = null, createdAt, automatic = false } = {}) {
  const rec = { id, repo, worktree, branch: `agent/${id}`, name, taskText, provider, createdAt, automatic };
  return validRecord(rec) ? { ok: true, record: rec } : refuse(REASON.BAD_RECORD);
}

function createAgentRecordStore({ userDataDir, fsImpl = fs, sleepSync = defaultSleepSync } = {}) {
  if (typeof userDataDir !== 'string' || !userDataDir) throw new Error('agent-records: userDataDir is required');
  const filePath = path.join(userDataDir, FILENAME);

  function list() {
    let stat;
    try { stat = fsImpl.lstatSync(filePath); }
    catch (error) {
      if (error && error.code === 'ENOENT') return { ok: true, records: [] };
      return refuse(REASON.READ_FAILED, error);
    }
    if (stat.isSymbolicLink()) return refuse(REASON.REPARSE_POINT);
    if (!stat.isFile()) return refuse(REASON.NOT_REGULAR_FILE);
    if (stat.size > MAX_FILE_BYTES) return refuse(REASON.TOO_LARGE);
    let bytes;
    try { bytes = fsImpl.readFileSync(filePath); }
    catch (error) { return refuse(REASON.READ_FAILED, error); }
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE_BYTES) return refuse(REASON.TOO_LARGE);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); }
    catch { return refuse(REASON.INVALID_UTF8); }
    return parseText(text);
  }

  function write(records) {
    const text = JSON.stringify({ version: VERSION, records }, null, 2) + '\n';
    const tempPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    let fd = null;
    try {
      fsImpl.mkdirSync(userDataDir, { recursive: true });
      // Same atomic writer as quick-links-store.js: exclusive temp, flush, one rename.
      fd = fsImpl.openSync(tempPath, 'wx', 0o600);
      fsImpl.writeFileSync(fd, text, { encoding: 'utf8' });
      fsImpl.fsyncSync(fd);
      fsImpl.closeSync(fd);
      fd = null;
      for (let attempt = 0; ; attempt++) {
        try { fsImpl.renameSync(tempPath, filePath); break; }
        catch (error) {
          const retry = error && RENAME_RETRY_CODES.includes(error.code) && attempt < RENAME_WAITS_MS.length;
          if (!retry) throw error;
          sleepSync(RENAME_WAITS_MS[attempt]);
        }
      }
    } catch (error) {
      if (fd !== null) { try { fsImpl.closeSync(fd); } catch { /* bounded cleanup */ } }
      try { fsImpl.rmSync(tempPath, { force: true }); } catch { /* bounded cleanup */ }
      return refuse(REASON.WRITE_FAILED, error);
    }
    return { ok: true };
  }

  // A file that can't be read is never overwritten: the refusal is returned and the file kept.
  function add(record) {
    if (!validRecord(record)) return refuse(REASON.BAD_RECORD);
    const cur = list();
    if (!cur.ok) return cur;
    if (cur.records.some((r) => r.id === record.id)) return refuse(REASON.DUPLICATE);
    const next = cur.records.concat([record]);
    while (next.length > MAX_RECORDS) next.shift();
    const w = write(next);
    return w.ok ? { ok: true, record } : w;
  }

  return { list, add, filePath: () => filePath };
}

module.exports = {
  FILENAME, VERSION, MAX_RECORDS, MAX_FILE_BYTES, PROVIDERS, REASON,
  createAgentRecordStore, makeRecord, validRecord, parseText,
};
