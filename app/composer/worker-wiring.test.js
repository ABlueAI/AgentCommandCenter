'use strict';
// Run: node app/composer/worker-wiring.test.js
//
// S80 part 2c (d), first piece: the workers' "ask" connection, model-free. A real listener (a Unix
// socket here, a named pipe on Windows CI), the real shim started as a worker pane's --mcp-config
// says, and the MCP SDK's own client. A worker sees exactly one tool, its question reaches the broker
// under its own pane id, and Blue's answer comes back as the tool's result. A worker token is refused
// by the Composer's dispatch listener and a Composer token by this one.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const contracts = require('./contracts');
const { createAskBroker, SERVER_NAME } = require('./worker-server');
const { createDispatchMcpServer, SERVER_NAME: DISPATCH_NAME } = require('./dispatch-server');
const { createComposerWiring } = require('./composer-wiring');
const ww = require('./worker-wiring');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function throws(fn) { try { fn(); return false; } catch { return true; } }
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const SHIM = path.join(__dirname, 'dispatch-shim.js');
const NODE = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\node.exe' : '/usr/bin/node';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-worker-wiring-'));
const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';

function launch(config, name, paneEnv) {
  const srv = config.mcpServers[name];
  const env = { PATH: process.env.PATH || '' };
  for (const [k, v] of Object.entries(srv.env)) env[k] = String(v).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n) => paneEnv[n] || '');
  const transport = new StdioClientTransport({ command: process.execPath, args: srv.args, env, stderr: 'pipe' });
  const client = new Client({ name: 'worker-wiring-test', version: '1' });
  let closed = false;
  transport.onclose = () => { closed = true; };
  return { client, transport, closed: () => closed };
}
async function refusedConnect(c) {
  try { await withTimeout(c.client.connect(c.transport), 8000, 'connect'); await withTimeout(c.client.listTools(), 4000, 'list'); return false; } catch { return true; } finally { try { await c.client.close(); } catch { /* gone */ } }
}

async function main() {
  process.stdout.write('The worker --mcp-config\n');
  const pipeName = process.platform === 'win32' ? '\\\\.\\pipe\\mako-dispatch-0123456789abcdef' : path.join(dir, 'mako-dispatch-0123456789abcdef.sock');
  const cfg = ww.workerMcpConfig({ nodePath: NODE, shimPath: SHIM, pipeName, platform: PLATFORM });
  assert(JSON.stringify(Object.keys(cfg.mcpServers)) === JSON.stringify([SERVER_NAME]) && SERVER_NAME === 'mako-worker', 'the config\'s only server is mako-worker, so the tool is mcp__mako-worker__ask');
  assert(JSON.stringify(cfg.mcpServers[SERVER_NAME].env) === JSON.stringify({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: '${MAKO_DISPATCH_PANE_REF}' }), 'the token comes only from the pane\'s own variable');
  assert(!/[0-9a-f]{64}/.test(JSON.stringify(cfg)), 'the config holds no token');
  assert(throws(() => ww.workerMcpConfig({ nodePath: 'node', shimPath: SHIM, pipeName, platform: PLATFORM })), 'a bare "node" is refused');
  assert(throws(() => ww.workerMcpConfig({ nodePath: NODE, shimPath: path.join(__dirname, 'stand-in-server.js'), pipeName, platform: PLATFORM })), 'another script than the shim is refused');
  assert(throws(() => ww.workerMcpConfig({ nodePath: NODE, shimPath: SHIM, pipeName: '127.0.0.1:4000', platform: PLATFORM })), 'a host and port is refused as the pipe');

  process.stdout.write('Deps\n');
  const brokerEvents = [];
  const broker = createAskBroker({ log: { append: () => ({ ok: true }) }, onEvent: (e) => brokerEvents.push(e), waitMs: 20000 });
  assert(throws(() => ww.createWorkerWiring({ broker, log: () => {} })), 'no wiring without net');
  assert(throws(() => ww.createWorkerWiring({ net, log: () => {} })), 'no wiring without the broker');
  assert(throws(() => ww.createWorkerWiring({ net, broker })), 'no wiring without a log');

  process.stdout.write('A worker asks and Blue answers, end to end\n');
  const logs = [];
  const w = ww.createWorkerWiring({ net, broker, platform: PLATFORM, socketDir: dir, log: (l) => logs.push(l) });
  assert(w.openPane('lane-1').ok === false && w.openPane('lane-1').reason === 'ask_not_listening', 'no token before the listener runs');
  const s = await w.start();
  assert(s.ok && s.pipeName === w.pipeName, 'the listener starts');
  const p1 = w.openPane('lane-1');
  assert(p1.ok && Object.keys(p1.env).join() === 'MAKO_DISPATCH_PANE_REF' && /^[0-9a-f]{64}$/.test(p1.env.MAKO_DISPATCH_PANE_REF), 'a worker pane gets one token for its own environment');
  const config = w.mcpConfig({ nodePath: NODE, shimPath: SHIM });
  const a = launch(config, SERVER_NAME, p1.env);
  const composerWiring = createComposerWiring({ net, platform: PLATFORM, socketDir: dir, log: () => {}, serve: (id) => createDispatchMcpServer({ async handle() { return {}; } }, id) });
  try {
    await withTimeout(a.client.connect(a.transport), 8000, 'connect');
    assert(a.client.getServerVersion().name === SERVER_NAME, 'the shim reaches the worker server');
    const tools = (await a.client.listTools()).tools.map((t) => t.name);
    assert(JSON.stringify(tools) === JSON.stringify(['ask']), 'the worker sees exactly one tool, ask');
    const asking = a.client.callTool({ name: 'ask', arguments: { question: 'Keep the old name?', options: ['Yes', 'No'] } });
    let pending = [];
    for (let i = 0; i < 80 && !pending.length; i++) { await wait(25); pending = broker.pending(); }
    assert(pending.length === 1 && pending[0].pane_id === 'lane-1', 'the question reaches the broker under the token\'s own pane');
    assert(brokerEvents.some((e) => e.type === 'worker_question' && e.pane_id === 'lane-1'), 'the brain tab is told of the question');
    const ans = broker.answer(pending[0].question_id, 'No');
    assert(ans.ok && ans.delivered, 'Blue\'s answer is accepted and delivered');
    const res = await withTimeout(asking, 8000, 'ask');
    assert(res.structuredContent && res.structuredContent.answered === true && res.structuredContent.answer === 'No', 'the worker gets Blue\'s answer as the tool\'s result');

    process.stdout.write('Tokens never cross listeners\n');
    await composerWiring.start();
    const cp = composerWiring.openPane('composer-1');
    const cross1 = launch(composerWiring.mcpConfig({ nodePath: NODE, shimPath: SHIM }), DISPATCH_NAME, p1.env);
    assert(await refusedConnect(cross1), 'a worker token is refused by the Composer\'s dispatch listener');
    const cross2 = launch(config, SERVER_NAME, cp.env);
    assert(await refusedConnect(cross2), 'a Composer token is refused by the workers\' listener');
    assert(w.pipeName !== composerWiring.pipeName, 'the two listeners are on different pipes');

    process.stdout.write('Close and restart\n');
    const asking2 = a.client.callTool({ name: 'ask', arguments: { question: 'Still there?' } });
    for (let i = 0; i < 80 && !broker.pending().length; i++) await wait(25);
    assert(w.closePane('lane-1') === true, 'closing the pane revokes its token');
    assert(broker.pending().length === 0 && brokerEvents.some((e) => e.type === 'question_expired' && e.pane_id === 'lane-1'), 'its waiting question closes and the card is told');
    await asking2.catch(() => null);
    for (let i = 0; i < 40 && !a.closed(); i++) await wait(50);
    assert(a.closed(), 'the closed pane\'s live connection ends');
    assert(await refusedConnect(launch(config, SERVER_NAME, p1.env)), 'its old token is refused afterwards');
    assert(w.closePane('lane-1') === false, 'a pane closed twice is told apart');
    const st = w.status();
    assert(!JSON.stringify(st).includes(p1.env.MAKO_DISPATCH_PANE_REF) && !logs.some((l) => l.includes(p1.env.MAKO_DISPATCH_PANE_REF)), 'no token in the status or the log');
    assert(!logs.some((l) => l.includes('Keep the old name')), 'no question text in the log');

    process.stdout.write('A pane opened again gets a new token, and the old one stops working\n');
    const r1 = w.openPane('lane-3');
    const r2 = w.openPane('lane-3');
    assert(r1.ok && r2.ok && r1.env.MAKO_DISPATCH_PANE_REF !== r2.env.MAKO_DISPATCH_PANE_REF, 'the second open mints a different token');
    assert(await refusedConnect(launch(config, SERVER_NAME, r1.env)), 'the first token is refused once the pane is opened again');

    // Codex's P2 on 391fdb9: a pane opened again doesn't inherit the old worker's questions (or
    // their per-pane limit), as closePane() already ensures.
    process.stdout.write('A pane opened again closes the old pane\'s waiting questions\n');
    const w9 = w.openPane('lane-9');
    const evBefore = brokerEvents.length;
    const old9 = broker.ask('lane-9', { question: 'Old worker question?' });
    assert(broker.pending().filter((q) => q.pane_id === 'lane-9').length === 1, 'the old worker has a question waiting');
    const w9b = w.openPane('lane-9');
    assert(w9.ok && w9b.ok && broker.pending().filter((q) => q.pane_id === 'lane-9').length === 0, 'opening the pane again leaves none of its questions waiting');
    assert(brokerEvents.slice(evBefore).some((e) => e.type === 'question_expired' && e.pane_id === 'lane-9'), 'and its card is told it closed');
    const oldAnswer = await withTimeout(old9, 2000, 'old question closed');
    assert(oldAnswer && oldAnswer.answered === false, 'the old worker hears "not answered"');
    let fresh9 = null;
    try { fresh9 = broker.ask('lane-9', { question: 'New worker question?' }); } catch (e) { assert(false, `the new worker can ask, not held by the old worker's question (${e.message})`); }
    if (fresh9) assert(broker.pending().filter((q) => q.pane_id === 'lane-9').length === 1, 'the new worker can ask, not held by the old worker\'s question');
    w.closePane('lane-9');
    if (fresh9) await fresh9.catch(() => null);
    const live = launch(config, SERVER_NAME, r2.env);
    try {
      await withTimeout(live.client.connect(live.transport), 8000, 'connect');
      assert(JSON.stringify((await live.client.listTools()).tools.map((t) => t.name)) === JSON.stringify(['ask']), 'the new token still connects');
      process.stdout.write('stop() closes a question still waiting\n');
      const before = brokerEvents.length;
      const asking3 = live.client.callTool({ name: 'ask', arguments: { question: 'Before stop?' } });
      for (let i = 0; i < 80 && !broker.pending().length; i++) await wait(25);
      assert(broker.pending().length === 1, 'a question is waiting before stop()');
      await w.stop();
      assert(broker.pending().length === 0, 'stop() leaves no question waiting');
      assert(brokerEvents.slice(before).some((e) => e.type === 'question_expired' && e.pane_id === 'lane-3'), 'and the card is told it closed');
      await asking3.catch(() => null);
    } finally { try { await live.client.close(); } catch { /* gone */ } }
  } finally {
    try { await a.client.close(); } catch { /* gone */ }
    await composerWiring.stop();
  }
  await w.stop();
  assert(w.openPane('lane-2').ok === false && w.status().state === 'stopped', 'after stop no pane gets a token');

  process.stdout.write('A listener that can\'t open\n');
  {
    const { EventEmitter } = require('events');
    const failLogs = [];
    const brokenNet = { createServer() { const sv = new EventEmitter(); sv.listen = () => { setImmediate(() => sv.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' }))); }; sv.close = (cb) => { if (cb) cb(); }; return sv; } };
    const bw = ww.createWorkerWiring({ net: brokenNet, broker, platform: PLATFORM, socketDir: dir, log: (l) => failLogs.push(l) });
    const bs = await bw.start();
    assert(bs.ok === false && bs.reason === 'ask_not_listening' && /EADDRINUSE/.test(bs.detail), 'a pipe that can\'t be opened is refused with its code');
    assert(bw.status().state === 'failed' && failLogs.some((l) => /ask listener failed: .*EADDRINUSE/.test(l)), 'the failure is in the status and the log');
    const bp = bw.openPane('lane-1');
    assert(bp.ok === false && /EADDRINUSE/.test(bp.detail), 'no worker gets a token while it is down, with the reason');
  }

  process.stdout.write('Source checks\n');
  const src = fs.readFileSync(path.join(__dirname, 'worker-wiring.js'), 'utf8');
  assert(!/child_process|\.kill\(|process\.kill|taskkill/.test(src), 'worker-wiring.js starts and kills no process');
  assert(!/require\(\s*['"](?:node:)?net['"]\s*\)/.test(src), 'worker-wiring.js loads no network module (net is injected)');
  assert(!/writeFile|appendFile|createWriteStream/.test(src), 'worker-wiring.js writes no file');

  fs.rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`\nworker-wiring: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`worker-wiring test crashed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
