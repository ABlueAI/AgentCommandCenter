'use strict';

// S80 (docs/COMPOSER-V1.md "V3" Fan-out, "V14" item 3): the hook that tells the app which subagents a
// lane's worker has running. subagent-feed.js builds its settings and reads what it writes.
//
// Claude Code runs it in a LANE WORKER pane only, on SubagentStart, SubagentStop and Stop, with the
// event's name as its one word.
//
// WHAT IT WRITES: one line, {"v":1,"p":{...}}, added to the pane's own file, named by
// MAKO_SUBAGENT_FILE. `p` is the payload cut down to what lane-subagents.js readSubagentEvent reads:
// the event, the subagent's id and type, and for a Stop the id and type of each background task.
// Never a message, a prompt, a description, a command or a path. What the fields mean is decided
// there, not here: this file loads only node's own modules, since the app runs a copy of it alone.
//
// A PAYLOAD THAT CAN'T BE READ (broken, too large, left open) still writes its event's name alone.
// The app then counts a start with no id, and lowers nothing for an end, so the count is never too low
// for that.
//
// EXIT CODE: always 0 with nothing printed, as receipt-hook.js: a hook's output lands in the worker's
// transcript. It can stop no subagent. A line that is lost is corrected by the worker's next Stop.

const path = require('path');

const FILE_ENV = 'MAKO_SUBAGENT_FILE';
const LINE_VERSION = 1;
const EVENTS = Object.freeze(['SubagentStart', 'SubagentStop', 'Stop']);
const FILE_MAX_BYTES = 1024 * 1024; // thousands of events; subagent-feed.js tells Blue when it is reached
const LINE_MAX_BYTES = 8 * 1024;
const STDIN_LIMIT_BYTES = 4 * 1024 * 1024;
const INPUT_BUDGET_MS = 2000;
const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const WRITE_TRIES = 5;
const WRITE_WAIT_MS = 50;
const FILE_RE = /[\\/]mako-receipts[\\/][a-z0-9][a-z0-9_-]{0,63}\.subagents\.jsonl$/;

function isSubagentFile(p) {
  if (typeof p !== 'string' || p.length > 1000 || /[\u0000-\u001F]/.test(p)) return false;
  return (path.win32.isAbsolute(p) || path.posix.isAbsolute(p)) && FILE_RE.test(p) && !p.split(/[\\/]/).includes('..');
}

// A short text is kept as it is; anything else is left out, which the app reads as "can't be read".
const short = (v) => (typeof v === 'string' && v.length <= 200 ? v : undefined);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The line for one event. Never throws. */
function lineFor(event, payloadText) {
  const line = (p) => `${JSON.stringify({ v: LINE_VERSION, p })}\n`;
  const bare = line({ hook_event_name: event });
  let raw;
  try { raw = JSON.parse(payloadText); } catch { return bare; }
  if (!isObject(raw) || raw.hook_event_name !== event) return bare;
  const p = { hook_event_name: event };
  if (event !== 'Stop') {
    p.agent_id = short(raw.agent_id);
    if (event === 'SubagentStart') p.agent_type = short(raw.agent_type);
  } else if (Array.isArray(raw.background_tasks)) {
    // One entry per task, whatever it holds: a list must never come out shorter than it was.
    p.background_tasks = raw.background_tasks.map((t) => (isObject(t) ? { id: short(t.id), type: short(t.type), agent_type: short(t.agent_type) } : null));
  }
  const full = line(p);
  return Buffer.byteLength(full, 'utf8') > LINE_MAX_BYTES ? bare : full;
}

// opts (for the tests): sleep(ms).
function addLine(fs, file, text, opts) {
  const sleep = opts && opts.sleep ? opts.sleep : (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  for (let i = 1; ; i++) {
    try {
      let size = 0;
      try { size = fs.statSync(file).size; } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
      if (size >= FILE_MAX_BYTES) return false;
      fs.appendFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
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
  if (!EVENTS.includes(event) || !isSubagentFile(file)) return;
  let written = false;
  const write = (payloadText) => {
    if (written) return;
    written = true;
    try { addLine(require('fs'), file, lineFor(event, payloadText)); } catch { /* see EXIT CODE above */ }
  };
  let chunks = [];
  let total = 0;
  setTimeout(() => { write(''); process.exit(0); }, INPUT_BUDGET_MS).unref();
  process.stdin.on('error', () => write(''));
  process.stdin.on('data', (c) => {
    total += c.length;
    if (total <= STDIN_LIMIT_BYTES) chunks.push(c); else chunks = [];
  });
  process.stdin.on('end', () => write(total > STDIN_LIMIT_BYTES ? '' : Buffer.concat(chunks).toString('utf8')));
}

if (require.main === module) main();

module.exports = { FILE_ENV, LINE_VERSION, EVENTS, FILE_MAX_BYTES, LINE_MAX_BYTES, STDIN_LIMIT_BYTES, isSubagentFile, lineFor, addLine };
