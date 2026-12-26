'use strict';

// S80 part 2b, step 3b (second piece): write-route.js, the app's answer to a lane worker's write
// check. Unit tests on a fake transport, then the whole route as it will run: the real named-pipe
// listener (dispatch-pipe.js) with its own token registry, and the real hook file (write-hook.js)
// started as Claude Code starts it, so the two sides are proven to speak the same protocol.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const wr = require('./write-route');
const wh = require('./write-hook');
const { createDispatchPipe, buildPipeName } = require('./dispatch-pipe');
const { createTokenRegistry } = require('./dispatch-server');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const tick = () => new Promise((r) => setImmediate(r));

function fakeTransport() {
  const t = { sent: [], closed: 0, started: 0 };
  t.start = async () => { t.started += 1; };
  t.send = async (m) => { t.sent.push(m); };
  t.close = async () => { t.closed += 1; };
  return t;
}
const WRITER = { caller_id: 'pty7', role: wr.WRITER_ROLE };
const call = (file, id = 1) => ({ jsonrpc: '2.0', id, method: wr.METHOD, params: { file } });

test('the method name is the hook\'s', () => {
  assert.equal(wr.METHOD, wh.METHOD);
});

test('serve refuses any token that is not a lane writer\'s', () => {
  const route = wr.createWriteRoute({ onWorkerWrite: async () => ({ allowed: true }), log: () => {} });
  for (const id of [null, {}, { caller_id: 'pty1', role: 'composer' }, { caller_id: 'pty1' }, { caller_id: 3, role: wr.WRITER_ROLE }]) {
    assert.throws(() => route.serve(id), /only a lane worker's write token/, JSON.stringify(id));
  }
  assert.throws(() => wr.createWriteRoute({ log: () => {} }), TypeError);
  assert.throws(() => wr.createWriteRoute({ onWorkerWrite: () => {} }), TypeError);
});

test('one call: the core is asked for this pane and path, its answer goes back, the connection closes', async () => {
  const asked = [];
  const route = wr.createWriteRoute({ onWorkerWrite: async (pane, file) => { asked.push([pane, file]); return { allowed: true }; }, log: () => {} });
  const t = fakeTransport();
  await route.serve(WRITER).connect(t);
  assert.equal(t.started, 1);
  t.onmessage(call('src/a.js'));
  await tick(); await tick();
  assert.deepEqual(asked, [['pty7', 'src/a.js']], 'the pane comes from the token, never from the call');
  assert.deepEqual(t.sent, [{ jsonrpc: '2.0', id: 1, result: { allowed: true } }]);
  assert.equal(t.closed, 1);
});

test('a refusal goes back as the core gave it (code and a plain reason), and is logged', async () => {
  const logs = [];
  const route = wr.createWriteRoute({
    onWorkerWrite: async () => ({ allowed: false, code: 'write_outside_lane', reason: 'x.js is not one of lane L1\'s declared files\n', problems: ['Esc not sent: x'] }),
    log: (l) => logs.push(l),
  });
  const t = fakeTransport();
  await route.serve(WRITER).connect(t);
  t.onmessage(call('x.js'));
  await tick(); await tick();
  assert.deepEqual(t.sent, [{ jsonrpc: '2.0', id: 1, result: { allowed: false, code: 'write_outside_lane', reason: 'x.js is not one of lane L1\'s declared files ' } }]);
  assert.ok(logs.some((l) => /pty7: write refused \(write_outside_lane\): x\.js/.test(l)));
});

test('a core that throws or answers oddly refuses the write, never allows it', async () => {
  for (const impl of [
    async () => { throw new Error('boom'); },
    () => { throw new Error('sync boom'); },
    async () => undefined,
    async () => ({ allowed: 'yes' }),
    async () => ({ allowed: false }),
    async () => ({ allowed: false, code: 'Not A Code', reason: 'r' }),
    async () => true,
  ]) {
    const route = wr.createWriteRoute({ onWorkerWrite: impl, log: () => {} });
    const t = fakeTransport();
    await route.serve(WRITER).connect(t);
    t.onmessage(call('a.js'));
    await tick(); await tick(); await tick();
    assert.equal(t.sent.length, 1, String(impl));
    assert.equal(t.sent[0].result.allowed, false, String(impl));
    assert.equal(t.sent[0].result.code, 'write_check_failed', String(impl));
    assert.equal(t.closed, 1);
  }
});

test('anything but the one call is refused: an error where there is an id, and the connection closed', async () => {
  const cases = [
    [{ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }, -32601],
    [{ jsonrpc: '2.0', id: 4, method: wr.METHOD, params: { file: 'a', pane: 'pty1' } }, -32602],
    [{ jsonrpc: '2.0', id: 4, method: wr.METHOD, params: { file: '' } }, -32602],
    [{ jsonrpc: '2.0', id: 4, method: wr.METHOD, params: { file: 'a\nb' } }, -32602],
    [{ jsonrpc: '2.0', id: 4, method: wr.METHOD, params: { file: 'a'.repeat(1001) } }, -32602],
    [{ jsonrpc: '2.0', id: 4, method: wr.METHOD }, -32602],
    [{ jsonrpc: '2.0', method: wr.METHOD, params: { file: 'a' } }, null], // a notification: no answer
    [{ jsonrpc: '2.0', id: 4, result: { allowed: true } }, null], // an answer, not a call
  ];
  for (const [msg, code] of cases) {
    let asked = 0;
    const route = wr.createWriteRoute({ onWorkerWrite: async () => { asked++; return { allowed: true }; }, log: () => {} });
    const t = fakeTransport();
    await route.serve(WRITER).connect(t);
    t.onmessage(msg);
    await tick(); await tick();
    assert.equal(asked, 0, JSON.stringify(msg));
    if (code) assert.deepEqual(t.sent.map((m) => [m.id, m.error && m.error.code]), [[4, code]], JSON.stringify(msg));
    else assert.equal(t.sent.length, 0, JSON.stringify(msg));
    assert.equal(t.closed, 1, JSON.stringify(msg));
  }
});

test('a second message on one connection closes it; a silent connection is closed after its time', async () => {
  let asked = 0;
  const route = wr.createWriteRoute({ onWorkerWrite: () => new Promise((r) => setTimeout(() => { asked++; r({ allowed: true }); }, 20)), log: () => {} });
  const t = fakeTransport();
  await route.serve(WRITER).connect(t);
  t.onmessage(call('a.js'));
  t.onmessage(call('b.js', 2));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(asked, 1, 'only the first call is checked');
  assert.ok(t.closed >= 1);
  const timers = [];
  const logs = [];
  const quiet = wr.createWriteRoute({ onWorkerWrite: async () => ({ allowed: true }), log: (l) => logs.push(l), setTimer: (fn, ms) => { timers.push([fn, ms]); return timers.length; }, clearTimer: () => {} });
  const q = fakeTransport();
  await quiet.serve(WRITER).connect(q);
  assert.equal(timers[0][1], wr.REQUEST_MS);
  assert.ok(wr.REQUEST_MS > wh.ANSWER_BUDGET_MS, 'the route waits longer than the hook does');
  timers[0][0]();
  assert.equal(q.closed, 1);
  assert.ok(logs.some((l) => /pty7 sent no write check in time/.test(l)));
});

// The whole route: a real pipe (a named pipe on Windows, a Unix socket in a temp folder elsewhere), the
// real token registry, and the real hook file run with the pane's two variables.
async function startRealRoute(onWorkerWrite) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-wr-'));
  const logs = [];
  let pipe = null;
  const tokens = createTokenRegistry({ onRevoke: (id) => { if (pipe) pipe.dropCaller(id); } });
  const route = wr.createWriteRoute({ onWorkerWrite, log: (l) => logs.push(l) });
  // What this platform uses, as dispatch-pipe.test.js does: a named pipe on Windows (CI refuses a
  // socket file there with EACCES), a socket file here. A fresh suffix per route, so no two collide.
  const suffix = require('node:crypto').randomBytes(16).toString('hex');
  const pipeName = process.platform === 'win32' ? buildPipeName(suffix, { platform: 'win32' }) : buildPipeName(suffix, { platform: 'linux', socketDir: dir });
  pipe = createDispatchPipe({ net, pipeName, tokens, serve: route.serve, log: (l) => logs.push(l) });
  const started = await pipe.start();
  assert.ok(started.ok, JSON.stringify(started));
  return { pipeName, tokens, logs, stop: async () => { await pipe.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function runHook(stdinText, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'write-hook.js')], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(stdinText);
  });
}
const payload = (tool, input) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input });

test('end to end: the real hook, the real listener and token registry, the core\'s answer', async () => {
  const asked = [];
  const r = await startRealRoute(async (pane, file) => {
    asked.push([pane, file]);
    return file === 'src/ok.js' ? { allowed: true } : { allowed: false, code: 'write_outside_lane', reason: `${file} is not one of lane L1's declared files` };
  });
  try {
    const token = r.tokens.mint({ caller_id: 'pty7', role: wr.WRITER_ROLE });
    const env = { [wh.PIPE_ENV]: r.pipeName, [wh.REF_ENV]: token };
    const ok = await runHook(payload('Write', { file_path: 'src/ok.js', content: 'new text' }), env);
    assert.deepEqual(ok, { code: 0, out: '', err: '' });
    const no = await runHook(payload('Edit', { file_path: 'src/other.js', old_string: 'a', new_string: 'b' }), env);
    assert.equal(no.code, 2);
    assert.equal(no.err, 'Mako blocked this write: src/other.js is not one of lane L1\'s declared files [write_outside_lane]\n');
    assert.deepEqual(asked, [['pty7', 'src/ok.js'], ['pty7', 'src/other.js']]);
    assert.ok(!r.logs.some((l) => l.includes(token)), 'the token is never logged');

    // A token the registry doesn't know, a Composer's token and a revoked token all block the write
    // without reaching the core.
    const before = asked.length;
    const stranger = await runHook(payload('Write', { file_path: 'src/ok.js' }), { ...env, [wh.REF_ENV]: 'cd'.repeat(32) });
    assert.equal(stranger.code, 2);
    assert.match(stranger.err, /\[write_route_closed\]/);
    const composerToken = r.tokens.mint({ caller_id: 'composer1', role: 'composer' });
    const composer = await runHook(payload('Write', { file_path: 'src/ok.js' }), { ...env, [wh.REF_ENV]: composerToken });
    assert.equal(composer.code, 2);
    assert.match(composer.err, /\[write_route_closed\]/);
    r.tokens.revokeCaller('pty7');
    const revoked = await runHook(payload('Write', { file_path: 'src/ok.js' }), env);
    assert.equal(revoked.code, 2);
    assert.equal(asked.length, before, 'none of the three reached the core');
    assert.ok(r.logs.some((l) => /unknown token/.test(l)));
    assert.ok(r.logs.some((l) => /no server for the caller: this pipe serves only a lane worker's write token/.test(l)));
  } finally { await r.stop(); }
});

test('end to end: the app stopped (no listener) blocks the write', async () => {
  const r = await startRealRoute(async () => ({ allowed: true }));
  const token = r.tokens.mint({ caller_id: 'pty7', role: wr.WRITER_ROLE });
  const env = { [wh.PIPE_ENV]: r.pipeName, [wh.REF_ENV]: token };
  await r.stop();
  const res = await runHook(payload('Write', { file_path: 'src/ok.js' }), env);
  assert.equal(res.code, 2);
  assert.match(res.err, /\[write_route_unreachable\]/);
});

test('end to end: a core slower than the hook\'s budget blocks the write', async () => {
  const r = await startRealRoute(() => new Promise((res) => setTimeout(() => res({ allowed: true }), wh.ANSWER_BUDGET_MS + 500)));
  try {
    const token = r.tokens.mint({ caller_id: 'pty7', role: wr.WRITER_ROLE });
    const res = await runHook(payload('Write', { file_path: 'src/ok.js' }), { [wh.PIPE_ENV]: r.pipeName, [wh.REF_ENV]: token });
    assert.equal(res.code, 2);
    assert.match(res.err, /\[write_route_timeout\]/);
  } finally { await r.stop(); }
});

test('write-route.js opens no listener itself and loads no network module', () => {
  const src = fs.readFileSync(path.join(__dirname, 'write-route.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/createServer|\.listen\s*\(|require\(\s*['"](?:node:)?net['"]\s*\)/.test(src));
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
  }
  console.log(`write-route: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
