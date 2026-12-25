'use strict';
// Run: node app/composer/write-wiring.test.js
//
// S80 part 2b, step 3c (first piece): the write route's own listener and its per-pane tokens. A real
// listener (a named pipe on Windows CI, a Unix socket elsewhere) and the real hook file, run with the
// two variables openPane gives, as Claude Code runs a PreToolUse hook. The token is in no log or
// status; closing or reopening a pane ends the old token; a listener that can't open refuses every
// pane with its reason.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const ww = require('./write-wiring');
const wh = require('./write-hook');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

const PLATFORM = process.platform === 'win32' ? 'win32' : 'linux';

function makeWiring(onWorkerWrite, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-ww-'));
  const logs = [];
  const w = ww.createWriteWiring({ net, onWorkerWrite, log: (l) => logs.push(l), platform: PLATFORM, socketDir: dir, ...(extra || {}) });
  return { w, logs, cleanup: async () => { await w.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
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
const payload = (file) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });

test('the env names are the hook\'s own two', () => {
  assert.deepEqual([...ww.WRITE_ENV_NAMES], [wh.PIPE_ENV, wh.REF_ENV]);
  assert.ok(!ww.WRITE_ENV_NAMES.some((n) => /TOKEN|KEY|SECRET/.test(n)), 'no name the subprocess scrub would remove');
});

test('each dependency is required', () => {
  const ok = { net, onWorkerWrite: async () => ({ allowed: true }), log: () => {}, platform: PLATFORM, socketDir: os.tmpdir() };
  for (const name of ['net', 'onWorkerWrite', 'log']) {
    assert.throws(() => ww.createWriteWiring({ ...ok, [name]: undefined }), new RegExp(name));
  }
});

test('before start, and after stop, a pane gets no token', async () => {
  const r = makeWiring(async () => ({ allowed: true }));
  try {
    const early = r.w.openPane('pty7');
    assert.equal(early.ok, false);
    assert.equal(early.reason, 'write_route_not_listening');
    assert.equal(r.w.openPane('').reason, 'bad_pane_id');
    const started = await r.w.start();
    assert.equal(started.ok, true);
    assert.equal(started.pipeName, r.w.pipeName);
    const again = await r.w.start();
    assert.equal(again.ok, true, 'a second start answers the same listener');
    const opened = r.w.openPane('pty7');
    assert.equal(opened.ok, true);
    await r.w.stop();
    assert.equal(r.w.status().state, 'stopped');
    assert.equal(r.w.status().panes, 0, 'stop revokes every pane\'s token');
    assert.equal(r.w.openPane('pty7').reason, 'write_route_not_listening');
  } finally { await r.cleanup(); }
});

test('end to end: the real hook with the env openPane gives; close and reopen end the old token', async () => {
  const asked = [];
  const r = makeWiring(async (pane, file) => {
    asked.push([pane, file]);
    return file === 'src/ok.js' ? { allowed: true } : { allowed: false, code: 'write_outside_lane', reason: `${file} is not one of lane L1's declared files` };
  });
  try {
    assert.equal((await r.w.start()).ok, true);
    const opened = r.w.openPane('pty7');
    assert.equal(opened.ok, true);
    assert.deepEqual(Object.keys(opened.env).sort(), [wh.PIPE_ENV, wh.REF_ENV].sort());
    assert.equal(opened.env[wh.PIPE_ENV], r.w.pipeName);
    assert.match(opened.env[wh.REF_ENV], /^[0-9a-f]{64}$/);
    const token = opened.env[wh.REF_ENV];

    assert.deepEqual(await runHook(payload('src/ok.js'), opened.env), { code: 0, out: '', err: '' });
    const no = await runHook(payload('src/other.js'), opened.env);
    assert.equal(no.code, 2);
    assert.match(no.err, /\[write_outside_lane\]/);
    assert.deepEqual(asked, [['pty7', 'src/ok.js'], ['pty7', 'src/other.js']]);

    // Reopened (the pane restarted): the old token is refused, the new one works.
    const reopened = r.w.openPane('pty7');
    assert.notEqual(reopened.env[wh.REF_ENV], token);
    const old = await runHook(payload('src/ok.js'), opened.env);
    assert.equal(old.code, 2);
    assert.match(old.err, /\[write_route_closed\]/);
    assert.equal((await runHook(payload('src/ok.js'), reopened.env)).code, 0);

    // Closed (the pane ended): its token is refused without reaching the core.
    assert.equal(r.w.closePane('pty7'), true);
    assert.equal(r.w.closePane('pty7'), false, 'a second close is a no-op');
    const before = asked.length;
    const closed = await runHook(payload('src/ok.js'), reopened.env);
    assert.equal(closed.code, 2);
    assert.equal(asked.length, before, 'a closed pane\'s write never reaches the core');

    const st = JSON.stringify(r.w.status());
    assert.ok(!st.includes(token) && !st.includes(reopened.env[wh.REF_ENV]), 'the status holds no token');
    assert.ok(!r.logs.some((l) => l.includes(token) || l.includes(reopened.env[wh.REF_ENV])), 'no token is logged');
  } finally { await r.cleanup(); }
});

test('two overlapping write checks from one lane are both answered (Codex\'s P2 on f527ac2)', async () => {
  // The core holds each check until both are in flight, so the two hooks' connections overlap.
  const waiting = [];
  const r = makeWiring((pane, file) => new Promise((resolve) => {
    waiting.push(() => resolve({ allowed: true }));
    if (waiting.length === 2) for (const go of waiting) go();
  }));
  try {
    assert.equal((await r.w.start()).ok, true);
    const opened = r.w.openPane('pty7');
    assert.equal(opened.ok, true);
    const both = await Promise.all([runHook(payload('src/a.js'), opened.env), runHook(payload('src/b.js'), opened.env)]);
    assert.deepEqual(both, [{ code: 0, out: '', err: '' }, { code: 0, out: '', err: '' }]);
    assert.equal(waiting.length, 2, 'both checks reached the core while the other was open');
    assert.ok(!r.logs.some((l) => /already has/.test(l)), 'neither connection was refused');
    assert.equal(ww.WRITE_CHECKS_PER_LANE, 4);
  } finally { await r.cleanup(); }
});

test('a listener that can\'t open refuses every pane with its reason', async () => {
  const fakeNet = {
    createServer() {
      const s = new EventEmitter();
      s.listen = () => { setImmediate(() => s.emit('error', Object.assign(new Error('in use'), { code: 'EADDRINUSE' }))); return s; };
      s.close = (cb) => { if (cb) cb(); return s; };
      s.maxConnections = 0;
      return s;
    },
  };
  const logs = [];
  const w = ww.createWriteWiring({ net: fakeNet, onWorkerWrite: async () => ({ allowed: true }), log: (l) => logs.push(l), platform: PLATFORM, socketDir: os.tmpdir() });
  const res = await w.start();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'write_route_not_listening');
  assert.match(res.detail, /could not be opened/);
  assert.equal(w.status().state, 'failed');
  const p = w.openPane('pty7');
  assert.equal(p.ok, false);
  assert.match(p.detail, /could not be opened/);
  assert.ok(logs.some((l) => /write route's listener failed/.test(l)));
});

test('write-wiring.js opens no listener itself and loads no network module', () => {
  const src = fs.readFileSync(path.join(__dirname, 'write-wiring.js'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/createServer|\.listen\s*\(|require\(\s*['"](?:node:)?net['"]\s*\)/.test(src));
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
  }
  console.log(`write-wiring: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
