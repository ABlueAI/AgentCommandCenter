'use strict';
// Run: node app/window-away.test.js
// Issue #906: a minimize on Windows leaves the page's document.hidden false, so the shark kept
// drawing in a minimized Mako. Main sends 'window-away' (one boolean) on minimize, restore, hide,
// show, full screen, maximize and focus, the preload passes it on receive-only, and the shark's clock counts it as hidden. The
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
assert(/for \(const ev of WINDOW_AWAY_EVENTS\) win\.on\(ev, sendWindowAway\);/.test(main), 'main sends on every event in its list');
// Measured on Blue's Windows laptop, 2026-12-24: a restore after a minimize from full screen (F11)
// sends enter-full-screen and focus but no restore; from maximized, restore and maximize.
const listMatch = main.match(/const WINDOW_AWAY_EVENTS = (\[[^\]]*\]);/);
const events = listMatch ? JSON.parse(listMatch[1].replace(/'/g, '"')) : [];
for (const ev of ['minimize', 'restore', 'hide', 'show', 'enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize', 'focus']) {
  assert(events.includes(ev), `the list includes ${ev}`);
}
// Each event fires the sender on a stand-in window that records its listeners: a restore from
// full screen (enter-full-screen, then focus, with no restore) sends false and wakes the shark.
{
  const listeners = {};
  const state = { minimized: true };
  const sent = [];
  const w = {
    on: (ev, fn) => { listeners[ev] = fn; },
    isDestroyed: () => false, isMinimized: () => state.minimized, isVisible: () => true,
    webContents: { isDestroyed: () => false, send: (ch, v) => sent.push([ch, v]) },
  };
  const wiring = main.slice(main.indexOf('const WINDOW_AWAY_EVENTS ='), main.indexOf("win.webContents.on('did-finish-load', sendWindowAway);"));
  // eslint-disable-next-line no-new-func
  new Function('win', wiring)(w);
  assert(events.every((ev) => typeof listeners[ev] === 'function'), 'every listed event gets a listener on the window');
  listeners.minimize();
  state.minimized = false;
  listeners['enter-full-screen']();
  listeners.focus();
  assert(JSON.stringify(sent) === '[["window-away",true],["window-away",false],["window-away",false]]', 'a restore from full screen with no restore event still sends false (the shark draws again)');
}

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
const LISTENER = 'cc.onWindowAway((away) => { windowAway = away; if (sharkClock) sharkClock.visibilityChanged(); if (!away && brainStageStale && brainStageOnScreen()) brainRefresh(); });';
const listenAt = app.indexOf(LISTENER);
const firstAwait = app.indexOf('await ', bootAt);
assert(bootAt > 0 && listenAt > bootAt && listenAt < firstAwait, 'boot listens before its first await, and a change wakes or stops the clock');

// Last-look follow-up from PR #955: the brain tab's redraws count a minimized window as hidden
// too, not only the shark. Before this, a minimized Mako on the brain tab still redrew every pane
// on each heartbeat and every 5 seconds, because the check read only document.hidden.
process.stdout.write('\nthe brain tab counts it as hidden\n');
assert(/function brainStageOnScreen\(\) \{ return !document\.hidden && !windowAway && brainTabShowing\(\); \}/.test(app),
  'brainStageOnScreen (every redraw and heartbeat check) counts a minimized window as hidden');
assert(app.indexOf("setInterval(() => { if (brainStageOnScreen()) { brainRefresh(); brainConvoRefresh(); } }, 5000);") > 0,
  "the 5-second timer goes through brainStageOnScreen, so it stops while minimized");
assert(app.indexOf("setInterval(() => { if (brainStageOnScreen()) { brainDailyRefresh(); brainRightRefresh(); } }, 30000);") > 0,
  "the 30-second timer goes through brainStageOnScreen too");
assert(!/setInterval\(\(\) => \{ if \(!document\.hidden && brainTabShowing\(\)\)/.test(app),
  'no brain timer is left on the old check');
assert(listenAt > 0, 'a restore redraws a stage that went out of date while minimized, once');
// windowAway is a let: a call to brainStageOnScreen before its line would throw. Every call is
// inside a function or a listener, and the stage that guards each one is made in boot.
const awayDecl = app.indexOf('let windowAway = false;');
const brainStageMade = app.search(/\n\s+brainStage = /);
assert(awayDecl > 0 && brainStageMade > awayDecl, 'windowAway is declared before the brain stage is made, so no redraw reads it early');

process.stdout.write(`\nwindow-away: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
