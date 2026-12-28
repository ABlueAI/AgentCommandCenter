'use strict';
// Issue #961: an agent saving a task note again kept only its own lines, so what Blue had typed into
// the note was gone from it (left only in the vault's Git history). Now his lines stay, under
// "## Added by hand". The rules are pure (scripts/lib/vault-memory-core.js, keepHandText); the last
// checks run the real command against temporary Git repositories. Made-up notes only.
// Run: node app/vault-note-hand-lines.test.js (the App tests job runs it through npm test).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../scripts/lib/vault-memory-core');
const vm = require('../scripts/vault-memory');

const tests = [];
const test = (label, fn) => tests.push({ label, fn });
const PR = 'https://github.com/ABlueAI/AgentCommandCenter/pull/7';
const note = (over = {}) => core.buildNoteData({ title: 'Seven', pr: PR, date: '2026-12-03', outcome: 'Built it', decisions: ['Use X'], next: ['Test X'], ...over }).text;
const save = (old, over) => core.keepHandText(note(over), old);
const HEAD = '\n## Added by hand\n';

test('a note nobody typed in is replaced as before, with no extra section', () => {
  const r = save(note(), { decisions: ['Use Y'] });
  assert.equal(r.kept, 0);
  assert.equal(r.text, note({ decisions: ['Use Y'] }));
});

test('lines typed at the end, in the middle and above the title are all kept, in order', () => {
  const old = note().replace('# Seven\n', 'First thought\n\n# Seven\n').replace('- [next] Test X\n', '- [next] Test X\n  only on H1\n') + '\nCall the printer.\n\nAsk again on Monday.\n';
  const r = save(old, { decisions: ['Use Y'] });
  assert.ok(r.text.endsWith(`${HEAD}\nFirst thought\n\n  only on H1\n\nCall the printer.\n\nAsk again on Monday.\n`), r.text);
  assert.equal(r.kept, 4);
  assert.ok(r.text.startsWith(note({ decisions: ['Use Y'] }).trimEnd()));
  assert.ok(!r.text.includes('Use X'), "the agent's own old line is replaced");
});

test("an agent's line he changed, and a line he typed in the agent's own form, are his", () => {
  const old = note().replace('- [decision] Use X', '- [decision] Use X, but not on the laptop') + '- [next] Buy paper\n';
  const r = save(old);
  const n = core.parseNote(r.text);
  assert.deepEqual(n.observations('decision'), ['Use X', 'Use X, but not on the laptop']);
  assert.deepEqual(n.observations('next'), ['Test X', 'Buy paper']);
});

test('saving again and again keeps one section, byte for byte, and adds newly typed lines to it', () => {
  const one = save(note() + '\nMine.\n').text;
  assert.equal(save(one).text, one);
  assert.equal(save(one.replace(/\n/g, '\r\n')).text, one, 'Windows line endings');
  const two = save(one.replace('- [next] Test X', '- [next] Test X\nNew line')).text;
  assert.ok(two.endsWith(`${HEAD}\nMine.\n\nNew line\n`), two);
  assert.equal(two.split(HEAD).length, 2);
});

test('his own headings, lists and code stay as he wrote them inside the section', () => {
  const his = '## Thoughts\n\n1. one\n   - [ ] two\n\n```\n- [next] sample\n\n# Seven\n```';
  const one = save(`${note()}\n${his}\n`).text;
  assert.ok(one.endsWith(`${HEAD}\n${his}\n`), one);
  assert.equal(save(one).text, one);
});

test('properties he added in Obsidian stay; the note\'s own properties are the new ones', () => {
  const old = note().replace('\n---\n', '\naliases:\n  - seven\n  - the printer job\nrating: 5\n---\n').replace('tags: ["mako-task"]', 'tags:\n  - mako-task');
  const r = save(old, { status: 'merged' });
  assert.match(r.text, /\naliases:\n {2}- seven\n {2}- the printer job\nrating: 5\n---\n/);
  assert.equal(core.parseNote(r.text).fields.status, 'merged');
  assert.equal(r.text.match(/^tags:/gm).length, 1);
  assert.equal(r.text.match(/^mako-lines:/gm).length, 1);
  assert.equal(r.kept, 4);
  assert.equal(save(r.text, { status: 'merged' }).text, r.text);
});

test('a note from before this change (no mako-lines): every line not in the writer\'s own form is kept', () => {
  const old = note().replace(/^mako-lines:.*\n/m, '') + '\nMine.\n';
  assert.ok(!old.includes('mako-lines'));
  const r = save(old, { decisions: ['Use Y'] });
  assert.ok(r.text.endsWith(`${HEAD}\nMine.\n`), r.text);
  assert.ok(!r.text.includes('Use X'));
});

test('in such a note, his own heading above the title is kept, and the title is not taken for his', () => {
  const old = note().replace(/^mako-lines:.*\n/m, '').replace('# Seven\n', '# My heading\n\n# Seven\n');
  assert.ok(save(old).text.endsWith(`${HEAD}\n# My heading\n`));
});

test('a second copy of an agent\'s line is his', () => {
  assert.ok(save(`${note()}\n- [next] Test X\n`).text.endsWith(`${HEAD}\n- [next] Test X\n`));
});

test('mako-lines without quotes, folded over lines or damaged: the agent\'s old lines are never taken for his', () => {
  const old = `${note()}\nMine.\n`;
  const marks = /^mako-lines: "(.+)"$/m.exec(old)[1];
  const decided = old.replace('Mine.', '- [next] Mine');
  const wrapped = decided.replace(/^mako-lines:.*$/m, `mako-lines: >-\n  ${marks.replace(/ (\S+ \S+)$/, '\n  $1')}`);
  assert.ok(save(wrapped).text.endsWith(`${HEAD}\n- [next] Mine\n`), 'the folded codes are read, not guessed around');
  assert.ok(!core.withoutMarks(wrapped).includes(marks.slice(-8)));
  for (const as of [`mako-lines: ${marks}`, `mako-lines: >-\n  ${marks}`, `mako-lines: ${marks.replace(/ (\S+ \S+)$/, '\n  $1')}`, 'mako-lines: "gone"']) {
    const r = save(old.replace(/^mako-lines:.*$/m, () => as), { decisions: ['Use Y'] });
    assert.equal(r.text, `${note({ decisions: ['Use Y'] })}${HEAD}\nMine.\n`, as);
  }
});

test('a property or comment of his right after the note\'s own ones is kept, whatever its name', () => {
  for (const line of ['my:key: 5', '# his comment', '"my key": 5', 'größe: 5']) {
    const r = save(note().replace('\n---\n', `\n${line}\n---\n`));
    assert.ok(r.text.includes(`"\n${line}\n---\n`), line);
    assert.equal(r.kept, 1);
  }
  const flow = note().replace('tags: ["mako-task"]', 'tags: [\n  mako-task\n]');
  assert.equal(save(flow).text, note(), "a value's closing bracket is not his");
});

test('a note the nightly tidy wrote: only his line is kept', () => {
  const old = core.buildNoteData({ title: 'Seven & more', pr: PR, date: '2026-12-02', status: 'merged', source: 'harvest', outcome: 'It <works>' }).text;
  assert.equal(save(`${old}\nMine.\n`).text, `${note()}${HEAD}\nMine.\n`);
});

test('no search finds the codes in mako-lines', () => {
  const text = note();
  const code = /^mako-lines: "([0-9a-f]{8})/m.exec(text)[1];
  assert.equal(core.recall([{ path: 'a.md', text }], code).total, 0);
  assert.equal(core.recall([{ path: 'a.md', text }], 'Built').total, 1);
  assert.equal(core.withoutMarks(text).split('\n').length, text.split('\n').length, 'line numbers stay');
});

test('a file with no front matter, or an empty one, loses nothing', () => {
  assert.ok(core.keepHandText(note(), 'Just text.\n').text.endsWith(`${HEAD}\nJust text.\n`));
  assert.equal(core.keepHandText(note(), '').text, note());
});

test('a long note is read in good time', () => {
  const big = note() + `\n${' '.repeat(200000)}a\rb\n${'word '.repeat(5)}\n`.repeat(3);
  const t = Date.now();
  assert.ok(save(big).kept > 0);
  assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`);
});

// ---------------------------------------------------------------- the real command

const temps = [];
function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function makeVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mvh-'));
  temps.push(root);
  const bare = path.join(root, 'remote.git');
  const vault = path.join(root, 'pc1');
  fs.mkdirSync(bare);
  git(bare, 'init', '--bare', '--quiet', '-b', 'main');
  spawnSync('git', ['clone', '--quiet', bare, vault]);
  for (const [k, val] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['core.autocrlf', 'false']]) git(vault, 'config', k, val);
  fs.mkdirSync(path.join(vault, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'Mako', 'Shared', 'README.md'), '# Shared notes\n');
  git(vault, 'checkout', '--quiet', '-B', 'main');
  git(vault, 'add', '.');
  git(vault, 'commit', '--quiet', '-m', 'seed');
  git(vault, 'push', '--quiet', '-u', 'origin', 'main');
  const config = path.join(root, 'vault-memory.json');
  fs.writeFileSync(config, JSON.stringify({ vault, harvestRepos: [] }));
  return { root, bare, vault, config };
}
async function run(args, v) {
  let out = '';
  let err = '';
  const code = await vm.main(args, {
    env: { MAKO_VAULT_MEMORY_CONFIG: v.config, LOCALAPPDATA: v.root }, now: () => new Date('2026-12-03T12:00:00Z'),
    fetch: async () => ({ status: 200, json: async () => [] }), out: (s) => { out += s; }, err: (s) => { err += s; },
    notify: () => {}, sleep: async () => {}, hostname: 'TEST-PC',
  });
  return { code, out, err };
}
const args = (...more) => ['note', '--title', 'Seven', '--pr', PR, ...more];

for (const sync of [true, false]) {
  test(`the real command keeps his lines and says so (${sync ? 'synced' : '--no-sync'})`, async () => {
    const v = makeVault();
    const extra = sync ? [] : ['--no-sync'];
    const first = await run(args('--decision', 'Use X', ...extra), v);
    assert.equal(first.code, 0, first.err);
    const rel = /written: (.+)\n/.exec(first.out)[1];
    const full = path.join(v.vault, ...rel.split('/'));
    fs.appendFileSync(full, '\r\nCall the printer.\r\n');
    const again = await run(args('--decision', 'Use Y', ...extra), v);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /kept 1 line\(s\) added by hand/);
    const text = fs.readFileSync(full, 'utf8');
    assert.ok(text.includes('- [decision] Use Y') && !text.includes('Use X') && text.endsWith(`${HEAD}\nCall the printer.\n`), text);
    if (sync) assert.equal(git(v.bare, 'show', `main:${rel}`), text.trim());
    const third = await run(args('--decision', 'Use Y', ...extra), v);
    assert.match(third.out, /unchanged/);
  });
}

test('a credential in a line he typed is never synced, and the note says it failed', async () => {
  const v = makeVault();
  const rel = /written: (.+)\n/.exec((await run(args(), v)).out)[1];
  const key = 'ghp_' + 'a1B2'.repeat(9);
  fs.appendFileSync(path.join(v.vault, ...rel.split('/')), `\n${key}\n`);
  assert.notEqual((await run(args('--decision', 'Use Y'), v)).code, 0);
  assert.ok(!git(v.bare, 'show', `main:${rel}`).includes(key));
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try { await t.fn(); passed += 1; } catch (e) { failed += 1; console.error(`FAIL: ${t.label}\n${e.stack}`); }
  }
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  console.log(`\nvault-note-hand-lines: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
