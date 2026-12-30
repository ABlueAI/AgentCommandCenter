'use strict';
// Run: node app/voice-fallback-integration.test.js
//
// Issue #1112, in a REAL Electron renderer (voice-fallback-harness.js): with a graphics card whose
// first load fails, read aloud and Dictate load on the processor. It first shows the fault in both
// bundles used directly, so if an update of a bundle mends it, this says that the way round it can go.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const childEnv = Object.assign({}, process.env);
delete childEnv.ELECTRON_RUN_AS_NODE;
const args = [path.join(__dirname, 'voice-fallback-harness.js')];
// Linux containers run Electron as root without a sandbox; Windows CI needs no switch.
if (process.platform === 'linux') args.unshift('--no-sandbox');
const run = spawnSync(require('electron'), args, { cwd: __dirname, env: childEnv, encoding: 'utf8', timeout: 130000 });
let r = null;
try { r = JSON.parse(String(run.stdout || '').split('\n').find((l) => l.startsWith('{"ok"'))); } catch { r = null; }
// Electron has let go of the profile by now.
if (r && r.profile) try { fs.rmSync(r.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { process.stderr.write(`  temporary profile left behind: ${e.message}\n`); }
assert(r !== null && r.ok === true, `the harness ran (${r ? r.fatal || 'ok' : `no report, exit ${run.status}, signal ${run.signal}: ${String(run.stderr || '').slice(-800)}`})`);
if (r && r.ok) {
  const PLANTED = /webgpu: .*planted: the graphics card is out of memory.*; wasm: .*planted: the graphics card is out of memory/;
  for (const [name, plain] of [['read aloud', r.readPlain], ['Dictate', r.dictatePlain]]) {
    assert(plain.loaded === false && PLANTED.test(plain.error), `the fault: ${name}'s bundle alone fails on the processor with the graphics card's error (got ${JSON.stringify(plain)})`);
  }
  const heard = (lines, re) => lines.some((l) => re.test(l));
  assert(r.readAskedCard >= 1 && r.dictateAskedCard >= 1, `each really tried the planted graphics card first (got ${r.readAskedCard} and ${r.dictateAskedCard})`);
  assert(heard(r.read, /^ready: English · wasm\/q8/), `read aloud loads on the processor (got ${JSON.stringify(r.read)})`);
  assert(heard(r.read, /webgpu unavailable — using wasm/), 'and says it changed to it');
  assert(heard(r.dictate, /^model ready — .* wasm\/q8/), `Dictate loads on the processor (got ${JSON.stringify(r.dictate)})`);
  assert(heard(r.dictate, /webgpu unavailable — using wasm/), 'and says it changed to it');
  assert(JSON.stringify(r.dictateFiles) === JSON.stringify(['decoder_model_merged_quantized.onnx', 'encoder_model_quantized.onnx']), `Dictate asks for each of its processor files once, the late one too (got ${JSON.stringify(r.dictateFiles)})`);
  assert(r.hosts.length === 0, `nothing left this machine (got ${JSON.stringify(r.hosts)})`);
}
process.stdout.write(`\nvoice-fallback-integration: ${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
