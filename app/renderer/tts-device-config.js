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
