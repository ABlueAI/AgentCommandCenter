'use strict';
// Run: node app/composer/composer-wiring.test.js
//
// S80 part 2, step 2: the Composer pane's dispatch connection, model-free. A real listener (a Unix
// socket here, a named pipe on Windows CI; never a TCP port), the real shim as a child process started
// exactly as the pane's --mcp-config says, and the MCP SDK's own client on its stdio. The token is
// minted in memory, reaches the shim only through the config's ${MAKO_DISPATCH_PANE_REF} expansion
// (done here as Claude Code would), and is in no config, log or status. A pane restart or close ends
// the old token's connection; a listener that can't open refuses every pane with its reason.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const contracts = require('./contracts');
const { createDispatchMcpServer, SERVER_NAME } = require('./dispatch-server');
const wiring = require('./composer-wiring');
const ptyEnv = require('../pty-env');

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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-wiring-'));
const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';

// The documented ${VAR} expansion, applied to the config's env the way Claude Code does it.
function expand(value, env) {
  return String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n) => (Object.prototype.hasOwnProperty.call(env, n) ? env[n] : ''));
}
function launchFromConfig(config, paneEnv, expandIt) {
  const srv = config.mcpServers[SERVER_NAME];
  const env = { PATH: process.env.PATH || '' };
  for (const [k, v] of Object.entries(srv.env)) env[k] = expandIt ? expand(v, paneEnv) : v;
  // The test runs the shim with this Node; the config's command is checked separately.
  const transport = new StdioClientTransport({ command: process.execPath, args: srv.args, env, stderr: 'pipe' });
  let stderr = '';
  if (transport.stderr) transport.stderr.on('data', (c) => { stderr += c; });
  const client = new Client({ name: 'wiring-test', version: '1' });
  let closed = false;
  transport.onclose = () => { closed = true; };
  return { client, transport, stderr: () => stderr, closed: () => closed };
}
function fakeCore() {
  return { async handle(caller, name) { return { refusal: { code: 'not_built', message: contracts.REFUSAL_CODES.not_built, caller, name } }; } };
}

async function main() {
  process.stdout.write('The --mcp-config\n');
  const pipeName = process.platform === 'win32' ? '\\\\.\\pipe\\mako-dispatch-0123456789abcdef' : path.join(dir, 'mako-dispatch-0123456789abcdef.sock');
  const cfg = wiring.composerMcpConfig({ nodePath: NODE, shimPath: SHIM, pipeName, platform: PLATFORM });
  const names = Object.keys(cfg.mcpServers);
  const srv = cfg.mcpServers[SERVER_NAME];
  assert(names.length === 1 && names[0] === SERVER_NAME, 'the dispatch shim is the config\'s only server, named mako-dispatch');
  assert(srv.type === 'stdio' && srv.command === NODE && JSON.stringify(srv.args) === JSON.stringify([SHIM]), 'it starts the shim from Node\'s full path over stdio');
  assert(JSON.stringify(srv.env) === JSON.stringify({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: '${MAKO_DISPATCH_PANE_REF}' }),
    'its env names the pipe and takes the token only from the pane\'s MAKO_DISPATCH_PANE_REF');
  assert(!/[0-9a-f]{64}/.test(JSON.stringify(cfg)), 'the config holds no token');
  assert(throws(() => wiring.composerMcpConfig({ nodePath: 'node', shimPath: SHIM, pipeName, platform: PLATFORM })), 'a bare "node" is refused');
  assert(throws(() => wiring.composerMcpConfig({ nodePath: NODE, shimPath: 'dispatch-shim.js', pipeName, platform: PLATFORM })), 'a relative shim path is refused');
  assert(throws(() => wiring.composerMcpConfig({ nodePath: NODE, shimPath: path.join(__dirname, 'stand-in-server.js'), pipeName, platform: PLATFORM })), 'another script than the shim is refused');
  assert(throws(() => wiring.composerMcpConfig({ nodePath: NODE, shimPath: SHIM, pipeName: '127.0.0.1:4000', platform: PLATFORM })), 'a host and port is refused as the pipe');
  assert(throws(() => wiring.composerMcpConfig({ nodePath: NODE, shimPath: SHIM + '\0', pipeName, platform: PLATFORM })), 'a NUL in the shim path is refused');

  process.stdout.write('The pane environment\n');
  assert(JSON.stringify(wiring.DISPATCH_ENV_NAMES) === JSON.stringify(ptyEnv.COMPOSER_DISPATCH_ENV_KEYS), 'pty-env reserves exactly the names composer-wiring uses');
  const tok = 'ab'.repeat(32);
  const ambient = { PATH: 'x', MAKO_DISPATCH_TOKEN: 'cd'.repeat(32), mako_dispatch_pane_ref: 'ef'.repeat(32), Mako_Dispatch_Pipe: '\\\\.\\pipe\\mako-dispatch-ffffffffffffffff' };
  const composer = ptyEnv.buildPtyEnv({ baseEnv: ambient, composerDispatch: { MAKO_DISPATCH_PANE_REF: tok } });
  assert(composer.MAKO_DISPATCH_PANE_REF === tok, 'the Composer pane gets its own token as MAKO_DISPATCH_PANE_REF');
  const keys = Object.keys(composer).map((k) => k.toUpperCase());
  assert(keys.filter((k) => k.startsWith('MAKO_DISPATCH_')).join() === 'MAKO_DISPATCH_PANE_REF', 'no ambient spelling of a dispatch name survives in the Composer pane');
  const other = ptyEnv.buildPtyEnv({ baseEnv: ambient });
  assert(!Object.keys(other).some((k) => k.toUpperCase().startsWith('MAKO_DISPATCH_')), 'every other pane has no dispatch name at all, ambient or issued');
  for (const [label, opts] of [['a fenced role', { fencedRole: true }], ['Video Scout', { videoScout: true }]]) {
    const env = ptyEnv.buildPtyEnv({ baseEnv: ambient, composerDispatch: { MAKO_DISPATCH_PANE_REF: tok }, ...opts });
    assert(!Object.keys(env).some((k) => k.toUpperCase().startsWith('MAKO_DISPATCH_')), `${label} is never given a dispatch token`);
  }
  for (const bad of ['', 'AB'.repeat(32), 'ab'.repeat(31), 7, null]) {
    const env = ptyEnv.buildPtyEnv({ baseEnv: {}, composerDispatch: { MAKO_DISPATCH_PANE_REF: bad } });
    assert(!('MAKO_DISPATCH_PANE_REF' in env), `a value that isn't a token (${JSON.stringify(bad)}) is not emitted`);
  }

  process.stdout.write('The listener and the pane token, end to end\n');
  assert(throws(() => wiring.createComposerWiring({ serve: () => null, log: () => {} })), 'no wiring without net');
  assert(throws(() => wiring.createComposerWiring({ net, log: () => {} })), 'no wiring without serve');
  assert(throws(() => wiring.createComposerWiring({ net, serve: () => null })), 'no wiring without a log');
  const logs = [];
  const served = [];
  const w = wiring.createComposerWiring({
    net, platform: PLATFORM, socketDir: dir, log: (l) => logs.push(l),
    serve: (identity) => { served.push(identity); return createDispatchMcpServer(fakeCore(), identity); },
  });
  const early = w.openPane('composer-1');
  assert(early.ok === false && early.reason === 'dispatch_not_listening', 'no token is minted before the listener runs');
  const [s1, s2] = await Promise.all([w.start(), w.start()]);
  assert(s1.ok && s2.ok && s1.pipeName === w.pipeName, 'the listener starts once, also when asked twice');
  assert(/mako-dispatch-[0-9a-f]{32}/.test(w.pipeName), 'the pipe name is a fresh random dispatch pipe');
  assert(w.openPane('Not An Id!').ok === false, 'a malformed pane id gets no token');
  const p1 = w.openPane('composer-1');
  assert(p1.ok === true && Object.keys(p1.env).join() === 'MAKO_DISPATCH_PANE_REF' && wiring.TOKEN_RE.test(p1.env.MAKO_DISPATCH_PANE_REF),
    'a pane gets one 64-hex token, for its own environment only');
  const config = w.mcpConfig({ nodePath: NODE, shimPath: SHIM });
  assert(config.mcpServers[SERVER_NAME].env.MAKO_DISPATCH_PIPE === w.pipeName, 'the pane\'s config names this listener\'s pipe');

  const a = launchFromConfig(config, p1.env, true);
  let b = null;
  try {
    await withTimeout(a.client.connect(a.transport), 8000, 'connect');
    assert(a.client.getServerVersion().name === SERVER_NAME, 'the shim, started as the config says, reaches the dispatch server');
    const listed = await a.client.listTools();
    assert(JSON.stringify(listed.tools.map((t) => t.name)) === JSON.stringify(contracts.TOOL_NAMES), 'the pane sees exactly the eight dispatch tools');
    assert(served.length === 1 && served[0].caller_id === 'composer-1' && served[0].role === 'composer', 'the server answers as the Composer pane the token names');

    process.stdout.write('A config the expansion did not fill\n');
    const literal = launchFromConfig(config, p1.env, false);
    let refused = false;
    try { await withTimeout(literal.client.connect(literal.transport), 8000, 'literal connect'); } catch { refused = true; }
    await wait(200);
    assert(refused && /MAKO_DISPATCH_TOKEN is missing or malformed/.test(literal.stderr()), 'an unexpanded ${...} is refused by the shim with its reason, never connected');
    try { await literal.client.close(); } catch { /* already gone */ }

    process.stdout.write('Restart and close\n');
    const p2 = w.openPane('composer-1');
    assert(p2.ok && p2.env.MAKO_DISPATCH_PANE_REF !== p1.env.MAKO_DISPATCH_PANE_REF, 'a restarted pane gets a new token');
    for (let i = 0; i < 40 && !a.closed(); i++) await wait(50);
    assert(a.closed(), 'the old token\'s live connection ends when the pane restarts');
    const stale = launchFromConfig(config, p1.env, true);
    let staleRefused = false;
    try { await withTimeout(stale.client.connect(stale.transport), 8000, 'stale connect'); await stale.client.listTools(); } catch { staleRefused = true; }
    assert(staleRefused, 'the old token is refused after the restart');
    try { await stale.client.close(); } catch { /* gone */ }
    b = launchFromConfig(config, p2.env, true);
    await withTimeout(b.client.connect(b.transport), 8000, 'connect new');
    assert((await b.client.listTools()).tools.length === contracts.TOOL_NAMES.length, 'the new token connects');
    assert(w.closePane('composer-1') === true, 'closing the pane revokes its token');
    for (let i = 0; i < 40 && !b.closed(); i++) await wait(50);
    assert(b.closed(), 'closing the pane ends its live connection');
    assert(w.closePane('composer-1') === false, 'a pane closed twice is told apart');

    const st = w.status();
    const tokensSeen = [p1.env.MAKO_DISPATCH_PANE_REF, p2.env.MAKO_DISPATCH_PANE_REF];
    assert(st.state === 'listening' && st.panes === 0 && st.pipeName === w.pipeName, 'status says it is listening, with no pane open');
    assert(!tokensSeen.some((t) => JSON.stringify(st).includes(t) || logs.some((l) => l.includes(t))), 'no token is in the status or the log');
    assert(logs.some((l) => /connection refused: unknown token/.test(l)), 'the refused stale token is in the log, by reason only');
  } finally {
    for (const c of [a, b]) { if (c) { try { await c.client.close(); } catch { /* gone */ } } }
  }
  await w.stop();
  const afterStop = w.openPane('composer-1');
  assert(afterStop.ok === false && afterStop.reason === 'dispatch_not_listening' && w.status().state === 'stopped', 'after stop no pane gets a token');

  process.stdout.write('A listener that can\'t open\n');
  const failLogs = [];
  const brokenNet = {
    createServer() {
      const s = new EventEmitter();
      s.listen = () => { setImmediate(() => s.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' }))); };
      s.close = (cb) => { if (cb) cb(); };
      return s;
    },
  };
  const broken = wiring.createComposerWiring({ net: brokenNet, platform: PLATFORM, socketDir: dir, log: (l) => failLogs.push(l), serve: () => null });
  const bs = await broken.start();
  assert(bs.ok === false && bs.reason === 'dispatch_not_listening' && /EADDRINUSE/.test(bs.detail), 'a pipe that can\'t be opened is refused with its code');
  assert(broken.status().state === 'failed' && failLogs.some((l) => /dispatch listener failed: .*EADDRINUSE/.test(l)), 'the failure is in the status and the app\'s log');
  const bp = broken.openPane('composer-1');
  assert(bp.ok === false && bp.reason === 'dispatch_not_listening' && /EADDRINUSE/.test(bp.detail), 'the Composer pane gets no token, with the reason, while the listener is down');

  process.stdout.write('Source checks\n');
  const src = fs.readFileSync(path.join(__dirname, 'composer-wiring.js'), 'utf8');
  assert(!/child_process|\.kill\(|process\.kill|taskkill/.test(src), 'composer-wiring.js starts and kills no process');
  assert(!/require\(\s*['"](?:node:)?net['"]\s*\)/.test(src), 'composer-wiring.js loads no network module (net is injected)');
  assert(!/writeFile|appendFile|createWriteStream/.test(src), 'composer-wiring.js writes no file');

  fs.rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`\ncomposer-wiring: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { process.stderr.write(`composer-wiring test crashed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
