'use strict';
// Run: node app/no-undef.test.js
//
// Every shipped app file uses only names something defines. ESLint's no-undef rule, alone, over
// every tracked .js file Mako ships (tests, test helpers, fixtures, e2e tools and harnesses are not
// shipped). One undefined name, `execFile` in main.js's 'worktree-branch-status' handler, kept
// every agent's branch status red from 2026-12-09 to 2026-12-23 while CI was green (#760). This
// suite fails on that main.js. Record: docs/decisions/OSS-no-undef.md.
//
// Three kinds of file, each with its own globals:
//   - main-process and other Node files: Node's globals (`globals` package, `node`).
//   - renderer classic scripts (every file under renderer/ that is not an ES module, plus the two
//     root files the renderer also loads): the browser's globals, `module` (each guards its
//     CommonJS export with `typeof module`), the names preload.js exposes, the vendor bundles'
//     names, and every name another renderer classic script declares at its top level or assigns
//     to `window.` (classic scripts share one global scope).
//   - renderer ES modules (tts.js, stt.js, shark-renderer.js and what they import): the same.
// Inline `eslint-disable` and `/* global */` comments are ignored, so a file cannot opt out: a
// new global goes in this file's lists, where a review sees it.

const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');
const globals = require('globals');

const APP = __dirname;
let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// ---- Which files ship ------------------------------------------------------------------------
const SKIP_DIRS = new Set([
  'node_modules', 'vendor', '.git', '.worktrees', 'dist', 'source-material',
  'test-fixtures', 'test-helpers', 'fixtures', 'e2e',
]);
function isShipped(rel) {
  return rel.endsWith('.js') && !rel.endsWith('.test.js') && !rel.endsWith('-harness.js');
}
function shippedFiles() {
  const out = [];
  (function walk(dir, prefix) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), `${prefix}${e.name}/`); }
      else if (e.isFile() && isShipped(prefix + e.name)) out.push(prefix + e.name);
    }
  })(APP, '');
  return out.sort();
}

// Root files the renderer loads as classic scripts as well as main requiring them: index.html's
// `../task-name.js` and app.js's DOCKVIEW_SCRIPTS `../dockview-layout-policy.js`. They get Node's
// and the renderer's globals, since both processes run them.
const RENDERER_SHARED_ROOT_FILES = ['task-name.js', 'dockview-layout-policy.js'];

// Names the vendor bundles in renderer/vendor/ and node_modules/dockview put on `window`, with the
// file that must set each one (checked below, so a removed bundle takes its name with it).
const VENDOR_GLOBALS = {
  Terminal: 'renderer/vendor/xterm.js',
  FitAddon: 'renderer/vendor/addon-fit.js',
  WebLinksAddon: 'renderer/vendor/addon-web-links.js',
  Unicode11Addon: 'renderer/vendor/addon-unicode11.js',
  WebglAddon: 'renderer/vendor/addon-webgl.js',
};

// Renderer files that may name `require`, and why. The renderer has no Node, so anywhere else it is
// a bug.
const RENDERER_REQUIRE_ALLOWED = {
  'renderer/dockview-prototype.js': 'resolveDependency calls require only when isCommonJS (its tests load it under Node)',
};

const read = (rel) => fs.readFileSync(path.join(APP, rel), 'utf8');
const isModule = (code) => /^\s*(?:import\s*[\w{*'"]|export\s)/m.test(code);
const isRenderer = (rel) => rel.startsWith('renderer/') || RENDERER_SHARED_ROOT_FILES.includes(rel);

const linter = new Linter({ configType: 'flat' });
function lint(code, rel, { sourceType, globalNames }) {
  return linter.verify(code, [{
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType, globals: globalNames },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    rules: { 'no-undef': 'error' },
  }], rel);
}

// Top-level names a classic script declares (they join the page's shared global scope).
function topLevelNames(code, rel) {
  const msgs = lint(code, rel, { sourceType: 'script', globalNames: {} });
  const fatal = msgs.find((m) => m.fatal);
  if (fatal) throw new Error(`${rel}: cannot parse (${fatal.message})`);
  const scope = linter.getSourceCode().scopeManager.globalScope;
  return scope.variables.filter((v) => v.defs.length > 0).map((v) => v.name);
}

function rendererSharedNames(files) {
  const names = new Map();
  const add = (name, from) => { if (!names.has(name)) names.set(name, from); };
  for (const m of read('preload.js').matchAll(/exposeInMainWorld\(\s*['"]([A-Za-z_$][\w$]*)['"]/g)) add(m[1], 'preload.js');
  for (const [name, file] of Object.entries(VENDOR_GLOBALS)) add(name, file);
  for (const rel of files.filter(isRenderer)) {
    const code = read(rel);
    // `window.x =`, and the UMD wrappers' `global.x =` / `root.x =` (their parameter is window).
    for (const m of code.matchAll(/\b(?:window|globalThis|self|global|root)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) add(m[1], rel);
    if (!isModule(code)) for (const n of topLevelNames(code, rel)) add(n, rel);
  }
  return names;
}

function globalsFor(rel, shared) {
  const node = { ...globals.node };
  const renderer = { ...globals.browser, module: 'readonly' };
  for (const n of shared.keys()) renderer[n] = 'readonly';
  if (RENDERER_SHARED_ROOT_FILES.includes(rel)) return { ...node, ...renderer };
  if (RENDERER_REQUIRE_ALLOWED[rel]) renderer.require = 'readonly';
  return isRenderer(rel) ? renderer : node;
}
function sourceTypeFor(rel, code) {
  if (isModule(code)) return 'module';
  return isRenderer(rel) && !RENDERER_SHARED_ROOT_FILES.includes(rel) ? 'script' : 'commonjs';
}

function undefinedNames(rel, code, shared) {
  return lint(code, rel, { sourceType: sourceTypeFor(rel, code), globalNames: globalsFor(rel, shared) })
    // Only no-undef and parse errors: noInlineConfig's own notes about ignored comments are not.
    .filter((m) => m.fatal || m.ruleId === 'no-undef')
    .map((m) => `${rel}:${m.line}:${m.column} ${m.fatal ? 'parse error: ' : ''}${m.message}`);
}

// ---- The suite -------------------------------------------------------------------------------
const files = shippedFiles();
const shared = rendererSharedNames(files);

console.log('no-undef: the file set is the real one');
assert(files.length >= 150, `at least 150 shipped files are checked (got ${files.length})`);
for (const must of ['main.js', 'preload.js', 'renderer/app.js', 'renderer/tts.js', 'composer/dispatch-server.js', 'pane-status/pane-status-ipc.js']) {
  assert(files.includes(must), `${must} is checked`);
}
assert(!files.some((f) => f.endsWith('.test.js') || f.startsWith('e2e/') || f.includes('/vendor/')), 'no test, e2e tool or vendor bundle is in the set');

console.log('no-undef: the pins match docs/decisions/OSS-no-undef.md');
{
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json')).packages;
  const record = fs.readFileSync(path.join(APP, '..', 'docs', 'decisions', 'OSS-no-undef.md'), 'utf8');
  for (const name of ['eslint', 'globals']) {
    const want = pkg.devDependencies && pkg.devDependencies[name];
    const got = lock[`node_modules/${name}`] || {};
    assert(/^\d+\.\d+\.\d+$/.test(want || ''), `${name} is an exact devDependency pin (${want})`);
    assert(got.version === want && got.dev === true, `the lockfile installs ${name} ${want} as a dev package`);
    assert(record.includes(`| \`${name}\` | ${want} `) && record.includes(got.integrity), `the record names ${name} ${want} and its lockfile integrity`);
  }
}

console.log('no-undef: every name the renderer shares has a real source');
const indexHtml = read('renderer/index.html');
const appJs = read('renderer/app.js');
assert(indexHtml.includes('<script src="../task-name.js"></script>'), 'index.html loads ../task-name.js as a classic script');
assert(appJs.includes("'../dockview-layout-policy.js'"), "app.js's DOCKVIEW_SCRIPTS loads ../dockview-layout-policy.js");
for (const [name, file] of Object.entries(VENDOR_GLOBALS)) {
  assert(read(file).includes(`.${name}=`), `${file} sets ${name}`);
}
for (const n of ['cc', 'ccDockview', 'ccPaneStatus', 'ccAdmission']) assert(shared.get(n) === 'preload.js', `preload.js exposes ${n}`);
assert(shared.get('agentDom') === 'renderer/agent-dom.js', 'a name a renderer script assigns to window is shared');
assert(shared.get('branchStatusView') === 'renderer/branch-status-view.js', "a name a UMD wrapper assigns to its global parameter is shared");
for (const rel of Object.keys(RENDERER_REQUIRE_ALLOWED)) assert(/\brequire\(/.test(read(rel)), `${rel} still names require (else drop its allowance)`);

console.log('no-undef: no shipped file uses a name nothing defines');
const problems = [];
for (const rel of files) problems.push(...undefinedNames(rel, read(rel), shared));
assert(problems.length === 0, `no undefined names in ${files.length} shipped files${problems.length ? `:\n      ${problems.join('\n      ')}` : ''}`);

console.log('no-undef: it still catches what it is for (planted breaks)');
{
  // The 2026-12-09 regression's shape: main.js calls a bare execFile nothing defines.
  const planted = `${read('main.js')}\nfunction plantedBranchStatus() { return execFile('git', ['status']); }\n`;
  const got = undefinedNames('main.js', planted, shared);
  assert(got.length === 1 && /'execFile' is not defined/.test(got[0]), `a bare execFile in main.js is caught (got ${JSON.stringify(got)})`);
}
{
  const planted = `${read('main.js')}\ndocument.title = 'x';\n`;
  const got = undefinedNames('main.js', planted, shared);
  assert(got.length === 1 && /'document' is not defined/.test(got[0]), 'a browser name in a main-process file is caught');
}
{
  const planted = `${read('renderer/app.js')}\nfunction plantedTypo() { return agentDomm.render(); }\n`;
  const got = undefinedNames('renderer/app.js', planted, shared);
  assert(got.length === 1 && /'agentDomm' is not defined/.test(got[0]), 'a misspelt shared name in a renderer script is caught');
}
{
  const planted = `${read('renderer/app.js')}\nconst fsPlanted = require('fs');\n`;
  const got = undefinedNames('renderer/app.js', planted, shared);
  assert(got.length === 1 && /'require' is not defined/.test(got[0]), 'require in a renderer script is caught (the renderer has no Node)');
}
{
  const planted = `/* eslint-disable no-undef */\n/* global execFile */\n${read('main.js')}\nexecFile('git');\n`;
  const got = undefinedNames('main.js', planted, shared);
  assert(got.length === 1, 'an inline eslint-disable or global comment cannot hide one');
}

console.log(`\nno-undef: ${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
