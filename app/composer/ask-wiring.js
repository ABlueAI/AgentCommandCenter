'use strict';

// S80 part 2b, step 4 (first piece): the workers' own "ask" listener and their per-pane tokens, as
// composer-wiring.js is for the Composer pane's dispatch connection and write-wiring.js for the
// write check (docs/COMPOSER-V1.md "V2b"; worker-server.js: "S80 starts that listener, mints each
// worker's token and writes the worker's --mcp-config, as it does for the Composer's").
//
//   createAskWiring(deps)   one per Mako, built by composer-app.js in a later piece: its own token
//                           registry, its own instance of dispatch-pipe.js serving only
//                           worker-server.js createWorkerMcpServer, and a `worker` token per lane
//                           pane, joined so that revoking a token ends its live connection
//   workerMcpConfig(input)  a lane pane's `--mcp-config` object: dispatch-shim.js, started from
//                           Node's full path, as the pane's one Mako server, named `mako-worker`
//                           (so its tool is mcp__mako-worker__ask), holding this listener's pipe
//                           name and no token
//
// Where the token goes: as for the Composer's (composer-wiring.js "Where the token goes"), only
// into the lane pane's own environment, as MAKO_ASK_PANE_REF, and the config's `env` hands it to the
// shim as MAKO_DISPATCH_TOKEN with `${MAKO_ASK_PANE_REF}`. The shim reads the same two names whichever
// listener it talks to; the pipe it is given decides which, and each listener's registry knows only
// its own tokens, so a worker's token reaches only "ask" and a Composer's only the dispatch tools
// (worker-server.test.js proves the registries are apart). The pane-side name has no TOKEN in it, for
// the subprocess scrub. Not verified against the installed Claude Code: the expansion in an
// `--mcp-config` given on the command line (the same open check as the Composer pane's).
//
// main.js reserves MAKO_ASK_PANE_REF for every pane and gives it only to a lane pane in a later
// piece; until then nothing calls openPane.
//
// `net` is injected (app/no-network-listener.test.js: main.js is the one file that loads it). This
// module starts no process and kills none, and never logs a token.

const crypto = require('crypto');
const path = require('path');
const contracts = require('./contracts');
const { buildPipeName, isPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createTokenRegistry } = require('./dispatch-server');
const { SERVER_NAME, createWorkerMcpServer } = require('./worker-server');
const { PIPE_ENV, TOKEN_ENV, SHIM_FILE } = require('./composer-wiring');
const { isNodeExecutablePath } = require('../page-reader');

const ASK_PANE_REF_ENV = 'MAKO_ASK_PANE_REF';
// S80 part 2b, step 4 (fifth piece): the lane pane's `--mcp-config` text (this object, encoded as
// role-definition-resolver.js encodeRoleArg encodes `--settings`), which the launch reads as
// `--mcp-config $env:MAKO_LANE_MCP_CONFIG`. It holds no token, only the expansion of the pane's own
// MAKO_ASK_PANE_REF. pty-env.js reserves it for every pane and emits it only beside that token.
const MCP_CONFIG_ENV = 'MAKO_LANE_MCP_CONFIG';
// Every name the ask connection owns in a pane's environment.
const ASK_ENV_NAMES = Object.freeze([ASK_PANE_REF_ENV]);
const WORKER_ROLE = 'worker';

/**
 * workerMcpConfig({ nodePath, shimPath, pipeName, platform }) -> the `--mcp-config` object.
 * Checked as composerMcpConfig checks its own: Node's full path, an absolute dispatch-shim.js, and a
 * pipe name buildPipeName() made. The token is only the expansion of the pane's own variable.
 */
function workerMcpConfig(input) {
  const i = input || {};
  if (!isNodeExecutablePath(i.nodePath, i.platform)) throw new Error('ask-wiring: nodePath must be the full path of node');
  const p = (i.platform || process.platform) === 'win32' ? path.win32 : path.posix;
  if (typeof i.shimPath !== 'string' || i.shimPath.includes('\0') || !p.isAbsolute(i.shimPath) || p.basename(i.shimPath) !== SHIM_FILE) {
    throw new Error(`ask-wiring: shimPath must be the absolute path of ${SHIM_FILE}`);
  }
  if (!isPipeName(i.pipeName)) throw new Error('ask-wiring: pipeName must come from buildPipeName()');
  return {
    mcpServers: {
      [SERVER_NAME]: {
        type: 'stdio',
        command: i.nodePath,
        args: [i.shimPath],
        env: { [PIPE_ENV]: i.pipeName, [TOKEN_ENV]: '${' + ASK_PANE_REF_ENV + '}' },
      },
    },
  };
}

/**
 * deps:
 *   net         node's net module (injected; main.js loads it)
 *   broker      worker-server.js createAskBroker's broker: { ask, answer, dropPane, pending }
 *   log(line)   the app's error log; never receives a token
 *   randomBytes optional (tests); crypto.randomBytes by default
 *   platform    optional; process.platform by default ('win32' gives a named pipe)
 *   socketDir   an absolute folder for the Unix socket, required off Windows
 *   now()       optional clock for the pipe's rate limits (tests)
 */
function createAskWiring(deps) {
  const d = deps || {};
  if (!d.net || typeof d.net !== 'object') throw new TypeError('ask-wiring: net is required');
  if (!d.broker || typeof d.broker.ask !== 'function' || typeof d.broker.dropPane !== 'function') throw new TypeError('ask-wiring: broker is required (a question must reach Blue)');
  if (typeof d.log !== 'function') throw new TypeError('ask-wiring: log is required (a failed listener must be visible)');
  const randomBytes = typeof d.randomBytes === 'function' ? d.randomBytes : crypto.randomBytes;
  const log = (line) => { try { d.log(line); } catch { /* the state below still says it */ } };

  let pipe = null;
  const tokens = createTokenRegistry({ randomBytes, onRevoke: (id) => { if (pipe) pipe.dropCaller(id); } });
  const pipeName = buildPipeName(randomBytes(16).toString('hex'), { platform: d.platform, socketDir: d.socketDir });
  let state = 'stopped'; // 'stopped' | 'starting' | 'listening' | 'failed'
  let reason = null;
  const panes = new Set();

  // A pane whose token goes also has its open questions closed: a worker that can no longer
  // connect can't receive an answer (worker-server.js dropPane answers each { answered: false }).
  function dropOne(id) {
    tokens.revokeCaller(id);
    try { d.broker.dropPane(id); } catch (e) { log(`[composer] the ask broker could not close a pane's questions: ${(e && e.message) || 'error'}`); }
  }
  function revokeAll() {
    for (const id of panes) dropOne(id);
    panes.clear();
  }
  function fail(why) {
    state = 'failed';
    reason = why;
    revokeAll();
    log(`[composer] the workers' ask listener failed: ${why}`);
  }

  pipe = createDispatchPipe({
    net: d.net,
    pipeName,
    tokens,
    log,
    now: d.now,
    // A worker token only; createWorkerMcpServer refuses any other role too.
    serve: (identity) => {
      if (!identity || identity.role !== WORKER_ROLE) throw new Error('only a lane worker reaches the ask server');
      return createWorkerMcpServer(d.broker, identity);
    },
    onFatal: (code) => { fail(`the pipe stopped (${code})`); pipe.stop().catch(() => {}); },
  });

  let starting = null;
  function start() {
    if (state === 'listening') return Promise.resolve({ ok: true, pipeName });
    if (starting) return starting;
    state = 'starting';
    reason = null;
    const refused = () => ({ ok: false, reason: 'ask_not_listening', detail: reason });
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
   * Mints the lane pane's worker token in memory; a pane id that already holds one has it revoked
   * first. `env` is the one entry for that pane's own PTY environment; the token is returned nowhere
   * else (the registry keeps only its hash).
   */
  function openPane(paneId) {
    if (!contracts.schemas.Id.safeParse(paneId).success) return { ok: false, reason: 'bad_pane_id', detail: 'a pane id is required' };
    if (state !== 'listening') return { ok: false, reason: 'ask_not_listening', detail: reason || `the listener is ${state}` };
    if (panes.has(paneId)) dropOne(paneId);
    const token = tokens.mint({ caller_id: paneId, role: WORKER_ROLE });
    panes.add(paneId);
    return { ok: true, env: { [ASK_PANE_REF_ENV]: token } };
  }

  // The pane ended or was replaced: its token stops working, its connection ends, and its open
  // questions are closed.
  function closePane(paneId) {
    if (!panes.has(paneId)) return false;
    dropOne(paneId);
    panes.delete(paneId);
    return true;
  }

  function mcpConfig(input) {
    return workerMcpConfig({ ...(input || {}), pipeName, platform: d.platform });
  }

  function status() {
    return { state, reason, pipeName, panes: panes.size, ...pipe.counters() };
  }

  return { start, stop, openPane, closePane, mcpConfig, status, pipeName };
}

module.exports = { ASK_PANE_REF_ENV, ASK_ENV_NAMES, MCP_CONFIG_ENV, WORKER_ROLE, workerMcpConfig, createAskWiring };
