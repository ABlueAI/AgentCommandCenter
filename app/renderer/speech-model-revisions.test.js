import assert from 'node:assert/strict';
import { after, test as runTest } from 'node:test';
import * as whisper from './stt-bootstrap.js';
import * as kokoro from './tts-device-config.js';

const commitPattern = /^[0-9a-f]{40}$/;
const testRevision = 'a'.repeat(40);

let passed = 0;
let failed = 0;
// Counted like the other node:test suites, so the gate's total includes this one (test-summary-formats.test.js).
function test(name, run) {
  runTest(name, async (t) => {
    try { await run(t); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`speech-model-revisions: ${passed} passed, ${failed} failed\n`));

test('Whisper uses its configured commit on both backends', async () => {
  assert.ok(whisper.WHISPER_MODEL_REVISION === null || commitPattern.test(whisper.WHISPER_MODEL_REVISION));
  const calls = [];
  const pipeline = async (task, id, options) => {
    calls.push({ task, id, revision: options.revision, device: options.device });
    if (options.device === 'webgpu') throw new Error('WebGPU unavailable in the test');
    return () => {};
  };
  await whisper.createWhisperLoader(pipeline)();
  await whisper.createWhisperLoader(pipeline, { revision: testRevision })();
  assert.deepEqual(calls.map(({ revision }) => revision), [
    whisper.WHISPER_MODEL_REVISION ?? undefined, whisper.WHISPER_MODEL_REVISION ?? undefined,
    testRevision, testRevision,
  ]);
  assert.ok(calls.every(({ task, id }) => task === 'automatic-speech-recognition' && id === whisper.WHISPER_MODEL_ID));
  assert.deepEqual(calls.map(({ device }) => device), ['webgpu', 'wasm', 'webgpu', 'wasm']);
  await assert.rejects(async () => whisper.createWhisperLoader(pipeline, { revision: 'main' })(), /commit hash/);
  assert.equal(calls.length, 4, 'an invalid revision never starts a download');
});

test('Kokoro exposes its pending revision and refuses to silently ignore a supplied pin', () => {
  assert.equal(kokoro.KOKORO_MODEL_REVISION, null);
  assert.deepEqual(kokoro.getKokoroModelLoadOptions('wasm'), { device: 'wasm', dtype: 'q8' });
  assert.throws(() => kokoro.getKokoroModelLoadOptions('wasm', testRevision), /does not support.*revision/i);
});

test('Kokoro loads only through the revision-checking options, so a configured pin is never dropped', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('./tts.js', import.meta.url), 'utf8');
  const loads = [...source.matchAll(/from_pretrained\(([^)]*\))?[^)]*\)/g)].map((m) => m[0]);
  assert.ok(loads.length > 0, 'tts.js loads Kokoro');
  for (const call of loads) {
    assert.match(call, /^from_pretrained\(MODEL_ID, getKokoroModelLoadOptions\(device\)\)$/, `tts.js Kokoro load: ${call}`);
  }
});
