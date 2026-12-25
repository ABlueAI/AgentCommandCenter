'use strict';
// Run: node app/app-menu.test.js
// Mako's own menu (app/app-menu.js): no item reloads the page or closes the window, so Ctrl+R,
// Ctrl+Shift+R, F5 and Ctrl+W do nothing, while undo, copy, paste, select all and full screen stay.
// main.js is read as text (it can't run outside Electron) to check it sets this menu before the
// window exists. The keys in the real window are checked by app/e2e/menu-keys.js.

const fs = require('fs');
const path = require('path');
const M = require('./app-menu');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

const roles = (t) => {
  const out = [];
  const walk = (items) => { for (const i of items) { if (i.role) out.push(i.role); if (Array.isArray(i.submenu)) walk(i.submenu); } };
  walk(t);
  return out;
};

const t = M.buildMenuTemplate();
const r = roles(t).map((x) => x.toLowerCase());
for (const keep of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'togglefullscreen', 'minimize']) {
  assert(r.includes(keep), `the menu keeps ${keep}`);
}
// Written out here, not read from app-menu.js, so a change there can't loosen this check.
for (const gone of ['reload', 'forcereload', 'close', 'quit', 'toggledevtools', 'filemenu', 'viewmenu', 'windowmenu', 'appmenu']) {
  assert(!r.includes(gone), `the menu has no ${gone}`);
}
assert(!JSON.stringify(t).match(/accelerator/i), 'no item sets its own key (each role brings Electron\'s own)');
assert(M.forbiddenItems(t).length === 0, 'the menu has nothing forbidden');

// The check itself finds a planted reload or close, at any depth, by role or by key.
assert(M.forbiddenItems([{ label: 'View', submenu: [{ role: 'reload' }] }]).join() === 'role reload', 'a planted Reload is found');
assert(M.forbiddenItems([{ label: 'X', submenu: [{ label: 'Y', submenu: [{ role: 'forceReload' }] }] }]).join() === 'role forceReload', 'a planted Force Reload two levels down is found');
assert(M.forbiddenItems([{ role: 'windowMenu' }]).join() === 'role windowMenu', 'Electron\'s ready-made Window menu (it holds Close) is found');
assert(M.forbiddenItems([{ label: 'Go', accelerator: 'Ctrl+W', click() {} }]).join() === 'key Ctrl+W', 'an item claiming Ctrl+W is found');
assert(M.forbiddenItems([{ label: 'Go', accelerator: 'CmdOrCtrl+R', click() {} }]).join() === 'key CmdOrCtrl+R', 'an item claiming Ctrl+R is found');
assert(M.forbiddenItems([{ label: 'Go', accelerator: 'F5', click() {} }]).join() === 'key F5', 'an item claiming F5 is found');

// main.js sets the menu, from this module, before it builds the window.
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const create = main.indexOf('function createWindow() {');
const setAt = main.indexOf('  setMakoMenu();\n', create);
const winAt = main.indexOf('win = new BrowserWindow(', create);
const fn = main.slice(main.indexOf('function setMakoMenu() {'), create);
assert(/const appMenu = require\('\.\/app-menu'\);/.test(main), 'main.js loads app-menu.js');
assert(create > 0 && setAt > create && winAt > setAt, 'main.js sets Mako\'s menu in createWindow, before the window is built');
assert(fn.includes('Menu.setApplicationMenu(Menu.buildFromTemplate(appMenu.buildMenuTemplate()));'), 'setMakoMenu sets the menu built from app-menu.js');
assert(/console\.error\('\[main\] menu: this Electron has no Menu/.test(fn), 'an Electron with no Menu (a test stand-in) is said on main\'s console, not passed over');
assert((main.match(/Menu\.setApplicationMenu\(/g) || []).length === 1, 'main.js sets the menu once, nowhere else');
assert(!/setApplicationMenu\(null\)/.test(main), 'main.js never removes the menu (that would bring no Ctrl+C or Ctrl+V in some fields)');
// The page lists agents a reload left running: main answers through a gated handler.
assert(/handleTrustedIpc\('pty-left-running', /.test(main), 'main.js answers pty-left-running through the trusted-sender gate');
const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
assert(/ptyLeftRunning: \(\) => ipcRenderer\.invoke\('pty-left-running'\)/.test(preload), 'the preload offers ptyLeftRunning with no argument');

process.stdout.write(`\napp-menu: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
