'use strict';

// S80 part 2, step 4b (first piece): lane-receipt.js, the receipt file, environment entry and Stop
// hook of a Composer lane's pane. The hook's settings are checked against receipt-hook.js's own
// receiptHookSettings, and the file against isReceiptFile and receipt-store.js, so the three agree.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { laneReceiptLaunch, withStopHook, receiptFileFor, RECEIPTS_FOLDER } = require('./lane-receipt');
const { FILE_ENV, isReceiptFile, receiptHookSettings } = require('./receipt-hook');
const { createReceiptStore } = require('./receipt-store');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const WIN_DIR = 'C:\\Users\\blue\\AppData\\Roaming\\mako\\mako-receipts';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const HOOK = 'C:\\Users\\blue\\AppData\\Roaming\\mako\\hooks\\receipt-hook.js';

test('the file is <folder>\\<pane id>.receipt.json, and the hook accepts it', () => {
  const f = receiptFileFor(WIN_DIR, 'pty3');
  assert.equal(f, `${WIN_DIR}\\pty3.receipt.json`);
  assert.ok(isReceiptFile(f));
  assert.equal(receiptFileFor(`${WIN_DIR}\\`, 'pty3'), f, 'a trailing separator is the same folder');
  assert.equal(receiptFileFor('/home/blue/.config/mako/mako-receipts', 'pty3'), '/home/blue/.config/mako/mako-receipts/pty3.receipt.json');
});

test('no file for a folder or pane id that doesn\'t fit', () => {
  for (const [dir, id] of [
    ['mako-receipts', 'pty3'], // relative
    ['C:\\Users\\blue\\other', 'pty3'], // not the receipts folder
    [WIN_DIR, 'PTY3'], [WIN_DIR, '../pty3'], [WIN_DIR, 'pty 3'], [WIN_DIR, ''], [WIN_DIR, 'p'.repeat(65)],
    [null, 'pty3'], [WIN_DIR, 3],
  ]) assert.equal(receiptFileFor(dir, id), null, JSON.stringify([dir, id]));
  assert.equal(RECEIPTS_FOLDER, 'mako-receipts');
});

test('laneReceiptLaunch: the env entry names the file, and the settings are receipt-hook.js\'s own', () => {
  const r = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK });
  assert.deepEqual(Object.keys(r.env), [FILE_ENV]);
  assert.equal(r.env[FILE_ENV], r.file);
  assert.deepEqual(r.settings, receiptHookSettings(`"${NODE}" "${HOOK}"`));
  assert.equal(r.settings.hooks.Stop.length, 1);
});

test('laneReceiptLaunch refuses any part it can\'t use, naming it', () => {
  const ok = { receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK };
  assert.throws(() => laneReceiptLaunch({ ...ok, paneId: 'x y' }), /no receipt file/);
  assert.throws(() => laneReceiptLaunch({ ...ok, receiptsDir: 'C:\\x' }), /no receipt file/);
  assert.throws(() => laneReceiptLaunch(), /no receipt file/);
  for (const bad of ['node.exe', 'C:\\a"b\\node.exe', 'C:\\a\nb', 'C:\\%PATH%\\node.exe', 'C:\\a&b\\node.exe', 'C:\\a|b', '', null]) {
    assert.throws(() => laneReceiptLaunch({ ...ok, nodePath: bad }), /the node path/, String(bad));
    assert.throws(() => laneReceiptLaunch({ ...ok, hookPath: bad }), /the receipt hook path/, String(bad));
  }
});

test('withStopHook adds the Stop hook and keeps every hook already there', () => {
  const hook = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings;
  const role = {
    hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fence' }] }], Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] },
    permissions: { deny: ['Bash(x)'] },
  };
  const before = JSON.stringify(role);
  const m = withStopHook(role, hook);
  assert.equal(JSON.stringify(role), before, 'the caller\'s object is not changed');
  assert.deepEqual(m.hooks.PreToolUse, role.hooks.PreToolUse);
  assert.deepEqual(m.permissions, role.permissions);
  assert.equal(m.hooks.Stop.length, 2);
  assert.deepEqual(m.hooks.Stop[0], role.hooks.Stop[0], 'an existing Stop hook stays first');
  assert.deepEqual(m.hooks.Stop[1], hook.hooks.Stop[0]);
  assert.deepEqual(withStopHook(undefined, hook), { hooks: { Stop: [hook.hooks.Stop[0]] } });
  assert.deepEqual(withStopHook({}, hook).hooks.Stop.length, 1);
});

test('withStopHook refuses settings it can\'t merge into', () => {
  const hook = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings;
  assert.throws(() => withStopHook([], hook), /plain object/);
  assert.throws(() => withStopHook({ hooks: [] }, hook), /hooks must be a plain object/);
  assert.throws(() => withStopHook({ hooks: { Stop: {} } }, hook), /Stop hooks must be a list/);
  assert.throws(() => withStopHook({}, {}), /exactly one Stop entry/);
  assert.throws(() => withStopHook({}, { hooks: { Stop: [1, 2] } }), /exactly one Stop entry/);
});

test('the receipt store reads the file this module names', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-receipt-'));
  const dir = path.join(root, RECEIPTS_FOLDER);
  fs.mkdirSync(dir);
  try {
    const store = createReceiptStore({ fs, fileFor: (id) => receiptFileFor(dir, id) });
    assert.deepEqual(store.read('pty3', '2026-12-24T12:00:00.000Z'), { state: 'none', why: 'not_received' });
    fs.writeFileSync(receiptFileFor(dir, 'pty3'), JSON.stringify({ v: 1, at: '2026-12-24T12:00:01.000Z', state: 'missing' }));
    assert.equal(store.read('pty3', '2026-12-24T12:00:00.000Z').state, 'none', 'a turn with no final message: no receipt');
    fs.rmSync(dir, { recursive: true });
    assert.deepEqual(store.read('pty3', '2026-12-24T12:00:00.000Z'), { state: 'none', why: 'no_receipts_folder' });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

console.log(`lane-receipt: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
