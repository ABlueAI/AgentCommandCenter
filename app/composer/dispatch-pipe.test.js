'use strict';
// Run: node app/composer/dispatch-pipe.test.js
//
// S77: the dispatch server end to end, model-free. A real listener (dispatch-pipe.js) on a Unix
// socket here (a named pipe on Windows; never a TCP port), the real shim (dispatch-shim.js) as a
// child process, and the MCP SDK's own client on the shim's stdio: what Claude Code will see. The
// caller's identity comes from the shim's token only: a wrong, missing or second token gets no
// server; two Composers with their own tokens see only their own panes. The listener and the shim
// open no TCP port.

const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const contracts = require('./contracts');
const { buildPipeName, isPipeName, createDispatchPipe, MAX_UNAUTHENTICATED, MAX_CONNECTS_PER_SECOND, MAX_MESSAGES_PER_SECOND, createRateWindow } = require('./dispatch-pipe');
const { createTokenRegistry, createDispatchMcpServer, SERVER_NAME } = require('./dispatch-server');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms); })])
    .finally(() => clearTimeout(timer));
}

const SHIM = path.join(__dirname, 'dispatch-shim.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pipe-'));

// A core stand-in that answers read_status for its own caller's one pane and names the caller,
// so the test can see whose server answered. The real core's checks are dispatch-server.test.js's.
function fakeCore() {
  const calls = [];
  return {
    calls,
    async handle(caller, name, args) {
      calls.push([caller, name, args]);
      if (name === 'read_receipt' && args.pane_id === `pane-of-${caller}`) {
        // S97: read_receipt answers only Mako's facts and a reference to the held words (the
        // core-level test that planted words never reach this answer is trust-dispatch.test.js).
        return { ok: { pane_id: args.pane_id, receipt_state: 'ok',
          facts: { receipt_state: 'ok', outcome: 'done', files_changed: 1, tests_pass: 1, tests_fail: 0, tests_not_run: 0, open_questions: 1, claims: 1, claim_check: 'not_wired', claim_mismatches: 0 },
          words: { type: 'variable_reference', variable_id: 'var_0123456789abcdef', security_label: { integrity: 'untrusted', confidentiality: 'public', metadata: { source: 'receipt' } }, source: 'receipt' } } };
      }
      if (name !== 'read_status') return { refusal: { code: 'not_built', message: contracts.REFUSAL_CODES.not_built } };
      if (args.pane_id !== `pane-of-${caller}`) return { refusal: { code: 'unknown_pane', message: contracts.REFUSAL_CODES.unknown_pane } };
      return { ok: { pane_id: args.pane_id, state: 'working', since: '2026-12-08T08:00:00Z', model: 'opus-5.5', effort: 'high', tier: 1 } };
    },
  };
}

function shimClient(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SHIM], env: { PATH: process.env.PATH || '', ...env }, stderr: 'pipe' });
  let stderr = '';
  if (transport.stderr) transport.stderr.on('data', (c) => { stderr += c; });
  const client = new Client({ name: 'pipe-test', version: '1' });
  return { client, transport, stderr: () => stderr };
}

function rawConnect(pipeName, firstLine) {
  return new Promise((resolve) => {
    const s = net.connect(pipeName);
    let got = '';
    s.on('connect', () => { if (firstLine !== null) s.write(firstLine); });
    s.on('data', (c) => { got += c; });
    s.on('close', () => resolve({ closed: true, got }));
    s.on('error', () => {});
    setTimeout(() => { s.destroy(); resolve({ closed: false, got }); }, 1500);
  });
}

async function main() {
  process.stdout.write('Pipe names\n');
  const suffix = crypto.randomBytes(8).toString('hex');
  assert(buildPipeName(suffix, { platform: 'win32' }) === `\\\\.\\pipe\\mako-dispatch-${suffix}`, 'on Windows it is a named pipe');
  const sockName = buildPipeName(suffix, { platform: 'linux', socketDir: dir });
  assert(isPipeName(sockName) && sockName.endsWith('.sock'), 'elsewhere it is a Unix socket file');
  // The test listens on what this platform uses: a named pipe on Windows (CI), a socket file here.
  const pipeName = process.platform === 'win32' ? buildPipeName(suffix, { platform: 'win32' }) : sockName;
  let threw = null;
  try { buildPipeName('127.0.0.1:80', { platform: 'win32' }); } catch (e) { threw = e; }
  assert(threw !== null, 'a suffix that is not hex is refused');
  assert(!isPipeName('127.0.0.1:4000') && !isPipeName('4000') && !isPipeName('\\\\.\\pipe\\other'), 'a host, a port or another pipe is not a dispatch pipe');
  threw = null;
  try { createDispatchPipe({ net, pipeName: 4000, tokens: createTokenRegistry(), serve: () => null }); } catch (e) { threw = e; }
  assert(threw !== null, 'the listener refuses anything but a dispatch pipe name (no port)');

  process.stdout.write('Source checks\n');
  for (const f of ['dispatch-pipe.js', 'dispatch-shim.js', 'dispatch-server.js', 'send-path.js', 'dispatch-policy.js']) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    assert(!/child_process|\.kill\(|process\.kill|taskkill/.test(src), `${f} starts and kills no process`);
    assert(!/\.listen\(\s*\d|createServer\([^)]*\)\.listen\(\s*\d|listen\(\s*\{\s*port/.test(src), `${f} listens on no port`);
  }

  const core = fakeCore();
  let pipe = null;
  const tokens = createTokenRegistry({ onRevoke: (id) => pipe && pipe.dropCaller(id) });
  const logs = [];
  pipe = createDispatchPipe({ net, pipeName, tokens, serve: (id) => createDispatchMcpServer(core, id), log: (l) => logs.push(l), handshakeMs: 500 });
  const started = await pipe.start();
  assert(started.ok === true, 'the listener starts');
  const tA = tokens.mint({ caller_id: 'composer-a' });
  const tB = tokens.mint({ caller_id: 'composer-b' });

  try {
    process.stdout.write('Through the shim with the SDK client\n');
    const a = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tA });
    await withTimeout(a.client.connect(a.transport), 8000, 'connect A');
    assert(a.client.getServerVersion().name === SERVER_NAME, 'the client reaches the real dispatch server');
    const listed = await a.client.listTools();
    assert(JSON.stringify(listed.tools.map((t) => t.name)) === JSON.stringify(contracts.TOOL_NAMES), 'it lists exactly the eight dispatch tools');
    const own = await a.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-a' } });
    assert(!own.isError && own.structuredContent.state === 'working', 'Composer A reads its own pane');
    // S94 and S97: what Claude Code gets from read_receipt, through the real SDK on both ends. Since
    // S97 the answer holds no worker words at all, only Mako's facts and a held-words reference, so
    // the text answer is Mako's own line and facts with no untrusted block (resultText would still
    // mark worker text if it ever came back: spotlight-sites.test.js), and the SDK client accepts
    // structuredContent against read_receipt's output schema.
    const receipt = await a.client.callTool({ name: 'read_receipt', arguments: { pane_id: 'pane-of-composer-a' } });
    const rText = receipt.content && receipt.content[0] && receipt.content[0].text;
    assert(!receipt.isError && typeof rText === 'string' && rText.startsWith('read_receipt for pane pane-of-composer-a: receipt_state ok.')
      && !rText.includes('BEGIN-UNTRUSTED'),
      '[T21] read_receipt\'s text answer reaches the client as Mako\'s facts only, with no worker words');
    assert(receipt.structuredContent.facts.outcome === 'done' && receipt.structuredContent.words.variable_id === 'var_0123456789abcdef'
      && !('receipt' in receipt.structuredContent) && contracts.TOOLS.read_receipt.output.safeParse(receipt.structuredContent).success,
      '[T21] read_receipt\'s structuredContent reaches the client as facts and a held-words reference that fit its schema');
    const other = await a.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-b' } });
    const ref = contracts.refusalFromResult(other);
    assert(ref && ref.code === 'unknown_pane', 'Composer A can\'t read Composer B\'s pane');
    const forged = await a.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-b', caller_id: 'composer-b' } });
    assert(forged.isError === true && contracts.refusalFromResult(forged) === null, 'a forged caller argument is refused by the schema before any handler runs');
    assert(core.calls.every(([caller]) => caller === 'composer-a'), 'every call so far ran as the token\'s caller');
    assert(!core.calls.some(([, , args]) => args && 'caller_id' in args), 'no handler ever saw a caller argument');

    process.stdout.write('Tokens\n');
    const dup = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tA });
    let dupFailed = false;
    try { await withTimeout(dup.client.connect(dup.transport), 4000, 'connect dup'); } catch { dupFailed = true; }
    assert(dupFailed && logs.some((l) => /already has a live connection/.test(l)), 'a second live connection with the same caller\'s token gets no server, and the log says why');
    await dup.transport.close().catch(() => {});

    const bad = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: crypto.randomBytes(32).toString('hex') });
    let badFailed = false;
    try { await withTimeout(bad.client.connect(bad.transport), 4000, 'connect bad'); } catch { badFailed = true; }
    assert(badFailed && logs.some((l) => /unknown token/.test(l)), 'an unknown token gets no server, and the log says why');
    await bad.transport.close().catch(() => {});

    const none = shimClient({ MAKO_DISPATCH_PIPE: pipeName });
    let noneFailed = false;
    try { await withTimeout(none.client.connect(none.transport), 4000, 'connect none'); } catch { noneFailed = true; }
    assert(noneFailed && /MAKO_DISPATCH_TOKEN/.test(none.stderr()), 'a shim with no token exits and says why');
    await none.transport.close().catch(() => {});

    const port = shimClient({ MAKO_DISPATCH_PIPE: '127.0.0.1:4000', MAKO_DISPATCH_TOKEN: tB });
    let portFailed = false;
    try { await withTimeout(port.client.connect(port.transport), 4000, 'connect port'); } catch { portFailed = true; }
    assert(portFailed && /MAKO_DISPATCH_PIPE/.test(port.stderr()), 'a shim pointed at a host and port refuses to connect');
    await port.transport.close().catch(() => {});

    const r1 = await rawConnect(pipeName, '{"token":"' + 'ab'.repeat(32) + '"}\n');
    assert(r1.closed && r1.got === '', 'a raw connection with a made-up token is closed with no answer');
    const r2 = await rawConnect(pipeName, JSON.stringify({ token: tB, caller_id: 'composer-a' }) + '\n');
    assert(r2.closed && r2.got === '', 'a handshake carrying anything beside the token is closed');
    const r3 = await rawConnect(pipeName, null);
    assert(r3.closed && r3.got === '', 'a connection that sends no handshake is closed after the timeout');
    const r4 = await rawConnect(pipeName, 'x'.repeat(400));
    assert(r4.closed && r4.got === '', 'an over-long handshake is closed');

    process.stdout.write('Two Composers\n');
    const b = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tB });
    await withTimeout(b.client.connect(b.transport), 8000, 'connect B');
    const bOwn = await b.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-b' } });
    assert(!bOwn.isError && bOwn.structuredContent.pane_id === 'pane-of-composer-b', 'Composer B reads its own pane through its own token');
    assert(core.calls.some(([caller]) => caller === 'composer-b'), 'B\'s calls run as B');
    await b.client.close();
    await a.client.close();
    await new Promise((r) => setTimeout(r, 200));

    process.stdout.write('Reconnect, caps and size\n');
    const a2 = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tA });
    await withTimeout(a2.client.connect(a2.transport), 8000, 'reconnect A');
    assert(!(await a2.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-a' } })).isError, 'a Composer whose connection closed can connect again with its token (a pane restart)');

    // silent connections fill only the handshake slots, never the authenticated caller's
    const silent = [];
    for (let i = 0; i < MAX_UNAUTHENTICATED + 1; i++) silent.push(net.connect(pipeName));
    await new Promise((r) => setTimeout(r, 150));
    assert(logs.some((l) => /waiting for a handshake/.test(l)), `a connection past ${MAX_UNAUTHENTICATED} silent ones is refused`);
    assert(!(await a2.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-a' } })).isError, 'the connected Composer keeps working while silent connections sit there');
    for (const sk of silent) sk.destroy();

    const big = await new Promise((resolve) => {
      const sk = net.connect(pipeName);
      sk.on('connect', () => { sk.write(JSON.stringify({ token: tB }) + '\n'); sk.write('x'.repeat(1024 * 1024 + 10)); });
      sk.on('close', () => resolve(true));
      sk.on('error', () => {});
      setTimeout(() => { sk.destroy(); resolve(false); }, 3000);
    });
    assert(big, 'an MCP message over 1 MiB after the handshake closes the connection');
    await new Promise((r) => setTimeout(r, 150));

    process.stdout.write('Rate limits\n');
    {
      let t = 0;
      const allow = createRateWindow(3, () => t);
      const first = [allow(), allow(), allow(), allow()];
      t = 999;
      const sameSecond = allow();
      t = 1000;
      const nextSecond = allow();
      assert(first.join() === 'true,true,true,false' && sameSecond === false && nextSecond === true,
        'the rate window allows its max in one second, refuses the rest and opens again the next second');
    }
    const flooded = await new Promise((resolve) => {
      const sk = net.connect(pipeName);
      sk.on('connect', () => {
        sk.write(JSON.stringify({ token: tB }) + '\n');
        const note = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n';
        sk.write(note.repeat(MAX_MESSAGES_PER_SECOND + 10));
      });
      sk.on('close', () => resolve(true));
      sk.on('error', () => {});
      setTimeout(() => { sk.destroy(); resolve(false); }, 3000);
    });
    assert(flooded, `a caller sending more than ${MAX_MESSAGES_PER_SECOND} messages a second is cut off`);
    assert(logs.some((l) => /connection of composer-b closed: more than \d+ messages a second/.test(l)), 'the message flood is logged with the caller, not the token');
    await new Promise((r) => setTimeout(r, 1100));
    const burst = [];
    for (let i = 0; i < MAX_CONNECTS_PER_SECOND + 5; i++) { const sk = net.connect(pipeName); sk.on('error', () => {}); burst.push(sk); }
    await new Promise((r) => setTimeout(r, 200));
    assert(logs.some((l) => /refused: more than \d+ connections a second/.test(l)), `a connection past ${MAX_CONNECTS_PER_SECOND} in one second is refused`);
    for (const sk of burst) sk.destroy();
    await new Promise((r) => setTimeout(r, 1100));

    process.stdout.write('A revoked token\n');
    const closed = new Promise((r) => a2.transport.onclose = r);
    tokens.revoke(tA);
    const gotClosed = await withTimeout(closed.then(() => true), 4000, 'revoke closes').catch(() => false);
    assert(gotClosed, 'revoking a token ends its live connection at once');
    const late = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tA });
    let lateFailed = false;
    try { await withTimeout(late.client.connect(late.transport), 4000, 'connect revoked'); } catch { lateFailed = true; }
    assert(lateFailed, 'a revoked token gets no server');
    await late.transport.close().catch(() => {});
    assert(!logs.some((l) => l.includes(tA) || l.includes(tB)), 'no token is ever logged');

    process.stdout.write('Stop with a live connection\n');
    const b2 = shimClient({ MAKO_DISPATCH_PIPE: pipeName, MAKO_DISPATCH_TOKEN: tB });
    await withTimeout(b2.client.connect(b2.transport), 8000, 'connect B2');
    await withTimeout(pipe.stop(), 3000, 'stop with a live connection');
    await new Promise((r) => setTimeout(r, 100));
    assert(pipe.counters().live === 0 && pipe.counters().unauthenticated === 0, 'stop() ended the live connection instead of hanging on it, and every slot is released');
    await b2.transport.close().catch(() => {});
    let threw = null;
    try { createDispatchPipe({ net, pipeName, tokens, serve: () => null }); } catch (e) { threw = e; }
    assert(threw && /log is required/.test(threw.message), 'a listener with no log fails at creation');
  } finally {
    await pipe.stop();
  }

  // S80 part 2b (Codex's P2 on f527ac2): the write route's per-write hooks may overlap within one
  // lane, so its pipe lets one caller hold a few connections; the Composer's pipe keeps one.
  process.stdout.write('A few connections per caller (maxPerCaller)\n');
  for (const bad of [0, 9, 1.5, '2']) {
    let t = null;
    try { createDispatchPipe({ net, pipeName, tokens: createTokenRegistry(), serve: () => null, log: () => {}, maxPerCaller: bad }); } catch (e) { t = e; }
    assert(t && /maxPerCaller/.test(t.message), `maxPerCaller ${JSON.stringify(bad)} is refused at creation`);
  }
  const suffix2 = crypto.randomBytes(8).toString('hex');
  const pipeName2 = process.platform === 'win32' ? buildPipeName(suffix2, { platform: 'win32' }) : buildPipeName(suffix2, { platform: 'linux', socketDir: dir });
  const core2 = fakeCore();
  let pipe2 = null;
  const tokens2 = createTokenRegistry({ onRevoke: (id) => pipe2 && pipe2.dropCaller(id) });
  const logs2 = [];
  pipe2 = createDispatchPipe({ net, pipeName: pipeName2, tokens: tokens2, serve: (id) => createDispatchMcpServer(core2, id), log: (l) => logs2.push(l), handshakeMs: 500, maxPerCaller: 2 });
  assert((await pipe2.start()).ok === true, 'a listener with maxPerCaller 2 starts');
  const tC = tokens2.mint({ caller_id: 'composer-a' });
  const opened = [];
  try {
    const c1 = shimClient({ MAKO_DISPATCH_PIPE: pipeName2, MAKO_DISPATCH_TOKEN: tC });
    const c2 = shimClient({ MAKO_DISPATCH_PIPE: pipeName2, MAKO_DISPATCH_TOKEN: tC });
    opened.push(c1, c2);
    await withTimeout(Promise.all([c1.client.connect(c1.transport), c2.client.connect(c2.transport)]), 8000, 'connect two of one caller');
    const both = await Promise.all([c1, c2].map((c) => c.client.callTool({ name: 'read_status', arguments: { pane_id: 'pane-of-composer-a' } })));
    assert(both.every((r) => !r.isError && r.structuredContent.state === 'working'), 'two live connections of one caller are both served at once');
    const c3 = shimClient({ MAKO_DISPATCH_PIPE: pipeName2, MAKO_DISPATCH_TOKEN: tC });
    opened.push(c3);
    let c3Failed = false;
    try { await withTimeout(c3.client.connect(c3.transport), 4000, 'connect a third'); } catch { c3Failed = true; }
    assert(c3Failed && logs2.some((l) => /already has 2 live connections/.test(l)), 'a third live connection of that caller gets no server, and the log says why');
    const ended = [c1, c2].map((c) => new Promise((r) => { c.transport.onclose = () => r(true); }));
    tokens2.revoke(tC);
    const allEnded = await withTimeout(Promise.all(ended).then(() => true), 4000, 'revoke ends both').catch(() => false);
    assert(allEnded, 'revoking the caller\'s token ends every one of its live connections');
    await new Promise((r) => setTimeout(r, 100));
    assert(pipe2.counters().live === 0, 'every slot is released once they end');
  } finally {
    for (const c of opened) await c.transport.close().catch(() => {});
    await pipe2.stop();
  }

  process.stdout.write(`\ncomposer-dispatch-pipe: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
  process.exit(0);
}

main().catch((e) => { process.stderr.write(`${e.stack}\n`); process.exit(1); });
