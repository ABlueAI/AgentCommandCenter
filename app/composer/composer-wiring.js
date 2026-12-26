'use strict';

// S80 part 2, step 2: the main-process side of the Composer pane's dispatch connection
// (docs/COMPOSER-CONTRACTS.md, "Dispatch server and its checks (S77)", last paragraph; PLAN-1.1.md
// row S80: "it starts the listener, mints the Composer pane's token (never in a file or another
// pane's environment), writes the pane's `--mcp-config`").
//
//   createComposerWiring(deps)   one per Mako: the token registry, the named pipe (dispatch-pipe.js)
//                                and the pane's token, joined so that revoking a token ends its live
//                                connection (the registry's onRevoke is the pipe's dropCaller)
//   composerMcpConfig(input)     the `--mcp-config` object: the dispatch shim as the pane's only MCP
//                                server, started from Node's full path, holding the pipe's name and
//                                no token
//
// Where the token goes. Not in the config, a file or the command line: the pane's own environment
// carries it as MAKO_DISPATCH_PANE_REF, and the config's `env` sets the shim's MAKO_DISPATCH_TOKEN
// from it with `${MAKO_DISPATCH_PANE_REF}`, the environment-variable expansion Claude Code documents
// for MCP server configs. The pane-side name doesn't look like a credential on purpose: since Claude
// Code 2.1.251, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (set on every pane) removes variables whose name
// looks like one (its docs' example: NPM_TOKEN) from what Claude Code's subprocesses inherit, which is
// why the pane-status reporter's selector is ..._PANE_REF (pty-env.js). Not verified against the
// installed Claude Code: that the expansion works in an `--mcp-config` given on the command line. If
// it doesn't, the shim receives the literal text, refuses it as a malformed token and exits with the
// reason, so the pane shows the server as failed: never a connection without the token. S80 checks it
// in a live pane once composer-pane.js's launch line is wired (S80 part 2c; #733 merged without one).
//
// pty-env.js reserves the three names for every pane, so no other pane can inherit or be given one,
// and emits MAKO_DISPATCH_PANE_REF only for the pane main asks it for.
//
// `net` is injected (app/no-network-listener.test.js: main.js is the one file that loads it). This
// module starts no process and kills none, and never logs a token.

const crypto = require('crypto');
const path = require('path');
const contracts = require('./contracts');
const { buildPipeName, isPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createTokenRegistry, SERVER_NAME } = require('./dispatch-server');
const { isNodeExecutablePath } = require('../page-reader');

const PIPE_ENV = 'MAKO_DISPATCH_PIPE';
const TOKEN_ENV = 'MAKO_DISPATCH_TOKEN';
const PANE_REF_ENV = 'MAKO_DISPATCH_PANE_REF';
// Every name the dispatch connection owns: reserved for every pane by pty-env.js.
const DISPATCH_ENV_NAMES = Object.freeze([PIPE_ENV, TOKEN_ENV, PANE_REF_ENV]);
const TOKEN_RE = /^[0-9a-f]{64}$/;
const SHIM_FILE = 'dispatch-shim.js';

/**
 * composerMcpConfig({ nodePath, shimPath, pipeName, platform }) -> the `--mcp-config` object.
 *
 * One stdio server, named as the dispatch server names itself, so the pane's tools are
 * mcp__mako-dispatch__<tool>. The interpreter is Node's full path (issue #584; page-reader.js
 * isNodeExecutablePath), the shim's path is absolute and ends in dispatch-shim.js, and the pipe name
 * is one buildPipeName() makes. The token is only the expansion of the pane's own variable.
 */
function composerMcpConfig(input) {
  const i = input || {};
  if (!isNodeExecutablePath(i.nodePath, i.platform)) throw new Error('composer-wiring: nodePath must be the full path of node');
  const p = (i.platform || process.platform) === 'win32' ? path.win32 : path.posix;
  if (typeof i.shimPath !== 'string' || i.shimPath.includes('\0') || !p.isAbsolute(i.shimPath) || p.basename(i.shimPath) !== SHIM_FILE) {
    throw new Error(`composer-wiring: shimPath must be the absolute path of ${SHIM_FILE}`);
  }
  if (!isPipeName(i.pipeName)) throw new Error('composer-wiring: pipeName must come from buildPipeName()');
  return {
    mcpServers: {
      [SERVER_NAME]: {
        type: 'stdio',
        command: i.nodePath,
        args: [i.shimPath],
        env: { [PIPE_ENV]: i.pipeName, [TOKEN_ENV]: '${' + PANE_REF_ENV + '}' },
      },
    },
  };
}

/**
 * deps:
 *   net             node's net module (injected; main.js loads it)
 *   serve(identity) the MCP server for a Composer caller (createDispatchMcpServer(core, identity));
 *                   called once per accepted connection, only for role 'composer'
 *   log(line)       the app's error log; never receives a token
 *   randomBytes     optional (tests); crypto.randomBytes by default
 *   platform        optional; process.platform by default ('win32' gives a named pipe)
 *   socketDir       an absolute folder for the Unix socket, required off Windows (the tests)
 *   now()           optional clock for the pipe's rate limits (tests)
 *
 * The listener is started by start() and nothing else: the app starts it when it is about to start
 * the Composer pane, never at Mako's start-up on its own.
 */
function createComposerWiring(deps) {
  const d = deps || {};
  // net itself is checked by createDispatchPipe below (this file names no server factory:
  // app/no-network-listener.test.js counts them).
  if (!d.net || typeof d.net !== 'object') throw new TypeError('composer-wiring: net is required');
  if (typeof d.serve !== 'function') throw new TypeError('composer-wiring: serve is required');
  if (typeof d.log !== 'function') throw new TypeError('composer-wiring: log is required (a failed listener must be visible)');
  const randomBytes = typeof d.randomBytes === 'function' ? d.randomBytes : crypto.randomBytes;
  const log = (line) => { try { d.log(line); } catch { /* the state below still says it */ } };

  let pipe = null;
  const tokens = createTokenRegistry({ randomBytes, onRevoke: (id) => { if (pipe) pipe.dropCaller(id); } });
  const pipeName = buildPipeName(randomBytes(16).toString('hex'), { platform: d.platform, socketDir: d.socketDir });
  let state = 'stopped'; // 'stopped' | 'starting' | 'listening' | 'failed'
  let reason = null;
  const panes = new Set(); // pane ids holding a live token

  function revokeAll() {
    for (const id of panes) tokens.revokeCaller(id);
    panes.clear();
  }
  function fail(why) {
    state = 'failed';
    reason = why;
    revokeAll();
    log(`[composer] the dispatch listener failed: ${why}`);
  }

  pipe = createDispatchPipe({
    net: d.net,
    pipeName,
    tokens,
    log,
    now: d.now,
    // A Composer token only: a worker's token is for its own "ask" server (worker-server.js), and the
    // dispatch server refuses one too (createDispatchMcpServer).
    serve: (identity) => {
      if (!identity || identity.role !== 'composer') throw new Error('only a Composer pane reaches the dispatch server');
      return d.serve(identity);
    },
    // A pipe that errors after it was listening is closed, so start() binds it afresh, never reports
    // the broken one as listening.
    onFatal: (code) => { fail(`the pipe stopped (${code})`); pipe.stop().catch(() => {}); },
  });

  let starting = null;
  function start() {
    if (state === 'listening') return Promise.resolve({ ok: true, pipeName });
    if (starting) return starting;
    state = 'starting';
    reason = null;
    starting = pipe.start().then((res) => {
      starting = null;
      if (res && res.ok) { state = 'listening'; return { ok: true, pipeName }; }
      const code = (res && res.error) || 'unknown';
      fail(`the pipe could not be opened (${code})`);
      return { ok: false, reason: 'dispatch_not_listening', detail: reason };
    }, (e) => {
      starting = null;
      fail(`the pipe could not be opened (${(e && e.code) || (e && e.message) || 'error'})`);
      return { ok: false, reason: 'dispatch_not_listening', detail: reason };
    });
    return starting;
  }

  async function stop() {
    revokeAll();
    await pipe.stop();
    if (state !== 'failed') { state = 'stopped'; reason = null; }
  }

  /**
   * openPane(paneId) -> { ok: true, env, pipeName } or { ok: false, reason, detail }.
   *
   * Mints the pane's token in memory. A pane id that already holds one (the pane restarted) has the
   * old token revoked first, which also ends its live connection, so only the newest pane talks.
   * `env` is the one entry for that pane's own PTY environment (pty-env.js composerDispatch); the
   * token is returned nowhere else and kept by the registry only as a hash.
   */
  function openPane(paneId) {
    if (!contracts.schemas.Id.safeParse(paneId).success) return { ok: false, reason: 'bad_pane_id', detail: 'a pane id is required' };
    if (state !== 'listening') return { ok: false, reason: 'dispatch_not_listening', detail: reason || `the listener is ${state}` };
    tokens.revokeCaller(paneId);
    const token = tokens.mint({ caller_id: paneId, role: 'composer' });
    panes.add(paneId);
    return { ok: true, env: { [PANE_REF_ENV]: token }, pipeName };
  }

  // The pane closed, crashed or was replaced: its token stops working and its connection ends.
  function closePane(paneId) {
    if (!panes.has(paneId)) return false;
    tokens.revokeCaller(paneId);
    panes.delete(paneId);
    return true;
  }

  function mcpConfig(input) {
    return composerMcpConfig({ ...(input || {}), pipeName, platform: d.platform });
  }

  function status() {
    return { state, reason, pipeName, panes: panes.size, ...pipe.counters() };
  }

  return { start, stop, openPane, closePane, mcpConfig, status, pipeName };
}

module.exports = {
  PIPE_ENV, TOKEN_ENV, PANE_REF_ENV, DISPATCH_ENV_NAMES, TOKEN_RE, SHIM_FILE,
  composerMcpConfig, createComposerWiring,
};
