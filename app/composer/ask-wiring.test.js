'use strict';
// Run: node app/composer/ask-wiring.test.js
//
// S80 part 2b, step 4 (first piece): the workers' own "ask" listener and their per-pane tokens. A
// real listener (a named pipe on Windows CI, a Unix socket elsewhere), the real dispatch shim started
// as Claude Code starts an MCP server from workerMcpConfig (the `${MAKO_ASK_PANE_REF}` expansion done
// here by hand, with the pane's own environment), and an MCP client. The token is in no log, status
// or config; closing or reopening a pane ends the old token and closes its questions; a Composer
// token never reaches "ask"; a listener that can't open refuses every pane with its reason.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const aw = require('./ask-wiring');
const cw = require('./composer-wiring');
const { createAskBroker, SERVER_NAME } = require('./worker-server');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';
const SHIM = path.join(__dirname, 'dispatch-shim.js');

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms); })]).finally(() => clearTimeout(t));
}

function makeBroker() {
  const events = [];
  const b = createAskBroker({ log: { append: () => {} }, onEvent: (e) => events.push(e), waitMs: 5000 });
  return { b, events };
}

function makeWiring(extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-aw-'));
  const logs = [];
  const { b, events } = makeBroker();
  const w = aw.createAskWiring({ net, broker: b, log: (l) => logs.push(l), platform: PLATFORM, socketDir: dir, ...(extra || {}) });
  return { w, b, events, logs, cleanup: async () => { await w.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

// Starts the shim as Claude Code would from the config, with the pane's env expanded into it.
async function connectFromConfig(config, paneEnv) {
  const server = config.mcpServers[SERVER_NAME];
  const env = { PATH: process.env.PATH || '' };
  for (const [k, v] of Object.entries(server.env)) env[k] = v.replace(/\$\{([A-Z_]+)\}/g, (_, name) => (paneEnv[name] || ''));
  const transport = new StdioClientTransport({ command: process.execPath, args: server.args, env, stderr: 'pipe' });
  const client = new Client({ name: 'ask-wiring-test', version: '1' });
  await withTimeout(client.connect(transport), 8000, 'connect');
  return client;
}

async function waitFor(cond, what) {
  for (let i = 0; i < 150; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out: ${what}`);
}

test('the env name is one the subprocess scrub keeps, apart from every dispatch name', () => {
  assert.deepEqual([...aw.ASK_ENV_NAMES], [aw.ASK_PANE_REF_ENV]);
  assert.ok(!aw.ASK_ENV_NAMES.some((n) => /TOKEN|KEY|SECRET/.test(n)), 'no name the scrub would remove');
  assert.ok(!aw.ASK_ENV_NAMES.some((n) => cw.DISPATCH_ENV_NAMES.includes(n)), 'never a name the Composer\'s connection owns');
  assert.match(fs.readFileSync(SHIM, 'utf8'), /delete process\.env\.MAKO_ASK_PANE_REF;/, 'the shim drops the pane\'s copy once started');
});

test('each dependency is required', () => {
  const { b } = makeBroker();
  const ok = { net, broker: b, log: () => {}, platform: PLATFORM, socketDir: os.tmpdir() };
  for (const name of ['net', 'broker', 'log']) {
    assert.throws(() => aw.createAskWiring({ ...ok, [name]: undefined }), new RegExp(name));
  }
  assert.throws(() => aw.createAskWiring({ ...ok, broker: { ask() {} } }), /broker/);
});

test('workerMcpConfig: the shim from Node\'s full path, this pipe, no token', async () => {
  const r = makeWiring();
  try {
    const nodePath = process.execPath;
    const config = r.w.mcpConfig({ nodePath, shimPath: SHIM });
    const names = Object.keys(config.mcpServers);
    assert.deepEqual(names, [SERVER_NAME], 'one server, named mako-worker');
    const s = config.mcpServers[SERVER_NAME];
    assert.equal(s.command, nodePath);
    assert.deepEqual(s.args, [SHIM]);
    assert.deepEqual(s.env, { [cw.PIPE_ENV]: r.w.pipeName, [cw.TOKEN_ENV]: '${MAKO_ASK_PANE_REF}' });
    for (const bad of [{ nodePath: 'node', shimPath: SHIM }, { nodePath, shimPath: 'dispatch-shim.js' }, { nodePath, shimPath: path.join(os.tmpdir(), 'other.js') }, { nodePath, shimPath: `${SHIM}\0` }]) {
      assert.throws(() => r.w.mcpConfig(bad), /ask-wiring/);
    }
    assert.throws(() => aw.workerMcpConfig({ nodePath, shimPath: SHIM, pipeName: 'not-a-pipe', platform: PLATFORM }), /pipeName/);
  } finally { await r.cleanup(); }
});

test('before start, and after stop, a pane gets no token', async () => {
  const r = makeWiring();
  try {
    const early = r.w.openPane('pty7');
    assert.equal(early.ok, false);
    assert.equal(early.reason, 'ask_not_listening');
    assert.equal(r.w.openPane('').reason, 'bad_pane_id');
    const started = await r.w.start();
    assert.equal(started.ok, true);
    assert.equal((await r.w.start()).ok, true, 'a second start answers the same listener');
    const opened = r.w.openPane('pty7');
    assert.equal(opened.ok, true);
    assert.deepEqual(Object.keys(opened.env), [aw.ASK_PANE_REF_ENV]);
    assert.match(opened.env[aw.ASK_PANE_REF_ENV], /^[0-9a-f]{64}$/);
    await r.w.stop();
    assert.equal(r.w.status().state, 'stopped');
    assert.equal(r.w.status().panes, 0, 'stop revokes every pane\'s token');
    assert.equal(r.w.openPane('pty7').reason, 'ask_not_listening');
  } finally { await r.cleanup(); }
});

test('end to end: a lane worker asks through its config; the question is tied to its pane', async () => {
  const r = makeWiring();
  let client = null;
  try {
    assert.equal((await r.w.start()).ok, true);
    const opened = r.w.openPane('pty7');
    client = await connectFromConfig(r.w.mcpConfig({ nodePath: process.execPath, shimPath: SHIM }), opened.env);
    assert.equal(client.getServerVersion().name, SERVER_NAME, 'the worker reaches the ask server');
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.map((t) => t.name), ['ask'], 'exactly one tool');
    const call = client.callTool({ name: 'ask', arguments: { question: 'Keep the old flag?', options: ['keep', 'drop'] } });
    await waitFor(() => r.events.some((e) => e.type === 'worker_question'), 'the question');
    const q = r.events.find((e) => e.type === 'worker_question');
    assert.equal(q.pane_id, 'pty7', 'the pane comes from the token, never an argument');
    r.b.answer(q.question_id, 'drop');
    const res = await withTimeout(call, 5000, 'ask');
    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent.answer, 'drop');
    const token = opened.env[aw.ASK_PANE_REF_ENV];
    assert.ok(!r.logs.some((l) => l.includes(token)), 'the token is in no log');
    assert.ok(!JSON.stringify(r.w.status()).includes(token), 'nor in the status');
    assert.ok(!JSON.stringify(r.w.mcpConfig({ nodePath: process.execPath, shimPath: SHIM })).includes(token), 'nor in the config');
  } finally {
    if (client) { try { await client.close(); } catch { /* closed */ } }
    await r.cleanup();
  }
});

test('closing a pane ends its token and closes its open question; a reopened pane\'s old token is refused', async () => {
  const r = makeWiring();
  const clients = [];
  try {
    assert.equal((await r.w.start()).ok, true);
    const config = r.w.mcpConfig({ nodePath: process.execPath, shimPath: SHIM });
    const first = r.w.openPane('pty7');
    const c1 = await connectFromConfig(config, first.env);
    clients.push(c1);
    const pending = c1.callTool({ name: 'ask', arguments: { question: 'Still there?' } });
    pending.catch(() => {});
    await waitFor(() => r.b.pending().length === 1, 'the open question');
    assert.equal(r.w.closePane('pty7'), true);
    assert.equal(r.w.closePane('pty7'), false, 'nothing left to close');
    assert.equal(r.b.pending().length, 0, 'the closed pane\'s question is closed');
    await assert.rejects(connectFromConfig(config, first.env), 'a closed pane\'s token connects no more');
    const second = r.w.openPane('pty8');
    const third = r.w.openPane('pty8');
    assert.notEqual(second.env[aw.ASK_PANE_REF_ENV], third.env[aw.ASK_PANE_REF_ENV]);
    await assert.rejects(connectFromConfig(config, second.env), 'a reopened pane\'s old token is refused');
    const c3 = await connectFromConfig(config, third.env);
    clients.push(c3);
    assert.deepEqual((await c3.listTools()).tools.map((t) => t.name), ['ask'], 'its new token works');
  } finally {
    for (const c of clients) { try { await c.close(); } catch { /* closed */ } }
    await r.cleanup();
  }
});

test('a Composer token never reaches "ask", and a worker token never the Composer\'s listener', async () => {
  const r = makeWiring();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-aw-c-'));
  let served = 0;
  const composer = cw.createComposerWiring({ net, serve: () => { served++; throw new Error('not under test'); }, log: () => {}, platform: PLATFORM, socketDir: dir });
  try {
    assert.equal((await r.w.start()).ok, true);
    assert.equal((await composer.start()).ok, true);
    const composerPane = composer.openPane('composer-1');
    const askConfig = r.w.mcpConfig({ nodePath: process.execPath, shimPath: SHIM });
    // The Composer's token, offered to the ask listener: refused.
    await assert.rejects(connectFromConfig(askConfig, { [aw.ASK_PANE_REF_ENV]: composerPane.env[cw.PANE_REF_ENV] }));
    // A worker's token, offered to the Composer's listener: refused before any server is made.
    const worker = r.w.openPane('pty7');
    const composerConfig = composer.mcpConfig({ nodePath: process.execPath, shimPath: SHIM });
    await assert.rejects(connectFromConfig(composerConfig, { [cw.PANE_REF_ENV]: worker.env[aw.ASK_PANE_REF_ENV] }));
    assert.equal(served, 0, 'the dispatch server was never made for it');
    assert.equal(r.events.length, 0, 'and no question reached Blue');
  } finally {
    await composer.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    await r.cleanup();
  }
});

test('a listener that can\'t open refuses every pane with its reason, and says so in Logs', async () => {
  // A net whose server fails to listen, as a pipe already taken would.
  const brokenNet = {
    createServer: () => {
      const s = new EventEmitter();
      s.listen = () => { setImmediate(() => s.emit('error', Object.assign(new Error('in use'), { code: 'EADDRINUSE' }))); return s; };
      s.close = (cb) => { if (cb) cb(); return s; };
      s.address = () => null;
      return s;
    },
    connect: net.connect,
  };
  const r = makeWiring({ net: brokenNet });
  try {
    const res = await r.w.start();
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ask_not_listening');
    assert.match(res.detail, /could not be opened/);
    const opened = r.w.openPane('pty7');
    assert.equal(opened.ok, false);
    assert.equal(opened.reason, 'ask_not_listening');
    assert.match(opened.detail, /could not be opened/);
    assert.ok(r.logs.some((l) => /the workers' ask listener failed/.test(l)), 'Logs say it');
    assert.equal(r.w.status().state, 'failed');
  } finally { await r.cleanup(); }
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; process.stdout.write(`  ok ${name}\n`); } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
  }
  console.log(`ask-wiring: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
