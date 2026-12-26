'use strict';

// S80 part 2b, step 3b (first piece): the PreToolUse hook that asks the app before a Composer lane's
// worker writes a file (docs/COMPOSER-CONTRACTS.md, "Dispatch server and its checks": `onWorkerWrite`,
// "a worker's write, from its PreToolUse hook").
//
// Claude Code runs this as a `PreToolUse` hook command in a LANE WORKER pane only: the lane's own
// `--settings` carry it (writeHookSettings below; main.js's laneReceiptPart adds it to the lane's
// launch, beside the receipt Stop hook). Blue's own panes never have it.
//
// WHAT IT READS: from the hook payload on stdin, only `hook_event_name` (must be "PreToolUse"),
// `tool_name` and, from `tool_input`, the one path that tool writes: `file_path` for Write, Edit and
// MultiEdit, `notebook_path` for NotebookEdit. Nothing else in the payload (the new text, the
// transcript path, the prompt) is read, kept or sent.
//
// WHERE IT ASKS: the app's write route (write-route.js), served by its own instance of the
// Composer's named-pipe listener (dispatch-pipe.js: the token handshake, the connection caps and
// the rate limits), with its own token registry, so a worker's write token reaches nothing but the
// write check. Two variables in the pane's environment name it, both set by main for this pane alone:
//   MAKO_WRITE_PIPE   the pipe name: \\.\pipe\mako-dispatch-<hex> on Windows, a Unix socket path
//                     ending in mako-dispatch-<hex>.sock elsewhere (the tests); dispatch-pipe.js's own
//                     names (a test checks they agree). Never a TCP port.
//   MAKO_WRITE_REF    this pane's write token, 64 hex characters (named without "TOKEN" so Claude
//                     Code's subprocess scrub, on for every pane, doesn't strip it before the hook
//                     runs; the pane-status reporter and the Composer's MAKO_DISPATCH_PANE_REF do the
//                     same). The token names the pane: the request carries no pane id, so a worker
//                     can only ever ask about its own writes.
// The hook sends the handshake line {"token":"<64 hex>"}, then one JSON-RPC call,
// {"jsonrpc":"2.0","id":1,"method":"mako/write_check","params":{"file":"<path>"}}, and reads one
// line back: a result of {"allowed":true}, or {"allowed":false,"code":"<code>","reason":"<text>"}.
//
// THE ANSWER: allowed exits 0 (Claude Code goes on with its own permission rules, the lane's deny
// rules included). Everything else BLOCKS the write: exit 2 with one reason line on stderr, which
// Claude Code shows the worker. That covers a refusal from the app (the core then stops the lane:
// Esc, a record in the event log and a red node), and also every case where no answer can be had:
// a missing or malformed variable, a pipe that can't be reached or closes, an answer that isn't one
// of the two shapes, more than ANSWER_MAX_BYTES, or no answer within ANSWER_BUDGET_MS. A worker in
// a Composer lane writes only what the app has seen, never "allowed because Mako didn't answer".
//
// WHAT IT DOESN'T SEE: a write made through Bash (a redirect, `cp`, a script). The lane's deny
// rules and the receipt's files-changed check (S91) cover those, as before this hook; this hook adds
// the check before a file tool's write, which the app could only see afterwards until now.

const path = require('path');

const PIPE_ENV = 'MAKO_WRITE_PIPE';
const REF_ENV = 'MAKO_WRITE_REF';
const HOOK_EVENT = 'PreToolUse';
// The tools whose writes are checked, and the one path field each writes to.
const WRITE_TOOLS = Object.freeze({ Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' });
const MATCHER = Object.keys(WRITE_TOOLS).join('|');
const STDIN_LIMIT_BYTES = 4 * 1024 * 1024; // a Write's whole new file rides in the payload
const PATH_MAX = 1000;
const ANSWER_MAX_BYTES = 2048; // one answer line: a result of a code and a 300-character reason
const REASON_MAX = 300;
const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
// The whole ask, connect to answer. Claude Code's own timeout for the hook (writeHookSettings) is
// longer, so the hook always answers itself, and a slow app blocks the write instead of timing out.
const ANSWER_BUDGET_MS = 4000;
const HOOK_TIMEOUT_S = 10;

// dispatch-pipe.js's names, kept here as literals so the hook loads nothing but node's own modules (it
// runs before every file write); a test checks they match isPipeName.
const WIN_PIPE_RE = /^\\\\\.\\pipe\\mako-dispatch-[0-9a-f]{16,64}$/;
const SOCK_RE = /[\\/]mako-dispatch-[0-9a-f]{16,64}\.sock$/;
const METHOD = 'mako/write_check';
const REQUEST_ID = 1;
const TOKEN_RE = /^[0-9a-f]{64}$/;

function isWritePipeName(name) {
  return typeof name === 'string' && (WIN_PIPE_RE.test(name) || (path.isAbsolute(name) && SOCK_RE.test(name)));
}

// One line of the reason, plain and short: it goes to the worker's transcript.
function oneLine(text, max) {
  const s = String(text).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * readWrite(payloadText) -> { skip: true } for a tool this hook doesn't check,
 *   { file } for a write to ask about, or { refuse: reason } when the payload can't be read.
 * Never throws. A payload for another hook event, or another tool, is skipped: the matcher in
 * writeHookSettings routes only the four write tools here, so a skip is never a write.
 */
function readWrite(payloadText) {
  let p;
  try { p = JSON.parse(payloadText); } catch { return { refuse: 'the hook payload is not JSON' }; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { refuse: 'the hook payload is not an object' };
  if (p.hook_event_name !== HOOK_EVENT) return { refuse: `the hook was run for ${oneLine(p.hook_event_name, 40) || 'no event'}, not ${HOOK_EVENT}` };
  if (!Object.prototype.hasOwnProperty.call(WRITE_TOOLS, p.tool_name)) return { skip: true };
  const input = p.tool_input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { refuse: `${p.tool_name} came with no tool input` };
  const file = input[WRITE_TOOLS[p.tool_name]];
  if (typeof file !== 'string' || file === '') return { refuse: `${p.tool_name} came with no ${WRITE_TOOLS[p.tool_name]}` };
  if (file.length > PATH_MAX || /[\u0000-\u001F]/.test(file)) return { refuse: `${p.tool_name}'s path is too long or has control characters` };
  return { file };
}

/**
 * parseAnswer(line) -> { allowed: true } or { allowed: false, code, reason }, from the JSON-RPC
 * answer to the hook's one call. An error answer is a refusal named 'write_route_error'; anything
 * else is a refusal named 'write_route_bad_answer'. Never throws.
 */
function parseAnswer(line) {
  const bad = { allowed: false, code: 'write_route_bad_answer', reason: 'Mako answered the write check in a form it never sends' };
  let m;
  try { m = JSON.parse(line); } catch { return bad; }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.jsonrpc !== '2.0' || m.id !== REQUEST_ID) return bad;
  const mk = Object.keys(m).sort().join(',');
  if (mk === 'error,id,jsonrpc') {
    const msg = m.error && typeof m.error.message === 'string' && m.error.message ? oneLine(m.error.message, REASON_MAX) : 'no reason given';
    return { allowed: false, code: 'write_route_error', reason: `Mako refused the write check: ${msg}` };
  }
  if (mk !== 'id,jsonrpc,result') return bad;
  const a = m.result;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return bad;
  const keys = Object.keys(a).sort().join(',');
  if (a.allowed === true && keys === 'allowed') return { allowed: true };
  if (a.allowed === false && keys === 'allowed,code,reason' && typeof a.code === 'string' && CODE_RE.test(a.code)
    && typeof a.reason === 'string' && a.reason !== '') {
    return { allowed: false, code: a.code, reason: oneLine(a.reason, REASON_MAX) };
  }
  return bad;
}

/**
 * ask({ net, env, file, budgetMs, setTimer, clearTimer }) -> Promise of { allowed: true } or
 * { allowed: false, code, reason }. Never rejects: every failure is a refusal with its own code.
 * net is node's net module (injected, so the tests use a fake or a real socket in a temp folder).
 */
function ask(o) {
  const env = o.env || {};
  const pipe = env[PIPE_ENV];
  const token = env[REF_ENV];
  const refuse = (code, reason) => ({ allowed: false, code, reason });
  if (!isWritePipeName(pipe)) return Promise.resolve(refuse('write_route_missing', `${PIPE_ENV} is missing or not a Mako write pipe`));
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return Promise.resolve(refuse('write_route_missing', `${REF_ENV} is missing or malformed`));
  const budgetMs = Number.isInteger(o.budgetMs) && o.budgetMs > 0 ? o.budgetMs : ANSWER_BUDGET_MS;
  const setTimer = typeof o.setTimer === 'function' ? o.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof o.clearTimer === 'function' ? o.clearTimer : (t) => clearTimeout(t);
  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    let got = '';
    const finish = (answer) => {
      if (done) return;
      done = true;
      clearTimer(timer);
      try { if (socket) socket.destroy(); } catch { /* already gone */ }
      resolve(answer);
    };
    const timer = setTimer(() => finish(refuse('write_route_timeout', `Mako didn't answer the write check within ${budgetMs} ms`)), budgetMs);
    try {
      socket = o.net.connect(pipe);
    } catch (e) {
      finish(refuse('write_route_unreachable', `the write pipe can't be reached (${(e && e.code) || 'error'})`));
      return;
    }
    socket.on('error', (e) => finish(refuse('write_route_unreachable', `the write pipe failed (${(e && e.code) || 'error'})`)));
    socket.on('close', () => finish(refuse('write_route_closed', 'the write pipe closed before Mako answered (token refused, or Mako stopped)')));
    socket.on('data', (chunk) => {
      got += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      const nl = got.indexOf('\n');
      if (nl === -1) {
        if (Buffer.byteLength(got, 'utf8') > ANSWER_MAX_BYTES) finish(refuse('write_route_bad_answer', `Mako's answer is longer than ${ANSWER_MAX_BYTES} bytes`));
        return;
      }
      const line = got.slice(0, nl);
      if (Buffer.byteLength(line, 'utf8') > ANSWER_MAX_BYTES) { finish(refuse('write_route_bad_answer', `Mako's answer is longer than ${ANSWER_MAX_BYTES} bytes`)); return; }
      finish(parseAnswer(line));
    });
    socket.once('connect', () => {
      try {
        socket.write(`${JSON.stringify({ token })}\n${JSON.stringify({ jsonrpc: '2.0', id: REQUEST_ID, method: METHOD, params: { file: o.file } })}\n`);
      } catch (e) {
        finish(refuse('write_route_unreachable', `the write check could not be sent (${(e && e.code) || 'error'})`));
      }
    });
  });
}

// The lane worker's --settings entry that runs this hook. `command` is the full command line main
// builds (on Windows, Electron as node, as the receipt hook and the pane-status reporter are run).
function writeHookSettings(command) {
  if (typeof command !== 'string' || !command.trim() || /[\r\n]/.test(command)) throw new TypeError('writeHookSettings needs a one-line command');
  return { hooks: { PreToolUse: [{ matcher: MATCHER, hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }] } };
}

// The hook's whole run: read stdin (capped), decide, then exit 0 (allowed, or not a write) or 2 with
// one stderr line. deps: { stdin, stderr, env, net, exit }, all injected so the tests drive it.
function run(deps) {
  const d = deps;
  let ended = false;
  const block = (reason) => {
    if (ended) return;
    ended = true;
    try { d.stderr.write(`Mako blocked this write: ${oneLine(reason, REASON_MAX + 120)}\n`); } catch { /* the exit still blocks */ }
    d.exit(2);
  };
  const allow = () => { if (ended) return; ended = true; d.exit(0); };
  let chunks = [];
  let total = 0;
  let over = false;
  d.stdin.on('error', () => block('the hook could not read its payload'));
  d.stdin.on('data', (c) => {
    if (over) return;
    total += c.length;
    if (total > STDIN_LIMIT_BYTES) { over = true; chunks = []; }
    else chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8'));
  });
  d.stdin.on('end', () => {
    if (over) { block(`the hook payload is larger than ${STDIN_LIMIT_BYTES} bytes`); return; }
    const w = readWrite(Buffer.concat(chunks).toString('utf8'));
    chunks = [];
    if (w.skip) { allow(); return; }
    if (w.refuse) { block(w.refuse); return; }
    ask({ net: d.net, env: d.env, file: w.file, budgetMs: d.budgetMs }).then((a) => {
      if (a.allowed === true) allow();
      else block(`${a.reason} [${a.code}]`);
    }, () => block('the write check failed'));
  });
  try { d.stdin.resume(); } catch { block('the hook could not read its payload'); }
}

// Review run 1 on #917: Claude Code lets the tool go ahead on any exit other than 2 and on its own
// hook timeout (HOOK_TIMEOUT_S), so nothing may end this process any other way. An uncaught throw, an
// unhandled rejection, or a process still running FAILSAFE_MS after its code began running (the
// payload read included, which the answer budget doesn't cover) blocks the write with exit 2; the
// 2 s margin before Claude Code's timeout covers the process's own start-up.
// A hook that can't start at all (node missing) still fails open: that is Claude Code's rule, not
// this file's, and the lane's receipt check still sees the files changed.
const FAILSAFE_MS = (HOOK_TIMEOUT_S - 2) * 1000;
function installFailSafe(p, stderr, exit, setTimer) {
  let done = false;
  const block = (why) => {
    if (done) return;
    done = true;
    try { stderr.write(`Mako blocked this write: ${why}\n`); } catch { /* exit 2 blocks it even without the line */ }
    exit(2);
  };
  p.on('uncaughtException', () => block('the write hook failed'));
  p.on('unhandledRejection', () => block('the write hook failed'));
  const t = setTimer(() => block(`the write check took longer than ${FAILSAFE_MS} ms`), FAILSAFE_MS);
  if (t && typeof t.unref === 'function') t.unref();
  return block;
}

function main() {
  installFailSafe(process, process.stderr, (code) => process.exit(code), (fn, ms) => setTimeout(fn, ms));
  const env = { [PIPE_ENV]: process.env[PIPE_ENV], [REF_ENV]: process.env[REF_ENV] };
  // The token goes no further than this process: nothing this hook starts could read it.
  delete process.env[REF_ENV];
  run({ stdin: process.stdin, stderr: process.stderr, env, net: require('net'), exit: (code) => process.exit(code) });
}

if (require.main === module) main();

module.exports = {
  PIPE_ENV, REF_ENV, HOOK_EVENT, METHOD, REQUEST_ID, WRITE_TOOLS, MATCHER, STDIN_LIMIT_BYTES, ANSWER_BUDGET_MS, ANSWER_MAX_BYTES, HOOK_TIMEOUT_S, FAILSAFE_MS,
  installFailSafe, isWritePipeName, readWrite, parseAnswer, ask, writeHookSettings, run,
};
