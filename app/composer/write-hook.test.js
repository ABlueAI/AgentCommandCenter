'use strict';

// S80 part 2b, step 3b (first piece): write-hook.js, the lane worker's PreToolUse hook that asks the
// app before a file tool writes. It must allow only on the app's own "allowed" answer, and block
// (exit 2, one stderr line) on a refusal and on every case where no answer can be had.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const wh = require('./write-hook');

let passed = 0;
let failed = 0;
const queue = [];
function test(name, fn) { queue.push([name, fn]); }

const TOKEN = 'ab'.repeat(32);
const HOOK_FILE = path.join(__dirname, 'write-hook.js');
const payload = (tool, input, event = 'PreToolUse') => JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: input, session_id: 's', transcript_path: '/t/x.jsonl', cwd: '/w' });

// A real Unix socket in a temp folder, answering each connection with `answer(lines)` once it has
// the two request lines (or never, when answer returns undefined). Records what each caller sent.
function startRoute(answer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-write-test-'));
  const pipe = path.join(dir, `mako-write-${'0f'.repeat(8)}.sock`);
  const seen = [];
  const server = net.createServer((s) => {
    let buf = '';
    s.on('data', (c) => {
      buf += c.toString('utf8');
      const lines = buf.split('\n');
      if (lines.length < 3) return;
      const got = lines.slice(0, 2).map((l) => JSON.parse(l));
      seen.push(got);
      const a = answer(got);
      if (a === 'close') s.destroy();
      else if (typeof a === 'string') s.write(a);
    });
    s.on('error', () => {});
  });
  return new Promise((resolve) => server.listen(pipe, () => resolve({
    pipe, seen,
    stop: () => new Promise((r) => server.close(() => { fs.rmSync(dir, { recursive: true, force: true }); r(); })),
  })));
}

const envFor = (pipe, token = TOKEN) => ({ [wh.PIPE_ENV]: pipe, [wh.REF_ENV]: token });

// Runs the real hook file as Claude Code would: payload on stdin, the two variables in its env.
function runHook(stdinText, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK_FILE], { env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(stdinText);
  });
}

test('readWrite takes only the written path, per tool, and skips other tools', () => {
  assert.deepEqual(wh.readWrite(payload('Write', { file_path: 'src/a.js', content: 'x' })), { file: 'src/a.js' });
  assert.deepEqual(wh.readWrite(payload('Edit', { file_path: 'C:\\w\\a.js', old_string: 'a', new_string: 'b' })), { file: 'C:\\w\\a.js' });
  assert.deepEqual(wh.readWrite(payload('MultiEdit', { file_path: '/w/a.js', edits: [] })), { file: '/w/a.js' });
  assert.deepEqual(wh.readWrite(payload('NotebookEdit', { notebook_path: 'n.ipynb', new_source: '' })), { file: 'n.ipynb' });
  assert.deepEqual(wh.readWrite(payload('Read', { file_path: 'a.js' })), { skip: true });
  assert.deepEqual(wh.readWrite(payload('Bash', { command: 'echo > a.js' })), { skip: true });
  assert.equal(wh.MATCHER, 'Write|Edit|MultiEdit|NotebookEdit', 'the matcher routes exactly the four write tools here');
});

test('readWrite refuses a payload it cannot read, never skips it', () => {
  for (const bad of [
    'not json', '[]', 'null', '"x"',
    payload('Write', { file_path: 'a' }, 'PostToolUse'),
    JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'a' } }),
    payload('Write', null), payload('Write', []), payload('Write', {}),
    payload('Write', { file_path: '' }), payload('Write', { file_path: 3 }),
    payload('NotebookEdit', { file_path: 'n.ipynb' }), // the wrong field for this tool
    payload('Write', { file_path: 'a\nb' }), payload('Write', { file_path: 'a'.repeat(1001) }),
  ]) {
    const r = wh.readWrite(bad);
    assert.equal(typeof r.refuse, 'string', bad.slice(0, 80));
    assert.ok(!r.skip && !r.file, bad.slice(0, 80));
  }
});

test('parseAnswer takes exactly the two shapes; anything else is a refusal', () => {
  assert.deepEqual(wh.parseAnswer('{"allowed":true}'), { allowed: true });
  assert.deepEqual(wh.parseAnswer('{"allowed":false,"code":"write_outside_lane","reason":"x.js is not declared"}'),
    { allowed: false, code: 'write_outside_lane', reason: 'x.js is not declared' });
  for (const bad of [
    '', 'yes', 'true', '{}', '[]', '{"allowed":"true"}', '{"allowed":1}', '{"allowed":true,"extra":1}',
    '{"allowed":false}', '{"allowed":false,"code":"x"}', '{"allowed":false,"code":"Bad Code","reason":"r"}',
    '{"allowed":false,"code":"x","reason":""}', '{"allowed":false,"code":"x","reason":"r","allowed2":true}',
  ]) {
    const a = wh.parseAnswer(bad);
    assert.equal(a.allowed, false, bad);
    assert.equal(a.code, 'write_route_bad_answer', bad);
  }
  const long = wh.parseAnswer(JSON.stringify({ allowed: false, code: 'x', reason: `a\u001b[31m${'b'.repeat(500)}` }));
  assert.ok(long.reason.length <= 300 && !/[\u0000-\u001F]/.test(long.reason), 'the reason is one plain line, capped');
});

test('isWritePipeName accepts only Mako write pipes', () => {
  assert.ok(wh.isWritePipeName(`\\\\.\\pipe\\mako-write-${'a1'.repeat(8)}`));
  assert.ok(wh.isWritePipeName(`/tmp/x/mako-write-${'a1'.repeat(8)}.sock`));
  for (const bad of [undefined, '', 'mako-write-a1a1a1a1a1a1a1a1.sock', `\\\\.\\pipe\\mako-dispatch-${'a1'.repeat(8)}`,
    `\\\\server\\pipe\\mako-write-${'a1'.repeat(8)}`, `\\\\.\\pipe\\mako-write-${'A1'.repeat(8)}`, '127.0.0.1:8080', 8080]) {
    assert.equal(wh.isWritePipeName(bad), false, String(bad));
  }
});

test('ask: no variables, a bad pipe name or a bad token refuses without connecting', async () => {
  const fakeNet = { connect() { throw new Error('must not connect'); } };
  for (const env of [{}, envFor('/tmp/nope.sock'), envFor(`/tmp/mako-write-${'0f'.repeat(8)}.sock`, 'short'), envFor(`/tmp/mako-write-${'0f'.repeat(8)}.sock`, TOKEN.toUpperCase())]) {
    const a = await wh.ask({ net: fakeNet, env, file: 'a.js' });
    assert.deepEqual([a.allowed, a.code], [false, 'write_route_missing'], JSON.stringify(env));
  }
});

test('ask sends the token, then the path, and takes the app\'s answer', async () => {
  const r = await startRoute(([hello, req]) => (hello.token === TOKEN && req.write === 'src/a.js' ? '{"allowed":true}\n' : '{"allowed":false,"code":"x","reason":"no"}\n'));
  try {
    assert.deepEqual(await wh.ask({ net, env: envFor(r.pipe), file: 'src/a.js' }), { allowed: true });
    assert.deepEqual(r.seen[0], [{ token: TOKEN }, { write: 'src/a.js' }], 'exactly the two lines, nothing else from the payload');
    const no = await wh.ask({ net, env: envFor(r.pipe), file: 'other.js' });
    assert.deepEqual(no, { allowed: false, code: 'x', reason: 'no' });
  } finally { await r.stop(); }
});

test('ask blocks when the pipe is absent, closes, answers badly, too long, or not in time', async () => {
  const gone = await wh.ask({ net, env: envFor(path.join(os.tmpdir(), `mako-write-${'ee'.repeat(8)}.sock`)), file: 'a.js' });
  assert.deepEqual([gone.allowed, gone.code], [false, 'write_route_unreachable']);
  const cases = [
    ['close', 'write_route_closed'],
    ['{"allowed":"yes"}\n', 'write_route_bad_answer'],
    [`${'x'.repeat(3000)}`, 'write_route_bad_answer'],
    [`{"allowed":true,"pad":"${'x'.repeat(3000)}"}\n`, 'write_route_bad_answer'],
    [undefined, 'write_route_timeout'],
    ['{"allowed":true}', 'write_route_timeout'], // no end of line: never taken as an answer
  ];
  for (const [answer, code] of cases) {
    const r = await startRoute(() => answer);
    try {
      const a = await wh.ask({ net, env: envFor(r.pipe), file: 'a.js', budgetMs: 300 });
      assert.deepEqual([a.allowed, a.code], [false, code], String(answer).slice(0, 40));
    } finally { await r.stop(); }
  }
});

test('ask never rejects when connect throws', async () => {
  const fakeNet = { connect() { const e = new Error('x'); e.code = 'EACCES'; throw e; } };
  const a = await wh.ask({ net: fakeNet, env: envFor(`/tmp/mako-write-${'0f'.repeat(8)}.sock`), file: 'a.js' });
  assert.deepEqual([a.allowed, a.code], [false, 'write_route_unreachable']);
});

test('run: a skipped tool exits 0 without asking; a refusal exits 2 with one stderr line', async () => {
  const drive = (text, env, netImpl) => new Promise((resolve) => {
    const stdin = new EventEmitter();
    stdin.resume = () => { setImmediate(() => { stdin.emit('data', Buffer.from(text)); stdin.emit('end'); }); };
    let err = '';
    wh.run({ stdin, stderr: { write: (s) => { err += s; } }, env, net: netImpl, budgetMs: 300, exit: (code) => resolve({ code, err }) });
  });
  const noNet = { connect() { throw new Error('must not connect'); } };
  assert.deepEqual(await drive(payload('Read', { file_path: 'a' }), {}, noNet), { code: 0, err: '' });
  const r1 = await drive('not json', {}, noNet);
  assert.equal(r1.code, 2);
  assert.match(r1.err, /^Mako blocked this write: the hook payload is not JSON\n$/);
  const r2 = await drive(payload('Write', { file_path: 'a.js', content: 'x' }), {}, noNet);
  assert.equal(r2.code, 2);
  assert.match(r2.err, /\[write_route_missing\]\n$/);
  assert.equal(r2.err.split('\n').length, 2, 'one line');
});

test('the real hook file: allowed exits 0 silently; refused, absent or slow blocks with exit 2', async () => {
  const r = await startRoute(([, req]) => (req.write === 'ok.js' ? '{"allowed":true}\n' : '{"allowed":false,"code":"write_outside_lane","reason":"bad.js is not one of lane L1\'s declared files"}\n'));
  try {
    const ok = await runHook(payload('Write', { file_path: 'ok.js', content: 'secret text' }), envFor(r.pipe));
    assert.deepEqual(ok, { code: 0, out: '', err: '' });
    const no = await runHook(payload('Edit', { file_path: 'bad.js', old_string: 'a', new_string: 'b' }), envFor(r.pipe));
    assert.equal(no.code, 2);
    assert.equal(no.out, '');
    assert.equal(no.err, 'Mako blocked this write: bad.js is not one of lane L1\'s declared files [write_outside_lane]\n');
    assert.ok(r.seen.every(([, req]) => Object.keys(req).join() === 'write'), 'the new text never leaves the hook');
    const skip = await runHook(payload('Read', { file_path: 'x' }), envFor(r.pipe));
    assert.deepEqual(skip, { code: 0, out: '', err: '' });
    assert.equal(r.seen.length, 2, 'a Read is never asked about');
  } finally { await r.stop(); }
  const none = await runHook(payload('Write', { file_path: 'ok.js', content: '' }), {});
  assert.equal(none.code, 2);
  assert.match(none.err, /MAKO_WRITE_PIPE is missing.*\[write_route_missing\]/);
  const gone = await runHook(payload('Write', { file_path: 'ok.js', content: '' }), envFor(path.join(os.tmpdir(), `mako-write-${'dd'.repeat(8)}.sock`)));
  assert.equal(gone.code, 2);
  assert.match(gone.err, /\[write_route_unreachable\]/);
  const slow = await startRoute(() => undefined);
  try {
    const t0 = Date.now();
    const s = await runHook(payload('Write', { file_path: 'ok.js', content: '' }), envFor(slow.pipe));
    assert.equal(s.code, 2);
    assert.match(s.err, /\[write_route_timeout\]/);
    assert.ok(Date.now() - t0 < wh.HOOK_TIMEOUT_S * 1000, 'the hook answers itself before Claude Code\'s own timeout');
  } finally { await slow.stop(); }
});

test('the real hook file blocks a payload over its stdin cap', async () => {
  const big = payload('Write', { file_path: 'a.js', content: 'x'.repeat(wh.STDIN_LIMIT_BYTES + 10) });
  const r = await runHook(big, envFor(`/tmp/mako-write-${'0f'.repeat(8)}.sock`));
  assert.equal(r.code, 2);
  assert.match(r.err, /larger than/);
});

test('writeHookSettings: one PreToolUse entry for the four tools, a one-line command, a timeout above the budget', () => {
  const s = wh.writeHookSettings('"C:\\node.exe" "C:\\hooks\\write-hook.js"');
  assert.deepEqual(s, { hooks: { PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: '"C:\\node.exe" "C:\\hooks\\write-hook.js"', timeout: 10 }] }] } });
  assert.ok(wh.HOOK_TIMEOUT_S * 1000 > wh.ANSWER_BUDGET_MS);
  for (const bad of ['', '   ', 'a\nb', null, 3]) assert.throws(() => wh.writeHookSettings(bad), TypeError);
});

test('the hook file loads only node\'s own modules, and removes its token from its environment', () => {
  const src = fs.readFileSync(HOOK_FILE, 'utf8');
  const reqs = [...src.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(reqs)].sort(), ['net', 'path']);
  assert.match(src, /delete process\.env\[REF_ENV\]/);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
  }
  console.log(`write-hook: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
