// Run: node app/renderer/fresh-bundle.test.js
// Issue #1112: when a speech bundle is loaded again, and when it is not. The real bundles are
// checked in app/voice-fallback-integration.test.js.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createFreshBundleLoad } from './fresh-bundle.js';

// A bundle as transformers.js behaves: its first session's result is kept, and a failed one fails
// every later load with the same error. `fails[device]` is the error message of a session there.
function bundle(name, fails = {}) {
  let first = null;
  return { name, asked: [], async start(device) {
    this.asked.push(device);
    if (first) await first;
    const session = (async () => { if (fails[device]) throw new Error(fails[device]); return `${name}/${device}`; })();
    first ??= session;
    return session;
  } };
}
const setUp = (first, copies = []) => {
  const imports = [];
  const load = createFreshBundleLoad({
    first,
    importAgain: async (n) => { imports.push(n); const b = copies[n - 1]; if (!b) throw new Error('no such file'); return b; },
    load: (b, device) => b.start(device),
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
  await assert.rejects(load('wasm'), /could not be loaded again \(no such file\) after: card/);
  await assert.rejects(load('wasm'), /could not be loaded again/);
  assert.deepEqual(imports, [1, 2]);
});
