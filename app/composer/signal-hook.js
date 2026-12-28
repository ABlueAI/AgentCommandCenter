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
// transcript. A line that can't be written is a missed warning; it stops and allows nothing.

const path = require('path');

const FILE_ENV = 'MAKO_SIGNAL_FILE';
const LINE_VERSION = 1;
const EVENTS = Object.freeze(['tool_ok', 'tool_failed', 'usage_stop']);
const FILE_MAX_BYTES = 1024 * 1024; // about 40,000 calls; lane-signals.js tells Blue when it is reached
const STDIN_LIMIT_BYTES = 1024 * 1024;
const TOTAL_BUDGET_MS = 2000;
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

function addLine(fs, file, event) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  if (size >= FILE_MAX_BYTES) return false;
  fs.appendFileSync(file, lineFor(event), { encoding: 'utf8', mode: 0o600 });
  return true;
}

function main() {
  process.exitCode = 0;
  const event = process.argv[2];
  const file = process.env[FILE_ENV];
  // Not a lane worker's pane, or a wrong word: read nothing, write nothing.
  if (!EVENTS.includes(event) || !isSignalFile(file)) return;
  const watchdog = setTimeout(() => process.exit(0), TOTAL_BUDGET_MS);
  watchdog.unref();
  let chunks = [];
  let total = 0;
  process.stdin.on('error', () => {});
  process.stdin.on('data', (c) => {
    total += c.length;
    if (event === 'tool_failed' && total <= STDIN_LIMIT_BYTES) chunks.push(c); else chunks = [];
  });
  process.stdin.on('end', () => {
    if (event === 'tool_failed' && wasInterrupt(Buffer.concat(chunks).toString('utf8'))) return;
    try { addLine(require('fs'), file, event); } catch { /* see EXIT CODE above */ }
  });
}

if (require.main === module) main();

module.exports = { FILE_ENV, LINE_VERSION, EVENTS, FILE_MAX_BYTES, isSignalFile, lineFor, wasInterrupt, addLine };
