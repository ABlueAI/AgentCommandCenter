'use strict';

// S80 part 2, step 3b (renderer half): a Composer lane's pane. Main asks the window with
// `composer-lane-open` ({ request_id, label }); the renderer opens a plain Claude pane and names the
// request back to pty-start with only the terminal size (app/composer/lane-pty-start.js builds the
// launch in main). app.js can't run outside Electron, so its function is cut from the source and run
// with stand-ins, and the preload bridge is run with a fake ipcRenderer.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').split('\r\n').join('\n');
const APP = read('renderer/app.js');
const PRELOAD = read('preload.js');
const ID = 'a'.repeat(32);
// Objects made inside a vm context have that context's prototypes, so compare them as plain data.
const plain = (v) => JSON.parse(JSON.stringify(v));

function laneOpener() {
  const start = APP.indexOf('const COMPOSER_LANE_REQUEST =');
  const end = APP.indexOf('async function openInAppTerminal(', start);
  assert.ok(start !== -1 && end > start, 'app.js defines openComposerLane before openInAppTerminal');
  const opened = [];
  const logs = [];
  const ctx = { openInAppTerminal: (o) => { opened.push(o); return 'pane'; }, appendLog: (l) => logs.push(l) };
  vm.runInNewContext(`${APP.slice(start, end)}\nthis.openComposerLane = openComposerLane;`, ctx);
  return { open: ctx.openComposerLane, opened, logs };
}

test('a lane request opens a plain Claude pane naming the request, with nothing that decides what runs', () => {
  const r = laneOpener();
  assert.equal(r.open({ request_id: ID, label: 't1 / l1' }), 'pane');
  assert.deepEqual(plain(r.opened), [{ cli: 'claude', title: 'Composer · t1 / l1', laneRequestId: ID }]);
  assert.deepEqual(r.logs, []);
});

test('a label is shortened and loses control characters; a missing one says lane', () => {
  const r = laneOpener();
  r.open({ request_id: ID, label: `x\x1b[31m${'y'.repeat(200)}` });
  assert.equal(r.opened[0].title.length, 'Composer · '.length + 80);
  assert.ok(!/[\x00-\x1f]/.test(r.opened[0].title));
  r.open({ request_id: ID });
  assert.equal(r.opened[1].title, 'Composer · lane');
});

test('a request without a valid id opens nothing and says so in Logs', () => {
  for (const bad of [null, 'x', [], {}, { request_id: 'A'.repeat(32) }, { request_id: ID + '0' }, { request_id: 5 }]) {
    const r = laneOpener();
    assert.equal(r.open(bad), null, JSON.stringify(bad));
    assert.equal(r.opened.length, 0);
    assert.match(r.logs[0], /refused/);
  }
});

test('openInAppTerminal sends a lane pane only its size and the request id, and every other pane as before', () => {
  const body = APP.slice(APP.indexOf('async function openInAppTerminal('));
  assert.match(body, /const laneRequestId = typeof opts\.laneRequestId === 'string' \? opts\.laneRequestId : null;/);
  // After #750 (S96) the apps pane's open comes first; a lane pane is the second branch.
  assert.match(body, /const startResult = appsPane\r?\n    \? cc\.appsPaneOpen\(id, \{ repo: appsPane\.repo, cols: term\.cols, rows: term\.rows \}\)\r?\n    : laneRequestId \? cc\.ptyStartLane\(id, laneRequestId, \{ cols: term\.cols, rows: term\.rows \}\)\r?\n    : cc\.ptyStart\(id, \{ cwd: worktree,/);
  assert.match(APP, /if \(typeof cc\.onComposerLaneOpen === 'function'\) cc\.onComposerLaneOpen\(openComposerLane\);\n\s+else appendLog\(/,
    'the listener is wired, and a missing bridge is said in Logs');
});

test('the preload bridge sends pty-start only cols and rows, the pane id and the request id', () => {
  const calls = [];
  const listeners = {};
  let api = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (name, obj) => { if (name === 'cc') api = obj; } },
    ipcRenderer: {
      invoke: (...a) => { calls.push(a); return Promise.resolve(); },
      send: () => {},
      on: (ch, fn) => { listeners[ch] = fn; },
    },
  };
  const ctx = { require: (m) => (m === 'electron' ? electron : require(m)), process, console, module: {}, exports: {} };
  vm.runInNewContext(PRELOAD, ctx);
  assert.ok(api, 'preload exposes cc');
  api.ptyStartLane('pty3', ID, { cols: 100, rows: 40, cwd: '/x', model: 'haiku' });
  assert.deepEqual(plain(calls[0]), ['pty-start', { cols: 100, rows: 40 }, 'pty3', ID]);
  const got = [];
  api.onComposerLaneOpen((m) => got.push(m));
  listeners['composer-lane-open']({ sender: 'main' }, { request_id: ID, label: 'l' });
  assert.deepEqual(plain(got), [{ request_id: ID, label: 'l' }], 'the callback never sees the IPC event');
});

console.log(`composer-lane-open: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
