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

// Every build of a provider adapter must be wrapped where it is made, and the factories may only be
// called by name (an alias or a lookup could build one this scan never sees). The dispatch core also
// refuses an unguarded adapter at run time (dispatch-server.js); its tests' escape is test-only.
const BUILD = /\bcreate(?:Claude|Codex)Adapter\s*\(/g;
const WRAPPED_BUILD = /\bguardAdapter\s*\(\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)?create(?:Claude|Codex)Adapter\s*\(/g;
// A plain import names a factory without calling it: `const { createClaudeAdapter } = require(...)`
// or `const createClaudeAdapter = require(...).createClaudeAdapter`. Those don't count as mentions;
// a renaming one (`{ createClaudeAdapter: mk }`, `const mk = require(...).createClaudeAdapter`) does.
const PLAIN_DESTRUCTURE = /\{([^{}]*)\}\s*=\s*require\s*\(/g;
const PLAIN_MEMBER = /\b(?:const|let|var)\s+(create(?:Claude|Codex)Adapter)\s*=\s*require\s*\([^)]*\)\s*\.\s*\1\b/g;
function withoutPlainImports(src) {
  return src
    .replace(PLAIN_MEMBER, '')
    .replace(PLAIN_DESTRUCTURE, (all, names) => all.replace(names, names.replace(/\bcreate(?:Claude|Codex)Adapter\b(?!\s*:)/g, '')));
}
const MENTION = /\bcreate(?:Claude|Codex)Adapter\b/g;
const ESCAPE = /\bunguardedAdaptersForTests\b/;
const READS_ESCAPE = path.join('composer', 'dispatch-server.js'); // where the core reads it
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const count = (re, src) => (src.match(re) || []).length;

function unguardedBuilders(files, read) {
  const bad = [];
  for (const f of files) {
    const rel = path.relative(APP, f);
    if (ALLOWED.has(rel) || rel.includes(`${path.sep}fixtures${path.sep}`)) continue;
    const src = stripComments(read(f));
    const builds = count(BUILD, src);
    if (builds !== count(WRAPPED_BUILD, src)) bad.push(`${rel}: builds a provider adapter without guardAdapter around it`);
    if (count(MENTION, withoutPlainImports(src)) !== builds) bad.push(`${rel}: names an adapter factory without calling it inside guardAdapter (an alias or a lookup)`);
    if (ESCAPE.test(src) && rel !== READS_ESCAPE) bad.push(`${rel}: uses unguardedAdaptersForTests, which only tests may`);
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
  const main = path.join(APP, 'main.js');
  const check = (src) => unguardedBuilders([main], () => src);
  assert.deepEqual(check('const a = guardAdapter(createCodexAdapter(deps), guard, notify);'), []);
  assert.deepEqual(check('const a = createClaudeAdapter(deps);'), ['main.js: builds a provider adapter without guardAdapter around it']);
  assert.equal(check('const a = guardAdapter(createClaudeAdapter(x), g, n);\nconst b = createCodexAdapter(y);').length, 1, 'one wrapped and one bare in a file is caught');
  assert.equal(check('// guardAdapter(\nconst a = createClaudeAdapter(x);').length, 1, 'a guardAdapter in a comment does not count');
  assert.deepEqual(check('const { createClaudeAdapter: mk } = require(\'./composer/adapters\');\nconst a = mk(deps);'),
    ['main.js: names an adapter factory without calling it inside guardAdapter (an alias or a lookup)']);
  assert.deepEqual(check('createDispatchCore({ unguardedAdaptersForTests: true })'), ['main.js: uses unguardedAdaptersForTests, which only tests may']);
  // The ways S80 may really wire it all pass.
  assert.deepEqual(check("const { createClaudeAdapter, createCodexAdapter } = require('./composer/adapters');\nconst a = guardAdapter(createClaudeAdapter(d), g, n);\nconst b = guardAdapter(createCodexAdapter(d), g, n);"), []);
  assert.deepEqual(check("const createClaudeAdapter = require('./composer/adapters').createClaudeAdapter;\nconst a = guardAdapter(createClaudeAdapter(d), g, n);"), []);
  assert.deepEqual(check("const adapters = require('./composer/adapters');\nconst a = guardAdapter(adapters.createClaudeAdapter(d), g, n);"), []);
  // A bare build through the module object, or a renaming import, is still caught.
  assert.equal(check("const adapters = require('./composer/adapters');\nconst a = adapters.createClaudeAdapter(d);").length, 1);
  assert.equal(check("const mk = require('./composer/adapters').createClaudeAdapter;\nconst a = guardAdapter(mk(d), g, n);").length, 1);
});

process.stdout.write(`\nguard-wiring.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
