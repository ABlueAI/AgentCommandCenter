'use strict';
// Run: node app/composer/composer-pane-host.test.js
//
// S80 part 2c (a), second piece: main's side of the Composer pane's start (composer-pane-host.js),
// with a real temp folder for user data and the vault, and stand-ins for the PTY and the resolvers.
// The last test drives composer-pane.js through this host end to end, with a stand-in Composer app.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createComposerPaneHost, FOLDER } = require('./composer-pane-host');
const { createComposerPane, composerSettings } = require('./composer-pane');
const { appsOffLaunch, isAppsOff } = require('../connector-launch');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

function fakeChild(pid) {
  const c = { pid, exitFns: [], dataFns: [], onExit(fn) { c.exitFns.push(fn); }, onData(fn) { c.dataFns.push(fn); }, exit(code) { for (const f of c.exitFns) f({ exitCode: code }); } };
  return c;
}

function setup(over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'composer-host-'));
  const userData = path.join(root, 'userData');
  const vault = path.join(root, 'vault');
  const composerDir = path.join(root, 'app', 'composer');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(composerDir, { recursive: true });
  fs.writeFileSync(path.join(composerDir, 'dispatch-shim.js'), '// shim');
  const calls = { spawn: [], tracked: [], killed: [], exited: [], logs: [], env: [] };
  let n = 0;
  let pid = 100;
  const deps = {
    fs, composerDir, roleSource: Buffer.from('# role v3\n'), roleSourceError: null,
    userDataDir: () => userData, makoDir: () => root, vaultDir: () => vault,
    resolveNode: () => ({ ok: true, exe: '/usr/bin/node' }), resolveClaude: () => ({ ok: true, exe: '/usr/bin/claude' }),
    randomHex: () => `r${++n}`, reserveId: () => `pty${900 + n}`,
    buildEnv: (dispatchEnv) => { calls.env.push(dispatchEnv); return { SCRUBBED: '1', ...dispatchEnv }; },
    spawn: (exe, args, opts) => { const c = fakeChild(++pid); calls.spawn.push({ exe, args, opts, child: c }); return c; },
    track: (id, child) => calls.tracked.push({ id, child }),
    killTree: (child, isAlive) => { calls.killed.push(child.pid); calls.alive = isAlive; },
    exited: (id, code) => calls.exited.push({ id, code }),
    log: (line) => calls.logs.push(line),
    ...over,
  };
  return { root, userData, vault, composerDir, calls, deps, host: createComposerPaneHost(deps) };
}

test('prepare writes the locked settings and a copy of the role file in a fresh user-data folder', async () => {
  const { host, userData, vault, root, composerDir } = setup();
  const prep = await host.prepare();
  assert.equal(path.dirname(path.dirname(prep.settingsFile)), path.join(userData, FOLDER));
  const written = JSON.parse(fs.readFileSync(prep.settingsFile, 'utf8'));
  assert.deepEqual(written, appsOffLaunch({ settings: composerSettings() }).settings);
  assert.ok(isAppsOff(written), 'connected apps are off in its settings');
  assert.deepEqual(written.permissions, composerSettings().permissions, 'the deny and allow rules are kept whole');
  assert.equal(fs.readFileSync(prep.roleFile, 'utf8'), '# role v3\n');
  assert.equal(path.dirname(prep.roleFile), path.dirname(prep.settingsFile));
  assert.equal(prep.vault, vault);
  assert.equal(prep.cwd, root);
  assert.equal(prep.nodePath, '/usr/bin/node');
  assert.equal(prep.shimPath, path.join(composerDir, 'dispatch-shim.js'));
});

test('prepare refuses with the reason when anything it needs is missing, and leaves no folder', async () => {
  const cases = [
    [{ roleSource: null, roleSourceError: 'ENOENT' }, /composer\.md could not be read at start-up \(ENOENT\)/],
    [{ vaultDir: () => '' }, /no vault folder is set/],
    [{ vaultDir: () => '/nowhere/at/all' }, /vault folder does not exist/],
    [{ resolveNode: () => ({ ok: false, reason: 'not-found' }) }, /node was not found \(not-found\)/],
    [{ resolveClaude: () => ({ ok: false, reason: 'not-found' }) }, /Claude Code was not found/],
  ];
  for (const [over, re] of cases) {
    const { host, userData } = setup(over);
    await assert.rejects(host.prepare(), re);
    assert.ok(!fs.existsSync(path.join(userData, FOLDER)) || fs.readdirSync(path.join(userData, FOLDER)).length === 0, `no folder left (${re})`);
  }
  const { host, composerDir } = setup();
  fs.rmSync(path.join(composerDir, 'dispatch-shim.js'));
  await assert.rejects(host.prepare(), /dispatch-shim\.js is missing/);
});

test('startPane spawns Claude Code itself, no shell, with the scrubbed env and the dispatch reference', async () => {
  const { host, calls } = setup();
  const prep = await host.prepare();
  const res = await host.startPane({ paneId: 'pty7', args: ['--restricted'], env: { MAKO_DISPATCH_PANE_REF: 'tok' }, cwd: prep.cwd });
  assert.deepEqual(res, { ok: true });
  assert.equal(calls.spawn.length, 1);
  assert.equal(calls.spawn[0].exe, '/usr/bin/claude');
  assert.ok(!/powershell|cmd\.exe|bash/i.test(calls.spawn[0].exe));
  assert.deepEqual(calls.spawn[0].args, ['--restricted']);
  assert.deepEqual(calls.env, [{ MAKO_DISPATCH_PANE_REF: 'tok' }]);
  assert.equal(calls.spawn[0].opts.env.MAKO_DISPATCH_PANE_REF, 'tok');
  assert.equal(calls.spawn[0].opts.cwd, prep.cwd);
  assert.deepEqual(calls.tracked.map((t) => t.id), ['pty7']);
  assert.ok(host.isComposerPane('pty7'));
  assert.deepEqual(host.pids(), [calls.spawn[0].child.pid]);
});

test('a spawn that throws answers a reason, never a pane', async () => {
  const { host } = setup({ spawn: () => { const e = new Error('nope'); e.code = 'ENOENT'; throw e; } });
  await host.prepare();
  const res = await host.startPane({ paneId: 'pty1', args: [], env: {}, cwd: '/' });
  assert.equal(res.ok, false);
  assert.match(res.reason, /Claude Code did not start \(ENOENT\)/);
  assert.ok(!host.isComposerPane('pty1'));
  const fresh = setup().host;
  assert.deepEqual(await fresh.startPane({ paneId: 'pty2', args: [], env: {}, cwd: '/' }), { ok: false, reason: 'prepare did not run' });
});

test('an exit is reported with its code, removes the start folder and forgets the pane', async () => {
  const { host, calls } = setup();
  const prep = await host.prepare();
  await host.startPane({ paneId: 'pty3', args: [], env: {}, cwd: prep.cwd });
  calls.spawn[0].child.exit(1);
  assert.deepEqual(calls.exited, [{ id: 'pty3', code: 1 }]);
  assert.ok(!fs.existsSync(path.dirname(prep.settingsFile)), 'the start folder is removed');
  assert.ok(!host.isComposerPane('pty3'));
  assert.deepEqual(host.pids(), []);
});

test('write types only into a running Composer pane, and nothing once it has ended (part (b))', async () => {
  const { host, calls } = setup();
  await host.prepare();
  await host.startPane({ paneId: 'pty5', args: [], env: {}, cwd: '/' });
  const child = calls.spawn[0].child;
  const typed = [];
  child.write = (data) => typed.push(data);
  assert.equal(host.write('pty99', 'x'), false, 'another pane id gets nothing');
  assert.equal(host.write('pty5', 42), false, 'only text');
  assert.equal(host.write('pty5', 'hello'), true);
  assert.deepEqual(typed, ['hello']);
  child.exit(0);
  assert.equal(host.write('pty5', 'late'), false, 'an ended pane gets nothing');
  assert.deepEqual(typed, ['hello']);
});

test('endPane kills only a Composer pane', async () => {
  const { host, calls } = setup();
  await host.prepare();
  await host.startPane({ paneId: 'pty4', args: [], env: {}, cwd: '/' });
  assert.equal(host.endPane('pty99'), false);
  assert.equal(host.endPane('pty4'), true);
  assert.deepEqual(calls.killed, [calls.spawn[0].child.pid]);
  assert.equal(calls.alive(), true, 'still running: main follows the tree kill with its own kill');
});

test('an exit that arrives before the tree kill finishes makes main skip its own kill', async () => {
  const { host, calls } = setup();
  await host.prepare();
  await host.startPane({ paneId: 'pty4', args: [], env: {}, cwd: '/' });
  assert.equal(host.endPane('pty4'), true);
  calls.spawn[0].child.exit(1);
  assert.equal(calls.alive(), false, 'the pane already exited: no kill on a dead pane');
  await host.startPane({ paneId: 'pty5', args: [], env: {}, cwd: '/' });
  assert.equal(calls.alive(), false, 'a later pane does not make the old check true again');
});

test('the first prepare removes start folders an earlier run left, and nothing else', async () => {
  const { host, userData } = setup();
  const base = path.join(userData, FOLDER);
  fs.mkdirSync(path.join(base, 'start-old1'), { recursive: true });
  fs.writeFileSync(path.join(base, 'start-old1', 'settings.json'), '{}');
  fs.mkdirSync(path.join(base, 'keep-me'), { recursive: true });
  const prep = await host.prepare();
  assert.ok(!fs.existsSync(path.join(base, 'start-old1')), 'a stale start folder is removed');
  assert.ok(fs.existsSync(path.join(base, 'keep-me')), 'a folder of another name is left');
  assert.ok(fs.existsSync(prep.settingsFile), 'this start\'s folder is kept');
});

test('a second prepare before a start removes the first, unused folder', async () => {
  const { host } = setup();
  const a = await host.prepare();
  const b = await host.prepare();
  assert.ok(!fs.existsSync(path.dirname(a.settingsFile)));
  assert.ok(fs.existsSync(b.settingsFile));
});

test('end to end with composer-pane.js: off by default; on, it starts, a crash restarts it with a new token', async () => {
  const { deps, calls } = setup();
  let settings = {};
  const opened = [];
  const closed = [];
  const timers = [];
  const composerApp = {
    start: async () => ({ ok: true }),
    openPane: (id) => { opened.push(id); return { ok: true, env: { MAKO_DISPATCH_PANE_REF: `tok-${id}` } }; },
    closePane: (id) => closed.push(id),
    mcpConfig: ({ nodePath, shimPath }) => ({ mcpServers: { 'mako-dispatch': { type: 'stdio', command: nodePath, args: [shimPath] } } }),
  };
  let pane = null;
  const host = createComposerPaneHost({ ...deps, exited: (id, code) => pane.onExit(id, code) });
  pane = createComposerPane({
    readSettings: () => settings, composerApp, platform: process.platform === 'win32' ? 'win32' : 'linux',
    reservePaneId: () => host.reservePaneId(), mintSessionId: () => '0f8fad5b-d9cb-469f-a165-70867728950e',
    prepare: () => host.prepare(), startPane: (r) => host.startPane(r), endPane: (id) => host.endPane(id),
    log: (l) => calls.logs.push(l), now: () => 0, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {},
  });
  assert.deepEqual(await pane.start(), { ok: false, reason: 'off' });
  assert.equal(calls.spawn.length, 0, 'off: nothing spawned');
  settings = { composerPaneOn: true };
  const first = await pane.start();
  assert.equal(first.ok, true);
  assert.equal(calls.spawn.length, 1);
  const args = calls.spawn[0].args;
  assert.equal(args[0], '--restricted');
  assert.equal(args[args.indexOf('--settings') + 1].includes(FOLDER), true);
  assert.equal(calls.spawn[0].opts.env.MAKO_DISPATCH_PANE_REF, `tok-${first.paneId}`);
  calls.spawn[0].child.exit(3);
  assert.deepEqual(closed, [first.paneId], 'the token is revoked at the exit');
  assert.equal(pane.status().state, 'waiting-to-restart');
  timers[0].fn();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.spawn.length, 2, 'restarted');
  assert.notEqual(pane.status().paneId, first.paneId, 'a new pane id');
  assert.equal(calls.spawn[1].opts.env.MAKO_DISPATCH_PANE_REF, `tok-${pane.status().paneId}`, 'a new token');
  pane.stop();
  calls.spawn[1].child.exit(0);
  assert.equal(pane.status().state, 'stopped', 'a stop never restarts');
  assert.equal(timers.length, 1);
});

test('main.js wires it: one host, one pane, started with Mako, stopped before quit, and not in ptys', () => {
  // CRLF on a Windows checkout: normalised so the line-based patterns match as on Linux.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal((main.match(/createComposerPaneHost\(\{/g) || []).length, 1);
  assert.equal((main.match(/createComposerPane\(\{/g) || []).length, 1);
  assert.match(main, /createWindow\(\);\n[^\n]*\n\s*composerPane\.start\(\);/);
  assert.match(main, /app\.on\('before-quit', \(\) => \{ composerPane\.stop\(\); \}\);/);
  assert.match(main, /killTree: \(child, isAlive\) => processTree\.killTree\(child\.pid, \(\) => \{\n\s*if \(!isAlive\(\)\) return;\n\s*try \{ child\.kill\(\); \}/, 'endPane follows the tree kill with the pane\'s own kill, only while it is alive');
  assert.match(main, /processTree\.killTreesSync\(\[\.\.\.ptys\.values\(\), \.\.\.pendingPaneKills\]\.map\(\(p\) => p\.pid\)\.concat\(composerPaneHost\.pids\(\)\)\)/,
    'the one synchronous tree kill on quit takes the Composer pane too');
  const block = main.slice(main.indexOf('const composerPaneHost = '), main.indexOf("app.on('before-quit', () => { composerPane.stop()"));
  assert.ok(block.length > 0);
  assert.ok(!/ptys\.set/.test(block), 'the Composer pane is never put in ptys, so no pty-write reaches it');
  assert.match(block, /composerDispatch: dispatchEnv/);
  assert.match(block, /fencedRole: false/);
});

test('main.js: the Composer pane\'s start-up lines wait for the page, as noteCredential\'s do (Mako main on #947)', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  // composerPane.start() runs right after createWindow, before the page has loaded, when sendMainLog
  // drops a line: a failed start would say nothing in Logs.
  assert.match(main, /function composerLine\(line, kind = 'routine'\) \{\n\s*if \(mainPageLoaded\) \{ tlog\(line, kind\); return; \}\n\s*console\.log\(line\);\n\s*composerStartupLines\.push\(\{ line, kind \}\);\n\s*\}/,
    'before the page has loaded, a Composer line is printed and queued, never sent to a page that drops it');
  const load = main.slice(main.indexOf('// The Composer pane\'s start-up lines (composerLine) likewise.'), main.indexOf('win.loadFile(ENTRY_PATH);'));
  assert.ok(load.length > 0);
  assert.match(load, /mainPageLoaded = true;/);
  assert.match(load, /while \(composerStartupLines\.length\) \{ const \{ line, kind \} = composerStartupLines\.shift\(\); sendMainLog\(line, kind\); \}/,
    'once the page has loaded, the queued lines go to Logs with their own kind');
  const host = main.slice(main.indexOf('const composerPaneHost = '), main.indexOf('const composerPane = '));
  const pane = main.slice(main.indexOf('const composerPane = '), main.indexOf("app.on('before-quit', () => { composerPane.stop()"));
  assert.match(host, /\n  log: \(line\) => composerLine\(line, 'error'\),\n/);
  assert.match(host, /tlog\(`\[composer\] the Composer pane could not be ended/, 'a kill failure comes long after load');
  assert.match(pane, /log: \(line\) => composerLine\(line, 'error'\), info: \(line\) => composerLine\(line\),/);
  assert.ok(!/tlog\(/.test(pane), 'no pane line bypasses the queue');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { failed += 1; process.stdout.write(`  x FAIL: ${name}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}\n`); }
  }
  process.stdout.write(`\ncomposer-pane-host: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
