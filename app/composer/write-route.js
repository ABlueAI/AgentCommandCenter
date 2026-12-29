'use strict';

// S80 part 2b, step 3b (second piece): the app's side of a lane worker's write check.
//
// write-hook.js, the worker's PreToolUse hook, connects before each file write and asks one
// question: may this pane write this path? This module answers it from the dispatch core's
// `onWorkerWrite(paneId, file)` (dispatch-server.js), which also stops the lane when the write is
// refused (Esc, a state record in the event log and a red node).
//
// Transport: its own instance of the Composer's named-pipe listener (dispatch-pipe.js), with its own
// token registry (createTokenRegistry), so the token handshake, the connection caps and the rate
// limits are that listener's, already tested, and a worker's write token reaches nothing but this
// check (and a Composer's dispatch token can't reach it). main wires it (composer-app.js starts it with the Composer):
//
//   const route = createWriteRoute({ onWorkerWrite: (pane, file) => core.onWorkerWrite(pane, file), log });
//   const tokens = createTokenRegistry({ onRevoke: (id) => pipe.dropCaller(id) });
//   const pipe = createDispatchPipe({ net, pipeName, tokens, serve: route.serve, log });
//   tokens.mint({ caller_id: paneId, role: WRITER_ROLE })   // one per lane pane, into its environment
//
// One connection carries one call, as the hook makes it:
//   {"jsonrpc":"2.0","id":<id>,"method":"mako/write_check","params":{"file":"<path>"}}
// answered with a result of exactly {"allowed":true}, or {"allowed":false,"code","reason"}, and then
// closed. Anything else (another method, other params, a second message, a JSON-RPC answer instead of
// a call, nothing within REQUEST_MS) gets a JSON-RPC error where it has an id, and the connection is
// closed; a token whose role isn't WRITER_ROLE is never served. When `onWorkerWrite` throws or
// answers in a form it never gives, the write is refused as `write_check_failed`, never allowed.
//
// Nothing here starts, ends or types into a pane; `onWorkerWrite` does what the core does.

const { sliceWhole } = require('../slice-whole');

const METHOD = 'mako/write_check';
const WRITER_ROLE = 'lane-writer';
// The hook gives up after 4 s (write-hook.js ANSWER_BUDGET_MS); a connection that sends nothing for
// this long after its handshake is closed, so a silent caller can't keep one of the 8 slots.
const REQUEST_MS = 5000;
const PATH_MAX = 1000;
const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const REASON_MAX = 300;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

// The one call this route takes, or the reason it isn't.
function readCall(msg) {
  if (!isPlainObject(msg) || typeof msg.method !== 'string') return { error: 'not a call' };
  if (msg.id === undefined || msg.id === null) return { error: 'a notification, not a call' };
  if (msg.method !== METHOD) return { error: `unknown method ${sliceWhole(msg.method, 60)}`, code: -32601 };
  const p = msg.params;
  if (!isPlainObject(p) || Object.keys(p).join() !== 'file') return { error: 'the params are exactly { file }', code: -32602 };
  if (typeof p.file !== 'string' || p.file === '' || p.file.length > PATH_MAX || /[\u0000-\u001F]/.test(p.file)) {
    return { error: 'file is a path of one line, at most 1000 characters', code: -32602 };
  }
  return { file: p.file };
}

// The core's answer in the one form the hook takes. Anything else refuses.
function toResult(r) {
  if (isPlainObject(r) && r.allowed === true) return { allowed: true };
  if (isPlainObject(r) && r.allowed === false && typeof r.code === 'string' && CODE_RE.test(r.code)) {
    const reason = typeof r.reason === 'string' && r.reason ? r.reason : 'the write was refused';
    return { allowed: false, code: r.code, reason: sliceWhole(reason.replace(/[\u0000-\u001F\u007F]+/g, ' '), REASON_MAX) };
  }
  return { allowed: false, code: 'write_check_failed', reason: 'Mako could not check this write (the check answered in a form it never gives)' };
}

/**
 * deps:
 *   onWorkerWrite(paneId, file)   the dispatch core's (async), answers { allowed, code?, reason? }
 *   log(line)                     never receives a token; gets the pane id, the code and the path
 *   setTimer, clearTimer          optional (setTimeout and clearTimeout by default)
 *   requestMs                     optional (REQUEST_MS by default)
 * Returns { serve(identity) }, for dispatch-pipe.js's serve.
 */
function createWriteRoute(deps) {
  const d = deps || {};
  if (typeof d.onWorkerWrite !== 'function') throw new TypeError('write route needs onWorkerWrite');
  if (typeof d.log !== 'function') throw new TypeError('write route needs log (a refused write must be visible)');
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : (t) => clearTimeout(t);
  const requestMs = Number.isInteger(d.requestMs) && d.requestMs > 0 ? d.requestMs : REQUEST_MS;
  const log = (line) => { try { d.log(line); } catch { /* the answer still goes back */ } };

  function serve(identity) {
    if (!identity || identity.role !== WRITER_ROLE || typeof identity.caller_id !== 'string') {
      throw new Error('this pipe serves only a lane worker\'s write token');
    }
    const paneId = identity.caller_id;
    return {
      connect(transport) {
        let taken = false;
        let timer = null;
        const close = () => { if (timer) { clearTimer(timer); timer = null; } transport.close().catch(() => {}); };
        const sendThenClose = (message) => transport.send(message).catch((e) => log(`[write-route] answer to ${paneId} not sent (${e && e.message ? e.message : e})`)).then(close);
        timer = setTimer(() => { timer = null; log(`[write-route] ${paneId} sent no write check in time`); close(); }, requestMs);
        transport.onerror = (e) => log(`[write-route] connection of ${paneId} failed (${e && e.message ? e.message : e})`);
        transport.onmessage = (msg) => {
          if (taken) { log(`[write-route] ${paneId} sent a second message on one connection`); close(); return; }
          taken = true;
          if (timer) { clearTimer(timer); timer = null; }
          const c = readCall(msg);
          if (c.error) {
            log(`[write-route] ${paneId}: ${c.error}`);
            if (c.code && msg && (typeof msg.id === 'number' || typeof msg.id === 'string')) {
              sendThenClose({ jsonrpc: '2.0', id: msg.id, error: { code: c.code, message: c.error } });
            } else close();
            return;
          }
          Promise.resolve()
            .then(() => d.onWorkerWrite(paneId, c.file))
            .then(toResult, (e) => ({ allowed: false, code: 'write_check_failed', reason: sliceWhole(`Mako could not check this write (${e && e.message ? e.message : e})`, REASON_MAX) }))
            .then((result) => {
              if (!result.allowed) log(`[write-route] ${paneId}: write refused (${result.code}): ${sliceWhole(c.file, 200)}`);
              return sendThenClose({ jsonrpc: '2.0', id: msg.id, result });
            });
        };
        return transport.start();
      },
    };
  }

  return { serve };
}

module.exports = { METHOD, WRITER_ROLE, REQUEST_MS, createWriteRoute, readCall, toResult };
