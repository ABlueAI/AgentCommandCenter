// Where both speech engines load ONNX Runtime Web's WebAssembly from: the app's own installed
// packages, never a CDN (#274). Before this, both fetched it from jsDelivr at first use, so the
// renderer's content security policy had to trust that CDN for scripts.
//
// Both engines run onnxruntime-web ORT_WEB_VERSION:
//   - Dictate (stt.js) through the @huggingface/transformers 3.8.1 browser bundle, whose dist/
//     folder ships the matching ort-wasm-simd-threaded.jsep.{mjs,wasm} pair;
//   - Read aloud (tts.js) through the vendored vendor/kokoro.web.js bundle, matched to the
//     onnxruntime-web package it was built from. app/package.json doesn't declare that package:
//     it is a dependency of @huggingface/transformers (which kokoro-js also depends on) that npm
//     hoists to app/node_modules.
// speech-runtime-paths.test.js fails if either folder loses the files or changes version, and
// the S72 smoke (e2e/first-window-smoke.js) loads both pairs in the real Mako window.
//
// A relative file URL is enough: Electron 42 lets this file:// page fetch() and import() file://
// URLs under the page's 'self' policy (probed on 2026-12-07 with a sandboxed, context-isolated
// window, the same settings main.js uses). The old comments in stt-env-config.js and tts.js said
// fetch() of file:// was blocked; that is not so on this Electron.
//
// The renderer runs ONNX Runtime single-threaded with no worker proxy (stt-env-config.js), so it
// loads exactly the two files in ORT_WASM_FILES: it imports the .mjs, which fetches the .wasm.

export const ORT_WEB_VERSION = '1.22.0-dev.20250409-89f8206ba4';

export const ORT_WASM_FILES = Object.freeze([
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
]);

export const STT_WASM_PATHS = new URL('../node_modules/@huggingface/transformers/dist/', import.meta.url).href;
export const TTS_WASM_PATHS = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url).href;

// Points the Kokoro bundle's ONNX Runtime at TTS_WASM_PATHS. The bundle exports a minimal `env`
// shim whose only property is a wasmPaths accessor onto ONNX Runtime's own env; it throws when
// that backend isn't registered (outside a browser). Called by the model loader, before each
// load, never at import time, so a failure here becomes the loader's visible error instead of
// taking window.ccTTS down. Refuses when the value doesn't read back, so ONNX Runtime can never
// fall back to the bundle's built-in CDN path without saying so.
export function configureTtsRuntime(env) {
  if (!env || typeof env !== 'object') {
    throw new Error('read-aloud runtime refused: the Kokoro bundle did not export an env object');
  }
  env.wasmPaths = TTS_WASM_PATHS;
  if (env.wasmPaths !== TTS_WASM_PATHS) {
    throw new Error('read-aloud runtime refused: the local ONNX Runtime path did not stick');
  }
  return env;
}
