'use strict';

// S77: the rig for the row's by-hand MCP Inspector session (docs/PLAN-1.1.md, S77 "Done when": "the
// server passes a by-hand MCP Inspector session run locally only (pinned, never exposed)").
//
// It starts the real dispatch core (dispatch-server.js), the real named pipe and per-pane token
// (dispatch-pipe.js) and the real send path, with stand-in panes: `launch` starts no process and
// `write` types into nothing, so a session can start lanes and send briefs without a Claude Code
// pane. The adapter goes through LLM Guard (guardAdapter) with the real secret masker and a stand-in
// injection detector that calls every text clean (the real detector is a model, out of this rig's
// scope; its checks are llm-guard's tests). The event log is a fresh temporary folder.
//
// Nothing here listens on a port: the pipe is \\.\pipe\mako-dispatch-<hex> on Windows and a Unix
// socket file elsewhere, and the MCP Inspector reaches it only by starting dispatch-shim.js over
// stdio, as Claude Code will (S80). The app never loads this file.
//
// Run (two shells):
//   node app/composer/inspector-rig.js
//     prints MAKO_DISPATCH_PIPE and MAKO_DISPATCH_TOKEN for one Composer caller, then serves until
//     Ctrl+C. The token is a fresh random one for this run only, never a real pane's.
//   <set those two variables> then, from app/:
//     node <inspector-cli>/build/index.js node composer/dispatch-shim.js --method tools/list
//   docs/research/S77-MCP-INSPECTOR-SESSION.md records the pinned Inspector and the session.
//
// createRig(options) is exported so inspector-rig.test.js keeps this rig working in CI.

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { createEventLog } = require('./event-log');
const { createClaudeAdapter } = require('./adapters');
const { createSendPath } = require('./send-path');
const { createDispatchCore, createTokenRegistry, createDispatchMcpServer } = require('./dispatch-server');
const { buildPipeName, createDispatchPipe } = require('./dispatch-pipe');
const { createLlmGuard, guardAdapter } = require('./llm-guard/guard');
const { createSecretMasker } = require('./llm-guard/secrets');
const { effectiveMode } = require('../build-mode');
const { sliceWhole } = require('../slice-whole');

const REPO = 'AgentCommandCenter';

// A stand-in for detector.js: loads at once and calls every text clean (Defender's answer shape).
function standInDetector() {
  return {
    async load() {},
    async reload() {},
    status() { return { state: 'ready', reason: null }; },
    async classify(inputs) {
      return inputs.map(() => ({ allowed: true, riskLevel: 'low', tier2Score: 0, tier2Available: true, tier2SkipReason: null, coverageDegraded: false }));
    },
  };
}

async function createRig(options) {
  const o = options || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-inspector-'));
  // A rig that fails to start removes its temporary folder and says why, never leaving one behind.
  try { return await buildRig(o, dir); } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
}

async function buildRig(o, dir) {
  const say = typeof o.log === 'function' ? o.log : (line) => process.stderr.write(`${line}\n`);
  const log = createEventLog({ dir: path.join(dir, 'log') });
  const back = log.readBack();
  const live = new Map();
  let panes = 0;
  let core = null;
  const adapter = guardAdapter(createClaudeAdapter({
    log,
    records: back.records,
    // Stand-in panes: nothing starts; a pane is "starting" until a brief is pasted into it.
    launch: async (req) => {
      const id = `rig-pane-${++panes}`;
      live.set(id, { pane_id: id, state: 'starting', since: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), model: req.model, effort: req.effort, tier: req.tier });
      say(`[rig] stand-in launch ${id} (${req.model}, ${req.effort}, tier ${req.tier})`);
      return { ok: true, pane_id: id };
    },
    write: (id, data) => {
      const p = live.get(id);
      if (!p) return { ok: false, reason: 'pty-missing' };
      if (data.startsWith('\u001b[200~')) p.state = 'working';
      say(`[rig] stand-in write to ${id}: ${JSON.stringify(sliceWhole(data, 40))}${data.length > 40 ? '...' : ''}`);
      return { ok: true };
    },
    status: (id) => live.get(id) || null,
    lastMessage: () => undefined,
    mintSessionId: () => crypto.randomUUID(),
    isPaused: () => Boolean(core && core.isPaused()),
  }), createLlmGuard({ detector: standInDetector(), masker: createSecretMasker() }), (e) => say(`[rig] LLM Guard: ${JSON.stringify(e)}`));
  const sendPath = createSendPath({
    // The send path's own write reaches the same stand-in panes (the test rig's shape).
    write: (id) => (live.has(id) ? { ok: true } : { ok: false, reason: 'gone' }),
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))),
    log,
    onNotDelivered: (i) => say(`[rig] brief not delivered: ${JSON.stringify(i)}`),
    isPaused: () => core.isPaused(),
  });
  core = createDispatchCore({
    log,
    adapters: { claude: adapter },
    repos: () => [REPO],
    sendPath,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))),
    onEvent: (e) => say(`[rig] event ${JSON.stringify(e)}`),
    worktreeOf: () => path.join(dir, 'worktree'),
    buildMode: () => effectiveMode({ mode: 'steady' }, new Date()),
  });
  const suffix = crypto.randomBytes(8).toString('hex');
  const pipeName = process.platform === 'win32' ? buildPipeName(suffix, { platform: 'win32' }) : buildPipeName(suffix, { platform: process.platform, socketDir: dir });
  let pipe = null;
  const tokens = createTokenRegistry({ onRevoke: (id) => pipe && pipe.dropCaller(id) });
  // The token is minted before the pipe starts, so nothing after the start can fail and leave it listening.
  const token = tokens.mint({ caller_id: o.callerId || 'composer-inspector' });
  pipe = createDispatchPipe({ net, pipeName, tokens, serve: (id) => createDispatchMcpServer(core, id), log: (l) => say(l),
    // A pipe that fails after it started is said out loud, so nobody tests a dead server.
    onFatal: (code) => { say(`[rig] the dispatch pipe failed after it started (${code}): stop the rig and start it again`); process.exitCode = 1; } });
  const started = await pipe.start();
  if (!started || !started.ok) throw new Error(`the dispatch pipe did not start: ${started && started.error}`);
  return {
    core,
    pipeName,
    token,
    dir,
    async stop() {
      // The folder goes even if closing the pipe fails; either failure reaches the caller.
      try { await pipe.stop(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  };
}

async function main() {
  const rig = await createRig();
  process.stdout.write(`MAKO_DISPATCH_PIPE=${rig.pipeName}\nMAKO_DISPATCH_TOKEN=${rig.token}\n`);
  process.stdout.write('Serving until Ctrl+C (stand-in panes; nothing listens on a port).\n');
  const end = () => {
    rig.stop().then(() => process.exit(process.exitCode || 0), (e) => {
      process.stderr.write(`inspector-rig: stop failed: ${e && e.stack ? e.stack : e} (folder ${rig.dir})\n`);
      process.exit(1);
    });
  };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
}

if (require.main === module) main().catch((e) => { process.stderr.write(`inspector-rig: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });

module.exports = { createRig, standInDetector };
