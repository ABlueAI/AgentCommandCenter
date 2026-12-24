'use strict';
// Run: node app/pane-exit-note.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { paneExitBeforeOutputLine } = require('./pane-exit-note');

let passed = 0;
function ok(cond, msg) { assert(cond, msg); passed++; console.log('  ok ' + msg); }

ok(paneExitBeforeOutputLine('p3', 'builder', { exitCode: -1 }) ===
  '[pty-start] pane p3 (builder) ended before it printed anything (exit code -1): its terminal may have failed to start. Close the pane and start it again.',
'names the pane, its role and the exit code');
ok(paneExitBeforeOutputLine(7, null, { exitCode: 1 }).startsWith('[pty-start] pane 7 ended before'), 'no role: the pane alone');
ok(paneExitBeforeOutputLine('p1', 'x', undefined).includes('(exit code ?)'), 'no exit event: the code is "?"');
ok(paneExitBeforeOutputLine('a b\nc', 'r\u001b[31m', { exitCode: 2.5 }) .includes('pane ? (?)') &&
  paneExitBeforeOutputLine('a b\nc', 'r', { exitCode: 2.5 }).includes('(exit code ?)'),
'odd ids, roles and codes are shown as "?", never echoed');

// The wiring in pty-start (source check: main.js needs Electron to run).
const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const exitAt = src.indexOf('p.onExit((exit) => {');
const dataAt = src.indexOf('paneHasPrinted = true;');
ok(exitAt !== -1 && dataAt !== -1 && dataAt < exitAt, 'onData marks that the pane printed, before onExit is registered');
const handler = src.slice(exitAt, src.indexOf("win.webContents.send('pty-exit', { id });", exitAt));
ok(/if \(!paneHasPrinted\) \{\s*const line = paneExitBeforeOutputLine\(id, launch\.role, exit\);\s*tlog\(line\);\s*if \(win && !win\.isDestroyed\(\)\) win\.webContents\.send\('main-error', line\);/.test(handler),
  'onExit logs the line and sends it on main-error when the pane never printed');
ok(handler.indexOf('if (!paneHasPrinted)') > handler.indexOf('if (ptys.get(id) !== p) return;'),
  'but not for a pane Blue already closed');
ok(/const \{ paneExitBeforeOutputLine \} = require\('\.\/pane-exit-note'\);/.test(src), 'main.js requires the helper');

const failed = 0; // ok() throws on the first failure, so reaching here means none failed
console.log(`\npane-exit-note: ${passed} passed, ${failed} failed`);
