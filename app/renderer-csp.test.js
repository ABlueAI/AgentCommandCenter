'use strict';
// Run: node app/renderer-csp.test.js
//
// Plain Node.js, no test framework. Exit 0 = all pass.
// Checks the content security policy in renderer/index.html (issue #269): connections go only to
// the named voice-model hosts, never to any https site; frames, plugins, <base> and form posts are
// refused; and nothing in the renderer needs what the policy refuses.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const RENDERER = path.join(__dirname, 'renderer');
const INDEX = path.join(RENDERER, 'index.html');

let passed = 0;
let failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function section(name) { process.stdout.write(`\n${name}\n`); }

const CONNECT_HOSTS = [
  "'self'",
  'https://huggingface.co',
  'https://*.huggingface.co',
  'https://*.hf.co',
  'https://cdn.jsdelivr.net',
];
const SCRIPT_SOURCES = ["'self'", "'wasm-unsafe-eval'", 'https://cdn.jsdelivr.net'];

function readPolicy(html) {
  const metas = html.match(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?>/gi) || [];
  if (metas.length !== 1) throw new Error(`expected exactly one CSP meta tag, found ${metas.length}`);
  const content = /content="([^"]*)"/i.exec(metas[0]);
  if (!content) throw new Error('the CSP meta tag has no content attribute');
  const policy = new Map();
  for (const part of content[1].split(';')) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const name = words.shift().toLowerCase();
    if (policy.has(name)) throw new Error(`directive ${name} appears twice (the browser ignores the second)`);
    policy.set(name, words);
  }
  return policy;
}

// CSP host-source matching for https sources (CSP3 "does url match expression"): an exact host, or
// "*.example.com" for any subdomain of it (one or more labels), never example.com itself.
function hostAllowed(sources, urlText) {
  const url = new URL(urlText);
  if (url.protocol !== 'https:') return false;
  return sources.some((source) => {
    const m = /^https:\/\/(\*\.)?([a-z0-9.-]+)$/i.exec(source);
    if (!m) return false;
    const host = url.hostname.toLowerCase();
    const base = m[2].toLowerCase();
    return m[1] ? host.endsWith(`.${base}`) : host === base;
  });
}

// Removes HTML comments until none is left, so a nested "<!-<!---->-" can't leave a new one behind.
// An unclosed "<!--" is left in place: the element scan then still sees what follows it.
function stripHtmlComments(html) {
  let text = html;
  for (;;) {
    const next = text.replace(/<!--[\s\S]*?-->/g, '');
    if (next === text) return text;
    text = next;
  }
}

function rendererFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== 'vendor' && entry.name !== 'node_modules') rendererFiles(path.join(dir, entry.name), out);
    } else if (/\.(js|html)$/.test(entry.name) && !entry.name.endsWith('.test.js')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

(async () => {
  section('The policy is present and parses');
  let policy = new Map();
  try {
    policy = readPolicy(fs.readFileSync(INDEX, 'utf8'));
    assert(true, 'renderer/index.html has exactly one CSP meta tag with no repeated directive');
  } catch (err) {
    assert(false, `renderer/index.html policy: ${err.message}`);
  }
  const get = (name) => policy.get(name) || [];

  section('Connections go only to the named voice-model hosts');
  const connect = get('connect-src');
  assert(connect.length > 0, 'connect-src is set (default-src alone would hide the voice hosts)');
  assert(!connect.some((s) => /^(https?:|wss?:|\*|data:|blob:)$/i.test(s)), 'connect-src has no bare scheme or wildcard (no "https:" for every site)');
  assert(JSON.stringify([...connect].sort()) === JSON.stringify([...CONNECT_HOSTS].sort()),
    `connect-src is exactly ${CONNECT_HOSTS.join(' ')}`);
  for (const ok of [
    'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/config.json',
    'https://us.aws.cdn.hf.co/xet-bridge-us/abc', // where model files redirect (seen 2026-12-07)
    'https://cas-bridge.xethub.hf.co/xet-bridge-us/abc',
    'https://cdn-lfs.huggingface.co/repos/abc',
    'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/ort-wasm-simd-threaded.jsep.wasm',
  ]) assert(hostAllowed(connect, ok), `allowed: ${new URL(ok).hostname}`);
  for (const bad of [
    'https://example.com/x',
    'https://huggingface.co.example.com/x',
    'https://evilhf.co/x',
    'https://hf.co/x',
    'http://huggingface.co/x',
    'https://api.github.com/x',
  ]) assert(!hostAllowed(connect, bad), `refused: ${bad}`);

  section('The hosts the voice code uses are allowed');
  const sttEnv = await import(pathToFileURL(path.join(RENDERER, 'stt-env-config.js')).href);
  assert(hostAllowed(connect, sttEnv.STT_WASM_PATHS), `STT's ONNX runtime path (${new URL(sttEnv.STT_WASM_PATHS).hostname}) is in connect-src`);
  assert(get('script-src').includes(new URL(sttEnv.STT_WASM_PATHS).origin), "STT's ONNX runtime host is in script-src (issue #274 moves it local)");
  // The exact https hosts the vendored Kokoro bundle names, compared whole (never a substring).
  const kokoro = fs.readFileSync(path.join(RENDERER, 'vendor', 'kokoro.web.js'), 'utf8');
  const kokoroHosts = new Set([...kokoro.matchAll(/https:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase()));
  assert(kokoroHosts.has('huggingface.co'), 'the vendored Kokoro bundle downloads from huggingface.co');
  // TTS loads its ONNX runtime from jsdelivr too (renderer/tts.js), so moving STT's runtime local
  // (issue #274) does not by itself free jsdelivr from the policy.
  assert(kokoroHosts.has('cdn.jsdelivr.net'), 'the vendored Kokoro bundle loads its ONNX runtime from cdn.jsdelivr.net');
  assert(hostAllowed(connect, 'https://cdn.jsdelivr.net/'), "Kokoro's ONNX runtime host is in connect-src");
  assert(new Set(get('script-src')).has(new URL('https://cdn.jsdelivr.net/').origin), "Kokoro's ONNX runtime host is in script-src");
  assert(hostAllowed(connect, 'https://huggingface.co/'), 'huggingface.co is in connect-src');

  section('Frames, plugins, <base> and form posts are refused');
  for (const name of ['frame-src', 'object-src', 'base-uri', 'form-action']) {
    assert(JSON.stringify(get(name)) === JSON.stringify(["'none'"]), `${name} is 'none'`);
  }
  assert(!get('script-src').some((s) => /^'unsafe-(eval|inline)'$/i.test(s) || s === '*' || /^https?:$/i.test(s)),
    "script-src allows no 'unsafe-eval', 'unsafe-inline', '*' or bare scheme");
  assert(JSON.stringify([...get('script-src')].sort()) === JSON.stringify([...SCRIPT_SOURCES].sort()),
    `script-src is exactly ${SCRIPT_SOURCES.join(' ')}`);
  assert(JSON.stringify(get('default-src')) === JSON.stringify(["'self'"]), "default-src is 'self'");

  section("Nothing in the renderer needs what the policy refuses");
  const offenders = [];
  const files = rendererFiles(RENDERER);
  // A floor, so a drift in the folder layout or the filter can't make the scan pass on nothing.
  assert(files.length >= 20, `the scan reads the renderer's own files (${files.length} found, at least 20 expected)`);
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    // Comments may name these elements; only code and markup count. The line-comment strip is
    // rough (a "//" inside a string can cut the rest of that line), which can only hide a use,
    // never invent one; the createElement scan of vendor/ below needs no stripping.
    const text = file.endsWith('.js')
      ? raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
      : stripHtmlComments(raw);
    const rel = path.relative(__dirname, file).replace(/\\/g, '/');
    if (/<(iframe|frame|object|embed|form|base)\b/i.test(text)) offenders.push(`${rel}: an <iframe>, <object>, <embed>, <form> or <base> element`);
    if (/createElement\(\s*['"`](iframe|frame|object|embed|form|base)['"`]/i.test(text)) offenders.push(`${rel}: creates an iframe, object, embed, form or base element`);
  }
  const vendorDir = path.join(RENDERER, 'vendor');
  for (const name of fs.readdirSync(vendorDir).filter((n) => n.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(vendorDir, name), 'utf8');
    if (/createElement\(\s*['"`](iframe|frame|object|embed|form|base)['"`]/i.test(text)) offenders.push(`renderer/vendor/${name}: creates an iframe, object, embed, form or base element`);
  }
  assert(offenders.length === 0, `no renderer file uses frames, plugins, forms or <base>${offenders.length ? `: ${offenders.join('; ')}` : ''}`);

  process.stdout.write(`\nrenderer-csp: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((err) => {
  process.stderr.write(`  ✗ FAIL: ${err && err.stack ? err.stack : err}\n`);
  process.exitCode = 1;
});
