'use strict';

// S93: every provider adapter the app builds goes through guardAdapter (guard.js), so no later
// wiring (the Composer's launch, S80) can send a brief unmasked or read a receipt unchecked.
// Today no app file builds one yet; this test bites as soon as one does without the guard.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'vendor', 'dist', 'source-material']);
// Where adapters are defined, wrapped or tested, not built for use.
const ALLOWED = new Set([path.join('composer', 'adapters.js'), path.join('composer', 'llm-guard', 'guard.js')]);

function appFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) appFiles(path.join(dir, e.name), out); continue; }
    if (e.isFile() && e.name.endsWith('.js') && !e.name.endsWith('.test.js')) out.push(path.join(dir, e.name));
  }
  return out;
}

const BUILDS = /\bcreate(?:Claude|Codex)Adapter\s*\(/;

function unguardedBuilders(files, read) {
  const bad = [];
  for (const f of files) {
    const rel = path.relative(APP, f);
    if (ALLOWED.has(rel) || rel.includes(`${path.sep}fixtures${path.sep}`)) continue;
    const src = read(f);
    if (BUILDS.test(src) && !/\bguardAdapter\s*\(/.test(src)) bad.push(rel);
  }
  return bad;
}

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const files = appFiles(APP);
test('the scan reads main.js', () => {
  assert.ok(files.some((f) => f.endsWith(`${path.sep}main.js`)), 'the scan reads main.js');
});
test('no app file builds a provider adapter without guardAdapter', () => {
  assert.deepEqual(unguardedBuilders(files, (f) => fs.readFileSync(f, 'utf8')), [],
    'a file builds a provider adapter without wrapping it in guardAdapter (composer/llm-guard/guard.js)');
});
test('the check catches a builder without the guard and passes one with it', () => {
  const fake = { [path.join(APP, 'main.js')]: 'const a = createClaudeAdapter(deps);' };
  assert.deepEqual(unguardedBuilders(Object.keys(fake), (f) => fake[f]), ['main.js']);
  fake[path.join(APP, 'main.js')] = 'const a = guardAdapter(createCodexAdapter(deps), guard, notify);';
  assert.deepEqual(unguardedBuilders(Object.keys(fake), (f) => fake[f]), []);
});

process.stdout.write(`\nguard-wiring.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
