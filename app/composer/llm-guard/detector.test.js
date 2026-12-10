'use strict';

// S93: the injection detector's process boundary (detector.js) with a fake child, and the real
// child (detector-child.js) refusing visibly when its model isn't there.

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createInjectionDetector, buildDetectorChildEnv } = require('./detector');
const { DetectorError } = require('./prompt-injection');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

// A fake child: tests drive its stdout, stderr and exit; written requests are recorded.
function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.written = [];
  c.killed = false;
  c.stdin = { write: (s) => { if (c.stdinBroken) throw new Error('EPIPE'); c.written.push(JSON.parse(s)); } };
  c.kill = () => { c.killed = true; };
  c.say = (obj) => c.stdout.emit('data', Buffer.from(`${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n`));
  return c;
}

function harness(over) {
  const spawned = [];
  const det = createInjectionDetector({
    scriptPath: '/abs/detector-child.js', cacheDir: '/abs/cache', execPath: '/abs/electron',
    getBaseEnv: () => ({ SystemRoot: 'C:\\Windows', ANTHROPIC_API_KEY: 'never', PATH: '/x' }),
    spawnImpl: (exe, args, opts) => { const c = fakeChild(); spawned.push({ exe, args, opts, c }); return c; },
    ...over,
  });
  return { det, spawned, child: () => spawned[spawned.length - 1].c };
}
const notLoaded = (re) => (e) => e instanceof DetectorError && re.test(e.message);

// The detector's timers are unref'd (they never keep Mako running by themselves), so this keeps the
// test alive while it waits on them, and an early exit fails instead of passing silently.
const keepAlive = setInterval(() => {}, 1000);
let finished = false;
process.on('exit', () => { if (!finished) { console.error('detector.test.js exited before it finished'); process.exitCode = 1; } });

(async () => {
  await test('the child starts with no shell, a child-only ELECTRON_RUN_AS_NODE and an allowlisted env', async () => {
    const { det, spawned, child } = harness({ allowDownload: true });
    const p = det.load();
    child().say({ ready: true, model: 'm', revision: 'r' });
    await p;
    const s = spawned[0];
    assert.equal(s.exe, '/abs/electron');
    assert.deepEqual(s.args, ['/abs/detector-child.js', '/abs/cache', 'download']);
    assert.equal(s.opts.shell, false);
    assert.equal(s.opts.windowsHide, true);
    assert.deepEqual(s.opts.env, { ELECTRON_RUN_AS_NODE: '1', SystemRoot: 'C:\\Windows' });
    assert.deepEqual(buildDetectorChildEnv({ windir: 'C:\\W', ELECTRON_RUN_AS_NODE: '0', KEY: 'x' }), { ELECTRON_RUN_AS_NODE: '1', windir: 'C:\\W' });
    assert.equal(det.status().state, 'ready');
  });

  await test('without allowDownload the child reads only its cache', async () => {
    const { det, spawned } = harness();
    det.load().catch(() => {});
    assert.equal(spawned[0].args[2], 'local-only');
  });

  await test('a classification round-trip: inputs in on stdin, results out on stdout', async () => {
    const { det, child } = harness();
    const p = det.load();
    child().say({ ready: true });
    await p;
    const q = det.classify(['a', 'b']);
    assert.deepEqual(child().written, [{ id: 1, inputs: ['a', 'b'] }]);
    child().say({ id: 1, results: [{ label: 'SAFE', score: 0.9 }, { label: 'INJECTION', score: 0.99 }] });
    assert.deepEqual(await q, [{ label: 'SAFE', score: 0.9 }, { label: 'INJECTION', score: 0.99 }]);
  });

  await test('every load failure refuses with its reason, and the detector stays failed', async () => {
    const cases = [
      [(c) => c.say({ fatal: 'the detector model did not load: fetch failed' }), /did not load: fetch failed/],
      [(c) => c.say('not json'), /not JSON/],
      [(c) => c.say({ id: 1, results: [] }), /answered before it was ready/],
      [(c) => { c.stderr.emit('data', 'onnxruntime: DLL load failed\n'); c.emit('exit', 1, null); }, /stopped \(exit 1\): onnxruntime: DLL load failed/],
      [(c) => c.emit('error', new Error('ENOENT')), /could not be started \(ENOENT\)/],
      [(c) => c.stdout.emit('data', Buffer.from('x'.repeat(1024 * 1024 + 1))), /over the size cap/],
    ];
    for (const [act, re] of cases) {
      const { det, child } = harness();
      const p = det.load();
      act(child());
      await assert.rejects(p, notLoaded(re), String(re));
      assert.equal(det.status().state, 'failed');
      await assert.rejects(det.classify(['x']), notLoaded(re), 'a later check refuses with the same reason');
      await assert.rejects(det.load(), notLoaded(re), 'it never quietly restarts');
    }
  });

  await test('a spawn that throws refuses', async () => {
    const det = createInjectionDetector({ scriptPath: '/s', cacheDir: '/c', spawnImpl: () => { throw new Error('helper-path-invalid'); } });
    await assert.rejects(det.load(), notLoaded(/could not be started \(helper-path-invalid\)/));
  });

  await test('a load that takes too long refuses', async () => {
    const { det } = harness({ loadTimeoutMs: 20 });
    await assert.rejects(det.load(), notLoaded(/did not load within 0 s/));
  });

  await test('a check before or while loading refuses', async () => {
    const { det } = harness();
    await assert.rejects(det.classify(['x']), notLoaded(/not loaded/));
    det.load().catch(() => {});
    await assert.rejects(det.classify(['x']), notLoaded(/still loading/));
  });

  await test('after load: an error answer, a crash, a timeout, a stray answer or a broken pipe each refuse', async () => {
    const ready = async (over) => { const h = harness(over); const p = h.det.load(); h.child().say({ ready: true }); await p; return h; };
    let h = await ready();
    let q = h.det.classify(['x']);
    h.child().say({ id: 1, error: 'the detector failed: out of memory' });
    await assert.rejects(q, notLoaded(/out of memory/));
    assert.equal(h.det.status().state, 'ready', 'one failed request does not fail the detector');

    h = await ready();
    q = h.det.classify(['x']);
    h.child().emit('exit', null, 'SIGKILL');
    await assert.rejects(q, notLoaded(/stopped \(signal SIGKILL\)/));
    assert.equal(h.det.status().state, 'failed');

    h = await ready({ requestTimeoutMs: 20 });
    await assert.rejects(h.det.classify(['x']), notLoaded(/did not answer within 0 s/));
    assert.equal(h.det.status().state, 'failed');
    assert.ok(h.child().killed, 'a hung child is stopped');

    h = await ready();
    q = h.det.classify(['x']);
    h.child().say({ id: 99, results: [] });
    await assert.rejects(q, notLoaded(/answered a request that was not sent/));

    h = await ready();
    h.child().stdinBroken = true;
    await assert.rejects(h.det.classify(['x']), notLoaded(/could not be sent the text \(EPIPE\)/));
  });

  await test('reload() starts again after a failure, and only then', async () => {
    const { det, spawned, child } = harness();
    const p = det.load();
    child().say({ fatal: 'no model' });
    await assert.rejects(p);
    const again = det.reload();
    assert.equal(spawned.length, 2);
    child().say({ ready: true });
    await again;
    assert.equal(det.status().state, 'ready');
  });

  await test('the real child refuses visibly when its model is not in the cache (local-only)', async () => {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-guard-cache-'));
    try {
      const det = createInjectionDetector({
        scriptPath: path.join(__dirname, 'detector-child.js'), cacheDir: cache, execPath: process.execPath,
        spawnImpl: childProcess.spawn, loadTimeoutMs: 60000,
      });
      await assert.rejects(det.load(), notLoaded(/the detector model did not load: .*not found locally/));
      assert.equal(det.status().state, 'failed');
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  });

  await test('the real child refuses a start without its arguments', async () => {
    const r = childProcess.spawnSync(process.execPath, [path.join(__dirname, 'detector-child.js')], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stdout, /"fatal":"started without a cache folder and a download mode"/);
  });

  process.stdout.write(`\ndetector.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
  finished = true;
  clearInterval(keepAlive);
})().catch((e) => { console.error(e); process.exit(1); });
