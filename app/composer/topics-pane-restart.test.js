'use strict';
// Run: node app/composer/topics-pane-restart.test.js
//
// S82 (docs/PLAN-1.1.md, Tests: "a topic survives a Composer pane restart"), at the level of the
// Composer pane itself, not only the store (topics.test.js reads a topic back with a fresh store).
// This drives the real start chain main.js builds: composer-pane.js through composer-pane-host.js,
// with the real composer.md as the role file, a real temp vault, the real Topics store on that
// vault, and stand-ins only for the PTY, the resolvers and the Composer's listeners. It checks that
// the pane that starts again after a crash is pointed at the same vault, carries a role file that
// tells it where the Topics index is, and that the index it would read there lists every open topic
// (and no closed one), including a topic opened while the pane was down.
//
// Not covered here: the live Claude Code reading the index (a model's behaviour; S80's live check).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createComposerPaneHost } = require('./composer-pane-host');
const { createComposerPane } = require('./composer-pane');
const T = require('./topics');
const { createVaultKnows } = require('./vault-knows');

const queue = [];
let passed = 0;
let failed = 0;
const test = (name, fn) => queue.push([name, fn]);

const ROLE_PATH = path.join(__dirname, 'composer.md');
const ROLE = fs.readFileSync(ROLE_PATH);
const ON_START = (() => {
  const text = ROLE.toString('utf8').replace(/\r\n/g, '\n');
  const m = text.match(/<on_start>\n([\s\S]*?)\n<\/on_start>/);
  return m ? m[1] : null;
})();
const NOW = new Date(2026, 11, 26, 9, 0);
const S1 = '11111111-1111-4111-8111-111111111111';

function fakeChild(pid) {
  const c = { pid, exitFns: [], onExit(fn) { c.exitFns.push(fn); }, onData() {}, exit(code) { for (const f of c.exitFns) f({ exitCode: code }); } };
  return c;
}

const tick = () => new Promise((r) => setImmediate(r));
const roots = [];

// One Mako as main.js wires it: the host and the pane share settings.vaultDir with the Topics store.
function mako() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'composer-topics-'));
  roots.push(root);
  const userData = path.join(root, 'userData');
  const vault = path.join(root, 'Mako-Vault');
  const composerDir = path.join(root, 'app', 'composer');
  for (const d of [userData, vault, composerDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(composerDir, 'dispatch-shim.js'), '// shim');
  fs.writeFileSync(path.join(composerDir, 'reply-hook.js'), '// reply hook');
  const settings = { composerPaneOn: true, vaultDir: vault };
  const spawned = [];
  const timers = [];
  const logs = [];
  let n = 0;
  let pid = 500;
  let sid = 0;
  const composerApp = {
    start: async () => ({ ok: true }),
    openPane: (id) => ({ ok: true, env: { MAKO_DISPATCH_PANE_REF: `tok-${id}` } }),
    closePane: () => true,
    mcpConfig: ({ nodePath, shimPath }) => ({ mcpServers: { 'mako-dispatch': { type: 'stdio', command: nodePath, args: [shimPath] } } }),
  };
  let pane = null;
  const host = createComposerPaneHost({
    fs, composerDir, roleSource: ROLE, roleSourceError: null,
    userDataDir: () => userData, makoDir: () => root, vaultDir: () => settings.vaultDir || '',
    resolveNode: () => ({ ok: true, exe: '/usr/bin/node' }), resolveClaude: () => ({ ok: true, exe: '/usr/bin/claude' }),
    randomHex: () => `r${++n}`, reserveId: () => `pty${700 + n}`,
    buildEnv: (dispatchEnv) => ({ ...dispatchEnv }),
    spawn: (exe, args, opts) => { const c = fakeChild(++pid); spawned.push({ args, opts, child: c }); return c; },
    track: () => {}, killTree: () => {},
    exited: (id, code) => pane.onExit(id, code),
    log: (l) => logs.push(l),
  });
  pane = createComposerPane({
    readSettings: () => settings, isPaused: () => false, composerApp, platform: process.platform === 'win32' ? 'win32' : 'linux',
    reservePaneId: () => host.reservePaneId(),
    mintSessionId: () => `0f8fad5b-d9cb-469f-a165-${String(++sid).padStart(12, '0')}`,
    prepare: () => host.prepare(), startPane: (r) => host.startPane(r), endPane: (id) => host.endPane(id),
    log: (l) => logs.push(l), now: () => 0,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {},
  });
  // A fresh store each time, as main builds one at start-up, on the same vaultDir setting.
  const topics = () => T.createTopics({
    fs, now: () => NOW,
    openVault: createVaultKnows({ fs, now: () => NOW, getVaultDir: () => settings.vaultDir || '', isWin: process.platform === 'win32' }).openVault,
  });
  const arg = (i, flag) => spawned[i].args[spawned[i].args.indexOf(flag) + 1];
  return { root, vault, settings, spawned, timers, logs, pane, topics, arg };
}

// What the restarted pane would read: the index at the path its role file names, inside its --add-dir.
function indexSeenBy(m, i) {
  const addDir = m.arg(i, '--add-dir');
  const role = fs.readFileSync(m.arg(i, '--append-system-prompt-file'), 'utf8');
  assert.ok(role.includes(`\`${T.INDEX_FILE}\``), `the role file this pane runs names ${T.INDEX_FILE}`);
  // The app writes the index under settings.vaultDir; the pane may read only its --add-dir.
  assert.equal(addDir, m.settings.vaultDir, 'the folder the pane may read is the vault the app writes topics to');
  return fs.readFileSync(path.join(addDir, ...T.INDEX_FILE.split('/')), 'utf8');
}

test('composer.md\'s <on_start> names the Topics index and the topics folder by their real vault paths', () => {
  assert.ok(ON_START, 'composer.md has an <on_start> block');
  assert.match(ON_START, /When you start, restart or compact/);
  assert.ok(ON_START.includes(`\`${T.INDEX_FILE}\` in the vault folder`), `it names ${T.INDEX_FILE} in the vault folder`);
  assert.ok(ON_START.includes(`\`${T.TOPICS_DIR}/\``), `it names ${T.TOPICS_DIR}/`);
  assert.match(ON_START, /pick up every open topic/);
});

test('a topic survives a Composer pane crash and restart: same vault, the role file again, the index lists it', async () => {
  const m = mako();
  const opened = m.topics().create('Video Scout captions', { repo: 'AgentCommandCenter' });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.equal(m.topics().update('Video Scout captions', { addSession: S1, next: 'check the captions file' }).ok, true);
  assert.equal(m.topics().create('Brain tab colours').ok, true);
  assert.equal(m.topics().close('Brain tab colours').ok, true, 'a closed topic, which no pane picks up');

  const first = await m.pane.start();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(m.spawned.length, 1);
  assert.equal(m.arg(0, '--add-dir'), m.vault, 'the first pane may read the vault');
  const before = indexSeenBy(m, 0);
  assert.match(before, /Video Scout captions/);

  // The pane crashes; while it is down Blue opens another topic through the app.
  m.spawned[0].child.exit(1);
  assert.equal(m.pane.status().state, 'waiting-to-restart');
  assert.equal(m.topics().create('Gmail drafts').ok, true);
  assert.equal(m.timers.length, 1, 'one restart is due');
  m.timers.shift().fn();
  await tick(); await tick();
  assert.equal(m.spawned.length, 2, 'the pane started again');
  const again = m.pane.status();
  assert.equal(again.state, 'running');
  assert.notEqual(again.paneId, first.paneId, 'a new pane');
  assert.notEqual(m.arg(1, '--session-id'), m.arg(0, '--session-id'), 'a new conversation, so it must read the vault to know the topics');
  assert.equal(m.arg(1, '--add-dir'), m.vault, 'the restarted pane may read the same vault');
  assert.notEqual(m.arg(1, '--append-system-prompt-file'), m.arg(0, '--append-system-prompt-file'), 'a fresh copy of the role file');
  assert.equal(fs.readFileSync(m.arg(1, '--append-system-prompt-file'), 'utf8'), ROLE.toString('utf8'), 'the copy is composer.md as Mako read it');

  const after = indexSeenBy(m, 1);
  assert.match(after, /\[\[Mako\/Topics\/video-scout-captions\|Video Scout captions\]\] · working · AgentCommandCenter · next: check the captions file · held by mako · 1 session/,
    'the topic opened before the crash, with its next step and its session');
  assert.match(after, /\[\[Mako\/Topics\/gmail-drafts\|Gmail drafts\]\]/, 'the topic opened while the pane was down');
  assert.doesNotMatch(after, /Brain tab colours/, 'a closed topic is not picked up');
  const note = fs.readFileSync(path.join(m.vault, 'Mako', 'Topics', 'video-scout-captions.md'), 'utf8');
  assert.ok(note.includes(S1), 'the topic\'s note still holds its session for the ledger restore');

  // The store a restarted Mako builds reads the same open topics back.
  const listed = m.topics().list();
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.topics.filter((t) => t.state !== 'done').map((t) => t.slug).sort(), ['gmail-drafts', 'video-scout-captions']);
  m.pane.stop();
});

test('three crashes in a row: each restart gets the same vault and a role file naming the index, and the topic is still open there', async () => {
  const m = mako();
  assert.equal(m.topics().create('Vault sync').ok, true);
  await m.pane.start();
  for (let i = 0; i < 3; i += 1) {
    m.spawned[i].child.exit(2);
    m.timers.shift().fn();
    await tick(); await tick();
    assert.equal(m.spawned.length, i + 2, `restart ${i + 1}`);
    assert.match(indexSeenBy(m, i + 1), /\[\[Mako\/Topics\/vault-sync\|Vault sync\]\] · working/, `restart ${i + 1} reads the open topic`);
  }
  const t = m.topics().list().topics.find((x) => x.slug === 'vault-sync');
  assert.equal(t.state, 'working', 'still open after three restarts');
  m.pane.stop();
});

test('no vault folder set: the pane refuses to start and says why, so it never starts blind to the topics', async () => {
  const m = mako();
  m.settings.vaultDir = '';
  const res = await m.pane.start();
  assert.equal(res.ok, false);
  assert.match(res.reason, /no vault folder is set/);
  assert.equal(m.spawned.length, 0);
  assert.ok(m.logs.some((l) => /no vault folder is set/.test(l)), 'the refusal is logged');
});

test('main.js gives the Composer pane and the Topics store the same vault folder (the vaultDir setting)', () => {
  // CRLF on a Windows checkout: normalised so the patterns match as on Linux.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
  const block = (start, end) => {
    const a = main.indexOf(start);
    const b = main.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a, `main.js has ${start}`);
    return main.slice(a, b);
  };
  assert.equal((main.match(/createVaultKnows\(\{/g) || []).length, 1, 'one vault reader');
  assert.equal((main.match(/createTopics\(\{/g) || []).length, 1, 'one Topics store');
  assert.match(block('const vaultKnows = createVaultKnows({', '});'), /getVaultDir: \(\) => loadSettings\(\)\.vaultDir \|\| '',/,
    'the vault reader reads the vaultDir setting');
  assert.match(block('const vaultTopics = createTopics({', '});'), /openVault: \(\) => vaultKnows\.openVault\(\),/,
    'the Topics store writes through that vault reader');
  assert.match(block('const composerPaneHost = createComposerPaneHost({', 'const composerPane = createComposerPane({'), /vaultDir: \(\) => loadSettings\(\)\.vaultDir \|\| '',/,
    'the Composer pane\'s --add-dir is the same vaultDir setting');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed += 1; process.stdout.write(`  ✓ ${name}\n`); }
    catch (e) { failed += 1; process.stdout.write(`  x FAIL: ${name}\n    ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e}\n`); }
  }
  for (const r of roots) {
    try { fs.rmSync(r, { recursive: true, force: true }); } catch (e) { process.stdout.write(`  (could not remove ${r}: ${e.code || e.message})\n`); }
  }
  process.stdout.write(`\ntopics-pane-restart: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
