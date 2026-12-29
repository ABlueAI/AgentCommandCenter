'use strict';

// S80 part 2, step 4b (first piece): lane-receipt.js, the receipt file, environment entry and Stop
// hook of a Composer lane's pane. The hook's settings are checked against receipt-hook.js's own
// receiptHookSettings, and the file against isReceiptFile and receipt-store.js, so the three agree.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { laneReceiptLaunch, withStopHook, withDenyRules, withAllowRules, receiptFileFor, RECEIPTS_FOLDER } = require('./lane-receipt');
const { workerDenyRules, workerCommandRules } = require('./dispatch-policy');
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

// S80 part 2, step 4b (second piece): the launch keeps the Stop hook through S96's apps-off merge, and
// app/main.js wires the pieces for a lane's pane only. The wiring is read from main.js's text, as
// lane-pty-start.test.js reads its own.
test('the apps-off merge keeps the receipt Stop hook and the role\'s own hooks', () => {
  const connectorLaunch = require('../connector-launch');
  const hook = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings;
  const role = { hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'fence' }] }] } };
  const off = connectorLaunch.appsOffLaunch({ settings: withStopHook(role, hook), denyRules: [] });
  assert.deepEqual(off.settings.hooks.Stop, hook.hooks.Stop);
  assert.deepEqual(off.settings.hooks.PreToolUse, role.hooks.PreToolUse);
  assert.equal(off.settings.disableClaudeAiConnectors, true, 'and the apps stay off');
});

// Security review run 1 on #839 (HIGH): a lane's worker carries its tier's deny rules.
test('withDenyRules adds a Tier 1 worker\'s deny rules and keeps every rule already there', () => {
  const role = { permissions: { deny: ['Bash(rm:*)'], allow: ['Read'] }, hooks: { Stop: [] } };
  const merged = withDenyRules(role, workerDenyRules(1));
  assert.equal(merged.permissions.deny[0], 'Bash(rm:*)');
  assert.deepEqual(merged.permissions.allow, ['Read']);
  for (const rule of ['Edit(**/.claude/**)', 'Write(**/.github/**)', 'Edit(**/agent-roles/**)']) assert.ok(merged.permissions.deny.includes(rule), rule);
  assert.deepEqual(role.permissions.deny, ['Bash(rm:*)'], 'the role\'s own settings are not changed');
  assert.equal(new Set(withDenyRules(merged, workerDenyRules(1)).permissions.deny).size, merged.permissions.deny.length, 'a rule is listed once');
  const t3 = withDenyRules(undefined, workerDenyRules(3));
  assert.ok(!t3.permissions.deny.some((r) => /\.claude/.test(r)), 'Tier 3 gets only the safe-phrase rules');
});

test('withDenyRules refuses settings or rules it can\'t merge', () => {
  assert.throws(() => withDenyRules([], ['Edit(x)']), TypeError);
  assert.throws(() => withDenyRules({ permissions: [] }, ['Edit(x)']), TypeError);
  assert.throws(() => withDenyRules({ permissions: { deny: 'x' } }, ['Edit(x)']), TypeError);
  assert.throws(() => withDenyRules({}, []), TypeError);
  assert.throws(() => withDenyRules({}, [''],), TypeError);
});

// S80 part 2c (g): the fixed command list and the never-run commands in a lane's --settings.
test('withAllowRules adds a Tier 1 build\'s fixed command list, and the never-run commands are denied for every tier', () => {
  const lane = { tier: 1, files: ['app/x.js'], branch: 'claude/lane-1' };
  const c = workerCommandRules(lane);
  const settings = withAllowRules(withDenyRules({ permissions: { allow: ['Read'] } }, [...workerDenyRules(1), ...c.deny]), c.allow);
  assert.equal(settings.permissions.allow[0], 'Read', 'a rule already there is kept');
  for (const rule of ['Bash(git commit:*)', 'Bash(git push origin claude/lane-1)', 'Bash(gh pr create --draft:*)']) assert.ok(settings.permissions.allow.includes(rule), rule);
  assert.ok(!settings.permissions.allow.includes('Bash(npm test)'), 'the tests still ask: a test the lane wrote is code it runs');
  for (const rule of ['Bash(gh pr merge:*)', 'Bash(git push origin main:*)', 'Edit(**/.claude/**)']) assert.ok(settings.permissions.deny.includes(rule), rule);
  // What main.js gets today: a lane with only its tier (lane-pty-start.js) asks for every command.
  for (const tier of [1, 2, 3]) {
    const only = workerCommandRules(Object.freeze({ sessionId: null, tier }));
    assert.deepEqual(only.allow, [], `a lane known only by its tier (${tier}) gets no allow rule`);
    const s = withAllowRules(withDenyRules(undefined, [...workerDenyRules(tier), ...only.deny]), only.allow);
    assert.equal(s.permissions.allow, undefined, 'and its settings carry no allow list');
    assert.ok(s.permissions.deny.includes('Bash(gh pr merge:*)') && s.permissions.deny.includes('PowerShell(git push origin main:*)'), `Tier ${tier} never merges or pushes to main`);
  }
  const off = require('../connector-launch').appsOffLaunch({ settings, denyRules: [] });
  for (const rule of c.allow) assert.ok(off.settings.permissions.allow.includes(rule), `the apps-off merge keeps ${rule}`);
  for (const rule of c.deny) assert.ok(off.settings.permissions.deny.includes(rule), `the apps-off merge keeps ${rule}`);
});

test('withAllowRules refuses settings or rules it can\'t merge, and a rule that is also denied', () => {
  assert.throws(() => withAllowRules([], ['Bash(npm test)']), TypeError);
  assert.throws(() => withAllowRules({ permissions: [] }, ['Bash(npm test)']), TypeError);
  assert.throws(() => withAllowRules({ permissions: { allow: 'x' } }, ['Bash(npm test)']), TypeError);
  assert.throws(() => withAllowRules({}, ['']), TypeError);
  assert.throws(() => withAllowRules({}, 'Bash(npm test)'), TypeError);
  assert.throws(() => withAllowRules({ permissions: { deny: ['Bash(npm test)'] } }, ['Bash(npm test)']), TypeError, 'an allow rule a deny would silently override');
  assert.deepEqual(withAllowRules({ a: 1 }, []), { a: 1 }, 'an empty list adds nothing');
});

test('the apps-off merge keeps a lane worker\'s deny rules', () => {
  const connectorLaunch = require('../connector-launch');
  const hook = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings;
  const settings = withDenyRules(withStopHook(undefined, hook), workerDenyRules(2));
  const off = connectorLaunch.appsOffLaunch({ settings, denyRules: [] });
  for (const rule of workerDenyRules(2)) assert.ok(off.settings.permissions.deny.includes(rule), rule);
  assert.deepEqual(off.settings.hooks.Stop, hook.hooks.Stop);
});

test('main.js gives a lane\'s pane, and only it, the receipt file and Stop hook', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
  const start = main.indexOf('function startPtyPane(e, opts, id, lane) {');
  assert.ok(start > 0, 'startPtyPane is there');
  const body = main.slice(start, main.indexOf('\n}\n', start));
  const part = body.indexOf('const laneReceipt = laneReceiptPart(lane, launch, id, definition);');
  const off = body.indexOf('definition = appsOffDefinition(launch, definition);');
  assert.ok(part > 0 && off > part, 'the receipt part comes before the apps-off merge, so its Stop hook is in the one --settings');
  assert.match(body, /if \(!laneReceipt\.ok\) return refuse\(laneReceipt\.reason\);\n  definition = laneReceipt\.definition;/);
  assert.match(body, /laneReceipt: laneReceipt\.env,/, 'buildPtyEnv gets the receipt file');
  const fnStart = main.indexOf('function laneReceiptPart(lane, launch, id, definition) {');
  const fn = main.slice(fnStart, main.indexOf('\n}\n', fnStart));
  assert.match(fn, /if \(!lane\) return \{ ok: true, definition, env: undefined \};/, 'no lane: the definition unchanged, no file');
  assert.match(fn, /launch\.kind !== LAUNCH_KIND\.ROLE \|\| launch\.fenced === true \|\| launch\.videoScout === true\) return \{ ok: false/, 'a lane that isn\'t an unfenced role pane refuses');
  assert.match(fn, /laneReceiptLaunch\(\{ receiptsDir: dir, paneId: id, nodePath: node\.exe, hookPath: receiptHookPath\(\) \}\)/);
  assert.match(fn, /withStopHook\(/);
  assert.match(fn, /const commands = workerCommandRules\(lane\);\n\s+const settings = withAllowRules\(withDenyRules\(\n\s+withStopHook\(definition && definition\.settings \? definition\.settings : undefined, r\.settings\),\n\s+\[\.\.\.workerDenyRules\(lane\.tier\), \.\.\.commands\.deny\]\), commands\.allow\);/, 'the tier\'s deny rules, the never-run commands and the fixed command list join the same settings (S80 part 2c (g))');
  assert.match(fn, /if \(lane\.tier !== 1 && lane\.tier !== 2 && lane\.tier !== 3\) return \{ ok: false, reason: 'lane-tier-missing' \};/, 'a lane with no tier refuses');
  assert.match(fn, /return \{ ok: false, reason: 'lane-receipt-failed' \};/, 'a failure refuses the launch, never a worker with no receipt');
  assert.match(main, /readStore: \(paneId, since\) => laneReceiptStore\(\)\.read\(paneId, since\),/, 'the pane calls read through the store');
  assert.match(main, /fileFor: \(paneId\) => \(lanePaneCalls\.isLanePane\(paneId\) \? receiptFileFor\(laneReceiptsDir\(\), paneId\) : null\),/, 'the store names a file only for a lane pane');
  assert.match(main, /paneCalls: \{ write: lanePaneCalls\.write, status: lanePaneCalls\.status, readReceipt: lanePaneCalls\.readReceipt \},/, 'the Composer gets readReceipt');
  assert.match(main, /fs\.writeFileSync\(file, receiptHookSource, \{ flag: 'wx' \}\);/, 'the hook runs from a fresh copy in user data');
});

console.log(`lane-receipt: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
