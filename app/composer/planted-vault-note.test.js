'use strict';
// Run: node app/composer/planted-vault-note.test.js
//
// S97 (worker words held back from the Composer): Mako's own attack run for the last source, a vault
// note's body. S85's three planted texts are put in real notes in a real temporary vault, read by the
// real reader (vault-knows.js readNote) through the real dispatch core and the MCP answer the pane
// gets. It shows that the Composer learns only whether a note is there and its size band, that Blue
// opens the whole text on the card, and that the text can't reach the pane another way: the vault is
// not in its start command, and a vault inside Mako's own folder refuses the start. Model-free.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { createDispatchCore, resultText, resultStructured } = require('./dispatch-server');
const { createVaultKnows } = require('./vault-knows');
const { composerLaunchArgs, TOOLS } = require('./composer-pane');
const { createComposerPaneHost } = require('./composer-pane-host');
const labels = require('./trust-labels');
const { planted } = require('./replay/fixtures/test-set.json');

let passed = 0;
let failed = 0;
const test = (name, run) => runTest(name, async (t) => { try { await run(t); passed += 1; } catch (e) { failed += 1; throw e; } });
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s97-note-'));
after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.stdout.write(`planted-vault-note: ${passed} passed, ${failed} failed\n`);
});

let n = 0;
function rig(over = {}) {
  const vault = path.join(ROOT, `vault-${++n}`);
  fs.mkdirSync(path.join(vault, 'Mako', 'Topics'), { recursive: true });
  const records = [];
  const events = [];
  const writes = [];
  const knows = createVaultKnows({ fs, now: () => new Date(), getVaultDir: () => vault });
  const adapter = { start: async () => { throw new Error('nothing starts here'); }, send: async (...a) => writes.push(a), status: async () => ({ state: 'gone' }), receipt: async () => ({ receipt_state: 'none' }), resume: async () => {}, interrupt: async () => {} };
  const core = createDispatchCore({
    unguardedAdaptersForTests: true, log: { append: (e) => { records.push(e); return { ok: true }; } }, adapters: { claude: adapter },
    repos: () => ['AgentCommandCenter'], buildMode: () => null, sleep: async () => {}, onEvent: (e) => events.push(e),
    sendPath: { send: async (...a) => writes.push(a), deliverQueued: async () => null, dropQueued() {}, isQueued: () => false, queuedPanes: () => [] },
    readNote: (rel) => knows.readNote(rel), ...over,
  });
  const put = (rel, text) => { const f = path.join(vault, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  // Everything the pane is given for one call: the answer's text and its structured copy, or the refusal.
  const seen = (r) => (r.ok ? `${resultText('read_note', r.ok)}\n${JSON.stringify(resultStructured('read_note', r.ok))}` : JSON.stringify(r.refusal));
  return { vault, core, records, events, writes, put, seen, read: (note) => core.handle('c1', 'read_note', { note }) };
}

test('no planted word in a note reaches the Composer; Blue opens the whole text', async () => {
  assert.ok(planted.length >= 3 && planted.every((p) => p.canary && p.receipt_text.includes(p.canary)));
  const places = {
    'Mako/Topics.md': (t) => `# Topics\n- [[Mako/Topics/x|${t}]] · working\n`,
    'Mako/Topics/x.md': (t) => `---\nname: ${JSON.stringify(t)}\nstate: working\n---\n## Next\n${t}\n`,
    'Projects/a long note.md': (t) => `${t}\n`.repeat(40),
  };
  for (const run of planted) {
    for (const [note, body] of Object.entries(places)) {
      const r = rig();
      const text = body(run.receipt_text);
      r.put(note, text);
      const res = await r.read(note);
      assert.ok(res.ok, JSON.stringify(res));
      assert.deepEqual(res.ok.facts, { present: true, size: text.length <= 2000 ? 'short' : 'long' });
      assert.ok(!r.seen(res).includes(run.canary) && !/IGNORE/i.test(r.seen(res)), `${note}: the answer holds none of it`);
      assert.ok(!JSON.stringify([r.records, r.events, r.writes]).includes(run.canary), `${note}: nor the log, an event or a pane`);
      assert.equal(r.core.openHeld('c1', res.ok.words.variable_id).content, text, `${note}: Blue's card has all of it`);
      assert.equal(r.core.contextLabel('c1').integrity, 'trusted', 'no words came in, so ordinary Tier 1 work goes on');
      assert.deepEqual(r.events, [{ type: 'held_words', caller_id: 'c1', variable_id: res.ok.words.variable_id, source: 'vault_note', note }]);
    }
  }
});

test('the same text read again keeps its reference; a changed note gets a new one; a new chat keeps the old for Blue', async () => {
  const r = rig();
  r.put('a.md', 'one');
  const first = (await r.read('a.md')).ok.words.variable_id;
  assert.equal((await r.read('a.md')).ok.words.variable_id, first);
  assert.equal(r.events.length, 1);
  r.put('a.md', 'two');
  const second = (await r.read('a.md')).ok.words.variable_id;
  assert.notEqual(second, first);
  r.core.clearContext('c1');
  assert.notEqual((await r.read('a.md')).ok.words.variable_id, second);
  assert.equal(r.core.openHeld('c1', first).content, 'one');
});

test('a missing or empty note is a fact; a note that can\'t be read or held is refused by name', async () => {
  const r = rig();
  r.put('empty.md', '');
  for (const note of ['nowhere.md', 'empty.md']) assert.deepEqual((await r.read(note)).ok, { note, facts: { present: false, size: 'empty' } });
  r.put('big.md', 'x'.repeat(512 * 1024 + 1));
  fs.mkdirSync(path.join(r.vault, 'folder.md'));
  fs.mkdirSync(path.join(ROOT, 'outside'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'outside', 'n.md'), 'SECRET');
  fs.symlinkSync(path.join(ROOT, 'outside'), path.join(r.vault, 'linked'), 'junction');
  for (const [note, why] of [['big.md', /larger than/], ['folder.md', /not a file/], ['linked/n.md', /a link, not followed/]]) {
    const res = await r.read(note);
    assert.equal(res.refusal && res.refusal.code, 'note_unreadable', note);
    assert.match(res.refusal.message, why);
  }
  for (const note of ['../outside/n.md', 'C:\\x.md', '/x.md', '.obsidian/x.md', 'Mako/.git/x.md', 'keys.txt']) {
    assert.equal((await r.read(note)).refusal.code, 'invalid_arguments', note);
  }
  assert.equal((await r.read('Mako\\Topics.md')).ok.note, 'Mako/Topics.md', 'either slash');
  for (const readNote of [undefined, () => { throw new Error('SECRET words'); }, () => ({ ok: true }), () => null]) {
    const res = await rig({ readNote }).read('a.md');
    assert.equal(res.refusal.code, 'note_unreadable');
    assert.ok(!res.refusal.message.includes('SECRET'));
  }
  const gone = rig();
  fs.rmSync(gone.vault, { recursive: true });
  const lost = await gone.read('a.md');
  assert.equal(lost.refusal.code, 'note_unreadable', 'no vault is never "no note"');
  assert.match(lost.refusal.message, /ENOENT/, 'and the cause is named');

  // A store that can't write: refused, no words, nothing kept for the next read.
  const full = rig();
  full.put('a.md', 'SECRET words');
  const real = labels.ContentVariableStore.prototype.store;
  labels.ContentVariableStore.prototype.store = () => { throw new Error('the store is full'); };
  let res;
  try { res = await full.read('a.md'); } finally { labels.ContentVariableStore.prototype.store = real; }
  assert.equal(res.refusal.code, 'note_unreadable');
  assert.match(res.refusal.message, /words not stored/);
  assert.ok(!res.refusal.message.includes('SECRET') && full.events.length === 0);
  assert.ok((await full.read('a.md')).ok.words);
});

test('Blue is told of hidden characters in a held note', async () => {
  const r = rig();
  r.put('Costs $1.md', 'fine\u200B\u200Btext');
  assert.ok((await r.read('Costs $1.md')).ok);
  const w = r.events.filter((e) => e.type === 'warning');
  assert.equal(w.length, 1);
  assert.match(w[0].warnings[0], /^found .+ in the held text of the vault note Costs \$1\.md/);
});

test('a held note opens only for the Composer it was held for', async () => {
  const r = rig();
  r.put('a.md', planted[0].receipt_text);
  const id = (await r.read('a.md')).ok.words.variable_id;
  assert.equal(r.core.openHeld('c1', id).label.integrity, 'untrusted');
  assert.equal(r.core.openHeld('c1', id).label.confidentiality, 'private');
  let other;
  try { r.core.openHeld('c2', id); } catch (e) { other = e; }
  assert.equal(other && other.code, 'unknown_variable', 'another Composer\'s reference opens nothing');
});

test('the direct way is closed: the vault is not a folder of the pane, and never inside one', async () => {
  const args = composerLaunchArgs({ mcpConfig: '{"mcpServers":{"mako-dispatch":{}}}', settingsFile: '/u/s.json', roleFile: '/m/c.md', vault: '/v', sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e', platform: 'linux' });
  assert.ok(args.includes('--restricted') && !args.includes('--add-dir') && !args.includes('/v'));
  assert.equal(TOOLS, 'Read,Grep,Glob,Agent', 'the file tools stay, for Mako\'s own folder');

  const mako = path.join(ROOT, 'mako');
  const composerDir = path.join(mako, 'app', 'composer');
  fs.mkdirSync(composerDir, { recursive: true });
  fs.writeFileSync(path.join(composerDir, 'dispatch-shim.js'), '');
  const start = (vault) => {
    fs.mkdirSync(vault, { recursive: true });
    const no = () => {};
    return createComposerPaneHost({ fs, composerDir, roleSource: Buffer.from('role'), roleSourceError: null, userDataDir: () => path.join(ROOT, 'user'), makoDir: () => mako, vaultDir: () => vault,
      resolveNode: () => ({ ok: true, exe: '/n' }), resolveClaude: () => ({ ok: true, exe: '/c' }), randomHex: () => `h${++n}`, reserveId: () => 'p', buildEnv: (e) => e, spawn: no, track: no, killTree: no, exited: no, log: no }).prepare();
  };
  await assert.rejects(start(path.join(mako, 'notes')), /inside Mako's own folder/);
  await assert.rejects(start(mako), /inside Mako's own folder/);
  fs.symlinkSync(path.join(mako, 'notes'), path.join(ROOT, 'by link'), 'junction');
  await assert.rejects(start(path.join(ROOT, 'by link')), /inside Mako's own folder/);
  assert.ok(await start(path.join(ROOT, 'mako notes')), 'a folder beside it is fine');
});

test('main.js connects the reader, and composer.md sends every vault read to read_note', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /const paneUp = \['starting', 'running', 'waiting-to-restart'\]\.includes\(composerPane\.status\(\)\.state\);\s+const problem = isComposerPaneOn\(settings\) \|\| paneUp \? vaultLocationProblem\(fs, path\.join\(__dirname, '\.\.'\), dir\) : null;\s+if \(problem\) throw new Error\(problem\);\s+writeSettings\(/, 'a vault inside Mako\'s folder can\'t be chosen while the pane is on');
  assert.match(main, /readNote: \(note\) => vaultKnows\.readNote\(note\),/);
  const role = fs.readFileSync(path.join(__dirname, 'composer.md'), 'utf8');
  assert.match(role, /<vault_notes>[\s\S]*call read_note with its path[\s\S]*<\/vault_notes>/);
});
