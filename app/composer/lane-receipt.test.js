'use strict';

// S80 part 2, step 4b (first piece): lane-receipt.js, the receipt file, environment entry and Stop
// hook of a Composer lane's pane. The hook's settings are checked against receipt-hook.js's own
// receiptHookSettings, and the file against isReceiptFile and receipt-store.js, so the three agree.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { laneReceiptLaunch, laneWriteHookSettings, withStopHook, withPreToolUseHook, withDenyRules, receiptFileFor, RECEIPTS_FOLDER } = require('./lane-receipt');
const { writeHookSettings, MATCHER: WRITE_MATCHER } = require('./write-hook');
const { workerDenyRules } = require('./dispatch-policy');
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

test('withPreToolUseHook adds the write hook after every PreToolUse hook already there', () => {
  const hook = writeHookSettings(`"${NODE}" "C:\\Users\\blue\\AppData\\Roaming\\mako\\mako-write-hook\\write-hook-ab.js"`);
  const role = {
    hooks: { PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'fence' }] }], Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] },
    permissions: { deny: ['Bash(x)'] },
  };
  const before = JSON.stringify(role);
  const m = withPreToolUseHook(role, hook);
  assert.equal(JSON.stringify(role), before, 'the caller\'s object is not changed');
  assert.equal(m.hooks.PreToolUse.length, 2);
  assert.deepEqual(m.hooks.PreToolUse[0], role.hooks.PreToolUse[0], 'the role\'s own PreToolUse hook stays first');
  assert.deepEqual(m.hooks.PreToolUse[1], hook.hooks.PreToolUse[0]);
  assert.equal(m.hooks.PreToolUse[1].matcher, WRITE_MATCHER);
  assert.deepEqual(m.hooks.Stop, role.hooks.Stop);
  assert.deepEqual(m.permissions, role.permissions);
  assert.deepEqual(withPreToolUseHook(undefined, hook), { hooks: { PreToolUse: [hook.hooks.PreToolUse[0]] } });
  // With the Stop hook and the deny rules, as a lane's one --settings will carry all three.
  const all = withDenyRules(withStopHook(withPreToolUseHook(role, hook), laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings), ['Read(x)']);
  assert.equal(all.hooks.PreToolUse.length, 2);
  assert.equal(all.hooks.Stop.length, 2);
  assert.deepEqual(all.permissions.deny, ['Bash(x)', 'Read(x)']);
});

test('withPreToolUseHook refuses settings it can\'t merge into', () => {
  const hook = writeHookSettings('"C:\\node.exe" "C:\\h.js"');
  assert.throws(() => withPreToolUseHook([], hook), /plain object/);
  assert.throws(() => withPreToolUseHook({ hooks: [] }, hook), /hooks must be a plain object/);
  assert.throws(() => withPreToolUseHook({ hooks: { PreToolUse: {} } }, hook), /PreToolUse hooks must be a list/);
  assert.throws(() => withPreToolUseHook({}, {}), /exactly one PreToolUse entry/);
  assert.throws(() => withPreToolUseHook({}, { hooks: { PreToolUse: [1, 2] } }), /exactly one PreToolUse entry/);
  assert.throws(() => withPreToolUseHook({}, { hooks: { PreToolUse: [hook.hooks.PreToolUse[0]], Stop: [{}] } }), /and nothing else/);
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
  // S80 part 2b, step 3c: the write check's PreToolUse hook joins the same settings, between the
  // Stop hook and the deny rules.
  assert.match(fn, /withDenyRules\(\n\s+withPreToolUseHook\(\n\s+withStopHook\(definition && definition\.settings \? definition\.settings : undefined, r\.settings\),\n\s+laneWriteHookSettings\(\{ nodePath: node\.exe, hookPath: writeHookPath\(\) \}\)\),\n\s+workerDenyRules\(lane\.tier\)\)/, 'the write hook and the tier\'s deny rules join the same settings');
  // S80 part 2b, step 4 (fifth piece): the worker's --mcp-config, from main's own Node and shim
  // paths, on the role definition for the command and environment to read.
  assert.match(fn, /const laneMcpConfigArg = encodeRoleArg\(composerApp\.workerMcpConfig\(\{ nodePath: node\.exe, shimPath: DISPATCH_SHIM \}\)\);\n\s+return \{ ok: true, definition: \{ \.\.\.\(definition \|\| \{ ok: true, roleArg: null \}\), settings, laneMcpConfigArg \}, env: r\.env \};/,
    'the worker\'s --mcp-config joins the lane\'s definition');
  assert.match(main, /const DISPATCH_SHIM = path\.join\(__dirname, 'composer', 'dispatch-shim\.js'\);/, 'the shim is Mako\'s own file');
  assert.match(main, /if \(definition && typeof definition\.laneMcpConfigArg === 'string' && definition\.laneMcpConfigArg\) \{\n\s+cmd \+= ' --mcp-config \$env:' \+ LANE_MCP_CONFIG_ENV;\n\s+\}\n\s+if \(definition && definition\.roleArg\) cmd \+= ' --agents \$env:' \+ ROLE_ARG_ENV;/,
    'the command reads it from main\'s own variable, before --agents and --settings');
  assert.match(fn, /if \(lane\.tier !== 1 && lane\.tier !== 2 && lane\.tier !== 3\) return \{ ok: false, reason: 'lane-tier-missing' \};/, 'a lane with no tier refuses');
  assert.match(fn, /return \{ ok: false, reason: 'lane-receipt-failed' \};/, 'a failure refuses the launch, never a worker with no receipt');
  assert.match(main, /readStore: \(paneId, since\) => laneReceiptStore\(\)\.read\(paneId, since\),/, 'the pane calls read through the store');
  assert.match(main, /fileFor: \(paneId\) => \(lanePaneCalls\.isLanePane\(paneId\) \? receiptFileFor\(laneReceiptsDir\(\), paneId\) : null\),/, 'the store names a file only for a lane pane');
  assert.match(main, /paneCalls: \{ write: lanePaneCalls\.write, status: lanePaneCalls\.status, readReceipt: lanePaneCalls\.readReceipt \},/, 'the Composer gets readReceipt');
  assert.match(main, /fs\.writeFileSync\(file, receiptHookSource, \{ flag: 'wx' \}\);/, 'the hook runs from a fresh copy in user data');
});


// S80 part 2b, step 3c (third piece): the lane worker's write check, from its hook to its token.
test('laneWriteHookSettings is write-hook.js\'s own entry, with both paths checked', () => {
  const w = laneWriteHookSettings({ nodePath: NODE, hookPath: HOOK });
  assert.deepEqual(w, writeHookSettings(`"${NODE}" "${HOOK}"`));
  for (const bad of [undefined, '', 'node.exe', 'C:\\a"b.js', 'C:\\a&b.js', 'C:\\a\nb.js', '%TEMP%\\h.js']) {
    assert.throws(() => laneWriteHookSettings({ nodePath: bad, hookPath: HOOK }), /the node path/, String(bad));
    assert.throws(() => laneWriteHookSettings({ nodePath: NODE, hookPath: bad }), /the write hook path/, String(bad));
  }
  assert.throws(() => laneWriteHookSettings(), /the node path/);
  // It merges as exactly one PreToolUse entry, after the role's own.
  const role = { hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'fence' }] }] } };
  const m = withPreToolUseHook(role, w);
  assert.equal(m.hooks.PreToolUse.length, 2);
  assert.equal(m.hooks.PreToolUse[0].hooks[0].command, 'fence', 'the role\'s fence stays first');
  assert.equal(m.hooks.PreToolUse[1].matcher, WRITE_MATCHER);
});

test('the apps-off merge keeps the write check\'s PreToolUse hook', () => {
  const connectorLaunch = require('../connector-launch');
  const w = laneWriteHookSettings({ nodePath: NODE, hookPath: HOOK });
  const r = laneReceiptLaunch({ receiptsDir: WIN_DIR, paneId: 'pty3', nodePath: NODE, hookPath: HOOK }).settings;
  const settings = withDenyRules(withPreToolUseHook(withStopHook(undefined, r), w), workerDenyRules(1));
  const off = connectorLaunch.appsOffLaunch({ settings, denyRules: [] });
  assert.deepEqual(off.settings.hooks.PreToolUse, w.hooks.PreToolUse);
  assert.deepEqual(off.settings.hooks.Stop, r.hooks.Stop);
  assert.equal(off.settings.disableClaudeAiConnectors, true);
});

test('main.js gives a lane\'s pane, and only it, a write token, and revokes it on every way out', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
  const start = main.indexOf('function startPtyPane(e, opts, id, lane) {');
  const body = main.slice(start, main.indexOf('\n}\n', start));
  const mint = body.indexOf('const laneWriter = lane ? composerApp.openLaneWriter(id) : null;');
  const built = body.indexOf('run = buildAgentCommand(');
  const env = body.indexOf('const ptyEnv = buildPtyEnv({');
  assert.ok(mint > built && env > mint, 'the token is minted after the command is built and before the environment');
  assert.match(body, /if \(laneWriter && laneWriter\.ok !== true\) \{\n    closeAfterFailedSpawn\(admissionBudget, id, admissionLaunch\);\n    return refuseLaunch\('Pane launch', 'lane-writer-refused',/, 'no token: the launch refuses and hands back its claim');
  assert.match(body, /laneWriter: laneWriter \? laneWriter\.env : undefined,/, 'buildPtyEnv gets the token for the lane pane only');
  const spawnFail = body.slice(body.indexOf("tlog('pty-start: pty.spawn FAILED');"), body.indexOf("return refusePty('pty-start', 'spawn-failed');"));
  assert.match(spawnFail, /if \(laneWriter\) composerApp\.closeLaneWriter\(id\);/, 'a failed spawn revokes it');
  const onExit = body.slice(body.indexOf('p.onExit((exit) => {'));
  assert.match(onExit.slice(0, onExit.indexOf('\n  });')), /if \(laneWriter\) composerApp\.closeLaneWriter\(id\);/, 'the worker\'s exit revokes it');
  const rStart = main.indexOf('function retirePtyPane(id, stopReason) {');
  assert.match(main.slice(rStart, main.indexOf('\n}\n', rStart)), /composerApp\.closeLaneWriter\(id\);/, 'an explicit close revokes it');
  assert.match(main, /fs\.writeFileSync\(file, writeHookSource, \{ flag: 'wx' \}\);/, 'the write hook runs from a fresh copy in user data');
  assert.match(main, /const WRITE_HOOK = path\.join\(__dirname, 'composer', 'write-hook\.js'\);/);
});

test('main.js gives a lane\'s pane, and only it, an ask token, and revokes it on every way out', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').split('\r\n').join('\n');
  const start = main.indexOf('function startPtyPane(e, opts, id, lane) {');
  const body = main.slice(start, main.indexOf('\n}\n', start));
  const writer = body.indexOf('const laneWriter = lane ? composerApp.openLaneWriter(id) : null;');
  const mint = body.indexOf('const laneAsker = lane ? composerApp.openLaneAsker(id) : null;');
  const env = body.indexOf('const ptyEnv = buildPtyEnv({');
  assert.ok(writer > 0 && mint > writer && env > mint, 'the ask token is minted after the write token and before the environment');
  assert.match(body, /if \(laneAsker && laneAsker\.ok !== true\) \{\n    composerApp\.closeLaneWriter\(id\);\n    closeAfterFailedSpawn\(admissionBudget, id, admissionLaunch\);\n    return refuseLaunch\('Pane launch', 'lane-asker-refused',/,
    'no ask token: the launch revokes the write token, hands back its claim and refuses');
  assert.match(body, /laneAsker: laneAsker \? laneAsker\.env : undefined,/, 'buildPtyEnv gets the ask token for the lane pane only');
  const spawnFail = body.slice(body.indexOf("tlog('pty-start: pty.spawn FAILED');"), body.indexOf("return refusePty('pty-start', 'spawn-failed');"));
  assert.match(spawnFail, /if \(laneAsker\) composerApp\.closeLaneAsker\(id\);/, 'a failed spawn revokes it');
  const onExit = body.slice(body.indexOf('p.onExit((exit) => {'));
  assert.match(onExit.slice(0, onExit.indexOf('\n  });')), /if \(laneAsker\) composerApp\.closeLaneAsker\(id\);/, 'the worker\'s exit revokes it');
  const rStart = main.indexOf('function retirePtyPane(id, stopReason) {');
  assert.match(main.slice(rStart, main.indexOf('\n}\n', rStart)), /composerApp\.closeLaneAsker\(id\);/, 'an explicit close revokes it');
});

console.log(`lane-receipt: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
