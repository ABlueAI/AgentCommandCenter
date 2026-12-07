// Run: node app/renderer/speech-runtime-paths.test.js
//
// Plain Node.js, no test framework. Exit 0 = all pass.
// Issue #274: both speech engines load ONNX Runtime Web's WebAssembly from the app's installed
// packages, never from a CDN, and the renderer's content security policy no longer trusts one.
// These checks need `npm ci` in app/ (CI runs it), because the files live in node_modules.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  ORT_WEB_VERSION, ORT_WASM_FILES, STT_WASM_PATHS, TTS_WASM_PATHS, configureTtsRuntime,
} from './speech-runtime-paths.js';

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

function section(name) { process.stdout.write(`\n${name}\n`); }

const here = (rel) => new URL(rel, import.meta.url);
const sha256 = (url) => createHash('sha256').update(readFileSync(url)).digest('hex');

// ══════════════════════════════════════════════════════════════════════════════
section('Both paths are local folders inside app/node_modules');
// ══════════════════════════════════════════════════════════════════════════════

for (const [name, dir] of [['Dictate', STT_WASM_PATHS], ['Read aloud', TTS_WASM_PATHS]]) {
  assert(dir.startsWith('file:') && dir.endsWith('/'), `${name}: a file URL ending in "/" (ONNX Runtime appends file names)`);
  assert(fileURLToPath(dir).includes(`${fileURLToPath(here('../node_modules/'))}`),
    `${name}: inside app/node_modules`);
  for (const file of ORT_WASM_FILES) {
    assert(existsSync(new URL(file, dir)), `${name}: ${file} is installed`);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
section('Each folder matches the ONNX Runtime its engine was built with');
// ══════════════════════════════════════════════════════════════════════════════

const ortPackage = JSON.parse(readFileSync(here('../node_modules/onnxruntime-web/package.json'), 'utf8'));
assert(ortPackage.version === ORT_WEB_VERSION, `installed onnxruntime-web is ${ORT_WEB_VERSION} (got ${ortPackage.version})`);

const transformersPackage = JSON.parse(readFileSync(here('../node_modules/@huggingface/transformers/package.json'), 'utf8'));
assert((transformersPackage.dependencies || {})['onnxruntime-web'] === ORT_WEB_VERSION,
  'transformers 3.8.1 declares that exact onnxruntime-web, so its dist/ pair matches its bundled runtime');
assert(readFileSync(here('../node_modules/@huggingface/transformers/dist/transformers.min.js'), 'utf8').includes(ORT_WEB_VERSION),
  'the transformers bundle Dictate imports carries that ONNX Runtime version');
assert(readFileSync(here('./vendor/kokoro.web.js'), 'utf8').includes(ORT_WEB_VERSION),
  'the vendored Kokoro bundle carries that ONNX Runtime version');
for (const file of ORT_WASM_FILES) {
  assert(sha256(new URL(file, STT_WASM_PATHS)) === sha256(new URL(file, TTS_WASM_PATHS)),
    `${file} is byte-identical in both folders (one runtime build)`);
}

// ══════════════════════════════════════════════════════════════════════════════
section('The renderer trusts no CDN');
// ══════════════════════════════════════════════════════════════════════════════

const indexHtml = readFileSync(here('./index.html'), 'utf8');
const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(indexHtml)?.[1] ?? '';
assert(csp.length > 0, 'index.html carries a content security policy');
const scriptSrc = /(?:^|;)\s*script-src([^;]*)/.exec(csp)?.[1].trim().split(/\s+/) ?? [];
assert(scriptSrc.length > 0 && scriptSrc.every((s) => s === "'self'" || s === "'wasm-unsafe-eval'"),
  `script-src allows only 'self' and 'wasm-unsafe-eval' (got ${JSON.stringify(scriptSrc)})`);
assert(!/jsdelivr/i.test(indexHtml), 'index.html names no jsDelivr host');

const ownRendererFiles = readdirSync(here('./')).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
const cdnUsers = ownRendererFiles.filter((f) => /cdn\.jsdelivr/i.test(readFileSync(here(`./${f}`), 'utf8')));
assert(ownRendererFiles.length > 0 && cdnUsers.length === 0,
  `no renderer source file (vendor bundles aside) names the jsDelivr CDN (found: ${cdnUsers.join(', ') || 'none'})`);

// ══════════════════════════════════════════════════════════════════════════════
section('configureTtsRuntime sets the local path or refuses visibly');
// ══════════════════════════════════════════════════════════════════════════════

{
  const env = { wasmPaths: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/' };
  assert(configureTtsRuntime(env) === env && env.wasmPaths === TTS_WASM_PATHS,
    'replaces the bundle default with the local path and returns the env');
}
for (const bad of [undefined, null, 'env']) {
  let message = '';
  try { configureTtsRuntime(bad); } catch (e) { message = e.message; }
  assert(/did not export an env object/.test(message), `refuses a missing env (${String(bad)})`);
}
{
  const ignoring = { get wasmPaths() { return 'https://cdn.jsdelivr.net/'; }, set wasmPaths(_v) {} };
  let message = '';
  try { configureTtsRuntime(ignoring); } catch (e) { message = e.message; }
  assert(/did not stick/.test(message), 'refuses when the value does not read back (no silent CDN fallback)');
}
{
  const throwing = { set wasmPaths(_v) { throw new Error('backend not registered'); } };
  let message = '';
  try { configureTtsRuntime(throwing); } catch (e) { message = e.message; }
  assert(message === 'backend not registered', "passes the bundle's own error through unchanged");
}

process.stdout.write(`\nspeech-runtime-paths: ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
