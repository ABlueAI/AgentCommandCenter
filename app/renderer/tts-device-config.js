// Kokoro model settings for the browser backends we support.
// Kokoro 1.2.1 recommends fp32 on WebGPU; WASM remains q8 to keep its local
// CPU path smaller. Keeping this pure makes the integration contract testable.
// Supply a verified commit once the vendored loader supports both model and voice revisions.
export const KOKORO_MODEL_REVISION = null;

export function getKokoroLoadOptions(device) {
  if (device === 'webgpu') return { device, dtype: 'fp32' };
  if (device === 'wasm') return { device, dtype: 'q8' };
  throw new Error(`Unsupported Kokoro device: ${device}`);
}

export function getKokoroModelLoadOptions(device, revision = KOKORO_MODEL_REVISION) {
  if (revision !== null) {
    throw new Error('The vendored Kokoro loader does not support an exact revision for model and voice files');
  }
  return getKokoroLoadOptions(device);
}

// Refuse the graphics card before the bundle touches it, when Chromium offers WebGPU but this PC has
// no card it can use (found by app/e2e/dictation-phrase.js on GitHub's Windows machines). The bundled
// transformers.js keeps the promise of its first ONNX session for good, a failed one included, so a
// WebGPU session that can't start made the WASM fallback fail with the same error, and read aloud
// never worked on such a PC. It also saves the 326 MB WebGPU download. Without navigator.gpu at all,
// the bundle refuses by itself before it starts a session.
export async function refuseMissingAdapter(device, gpu = globalThis.navigator && globalThis.navigator.gpu) {
  if (device !== 'webgpu' || !gpu) return;
  if (!(await gpu.requestAdapter())) throw new Error('no graphics card this PC can use for it');
}
