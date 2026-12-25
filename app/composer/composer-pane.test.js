'use strict';
// Run: node app/composer/composer-pane.test.js
//
// S80 part 2c (a): the Composer pane's locked start command and its restart after a crash, with a
// stand-in Composer app, PTY start and clock. Off unless settings.json says exactly true.

const assert = require('node:assert/strict');
const cp = require('./composer-pane');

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
  for (const t of ['Edit', 'Write', 'Bash', 'PowerShell', 'WebFetch', 'WebSearch']) assert.ok(s.permissions.deny.includes(t), t);
  assert.equal(s.permissions.denyInsteadOfPrompting, true);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, 'plain JSON');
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
    mintSessionId: () => SID,
    prepare: async () => ({ nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: '/u/s.json', roleFile: '/m/composer.md', vault: '/v', cwd: '/m' }),
    startPane: async (o) => { calls.started.push(o); return startResults.length ? startResults.shift() : { ok: true }; },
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

test('each failure refuses visibly, and a token made is revoked', async () => {
  const cases = [
    [{ readSettings: () => { throw new Error('Invalid settings.json'); } }, /settings.json could not be read/, 0],
    [{ composerApp: { start: async () => ({ ok: false, reason: 'write_route_not_listening' }) } }, /listeners are not running \(write_route_not_listening\)/, 0],
    [{ prepare: async () => { throw new Error('EACCES'); } }, /could not be prepared \(EACCES\)/, 0],
    [{ prepare: async () => ({ nodePath: '/usr/bin/node', shimPath: '/m/dispatch-shim.js', settingsFile: 'rel.json', roleFile: '/m/c.md', vault: '/v', cwd: '/m' }) }, /start command could not be built/, 1],
    [{ startPane: async () => ({ ok: false, reason: 'node-pty failed' }) }, /could not start \(node-pty failed\)/, 1],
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

test('each dependency is required', () => {
  const r = rig();
  assert.ok(r.pane);
  for (const k of ['readSettings', 'reservePaneId', 'mintSessionId', 'prepare', 'startPane', 'log']) {
    assert.throws(() => cp.createComposerPane({ composerApp: { start() {} }, readSettings() {}, reservePaneId() {}, mintSessionId() {}, prepare() {}, startPane() {}, log() {}, [k]: undefined }), new RegExp(k));
  }
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); process.stdout.write(`  ✓ ${name}\n`); passed++; }
    catch (e) { process.stderr.write(`  x FAIL ${name}\n    ${e && e.stack}\n`); failed++; }
  }
  process.stdout.write(`\ncomposer-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
