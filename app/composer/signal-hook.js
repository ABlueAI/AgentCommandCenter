'use strict';

// S80 (docs/COMPOSER-V1.md "V7"): the hook that tells the app how a lane worker's tool calls went and
// that a turn stopped on a rate limit. lane-signals.js builds its settings and reads what it writes.
//
// Claude Code runs it in a LANE WORKER pane only, with one word saying which hook fired:
//   tool_ok      PostToolUse: a tool call worked
//   tool_failed  PostToolUseFailure: a tool call failed. Cancelling a call isn't a failure, so one
//                whose payload says "is_interrupt": true writes nothing.
//   usage_stop   StopFailure, matched on "rate_limit" by the settings
// A failed call fires PostToolUseFailure and not PostToolUse, and a call refused by a permission rule
// fires neither (seen with Claude Code 2.1.358, 2026-12-28).
//
// WHAT IT WRITES: one short line, {"v":1,"e":"tool_ok"}, added to the pane's own file, named by
// MAKO_SIGNAL_FILE. Never a command, a path, an output or an error's words: only is_interrupt is read,
// and nothing of the payload is kept. Adding a line needs no lock, so calls that end together all count.
//
// EXIT CODE: always 0 with nothing printed, as receipt-hook.js: a hook's output lands in the worker's
// transcript. It can stop and allow nothing. A line that is lost can cost a warning, or give a false
// one, so it is written as early as it can be, and tried again while Windows holds the file.

const path = require('path');

const FILE_ENV = 'MAKO_SIGNAL_FILE';
const LINE_VERSION = 1;
const EVENTS = Object.freeze(['tool_ok', 'tool_failed', 'usage_stop']);
const FILE_MAX_BYTES = 1024 * 1024; // about 40,000 calls; lane-signals.js tells Blue when it is reached
const STDIN_LIMIT_BYTES = 1024 * 1024;
const INPUT_BUDGET_MS = 2000;
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WRITE_TRIES = 5;
const WRITE_WAIT_MS = 50;
const FILE_RE = /[\\/]mako-receipts[\\/][a-z0-9][a-z0-9_-]{0,63}\.signals\.jsonl$/;

function isSignalFile(p) {
  if (typeof p !== 'string' || p.length > 1000 || /[\u0000-\u001F]/.test(p)) return false;
  return (path.win32.isAbsolute(p) || path.posix.isAbsolute(p)) && FILE_RE.test(p) && !p.split(/[\\/]/).includes('..');
}

const lineFor = (event) => `${JSON.stringify({ v: LINE_VERSION, e: event })}\n`;

// A payload that can't be read still counts as a failed call: Claude Code said the call failed.
function wasInterrupt(payloadText) {
  try { return JSON.parse(payloadText).is_interrupt === true; } catch { return false; }
}

// opts (for the tests): sleep(ms).
function addLine(fs, file, event, opts) {
  const sleep = opts && opts.sleep ? opts.sleep : (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  // A usage stop is rare and matters most, so it still goes into a file full of tool calls.
  const max = event === 'usage_stop' ? FILE_MAX_BYTES * 2 : FILE_MAX_BYTES;
  for (let i = 1; ; i++) {
    try {
      let size = 0;
      try { size = fs.statSync(file).size; } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
      if (size >= max) return false;
      fs.appendFileSync(file, lineFor(event), { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch (e) {
      if (i >= WRITE_TRIES || !e || !RETRY_CODES.has(e.code)) throw e;
      sleep(WRITE_WAIT_MS);
    }
  }
}

function main() {
  process.exitCode = 0;
  const event = process.argv[2];
  const file = process.env[FILE_ENV];
  // Not a lane worker's pane, or a wrong word: read nothing, write nothing.
  if (!EVENTS.includes(event) || !isSignalFile(file)) return;
  let written = false;
  const write = () => {
    if (written) return;
    written = true;
    try { addLine(require('fs'), file, event); } catch { /* see EXIT CODE above */ }
  };
  // Only a failed call needs its payload (is_interrupt); the others are written at once.
  if (event !== 'tool_failed') write();
  const chunks = [];
  let total = 0;
  // Input that stays open or breaks: the call still failed.
  setTimeout(() => { write(); process.exit(0); }, INPUT_BUDGET_MS).unref();
  process.stdin.on('error', write);
  process.stdin.on('data', (c) => {
    total += c.length;
    if (event === 'tool_failed' && total <= STDIN_LIMIT_BYTES) chunks.push(c);
  });
  process.stdin.on('end', () => {
    if (event === 'tool_failed' && wasInterrupt(Buffer.concat(chunks).toString('utf8'))) return;
    write();
  });
}

if (require.main === module) main();

module.exports = { FILE_ENV, LINE_VERSION, EVENTS, FILE_MAX_BYTES, isSignalFile, lineFor, wasInterrupt, addLine };
