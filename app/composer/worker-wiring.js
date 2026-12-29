'use strict';

// S80 part 2c (d), first piece: the main-process side of the workers' "ask" connection
// (docs/COMPOSER-V1.md "V2b"; worker-server.js: "S80 starts that listener, mints each worker's token
// and writes the worker's --mcp-config, as it does for the Composer's").
//
//   createWorkerWiring(deps)   one per Mako: its OWN token registry and its OWN pipe (dispatch-pipe.js),
//                              apart from the Composer's (composer-wiring.js), so a worker's token is
//                              unknown to the dispatch listener and a Composer token unknown to this one
//   workerMcpConfig(input)     a worker pane's `--mcp-config` object: the same shim (dispatch-shim.js),
//                              under the worker server's name, so the pane's one tool is
//                              mcp__mako-worker__ask
//
// The token travels as composer-wiring.js says for the Composer's: only in the pane's own environment
// as MAKO_DISPATCH_PANE_REF, expanded by the config's `env` into the shim's MAKO_DISPATCH_TOKEN; never
// in the config, a file, the command line or Logs. Each pane's token names that pane, so its questions
// are its own (createAskBroker keys every question by the token's pane id).
//
// Not wired yet (the next piece of (d)): main.js giving a lane pane this env and config at its start,
// and the question card on the brain tab (Blue's answer call is main.js's composer-question-answer,
// through composer-app.js). Nothing here starts a process, and the
// listener is started by start() alone, when the Composer starts (composer-app.js).
//
// `net` is injected (app/no-network-listener.test.js: main.js is the one file that loads it).

const crypto = require('crypto');
const path = require('path');
const contracts = require('./contracts');
const { buildPipeName, isPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createTokenRegistry } = require('./dispatch-server');
const { SERVER_NAME, createWorkerMcpServer } = require('./worker-server');
const { isNodeExecutablePath } = require('../page-reader');

const PIPE_ENV = 'MAKO_DISPATCH_PIPE';
const TOKEN_ENV = 'MAKO_DISPATCH_TOKEN';
const PANE_REF_ENV = 'MAKO_DISPATCH_PANE_REF';
const SHIM_FILE = 'dispatch-shim.js';

function workerMcpConfig(input) {
  const i = input || {};
  if (!isNodeExecutablePath(i.nodePath, i.platform)) throw new Error('worker-wiring: nodePath must be the full path of node');
  const p = (i.platform || process.platform) === 'win32' ? path.win32 : path.posix;
  if (typeof i.shimPath !== 'string' || i.shimPath.includes('\0') || !p.isAbsolute(i.shimPath) || p.basename(i.shimPath) !== SHIM_FILE) {
    throw new Error(`worker-wiring: shimPath must be the absolute path of ${SHIM_FILE}`);
  }
  if (!isPipeName(i.pipeName)) throw new Error('worker-wiring: pipeName must come from buildPipeName()');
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
 *   net          node's net module (injected)
 *   broker       createAskBroker(...) (worker-server.js): { ask, answer, dropPane, pending }
 *   log(line)    the app's error log; never receives a token or a question's text
 *   randomBytes, platform, socketDir, now   as composer-wiring.js takes them
 */
function createWorkerWiring(deps) {
  const d = deps || {};
  if (!d.net || typeof d.net !== 'object') throw new TypeError('worker-wiring: net is required');
  const b = d.broker;
  if (!b || typeof b.ask !== 'function' || typeof b.dropPane !== 'function') throw new TypeError('worker-wiring: the ask broker is required');
  if (typeof d.log !== 'function') throw new TypeError('worker-wiring: log is required (a failed listener must be visible)');
  const randomBytes = typeof d.randomBytes === 'function' ? d.randomBytes : crypto.randomBytes;
  const log = (line) => { try { d.log(line); } catch { /* the state below still says it */ } };

  let pipe = null;
  const tokens = createTokenRegistry({ randomBytes, onRevoke: (id) => { if (pipe) pipe.dropCaller(id); } });
  const pipeName = buildPipeName(randomBytes(16).toString('hex'), { platform: d.platform, socketDir: d.socketDir });
  let state = 'stopped'; // 'stopped' | 'starting' | 'listening' | 'failed'
  let reason = null;
  const panes = new Set();

  function forget(paneId) {
    tokens.revokeCaller(paneId);
    panes.delete(paneId);
    try { b.dropPane(paneId); } catch (e) { log(`[composer] a worker's open questions could not be closed (${(e && e.message) || 'error'})`); }
  }
  function revokeAll() { for (const id of [...panes]) forget(id); }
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
    // A worker token only. This registry mints nothing else, so this is a second lock, not the first.
    serve: (identity) => {
      if (!identity || identity.role !== 'worker') throw new Error('only a worker pane reaches the ask server');
      return createWorkerMcpServer(b, identity);
    },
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
      fail(`the pipe could not be opened (${(res && res.error) || 'unknown'})`);
      return { ok: false, reason: 'ask_not_listening', detail: reason };
    }, (e) => {
      starting = null;
      fail(`the pipe could not be opened (${(e && e.code) || (e && e.message) || 'error'})`);
      return { ok: false, reason: 'ask_not_listening', detail: reason };
    });
    return starting;
  }

  async function stop() {
    revokeAll();
    await pipe.stop();
    if (state !== 'failed') { state = 'stopped'; reason = null; }
  }

  // openPane(paneId) -> { ok: true, env, pipeName } or { ok: false, reason, detail }. A pane that
  // restarts gets a new token; the old one is revoked first, its connection ends and its waiting
  // questions close as closePane() closes them (Codex's P2 on 391fdb9: the new worker doesn't
  // inherit them or their per-pane limit).
  function openPane(paneId) {
    if (!contracts.schemas.Id.safeParse(paneId).success) return { ok: false, reason: 'bad_pane_id', detail: 'a pane id is required' };
    if (state !== 'listening') return { ok: false, reason: 'ask_not_listening', detail: reason || `the listener is ${state}` };
    forget(paneId);
    const token = tokens.mint({ caller_id: paneId, role: 'worker' });
    panes.add(paneId);
    return { ok: true, env: { [PANE_REF_ENV]: token }, pipeName };
  }

  // The pane closed, crashed or was replaced: its token stops working, its connection ends and its
  // waiting questions close (the worker hears "not answered"; the card shows it as ended).
  function closePane(paneId) {
    if (!panes.has(paneId)) return false;
    forget(paneId);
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

module.exports = { createWorkerWiring, workerMcpConfig };
