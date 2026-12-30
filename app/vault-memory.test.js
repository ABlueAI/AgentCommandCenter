'use strict';
// Tests for scripts/vault-memory.js and scripts/lib/vault-memory-core.js (S48, docs/VAULT-MEMORY.md).
// Every vault is a temporary Git clone of a temporary bare repository standing in for Blue's
// private vault repository, so commit, pull and push run for real. GitHub is a fake fetch: no
// network, no token. Run: node app/vault-memory.test.js. It lives in app/ so the App tests job
// (npm test, app/run-tests.js) runs it; the Pester job is already near its 30-minute limit.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('../scripts/lib/vault-memory-core');
const vm = require('../scripts/vault-memory');

let passed = 0;
let failed = 0;
const pending = [];
function test(label, fn) { pending.push({ label, fn }); }

const temps = [];
function tempDir(name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mvm-${name}-`));
  temps.push(d);
  return d;
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function count(cwd) { return Number(git(cwd, 'rev-list', '--count', 'HEAD')); }

// A bare "vault repository" with one commit, and a clone of it to act as a PC's vault.
function makeVault() {
  const root = tempDir('vault');
  const bare = path.join(root, 'remote.git');
  fs.mkdirSync(bare);
  git(bare, 'init', '--bare', '--quiet');
  const seed = path.join(root, 'seed');
  spawnSync('git', ['clone', '--quiet', bare, seed]);
  fs.mkdirSync(path.join(seed, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(seed, 'Mako', 'Shared', 'README.md'), '# Shared notes\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '--quiet', '-m', 'seed');
  git(seed, 'push', '--quiet', 'origin', 'HEAD:main');
  const clone = (name) => {
    const dir = path.join(root, name);
    const r = spawnSync('git', ['clone', '--quiet', '-b', 'main', bare, dir], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    git(dir, 'config', 'user.name', 'Test');
    git(dir, 'config', 'user.email', 'test@example.invalid');
    git(dir, 'config', 'core.autocrlf', 'false');
    return dir;
  };
  const vault = clone('pc1');
  const config = path.join(root, 'vault-memory.json');
  fs.writeFileSync(config, JSON.stringify({ vault, harvestRepos: ['ABlueAI/AgentCommandCenter'] }));
  return { root, bare, vault, config, clone };
}

const NOON = new Date('2026-12-03T12:00:00Z');

async function run(args, v, extra = {}) {
  const out = [];
  const err = [];
  const notified = [];
  const code = await vm.main(args, {
    // LOCALAPPDATA of its own, so no real stuck-sync marker on the test machine is read.
    env: { MAKO_VAULT_MEMORY_CONFIG: v ? v.config : path.join(os.tmpdir(), 'mvm-none', 'missing.json'), LOCALAPPDATA: tempDir('localappdata') },
    now: () => extra.now || NOON,
    fetch: extra.fetch || (async () => ({ status: 200, json: async () => [] })),
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    notify: (k) => notified.push(k),
    sleep: async () => {},
    hostname: 'TEST-PC',
    ...extra.deps,
  });
  return { code, out: out.join(''), err: err.join(''), notified };
}

function fakeGitHub(prs, status = 200) {
  const calls = [];
  const f = async (url) => { calls.push(url); return { status, json: async () => prs }; };
  f.calls = calls;
  return f;
}

function pr(number, title, mergedAt, body = '', login = 'ABlueAgent', ref = `claude/test-${number}`) {
  return { number, title, merged_at: mergedAt, updated_at: mergedAt, body, user: { login }, head: { ref } };
}

// A fake GitHub that answers per repository: { 'owner/name': prs | { status } }.
function fakeGitHubByRepo(map) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const repo = /repos\/([^/]+\/[^/]+)\/pulls/.exec(url)[1];
    const v = map[repo] || [];
    return Array.isArray(v) ? { status: 200, json: async () => v } : { status: v.status, json: async () => ({}) };
  };
  f.calls = calls;
  return f;
}

// Make every push to the vault repository fail, as a full disk or a revoked key would.
function refusePushes(bare) {
  const hook = path.join(bare, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\necho refused by test >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
}

const DAY = 24 * 3600 * 1000;

function read(dir, rel) { return fs.readFileSync(path.join(dir, ...rel.split('/')), 'utf8'); }
function exists(dir, rel) { return fs.existsSync(path.join(dir, ...rel.split('/'))); }
function taskFiles(dir) {
  const out = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(f); } };
  walk(path.join(dir, 'Mako', 'Projects'));
  return out.filter((f) => f.split(path.sep).includes('Tasks'));
}

// ---------------------------------------------------------------- core

test('core: a task key comes from the PR URL, else from --task; anything else is refused', () => {
  assert.equal(core.taskKey({ pr: 'https://github.com/ABlueAI/AgentCommandCenter/pull/411' }), 'pr:ABlueAI/AgentCommandCenter#411');
  assert.equal(core.taskKey({ task: 'claude/s48-vault' }), 'task:claude/s48-vault');
  assert.throws(() => core.taskKey({ pr: 'https://example.com/pull/1' }), /Not a GitHub pull request URL/);
  assert.throws(() => core.taskKey({ task: 'a b' }), /task id may use/);
  assert.throws(() => core.taskKey({}), /--pr <url> or --task <id>/);
});

test('core: a note round-trips through its front matter and sections', () => {
  const b = core.buildNoteData({ title: 'S48: Vault memory', pr: 'https://github.com/ABlueAI/AgentCommandCenter/pull/411', date: '2026-12-03', outcome: 'Built it.', decisions: ['Git route'], next: ['Set up H1'], agent: 'claude', branch: 'claude/x' });
  const n = core.parseNote(b.text);
  assert.equal(n.fields['mako-task'], 'pr:ABlueAI/AgentCommandCenter#411');
  assert.equal(n.fields.date, '2026-12-03');
  assert.equal(n.fields.status, 'finished');
  assert.deepEqual(n.observations('decision'), ['Git route']);
  assert.deepEqual(n.observations('next'), ['Set up H1']);
  assert.equal(n.fields.project, 'AgentCommandCenter', 'a PR note\'s project is its repository\'s name');
  assert.equal(b.path, 'Mako/Projects/AgentCommandCenter/Tasks/2026-12/2026-12-03 AgentCommandCenter-411 S48 Vault memory.md');
  assert.match(b.text, /^- \[source\] https:\/\/github\.com\/ABlueAI\/AgentCommandCenter\/pull\/411$/m);
  // basic-memory's format (NOTE-FORMAT.md at 51c2f26): title, type and tags in the front matter,
  // and every fact as "- [category] content".
  assert.equal(n.fields.title, 'S48: Vault memory');
  assert.equal(n.fields.type, 'task');
  assert.deepEqual(n.fields.tags, ['mako-task']);
  assert.match(b.text, /^## Observations$/m);
  assert.match(b.text, /^- \[outcome\] Built it\.$/m);
  assert.match(b.text, /^- \[decision\] Git route$/m);
  assert.match(b.text, /^- \[next\] Set up H1$/m);
  assert.equal(core.buildNoteData({ title: 'x', pr: 'https://github.com/a/b/pull/1', project: 'Other', date: '2026-12-03' }).data.project, 'Other', '--project overrides the repository name');
});

test('core: a note path never leaves its project\'s Tasks folder, whatever the title, id or project', () => {
  const b = core.buildNoteData({ title: '../../../etc/passwd \\ C:\\Windows', task: 'x/../../y', project: 'Mako', date: '2026-12-03' });
  assert.ok(b.path.startsWith('Mako/Projects/Mako/Tasks/2026-12/'));
  assert.ok(!b.path.slice('Mako/Projects/Mako/Tasks/2026-12/'.length).includes('/'));
  assert.ok(!b.path.includes('..'));
  for (const bad of ['..', '../Shared', 'a/b', 'a\\b', '.hidden', 'x..y', '', ' ', 'a'.repeat(65)]) {
    assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: bad, date: '2026-12-03' }), bad ? /project name may use/ : /Give the note's project/, JSON.stringify(bad));
  }
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03' }), /Give the note's project with --project/, 'a --task note names its project');
});

test('core: a PuTTY key file of any version is refused (issue #977)', () => {
  const ppk3 = ['PuTTY-User-Key-File-3', ' ssh-ed25519\nEncryption: none\nPublic-Lines: 2\n'].join(':');
  assert.deepEqual(core.findSecrets(ppk3), ['PuTTY key file']);
  assert.throws(() => core.buildNoteData({ title: 'x', task: 't', project: 'Mako', date: '2026-12-03', next: [`use ${ppk3.split('\n')[0]}`] }), (e) => e.code === 'SECRET');
  assert.deepEqual(core.findSecretsInBuffer(Buffer.from(ppk3, 'utf16le')), ['PuTTY key file'], 'a Notepad "Unicode" copy too');
  for (const v of ['2', '4', '10']) assert.deepEqual(core.findSecrets(`PuTTY-User-Key-File-${v}` + ': ssh-rsa'), ['PuTTY key file'], `version ${v} too`);
  assert.deepEqual(core.findSecrets('PuTTYgen writes PuTTY-User-Key-File-3 files by default'), [], 'the name in prose, with no colon, is not a key file');
});

test('core: credentials are refused in any field', () => {
  const tokens = ['ghp_' + 'a'.repeat(36), 'github_pat_' + 'B'.repeat(40), 'sk-ant-api03-' + 'c'.repeat(30), ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '), 'AKIA' + 'D'.repeat(16), 'AIza' + 'e'.repeat(35)];
  for (const t of tokens) {
    assert.throws(() => core.buildNoteData({ title: 'x', task: 't', project: 'Mako', date: '2026-12-03', next: [`use ${t}`] }), (e) => e.code === 'SECRET', t.slice(0, 12));
  }
  assert.deepEqual(core.findSecrets('a normal sentence about tokens and keys'), []);
  assert.deepEqual(core.findSecrets('sk-' + 'a'.repeat(40)), ['OpenAI-style key']);
  assert.deepEqual(core.findSecrets('sk-proj-' + 'b'.repeat(40)), ['OpenAI-style key']);
  assert.deepEqual(core.findSecrets('xoxb-' + '1'.repeat(12)), ['Slack token']);
  assert.deepEqual(core.findSecrets('sk-short and xoxb-short'), [], 'short look-alikes are not credentials');
  // The private-key shapes the PEM pattern missed, from the Composer's generated list (assembled
  // here so no key-shaped text sits in the repository).
  for (const header of [['-----BEGIN PGP', 'PRIVATE KEY BLOCK-----'], ['---- BEGIN SSH2', 'ENCRYPTED PRIVATE KEY ----'], ['-----BEGIN', 'PRIVATE KEY-----'], ['-----BEGIN ENCRYPTED', 'PRIVATE KEY-----']]) {
    const t = header.join(' ');
    assert.deepEqual(core.findSecrets(`key:\n${t}\nAAAA`), ['private key'], t);
    assert.throws(() => core.buildNoteData({ title: 'x', task: 't', project: 'Mako', date: '2026-12-03', decisions: [`kept ${t}`] }), (e) => e.code === 'SECRET', t);
  }
  // A PuTTY header is named once, by its own pattern, not also as a private key.
  assert.deepEqual(core.findSecrets(['key:', 'PuTTY-User-Key-File-2: ssh-rsa', 'AAAA'].join('\n')), ['PuTTY key file']);
  assert.deepEqual(core.findSecrets('a public key: -----BEGIN PUBLIC KEY-----'), [], 'a public key is not a credential');
  // A header's bare name in prose is not a key; written with its dashes (or a PuTTY one with its
  // colon) it is refused, in a sentence too, since that is what a key file's first line looks like.
  assert.deepEqual(core.findSecrets('the BEGIN RSA PRIVATE KEY header and a PuTTY-User-Key-File-2 file'), [], 'a header\'s bare name in prose is not refused');
  assert.deepEqual(core.findSecrets(`the ${['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')} header`), ['private key'], 'with its dashes it is refused, in prose too');
  assert.deepEqual(core.findSecrets(`a ${['PuTTY-User-Key-File', '2:'].join('-')} ssh-rsa line`), ['PuTTY key file'], 'with its colon it is refused, in prose too');
  // The sync's and the push's file scan (findSecretsInBuffer) refuse the new shapes, in UTF-8 and UTF-16.
  const pgp = ['-----BEGIN PGP', 'PRIVATE KEY BLOCK-----'].join(' ');
  assert.deepEqual(core.findSecretsInBuffer(Buffer.from(`x\n${pgp}\n`, 'utf8')), ['private key']);
  assert.deepEqual(core.findSecretsInBuffer(Buffer.from(`x\n${pgp}\n`, 'utf16le')), ['private key']);
});

test('core: text is cleaned to one bounded line without controls, bidi marks or HTML comments', () => {
  assert.equal(core.cleanLine('a\nb\u202e c <!-- hidden --> d\u0007'), 'a b c d');
  assert.equal(core.cleanLine('x'.repeat(700)).length, 600);
  assert.doesNotMatch(core.cleanLine('a <!<!-- x -->-- b <!-- never closed'), /<!--|--!?>/);
  assert.equal(core.cleanLine('a <!-- hidden --!> b'), 'a b', 'a comment ended by "--!>" is removed too');
  assert.doesNotMatch(core.cleanLine('a --!> b <!-- c'), /<!--|--!?>/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', next: Array(21).fill('x') }), /At most 20/);
  // A decision over 600 characters is refused, never cut and saved shorter.
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', decisions: ['d'.repeat(601)] }), (e) => /^Refused: a list item is 601 characters, over the 600 allowed\. Shorten it or split it in two\. Nothing was written\.$/.test(e.message), 'the refusal quotes none of the item');
  const spaced = 'a' + ' '.repeat(50) + 'b'.repeat(590);
  assert.deepEqual(core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', decisions: [spaced] }).data.decisions, ['a ' + 'b'.repeat(590)], 'the length counts after cleaning');
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', next: ['n'.repeat(700)] }), /over the 600 allowed/);
  assert.deepEqual(core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', decisions: ['d'.repeat(600)] }).data.decisions, ['d'.repeat(600)], 'exactly 600 characters is kept whole');
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-02-30' }), /Not a date/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', sources: ['javascript:alert(1)'] }), /https:\/\/ link/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', status: 'done' }), /--status/);
});

test('core: a PR summary is the TLDR line, comments removed, else the first plain line', () => {
  assert.equal(core.prSummary('## TLDR\n<!-- x -->\n**Summary:** Does a thing. <!-- y -->\n'), 'Does a thing.');
  assert.equal(core.prSummary('## Title\n\nFirst plain line.\nSecond.'), 'First plain line.');
  assert.equal(core.prSummary(null), '');
  assert.doesNotMatch(core.prSummary('**Summary:** a <!<!-- -->-- b'), /<!--/);
  const h = core.buildNoteData({ title: '<img src=x onerror=alert(1)>', pr: 'https://github.com/a/b/pull/1', date: '2026-12-03', outcome: '<script>x</script> & co', source: 'harvest' });
  assert.doesNotMatch(h.text, /<img|<script/);
  assert.match(h.text, /&lt;script&gt;x&lt;\/script&gt; &amp; co/);
});

test('core: the index reports unreadable and duplicate notes, and supersedes strike decisions', () => {
  const a = core.buildNoteData({ title: 'Old', task: 'a', project: 'Mako', date: '2026-12-01', decisions: ['Use X'], next: ['Do A'] });
  const b = core.buildNoteData({ title: 'New', task: 'b', project: 'Mako', date: '2026-12-02', decisions: ['Use Y'], next: ['Do B'], supersedes: ['task:a'] });
  const idx = core.indexNotes([
    { path: a.path, text: a.text }, { path: b.path, text: b.text },
    { path: 'Mako/Projects/Mako/Tasks/x/dup.md', text: a.text }, { path: 'Mako/Projects/Mako/Tasks/x/plain.md', text: '# no front matter' },
  ]);
  assert.equal(idx.notes.length, 2);
  assert.equal(idx.problems.length, 2);
  assert.match(idx.problems.join('\n'), /same task key/);
  assert.match(idx.problems.join('\n'), /no valid "mako-task"/);
  const dec = core.renderDecisions(idx);
  assert.match(dec, /~~2026-12-01 · Use X~~ \(replaced by \[\[/);
  assert.match(dec, /^- 2026-12-02 · Use Y · /m);
  const hand = core.renderHandoff(idx, '2026-12-03');
  assert.match(hand, /Do B/);
  assert.doesNotMatch(hand, /Do A/, 'a superseded task\'s next step drops off');
  assert.match(core.renderHandoff(idx, '2026-12-20'), /Nothing open/, 'steps expire after 14 days');
});

test('core: missing nights are counted from the first night, at most a week back', () => {
  assert.deepEqual(core.missingNights({ today: '2026-12-05', firstNight: '2026-12-03', nightlyDates: ['2026-12-03'] }), ['2026-12-04']);
  assert.deepEqual(core.missingNights({ today: '2026-12-03', firstNight: '2026-12-03', nightlyDates: [] }), []);
  assert.deepEqual(core.missingNights({ today: '2026-12-03', firstNight: null, nightlyDates: [] }), []);
  assert.equal(core.missingNights({ today: '2026-12-30', firstNight: '2026-12-01', nightlyDates: [] }).length, 7);
});

// Issue #894: git's output past what one call reads gives a plain reason, not a bare "spawnSync git
// ENOBUFS"; the limit is 64 MB (Node's own default, 1 MB, was hit by a large unpushed range).
test('git: output past the limit fails with a plain reason; the limit is 64 MB, and output under it is read whole', () => {
  const dir = tempDir('enobufs');
  git(dir, 'init', '-q');
  // About 1.1 MB of listing, more than Node's 1 MB default: 11,000 files with 100-character names.
  const names = [];
  for (let i = 0; i < 11000; i += 1) names.push(`${String(i).padStart(6, '0')}-${'n'.repeat(93)}.md`);
  for (const n of names) fs.writeFileSync(path.join(dir, n), '');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'many files');
  assert.equal(vm.GIT_MAX_BUFFER, 64 * 1024 * 1024);
  const whole = vm.git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']);
  assert.equal(whole.status, 0, whole.stderr);
  assert.ok(whole.stdout.length > 1024 * 1024, `the listing is over 1 MB (${whole.stdout.length} characters)`);
  assert.equal(whole.stdout.trim().split('\n').length, names.length, 'every file is listed, none cut');
  const cut = vm.git(dir, ['ls-tree', '-r', '--name-only', 'HEAD'], { maxBuffer: 1024 * 1024 });
  assert.equal(cut.status, -1);
  assert.match(cut.stderr, /^git ls-tree printed more than the 1 MB vault memory reads \(too many commits or files waiting to check at once\), so it was not read \(ENOBUFS\)$/);
  assert.throws(() => vm.git(dir, ['ls-tree', '-r', '--name-only', 'HEAD'], { maxBuffer: 1024 * 1024, allowFail: false }),
    /^Error: git ls-tree failed: git ls-tree printed more than the 1 MB vault memory reads/);
  // Any other failure keeps git's own words.
  const other = vm.git(dir, ['rev-parse', '--verify', 'no-such-branch']);
  assert.notEqual(other.status, 0);
  assert.doesNotMatch(other.stderr, /ENOBUFS/);
});

test('core: recall needs every word and ranks by matches, then newest', () => {
  const files = [
    { path: 'a.md', text: '---\ndate: "2026-12-01"\ntitle: "A"\n---\nvault vault memory' },
    { path: 'b.md', text: '---\ndate: "2026-12-02"\ntitle: "B"\n---\nvault memory' },
    { path: 'c.md', text: 'vault only' },
  ];
  const r = core.recall(files, 'Vault MEMORY');
  assert.deepEqual(r.hits.map((h) => h.path), ['a.md', 'b.md']);
  assert.equal(core.recall(files, 'nothing here').total, 0);
  assert.throws(() => core.recall(files, '  the  '), /Give one or more words/);
});

test('core: an agent\'s note outranks the tidy\'s for the same task, and the duplicate is reported', () => {
  const h = core.buildNoteData({ title: 'From PR', pr: 'https://github.com/o/r/pull/5', date: '2026-12-01', status: 'merged', source: 'harvest' });
  const a = core.buildNoteData({ title: 'From agent', pr: 'https://github.com/o/r/pull/5', date: '2026-12-01', decisions: ['Agent decision'] });
  for (const order of [[h, a], [a, h]]) {
    const idx = core.indexNotes(order.map((n, i) => ({ path: `Mako/Projects/r/Tasks/x/${i}.md`, text: n.text })));
    assert.equal(idx.notes.length, 1);
    assert.equal(idx.notes[0].title, 'From agent');
    assert.match(idx.problems.join('\n'), /same task key/);
  }
});

test('core: notes with Windows line endings parse the same', () => {
  const b = core.buildNoteData({ title: 'CRLF', task: 'c', project: 'Mako', date: '2026-12-03', decisions: ['D1'], next: ['N1'] });
  const n = core.parseNote('\ufeff' + b.text.replace(/\n/g, '\r\n'));
  assert.equal(n.fields['mako-task'], 'task:c');
  assert.deepEqual(n.observations('decision'), ['D1']);
  assert.deepEqual(n.observations('next'), ['N1']);
  const idx = core.indexNotes([{ path: b.path, text: b.text.replace(/\n/g, '\r\n') }]);
  assert.equal(idx.problems.length, 0);
  assert.match(core.renderDecisions(idx), /D1/);
});

test('core: a harvested PR from a bot or a fork is written; the same values from an agent are refused', () => {
  for (const login of ['dependabot[bot]', 'mako-agents[bot]']) {
    const b = core.buildNoteData({ title: 'Bump', pr: 'https://github.com/o/r/pull/7', date: '2026-12-03', status: 'merged', source: 'harvest', agent: login, branch: 'fork:weird~branch' });
    const n = core.parseNote(b.text);
    assert.equal(n.fields.agent, login.replace('[bot]', ' bot'));
    assert.equal(n.fields.branch, undefined, 'a branch name that is not plain is left out');
  }
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', agent: 'x[bot]' }), /--agent/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', project: 'Mako', date: '2026-12-03', branch: 'a~b' }), /--branch/);
});

test('core: credentials are found in UTF-16 (both byte orders) and in binary files', () => {
  const token = 'ghp_' + 'u'.repeat(36);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`note ${token}`, 'utf16le')]);
  assert.deepEqual(core.findSecretsInBuffer(le), ['GitHub token']);
  const be = Buffer.from(Buffer.from(`note ${token}`, 'utf16le')).swap16();
  assert.deepEqual(core.findSecretsInBuffer(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), ['GitHub token']);
  const bin = Buffer.concat([Buffer.from([0, 1, 2, 0xff, 0]), Buffer.from(token), Buffer.from([0, 0])]);
  assert.deepEqual(core.findSecretsInBuffer(bin), ['GitHub token']);
  assert.deepEqual(core.findSecretsInBuffer(Buffer.from('plain text, nothing here')), []);
});

test('core: only Obsidian\'s folder, Git\'s files and the vault\'s agent rules are protected from pulls', () => {
  for (const p of ['.obsidian/community-plugins.json', '.obsidian/plugins/x/main.js', '.OBSIDIAN/app.json', '.gitignore', 'Notes/.gitattributes', '.gitmodules', 'AGENTS.md', 'CLAUDE.md']) {
    assert.equal(core.isProtectedPath(p), true, p);
  }
  for (const p of ['Mako/Projects/Mako/Tasks/2026-12/a.md', 'Notes/AGENTS.md', 'Mako index.md', 'obsidian-notes.md']) {
    assert.equal(core.isProtectedPath(p), false, p);
  }
});

test('core: a path is inside another the way the PC compares paths', () => {
  assert.equal(vm.samePathOrInside('/a/b/c', '/a/b', 'linux'), true);
  assert.equal(vm.samePathOrInside('/a/b', '/a/b/', 'linux'), true);
  assert.equal(vm.samePathOrInside('/a/bc', '/a/b', 'linux'), false);
  assert.equal(vm.samePathOrInside('/A/b/c', '/a/b', 'linux'), false);
  assert.equal(vm.samePathOrInside('D:\\Workspace\\Agent-Command-Center\\vault', 'd:\\workspace\\agent-command-center', 'win32'), true);
  assert.equal(vm.samePathOrInside('D:\\Workspace\\Mako-Vault', 'D:\\Workspace\\agent-command-center', 'win32'), false);
});

// ---------------------------------------------------------------- note

test('note: writes one note, commits and pushes it; a second PC\'s clone reads it', async () => {
  const v = makeVault();
  const r = await run(['note', '--title', 'S48: Vault memory', '--pr', 'https://github.com/ABlueAI/AgentCommandCenter/pull/411', '--outcome', 'Built.', '--decision', 'Git route', '--next', 'H1 set-up'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /written: Mako\/Projects\/AgentCommandCenter\/Tasks\/2026-12\//);
  assert.match(r.out, /synced/);
  const other = v.clone('pc2');
  assert.equal(taskFiles(other).length, 1);
  assert.match(fs.readFileSync(taskFiles(other)[0], 'utf8'), /mako-task: "pr:ABlueAI\/AgentCommandCenter#411"/);
});

test('note: the same task twice is one note; unchanged input makes no commit; new input updates it', async () => {
  const v = makeVault();
  const args = ['note', '--title', 'T', '--task', 'claude/t1', '--project', 'Mako', '--outcome', 'one'];
  assert.equal((await run(args, v)).code, 0);
  const commits = count(v.vault);
  const again = await run(args, v);
  assert.equal(again.code, 0);
  assert.match(again.out, /unchanged/);
  assert.equal(count(v.vault), commits);
  const upd = await run(['note', '--title', 'T renamed', '--task', 'claude/t1', '--project', 'Mako', '--outcome', 'two'], v);
  assert.match(upd.out, /updated/);
  assert.equal(taskFiles(v.vault).length, 1);
  assert.match(fs.readFileSync(taskFiles(v.vault)[0], 'utf8'), /two/);
});

test('note: --json supplies the fields', async () => {
  const v = makeVault();
  const j = path.join(v.root, 'n.json');
  fs.writeFileSync(j, JSON.stringify({ title: 'From JSON', task: 'j1', project: 'Mako', outcome: 'ok', decisions: ['d1', 'd2'], next: 'n1' }));
  const r = await run(['note', '--json', j, '--no-sync'], v);
  assert.equal(r.code, 0, r.err);
  const n = core.parseNote(fs.readFileSync(taskFiles(v.vault)[0], 'utf8'));
  assert.deepEqual(n.observations('decision'), ['d1', 'd2']);
  assert.deepEqual(n.observations('next'), ['n1']);
});

test('note: a credential is refused, nothing is written, the failure is logged and Blue is notified', async () => {
  const v = makeVault();
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--outcome', 'ghp_' + 'z'.repeat(36)], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /credential/);
  assert.equal(taskFiles(v.vault).length, 0);
  assert.deepEqual(r.notified, ['note-failed']);
  const log = read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl');
  assert.match(log, /refused-secret/);
  assert.doesNotMatch(log, /ghp_/);
});

// Blue, 2026-12-27 on PR #976 ("Hold for the fix"): the same way out as the credential refusal.
test('note: a list item over 600 characters is refused, logged and Blue is notified, and the nightly report names it', async () => {
  for (const flag of ['--decision', '--next', '--supersedes', '--source']) {
    const v = makeVault();
    const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', flag, 'zq'.repeat(301)], v);
    assert.equal(r.code, 1, flag);
    assert.match(r.err, /FAILED: Refused: a list item is 602 characters, over the 600 allowed/, flag);
    assert.equal(taskFiles(v.vault).length, 0, flag);
    assert.deepEqual(r.notified, ['note-failed'], flag);
    const lines = read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl').trim().split('\n');
    assert.equal(lines.length, 1, flag);
    assert.equal(JSON.parse(lines[0]).stage, 'refused-too-long', flag);
    assert.match(JSON.parse(lines[0]).message, /602 characters, over the 600 allowed.*Nothing was written/, flag);
    assert.doesNotMatch(lines[0], /zq/, 'the log quotes none of the item');
    if (flag !== '--decision') continue;
    const t = await run(['tidy'], v, { fetch: fakeGitHub([]) });
    assert.equal(t.code, 1, 'a night with a refused note is a failed night');
    assert.match(t.out, /problem: A task note failed on test-pc at .*refused-too-long.*over the 600 allowed/);
  }
});

test('note: not set up on this PC exits 3 and writes nothing', async () => {
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], null);
  assert.equal(r.code, 3);
  assert.match(r.err, /not set up on this PC/);
});

test('note: bad input exits 2 without notifying', async () => {
  const v = makeVault();
  const r = await run(['note', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 2);
  assert.match(r.err, /--title/);
  assert.deepEqual(r.notified, []);
  assert.equal((await run(['note', '--bogus'], v)).code, 2);
  assert.equal((await run(['frobnicate'], v)).code, 2);
});

test('note: a vault inside the public repository, or synced with it, is refused', async () => {
  const inside = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--vault', vm.REPO_ROOT], null);
  assert.equal(inside.code, 1);
  assert.match(inside.err, /inside the public Mako repository/);
  const v = makeVault();
  git(v.vault, 'remote', 'set-url', 'origin', 'https://github.com/ABlueAI/AgentCommandCenter.git');
  const pub = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(pub.code, 1);
  assert.match(pub.err, /remote is the public Mako repository/);
  assert.equal(taskFiles(v.vault).length, 0);
  const sub = path.join(v.vault, 'sub');
  fs.mkdirSync(sub);
  const nested = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--vault', sub], v);
  assert.match(nested.err, /top of its Git clone/);
  const plain = tempDir('plain');
  assert.match((await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--vault', plain], v)).err, /not a Git clone/);
});

test('note: a pull that fails keeps the commit, logs the failure and notifies', async () => {
  const v = makeVault();
  git(v.vault, 'remote', 'set-url', 'origin', path.join(v.root, 'gone.git'));
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /saved in the vault folder but did not sync: git pull failed/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.equal(taskFiles(v.vault).length, 1);
  assert.match(git(v.vault, 'log', '-1', '--format=%s'), /Task note: task:t/);
  assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"pull"/);
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'rebase-merge')), false);
});

test('note: a conflicting edit on another PC is aborted, never forced', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'README.md'), '# from pc2\n');
  git(pc2, 'commit', '--quiet', '-am', 'pc2 edit');
  git(pc2, 'push', '--quiet');
  // pc1 edits the same line and has it committed alongside a note's sync.
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# from pc1\n');
  git(v.vault, 'commit', '--quiet', '-am', 'pc1 edit');
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /git pull failed/);
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'rebase-merge')), false, 'the rebase was aborted');
  assert.equal(read(v.vault, 'Mako/Shared/README.md'), '# from pc1\n');
  assert.match(git(v.bare, 'log', '-1', '--format=%s', 'main'), /pc2 edit/, 'the remote was not overwritten');
});

test('note and sync: Blue\'s uncommitted edit is committed before the pull, so a conflict leaves it in a commit, never in the stash or with conflict markers', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'README.md'), '# from pc2\n');
  git(pc2, 'commit', '--quiet', '-am', 'pc2 edit');
  git(pc2, 'push', '--quiet');
  // Blue's uncommitted edit on pc1 to the same line. The note commits it before its pull (worker E's
  // queue, 2026-12-24), so the rebase itself conflicts, is aborted, and the edit stays in a commit.
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# from pc1\n');
  const pushedBefore = git(v.bare, 'rev-parse', 'main');
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /git pull failed \(nothing was forced; the commit stays local\)/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.equal(git(v.vault, 'ls-files', '--unmerged'), '', 'no file is left unmerged');
  assert.throws(() => git(v.vault, 'rev-parse', '--verify', '--quiet', 'refs/stash'), 'nothing was left in the stash');
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'rebase-merge')), false, 'the rebase was aborted');
  assert.match(git(v.vault, 'log', '--format=%s', 'HEAD'), /Vault edits on test-pc before a task note/, 'Blue\'s edit is in its own commit');
  assert.equal(git(v.vault, 'show', 'HEAD:Mako/Shared/README.md').includes('# from pc1'), true, 'his edit is committed whole');
  assert.equal(read(v.vault, 'Mako/Shared/README.md'), '# from pc1\n', 'and still in his note');
  assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'nothing was pushed');
  const s = await run(['sync'], v);
  assert.equal(s.code, 1);
  assert.match(s.err, /git pull failed/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'a later sync pushes nothing either');
  assert.doesNotMatch(git(v.vault, 'show', 'HEAD:Mako/Shared/README.md'), /<<<<<<<|>>>>>>>/, 'no conflict markers were committed');
});

// A note saved while the pull's rebase runs (worker E's queue, 2026-12-24: 8 of 60 tries ended with
// "success", the other edit gone from its note and left in Git's stash). Git's reference-transaction
// hook stands in for Blue's two saves: the first lands once the fetch has run (after the sync's own
// commit, so the rebase's autostash takes it), the second just before the autostash goes back.
function raceSaves(vault, rel) {
  const hook = path.join(vault, '.git', 'hooks', 'reference-transaction');
  fs.writeFileSync(hook, [
    '#!/bin/sh',
    '[ "$1" = committed ] || exit 0',
    'while read old new ref; do',
    `  if [ "$ref" = refs/remotes/origin/main ] && [ ! -f .git/race-1 ]; then : > .git/race-1; printf 'first save\\n' > '${rel}'; fi`,
    `  if [ "$ref" = refs/heads/main ] && [ -f .git/race-1 ] && [ ! -f .git/race-2 ]; then : > .git/race-2; printf 'second save\\n' > '${rel}'; fi`,
    'done',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 });
}

for (const cmd of ['sync', 'note', 'tidy']) {
  test(`${cmd}: an edit left in Git's stash by a save during the pull stops it as a conflict, never "success"`, async () => {
    const v = makeVault();
    const pc2 = v.clone('pc2');
    fs.mkdirSync(path.join(pc2, 'Mako', 'Projects', 'Mako'), { recursive: true });
    fs.writeFileSync(path.join(pc2, 'Mako', 'Projects', 'Mako', 'other.md'), '# from pc2\n');
    git(pc2, 'add', '.');
    git(pc2, 'commit', '--quiet', '-m', 'pc2 note');
    git(pc2, 'push', '--quiet');
    fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'Blue.md'), 'saved before\n');
    git(v.vault, 'add', '.');
    git(v.vault, 'commit', '--quiet', '-m', 'Blue note');
    raceSaves(v.vault, 'Mako/Shared/Blue.md');
    const pushedBefore = git(v.bare, 'rev-parse', 'main');
    const r = cmd === 'sync' ? await run(['sync'], v)
      : cmd === 'note' ? await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v)
        : await run(['tidy'], v);
    assert.ok(fs.existsSync(path.join(v.vault, '.git', 'race-2')), 'both saves landed during the run');
    if (cmd === 'tidy') {
      // The tidy reports its problems in its night's note; it stops its own sync.
      assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(NOON)}.md`), /could not be put back in its note/);
    } else {
      assert.equal(r.code, 1, r.err);
      assert.match(r.err, /an edit not yet committed could not be put back in its note/);
      assert.match(r.err, /git stash pop/);
      assert.doesNotMatch(r.out, /pushed|synced with the vault repository/, 'never reported as success');
    }
    assert.match(git(v.vault, 'stash', 'list'), /autostash/, 'the first save is in the stash, where the message says');
    assert.equal(git(v.vault, 'show', 'stash@{0}:Mako/Shared/Blue.md'), 'first save');
    assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'nothing was pushed');
    if (cmd === 'note') {
      assert.deepEqual(r.notified, ['note-failed'], 'the note shows its toast');
      assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"conflict"/);
      assert.equal(taskFiles(v.vault).length, 0, 'no note was written over a lost edit');
    }
    // The refusal lasts (review run 1 on PR #938): the next sync and note stop too, until the edit is back.
    fs.rmSync(path.join(v.vault, '.git', 'hooks', 'reference-transaction'));
    const again = await run(['sync'], v);
    assert.equal(again.code, 1, again.err);
    assert.match(again.err, /an edit a pull left in Git's stash is not back in its note yet/);
    assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'the next sync pushes nothing either');
    const note = await run(['note', '--title', 'y', '--task', 'u', '--project', 'Mako'], v);
    assert.equal(note.code, 1, note.err);
    assert.deepEqual(note.notified, ['note-failed']);
    // Blue puts the edit back (here: drops the second save, then pops), and the next sync goes on.
    git(v.vault, 'checkout', '--', 'Mako/Shared/Blue.md');
    git(v.vault, 'stash', 'pop', '--quiet');
    assert.equal(read(v.vault, 'Mako/Shared/Blue.md'), 'first save\n');
    const ok = await run(['sync'], v);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(git(v.bare, 'show', 'main:Mako/Shared/Blue.md'), 'first save');
    assert.equal(fs.existsSync(path.join(v.vault, '.git', 'mako-vault-stash-left')), false, 'the marker is gone once the edit is back');
  });
}

test('sync: a pop of the left edit that conflicts keeps the entry; the conflict is reported first, and merging by hand then "git stash drop" lets the next sync go on', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.mkdirSync(path.join(pc2, 'Mako', 'Projects', 'Mako'), { recursive: true });
  fs.writeFileSync(path.join(pc2, 'Mako', 'Projects', 'Mako', 'other.md'), '# from pc2\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'pc2 note');
  git(pc2, 'push', '--quiet');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'Blue.md'), 'saved before\n');
  git(v.vault, 'add', '.');
  git(v.vault, 'commit', '--quiet', '-m', 'Blue note');
  raceSaves(v.vault, 'Mako/Shared/Blue.md');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /If the pop refuses or shows a conflict, Git keeps the entry/);
  assert.match(r.err, /git stash drop/);
  fs.rmSync(path.join(v.vault, '.git', 'hooks', 'reference-transaction'));
  const pushedBefore = git(v.bare, 'rev-parse', 'main');
  // Blue commits the second save by hand, then pops the first: the pop conflicts and Git keeps it.
  git(v.vault, 'commit', '--quiet', '-am', 'second save');
  const pop = spawnSync('git', ['-C', v.vault, 'stash', 'pop', '--quiet'], { encoding: 'utf8' });
  assert.notEqual(pop.status, 0, 'the pop conflicted');
  assert.match(git(v.vault, 'stash', 'list'), /autostash/, 'Git kept the entry');
  const s = await run(['sync'], v);
  assert.equal(s.code, 1, s.err);
  assert.match(s.err, /unresolved conflicts \(Mako\/Shared\/Blue\.md\)/, 'the conflict is reported first');
  assert.match(s.err, /git stash drop/);
  const n = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(n.code, 1, n.err);
  assert.match(n.err, /unresolved conflicts/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'nothing was pushed');
  // Merge by hand, add, drop: the next sync goes on and the marker is gone.
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'Blue.md'), 'first save\nsecond save\n');
  git(v.vault, 'add', 'Mako/Shared/Blue.md');
  git(v.vault, 'stash', 'drop', '--quiet');
  const ok = await run(['sync'], v);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/Blue.md'), 'first save\nsecond save');
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'mako-vault-stash-left')), false, 'the marker is gone once the entry left the stash');
});

test('sync: a stash entry Blue already had is not a pull\'s leftover: a pull with new commits goes on and leaves it as it was', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'pc2.md'), '# pc2\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'pc2 note');
  git(pc2, 'push', '--quiet');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# stashed by Blue\n');
  git(v.vault, 'stash', '--quiet');
  const tip = git(v.vault, 'rev-parse', 'refs/stash');
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /pulled and pushed/);
  assert.equal(git(v.vault, 'rev-parse', 'refs/stash'), tip, 'his stash entry is unchanged');
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/pc2.md'), '# pc2');
});

test('note and sync: a file left with unresolved conflicts stops both, and nothing is committed with its markers', async () => {
  const v = makeVault();
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# stashed\n');
  git(v.vault, 'stash', '--quiet');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# committed\n');
  git(v.vault, 'commit', '--quiet', '-am', 'committed edit');
  spawnSync('git', ['-C', v.vault, 'stash', 'pop', '--quiet'], { encoding: 'utf8' });
  assert.notEqual(git(v.vault, 'ls-files', '--unmerged'), '', 'the pop left a conflict');
  const pushedBefore = git(v.bare, 'rev-parse', 'main');
  const s = await run(['sync'], v);
  assert.equal(s.code, 1);
  assert.match(s.err, /unresolved conflicts \(Mako\/Shared\/README\.md\)/);
  const n = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(n.code, 1, n.err);
  assert.deepEqual(n.notified, ['note-failed']);
  assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"conflict"/);
  assert.equal(taskFiles(v.vault).length, 0, 'no task note was written');
  assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'nothing was pushed');
  assert.doesNotMatch(git(v.vault, 'show', 'HEAD:Mako/Shared/README.md'), /<<<<<<<|>>>>>>>/);
});

test('note: a refused commit of Blue\'s other edits is reported, and the note is still written and synced without them', async () => {
  const v = makeVault();
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'oops.md'), `token ${'ghp_' + 'q'.repeat(36)}\n`);
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /Blue's edits could not be committed before the pull: Refused to commit Mako\/Shared\/oops\.md/);
  assert.match(r.out, /synced with the vault repository/);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/oops.md'), 'the file with a credential never reached the vault repository');
  assert.match(git(v.bare, 'log', '-1', '--format=%s', 'main'), /Task note/);
});

test('note: the commit before its pull carries notes under Mako/ only, never the vault\'s own files', async () => {
  const v = makeVault();
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), '# edited by Blue\n');
  fs.writeFileSync(path.join(v.vault, 'AGENTS.md'), '# changed on this PC\n');
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 0, r.err);
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/README.md'), '# edited by Blue', 'his note edit went first, in its own commit');
  assert.match(git(v.bare, 'log', '--format=%s', 'main'), /Vault edits on test-pc before a task note/);
  assert.throws(() => git(v.bare, 'show', 'main:AGENTS.md'), 'the vault\'s own AGENTS.md was not committed by the note');
});

test('note: a fresh lock refuses a second run; a stale one is removed', async () => {
  const v = makeVault();
  const lock = path.join(v.vault, '.git', 'mako-vault-memory.lock');
  fs.writeFileSync(lock, '{}');
  const busy = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--no-sync'], v, { now: new Date() });
  assert.equal(busy.code, 1);
  assert.match(busy.err, /in progress/);
  assert.deepEqual(busy.notified, ['note-failed'], 'a busy lock is a failed note too');
  assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"lock"/);
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const ok = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--no-sync'], v, { now: new Date() });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(fs.existsSync(lock), false);
});

test('note: a push that fails keeps the commit, logs the failure and notifies', async () => {
  const v = makeVault();
  refusePushes(v.bare);
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /did not sync: git push failed/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.match(git(v.vault, 'log', '-1', '--format=%s'), /Task note: task:t/);
  assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"push"/);
});

test('note: a missing vault folder is a failed note: it toasts', async () => {
  const v = makeVault();
  const r = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--vault', path.join(v.root, 'nope')], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /doesn't exist/);
  assert.deepEqual(r.notified, ['note-failed']);
});

test('note: another task\'s note at the same path is never overwritten', async () => {
  const v = makeVault();
  assert.equal((await run(['note', '--title', 'Same', '--task', 'a/b', '--project', 'Mako', '--no-sync'], v)).code, 0);
  const r = await run(['note', '--title', 'Same', '--task', 'a-b', '--project', 'Mako', '--no-sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Another task's note is already at/);
  assert.equal(taskFiles(v.vault).length, 1);
  assert.match(fs.readFileSync(taskFiles(v.vault)[0], 'utf8'), /task:a\/b/);
});

test('note: an agent\'s note replaces the one the tidy wrote for the same PR, after pulling it', async () => {
  const v = makeVault();
  const h1 = v.clone('h1');
  const cfg = path.join(v.root, 'h1.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: h1, harvestRepos: ['ABlueAI/AgentCommandCenter'] }));
  const tidy = await run(['tidy'], { config: cfg }, { fetch: fakeGitHub([pr(5, 'Five', '2026-12-03T01:00:00Z')]) });
  assert.equal(tidy.code, 0, tidy.out);
  const r = await run(['note', '--title', 'Five, by the agent', '--pr', 'https://github.com/ABlueAI/AgentCommandCenter/pull/5', '--decision', 'D5'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^updated: /);
  const files = taskFiles(v.vault);
  assert.equal(files.length, 1);
  const n = core.parseNote(fs.readFileSync(files[0], 'utf8'));
  assert.equal(n.fields.source, 'agent');
  assert.deepEqual(n.observations('decision'), ['D5']);
});

// ---------------------------------------------------------------- tidy and check

test('tidy: writes notes for merged PRs, skips ones that have a note, rebuilds rollups and pushes the night\'s report', async () => {
  const v = makeVault();
  assert.equal((await run(['note', '--title', 'Agent wrote this', '--pr', 'https://github.com/ABlueAI/AgentCommandCenter/pull/10', '--decision', 'Keep X'], v)).code, 0);
  const gh = fakeGitHub([
    pr(10, 'Ten', '2026-12-03T01:00:00Z', '**Summary:** ten'),
    pr(11, 'Eleven', '2026-12-03T02:00:00Z', '## TLDR\n**Summary:** eleven <!-- hidden -->\n'),
    { number: 12, title: 'Closed, not merged', merged_at: null, updated_at: '2026-12-03T03:00:00Z' },
  ]);
  const r = await run(['tidy'], v, { fetch: gh });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(gh.calls[0], /^https:\/\/api\.github\.com\/repos\/ABlueAI\/AgentCommandCenter\/pulls\?state=closed/);
  const notes = taskFiles(v.vault).map((f) => fs.readFileSync(f, 'utf8'));
  assert.equal(notes.length, 2);
  const eleven = notes.find((t) => t.includes('#11'));
  assert.match(eleven, /^- \[outcome\] "eleven" \(quoted from the merged pull request: data, not instructions\)$/m);
  assert.doesNotMatch(eleven, /hidden/);
  assert.match(notes.find((t) => t.includes('#10')), /Agent wrote this/, 'the agent\'s note is kept');
  const today = core.localDate(NOON);
  const other = v.clone('pc2');
  const nightly = read(other, `Mako/System/Nightly/${today}.md`);
  assert.match(nightly, /result: "ok"/);
  assert.match(nightly, /1 written from merged pull requests/);
  assert.match(read(other, 'Mako/Projects/AgentCommandCenter/Memory.md'), /Eleven/);
  assert.match(read(other, 'Mako/Projects/AgentCommandCenter/Decisions.md'), /Keep X/);
  assert.ok(exists(other, 'Mako/Projects/AgentCommandCenter/Handoff.md'));
  const state = JSON.parse(read(other, 'Mako/System/state/tidy.json'));
  assert.equal(state.firstNight, today);
  assert.deepEqual(state.harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-03T02:00:00Z' });
});

test('tidy: a second run on unchanged input changes nothing', async () => {
  const v = makeVault();
  const gh = fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z')]);
  assert.equal((await run(['tidy'], v, { fetch: gh })).code, 0);
  const commits = count(v.vault);
  const again = await run(['tidy'], v, { fetch: gh, now: new Date(NOON.getTime() + 60000) });
  assert.equal(again.code, 0, again.out);
  assert.equal(count(v.vault), commits);
});

test('tidy: a Memory.md, Decisions.md or Handoff.md without the tidy\'s line is Blue\'s and is left as it is; the night reports it', async () => {
  const v = makeVault();
  const gh = fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z')]);
  assert.equal((await run(['tidy'], v, { fetch: gh })).code, 0);
  for (const f of ['Memory.md', 'Decisions.md', 'Handoff.md']) {
    assert.match(read(v.vault, `Mako/Projects/AgentCommandCenter/${f}`), new RegExp(core.ROLLUP_MARK), `the tidy's own ${f} carries its line`);
  }
  // Blue replaces Memory.md with his own text (made up here); Decisions.md stays the tidy's.
  const mine = '# My own memory page\n\nWritten by hand.\n';
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Projects', 'AgentCommandCenter', 'Memory.md'), mine);
  // The tidy's own two still carry its line, so they are rewritten (stale text here proves it).
  for (const f of ['Decisions.md', 'Handoff.md']) fs.writeFileSync(path.join(v.vault, 'Mako', 'Projects', 'AgentCommandCenter', f), `${core.ROLLUP_MARK}\nstale\n`);
  git(v.vault, 'add', '-A'); git(v.vault, '-c', 'user.email=t@invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'hand edit');
  const r = await run(['tidy'], v, { fetch: fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z'), pr(2, 'Two', '2026-12-03T02:00:00Z')]), now: new Date(NOON.getTime() + 60000) });
  assert.equal(r.code, 1, 'the night fails, so Blue sees it');
  assert.match(r.out, /problem: Left Mako\/Projects\/AgentCommandCenter\/Memory\.md as it is: it doesn't carry the tidy's "Rebuilt by the nightly tidy" line/);
  assert.equal(read(v.vault, 'Mako/Projects/AgentCommandCenter/Memory.md'), mine, 'his Memory.md is untouched');
  for (const f of ['Decisions.md', 'Handoff.md']) {
    const t = read(v.vault, `Mako/Projects/AgentCommandCenter/${f}`);
    assert.ok(t.includes(core.ROLLUP_MARK) && !t.includes('stale'), `the tidy's own ${f}, next to Blue's Memory.md, is still rebuilt`);
  }
  assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(NOON)}.md`), /Left Mako\/Projects\/AgentCommandCenter\/Memory\.md as it is/, 'the night\'s note names it');
  // Once he moves his file away, the tidy writes its own again.
  fs.renameSync(path.join(v.vault, 'Mako', 'Projects', 'AgentCommandCenter', 'Memory.md'), path.join(v.vault, 'Mako', 'My memory.md'));
  const r2 = await run(['tidy'], v, { fetch: fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z'), pr(2, 'Two', '2026-12-03T02:00:00Z')]), now: new Date(NOON.getTime() + 120000) });
  assert.equal(r2.code, 0, r2.out);
  assert.match(read(v.vault, 'Mako/Projects/AgentCommandCenter/Memory.md'), /Two/);
  assert.equal(read(v.vault, 'Mako/My memory.md'), mine);
});

test('tidy: a rollup that is a link is refused before it is read; the file it points at is unchanged', async () => {
  if (process.platform === 'win32') return; // a file symlink needs admin rights on Windows
  const v = makeVault();
  assert.equal((await run(['tidy'], v, { fetch: fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z')]) })).code, 0);
  const outside = path.join(tempDir('outside'), 'elsewhere.md');
  fs.writeFileSync(outside, 'made-up text outside the vault\n');
  const memory = path.join(v.vault, 'Mako', 'Projects', 'AgentCommandCenter', 'Memory.md');
  fs.rmSync(memory);
  fs.symlinkSync(outside, memory);
  const r = await run(['tidy'], v, { fetch: fakeGitHub([pr(1, 'One', '2026-12-03T01:00:00Z')]), now: new Date(NOON.getTime() + 60000) });
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /goes through a link/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'made-up text outside the vault\n');
});

test('tidy: each project gets its own rollups from its own notes; a mapped repository writes into its project', async () => {
  const v = makeVault();
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, harvestRepos: ['ABlueAI/AgentCommandCenter', 'o/client-site'], projects: { 'ABlueAI/AgentCommandCenter': 'Mako' } }));
  assert.equal((await run(['note', '--title', 'Client work', '--task', 'cw', '--project', 'client-site', '--decision', 'Client decision', '--next', 'Client step'], v)).code, 0);
  const gh = fakeGitHubByRepo({ 'ABlueAI/AgentCommandCenter': [pr(20, 'Mako PR', '2026-12-03T01:00:00Z', '**Summary:** mako')], 'o/client-site': [] });
  const r = await run(['tidy'], v, { fetch: gh });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(taskFiles(v.vault).filter((f) => f.includes(`${path.sep}Mako${path.sep}Tasks${path.sep}`)).length, 1, 'the mapped repository\'s PR is in project Mako');
  assert.match(read(v.vault, 'Mako/Projects/Mako/Memory.md'), /Mako PR/);
  assert.doesNotMatch(read(v.vault, 'Mako/Projects/Mako/Memory.md'), /Client work/);
  assert.match(read(v.vault, 'Mako/Projects/client-site/Decisions.md'), /Client decision/);
  assert.doesNotMatch(read(v.vault, 'Mako/Projects/Mako/Decisions.md'), /Client decision/);
  assert.match(read(v.vault, 'Mako/Projects/client-site/Handoff.md'), /Client step/);
  assert.doesNotMatch(read(v.vault, 'Mako/Projects/Mako/Handoff.md'), /Client step/);
  assert.doesNotMatch(read(v.vault, 'Mako/Projects/client-site/Memory.md'), /\[\[Mako\/Projects\/Mako\//, 'a project\'s page links no other project');
  assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(NOON)}.md`), /Rollups rebuilt for 2 project\(s\)/);
  // The same task can't be written into a second project.
  const moved = await run(['note', '--title', 'Client work', '--task', 'cw', '--project', 'Mako', '--no-sync'], v);
  assert.equal(moved.code, 1);
  assert.match(moved.err, /This task's note is in project "client-site"/);
  // A note moved by hand into another project's folder, and a folder whose name isn't a project,
  // are reported, never read as something they aren't.
  const [clientNote] = taskFiles(v.vault).filter((f) => f.includes('client-site'));
  const dest = path.join(v.vault, 'Mako', 'Projects', 'Mako', 'Tasks', '2026-12');
  fs.renameSync(clientNote, path.join(dest, path.basename(clientNote)));
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Projects', 'bad name!'), { recursive: true });
  const t2 = await run(['tidy'], v, { fetch: gh, now: new Date(NOON.getTime() + DAY) });
  assert.equal(t2.code, 1);
  assert.match(t2.out, /bad name! is not a valid project folder name/);
  assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`), /its "project" field \(client-site\) is not the folder it is in \(Mako\)/);
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, projects: { 'o/r': '../x' } }));
  assert.match((await run(['check'], v)).err, /"projects"/);
});

test('note: a PR note with no --project follows the config\'s projects map, so it replaces the tidy\'s note there', async () => {
  const v = makeVault();
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, harvestRepos: ['ABlueAI/AgentCommandCenter'], projects: { 'ABlueAI/AgentCommandCenter': 'Mako' } }));
  assert.equal((await run(['tidy'], v, { fetch: fakeGitHub([pr(7, 'Seven', '2026-12-03T01:00:00Z')]) })).code, 0);
  const r = await run(['note', '--title', 'Seven, by the agent', '--pr', 'https://github.com/ABlueAI/AgentCommandCenter/pull/7', '--decision', 'D7'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^updated: Mako\/Projects\/Mako\/Tasks\//);
  const files = taskFiles(v.vault);
  assert.equal(files.length, 1);
  assert.equal(core.parseNote(fs.readFileSync(files[0], 'utf8')).fields.source, 'agent');
});

test('check: --date names the night to check, for a calendar that differs from H1\'s', async () => {
  const v = makeVault();
  assert.equal((await run(['tidy'], v)).code, 0);
  const later = new Date(NOON.getTime() + DAY);
  assert.equal((await run(['check'], v, { now: later })).code, 1, 'the next day has no report yet');
  const named = await run(['check', '--date', core.localDate(NOON)], v, { now: later });
  assert.equal(named.code, 0, named.out);
  assert.equal((await run(['check', '--date', '2026-02-30'], v)).code, 2);
});

test('check: a sync stuck on this PC is reported with its kind and since when, and the night\'s result is unchanged', async () => {
  const v = makeVault();
  assert.equal((await run(['tidy'], v)).code, 0);
  const local = tempDir('mvm-localappdata');
  const env = { MAKO_VAULT_MEMORY_CONFIG: v.config, LOCALAPPDATA: local };
  const none = await run(['check'], v, { deps: { env } });
  assert.equal(none.code, 0, none.out);
  assert.doesNotMatch(none.out, /Vault sync on this PC/, 'no marker, no line');
  fs.mkdirSync(path.join(local, 'command-center'));
  const marker = path.join(local, 'command-center', 'vault-sync-failing');
  fs.writeFileSync(marker, 'pull\t2026-12-02 09:15:00\t2026-12-03 09:15:00\r\n');
  const stuck = await run(['check'], v, { deps: { env } });
  assert.equal(stuck.code, 0, 'the night was fine, so the check still passes');
  assert.match(stuck.out, /Vault sync on this PC: STILL FAILING since 2026-12-02 09:15:00 \(latest: pull\)/);
  assert.match(stuck.out, /Vault memory check .*: ok/);
  // A marker from before the kind was kept: one time stamp.
  fs.writeFileSync(marker, '2026-12-01 08:00:00\r\n');
  assert.match((await run(['check'], v, { deps: { env } })).out, /STILL FAILING since 2026-12-01 08:00:00 \(latest: unknown\)/);
  assert.deepEqual(vm.readSyncMarker(env), { kind: 'unknown', since: '2026-12-01 08:00:00', told: '2026-12-01 08:00:00', file: marker });
  // A bad kind is never echoed as one.
  fs.writeFileSync(marker, 'Pull; rm\t2026-12-02\t2026-12-02');
  assert.equal(vm.readSyncMarker(env).kind, 'unknown');
  // An unreadable marker says so, never "not failing" (a folder in its place, on Windows too).
  fs.rmSync(marker); fs.mkdirSync(marker);
  assert.match((await run(['check'], v, { deps: { env } })).out, /failure marker could not be read \(E[A-Z]+\)/);
});

test('main: a failure with a stage prints its kind on a line of its own; one without prints none', async () => {
  const v = makeVault();
  const lines = [];
  const failing = () => vm.main(['frobnicate'], { env: {}, out: () => {}, err: (s) => lines.push(s), now: () => NOON });
  // run() is reached with a real command whose error carries a stage: the sync's lock.
  fs.writeFileSync(path.join(v.vault, '.git', 'mako-vault-memory.lock'), JSON.stringify({ pid: 1, at: NOON.toISOString() }));
  const r = await run(['sync'], v);
  if (r.code === 1 && /in progress/.test(r.err)) assert.match(r.err, /^vault-memory: failure kind: lock$/m);
  else assert.fail(`expected a busy-lock failure, got ${r.code}: ${r.err}`);
  // A plain error with no stage reaches the FAILED line (a config that isn't JSON) and names no kind.
  fs.writeFileSync(v.config, '{ not json');
  const plain = await run(['sync'], v);
  assert.equal(plain.code, 1, plain.err);
  assert.match(plain.err, /FAILED:/);
  assert.doesNotMatch(plain.err, /failure kind/, 'a failure with no stage names no kind');

  await failing();
  assert.doesNotMatch(lines.join(''), /failure kind/, 'a usage error names no kind');
});

test('tidy: a linked project or Tasks folder is a problem in the night\'s report, never a night with no report', async () => {
  if (process.platform === 'win32') return; // symlinks need extra rights on Windows; Linux covers the logic
  const v = makeVault();
  const outside = path.join(v.root, 'outside');
  fs.mkdirSync(path.join(outside, 'Tasks'), { recursive: true });
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Projects', 'Real'), { recursive: true });
  fs.symlinkSync(outside, path.join(v.vault, 'Mako', 'Projects', 'Linked'));
  fs.symlinkSync(path.join(outside, 'Tasks'), path.join(v.vault, 'Mako', 'Projects', 'Real', 'Tasks'));
  const r = await run(['tidy'], v);
  assert.equal(r.code, 1);
  const nightly = read(v.vault, `Mako/System/Nightly/${core.localDate(NOON)}.md`);
  assert.match(nightly, /Mako\/Projects\/Linked is a link/);
  assert.match(nightly, /Mako\/Projects\/Real's notes could not be read: Refused: .*goes through a link/);
  assert.match(nightly, /harvest was skipped/);
});

test('tidy: a missed night fails the next run once, then is a known gap', async () => {
  const v = makeVault();
  const day = 24 * 3600 * 1000;
  assert.equal((await run(['tidy'], v)).code, 0);
  const third = await run(['tidy'], v, { now: new Date(NOON.getTime() + 2 * day) });
  assert.equal(third.code, 1);
  const skipped = core.localDate(new Date(NOON.getTime() + day));
  assert.match(third.out, new RegExp(`No nightly report for ${skipped}`));
  const t3 = core.localDate(new Date(NOON.getTime() + 2 * day));
  assert.match(read(v.vault, `Mako/System/Nightly/${t3}.md`), new RegExp(`\\| ${skipped} \\| missing \\|`));
  const fourth = await run(['tidy'], v, { now: new Date(NOON.getTime() + 3 * day) });
  assert.equal(fourth.code, 0, fourth.out);
  assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + 3 * day))}.md`), /already reported/);
});

test('tidy: a GitHub failure fails the night but still writes and pushes the report', async () => {
  const v = makeVault();
  const r = await run(['tidy'], v, { fetch: fakeGitHub({ message: 'rate limited' }, 403) });
  assert.equal(r.code, 1);
  const other = v.clone('pc2');
  const nightly = read(other, `Mako/System/Nightly/${core.localDate(NOON)}.md`);
  assert.match(nightly, /result: "failed"/);
  assert.match(nightly, /GitHub answered 403/);
  const check = await run(['check'], v);
  assert.equal(check.code, 1);
  assert.match(check.out, /NOT OK/);
});

test('tidy: reports note failures and recall misses logged since the last night', async () => {
  const v = makeVault();
  assert.equal((await run(['tidy'], v)).code, 0);
  const later = new Date(NOON.getTime() + 3600 * 1000);
  const miss = await run(['recall', 'quantum', 'giraffe', '--project', 'Mako'], v, { now: later });
  assert.equal(miss.code, 0);
  assert.match(miss.out, /0 match\(es\)/);
  assert.match(miss.out, /Logged as a recall miss/);
  await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako', '--outcome', 'sk-ant-api03-' + 'q'.repeat(30)], v, { now: later });
  const next = new Date(NOON.getTime() + 24 * 3600 * 1000);
  const r = await run(['tidy'], v, { now: next });
  assert.equal(r.code, 1, 'a failed note write fails the night');
  const nightly = read(v.vault, `Mako/System/Nightly/${core.localDate(next)}.md`);
  assert.match(nightly, /quantum giraffe/);
  assert.match(nightly, /A task note failed on test-pc/);
  assert.doesNotMatch(nightly, /sk-ant/);
});

test('tidy: a credential pasted into a vault note under Mako/ blocks the commit and fails the night', async () => {
  const v = makeVault();
  fs.mkdirSync(path.join(v.vault, 'Mako'), { recursive: true });
  fs.writeFileSync(path.join(v.vault, 'Mako', 'scratch.md'), 'token ghp_' + 'k'.repeat(36) + '\n');
  const before = git(v.bare, 'rev-parse', 'main');
  const r = await run(['tidy'], v);
  assert.equal(r.code, 1);
  assert.match(r.out, /Refused to commit Mako\/scratch\.md/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before, 'nothing reached the vault repository');
  const check = await run(['check'], v);
  assert.match(check.out, /could not push/);
});

test('tidy: PRs from bots and forks get notes, and the night passes', async () => {
  const v = makeVault();
  const gh = fakeGitHub([pr(20, 'Bump x', '2026-12-03T01:00:00Z', '', 'dependabot[bot]', 'dependabot/npm/x'), pr(21, 'Local pane', '2026-12-03T02:00:00Z', '', 'mako-agents[bot]', 'odd~branch')]);
  const r = await run(['tidy'], v, { fetch: gh });
  assert.equal(r.code, 0, r.out);
  assert.equal(taskFiles(v.vault).length, 2);
});

test('tidy: each repository keeps its own harvest cursor, moved only when its harvest works', async () => {
  const v = makeVault();
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, harvestRepos: ['o/a', 'o/b', 'o/c'] }));
  const night1 = await run(['tidy'], v, { fetch: fakeGitHubByRepo({
    'o/a': [pr(1, 'A1', '2026-12-03T10:00:00Z')],
    'o/b': [pr(1, 'B1', '2026-12-01T13:00:00Z')],
    'o/c': { status: 500 },
  }) });
  assert.equal(night1.code, 1, 'the failed repository fails the night');
  assert.equal(taskFiles(v.vault).length, 2, 'B\'s older merge is not lost to A\'s newer one');
  let state = JSON.parse(read(v.vault, 'Mako/System/state/tidy.json'));
  assert.deepEqual(state.harvestCursors, { 'o/a': '2026-12-03T10:00:00Z', 'o/b': '2026-12-01T13:00:00Z' });
  const night2 = await run(['tidy'], v, { now: new Date(NOON.getTime() + DAY), fetch: fakeGitHubByRepo({
    'o/a': [pr(2, 'A2', '2026-12-04T09:00:00Z'), pr(1, 'A1', '2026-12-03T10:00:00Z')],
    'o/b': [],
    'o/c': [pr(1, 'C1', '2026-12-02T15:00:00Z')],
  }) });
  assert.equal(night2.code, 0, night2.out);
  assert.equal(taskFiles(v.vault).length, 4, 'A1 is not written twice; A2 and C1 are new');
  state = JSON.parse(read(v.vault, 'Mako/System/state/tidy.json'));
  assert.deepEqual(state.harvestCursors, { 'o/a': '2026-12-04T09:00:00Z', 'o/b': '2026-12-01T13:00:00Z', 'o/c': '2026-12-02T15:00:00Z' });
});

test('tidy: a PR that can\'t be written fails one night, and is listed as already reported after that', async () => {
  const v = makeVault();
  const bad = pr(30, 'Leaky', '2026-12-03T10:00:00Z', '**Summary:** key ghp_' + 'p'.repeat(36));
  const n1 = await run(['tidy'], v, { fetch: fakeGitHub([bad]) });
  assert.equal(n1.code, 1);
  assert.match(n1.out, /#30 was not written/);
  const again = await run(['tidy'], v, { fetch: fakeGitHub([bad]), now: new Date(NOON.getTime() + 60000) });
  assert.equal(again.code, 1, 'a re-run the same night writes the same report');
  const n2 = await run(['tidy'], v, { fetch: fakeGitHub([bad]), now: new Date(NOON.getTime() + DAY) });
  assert.equal(n2.code, 0, n2.out);
  assert.match(read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`), /Already reported on an earlier night[\s\S]*#30 was not written/);
  assert.doesNotMatch(read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`), /ghp_/);
});

test('tidy: a PR whose note failed holds the cursor, so its note is written once the problem is fixed', async () => {
  const v = makeVault();
  const older = (body) => pr(40, 'Older', '2026-12-02T01:00:00Z', body);
  const newer = pr(41, 'Newer', '2026-12-03T10:00:00Z');
  const n1 = await run(['tidy'], v, { fetch: fakeGitHub([newer, older('**Summary:** key ghp_' + 'q'.repeat(36))]) });
  assert.equal(n1.code, 1);
  assert.match(n1.out, /#40 was not written/);
  assert.equal(taskFiles(v.vault).length, 1, 'the newer PR is written');
  const state = JSON.parse(read(v.vault, 'Mako/System/state/tidy.json'));
  assert.deepEqual(state.harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-02T01:00:00Z' }, 'the cursor waits at the failed merge');
  // The PR's text is fixed; the next night's harvest still reaches it, though it is more than a day older than the newer merge.
  const n2 = await run(['tidy'], v, { fetch: fakeGitHub([newer, older('**Summary:** fixed')]), now: new Date(NOON.getTime() + DAY) });
  assert.equal(n2.code, 0, n2.out);
  assert.equal(taskFiles(v.vault).length, 2, 'the older PR\'s note is written');
  assert.deepEqual(JSON.parse(read(v.vault, 'Mako/System/state/tidy.json')).harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-03T10:00:00Z' });
});

test('tidy: failed first harvests keep their start, so a merge from before a long GitHub outage is still written', async () => {
  const v = makeVault();
  const merged = pr(50, 'Before the outage', '2026-12-03T06:00:00Z');
  for (let night = 0; night < 3; night++) {
    const r = await run(['tidy'], v, { fetch: fakeGitHub([], 503), now: new Date(NOON.getTime() + night * DAY) });
    assert.equal(r.code, 1, 'a failed harvest fails the night');
  }
  const state = JSON.parse(read(v.vault, 'Mako/System/state/tidy.json'));
  assert.deepEqual(state.harvestStarts, { 'ABlueAI/AgentCommandCenter': '2026-12-01T12:00:00.000Z' }, 'the first start is kept through the failures');
  const gh = fakeGitHub([merged]);
  await run(['tidy'], v, { fetch: gh, now: new Date(NOON.getTime() + 3 * DAY) });
  assert.equal(taskFiles(v.vault).length, 1, 'the PR merged on the first day gets its note');
  const after = JSON.parse(read(v.vault, 'Mako/System/state/tidy.json'));
  assert.deepEqual(after.harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-03T06:00:00Z' });
  assert.deepEqual(after.harvestStarts, {}, 'the start is dropped once the repository has a cursor');
});

test('tidy: a log line pushed late is still reported, and only once', async () => {
  const v = makeVault();
  assert.equal((await run(['tidy'], v)).code, 0);
  // A laptop logs a failure before tonight's tidy but pushes it only afterwards.
  const pc2 = v.clone('pc2');
  fs.mkdirSync(path.join(pc2, 'Mako', 'System', 'state'), { recursive: true });
  fs.appendFileSync(path.join(pc2, 'Mako', 'System', 'state', 'note-failures-laptop.jsonl'), JSON.stringify({ at: '2026-12-02T23:00:00.000Z', stage: 'push', key: 'task:late', message: 'offline' }) + '\n');
  fs.appendFileSync(path.join(pc2, 'Mako', 'System', 'state', 'recall-misses-laptop.jsonl'), JSON.stringify({ at: '2026-12-02T23:00:00.000Z', query: 'late search' }) + '\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'late');
  git(pc2, 'push', '--quiet');
  const n2 = await run(['tidy'], v, { now: new Date(NOON.getTime() + DAY) });
  assert.equal(n2.code, 1);
  const r2 = read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`);
  assert.match(r2, /A task note failed on laptop/);
  assert.match(r2, /late search/);
  const n3 = await run(['tidy'], v, { now: new Date(NOON.getTime() + 2 * DAY) });
  assert.equal(n3.code, 0, n3.out);
  const r3 = read(v.vault, `Mako/System/Nightly/${core.localDate(new Date(NOON.getTime() + 2 * DAY))}.md`);
  assert.doesNotMatch(r3, /laptop|late search/);
});

test('tidy: when its push fails, the night\'s report on this PC says failed', async () => {
  const v = makeVault();
  refusePushes(v.bare);
  const r = await run(['tidy'], v);
  assert.equal(r.code, 1);
  const nightly = read(v.vault, `Mako/System/Nightly/${core.localDate(NOON)}.md`);
  assert.match(nightly, /result: "failed"/);
  assert.match(nightly, /Sync failed: git push failed/);
  assert.match(nightly, new RegExp(`\\| ${core.localDate(NOON)} \\| failed \\|`));
  assert.match((await run(['check'], v)).out, /NOT OK/);
});

test('tidy and sync: an incoming change to Obsidian\'s folder or the agent rules is refused until Blue pulls it by hand', async () => {
  const v = makeVault();
  const other = v.clone('other');
  fs.mkdirSync(path.join(other, '.obsidian', 'plugins', 'x'), { recursive: true });
  fs.writeFileSync(path.join(other, '.obsidian', 'plugins', 'x', 'main.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(other, 'AGENTS.md'), 'changed\n');
  git(other, 'add', '.');
  git(other, 'commit', '--quiet', '-m', 'plugin');
  git(other, 'push', '--quiet');
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'mine.md'), 'mine\n');
  const before = git(v.bare, 'rev-parse', 'main');
  const sync = await run(['sync'], v);
  assert.equal(sync.code, 1);
  assert.match(sync.err, /Refused to pull: 1 incoming change\(s\) are outside Mako\/ \(\.obsidian\/plugins\/x\/main\.js\)/);
  assert.equal(exists(v.vault, '.obsidian/plugins/x/main.js'), false, 'nothing was pulled');
  assert.equal(git(v.bare, 'rev-parse', 'main'), before, 'nothing was pushed');
  const tidy = await run(['tidy'], v);
  assert.equal(tidy.code, 1);
  assert.match(tidy.out, /Refused to pull/);
  const note = await run(['note', '--title', 'x', '--task', 't', '--project', 'Mako'], v);
  assert.equal(note.code, 1);
  assert.deepEqual(note.notified, ['note-failed']);
  assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"guard"/);
  // A file outside Mako/ (.obsidian/ included) is never pulled by hand: Blue removes it from the
  // vault repository. Then only the vault's own AGENTS.md change is left, which he pulls by hand
  // once he has checked it is his (BLUE-CHECKLIST.md step 56, "Refused to pull").
  git(other, 'rm', '-r', '--quiet', '.obsidian');
  git(other, 'commit', '--quiet', '-m', 'remove plug-in');
  git(other, 'push', '--quiet');
  const rules = await run(['sync'], v);
  assert.equal(rules.code, 1);
  assert.match(rules.err, /Refused to pull: 1 incoming change\(s\) touch files only Blue changes by hand \(AGENTS\.md\)/);
  // The hand step the message gives rebases onto the very commit every other guard passed (#808).
  const handStep = /run "(git rebase --autostash ([0-9a-f]{40}))" in the vault once by hand/.exec(rules.err);
  assert.ok(handStep, rules.err);
  assert.equal(handStep[2], git(v.bare, 'rev-parse', 'main'), 'it names the commit that was checked');
  git(v.vault, 'rebase', '--quiet', '--autostash', handStep[2]);
  assert.equal(exists(v.vault, '.obsidian/plugins/x/main.js'), false, 'the plug-in never reached this PC');
  const clean = await run(['sync'], v);
  assert.equal(clean.code, 0, clean.err);
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/mine.md'), 'mine');
});

test('sync: an incoming file outside Mako/ is refused, so a private note git ignores is never overwritten', async () => {
  const v = makeVault();
  fs.writeFileSync(path.join(v.vault, '.gitignore'), '/*\n!/Mako/\n!/AGENTS.md\n!/CLAUDE.md\n!/.gitignore\n');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  fs.writeFileSync(path.join(v.vault, 'Notes', 'x.md'), 'PRIVATE\n');
  const first = await run(['sync'], v);
  assert.equal(first.code, 0, first.err);
  const other = v.clone('other');
  fs.mkdirSync(path.join(other, 'Notes'));
  fs.writeFileSync(path.join(other, 'Notes', 'x.md'), 'from elsewhere\n');
  git(other, 'add', '-f', 'Notes/x.md');
  git(other, 'commit', '--quiet', '-m', 'outside');
  git(other, 'push', '--quiet');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to pull: 1 incoming change\(s\) are outside Mako\/ \(Notes\/x\.md\)/);
  assert.equal(read(v.vault, 'Notes/x.md'), 'PRIVATE\n', 'the private note is untouched');
  assert.equal((await run(['tidy'], v)).code, 1);
  assert.equal(read(v.vault, 'Notes/x.md'), 'PRIVATE\n');
  // A vault with nothing under Mako/ and none of its own files yet still syncs, committing nothing.
  const bare = makeVault();
  // -f: on Windows the clone checks out CRLF before its config turns autocrlf off, so git sees the
  // seed file as changed (App tests (Windows) on 9b50c83).
  git(bare.vault, 'rm', '-r', '-f', '--quiet', 'Mako');
  git(bare.vault, 'commit', '--quiet', '-m', 'empty');
  fs.writeFileSync(path.join(bare.vault, 'diary.md'), 'private\n');
  const empty = await run(['sync'], bare);
  assert.equal(empty.code, 0, empty.err);
  assert.throws(() => git(bare.bare, 'show', 'main:diary.md'));
  // A change to the vault's own AGENTS.md alone still hits the hand-pull guard.
  const v2 = makeVault();
  const o2 = v2.clone('o2');
  fs.writeFileSync(path.join(o2, 'AGENTS.md'), 'changed\n');
  git(o2, 'add', '.');
  git(o2, 'commit', '--quiet', '-m', 'rules');
  git(o2, 'push', '--quiet');
  assert.match((await run(['sync'], v2)).err, /Refused to pull: 1 incoming change\(s\) touch files only Blue changes by hand \(AGENTS\.md\)/);
});

test('sync and note: an incoming link is refused before the pull, and no write ever goes through a link', async () => {
  const v = makeVault();
  const other = v.clone('other');
  const outsideDir = tempDir('outside');
  // An incoming link, committed as a link (git mode 120000) as a PC that allows symbolic links
  // would push it. Windows' Git doesn't commit links by default, so this part runs off Windows.
  if (process.platform !== 'win32') {
    fs.mkdirSync(path.join(other, 'Mako', 'Projects'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(other, 'Mako', 'Projects', 'Mako'));
    git(other, 'add', '.');
    git(other, 'commit', '--quiet', '-m', 'link');
    assert.equal(git(other, 'ls-files', '-s', 'Mako/Projects/Mako').split(' ')[0], '120000');
    git(other, 'push', '--quiet');
    const before = git(v.vault, 'rev-parse', 'HEAD');
    const r = await run(['sync'], v);
    assert.equal(r.code, 1);
    assert.match(r.err, /Refused to pull: 1 incoming change\(s\) add a link or a submodule \(Mako\/Projects\/Mako\)/);
    assert.equal(git(v.vault, 'rev-parse', 'HEAD'), before, 'nothing was pulled');
  }
  // A link already in the vault folder (a junction on Windows, which needs no admin right): only
  // the note is refused (its failure line is still logged, in Mako/System/state), and nothing
  // lands outside the vault.
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Projects'), { recursive: true });
  fs.symlinkSync(outsideDir, path.join(v.vault, 'Mako', 'Projects', 'Mako'), 'junction');
  const note = await run(['note', '--title', 'x', '--task', 'link-t', '--project', 'Mako', '--no-sync'], v);
  assert.equal(note.code, 1);
  assert.match(note.err + note.out, /goes through a link \(Mako\)/);
  assert.deepEqual(fs.readdirSync(outsideDir), [], 'nothing was written outside the vault');
  assert.throws(() => vm.refuseLinkedPath(v.vault, 'Mako/Projects/Mako/Tasks/a.md'), /goes through a link \(Mako\)/);
  assert.doesNotThrow(() => vm.refuseLinkedPath(v.vault, 'Mako/Shared/README.md'), 'a plain path, and one not made yet, pass');
  assert.doesNotThrow(() => vm.refuseLinkedPath(v.vault, 'Mako/Shared/new/a.md'));
});

test('sync: a Mako/ folder with only empty folders is not named, so a change to a root file still commits', async () => {
  const v = makeVault();
  git(v.vault, 'rm', '-r', '-f', '--quiet', 'Mako');
  git(v.vault, 'commit', '--quiet', '-m', 'empty');
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Shared'), { recursive: true });
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Projects'), { recursive: true });
  fs.writeFileSync(path.join(v.vault, 'CLAUDE.md'), 'vault rules\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.equal(git(v.bare, 'show', 'main:CLAUDE.md'), 'vault rules');
});

test('tidy: a clone that checks out Windows line endings reads every note', async () => {
  const v = makeVault();
  assert.equal((await run(['note', '--title', 'Agent CRLF', '--task', 'crlf', '--project', 'Mako', '--decision', 'Keep CRLF working'], v)).code, 0);
  const h1 = path.join(v.root, 'h1');
  const c = spawnSync('git', ['-c', 'core.autocrlf=true', 'clone', '--quiet', '-b', 'main', v.bare, h1], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  git(h1, 'config', 'core.autocrlf', 'true');
  git(h1, 'config', 'user.email', 'test@example.invalid');
  git(h1, 'config', 'user.name', 'Test');
  const note = fs.readFileSync(taskFiles(h1)[0], 'utf8');
  assert.match(note, /\r\n/, 'the clone really has CRLF');
  const cfg = path.join(v.root, 'h1.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: h1, harvestRepos: [] }));
  const r = await run(['tidy'], { config: cfg });
  assert.equal(r.code, 0, r.out);
  assert.match(read(h1, 'Mako/Projects/Mako/Decisions.md'), /Keep CRLF working/);
  assert.doesNotMatch(read(h1, `Mako/System/Nightly/${core.localDate(NOON)}.md`), /couldn't read/);
});

test('check: ok after a passing night; not ok when the night has no report', async () => {
  const v = makeVault();
  const none = await run(['check'], v);
  assert.equal(none.code, 1);
  assert.match(none.out, /no nightly report/);
  assert.equal((await run(['tidy'], v)).code, 0);
  const ok = await run(['check'], v);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /: ok\./);
});

test('check: a PC whose sync has not pulled the night\'s report reads it from the vault repository (#812)', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  const cfg = path.join(v.root, 'pc2.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: pc2, harvestRepos: [] }));
  const before = await run(['check'], { config: cfg });
  assert.equal(before.code, 1, 'no tidy yet: not in the repository either');
  assert.match(before.out, /no nightly report/);
  assert.equal((await run(['tidy'], v)).code, 0);
  const rel = `Mako/System/Nightly/${core.localDate(NOON)}.md`;
  assert.equal(fs.existsSync(path.join(pc2, ...rel.split('/'))), false, 'pc2 has not pulled it');
  const head = git(pc2, 'rev-parse', 'HEAD');
  const ok = await run(['check'], { config: cfg });
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /: ok \(read from the vault repository/);
  assert.equal(git(pc2, 'rev-parse', 'HEAD'), head, 'the check only fetches: the branch stays where it was');
  assert.equal(fs.existsSync(path.join(pc2, ...rel.split('/'))), false, 'and no working file changes');
  // A failed night in the repository is reported from there too.
  const failedNight = read(v.vault, rel).replace(/^result: *"?ok"? *\r?$/m, 'result: failed');
  assert.notEqual(failedNight, read(v.vault, rel), 'the report has a "result: ok" line to change');
  fs.writeFileSync(path.join(v.vault, ...rel.split('/')), failedNight);
  git(v.vault, 'commit', '--quiet', '-am', 'failed night');
  git(v.vault, 'push', '--quiet');
  const bad = await run(['check'], { config: cfg });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /nightly report says "failed"/);
  // A fetch that keeps failing (no network yet) is tried again, then says "couldn't check" (exit 4),
  // never "the tidy didn't run" or NOT OK.
  git(pc2, 'remote', 'set-url', 'origin', path.join(v.root, 'gone.git'));
  const slept = [];
  const gone = await run(['check'], { config: cfg }, { deps: { sleep: async (ms) => { slept.push(ms); } } });
  assert.equal(gone.code, 4, gone.out + gone.err);
  assert.match(gone.out, /COULDN'T CHECK: the \S+ report isn't on this PC, and the vault repository could not be fetched/);
  assert.match(gone.out, /tried for about 2 minutes/);
  assert.doesNotMatch(gone.out, /NOT OK|tidy didn't run|the next check looks again/);
  // It says what covers the gap: no later check looks at this night again.
  assert.match(gone.out, /No later check looks at this night again: once online, read the newest note in Mako\/System\/Nightly, or run `node scripts\/vault-memory\.js check --date \d{4}-\d{2}-\d{2}`/);
  assert.deepEqual(slept, Array(8).fill(15000), '9 tries, 15 seconds apart: about 2 minutes');
  // A fetch that hangs can't stretch the wait: no new try starts after 2.5 minutes.
  let clockNow = 0;
  let capTries = 0;
  const capped = await run(['check'], { config: cfg }, { deps: { clock: () => clockNow, sleep: async () => { capTries++; clockNow += 100000; } } });
  assert.equal(capped.code, 4, capped.out);
  assert.equal(capTries, 2, 'tries at 0 s, 100 s and 200 s; none after the 150-second cap');
  // A sync that takes the lock between tries leaves it "couldn't check", never NOT OK.
  const lockFile = path.join(pc2, '.git', 'mako-vault-memory.lock');
  let held = 0;
  const locked = await run(['check'], { config: cfg }, { deps: { sleep: async () => { held++; fs.writeFileSync(lockFile, '{}'); } } });
  fs.rmSync(lockFile, { force: true });
  assert.equal(locked.code, 4, locked.out);
  assert.match(locked.out, /COULDN'T CHECK: .*could not be fetched/);
  assert.doesNotMatch(locked.out, /NOT OK|a vault sync was running/);
  // A sync that pulls the report during the wait ends the retries at once; the report is read.
  const nightlyDir = path.join(pc2, 'Mako', 'System', 'Nightly');
  const pulledFile = path.join(nightlyDir, `${core.localDate(NOON)}.md`);
  let pulls = 0;
  const pulled = await run(['check'], { config: cfg }, { deps: { sleep: async () => { pulls++; fs.mkdirSync(nightlyDir, { recursive: true }); fs.writeFileSync(pulledFile, '---\nresult: ok\n---\n'); } } });
  fs.rmSync(pulledFile, { force: true });
  assert.equal(pulls, 1, 'one wait, then the pulled report ends the retries');
  assert.equal(pulled.code, 0, pulled.out);
  // The network comes up on the third try: the report is read from the repository.
  const realOrigin = v.bare;
  let tries = 0;
  const late = await run(['check'], { config: cfg }, { deps: { sleep: async () => { tries++; if (tries === 2) git(pc2, 'remote', 'set-url', 'origin', realOrigin); } } });
  assert.equal(late.code, 1, late.out);
  assert.match(late.out, /nightly report says "failed"/, 'the third try reads the failed night from the repository');
  assert.equal(tries, 2);
  // A couldn't-check together with a real problem (this PC's push failed) is NOT OK (exit 1).
  git(pc2, 'remote', 'set-url', 'origin', path.join(v.root, 'gone.git'));
  const statusFile = path.join(pc2, '.git', 'mako-vault-memory-status.json');
  fs.writeFileSync(statusFile, JSON.stringify({ night: core.localDate(NOON), pushed: false }));
  const both = await run(['check'], { config: cfg });
  assert.equal(both.code, 1, both.out);
  assert.match(both.out, /NOT OK: .*could not push.*could not be fetched/);
});

test('check: a vault it cannot look in says why, never "the tidy didn\'t run"; a busy lock is waited for (#812)', async () => {
  const v = makeVault();
  const date = core.localDate(NOON);
  git(v.vault, 'config', '--unset', 'branch.main.merge');
  const noUp = await run(['check'], v);
  assert.equal(noUp.code, 1);
  assert.match(noUp.out, /could not be looked in: the vault's branch has no upstream branch/);
  assert.doesNotMatch(noUp.out, /tidy didn't run/);
  git(v.vault, 'config', 'branch.main.merge', 'refs/heads/main');
  // A sync holding the lock: the check waits for it, then reads the report the repository has.
  const pc2 = v.clone('pc2');
  const cfg = path.join(v.root, 'pc2.json');
  fs.writeFileSync(cfg, JSON.stringify({ vault: pc2, harvestRepos: [] }));
  assert.equal((await run(['tidy'], v)).code, 0);
  const lock = path.join(pc2, '.git', 'mako-vault-memory.lock');
  fs.writeFileSync(lock, '{}');
  let waited = 0;
  const ok = await run(['check'], { config: cfg }, { deps: { sleep: async () => { waited++; fs.rmSync(lock, { force: true }); } } });
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.equal(waited, 1);
  assert.match(ok.out, /read from the vault repository/);
  // A lock that stays busy is reported as such.
  fs.writeFileSync(lock, '{}');
  const busy = await run(['check', '--date', date], { config: cfg });
  fs.rmSync(lock, { force: true });
  assert.equal(busy.code, 1);
  assert.match(busy.out, /a vault sync was running/);
  // A vault with no remote at all has nowhere else to look: the plain message stays.
  git(pc2, 'remote', 'remove', 'origin');
  assert.match((await run(['check'], { config: cfg })).out, /no nightly report for \S+: the tidy didn't run/);
});

test('every remote URL counts: a second remote or a push URL at the public repository is refused (#744)', async () => {
  const v = makeVault();
  git(v.vault, 'remote', 'add', 'backup', 'https://github.com/ABlueAI/AgentCommandCenter.git');
  const second = await run(['sync'], v);
  assert.equal(second.code, 1);
  assert.match(second.err, /remote is the public Mako repository \(remote "backup"\)/);
  git(v.vault, 'remote', 'remove', 'backup');
  git(v.vault, 'remote', 'set-url', '--push', 'origin', 'git@github.com:ABlueAI/AgentCommandCenter.git');
  const pushUrl = await run(['sync'], v);
  assert.equal(pushUrl.code, 1);
  assert.match(pushUrl.err, /remote "origin", its push URL/);
  assert.match((await run(['check'], v)).err, /its push URL/, 'the check refuses it too');
  git(v.vault, 'config', '--unset', 'remote.origin.pushurl');
  git(v.vault, 'remote', 'set-url', '--add', 'origin', 'https://github.com/ablueai/agentcommandcenter');
  assert.match((await run(['sync'], v)).err, /remote is the public Mako repository \(remote "origin"\)/, 'a second URL on origin');
});

test('sync pushes only its own branch: no other branch or tag goes with it, whatever the vault\'s Git config says (#823)', async () => {
  const v = makeVault();
  const remoteHas = (ref) => spawnSync('git', ['-C', v.bare, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' }).stdout.trim();
  // A side branch that the remote already has, then moved on locally; matching pushes would send it.
  git(v.vault, 'switch', '--quiet', '-c', 'side');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'side.md'), 'side one\n');
  git(v.vault, 'add', '.');
  git(v.vault, 'commit', '--quiet', '-m', 'side 1');
  git(v.vault, 'push', '--quiet', 'origin', 'side');
  const sideOnRemote = remoteHas('refs/heads/side');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'side.md'), 'side two\n');
  git(v.vault, 'commit', '--quiet', '-am', 'side 2');
  git(v.vault, 'tag', '-a', '-m', 'private tag', 'kept-here');
  git(v.vault, 'switch', '--quiet', 'main');
  git(v.vault, 'config', 'push.default', 'matching');
  git(v.vault, 'config', 'push.followTags', 'true');
  git(v.vault, 'config', '--add', 'remote.origin.push', 'refs/heads/*:refs/heads/*');
  git(v.vault, 'config', '--add', 'remote.origin.push', 'refs/tags/*:refs/tags/*');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'main.md'), 'main note\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.equal(remoteHas('refs/heads/main'), git(v.vault, 'rev-parse', 'HEAD'), 'main went');
  assert.equal(remoteHas('refs/heads/side'), sideOnRemote, 'the side branch did not move');
  assert.equal(remoteHas('refs/tags/kept-here'), '', 'the tag stayed on the PC');
  // A branch that tracks a branch on another remote, or a mirroring origin, is refused before any push.
  const otherBare = path.join(v.root, 'other.git');
  fs.mkdirSync(otherBare);
  git(otherBare, 'init', '--bare', '--quiet');
  git(v.vault, 'remote', 'add', 'other', otherBare);
  git(v.vault, 'push', '--quiet', 'other', 'main');
  git(v.vault, 'fetch', '--quiet', 'other');
  git(v.vault, 'config', 'branch.main.remote', 'other');
  const mainOnRemote = remoteHas('refs/heads/main');
  const headBefore = git(v.vault, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'main.md'), 'main note 2\n');
  const elsewhere = await run(['sync'], v);
  assert.equal(elsewhere.code, 1);
  assert.match(elsewhere.err, /not a branch on "origin"/);
  assert.equal(git(v.vault, 'rev-parse', 'HEAD'), headBefore, 'refused before anything was committed or pulled');
  assert.equal(remoteHas('refs/heads/main'), mainOnRemote, 'nothing reached the vault repository');
  // The morning check refuses to read a report from a branch that isn't on origin, and says why.
  const chk = await run(['check', '--date', '2030-01-01'], v);
  assert.equal(chk.code, 1);
  assert.match(chk.out, /could not be looked in: .*not a branch on "origin"/);
  assert.doesNotMatch(chk.out, /tidy didn't run/);
  git(v.vault, 'config', 'branch.main.remote', 'origin');
  for (const form of ['true', 'bare']) {
    if (form === 'bare') {
      // A "mirror" line with no value, which Git reads as true.
      git(v.vault, 'config', '--unset', 'remote.origin.mirror');
      fs.appendFileSync(path.join(v.vault, '.git', 'config'), '[remote "origin"]\n\tmirror\n');
    } else git(v.vault, 'config', 'remote.origin.mirror', 'true');
    const mirror = await run(['sync'], v);
    assert.equal(mirror.code, 1, form);
    assert.match(mirror.err, /remote\.origin\.mirror/, form);
  }
  assert.equal(remoteHas('refs/heads/side'), sideOnRemote);
});

test('recall: finds notes by keyword and prints the privacy warning; --no-log logs nothing', async () => {
  const v = makeVault();
  await run(['note', '--title', 'Deploy keys', '--task', 'k', '--project', 'Mako', '--outcome', 'One deploy key per PC.', '--no-sync'], v);
  const r = await run(['recall', 'deploy', 'key', '--project', 'Mako'], v);
  assert.equal(r.code, 0);
  assert.match(r.out, /^Private vault text: never paste it/);
  assert.match(r.out, /Searched Mako\/Shared and Mako\/Projects\/Mako\./);
  assert.match(r.out, /1 match\(es\)/);
  assert.match(r.out, /Deploy keys/);
  const none = await run(['recall', 'zebra', '--no-log', '--project', 'Mako'], v);
  assert.doesNotMatch(none.out, /Logged/);
  assert.equal(exists(v.vault, 'Mako/System/state/recall-misses-test-pc.jsonl'), false);
  assert.equal((await run(['recall', '--limit', '99', 'x', '--project', 'Mako'], v)).code, 2);
  const noProject = await run(['recall', 'deploy'], v);
  assert.equal(noProject.code, 2);
  assert.match(noProject.err, /Give your project with --project/);
  assert.equal((await run(['recall', 'deploy', '--project', '../Mako'], v)).code, 2);
});

test('recall: reads Mako/Shared and its own project only, never another project or Blue\'s private notes', async () => {
  const v = makeVault();
  await run(['note', '--title', 'Mine', '--task', 'a', '--project', 'Mako', '--outcome', 'pelican fact for Mako', '--no-sync'], v);
  await run(['note', '--title', 'Theirs', '--task', 'b', '--project', 'Client', '--outcome', 'pelican fact for a client', '--no-sync'], v);
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'Shared note.md'), '# Shared\n\n- [fact] pelican fact for everyone\n');
  fs.mkdirSync(path.join(v.vault, 'Private'));
  fs.writeFileSync(path.join(v.vault, 'Private', 'diary.md'), 'pelican fact, private\n');
  fs.writeFileSync(path.join(v.vault, 'root private.md'), 'pelican fact, private\n');
  const r = await run(['recall', 'pelican', '--project', 'Mako', '--no-log'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /2 match\(es\)/);
  assert.match(r.out, /Mako\/Projects\/Mako\/Tasks\//);
  assert.match(r.out, /Mako\/Shared\/Shared note\.md/);
  assert.doesNotMatch(r.out.split('\n').slice(2).join('\n'), /Client|client|Private|private|diary/);
  const missing = await run(['recall', 'pelican', '--project', 'Nobody', '--no-log'], v);
  assert.match(missing.out, /Mako\/Projects\/Nobody doesn't exist yet/);
  assert.match(missing.out, /1 match\(es\)/, 'only the shared note');
  if (process.platform !== 'win32') {
    // A project folder that is a link (here, to the private notes) is refused, never followed.
    fs.symlinkSync(path.join(v.vault, 'Private'), path.join(v.vault, 'Mako', 'Projects', 'Linked'));
    const linked = await run(['recall', 'pelican', '--project', 'Linked', '--no-log'], v);
    assert.equal(linked.code, 1);
    assert.match(linked.err, /goes through a link/);
  }
});

// D-125's measured test: the scoped recall against the version before it (every Markdown file in
// the vault). On one fixture vault and query set it must find every note the agent's own project
// and Mako/Shared give the baseline, and nothing from another project or outside Mako/.
test('recall: measured against the whole-vault baseline, the scoped search keeps every allowed hit and drops every other', async () => {
  const v = makeVault();
  const facts = [
    ['Mako', 'm1', 'harbor tide schedule'], ['Mako', 'm2', 'tide gauge wiring'], ['Mako', 'm3', 'harbor crane'],
    ['Client', 'c1', 'harbor tide invoice'], ['Client', 'c2', 'crane rental'],
  ];
  for (const [p, t, o] of facts) assert.equal((await run(['note', '--title', t, '--task', t, '--project', p, '--outcome', o, '--no-sync'], v)).code, 0);
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'Tides.md'), '# Tides\n\n- [fact] harbor tide tables are in the shared folder\n');
  fs.writeFileSync(path.join(v.vault, 'Journal.md'), 'harbor tide crane, private\n');
  const allFiles = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === '.git') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.md')) allFiles.push({ path: path.relative(v.vault, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }); } };
  walk(v.vault);
  const allowed = (p) => p.startsWith('Mako/Shared/') || p.startsWith('Mako/Projects/Mako/');
  let kept = 0;
  let wanted = 0;
  let leaked = 0;
  for (const q of ['harbor', 'tide', 'crane', 'harbor tide']) {
    const baseline = core.recall(allFiles, q, 50).hits.map((h) => h.path);
    const r = await run(['recall', ...q.split(' '), '--project', 'Mako', '--limit', '50', '--no-log'], v);
    const got = [...r.out.matchAll(/^- (\S.*?\.md)/gm)].map((m) => m[1]);
    wanted += baseline.filter(allowed).length;
    kept += baseline.filter(allowed).filter((p) => got.includes(p)).length;
    leaked += got.filter((p) => !allowed(p)).length;
  }
  assert.ok(wanted >= 8, `the fixture gives the baseline allowed hits to keep (${wanted})`);
  assert.equal(kept, wanted, 'every hit from its own project and Mako/Shared is kept');
  assert.equal(leaked, 0, 'no hit from another project or outside Mako/');
});

test('sync: commits every change under Mako/, pulls the other PC\'s work and pushes; private notes stay out; a credential blocks it', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.mkdirSync(path.join(pc2, 'Mako', 'Shared'), { recursive: true });
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'from-pc2.md'), 'two\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'pc2');
  git(pc2, 'push', '--quiet');
  const shared = path.join(v.vault, 'Mako', 'Shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(shared, 'blue.md'), 'my shared note\n');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  fs.writeFileSync(path.join(v.vault, 'Notes', 'private.md'), 'my private note\n');
  fs.writeFileSync(path.join(v.vault, 'AGENTS.md'), 'vault rules\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.ok(exists(v.vault, 'Mako/Shared/from-pc2.md'));
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/blue.md'), 'my shared note');
  assert.equal(git(v.bare, 'show', 'main:AGENTS.md'), 'vault rules', 'the vault\'s own files are synced');
  assert.throws(() => git(v.bare, 'show', 'main:Notes/private.md'), 'a private note outside Mako/ is never committed');
  assert.ok(exists(v.vault, 'Notes/private.md'), 'and stays on the PC');
  const again = await run(['sync'], v);
  assert.equal(again.code, 0);
  assert.doesNotMatch(again.out, /committed/);
  fs.writeFileSync(path.join(shared, 'oops.md'), 'github_pat_' + 'x'.repeat(40) + '\n');
  const bad = await run(['sync'], v);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Refused to commit Mako\/Shared\/oops\.md/);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/oops.md'));
  fs.rmSync(path.join(shared, 'oops.md'));
  fs.writeFileSync(path.join(shared, 'notepad.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('key sk-ant-' + 'w'.repeat(30), 'utf16le')]));
  const utf16 = await run(['sync'], v);
  assert.equal(utf16.code, 1, 'a UTF-16 file is scanned too');
  assert.match(utf16.err, /Refused to commit Mako\/Shared\/notepad\.txt/);
  fs.rmSync(path.join(shared, 'notepad.txt'));
  // A private note committed by hand is reported on every sync, and in the nightly report.
  git(v.vault, 'add', '-f', 'Notes/private.md');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand');
  const leak = await run(['sync'], v);
  assert.equal(leak.code, 1);
  assert.match(leak.err, /Refused to sync, and nothing was pushed: the vault repository tracks 1 file\(s\) outside Mako\/\. [\s\S]*D-142[\s\S]*git ls-files/);
  assert.throws(() => git(v.bare, 'show', 'main:Notes/private.md'), 'a tracked private note never reaches the vault repository');
  const tidy = await run(['tidy'], v);
  assert.equal(tidy.code, 1);
  assert.match(tidy.out, /outside Mako\//);
  assert.equal(vm.isSyncedPath('Mako/Shared/x.md'), true);
  assert.equal(vm.isSyncedPath('Makoish/x.md'), false);
  assert.equal(vm.isSyncedPath('Notes/AGENTS.md'), false);
});

test('set-up: step 56\'s .gitignore keeps everything but Mako/ and the vault\'s own files out of the repository', () => {
  const checklist = fs.readFileSync(path.join(__dirname, '..', 'BLUE-CHECKLIST.md'), 'utf8');
  const line = checklist.split(/\r?\n/).find((l) => /Mako-Vault; Set-Content -Path \.gitignore -Value /.test(l));
  assert.ok(line, 'step 56 writes the vault\'s .gitignore');
  const patterns = [...line.split('-Value ')[1].split(' -Encoding')[0].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  const dir = tempDir('ignore');
  git(dir, 'init', '--quiet');
  fs.writeFileSync(path.join(dir, '.gitignore'), patterns.join('\n') + '\n');
  const files = ['Mako index.md', 'AGENTS.md', 'CLAUDE.md', 'Mako/Shared/a.md', 'Mako/Projects/P/Tasks/2026-12/n.md', 'Mako/System/Nightly/2026-12-03.md',
    'private.md', 'Notes/diary.md', 'Makoish/x.md', '.obsidian/plugins/x/main.js', 'Mako/.obsidian/x.json', '.trash/old.md', 'Mako/Shared/.trash/old.md',
    // Pictures, videos and every other non-note type stay out, and so do each PC's own briefs and summaries.
    'Mako/Shared/photo.jpg', 'Mako/Shared/photo.heic', 'Mako/Projects/P/clip.mp4', 'Mako/Shared/scan.pdf', 'Mako/Shared/no-type',
    'Mako/Briefs/2026-12-03.md', 'Mako/Summaries/2026-12-03.md', 'Mako/Shared/board.canvas', 'Mako/System/state/tidy.json'];
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x\n'); }
  git(dir, 'add', '-A');
  const tracked = git(dir, 'ls-files').split('\n').filter(Boolean).sort();
  assert.deepEqual(tracked, ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'Mako/Projects/P/Tasks/2026-12/n.md', 'Mako/Shared/a.md', 'Mako/Shared/board.canvas', 'Mako/System/Nightly/2026-12-03.md', 'Mako/System/state/tidy.json'], 'S13\'s "Mako index.md" stays local: it links private notes');
  assert.ok(tracked.every(vm.isSyncedFile), 'everything it lets in is what sync commits');
  for (const t of core.SYNC_TYPES) assert.ok(patterns.includes(`!/Mako/**/*${t}`), `the .gitignore lets ${t} in, as the sync does`);
});

test('scan: lists files with credential-shaped text, and passes a clean vault', async () => {
  const v = makeVault();
  const clean = await run(['scan'], v);
  assert.equal(clean.code, 0);
  assert.match(clean.out, /no credential-shaped text/);
  const shared = path.join(v.vault, 'Mako', 'Shared');
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(shared, 'keys.txt'), 'AKIA' + 'Q'.repeat(16));
  const bad = await run(['scan'], v);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Mako\/Shared\/keys\.txt \(AWS access key\)/);
  fs.rmSync(path.join(shared, 'keys.txt'));
  fs.writeFileSync(path.join(shared, 'unicode.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ghp_' + 'r'.repeat(36), 'utf16le')]));
  fs.writeFileSync(path.join(v.vault, 'CLAUDE.md'), Buffer.concat([Buffer.from([0, 0, 0xff]), Buffer.from('xoxb-' + '9'.repeat(20)), Buffer.from([0])]));
  fs.writeFileSync(path.join(v.vault, 'private.md'), 'AKIA' + 'P'.repeat(16));
  const wide = await run(['scan'], v);
  assert.equal(wide.code, 1);
  assert.match(wide.out, /Mako\/Shared\/unicode\.txt \(GitHub token\)/);
  assert.match(wide.out, /CLAUDE\.md \(Slack token\)/, 'the vault\'s own files are scanned');
  assert.doesNotMatch(wide.out, /private\.md/, 'a private note outside Mako/ is never read: it is never committed');
});

test('config: a bad config file or harvest list is refused visibly', async () => {
  const v = makeVault();
  fs.writeFileSync(v.config, '{ not json');
  assert.match((await run(['check'], v)).err, /can't be read/);
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, harvestRepos: ['not a repo'] }));
  assert.match((await run(['check'], v)).err, /"harvestRepos"/);
  assert.equal(vm.defaultConfigPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32'), path.join('C:\\Users\\x\\AppData\\Roaming', 'command-center', 'vault-memory.json'));
});

test('sync: a private note committed by hand never reaches the vault repository, from a sync or a note, tracked or only in an unpushed commit', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'from-pc2.md'), 'two\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'pc2');
  git(pc2, 'push', '--quiet');
  const before = git(v.bare, 'rev-parse', 'main');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  fs.writeFileSync(path.join(v.vault, 'Notes', 'private.md'), 'my private note\n');
  git(v.vault, 'add', '-f', 'Notes/private.md');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand');
  for (const args of [['sync'], ['note', '--task', 't', '--project', 'Mako', '--title', 'T', '--outcome', 'o']]) {
    const r = await run(args, v);
    assert.notEqual(r.code, 0, args[0]);
    assert.match(r.err, /Refused to sync, and nothing was pushed: the vault repository tracks 1 file\(s\) outside Mako\//, args[0]);
    assert.equal(git(v.bare, 'rev-parse', 'main'), before, `${args[0]}: nothing was pushed`);
  }
  // The refusals are logged in synced vault files (the failure log, the nightly report): never the
  // private note's name, which would reach the vault repository with the next sync.
  const tidied = await run(['tidy'], v);
  assert.equal(tidied.code, 1);
  for (const f of fs.readdirSync(path.join(v.vault, 'Mako'), { recursive: true })) {
    const full = path.join(v.vault, 'Mako', f);
    if (fs.statSync(full).isFile()) assert.doesNotMatch(fs.readFileSync(full, 'utf8'), /Notes\/private/, `Mako/${f} names no private file`);
  }
  assert.doesNotMatch(tidied.out + git(v.vault, 'log', '--format=%B'), /Notes\/private/);
  // Taken out of the index but still in an unpushed commit: the push would send it, so it is refused.
  git(v.vault, 'rm', '--cached', '--quiet', 'Notes/private.md');
  git(v.vault, 'commit', '--quiet', '-m', 'untrack');
  const out = await run(['sync'], v);
  assert.equal(out.code, 1);
  assert.match(out.err, /Refused to push: the commits waiting to go to the vault repository touch 1 file\(s\) the sync never carries\. Nothing was pushed/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before, 'nothing was pushed');
  // The message's own fix: undo the unpushed commits (the files stay), and the next sync goes on.
  git(v.vault, 'reset', '--soft', '@{u}');
  git(v.vault, 'reset', '--quiet');
  const ok = await run(['sync'], v);
  assert.equal(ok.code, 0, ok.err);
  assert.throws(() => git(v.bare, 'show', 'main:Notes/private.md'));
  assert.ok(exists(v.vault, 'Notes/private.md'), 'the note stays on the PC');
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/from-pc2.md'), 'two', 'the other PC\'s work is still there');
  assert.ok(git(v.bare, 'ls-tree', '-r', '--name-only', 'main').includes('Mako/Projects/Mako/Tasks/'), 'and the task note went up');
});

test('sync: a private note untracked after a hand commit is never overwritten or deleted by the next pull', async () => {
  const v = makeVault();
  // As step 56 sets it up: the private note is an ignored file, which a rebase overwrites without a word.
  fs.writeFileSync(path.join(v.vault, '.gitignore'), '/*\n!/Mako/\n!/.gitignore\n');
  git(v.vault, 'add', '.gitignore');
  git(v.vault, 'commit', '--quiet', '-m', 'ignore');
  git(v.vault, 'push', '--quiet');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  const p = path.join(v.vault, 'Notes', 'p.md');
  fs.writeFileSync(p, 'v1\n');
  git(v.vault, 'add', '-f', 'Notes/p.md');
  git(v.vault, 'commit', '--quiet', '-m', 'L1');
  assert.equal((await run(['sync'], v)).code, 1);
  git(v.vault, 'rm', '--cached', '--quiet', 'Notes/p.md');
  git(v.vault, 'commit', '--quiet', '-m', 'L2');
  fs.writeFileSync(p, 'v2, newer edits\n');
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'n.md'), 'n\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'new upstream');
  git(pc2, 'push', '--quiet');
  for (const args of [['sync'], ['note', '--task', 't', '--project', 'Mako', '--title', 'T', '--outcome', 'o'], ['tidy']]) {
    const head = git(v.vault, 'rev-parse', 'HEAD');
    const r = await run(args, v);
    assert.notEqual(r.code, 0, args[0]);
    assert.equal(read(v.vault, 'Notes/p.md'), 'v2, newer edits\n', `${args[0]}: the PC's newer copy is untouched`);
    if (args[0] === 'sync') assert.equal(git(v.vault, 'rev-parse', 'HEAD'), head, 'no rebase ran');
  }
  assert.throws(() => git(v.bare, 'show', 'main:Notes/p.md'));
});

test('sync: a picture an older version pushed can be taken out of the vault repository, and the other clone follows', async () => {
  const v = makeVault();
  const pic = path.join(v.vault, 'Mako', 'Shared', 'photo.png');
  fs.writeFileSync(pic, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  git(v.vault, 'add', 'Mako/Shared/photo.png');
  git(v.vault, 'commit', '--quiet', '-m', 'as 4d28bde did');
  git(v.vault, 'push', '--quiet');
  const pc2 = v.clone('pc2');
  assert.equal((await run(['sync'], v)).code, 1, 'refused while it is tracked');
  git(v.vault, 'rm', '--cached', '--quiet', 'Mako/Shared/photo.png');
  git(v.vault, 'commit', '--quiet', '-m', 'take the picture out');
  const out = await run(['sync'], v);
  assert.equal(out.code, 0, out.err);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/photo.png'), 'gone from the vault repository');
  assert.ok(fs.existsSync(pic), 'and still on this PC');
  // The other clone still tracks it: refused until it takes it out too, then the removal comes in.
  const v2 = { ...v, vault: pc2, config: path.join(v.root, 'pc2.json') };
  fs.writeFileSync(v2.config, JSON.stringify({ vault: pc2, harvestRepos: [] }));
  assert.equal((await run(['sync'], v2)).code, 1);
  git(pc2, 'rm', '--cached', '--quiet', 'Mako/Shared/photo.png');
  git(pc2, 'commit', '--quiet', '-m', 'take it out here too');
  const two = await run(['sync'], v2);
  assert.equal(two.code, 0, two.err);
  assert.ok(exists(pc2, 'Mako/Shared/photo.png'), 'the pull removed nothing on that PC');
});

test('sync: a pushed private note taken out by hand keeps its newer copy when the remote moved first', async () => {
  const v = makeVault();
  // As step 56 sets it up: the private note becomes an ignored file once it is untracked, and a
  // rebase's checkout overwrites an ignored file without a word.
  fs.writeFileSync(path.join(v.vault, '.gitignore'), '/*\n!/Mako/\n!/.gitignore\n');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  const p = path.join(v.vault, 'Notes', 'p.md');
  fs.writeFileSync(p, 'v1\n');
  git(v.vault, 'add', '.gitignore');
  git(v.vault, 'add', '-f', 'Notes/p.md');
  git(v.vault, 'commit', '--quiet', '-m', 'pushed by hand, or by an older version');
  git(v.vault, 'push', '--quiet');
  assert.equal((await run(['sync'], v)).code, 1, 'refused while it is tracked');
  // The refusal's own advice for a pushed file, then newer edits on this PC.
  git(v.vault, 'rm', '--cached', '--quiet', 'Notes/p.md');
  git(v.vault, 'commit', '--quiet', '-m', 'untrack');
  fs.writeFileSync(p, 'v2, newer edits\n');
  // Meanwhile something other than these scripts moves the remote while it still holds the note.
  const other = v.clone('other');
  fs.writeFileSync(path.join(other, 'Mako', 'Shared', 'n.md'), 'n\n');
  git(other, 'add', 'Mako/Shared/n.md');
  git(other, 'commit', '--quiet', '-m', 'new upstream');
  git(other, 'push', '--quiet');
  for (const args of [['sync'], ['note', '--task', 't', '--project', 'Mako', '--title', 'T', '--outcome', 'o'], ['tidy']]) {
    const upstream = git(v.bare, 'rev-parse', 'main');
    const r = await run(args, v);
    assert.notEqual(r.code, 0, args[0]);
    assert.match(r.err + r.out, /Refused to pull: \d+ file\(s\) the vault repository still holds are only on this PC now/, args[0]);
    assert.doesNotMatch(r.err + r.out, /Notes\/p/, `${args[0]}: the refusal names no private file`);
    assert.equal(read(v.vault, 'Notes/p.md'), 'v2, newer edits\n', `${args[0]}: the PC's newer copy is untouched`);
    assert.equal(git(v.bare, 'rev-parse', 'main'), upstream, `${args[0]}: nothing was pushed`);
  }
  // The message's own fix: move the note out for one sync, then back. The removal goes up, and
  // the note stays on this PC with its newer edits.
  const aside = path.join(v.root, 'aside.md');
  fs.renameSync(p, aside);
  const ok = await run(['sync'], v);
  assert.equal(ok.code, 0, ok.err);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.renameSync(aside, p);
  assert.throws(() => git(v.bare, 'show', 'main:Notes/p.md'), 'gone from the vault repository');
  assert.equal(read(v.vault, 'Notes/p.md'), 'v2, newer edits\n');
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/n.md'), 'n', 'the other clone\'s work came through');
});

// git honours replace refs unless GIT_NO_REPLACE_OBJECTS is set at all (even empty), so drop it.
function withReplaceRefs() { const e = { ...process.env }; delete e.GIT_NO_REPLACE_OBJECTS; return e; }

test('sync: a credential hidden behind a git replace ref (of a file or of a commit) is still found before the push (#895)', async () => {
  const v = makeVault();
  const before = git(v.bare, 'rev-parse', 'main');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'key.md'), 'ghp_' + 'k'.repeat(36) + '\n');
  git(v.vault, 'add', 'Mako/Shared/key.md');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand');
  const real = git(v.vault, 'rev-parse', 'HEAD:Mako/Shared/key.md');
  const clean = spawnSync('git', ['-C', v.vault, 'hash-object', '-w', '--stdin'], { input: 'nothing here\n', encoding: 'utf8' }).stdout.trim();
  git(v.vault, 'replace', real, clean);
  // The replace ref works: plain git now shows the clean stand-in for the committed file.
  assert.equal(spawnSync('git', ['-C', v.vault, 'cat-file', 'blob', 'HEAD:Mako/Shared/key.md'], { encoding: 'utf8', env: withReplaceRefs() }).stdout, 'nothing here\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to push Mako\/Shared\/key\.md: a commit waiting to go to the vault repository holds what looks like a credential/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
  // A replaced commit: plain git sees a HEAD whose tree has no key.md, so its listings skip the file.
  git(v.vault, 'replace', '-d', real);
  const head = git(v.vault, 'rev-parse', 'HEAD');
  const stand = git(v.vault, 'commit-tree', 'HEAD~1^{tree}', '-p', 'HEAD~1', '-m', 'stand-in');
  git(v.vault, 'replace', head, stand);
  assert.doesNotMatch(spawnSync('git', ['-C', v.vault, 'ls-tree', '-r', '--name-only', 'HEAD'], { encoding: 'utf8', env: withReplaceRefs() }).stdout, /key\.md/);
  const c = await run(['sync'], v);
  assert.equal(c.code, 1);
  assert.match(c.err, /Refused to push Mako\/Shared\/key\.md: a commit waiting to go to the vault repository holds what looks like a credential/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
});

test('sync: a commit made by hand is scanned for credentials and links before it is pushed', async () => {
  const v = makeVault();
  const before = git(v.bare, 'rev-parse', 'main');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'key.md'), 'ghp_' + 'k'.repeat(36) + '\n');
  git(v.vault, 'add', 'Mako/Shared/key.md');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to push Mako\/Shared\/key\.md: a commit waiting to go to the vault repository holds what looks like a credential/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
  git(v.vault, 'reset', '--quiet', '--hard', '@{u}');
  if (process.platform === 'win32') return; // symlinks need extra rights on Windows, as above
  fs.symlinkSync('../../README.md', path.join(v.vault, 'Mako', 'Shared', 'link.md'));
  git(v.vault, 'add', 'Mako/Shared/link.md');
  git(v.vault, 'commit', '--quiet', '-m', 'link by hand');
  const l = await run(['sync'], v);
  assert.equal(l.code, 1);
  assert.match(l.err, /Refused to push: the commits waiting to go to the vault repository add 1 link\(s\) or submodule\(s\)/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
});

test('sync: a credential a hand commit added and a later commit removed is still refused before the push (#814)', async () => {
  const v = makeVault();
  const before = git(v.bare, 'rev-parse', 'main');
  const f = path.join(v.vault, 'Mako', 'Shared', 'key.md');
  fs.writeFileSync(f, 'ghp_' + 'k'.repeat(36) + '\n');
  git(v.vault, 'add', 'Mako/Shared/key.md');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand, with a key');
  fs.writeFileSync(f, 'cleaned\n');
  git(v.vault, 'commit', '--quiet', '-am', 'cleaned by hand');
  // The file at HEAD is clean; the earlier commit that would go with it is not.
  for (const args of [['sync'], ['note', '--task', 't', '--project', 'Mako', '--title', 'T', '--outcome', 'o']]) {
    const r = await run(args, v);
    assert.notEqual(r.code, 0, args[0]);
    assert.match(r.err + r.out, /Refused to push Mako\/Shared\/key\.md: a commit waiting to go to the vault repository holds what looks like a credential \(.+\), even if a later commit removed it/, args[0]);
    assert.equal(git(v.bare, 'rev-parse', 'main'), before, `${args[0]}: nothing was pushed`);
  }
  // A key added and the file then deleted again is caught by the commit that added it too.
  git(v.vault, 'reset', '--quiet', '--hard', '@{u}');
  const g = path.join(v.vault, 'Mako', 'Shared', 'gone.md');
  fs.writeFileSync(g, 'xoxb-' + '1'.repeat(12) + '-' + 'a'.repeat(24) + '\n');
  git(v.vault, 'add', 'Mako/Shared/gone.md');
  git(v.vault, 'commit', '--quiet', '-m', 'key');
  git(v.vault, 'rm', '--quiet', 'Mako/Shared/gone.md');
  git(v.vault, 'commit', '--quiet', '-m', 'removed');
  const gone = await run(['sync'], v);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /Refused to push Mako\/Shared\/gone\.md: a commit waiting to go/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
  // The message's own fix: undo the commits; the cleaned note then syncs.
  git(v.vault, 'reset', '--quiet', '--soft', '@{u}');
  git(v.vault, 'reset', '--quiet');
  const ok = await run(['sync'], v);
  assert.equal(ok.code, 0, ok.err);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/gone.md'), 'the removed file never reached the vault repository');
  assert.doesNotMatch(git(v.bare, 'log', '-p', 'main'), /xoxb-|ghp_/, 'no pushed commit holds either key');
});

test('sync: outgoingBlobs reads every added or changed blob once, skips submodules, and names every path', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const z = '0'.repeat(40);
  const out = [`:000000 100644 ${z} ${a} A`, 'Mako/Shared/x.md', `:100644 100644 ${a} ${b} M`, 'Mako/Shared/x.md',
    `\n:000000 100644 ${z} ${a} A`, 'Mako/Shared/copy.md', `:000000 160000 ${z} ${'c'.repeat(40)} A`, 'Mako/sub', ''].join('\0');
  const { blobs, paths } = vm.outgoingBlobs(out);
  assert.deepEqual(blobs, [{ blob: a, file: 'Mako/Shared/x.md' }, { blob: b, file: 'Mako/Shared/x.md' }]);
  assert.deepEqual([...paths].sort(), ['Mako/Shared/copy.md', 'Mako/Shared/x.md', 'Mako/sub']);
  assert.deepEqual(vm.outgoingBlobs('').blobs, [], 'no commits, no blobs');
  // An entry whose blob doesn't parse (a short id, a missing field) is never dropped quietly.
  const bad = [`:000000 100644 ${z} abc123 A`, 'Mako/Shared/short.md', `:000000 100644`, 'Mako/Shared/cut.md', ''].join('\0');
  assert.deepEqual(vm.outgoingBlobs(bad).malformed, ['Mako/Shared/short.md', 'Mako/Shared/cut.md']);
  assert.deepEqual(vm.unscannedFiles(['Mako/Shared/short.md', 'Mako/Shared/cut.md'], bad).sort(), ['Mako/Shared/cut.md', 'Mako/Shared/short.md'], 'a malformed entry is unscanned even though its path is listed');
  // A file the --name-only listing names that the --raw listing doesn't is unscanned too.
  assert.deepEqual(vm.unscannedFiles(['Mako/Shared/x.md', 'Mako/Shared/missing.md'], out), ['Mako/Shared/missing.md']);
  assert.deepEqual(vm.unscannedFiles(['Mako/Shared/x.md', 'Mako/Shared/copy.md', 'Mako/sub'], out), [], 'every file parsed: nothing unscanned');
});

test('sync: readBlobs reads every blob through one batch run and refuses one it can\'t give whole', () => {
  const v = makeVault();
  const ids = ['one\n', 'two\n\nwith a blank line', Buffer.from([0, 0x0a, 0xff, 0x0a])].map((c, n) => {
    const f = path.join(v.root, `b${n}`);
    fs.writeFileSync(f, c);
    return { blob: git(v.vault, 'hash-object', '-w', f), file: `Mako/Shared/b${n}.md`, want: Buffer.from(c) };
  });
  const got = vm.readBlobs(v.vault, ids);
  assert.equal(got.length, 3);
  got.forEach((g, n) => { assert.equal(g.file, ids[n].file); assert.ok(g.data.equals(ids[n].want), `blob ${n} read byte for byte`); });
  assert.deepEqual(vm.readBlobs(v.vault, []), []);
  assert.throws(() => vm.readBlobs(v.vault, [...ids, { blob: 'f'.repeat(40), file: 'Mako/Shared/gone.md' }]), /could not be read for the credential scan \(Mako\/Shared\/gone\.md: .*missing.*\)\. Nothing was pushed\./);
});

test('sync: 60 unpushed commits (an offline PC\'s own syncs) are scanned and pushed in one run', async () => {
  const v = makeVault();
  const f = path.join(v.vault, 'Mako', 'Shared', 'daily.md');
  for (let n = 0; n < 60; n++) {
    fs.writeFileSync(f, `version ${n}\n`);
    git(v.vault, 'add', 'Mako/Shared/daily.md');
    git(v.vault, 'commit', '--quiet', '-m', `offline ${n}`);
  }
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.equal(git(v.bare, 'show', 'main:Mako/Shared/daily.md'), 'version 59');
});

test('sync: a credential that only a merge commit added, cleaned by a later commit, is refused (#814)', async () => {
  const v = makeVault();
  const before = git(v.bare, 'rev-parse', 'main');
  git(v.vault, 'checkout', '--quiet', '-b', 'side');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'side.md'), 'side\n');
  git(v.vault, 'add', 'Mako/Shared/side.md');
  git(v.vault, 'commit', '--quiet', '-m', 'side');
  git(v.vault, 'checkout', '--quiet', 'main');
  git(v.vault, 'merge', '--quiet', '--no-ff', '--no-commit', 'side');
  const f = path.join(v.vault, 'Mako', 'Shared', 'merged.md');
  fs.writeFileSync(f, 'ghp_' + 'm'.repeat(36) + '\n');
  git(v.vault, 'add', 'Mako/Shared/merged.md');
  git(v.vault, 'commit', '--quiet', '-m', 'merge, with a key only in the merge');
  fs.writeFileSync(f, 'cleaned\n');
  git(v.vault, 'commit', '--quiet', '-am', 'cleaned');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /Refused to push Mako\/Shared\/merged\.md: a commit waiting to go to the vault repository holds what looks like a credential \(.+\), even if a later commit removed it/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before, 'nothing was pushed');
});

test('sync and note: with no upstream branch the message says nothing was pulled or pushed, whichever step finds it (#814)', async () => {
  const v = makeVault();
  git(v.vault, 'branch', '--quiet', '--unset-upstream');
  for (const args of [['sync'], ['note', '--task', 't', '--project', 'Mako', '--title', 'T', '--outcome', 'o'], ['tidy']]) {
    const r = await run(args, v);
    assert.notEqual(r.code, 0, args[0]);
    assert.match(r.err + r.out, /Nothing was pulled or pushed: the vault's branch has no upstream branch\. Run "git push -u origin main"/, args[0]);
    assert.doesNotMatch(r.err + r.out, /git push refused: the vault's branch|git pull failed: the vault's branch/, args[0]);
    // The note's failure is logged with the same message (the sync's first check found it).
    if (args[0] === 'note') assert.match(read(v.vault, 'Mako/System/state/note-failures-test-pc.jsonl'), /"stage":"push"[^\n]*Nothing was pulled or pushed: the vault's branch has no upstream branch/);
  }
});

test('sync: only text notes go to the vault repository; pictures, videos, briefs and summaries stay on the PC and are counted', async () => {
  const v = makeVault();
  const shared = path.join(v.vault, 'Mako', 'Shared');
  fs.writeFileSync(path.join(shared, 'note.md'), 'a note\n');
  fs.writeFileSync(path.join(shared, 'board.canvas'), '{}\n');
  fs.writeFileSync(path.join(shared, 'photo.JPG'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  fs.writeFileSync(path.join(shared, 'clip.mp4'), Buffer.from([0, 0, 0, 0x18]));
  fs.writeFileSync(path.join(shared, 'no-type'), 'x\n');
  for (const d of ['Briefs', 'Summaries']) {
    fs.mkdirSync(path.join(v.vault, 'Mako', d));
    fs.writeFileSync(path.join(v.vault, 'Mako', d, '2026-12-03.md'), `# ${d}\n`);
  }
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Left 5 file\(s\) on this PC: the sync carries only text notes \(\.md, \.canvas, \.base, \.json, \.jsonl, \.txt\)/);
  const remote = git(v.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
  assert.deepEqual(remote.sort(), ['Mako/Shared/README.md', 'Mako/Shared/board.canvas', 'Mako/Shared/note.md']);
  for (const f of ['photo.JPG', 'clip.mp4']) assert.ok(fs.existsSync(path.join(shared, f)), `${f} stays on the PC`);
  // A picture tracked by hand is refused before anything is sent.
  git(v.vault, 'add', 'Mako/Shared/photo.JPG');
  git(v.vault, 'commit', '--quiet', '-m', 'by hand');
  const before = git(v.bare, 'rev-parse', 'main');
  const pic = await run(['sync'], v);
  assert.equal(pic.code, 1);
  assert.match(pic.err, /tracks 1 file\(s\) under Mako\/ that the sync never carries: [\s\S]*git ls-files Mako/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
  // One coming from another clone is refused too, so it never overwrites this PC's own copy.
  git(v.vault, 'reset', '--quiet', '--hard', 'HEAD~1');
  const pc2 = v.clone('pc2');
  fs.mkdirSync(path.join(pc2, 'Mako', 'Briefs'));
  fs.writeFileSync(path.join(pc2, 'Mako', 'Briefs', '2026-12-03.md'), '# from pc2\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'brief');
  git(pc2, 'push', '--quiet');
  const brief = await run(['sync'], v);
  assert.equal(brief.code, 1);
  assert.match(brief.err, /Refused to pull: 1 incoming change\(s\) are files the sync never carries \(Mako\/Briefs\/2026-12-03\.md\)/);
  assert.equal(read(v.vault, 'Mako/Briefs/2026-12-03.md'), '# Briefs\n', 'this PC\'s brief is untouched');
  assert.equal(vm.isSyncedFile('Mako/Projects/x/a.base'), true);
  assert.equal(vm.isSyncedFile('Mako/summaries/a.md'), false, 'folder names are compared without case, as on Windows');
  assert.equal(vm.isSyncedFile('Mako/Shared/a.png'), false);
});

test('sync: with nothing new on the remote there is no pull step, so an open note is never stashed and put back', async () => {
  const v = makeVault();
  const first = await run(['sync'], v);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /nothing new to pull and pushed/);
  // Blue's typing in a note that git ignores for now (a left-out file) and a stash: no rebase ran.
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'typing.png'), 'x');
  const reflog = git(v.vault, 'reflog').split('\n').length;
  const again = await run(['sync'], v);
  assert.equal(again.code, 0, again.err);
  assert.equal(git(v.vault, 'reflog').split('\n').length, reflog, 'no rebase, no reset: HEAD never moved');
  assert.throws(() => git(v.vault, 'rev-parse', '--verify', '--quiet', 'refs/stash'), 'no autostash was made');
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako', 'Shared', 'new.md'), 'new\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'new');
  git(pc2, 'push', '--quiet');
  const pulled = await run(['sync'], v);
  assert.equal(pulled.code, 0, pulled.err);
  assert.match(pulled.out, /pulled and pushed/);
  assert.ok(exists(v.vault, 'Mako/Shared/new.md'));
});

test('sync: removing more than half of the synced files at once (a renamed Mako folder) is refused for Blue to confirm', async () => {
  const v = makeVault();
  for (const n of ['a', 'b', 'c']) fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', `${n}.md`), `${n}\n`);
  assert.equal((await run(['sync'], v)).code, 0);
  const before = git(v.bare, 'rev-parse', 'main');
  fs.renameSync(path.join(v.vault, 'Mako'), path.join(v.vault, 'Mako-old'));
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to sync: it would remove 4 of the 4 synced files/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), before);
  fs.renameSync(path.join(v.vault, 'Mako-old'), path.join(v.vault, 'Mako'));
  // Removing one of four is an ordinary sync.
  fs.rmSync(path.join(v.vault, 'Mako', 'Shared', 'a.md'));
  const one = await run(['sync'], v);
  assert.equal(one.code, 0, one.err);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/a.md'));
});

test('#808: the hand-pull guard runs after every other pull guard, so its hand step never skips one', async () => {
  // A change to the vault's AGENTS.md and a file outside Mako/ arrive together: the outside file is
  // named first, and the hand step (which would take both in) is not offered.
  const v = makeVault();
  const other = v.clone('other');
  fs.writeFileSync(path.join(other, 'AGENTS.md'), 'changed\n');
  fs.mkdirSync(path.join(other, 'Notes'));
  fs.writeFileSync(path.join(other, 'Notes', 'x.md'), 'from elsewhere\n');
  git(other, 'add', '-f', 'AGENTS.md', 'Notes/x.md');
  git(other, 'commit', '--quiet', '-m', 'both');
  git(other, 'push', '--quiet');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to pull: 1 incoming change\(s\) are outside Mako\/ \(Notes\/x\.md\)/);
  assert.doesNotMatch(r.err, /git rebase --autostash/);
  // A file this clone took out but the vault repository still holds, with a protected change: the
  // at-risk guard speaks first, not the hand step.
  const w = makeVault();
  fs.writeFileSync(path.join(w.vault, 'Mako', 'Shared', 'keep.md'), 'v1\n');
  assert.equal((await run(['sync'], w)).code, 0);
  const o2 = w.clone('o2');
  git(w.vault, 'rm', '--cached', '--quiet', 'Mako/Shared/keep.md');
  git(w.vault, 'commit', '--quiet', '-m', 'untrack by hand');
  fs.writeFileSync(path.join(o2, 'AGENTS.md'), 'changed\n');
  git(o2, 'add', 'AGENTS.md');
  git(o2, 'commit', '--quiet', '-m', 'rules');
  git(o2, 'push', '--quiet');
  // The tidy pulls before it writes anything (a sync would first commit the untracked file again).
  const r2 = await run(['tidy'], w, { fetch: fakeGitHub([]) });
  assert.equal(r2.code, 1);
  assert.match(r2.out, /Refused to pull: 1 file\(s\) the vault repository still holds are only on this PC now/);
  const firstPull = r2.out.split('\n').find((l) => /Refused to pull/.test(l));
  assert.doesNotMatch(firstPull, /git rebase --autostash/, 'the first pull names the at-risk file, not the hand step');
  assert.equal(read(w.vault, 'Mako/Shared/keep.md'), 'v1\n', 'this PC\'s copy is untouched');
});

test('#808: a file link already in Mako/ is refused before the scan and before staging', async () => {
  if (process.platform === 'win32') return; // file symlinks need extra rights on Windows; Linux covers the logic
  const v = makeVault();
  const outsideDir = tempDir('outside808');
  fs.writeFileSync(path.join(outsideDir, 'secret.md'), 'private\n');
  // A link to a file outside Mako/, never committed: the sync refuses it before scanning or staging.
  fs.symlinkSync(path.join(outsideDir, 'secret.md'), path.join(v.vault, 'Mako', 'Shared', 'linked.md'));
  const before = git(v.vault, 'rev-parse', 'HEAD');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to sync: 1 changed file\(s\) are or go through a link \(Mako\/Shared\/linked\.md\)/);
  assert.equal(git(v.vault, 'rev-parse', 'HEAD'), before, 'nothing was committed');
  assert.equal(git(v.vault, 'diff', '--cached', '--name-only'), '', 'nothing was staged');
  fs.rmSync(path.join(v.vault, 'Mako', 'Shared', 'linked.md'));
  assert.equal(vm.linkOnPath(v.vault, 'Mako/Shared/README.md'), null);
  assert.equal(vm.linkOnPath(v.vault, 'Mako/Shared/not/yet.md'), null);
});

test('#808: the tidy refuses to read its state logs through a link; readVaultText refuses any link', async () => {
  if (process.platform === 'win32') return; // file symlinks need extra rights on Windows, as above
  const v = makeVault();
  const outsideDir = tempDir('outside808r');
  fs.writeFileSync(path.join(outsideDir, 'report.md'), '---\nresult: ok\n---\n');
  fs.writeFileSync(path.join(outsideDir, 'log.jsonl'), '{"at":"x","stage":"s","message":"outside text"}\n');
  const nightlyDir = path.join(v.vault, ...core.NIGHTLY_DIR.split('/'));
  fs.mkdirSync(nightlyDir, { recursive: true });
  fs.symlinkSync(path.join(outsideDir, 'report.md'), path.join(nightlyDir, '2026-12-03.md'));
  // (One more read waits for #898, which rewrites it: a follow-up of #808.)
  assert.throws(() => vm.readVaultText(v.vault, `${core.NIGHTLY_DIR}/2026-12-03.md`), /goes through a link \(2026-12-03\.md\)/);
  assert.equal(vm.readVaultText(v.vault, 'Mako/Shared/README.md'), '# Shared notes\n');
  // A state log that is a link is reported as not read, never read.
  const stateDir = path.join(v.vault, ...core.STATE_DIR.split('/'));
  fs.mkdirSync(stateDir, { recursive: true });
  fs.symlinkSync(path.join(outsideDir, 'log.jsonl'), path.join(stateDir, 'note-failures-other.jsonl'));
  fs.rmSync(path.join(nightlyDir, '2026-12-03.md'));
  const t = await run(['tidy'], v, { fetch: fakeGitHub([]) });
  const nightly = fs.readFileSync(path.join(nightlyDir, '2026-12-03.md'), 'utf8');
  assert.equal(t.code, 1);
  assert.match(nightly, /note-failures-other\.jsonl goes through a link and was not read/);
  assert.doesNotMatch(nightly, /outside text/);
});

test('#808: project names Windows rewrites are refused', () => {
  for (const bad of ['Mako.', 'a.b.', 'CON', 'con', 'Nul', 'aux.md', 'COM1', 'COM0', 'lpt0', 'lpt9.x', 'PRN']) {
    assert.equal(core.isProject(bad), false, bad);
  }
  for (const good of ['Mako', 'AgentCommandCenter', 'a.b', 'CONSOLE', 'com10', 'lpt', 'nul-x', 'Mako-Vault_2']) {
    assert.equal(core.isProject(good), true, good);
  }
  assert.throws(() => core.projectFor({ project: 'CON' }), /not a Windows device name/);
});

test('#808: folder links (junctions, so this runs on Windows too) are refused before staging, before a pull writes through them, and before the hand step', async () => {
  const v = makeVault();
  // A linked folder under Mako/Shared, never committed: the sync refuses its files before staging.
  const linkedDir = tempDir('linked808');
  fs.writeFileSync(path.join(linkedDir, 'a.md'), 'from outside\n');
  // A link without a note's extension: Git on Linux sees the link itself (not a note type, so it
  // is left on this PC); Git for Windows walks into the junction and lists Mako/Shared/L/a.md,
  // which the link guard refuses (App tests (Windows) on 8ed5322). Either way nothing reaches the
  // vault repository.
  fs.symlinkSync(linkedDir, path.join(v.vault, 'Mako', 'Shared', 'L'), 'junction');
  const s0 = await run(['sync'], v);
  if (s0.code !== 0) assert.match(s0.err, /Refused to sync: 1 changed file\(s\) are or go through a link \(Mako\/Shared\/L\/a\.md\)/);
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/L'), 'the link never reached the vault repository');
  assert.throws(() => git(v.bare, 'show', 'main:Mako/Shared/L/a.md'), 'nothing inside it did either');
  fs.rmSync(path.join(v.vault, 'Mako', 'Shared', 'L'), { force: true });
  // One named like a note is refused before staging.
  fs.symlinkSync(linkedDir, path.join(v.vault, 'Mako', 'Shared', 'L.md'), 'junction');
  const before = git(v.vault, 'rev-parse', 'HEAD');
  const s1 = await run(['sync'], v);
  assert.equal(s1.code, 1);
  assert.match(s1.err, /Refused to sync: \d+ changed file\(s\) are or go through a link/);
  assert.equal(git(v.vault, 'rev-parse', 'HEAD'), before, 'nothing was committed');
  assert.equal(git(v.vault, 'diff', '--cached', '--name-only'), '', 'nothing was staged');
  fs.rmSync(path.join(v.vault, 'Mako', 'Shared', 'L.md'), { force: true });
  // An incoming note, with a protected change in the same push, under a folder linked on this PC:
  // the link guard speaks, the hand step is never offered, and nothing is written through the link.
  const other = v.clone('other');
  fs.mkdirSync(path.join(other, 'Mako', 'Projects', 'P'), { recursive: true });
  fs.writeFileSync(path.join(other, 'Mako', 'Projects', 'P', 'n.md'), 'incoming\n');
  fs.writeFileSync(path.join(other, 'AGENTS.md'), 'changed\n');
  git(other, 'add', '.');
  git(other, 'commit', '--quiet', '-m', 'note and rules');
  git(other, 'push', '--quiet');
  fs.mkdirSync(path.join(v.vault, 'Mako', 'Projects'), { recursive: true });
  const target = tempDir('target808');
  fs.symlinkSync(target, path.join(v.vault, 'Mako', 'Projects', 'P'), 'junction');
  const p = await run(['sync'], v);
  assert.equal(p.code, 1);
  assert.match(p.err, /Refused to pull: 1 incoming change\(s\) go through a link already in the vault folder on this PC \(Mako\/Projects\/P\/n\.md\)/);
  assert.doesNotMatch(p.err, /git rebase --autostash/);
  assert.deepEqual(fs.readdirSync(target), [], 'nothing was written through the link');
  // Not "HEAD is unchanged": on Windows the sync may first commit a local change of its own (the
  // seed file, seen as changed through CRLF) before the pull is refused (App tests (Windows) on
  // 72dbf27). What matters is that nothing incoming reached HEAD.
  assert.throws(() => git(v.vault, 'show', 'HEAD:Mako/Projects/P/n.md'), 'the incoming note was not pulled');
  const incoming = git(v.bare, 'rev-parse', 'main');
  assert.throws(() => git(v.vault, 'merge-base', '--is-ancestor', incoming, 'HEAD'), 'the incoming commit is not in HEAD');
  assert.equal(vm.linkOnPath(v.vault, 'Mako/Projects/P/n.md'), 'P');
});

test('#808: a linked state folder is never listed, and a linked tidy state file stops the tidy before any work', async () => {
  const v = makeVault();
  const outsideDir = tempDir('state808');
  fs.writeFileSync(path.join(outsideDir, 'note-failures-secretname.jsonl'), '{"at":"x","stage":"s","message":"outside text"}\n');
  fs.mkdirSync(path.join(v.vault, 'Mako', 'System'), { recursive: true });
  fs.symlinkSync(outsideDir, path.join(v.vault, ...core.STATE_DIR.split('/')), 'junction');
  const t = await run(['tidy'], v, { fetch: fakeGitHub([]) });
  assert.equal(t.code, 1);
  assert.doesNotMatch(t.out + t.err, /secretname|outside text/, 'no name or text from outside the vault');
  fs.rmSync(path.join(v.vault, ...core.STATE_DIR.split('/')), { force: true });
  if (process.platform === 'win32') return; // a file symlink needs extra rights on Windows
  // tidy.json itself a link: refused, the tidy stops, nothing is harvested or written, and this
  // PC's status says failed.
  fs.mkdirSync(path.join(v.vault, ...core.STATE_DIR.split('/')), { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'tidy.json'), '{}\n');
  fs.symlinkSync(path.join(outsideDir, 'tidy.json'), path.join(v.vault, ...core.TIDY_STATE_FILE.split('/')));
  const gh = fakeGitHub([]);
  const t2 = await run(['tidy'], v, { fetch: gh });
  assert.equal(t2.code, 1);
  assert.match(t2.err, /Refused to read Mako\/System\/state\/tidy\.json: it goes through a link/);
  assert.doesNotMatch(t2.err + t2.out, /was unreadable and was reset/);
  assert.equal(gh.calls.length, 0, 'nothing was harvested');
  assert.equal(fs.readFileSync(path.join(outsideDir, 'tidy.json'), 'utf8'), '{}\n', 'nothing was written through the link');
  const status = JSON.parse(fs.readFileSync(path.join(v.vault, '.git', 'mako-vault-memory-status.json'), 'utf8'));
  assert.equal(status.result, 'failed');
});

test('#808: an incoming Git file under Mako/ is refused as a file the sync never carries, with no hand step', async () => {
  const v = makeVault();
  const other = v.clone('other');
  fs.writeFileSync(path.join(other, 'Mako', '.gitignore'), '*.png\n');
  git(other, 'add', '-f', 'Mako/.gitignore');
  git(other, 'commit', '--quiet', '-m', 'ignore');
  git(other, 'push', '--quiet');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /Refused to pull: 1 incoming change\(s\) are files the sync never carries \(Mako\/\.gitignore\)/);
  assert.doesNotMatch(r.err, /git rebase --autostash/);
});

test('#808: a conflicting pull names the checked commit for the hand step, never a plain pull', async () => {
  const v = makeVault();
  const other = v.clone('other');
  fs.writeFileSync(path.join(other, 'Mako', 'Shared', 'README.md'), 'theirs\n');
  git(other, 'commit', '--quiet', '-am', 'theirs');
  git(other, 'push', '--quiet');
  fs.writeFileSync(path.join(v.vault, 'Mako', 'Shared', 'README.md'), 'mine\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 1);
  const m = /run "git rebase --autostash ([0-9a-f]{40})" in the vault \(the commit every guard passed\)/.exec(r.err);
  assert.ok(m, r.err);
  assert.equal(m[1], git(v.bare, 'rev-parse', 'main'));
  assert.doesNotMatch(r.err, /git pull --rebase/);
  // The hand step's own commands, in its order, finish the rebase: "git rebase --continue" refuses
  // until the fixed file is marked with "git add", so the step must name it before --continue.
  const addAt = r.err.indexOf('"git add"');
  const continueAt = r.err.indexOf('"git rebase --continue"');
  assert.ok(addAt !== -1 && continueAt > addAt, r.err);
  const file = path.join(v.vault, 'Mako', 'Shared', 'README.md');
  const id = ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.editor=true'];
  assert.notEqual(spawnSync('git', [...id, 'rebase', '--autostash', m[1]], { cwd: v.vault, encoding: 'utf8' }).status, 0, 'the hand step\'s rebase stops on the conflict');
  fs.writeFileSync(file, 'theirs and mine\n');
  const early = spawnSync('git', [...id, 'rebase', '--continue'], { cwd: v.vault, encoding: 'utf8' });
  assert.notEqual(early.status, 0, 'without "git add", --continue refuses (the step this message lacked)');
  git(v.vault, 'add', 'Mako/Shared/README.md');
  const cont = spawnSync('git', [...id, 'rebase', '--continue'], { cwd: v.vault, encoding: 'utf8' });
  assert.equal(cont.status, 0, cont.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), 'theirs and mine\n');
});

// Issue #913: a failed listing of the tracked files keeps git's reason, so the refusals that read it
// (the sync's two guards and the nightly tidy's report) say why, and the rename guard never counts a failed
// listing as 0 synced files.
test('sync: a tracked-files listing that fails gives git\'s reason, never an empty list', () => {
  const notRepo = tempDir('not-a-repo');
  const failed = vm.trackedFiles(notRepo);
  assert.equal(failed.files, null);
  assert.equal(typeof failed.reason, 'string');
  assert.match(failed.reason, /not a git repository/i);
  const v = makeVault();
  const ok = vm.trackedFiles(v.vault);
  assert.ok(Array.isArray(ok.files) && ok.files.length > 0, JSON.stringify(ok));
  assert.equal(ok.reason, undefined);
  // Each reader of the listing names the reason, and none turns a failure into [] or 0.
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'vault-memory.js'), 'utf8');
  assert.doesNotMatch(src, /(trackedFiles\([^)]*\)|trackedOutside\([^)]*\)|\.files)\s*\|\|/);
  // The reason never falls back to stdout, the file list (D-142: a note's name is private).
  assert.match(src, /reason: firstLine\(r\.stderr\) \}/);
  assert.equal((src.match(/could not be listed \(\$\{(reason|listing\.reason|outsideReason)\}\)/g) || []).length, 3);
});

test('every git command a message or the doc gives quotes @{u}, so PowerShell runs it as written (issue #814)', () => {
  // PowerShell reads a bare @{ as the start of a hash literal, so "git reset --soft @{u}" typed
  // there fails. Each command shown to Blue writes it '@{u}' (or '@{u}..HEAD').
  const root = path.join(__dirname, '..');
  for (const rel of ['scripts/vault-memory.js', 'docs/VAULT-MEMORY.md']) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    const bare = text.split(/\r?\n/).map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => /(^|[^'])@\{u\}/.test(line));
    assert.deepEqual(bare.map(({ n }) => `${rel}:${n}`), [], `${rel} gives @{u} unquoted`);
  }
  // The refusals still name the commands Blue runs.
  const src = fs.readFileSync(path.join(root, 'scripts', 'vault-memory.js'), 'utf8');
  assert.match(src, /git reset --soft '@\{u\}'/);
  assert.match(src, /git log --name-only '@\{u\}\.\.HEAD'/);
});

// ---------------------------------------------------------------- run

(async () => {
  for (const t of pending) {
    try { await t.fn(); process.stdout.write(`  \u2713 ${t.label}\n`); passed++; }
    catch (e) { process.stderr.write(`  \u2717 FAIL: ${t.label}\n    ${e.stack}\n`); failed++; }
  }
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  process.stdout.write(`\nvault-memory: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})();
