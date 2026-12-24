'use strict';
// Run: node app/window-away.test.js
// Issue #906: a minimize on Windows leaves the page's document.hidden false, so the shark kept
// drawing in a minimized Mako. Main sends 'window-away' (one boolean) on minimize, restore, hide and
// show, the preload passes it on receive-only, and the shark's clock counts it as hidden. The
// renderer side runs for real in brain-app-integration.test.js; this file checks the wiring in the
// sources and runs main's sender against a stand-in window.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const main = read('main.js');
const preload = read('preload.js');
const app = read(path.join('renderer', 'app.js'));

process.stdout.write('\nmain sends window-away\n');
const start = main.indexOf('const sendWindowAway = () => {');
const end = main.indexOf("win.webContents.on('did-finish-load', sendWindowAway);");
assert(start > 0 && end > start, 'main.js defines sendWindowAway and sends it after each load');
const createAt = main.indexOf('function createWindow()');
assert(createAt > 0 && start > createAt && start < main.indexOf('win.loadFile(ENTRY_PATH);', createAt), 'inside createWindow, before the page loads');
assert(/for \(const ev of \['minimize', 'restore', 'hide', 'show'\]\) win\.on\(ev, sendWindowAway\);/.test(main), 'on minimize, restore, hide and show');

// Run main's sender against a stand-in window: it sends only one boolean, and nothing once the
// window or its page is gone.
const body = main.slice(start, main.indexOf('};', start) + 2);
function fakeWin(o) {
  const sent = [];
  const w = {
    isDestroyed: () => !!o.destroyed, isMinimized: () => !!o.minimized, isVisible: () => o.visible !== false,
    webContents: { isDestroyed: () => !!o.pageGone, send: (ch, v) => sent.push([ch, v]) },
  };
  return { w, sent };
}
function runSender(o) {
  const { w, sent } = fakeWin(o);
  // eslint-disable-next-line no-new-func
  new Function('win', `${body}\nsendWindowAway();`)(w);
  return sent;
}
assert(JSON.stringify(runSender({ minimized: true })) === '[["window-away",true]]', 'minimized: it sends true');
assert(JSON.stringify(runSender({ visible: false })) === '[["window-away",true]]', 'hidden: it sends true');
assert(JSON.stringify(runSender({})) === '[["window-away",false]]', 'shown and not minimized: it sends false');
assert(runSender({ destroyed: true, minimized: true }).length === 0 && runSender({ pageGone: true }).length === 0, 'a closed window or a gone page gets nothing, and nothing throws');

process.stdout.write('\nthe preload passes it on, receive only\n');
assert(/onWindowAway: \(cb\) => ipcRenderer\.on\('window-away', \(_e, away\) => cb\(away === true\)\),/.test(preload), 'preload exposes onWindowAway, which passes only true or false');
assert(!/ipcRenderer\.(send|invoke|sendSync)\('window-away'/.test(preload), 'the page has no way to send on window-away');

process.stdout.write('\nthe shark counts it as hidden\n');
assert(/isHidden: \(\) => document\.hidden \|\| windowAway \|\| !brainTabShowing\(\),/.test(app), "the shark clock's isHidden includes windowAway");
const bootAt = app.indexOf('async function boot() {');
const listenAt = app.indexOf('cc.onWindowAway((away) => { windowAway = away; if (sharkClock) sharkClock.visibilityChanged(); });');
const firstAwait = app.indexOf('await ', bootAt);
assert(bootAt > 0 && listenAt > bootAt && listenAt < firstAwait, 'boot listens before its first await, and a change wakes or stops the clock');

process.stdout.write(`\nwindow-away: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
