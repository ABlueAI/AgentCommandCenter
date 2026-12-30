'use strict';
// Run: node app/composer/composer-pane.test.js
//
// S80 part 2c (a): the Composer pane's locked start command and its restart after a crash, with a
// stand-in Composer app, PTY start and clock. Off unless settings.json says exactly true.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('./composer-pane');
const { AGENT_DENY_RULES, triageAgents } = require('./triage-helper');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

const SID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const MCP = JSON.stringify({ mcpServers: { 'mako-dispatch': { type: 'stdio', command: '/usr/bin/node', args: ['/m/dispatch-shim.js'] } } });
const good = { mcpConfig: MCP, settingsFile: '/u/composer/settings.json', roleFile: '/m/app/composer/composer.md', vault: '/v', sessionId: SID, platform: 'linux' };

test('the start command is the locked line, flag for flag', () => {
  assert.deepEqual(cp.composerLaunchArgs(good), [
    '--restricted',
    '--tools', 'Read,Grep,Glob,Agent',
    '--agents', triageAgents(cp.MODEL),
    '--strict-mcp-config', '--mcp-config', MCP,
    '--settings', '/u/composer/settings.json',
    '--add-dir', '/v',
    '--model', 'claude-opus-5-5',
    '--effort', 'high',
    '--session-id', SID,
    '--append-system-prompt-file', '/m/app/composer/composer.md',
  ]);
  const args = cp.composerLaunchArgs(good);
  for (const never of ['-p', '--print', '--dangerously-skip-permissions', '--permission-mode', '--allowedTools']) {
    assert.ok(!args.includes(never), `${never} is never in it`);
  }
});

test('a start command that would be looser is refused', () => {
  const bad = [
    { mcpConfig: JSON.stringify({ mcpServers: { 'mako-dispatch': {}, other: {} } }) },
    { mcpConfig: JSON.stringify({ mcpServers: { other: {} } }) },
    { mcpConfig: 'not json' },
    { mcpConfig: 'x'.repeat(9000) },
    { sessionId: 'abc' },
    { settingsFile: 'relative.json' },
    { vault: '' },
    { roleFile: '/m/role\n--dangerously-skip-permissions' },
  ];
  for (const b of bad) assert.throws(() => cp.composerLaunchArgs({ ...good, ...b }), TypeError, JSON.stringify(b).slice(0, 60));
  assert.ok(cp.composerLaunchArgs({ ...good, platform: 'win32', settingsFile: 'C:\\u\\s.json', vault: 'D:\\vault', roleFile: 'C:\\m\\composer.md' }).includes('D:\\vault'));
});

test('its settings deny the editing, shell and web tools and allow only the dispatch tools', () => {
  const s = cp.composerSettings();
  assert.deepEqual(s.permissions.allow, ['mcp__mako-dispatch__*']);
  const { PHRASE_DENY_RULES } = require('./safe-phrase');
  assert.deepEqual(s.permissions.deny, ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch', ...AGENT_DENY_RULES, ...PHRASE_DENY_RULES]);
  assert.ok(PHRASE_DENY_RULES.length > 0, '[T14] the Composer pane denies reading or editing the safe-phrase hash file');
  assert.deepEqual(Object.keys(s.permissions).sort(), ['allow', 'deny', 'denyInsteadOfPrompting']);
  assert.deepEqual(Object.keys(s), ['permissions']);
  assert.equal(s.permissions.denyInsteadOfPrompting, true);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, 'plain JSON');
});

test('the window can\'t save the setting: it is not one of main.js\'s SETTING_KEYS', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const keys = /const SETTING_KEYS = new Set\(\[([\s\S]*?)\]\);/.exec(main);
  assert.ok(keys, 'SETTING_KEYS found');
  assert.ok(!keys[1].includes(cp.COMPOSER_PANE_SETTING));
});

test('it is off unless the setting is exactly true', () => {
  for (const v of [undefined, false, 'true', 1, {}]) assert.equal(cp.isOn({ [cp.COMPOSER_PANE_SETTING]: v }), false, String(v));
  assert.equal(cp.isOn(null), false);
  assert.equal(cp.isOn({ [cp.COMPOSER_PANE_SETTING]: true }), true);
});

function rig(over) {
  const calls = { started: [], opened: [], closed: [], logs: [] };
  let n = 0;
  let t = 0;
  const timers = [];
  const settings = { projectsRoot: '/p', [cp.COMPOSER_PANE_SETTING]: true };
  const startResults = [];
  const deps = {
    readSettings: () => settings,
    composerApp: {
      start: async () => ({ ok: true }),
      openPane: (id) => { calls.opened.push(id); return { ok: true, env: { MAKO_DISPATCH_PANE_REF: `tok-${id}` } }; },
      closePane: (id) => { calls.closed.push(id); return true; },
      mcpConfig: ({ nodePath, shimPath }) => ({ mcpServers: { 'mako-dispatch': { type: 'stdio', command: nodePath, args: [shimPath] } } }),
    },
    reservePaneId: () => `pty${++n}`,
    mintSessionId: () => crypto.randomUUID(),
    prepare: async () => ({ nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: '/u/s.json', roleFile: '/m/composer.md', vault: '/v', cwd: '/m' }),
    startPane: async (o) => { calls.started.push(o); return startResults.length ? startResults.shift() : { ok: true }; },
    isPaused: () => false,
    log: (l) => calls.logs.push(l),
    platform: 'linux',
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    ...(over || {}),
  };
  const pane = cp.createComposerPane(deps);
  return { pane, calls, settings, timers, startResults, advance: (ms) => { t += ms; }, fire: async () => { const h = timers.shift(); h.fn(); await new Promise((r) => setImmediate(r)); return h.ms; } };
}

test('off by default: nothing starts and no token is made', async () => {
  const r = rig();
  delete r.settings[cp.COMPOSER_PANE_SETTING];
  const res = await r.pane.start();
  assert.deepEqual(res, { ok: false, reason: 'off' });
  assert.equal(r.calls.started.length, 0);
  assert.equal(r.calls.opened.length, 0);
  assert.equal(r.pane.status().state, 'off');
});

test('on: one pane with its own token, its locked line and the role file', async () => {
  const r = rig();
  const res = await r.pane.start();
  assert.deepEqual(res, { ok: true, paneId: 'pty1' });
  assert.equal(r.calls.started.length, 1);
  const s = r.calls.started[0];
  assert.equal(s.paneId, 'pty1');
  assert.deepEqual(s.env, { MAKO_DISPATCH_PANE_REF: 'tok-pty1' });
  assert.equal(s.cwd, '/m');
  assert.equal(s.args[0], '--restricted');
  assert.equal(s.args[s.args.indexOf('--append-system-prompt-file') + 1], '/m/composer.md');
  assert.ok(!r.calls.logs.some((l) => l.includes('tok-')), 'no token is logged');
  assert.deepEqual(await r.pane.start(), { ok: true, paneId: 'pty1' }, 'a second start answers the running pane');
  assert.equal(r.calls.started.length, 1);
});

test('a crash restarts it with a fresh pane and token; the old token is revoked at once', async () => {
  const r = rig();
  await r.pane.start();
  assert.equal(r.pane.onExit('pty9', 1), false, 'another pane\'s exit is ignored');
  assert.equal(r.pane.onExit('pty1', 1), true);
  assert.deepEqual(r.calls.closed, ['pty1']);
  assert.equal(r.pane.status().state, 'waiting-to-restart');
  assert.equal(await r.fire(), 2000);
  assert.equal(r.pane.status().state, 'running');
  assert.equal(r.calls.started[1].paneId, 'pty2');
  assert.deepEqual(r.calls.started[1].env, { MAKO_DISPATCH_PANE_REF: 'tok-pty2' });
  const sid = (a) => a[a.indexOf('--session-id') + 1];
  assert.notEqual(sid(r.calls.started[0].args), sid(r.calls.started[1].args), 'a fresh session id');
});

test('a restart that fails leaves it failed, with no further timer', async () => {
  const r = rig();
  await r.pane.start();
  r.startResults.push({ ok: false, reason: 'node-pty failed' });
  r.pane.onExit('pty1', 1);
  await r.fire();
  assert.equal(r.pane.status().state, 'failed');
  assert.equal(r.timers.length, 0);
  assert.deepEqual(r.calls.closed, ['pty1', 'pty2']);
});

test('the setting turned off while a restart waits: nothing starts', async () => {
  const r = rig();
  await r.pane.start();
  r.pane.onExit('pty1', 1);
  delete r.settings[cp.COMPOSER_PANE_SETTING];
  await r.fire();
  assert.equal(r.pane.status().state, 'off');
  assert.equal(r.calls.started.length, 1);
});

test('an exit main reports before its start resolves revokes the token and restarts', async () => {
  let pane = null;
  const r = rig({ startPane: async (o) => { pane.onExit(o.paneId, 7); return { ok: true }; } });
  pane = r.pane;
  const res = await r.pane.start();
  assert.equal(res.ok, false);
  assert.match(res.reason, /exited as it started \(code 7\)/);
  assert.ok(r.calls.closed.includes('pty1'), 'its token is revoked');
  assert.equal(r.pane.status().state, 'waiting-to-restart');
  assert.equal(r.pane.status().paneId, null);
});

test('a dependency that throws is refused visibly, with no stuck state or lost error', async () => {
  for (const over of [
    { composerApp: { ...rigApp(), start: async () => { throw new Error('listen EACCES'); } } },
    { reservePaneId: () => { throw new Error('no id'); } },
    { composerApp: { ...rigApp(), start: async () => ({ ok: true }), openPane: () => { throw new Error('mint failed'); } } },
  ]) {
    const r = rig(over);
    const res = await r.pane.start();
    assert.equal(res.ok, false);
    assert.match(res.reason, /the start failed/);
    assert.equal(r.pane.status().state, 'failed');
    assert.ok(r.calls.logs.some((l) => /the start failed/.test(l)));
  }
  // A throw on the restart path, too: no unhandled rejection.
  let n = 0;
  const r = rig({ reservePaneId: () => { n += 1; if (n > 1) throw new Error('no id'); return `pty${n}`; } });
  await r.pane.start();
  r.pane.onExit('pty1', 1);
  await r.fire();
  assert.equal(r.pane.status().state, 'failed');
});

test('the started line goes to the ordinary log, not the error log', async () => {
  const infos = [];
  const r = rig({ info: (l) => infos.push(l) });
  await r.pane.start();
  assert.ok(infos.some((l) => /started \(pty1\)/.test(l)));
  assert.ok(!r.calls.logs.some((l) => /started \(pty1\)/.test(l)));
});

test('three restarts in ten minutes, then it stops and says so', async () => {
  const r = rig();
  await r.pane.start();
  const delays = [];
  for (let i = 1; i <= 3; i++) {
    r.pane.onExit(`pty${i}`, 1);
    delays.push(await r.fire());
    r.advance(60000);
  }
  assert.deepEqual(delays, [2000, 10000, 30000]);
  r.pane.onExit('pty4', 1);
  assert.equal(r.timers.length, 0, 'no fourth restart');
  assert.equal(r.pane.status().state, 'failed');
  assert.match(r.pane.status().reason, /stopped 4 times in 10 minutes/);
  assert.ok(r.calls.logs.some((l) => /not restarted/.test(l)));
});

test('crashes spread past the window keep restarting', async () => {
  const r = rig();
  await r.pane.start();
  for (let i = 1; i <= 5; i++) {
    r.pane.onExit(`pty${i}`, 1);
    assert.equal(await r.fire(), 2000, `crash ${i} gets the first delay`);
    r.advance(cp.RESTART_WINDOW_MS + 1);
  }
  assert.equal(r.pane.status().state, 'running');
});

test('stop: no restart, the token is revoked', async () => {
  const r = rig();
  await r.pane.start();
  assert.equal(r.pane.stop(), 'pty1');
  assert.deepEqual(r.calls.closed, ['pty1']);
  assert.equal(r.pane.onExit('pty1', 0), false);
  assert.equal(r.timers.length, 0);
  r.pane.onExit('pty1', 1);
  await r.pane.start();
  assert.equal(r.calls.started.length, 2, 'Blue can start it again');
});

test('a stop while it is starting leaves no pane and no live token', async () => {
  for (const at of ['start', 'prepare', 'startPane']) {
    let release;
    const gate = new Promise((r) => { release = r; });
    const ended = [];
    const over = { endPane: (id) => ended.push(id) };
    if (at === 'start') over.composerApp = { ...rigApp(), start: async () => { await gate; return { ok: true }; } };
    if (at === 'prepare') over.prepare = async () => { await gate; return { nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: '/u/s.json', roleFile: '/m/composer.md', vault: '/v', cwd: '/m' }; };
    if (at === 'startPane') over.startPane = async () => { await gate; return { ok: true }; };
    const r = rig(over);
    const pending = r.pane.start();
    await new Promise((res) => setImmediate(res));
    r.pane.stop();
    release();
    const res = await pending;
    assert.deepEqual(res, { ok: false, reason: 'stopped' }, at);
    assert.equal(r.pane.status().state, 'stopped', at);
    assert.equal(r.pane.status().paneId, null, at);
    if (at === 'startPane') {
      assert.deepEqual(r.calls.closed, ['pty1'], 'its token is revoked');
      assert.deepEqual(ended, ['pty1'], 'the pane that started is ended');
    } else {
      assert.equal(r.calls.started.length, 0, `${at}: no pane is started`);
      assert.equal(r.calls.opened.length, 0, `${at}: no token is made`);
    }
  }
});

test('each failure refuses visibly, and a token made is revoked', async () => {
  const cases = [
    [{ readSettings: () => { throw new Error('Invalid settings.json'); } }, /settings.json could not be read/, 0],
    [{ composerApp: { start: async () => ({ ok: false, reason: 'write_route_not_listening' }) } }, /listeners are not running \(write_route_not_listening\)/, 0],
    [{ prepare: async () => { throw new Error('EACCES'); } }, /could not be prepared \(EACCES\)/, 0],
    [{ prepare: async () => ({ nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: 'rel.json', roleFile: '/m/c.md', vault: '/v', cwd: '/m' }) }, /start command could not be built/, 1],
    [{ startPane: async () => ({ ok: false, reason: 'node-pty failed' }) }, /could not start \(node-pty failed\)/, 1],
    [{ composerApp: { start: async () => ({ ok: true }), openPane: () => ({ ok: false, reason: 'dispatch_not_listening', detail: 'the pipe stopped' }) } }, /no dispatch token \(dispatch_not_listening: the pipe stopped\)/, 0],
    [{ startPane: async () => { throw new Error('boom'); } }, /could not start \(boom\)/, 1],
  ];
  for (const [over, re, closes] of cases) {
    const r = rig(over.composerApp ? { composerApp: { ...rigApp(), ...over.composerApp } } : over);
    const res = await r.pane.start();
    assert.equal(res.ok, false);
    assert.match(res.reason, re);
    assert.equal(r.pane.status().state, 'failed');
    assert.ok(r.calls.logs.some((l) => re.test(l)), 'Logs say why');
    if (!over.composerApp) assert.equal(r.calls.closed.length, closes, `${re}: tokens revoked`);
  }
});
function rigApp() {
  return { openPane: () => ({ ok: true, env: {} }), closePane: () => true, mcpConfig: () => ({ mcpServers: { 'mako-dispatch': {} } }) };
}

// S80 part 3 (docs/COMPOSER-V1.md V10, "Pause means: Mako starts nothing new").
test('Pause all holds the start, and Resume all starts the held pane', async () => {
  let paused = true;
  const r = rig({ isPaused: () => paused });
  assert.deepEqual(await r.pane.start(), { ok: false, reason: 'paused' });
  assert.deepEqual([r.calls.started.length, r.calls.opened.length, r.pane.status().state], [0, 0, 'paused']);
  assert.match(r.pane.status().reason, /Pause all is on; it starts at Resume all/);
  paused = false;
  assert.equal((await r.pane.resumed()).ok, true);
  assert.equal(r.pane.status().state, 'running');
  assert.equal(await r.pane.resumed(), null, 'a running pane is left alone');
  assert.equal(r.calls.started.length, 1);
});

test('Pause all holds the restart after a crash, and the crash still counts after Resume all', async () => {
  let paused = false;
  const r = rig({ isPaused: () => paused });
  await r.pane.start();
  r.pane.onExit('pty1', 1);
  paused = true;
  await r.fire();
  assert.equal(r.pane.status().state, 'paused');
  assert.equal(r.calls.started.length, 1);
  paused = false;
  await r.pane.resumed();
  assert.deepEqual([r.pane.status().state, r.pane.status().restarts, r.calls.started.length], ['running', 1, 2]);
});

test('Resume all during a start starts one pane', async () => {
  let paused = true;
  let go;
  const wait = new Promise((r) => { go = r; });
  const prep = { nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: '/u/s.json', roleFile: '/m/composer.md', vault: '/v', cwd: '/m' };
  let asked = 0;
  // Paused only when asked the second time, after prepare: the start under way is held, then resumed.
  const r = rig({ isPaused: () => { asked += 1; return asked === 2 && paused; }, prepare: async () => { await wait; return prep; } });
  const start = r.pane.start();
  const resumed = r.pane.resumed();
  go();
  assert.deepEqual(await start, { ok: false, reason: 'paused' });
  paused = false;
  assert.equal((await resumed).ok, true);
  assert.deepEqual([r.calls.started.length, r.pane.status().state], [1, 'running']);
});

test('Pause all pressed while the start waits holds it before a token is made', async () => {
  let paused = false;
  const r = rig({ isPaused: () => paused, prepare: async () => { paused = true; return { nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: '/u/s.json', roleFile: '/m/composer.md', vault: '/v', cwd: '/m' }; } });
  assert.deepEqual(await r.pane.start(), { ok: false, reason: 'paused' });
  assert.deepEqual([r.calls.started.length, r.calls.opened.length], [0, 0]);
});

test('a pause that can\'t be read holds the start; a stop or the setting off is not undone by Resume all', async () => {
  for (const isPaused of [() => { throw new Error('no log'); }, () => undefined]) {
    const r = rig({ isPaused });
    assert.deepEqual(await r.pane.start(), { ok: false, reason: 'paused' });
    assert.ok(r.calls.logs.some((l) => l.includes('Pause all could not be read')), 'the error log says so');
    r.pane.stop();
    assert.equal(await r.pane.resumed(), null);
  }
  const off = rig({ isPaused: () => true });
  delete off.settings[cp.COMPOSER_PANE_SETTING];
  await off.pane.start();
  assert.equal(off.pane.status().state, 'off');
  assert.equal(await off.pane.resumed(), null);
});

test('each dependency is required', () => {
  const r = rig();
  assert.ok(r.pane);
  for (const k of ['readSettings', 'reservePaneId', 'mintSessionId', 'prepare', 'startPane', 'isPaused', 'log']) {
    assert.throws(() => cp.createComposerPane({ composerApp: { start() {} }, readSettings() {}, reservePaneId() {}, mintSessionId() {}, prepare() {}, startPane() {}, isPaused() {}, log() {}, [k]: undefined }), new RegExp(k));
  }
  assert.throws(() => cp.createComposerPane({ readSettings() {}, reservePaneId() {}, mintSessionId() {}, prepare() {}, startPane() {}, isPaused() {}, log() {} }), /composerApp/);
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); process.stdout.write(`  ✓ ${name}\n`); passed++; }
    catch (e) { process.stderr.write(`  x FAIL ${name}\n    ${e && e.stack}\n`); failed++; }
  }
  process.stdout.write(`\ncomposer-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
