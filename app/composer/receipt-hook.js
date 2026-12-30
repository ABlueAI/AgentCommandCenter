'use strict';

// S78: the Stop hook that hands a worker's receipt to the app (docs/COMPOSER-V1.md "V4a").
//
// Claude Code runs this as a `Stop` hook command in a WORKER pane only: the worker's own
// `--settings` carry it (workerHookSettings below; S80 writes those settings when it wires the
// adapters to the launcher). At the turn's end it reads the hook payload from stdin and takes exactly two fields out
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
// A FAILED scripts/brain.js (V14 item 2): the same file also runs as a `PostToolUseFailure` hook, with
// BRAIN_FAILED_ARG as its argument, after a shell command of the worker fails. When that command only
// ran `node scripts/brain.js brief` or `pack` (isBrainFailure: only hook_event_name, tool_name,
// is_interrupt and the command are read), it writes a note next to the record, `<pane>.brain.json`,
// holding a version and a time and nothing from the command. While the note is there,
// receipt-store.js makes the pane's receipts say brain "fallback", whatever the worker wrote; the app
// removes it when it starts the pane. NOT SEEN, so there only the worker's own word counts: a failure
// the shell hides (`... | head`, `...; echo`: Claude Code reports a success), a line with any other
// command in it, and a note that can't be written (no folder, a full disk), as nothing may be printed.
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

const BRAIN_FAILED_ARG = '--brain-failed';
// Every command in the line is a brief or pack read by node, joined by `&&` or a new line, after at most
// one `cd` (a `cd` that fails counts too: the brief wasn't read then either). With any other command,
// that one may be what failed. The patterns run on short text only.
const COMMAND_MAX = 2000;
const CD_FIRST = /^cd (?:"[^"]*"|'[^']*'|[^\s"';&|]+)\s*(?:&&|;|\n)\s*/;
const READS_BRAIN = /^(?:& )?(?:node(?:\.exe)?|"[^"]*[\\/]node(?:\.exe)?") (?:"(?:[^"]*[\\/])?scripts[\\/]brain\.js"|'(?:[^']*[\\/])?scripts[\\/]brain\.js'|(?:[^\s"';&|]*[\\/])?scripts[\\/]brain\.js) (?:brief|pack)(?=\s|$)(.*)$/;
const OTHER_COMMAND = /[;|]|(?<!>)&(?!>)/; // `2>&1` and `&>` are not a second command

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

// Whether a PostToolUseFailure payload says that reading the brief or a pack failed. Never throws.
function isBrainFailure(parsed) {
  if (!parsed || typeof parsed !== 'object' || parsed.hook_event_name !== 'PostToolUseFailure' || parsed.is_interrupt === true) return false;
  if (parsed.tool_name !== 'Bash' && parsed.tool_name !== 'PowerShell') return false;
  const command = parsed.tool_input && typeof parsed.tool_input === 'object' ? parsed.tool_input.command : null;
  if (typeof command !== 'string' || command.length > COMMAND_MAX) return false;
  return command.trim().replace(CD_FIRST, '').split(/&&|\r?\n/).every((part) => {
    const m = READS_BRAIN.exec(part.trim());
    return !!m && !OTHER_COMMAND.test(m[1]);
  });
}

// The note's file, next to the pane's record.
function brainFileFor(file) { return file.replace(/\.receipt\.json$/, '.brain.json'); }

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

// The --settings entry that runs a hook at the turn's end. `command` is the full command line the
// launcher builds (on Windows, Electron as node, as the pane-status reporter is run). The Composer's own
// pane builds its reply hook with it too (#1045), so nothing that is only for workers goes in here.
function receiptHookSettings(command) {
  if (typeof command !== 'string' || !command.trim() || /[\r\n]/.test(command)) throw new TypeError('receiptHookSettings needs a one-line command');
  return { hooks: { Stop: [{ hooks: [{ type: 'command', command, timeout: 5 }] }] } };
}

// A worker's two entries: this hook at the turn's end, and after a failed command.
function workerHookSettings(command) {
  return { hooks: {
    ...receiptHookSettings(command).hooks,
    PostToolUseFailure: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `${command} ${BRAIN_FAILED_ARG}`, timeout: 5 }] }],
  } };
}

function main() {
  const file = process.env[FILE_ENV];
  // Not a worker pane (or a malformed variable): read nothing, write nothing.
  if (!isReceiptFile(file)) { process.exitCode = 0; return; }
  const fs = require('fs');
  const brainMode = process.argv[2] === BRAIN_FAILED_ARG;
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
    if (brainMode) {
      // Never a receipt record here: the turn is still running. A payload past the stdin cap, one that
      // isn't JSON or a note that can't be written leaves the worker's own word in its receipt.
      let parsed = null;
      try { parsed = over ? null : JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not a payload */ }
      chunks = [];
      if (isBrainFailure(parsed)) { try { fs.writeFileSync(brainFileFor(file), JSON.stringify({ v: RECORD_VERSION, at }), { mode: 0o600 }); } catch { /* exit 0, nothing printed */ } }
      return;
    }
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

module.exports = { FILE_ENV, RECORD_VERSION, RECEIPT_MAX_BYTES, STDIN_LIMIT_BYTES, RENAME_TRIES, BRAIN_FAILED_ARG, isReceiptFile, buildRecord, isBrainFailure, brainFileFor, writeRecord, receiptHookSettings, workerHookSettings };
