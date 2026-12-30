// Run: node app/renderer/tts-device-config.test.js
import { getKokoroLoadOptions, refuseMissingAdapter } from './tts-device-config.js';

let passed = 0;
let failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  PASS ${label}\n`); passed++; }
  else { process.stderr.write(`  FAIL ${label}\n`); failed++; }
}

{
  const options = getKokoroLoadOptions('webgpu');
  assert(options.device === 'webgpu' && options.dtype === 'fp32', 'WebGPU uses Kokoro recommended fp32 model');
}
{
  const options = getKokoroLoadOptions('wasm');
  assert(options.device === 'wasm' && options.dtype === 'q8', 'WASM uses compact q8 model');
}
try {
  getKokoroLoadOptions('cpu');
  assert(false, 'unknown devices refuse');
} catch (error) {
  assert(/Unsupported Kokoro device: cpu/.test(error.message), 'unknown devices refuse visibly');
}

{
  let asked = 0;
  const gpu = (answer) => ({ requestAdapter: async () => { asked++; return answer(); } });
  const said = (p) => p.then(() => 'ok', (e) => e.message);
  assert(await said(refuseMissingAdapter('wasm', gpu(() => null))) === 'ok' && asked === 0, 'WASM never asks for a graphics card');
  assert(await said(refuseMissingAdapter('webgpu', null)) === 'ok', 'without WebGPU in the page, the bundle is left to refuse');
  assert(/no graphics card/.test(await said(refuseMissingAdapter('webgpu', gpu(() => null)))), 'WebGPU with no card is refused');
  assert(await said(refuseMissingAdapter('webgpu', gpu(() => ({})))) === 'ok', 'WebGPU with a card goes on');
  assert(await said(refuseMissingAdapter('webgpu', gpu(() => { throw new Error('driver gone'); }))) === 'driver gone', 'a failed question keeps its own reason');
}

process.stdout.write(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
