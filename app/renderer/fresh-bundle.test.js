// Run: node app/renderer/fresh-bundle.test.js
// Issue #1112: when a speech bundle is loaded again, and when it is not. The real bundles are
// checked in app/voice-fallback-integration.test.js.
import assert from 'node:assert/strict';
import { after, test as runTest } from 'node:test';
import { createFreshBundleLoad, MAX_COPIES } from './fresh-bundle.js';

let passed = 0;
let failed = 0;
const test = (name, run) => runTest(name, async () => {
  try { await run(); passed++; } catch (e) { failed++; throw e; }
});
after(() => process.stdout.write(`\nfresh-bundle: ${passed} passed, ${failed} failed\n`));

// A bundle as transformers.js behaves: its first session's result is kept, and a failed one fails
// every later load with the same error. `fails[device]` is the error message of a session there.
function bundle(name, fails = {}) {
  let first = null;
  return { name, asked: [], async start(device) {
    this.asked.push(device);
    if (first) await first;
    const session = (async () => { if (typeof fails[device] === 'number') throw fails[device]; if (fails[device]) throw new Error(fails[device]); return `${name}/${device}`; })();
    first ??= session;
    return session;
  } };
}
const warned = [];
console.warn = (line) => warned.push(line);
const setUp = (first, copies = [], more = {}) => {
  const imports = [];
  const load = createFreshBundleLoad({
    first,
    importAgain: async (n) => { imports.push(n); const b = copies[n - 1]; if (!b) throw new Error('no such file'); return b; },
    load: (b, device) => b.start(device),
    ...more,
  });
  return { load, imports };
};

test('a load that works uses the first copy', async () => {
  const { load, imports } = setUp(bundle('one'));
  assert.equal(await load('webgpu'), 'one/webgpu');
  assert.deepEqual(imports, []);
});

test('after a failed graphics card the processor loads on a new copy, and later loads stay on it', async () => {
  const one = bundle('one', { webgpu: 'card' });
  const { load, imports } = setUp(one, [bundle('two')]);
  await assert.rejects(load('webgpu'), /^Error: card$/);
  assert.deepEqual(imports, [], 'the first failure is only passed on');
  assert.equal(await load('wasm'), 'two/wasm');
  assert.equal(await load('wasm'), 'two/wasm');
  assert.deepEqual(imports, [1]);
  assert.deepEqual(one.asked, ['webgpu', 'wasm']);
});

test('a new copy that fails as well can be replaced on the next try', async () => {
  const { load, imports } = setUp(bundle('one', { webgpu: 'card' }), [bundle('two', { wasm: 'no memory' }), bundle('three')]);
  await assert.rejects(load('webgpu'), /card/);
  await assert.rejects(load('wasm'), /^Error: no memory$/, 'the processor\'s own reason is given');
  assert.equal(await load('webgpu'), 'three/webgpu');
  assert.deepEqual(imports, [1, 2]);
});

test('a different error, even with the same words, is not a stuck bundle', async () => {
  const { load, imports } = setUp({ start: async () => { throw new Error('download failed'); } });
  await assert.rejects(load('webgpu'), /download failed/);
  await assert.rejects(load('wasm'), /download failed/);
  assert.deepEqual(imports, []);
});

test('two loads that find the same stuck bundle share one new copy', async () => {
  const { load, imports } = setUp(bundle('one', { webgpu: 'card' }), [bundle('two')]);
  await assert.rejects(load('webgpu'), /card/);
  assert.deepEqual(await Promise.all([load('wasm'), load('wasm')]), ['two/wasm', 'two/wasm']);
  assert.deepEqual(imports, [1]);
});

test('a copy that cannot be imported names both reasons, and the next try asks again', async () => {
  const { load, imports } = setUp(bundle('one', { webgpu: 'card' }));
  await assert.rejects(load('webgpu'), /card/);
  await assert.rejects(load('wasm'), /^Error: card \(and the speech code could not be loaded again: no such file\)$/);
  await assert.rejects(load('wasm'), /could not be loaded again/);
  assert.deepEqual(imports, [1, 2]);
});

test('ONNX Runtime\'s bare number counts as the same failure', async () => {
  const { load, imports } = setUp(bundle('one', { webgpu: 5308416 }), [bundle('two')]);
  await assert.rejects(load('webgpu'), (e) => e === 5308416);
  assert.equal(await load('wasm'), 'two/wasm');
  assert.deepEqual(imports, [1]);
});

test('a model of several files moves to a new copy before the next load fetches anything', async () => {
  const one = bundle('one', { webgpu: 'card' });
  warned.length = 0;
  const { load, imports } = setUp(one, [bundle('two')], { maybeStuck: () => true, name: 'dictation' });
  await assert.rejects(load('webgpu'), /^Error: card$/);
  assert.equal(await load('wasm'), 'two/wasm');
  assert.deepEqual(one.asked, ['webgpu'], 'the stuck copy is asked for nothing more');
  assert.deepEqual(imports, [1]);
  assert.match(warned.join('|'), /^\[dictation\] a load failed \(card\); .*\(1 of 4\)$/, 'and the reason is logged, once');
});

for (const early of [false, true]) {
  test(`at most ${MAX_COPIES} new copies; then a stuck copy says to restart Mako (moves early: ${early})`, async () => {
    const broken = (n) => bundle(`b${n}`, { webgpu: `card ${n}`, wasm: `memory ${n}` });
    const { load, imports } = setUp(broken(0), [1, 2, 3, 4, 5, 6].map(broken), { maybeStuck: () => early });
    let last;
    for (let i = 0; i < 12; i++) last = await load(i % 2 ? 'wasm' : 'webgpu').then(() => 'loaded', (e) => e.message);
    assert.equal(imports.length, MAX_COPIES);
    assert.match(last, /^restart Mako to try again: (card|memory) 4$/);
  });
}

test('being offline uses up no copy, so a card that fails later still gives way to the processor', async () => {
  let online = false;
  const got = new Set();
  const withDownload = (b) => ({ start: async (device) => { if (!online) throw new Error('offline'); got.add(b.name); return b.start(device); }, name: b.name });
  const { load, imports } = setUp(withDownload(bundle('one', { webgpu: 'card' })), [withDownload(bundle('two'))], { maybeStuck: (b) => got.has(b.name) });
  for (let i = 0; i < 10; i++) await assert.rejects(load(i % 2 ? 'wasm' : 'webgpu'), /^Error: offline$/);
  assert.deepEqual(imports, []);
  online = true;
  await assert.rejects(load('webgpu'), /^Error: card$/);
  assert.equal(await load('wasm'), 'two/wasm');
  assert.deepEqual(imports, [1]);
});
