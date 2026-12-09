'use strict';

// S78: the Stop hook that hands a worker's receipt to the app (docs/COMPOSER-V1.md "V4a").
//
// Claude Code runs this as a `Stop` hook command in a WORKER pane only: the worker's own
// `--settings` carry it (receiptHookSettings below; S80 writes those settings when it wires the
// adapters to the launcher). It reads the hook payload from stdin and takes exactly two fields out
// of it: `hook_event_name` (must be "Stop") and `last_assistant_message` (the turn's final message,
// where the worker's ```mako-receipt``` block is). Nothing else in the payload is read, kept or
// written: no prompt, no tool input, no transcript path.
//
// The pane-status reporter (app/pane-status/pane-status-reporter.js) is NOT changed: it still reads
// only `hook_event_name` and still runs for every pane. This is a second, separate hook that only a
// worker pane has, so Blue's own panes never hand their last message to anything.
//
// WHERE IT GOES: one file per pane, named by MAKO_RECEIPT_FILE, which the launcher sets in the
// worker's environment: an absolute path inside the app's own receipts folder, ending in
// `.receipt.json` (isReceiptFile). The record is written to a temporary file next to it and renamed
// over it, so the app never reads half a record. The app (receipt-store.js) reads it, size-capped,
// and checks the receipt's fixed fields with parseReceiptMessage() before Mako sees anything.
//
// SIZE: a message larger than RECEIPT_MAX_BYTES (16 KiB) is never written; the record says
// "oversize" with its byte count, so the node shows "receipt unreadable" with the reason instead of
// a cut-off receipt.
//
// EXIT CODE: always 0, and nothing on stdout or stderr: a hook's output lands in the worker's
// transcript, and a non-zero exit could block the turn. A failure here shows up in the app as
// "receipt not received" (the receipt watch, lane-watch.js), never as silence: the watch notices a
// turn that ended with no record, and receipt-store.js names a missing receipts folder.

const path = require('path');

const FILE_ENV = 'MAKO_RECEIPT_FILE';
const RECORD_VERSION = 1;
const STDIN_LIMIT_BYTES = 1024 * 1024; // the whole payload; past this nothing is read or written
const TOTAL_BUDGET_MS = 2000;
// The cap is the contract's (contracts.js RECEIPT_MAX_BYTES). Kept here as a literal so the hook
// loads nothing but node's own modules (it runs on every worker turn); a test checks they match.
const RECEIPT_MAX_BYTES = 16 * 1024;
const FILE_RE = /[\\/]mako-receipts[\\/][a-z0-9][a-z0-9_-]{0,63}\.receipt\.json$/;

function isReceiptFile(p) {
  if (typeof p !== 'string' || p.length > 1000 || /[\u0000-\u001F]/.test(p)) return false;
  const abs = path.win32.isAbsolute(p) || path.posix.isAbsolute(p);
  return abs && FILE_RE.test(p) && !p.split(/[\\/]/).includes('..');
}

/**
 * buildRecord(payloadText, at) -> the record to write, or null when the payload isn't a Stop event.
 * Reads only hook_event_name and last_assistant_message. Never throws.
 */
function buildRecord(payloadText, at) {
  let parsed;
  try { parsed = JSON.parse(payloadText); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.hook_event_name !== 'Stop') return null;
  const base = { v: RECORD_VERSION, at };
  if (!Object.prototype.hasOwnProperty.call(parsed, 'last_assistant_message')) return { ...base, state: 'missing' };
  const m = parsed.last_assistant_message;
  if (m === null || m === undefined || m === '') return { ...base, state: 'missing' };
  if (typeof m !== 'string') return { ...base, state: 'not_text' };
  const bytes = Buffer.byteLength(m, 'utf8');
  if (bytes > RECEIPT_MAX_BYTES) return { ...base, state: 'oversize', bytes };
  return { ...base, state: 'text', message: m };
}

// On Windows a rename over a file the app (or antivirus) has open fails for a moment with one of
// these; the rename is tried again a few times, inside the hook's 2-second budget.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 50;
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// Writes the record atomically: a temporary file in the same folder, then a rename over the target.
// opts (for the tests): tries, waitMs, sleep(ms).
function writeRecord(fs, file, record, opts) {
  const o = opts || {};
  const tries = Number.isInteger(o.tries) && o.tries > 0 ? o.tries : RENAME_TRIES;
  const waitMs = Number.isInteger(o.waitMs) && o.waitMs >= 0 ? o.waitMs : RENAME_WAIT_MS;
  const sleep = typeof o.sleep === 'function' ? o.sleep : sleepSync;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i < tries && e && RENAME_RETRY_CODES.has(e.code)) { sleep(waitMs); continue; }
      try { fs.unlinkSync(tmp); } catch { /* nothing left to clean */ }
      throw e;
    }
  }
}

// The worker's --settings entry that runs this hook. `command` is the full command line the
// launcher builds (on Windows, Electron as node, as the pane-status reporter is run).
function receiptHookSettings(command) {
  if (typeof command !== 'string' || !command.trim() || /[\r\n]/.test(command)) throw new TypeError('receiptHookSettings needs a one-line command');
  return { hooks: { Stop: [{ hooks: [{ type: 'command', command, timeout: 5 }] }] } };
}

function main() {
  const file = process.env[FILE_ENV];
  // Not a worker pane (or a malformed variable): read nothing, write nothing.
  if (!isReceiptFile(file)) { process.exitCode = 0; return; }
  const fs = require('fs');
  const watchdog = setTimeout(() => { try { process.exit(0); } catch { /* leaving */ } }, TOTAL_BUDGET_MS);
  if (typeof watchdog.unref === 'function') watchdog.unref();
  let chunks = [];
  let total = 0;
  let over = false;
  process.stdin.on('error', () => { process.exitCode = 0; });
  process.stdin.on('data', (c) => {
    if (over) return;
    total += c.length;
    if (total > STDIN_LIMIT_BYTES) { over = true; chunks = []; return; }
    chunks.push(c);
  });
  process.stdin.on('end', () => {
    process.exitCode = 0;
    const at = new Date().toISOString(); // with milliseconds: the app compares it with the turn's start
    // A payload past the stdin cap still ends a turn: record it as oversize (its message can't be
    // smaller than the cap allows), so the app shows "receipt unreadable", not "no receipt".
    const record = over ? { v: RECORD_VERSION, at, state: 'oversize', bytes: total } : buildRecord(Buffer.concat(chunks).toString('utf8'), at);
    chunks = [];
    if (!record) return;
    // A write that still fails after its retries leaves no record: the app's watch shows "receipt
    // not received", and receipt-store.js names a missing folder.
    try { writeRecord(fs, file, record); } catch { /* exit 0, nothing printed: see EXIT CODE above */ }
  });
  try { process.stdin.resume(); } catch { process.exitCode = 0; }
}

if (require.main === module) main();

module.exports = { FILE_ENV, RECORD_VERSION, RECEIPT_MAX_BYTES, STDIN_LIMIT_BYTES, RENAME_TRIES, isReceiptFile, buildRecord, writeRecord, receiptHookSettings };
