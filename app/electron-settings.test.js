'use strict';
// Run: node app/electron-settings.test.js
//
// S88: Mako's Electron settings against Electron's own security checklist. The rules' names and
// ideas come from Electronegativity 1.10.3 (docs/decisions/OSS-ci-scanner.md); the code is ours.
// It reads the shipped source with ESLint's parser, so a comment or a string can't pass for a
// setting. A setting must be written out in the code: a value it can't read counts as wrong.
// Each rule is first shown a planted bad case it must catch.
//
// Checked elsewhere: the page's content policy (renderer-csp.test.js), what the navigation,
// permission and open-external guards decide (their own tests), Electron's version (ci-hygiene).
// Not checked: that every IPC handler checks its sender, and Electron's fuses (Mako runs from
// node_modules' electron.exe, which this repository doesn't build).

const fs = require('node:fs');
const path = require('node:path');
const { Linter } = require('eslint');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const WINDOWS = new Set(['BrowserWindow', 'BrowserView', 'WebContentsView']);
const MUST_BE = { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false };
const NEVER = {
  webSecurity: false, allowRunningInsecureContent: true, experimentalFeatures: true,
  nodeIntegrationInWorker: true, nodeIntegrationInSubFrames: true, navigateOnDragDrop: true,
};
const SWITCHES = /^(?:no-sandbox|disable-web-security|disable-site-isolation-trials|allow-running-insecure-content|ignore-certificate-errors.*|remote-debugging-.*|remote-allow-origins|enable-blink-features|js-flags)$/;
const GUARDS = ['setWindowOpenHandler', 'will-navigate', 'will-redirect', 'setPermissionRequestHandler', 'setPermissionCheckHandler'];

const linter = new Linter({ configType: 'flat' });
function parse(code, rel) {
  let fatal;
  for (const sourceType of ['script', 'module']) {
    fatal = linter.verify(code, [{ files: ['**/*.js'], languageOptions: { ecmaVersion: 'latest', sourceType } }], rel).find((m) => m.fatal);
    if (!fatal) return linter.getSourceCode().ast;
  }
  throw new Error(`${rel}: cannot parse (${fatal.message})`);
}
function* walk(node) {
  if (!node || typeof node.type !== 'string') return;
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') yield* walk(child);
  }
}
const nameOf = (n) => (n?.type === 'Identifier' ? n.name : n?.type === 'Literal' ? String(n.value) : null);
const calledName = (n) => (n?.type === 'MemberExpression' ? nameOf(n.property) : nameOf(n));
const isNothing = (n) => !n || (n.type === 'Literal' && n.value === null) || nameOf(n) === 'undefined';

// What is wrong in one file: [{ rule, line }].
function problems(code, rel) {
  const out = [];
  const bad = (rule, node) => out.push({ rule, line: node.loc.start.line });
  const guards = new Set();
  let windows = 0;
  for (const n of walk(parse(code, rel))) {
    if (n.type === 'NewExpression' && WINDOWS.has(calledName(n.callee))) {
      windows++;
      const options = n.arguments[0]?.type === 'ObjectExpression' ? n.arguments[0].properties : [];
      const prefs = options.filter((p) => nameOf(p.key) === 'webPreferences').at(-1)?.value;
      if (prefs?.type !== 'ObjectExpression' || [...options, ...prefs.properties].some((p) => p.type !== 'Property' || p.computed)) { bad('webPreferences', n); continue; }
      const values = Object.fromEntries(prefs.properties.map((p) => [nameOf(p.key), p.value.type === 'Literal' ? p.value.value : '(not written out)']));
      for (const [key, want] of Object.entries(MUST_BE)) if (values[key] !== want) bad(key, n);
    }
    if (n.type === 'Property' && !n.computed) {
      const key = nameOf(n.key);
      if (Object.hasOwn(NEVER, key) && n.value.type !== 'AssignmentPattern' && !(n.value.type === 'Literal' && n.value.value === !NEVER[key])) bad(key, n);
      if (key === 'enableBlinkFeatures') bad(key, n);
      if (key === 'bypassCSP' && !(n.value.type === 'Literal' && n.value.value === false)) bad(key, n);
    }
    if (n.type === 'CallExpression') {
      const name = calledName(n.callee), first = n.arguments[0], second = n.arguments[1];
      if (/^append(?:Switch|Argument)$/.test(name) && !(first?.type === 'Literal' && !SWITCHES.test(String(first.value).replace(/^--/, '').split('=')[0]))) bad('commandLine', n);
      if (name === 'setCertificateVerifyProc' && !isNothing(first)) bad(name, n);
      if (['on', 'once', 'addListener'].includes(name)) {
        if (nameOf(first) === 'certificate-error') bad('certificate-error', n);
        if (GUARDS.includes(nameOf(first)) && !isNothing(second)) guards.add(nameOf(first));
      }
      if (GUARDS.includes(name)) { if (isNothing(first)) bad(name, n); else guards.add(name); }
      if (name === 'loadURL' && !(first?.type === 'Literal' && /^(?:https|file):\/\//.test(first.value))) bad('loadURL', n);
      if (name === 'exposeInMainWorld' && [...walk(second)].some((x) => (x.type === 'Property' && nameOf(x.value) === 'ipcRenderer') || x.type === 'SpreadElement' && nameOf(x.argument) === 'ipcRenderer')) bad('exposeInMainWorld', n);
      if (name === 'exposeInMainWorld' && nameOf(second) === 'ipcRenderer') bad('exposeInMainWorld', n);
    }
    if (nameOf(n) === 'ELECTRON_DISABLE_SECURITY_WARNINGS') bad('securityWarnings', n);
  }
  if (windows) for (const g of GUARDS) if (!guards.has(g) && !out.some((p) => p.rule === g)) out.push({ rule: g, line: 1 });
  return { windows, out };
}

function htmlProblems(html) {
  const out = [], live = html.split('<!--').map((p, i) => (i ? p.slice(p.indexOf('-->') + 3) : p)).join('');
  if (/<webview\b/i.test(live)) out.push('webview');
  if (/\ballowpopups\b/i.test(live)) out.push('allowpopups');
  if (/\b(?:src|href|action)\s*=\s*["']?http:/i.test(live)) out.push('http');
  if (!/<meta\s+http-equiv="Content-Security-Policy"/i.test(live)) out.push('no policy');
  return out;
}

// ---- Planted bad cases --------------------------------------------------------------------------
process.stdout.write('\neach rule catches a planted bad case\n');
const GOOD = `
const win = new BrowserWindow({ width: 1, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
win.webContents.setWindowOpenHandler(guard);
win.webContents.on('will-navigate', guard);
win.webContents.on('will-redirect', guard);
session.defaultSession.setPermissionRequestHandler(guard);
session.defaultSession.setPermissionCheckHandler(guard);
contextBridge.exposeInMainWorld('api', { send: (x) => ipcRenderer.send('a', x) });
app.commandLine.appendSwitch('force-color-profile', 'srgb');
`;
const rules = (code) => [...new Set(problems(code, 'planted.js').out.map((p) => p.rule))].join(',');
assert(rules(GOOD) === '' && problems(GOOD, 'planted.js').windows === 1, 'a window set up as the checklist says has no problem');
const swap = (from, to) => { if (!GOOD.includes(from)) throw new Error(`planted case is stale: ${from}`); return GOOD.replace(from, to); };
const PLANTED = [
  ['sandbox', swap('sandbox: true', 'sandbox: false')],
  ['sandbox', swap('sandbox: true, ', '')],
  ['sandbox', swap('sandbox: true', 'sandbox: SANDBOX')],
  ['sandbox', swap('sandbox: true', '/* sandbox: true */ x: 1')],
  ['contextIsolation', swap('contextIsolation: true', 'contextIsolation: false')],
  ['nodeIntegration', swap('nodeIntegration: false', 'nodeIntegration: true')],
  ['webviewTag', swap('webviewTag: false', 'webviewTag: true')],
  ['webPreferences', swap('webviewTag: false', 'webviewTag: false, ...extra')],
  ['webPreferences', GOOD + 'new BrowserWindow(options);'],
  ['webPreferences', GOOD + 'new electron.WebContentsView();'],
  ['webSecurity', swap('webviewTag: false', 'webviewTag: false, webSecurity: false')],
  ['allowRunningInsecureContent', swap('webviewTag: false', 'webviewTag: false, allowRunningInsecureContent: true')],
  ['experimentalFeatures', swap('webviewTag: false', 'webviewTag: false, experimentalFeatures: true')],
  ['nodeIntegrationInWorker', swap('webviewTag: false', 'webviewTag: false, nodeIntegrationInWorker: true')],
  ['nodeIntegrationInSubFrames', swap('webviewTag: false', 'webviewTag: false, nodeIntegrationInSubFrames: true')],
  ['navigateOnDragDrop', swap('webviewTag: false', 'webviewTag: false, navigateOnDragDrop: true')],
  ['enableBlinkFeatures', swap('webviewTag: false', "webviewTag: false, enableBlinkFeatures: 'X'")],
  ['bypassCSP', GOOD + "protocol.registerSchemesAsPrivileged([{ scheme: 'x', privileges: { bypassCSP: true } }]);"],
  ['commandLine', GOOD + "app.commandLine.appendSwitch('no-sandbox');"],
  ['commandLine', GOOD + "app.commandLine.appendArgument('--ignore-certificate-errors-spki-list=x');"],
  ['commandLine', GOOD + 'app.commandLine.appendSwitch(name);'],
  ['setCertificateVerifyProc', GOOD + 'session.defaultSession.setCertificateVerifyProc((r, done) => done(0));'],
  ['certificate-error', GOOD + "app.on('certificate-error', trust);"],
  ['setWindowOpenHandler', swap('win.webContents.setWindowOpenHandler(guard);', '')],
  ['will-navigate', swap("win.webContents.on('will-navigate', guard);", "// win.webContents.on('will-navigate', guard);")],
  ['will-redirect', swap("win.webContents.on('will-redirect', guard);", '')],
  ['setPermissionRequestHandler', swap('setPermissionRequestHandler(guard)', 'setPermissionRequestHandler(null)')],
  ['setPermissionCheckHandler', swap('session.defaultSession.setPermissionCheckHandler(guard);', '')],
  ['loadURL', GOOD + "win.loadURL('http://example.com');"],
  ['loadURL', GOOD + 'win.loadURL(address);'],
  ['exposeInMainWorld', GOOD + "contextBridge.exposeInMainWorld('ipc', ipcRenderer);"],
  ['exposeInMainWorld', GOOD + "contextBridge.exposeInMainWorld('ipc', { raw: ipcRenderer });"],
  ['securityWarnings', GOOD + "process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';"],
];
for (const [rule, code] of PLANTED) assert(rules(code) === rule, `${rule}: caught, and nothing else (got "${rules(code)}")`);
const PAGE = '<meta http-equiv="Content-Security-Policy" content="x"><!-- <webview src="http://x"> --><a href="https://x">x</a>';
assert(htmlProblems(PAGE).length === 0, 'a page with a policy has no problem, and a comment is not markup');
for (const [want, html] of [['webview', `${PAGE}<webview src="x">`], ['allowpopups', `${PAGE}<x allowpopups>`], ['http', `${PAGE}<img src="http://x">`], ['no policy', '<p>x</p>']]) {
  assert(htmlProblems(html).join() === want, `page: ${want} caught`);
}

// ---- Mako itself --------------------------------------------------------------------------------
process.stdout.write('\nMako\'s own settings\n');
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'e2e', 'fixtures', 'test-fixtures', 'test-helpers', 'source-material', '.worktrees', 'e2e-artifacts']);
const files = [];
(function list(dir, prefix) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) list(path.join(dir, e.name), `${prefix}${e.name}/`); }
    else if (/\.(?:js|html)$/.test(e.name) && !/(?:\.test|-harness)\.js$/.test(e.name)) files.push(prefix + e.name);
  }
})(__dirname, '');
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
// A developer's stand-alone script (`npm run prototype:dockview:tripwire`), never loaded by Mako.
const NOT_MAKO = new Set(['dockview-tripwire.js']);
const windowsIn = [], wrong = [];
for (const rel of files.filter((f) => f.endsWith('.js'))) {
  const { windows, out } = problems(read(rel), rel);
  if (NOT_MAKO.has(rel)) continue;
  if (windows) windowsIn.push(`${rel} (${windows})`);
  wrong.push(...out.map((p) => `${rel}:${p.line} ${p.rule}`));
}
assert(files.includes('main.js') && files.includes('preload.js') && files.length > 150, `the shipped files were read (${files.length})`);
assert([...NOT_MAKO].every((f) => !read('main.js').includes(f)), 'the one script left out is not loaded by main.js');
assert(windowsIn.join() === 'main.js (1)', `Mako's one window was found and checked (${windowsIn.join(', ')})`);
assert(wrong.length === 0, `no setting goes against the checklist (${wrong.join('; ') || 'none'})`);
const pages = files.filter((f) => f.endsWith('.html')).map((f) => [f, htmlProblems(read(f))]);
assert(pages.some(([f]) => f === 'renderer/index.html') && pages.every(([, p]) => p.length === 0), `every shipped page is clean (${pages.map(([f, p]) => `${f}: ${p.join(', ') || 'ok'}`).join('; ')})`);

process.stdout.write(`\nelectron-settings: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
