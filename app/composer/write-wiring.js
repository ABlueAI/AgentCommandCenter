'use strict';

// S80 part 2b, step 3c (first piece): the write route's own listener and its tokens, one per lane
// pane, as composer-wiring.js is for the Composer pane's dispatch connection.
//
//   createWriteWiring(deps)   one per Mako, built and started by composer-app.js beside the dispatch
//                             listener: its own token registry, its own instance of dispatch-pipe.js
//                             serving only write-route.js, and a `lane-writer` token per lane pane,
//                             joined so that revoking a token ends its live connection
//
// A lane pane's environment gets the two names write-hook.js reads (openPane's `env`): the pipe's
// name and the pane's own token. The token's name has no TOKEN in it on purpose (write-hook.js
// REF_ENV; CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 removes names that look like a credential from what
// Claude Code's hooks inherit). main.js puts them in a lane pane's environment (startPtyPane) and
// strips them from every other pane's (pty-env.js).
//
// `net` is injected (app/no-network-listener.test.js: main.js is the one file that loads it). This
// module starts no process and kills none, and never logs a token.

const crypto = require('crypto');
const contracts = require('./contracts');
const { buildPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createTokenRegistry } = require('./dispatch-server');
const { createWriteRoute, WRITER_ROLE } = require('./write-route');
const { PIPE_ENV, REF_ENV } = require('./write-hook');

// Write checks one lane may have open at once: Claude Code runs a hook per file-tool call, and calls
// in one turn can overlap, so each needs its own short connection (Codex's P2 on f527ac2). The
// pipe's 8-connection ceiling still holds across all lanes.
const WRITE_CHECKS_PER_LANE = 4;

// Every name the write route owns in a pane's environment.
const WRITE_ENV_NAMES = Object.freeze([PIPE_ENV, REF_ENV]);

/**
 * deps:
 *   net                          node's net module (injected; main.js loads it)
 *   onWorkerWrite(paneId, file)  the dispatch core's write check (dispatch-server.js)
 *   log(line)                    the app's error log; never receives a token
 *   randomBytes                  optional (tests); crypto.randomBytes by default
 *   platform                     optional; process.platform by default ('win32' gives a named pipe)
 *   socketDir                    an absolute folder for the Unix socket, required off Windows
 *   now()                        optional clock for the pipe's rate limits (tests)
 *   requestMs                    optional (tests): write-route.js's wait for a call
 */
function createWriteWiring(deps) {
  const d = deps || {};
  if (!d.net || typeof d.net !== 'object') throw new TypeError('write-wiring: net is required');
  if (typeof d.onWorkerWrite !== 'function') throw new TypeError('write-wiring: onWorkerWrite is required');
  if (typeof d.log !== 'function') throw new TypeError('write-wiring: log is required (a failed listener must be visible)');
  const randomBytes = typeof d.randomBytes === 'function' ? d.randomBytes : crypto.randomBytes;
  const log = (line) => { try { d.log(line); } catch { /* the state below still says it */ } };

  let pipe = null;
  const tokens = createTokenRegistry({ randomBytes, onRevoke: (id) => { if (pipe) pipe.dropCaller(id); } });
  const route = createWriteRoute({ onWorkerWrite: d.onWorkerWrite, log, requestMs: d.requestMs });
  const pipeName = buildPipeName(randomBytes(16).toString('hex'), { platform: d.platform, socketDir: d.socketDir });
  let state = 'stopped'; // 'stopped' | 'starting' | 'listening' | 'failed'
  let reason = null;
  const panes = new Set();

  function revokeAll() {
    for (const id of panes) tokens.revokeCaller(id);
    panes.clear();
  }
  function fail(why) {
    state = 'failed';
    reason = why;
    revokeAll();
    log(`[composer] the write route's listener failed: ${why}`);
  }

  pipe = createDispatchPipe({
    net: d.net,
    pipeName,
    tokens,
    log,
    now: d.now,
    maxPerCaller: WRITE_CHECKS_PER_LANE,
    // write-route.js serves a lane-writer token only, and throws for any other role.
    serve: route.serve,
    onFatal: (code) => { fail(`the pipe stopped (${code})`); pipe.stop().catch(() => {}); },
  });

  let starting = null;
  function start() {
    if (state === 'listening') return Promise.resolve({ ok: true, pipeName });
    if (starting) return starting;
    state = 'starting';
    reason = null;
    const refused = () => ({ ok: false, reason: 'write_route_not_listening', detail: reason });
    starting = pipe.start().then((res) => {
      starting = null;
      if (res && res.ok) { state = 'listening'; return { ok: true, pipeName }; }
      fail(`the pipe could not be opened (${(res && res.error) || 'unknown'})`);
      return refused();
    }, (e) => {
      starting = null;
      fail(`the pipe could not be opened (${(e && e.code) || (e && e.message) || 'error'})`);
      return refused();
    });
    return starting;
  }

  async function stop() {
    revokeAll();
    await pipe.stop();
    if (state !== 'failed') { state = 'stopped'; reason = null; }
  }

  /**
   * openPane(paneId) -> { ok: true, env } or { ok: false, reason, detail }.
   *
   * Mints the lane pane's write token in memory; a pane id that already holds one has it revoked
   * first. `env` is the two entries for that pane's own PTY environment, and the token is returned
   * nowhere else (the registry keeps only its hash).
   */
  function openPane(paneId) {
    if (!contracts.schemas.Id.safeParse(paneId).success) return { ok: false, reason: 'bad_pane_id', detail: 'a pane id is required' };
    if (state !== 'listening') return { ok: false, reason: 'write_route_not_listening', detail: reason || `the listener is ${state}` };
    tokens.revokeCaller(paneId);
    const token = tokens.mint({ caller_id: paneId, role: WRITER_ROLE });
    panes.add(paneId);
    return { ok: true, env: { [PIPE_ENV]: pipeName, [REF_ENV]: token } };
  }

  // The pane ended or was replaced: its token stops working and a live check on it is cut.
  function closePane(paneId) {
    if (!panes.has(paneId)) return false;
    tokens.revokeCaller(paneId);
    panes.delete(paneId);
    return true;
  }

  function status() {
    return { state, reason, pipeName, panes: panes.size, ...pipe.counters() };
  }

  return { start, stop, openPane, closePane, status, pipeName };
}

module.exports = { WRITE_ENV_NAMES, WRITE_CHECKS_PER_LANE, createWriteWiring };
