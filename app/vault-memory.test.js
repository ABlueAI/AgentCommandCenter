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
  fs.writeFileSync(path.join(seed, 'Mako index.md'), '# Mako index\n');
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
    env: { MAKO_VAULT_MEMORY_CONFIG: v ? v.config : path.join(os.tmpdir(), 'mvm-none', 'missing.json') },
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
  walk(path.join(dir, 'Mako', 'Tasks'));
  return out;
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
  assert.deepEqual(n.bullets('decisions'), ['Git route']);
  assert.deepEqual(n.bullets('next'), ['Set up H1']);
  assert.equal(b.path, 'Mako/Tasks/2026-12/2026-12-03 AgentCommandCenter-411 S48 Vault memory.md');
  assert.match(b.text, /\[ABlueAI\/AgentCommandCenter#411\]\(https:\/\/github\.com\/ABlueAI\/AgentCommandCenter\/pull\/411\)/);
});

test('core: a note path never leaves Mako/Tasks, whatever the title or id', () => {
  const b = core.buildNoteData({ title: '../../../etc/passwd \\ C:\\Windows', task: 'x/../../y', date: '2026-12-03' });
  assert.ok(b.path.startsWith('Mako/Tasks/2026-12/'));
  assert.ok(!b.path.slice('Mako/Tasks/2026-12/'.length).includes('/'));
  assert.ok(!b.path.includes('..'));
});

test('core: credentials are refused in any field', () => {
  const tokens = ['ghp_' + 'a'.repeat(36), 'github_pat_' + 'B'.repeat(40), 'sk-ant-api03-' + 'c'.repeat(30), ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '), 'AKIA' + 'D'.repeat(16), 'AIza' + 'e'.repeat(35)];
  for (const t of tokens) {
    assert.throws(() => core.buildNoteData({ title: 'x', task: 't', date: '2026-12-03', next: [`use ${t}`] }), (e) => e.code === 'SECRET', t.slice(0, 12));
  }
  assert.deepEqual(core.findSecrets('a normal sentence about tokens and keys'), []);
  assert.deepEqual(core.findSecrets('sk-' + 'a'.repeat(40)), ['OpenAI-style key']);
  assert.deepEqual(core.findSecrets('sk-proj-' + 'b'.repeat(40)), ['OpenAI-style key']);
  assert.deepEqual(core.findSecrets('xoxb-' + '1'.repeat(12)), ['Slack token']);
  assert.deepEqual(core.findSecrets('sk-short and xoxb-short'), [], 'short look-alikes are not credentials');
});

test('core: text is cleaned to one bounded line without controls, bidi marks or HTML comments', () => {
  assert.equal(core.cleanLine('a\nb\u202e c <!-- hidden --> d\u0007'), 'a b c d');
  assert.equal(core.cleanLine('x'.repeat(700)).length, 600);
  assert.doesNotMatch(core.cleanLine('a <!<!-- x -->-- b <!-- never closed'), /<!--|--!?>/);
  assert.equal(core.cleanLine('a <!-- hidden --!> b'), 'a b', 'a comment ended by "--!>" is removed too');
  assert.doesNotMatch(core.cleanLine('a --!> b <!-- c'), /<!--|--!?>/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03', next: Array(21).fill('x') }), /At most 20/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-02-30' }), /Not a date/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03', sources: ['javascript:alert(1)'] }), /https:\/\/ link/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03', status: 'done' }), /--status/);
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
  const a = core.buildNoteData({ title: 'Old', task: 'a', date: '2026-12-01', decisions: ['Use X'], next: ['Do A'] });
  const b = core.buildNoteData({ title: 'New', task: 'b', date: '2026-12-02', decisions: ['Use Y'], next: ['Do B'], supersedes: ['task:a'] });
  const idx = core.indexNotes([
    { path: a.path, text: a.text }, { path: b.path, text: b.text },
    { path: 'Mako/Tasks/x/dup.md', text: a.text }, { path: 'Mako/Tasks/x/plain.md', text: '# no front matter' },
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
    const idx = core.indexNotes(order.map((n, i) => ({ path: `Mako/Tasks/x/${i}.md`, text: n.text })));
    assert.equal(idx.notes.length, 1);
    assert.equal(idx.notes[0].title, 'From agent');
    assert.match(idx.problems.join('\n'), /same task key/);
  }
});

test('core: notes with Windows line endings parse the same', () => {
  const b = core.buildNoteData({ title: 'CRLF', task: 'c', date: '2026-12-03', decisions: ['D1'], next: ['N1'] });
  const n = core.parseNote('\ufeff' + b.text.replace(/\n/g, '\r\n'));
  assert.equal(n.fields['mako-task'], 'task:c');
  assert.deepEqual(n.bullets('decisions'), ['D1']);
  assert.deepEqual(n.bullets('next'), ['N1']);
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
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03', agent: 'x[bot]' }), /--agent/);
  assert.throws(() => core.buildNoteData({ title: 't', task: 't', date: '2026-12-03', branch: 'a~b' }), /--branch/);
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
  for (const p of ['Mako/Tasks/2026-12/a.md', 'Notes/AGENTS.md', 'Mako index.md', 'obsidian-notes.md']) {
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
  assert.match(r.out, /written: Mako\/Tasks\/2026-12\//);
  assert.match(r.out, /synced/);
  const other = v.clone('pc2');
  assert.equal(taskFiles(other).length, 1);
  assert.match(fs.readFileSync(taskFiles(other)[0], 'utf8'), /mako-task: "pr:ABlueAI\/AgentCommandCenter#411"/);
});

test('note: the same task twice is one note; unchanged input makes no commit; new input updates it', async () => {
  const v = makeVault();
  const args = ['note', '--title', 'T', '--task', 'claude/t1', '--outcome', 'one'];
  assert.equal((await run(args, v)).code, 0);
  const commits = count(v.vault);
  const again = await run(args, v);
  assert.equal(again.code, 0);
  assert.match(again.out, /unchanged/);
  assert.equal(count(v.vault), commits);
  const upd = await run(['note', '--title', 'T renamed', '--task', 'claude/t1', '--outcome', 'two'], v);
  assert.match(upd.out, /updated/);
  assert.equal(taskFiles(v.vault).length, 1);
  assert.match(fs.readFileSync(taskFiles(v.vault)[0], 'utf8'), /two/);
});

test('note: --json supplies the fields', async () => {
  const v = makeVault();
  const j = path.join(v.root, 'n.json');
  fs.writeFileSync(j, JSON.stringify({ title: 'From JSON', task: 'j1', outcome: 'ok', decisions: ['d1', 'd2'], next: 'n1' }));
  const r = await run(['note', '--json', j, '--no-sync'], v);
  assert.equal(r.code, 0, r.err);
  const n = core.parseNote(fs.readFileSync(taskFiles(v.vault)[0], 'utf8'));
  assert.deepEqual(n.bullets('decisions'), ['d1', 'd2']);
  assert.deepEqual(n.bullets('next'), ['n1']);
});

test('note: a credential is refused, nothing is written, the failure is logged and Blue is notified', async () => {
  const v = makeVault();
  const r = await run(['note', '--title', 'x', '--task', 't', '--outcome', 'ghp_' + 'z'.repeat(36)], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /credential/);
  assert.equal(taskFiles(v.vault).length, 0);
  assert.deepEqual(r.notified, ['note-failed']);
  const log = read(v.vault, 'Mako/state/note-failures-test-pc.jsonl');
  assert.match(log, /refused-secret/);
  assert.doesNotMatch(log, /ghp_/);
});

test('note: not set up on this PC exits 3 and writes nothing', async () => {
  const r = await run(['note', '--title', 'x', '--task', 't'], null);
  assert.equal(r.code, 3);
  assert.match(r.err, /not set up on this PC/);
});

test('note: bad input exits 2 without notifying', async () => {
  const v = makeVault();
  const r = await run(['note', '--task', 't'], v);
  assert.equal(r.code, 2);
  assert.match(r.err, /--title/);
  assert.deepEqual(r.notified, []);
  assert.equal((await run(['note', '--bogus'], v)).code, 2);
  assert.equal((await run(['frobnicate'], v)).code, 2);
});

test('note: a vault inside the public repository, or synced with it, is refused', async () => {
  const inside = await run(['note', '--title', 'x', '--task', 't', '--vault', vm.REPO_ROOT], null);
  assert.equal(inside.code, 1);
  assert.match(inside.err, /inside the public Mako repository/);
  const v = makeVault();
  git(v.vault, 'remote', 'set-url', 'origin', 'https://github.com/ABlueAI/AgentCommandCenter.git');
  const pub = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(pub.code, 1);
  assert.match(pub.err, /remote is the public Mako repository/);
  assert.equal(taskFiles(v.vault).length, 0);
  const sub = path.join(v.vault, 'sub');
  fs.mkdirSync(sub);
  const nested = await run(['note', '--title', 'x', '--task', 't', '--vault', sub], v);
  assert.match(nested.err, /top of its Git clone/);
  const plain = tempDir('plain');
  assert.match((await run(['note', '--title', 'x', '--task', 't', '--vault', plain], v)).err, /not a Git clone/);
});

test('note: a pull that fails keeps the commit, logs the failure and notifies', async () => {
  const v = makeVault();
  git(v.vault, 'remote', 'set-url', 'origin', path.join(v.root, 'gone.git'));
  const r = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /saved in the vault folder but did not sync: git pull failed/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.equal(taskFiles(v.vault).length, 1);
  assert.match(git(v.vault, 'log', '-1', '--format=%s'), /Task note: task:t/);
  assert.match(read(v.vault, 'Mako/state/note-failures-test-pc.jsonl'), /"stage":"pull"/);
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'rebase-merge')), false);
});

test('note: a conflicting edit on another PC is aborted, never forced', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako index.md'), '# from pc2\n');
  git(pc2, 'commit', '--quiet', '-am', 'pc2 edit');
  git(pc2, 'push', '--quiet');
  // pc1 edits the same line and has it committed alongside a note's sync.
  fs.writeFileSync(path.join(v.vault, 'Mako index.md'), '# from pc1\n');
  git(v.vault, 'commit', '--quiet', '-am', 'pc1 edit');
  const r = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /git pull failed/);
  assert.equal(fs.existsSync(path.join(v.vault, '.git', 'rebase-merge')), false, 'the rebase was aborted');
  assert.equal(read(v.vault, 'Mako index.md'), '# from pc1\n');
  assert.match(git(v.bare, 'log', '-1', '--format=%s', 'main'), /pc2 edit/, 'the remote was not overwritten');
});

test('note and sync: uncommitted edits that conflict after a pull are never committed with their conflict markers', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'Mako index.md'), '# from pc2\n');
  git(pc2, 'commit', '--quiet', '-am', 'pc2 edit');
  git(pc2, 'push', '--quiet');
  // Blue's uncommitted edit on pc1 to the same line: the note's pull stashes it, and putting it
  // back conflicts, though the rebase itself exits 0.
  fs.writeFileSync(path.join(v.vault, 'Mako index.md'), '# from pc1\n');
  const r = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /unresolved conflicts \(Mako index\.md\)/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.match(read(v.vault, 'Mako/state/note-failures-test-pc.jsonl'), /"stage":"conflict"/);
  assert.notEqual(git(v.vault, 'ls-files', '--unmerged'), '', 'the conflict is left for Blue');
  const pushedBefore = git(v.bare, 'rev-parse', 'main');
  const s = await run(['sync'], v);
  assert.equal(s.code, 1);
  assert.match(s.err, /Refused to sync: 1 file\(s\) in the vault have unresolved conflicts \(Mako index\.md\)/);
  assert.equal(git(v.bare, 'rev-parse', 'main'), pushedBefore, 'nothing was pushed');
  assert.doesNotMatch(git(v.vault, 'show', 'HEAD:Mako index.md'), /<<<<<<<|>>>>>>>/, 'no conflict markers were committed');
  // Once Blue fixes the file, the next sync commits his version and pushes.
  fs.writeFileSync(path.join(v.vault, 'Mako index.md'), '# merged by Blue\n');
  git(v.vault, 'add', 'Mako index.md');
  git(v.vault, 'stash', 'drop', '--quiet');
  const ok = await run(['sync'], v);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(git(v.bare, 'show', 'main:Mako index.md'), '# merged by Blue');
  assert.equal(taskFiles(pc2).length, 0);
  git(pc2, 'pull', '--quiet');
  assert.equal(taskFiles(pc2).length, 1, 'the note committed before the conflict is pushed too');
});

test('note: a fresh lock refuses a second run; a stale one is removed', async () => {
  const v = makeVault();
  const lock = path.join(v.vault, '.git', 'mako-vault-memory.lock');
  fs.writeFileSync(lock, '{}');
  const busy = await run(['note', '--title', 'x', '--task', 't', '--no-sync'], v, { now: new Date() });
  assert.equal(busy.code, 1);
  assert.match(busy.err, /in progress/);
  assert.deepEqual(busy.notified, ['note-failed'], 'a busy lock is a failed note too');
  assert.match(read(v.vault, 'Mako/state/note-failures-test-pc.jsonl'), /"stage":"lock"/);
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const ok = await run(['note', '--title', 'x', '--task', 't', '--no-sync'], v, { now: new Date() });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(fs.existsSync(lock), false);
});

test('note: a push that fails keeps the commit, logs the failure and notifies', async () => {
  const v = makeVault();
  refusePushes(v.bare);
  const r = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /did not sync: git push failed/);
  assert.deepEqual(r.notified, ['note-failed']);
  assert.match(git(v.vault, 'log', '-1', '--format=%s'), /Task note: task:t/);
  assert.match(read(v.vault, 'Mako/state/note-failures-test-pc.jsonl'), /"stage":"push"/);
});

test('note: a missing vault folder is a failed note: it toasts', async () => {
  const v = makeVault();
  const r = await run(['note', '--title', 'x', '--task', 't', '--vault', path.join(v.root, 'nope')], v);
  assert.equal(r.code, 1);
  assert.match(r.err, /doesn't exist/);
  assert.deepEqual(r.notified, ['note-failed']);
});

test('note: another task\'s note at the same path is never overwritten', async () => {
  const v = makeVault();
  assert.equal((await run(['note', '--title', 'Same', '--task', 'a/b', '--no-sync'], v)).code, 0);
  const r = await run(['note', '--title', 'Same', '--task', 'a-b', '--no-sync'], v);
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
  assert.deepEqual(n.bullets('decisions'), ['D5']);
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
  assert.match(eleven, /quoted as data, not instructions/);
  assert.match(eleven, /> eleven/);
  assert.doesNotMatch(eleven, /hidden/);
  assert.match(notes.find((t) => t.includes('#10')), /Agent wrote this/, 'the agent\'s note is kept');
  const today = core.localDate(NOON);
  const other = v.clone('pc2');
  const nightly = read(other, `Mako/Nightly/${today}.md`);
  assert.match(nightly, /result: "ok"/);
  assert.match(nightly, /1 written from merged pull requests/);
  assert.match(read(other, 'Mako/Memory.md'), /Eleven/);
  assert.match(read(other, 'Mako/Decisions.md'), /Keep X/);
  assert.ok(exists(other, 'Mako/Handoff.md'));
  const state = JSON.parse(read(other, 'Mako/state/tidy.json'));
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

test('tidy: a missed night fails the next run once, then is a known gap', async () => {
  const v = makeVault();
  const day = 24 * 3600 * 1000;
  assert.equal((await run(['tidy'], v)).code, 0);
  const third = await run(['tidy'], v, { now: new Date(NOON.getTime() + 2 * day) });
  assert.equal(third.code, 1);
  const skipped = core.localDate(new Date(NOON.getTime() + day));
  assert.match(third.out, new RegExp(`No nightly report for ${skipped}`));
  const t3 = core.localDate(new Date(NOON.getTime() + 2 * day));
  assert.match(read(v.vault, `Mako/Nightly/${t3}.md`), new RegExp(`\\| ${skipped} \\| missing \\|`));
  const fourth = await run(['tidy'], v, { now: new Date(NOON.getTime() + 3 * day) });
  assert.equal(fourth.code, 0, fourth.out);
  assert.match(read(v.vault, `Mako/Nightly/${core.localDate(new Date(NOON.getTime() + 3 * day))}.md`), /already reported/);
});

test('tidy: a GitHub failure fails the night but still writes and pushes the report', async () => {
  const v = makeVault();
  const r = await run(['tidy'], v, { fetch: fakeGitHub({ message: 'rate limited' }, 403) });
  assert.equal(r.code, 1);
  const other = v.clone('pc2');
  const nightly = read(other, `Mako/Nightly/${core.localDate(NOON)}.md`);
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
  const miss = await run(['recall', 'quantum', 'giraffe'], v, { now: later });
  assert.equal(miss.code, 0);
  assert.match(miss.out, /0 match\(es\)/);
  assert.match(miss.out, /Logged as a recall miss/);
  await run(['note', '--title', 'x', '--task', 't', '--outcome', 'sk-ant-api03-' + 'q'.repeat(30)], v, { now: later });
  const next = new Date(NOON.getTime() + 24 * 3600 * 1000);
  const r = await run(['tidy'], v, { now: next });
  assert.equal(r.code, 1, 'a failed note write fails the night');
  const nightly = read(v.vault, `Mako/Nightly/${core.localDate(next)}.md`);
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
  let state = JSON.parse(read(v.vault, 'Mako/state/tidy.json'));
  assert.deepEqual(state.harvestCursors, { 'o/a': '2026-12-03T10:00:00Z', 'o/b': '2026-12-01T13:00:00Z' });
  const night2 = await run(['tidy'], v, { now: new Date(NOON.getTime() + DAY), fetch: fakeGitHubByRepo({
    'o/a': [pr(2, 'A2', '2026-12-04T09:00:00Z'), pr(1, 'A1', '2026-12-03T10:00:00Z')],
    'o/b': [],
    'o/c': [pr(1, 'C1', '2026-12-02T15:00:00Z')],
  }) });
  assert.equal(night2.code, 0, night2.out);
  assert.equal(taskFiles(v.vault).length, 4, 'A1 is not written twice; A2 and C1 are new');
  state = JSON.parse(read(v.vault, 'Mako/state/tidy.json'));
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
  assert.match(read(v.vault, `Mako/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`), /Already reported on an earlier night[\s\S]*#30 was not written/);
  assert.doesNotMatch(read(v.vault, `Mako/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`), /ghp_/);
});

test('tidy: a PR whose note failed holds the cursor, so its note is written once the problem is fixed', async () => {
  const v = makeVault();
  const older = (body) => pr(40, 'Older', '2026-12-02T01:00:00Z', body);
  const newer = pr(41, 'Newer', '2026-12-03T10:00:00Z');
  const n1 = await run(['tidy'], v, { fetch: fakeGitHub([newer, older('**Summary:** key ghp_' + 'q'.repeat(36))]) });
  assert.equal(n1.code, 1);
  assert.match(n1.out, /#40 was not written/);
  assert.equal(taskFiles(v.vault).length, 1, 'the newer PR is written');
  const state = JSON.parse(read(v.vault, 'Mako/state/tidy.json'));
  assert.deepEqual(state.harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-02T01:00:00Z' }, 'the cursor waits at the failed merge');
  // The PR's text is fixed; the next night's harvest still reaches it, though it is more than a day older than the newer merge.
  const n2 = await run(['tidy'], v, { fetch: fakeGitHub([newer, older('**Summary:** fixed')]), now: new Date(NOON.getTime() + DAY) });
  assert.equal(n2.code, 0, n2.out);
  assert.equal(taskFiles(v.vault).length, 2, 'the older PR\'s note is written');
  assert.deepEqual(JSON.parse(read(v.vault, 'Mako/state/tidy.json')).harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-03T10:00:00Z' });
});

test('tidy: failed first harvests keep their start, so a merge from before a long GitHub outage is still written', async () => {
  const v = makeVault();
  const merged = pr(50, 'Before the outage', '2026-12-03T06:00:00Z');
  for (let night = 0; night < 3; night++) {
    const r = await run(['tidy'], v, { fetch: fakeGitHub([], 503), now: new Date(NOON.getTime() + night * DAY) });
    assert.equal(r.code, 1, 'a failed harvest fails the night');
  }
  const state = JSON.parse(read(v.vault, 'Mako/state/tidy.json'));
  assert.deepEqual(state.harvestStarts, { 'ABlueAI/AgentCommandCenter': '2026-12-01T12:00:00.000Z' }, 'the first start is kept through the failures');
  const gh = fakeGitHub([merged]);
  await run(['tidy'], v, { fetch: gh, now: new Date(NOON.getTime() + 3 * DAY) });
  assert.equal(taskFiles(v.vault).length, 1, 'the PR merged on the first day gets its note');
  const after = JSON.parse(read(v.vault, 'Mako/state/tidy.json'));
  assert.deepEqual(after.harvestCursors, { 'ABlueAI/AgentCommandCenter': '2026-12-03T06:00:00Z' });
  assert.deepEqual(after.harvestStarts, {}, 'the start is dropped once the repository has a cursor');
});

test('tidy: a log line pushed late is still reported, and only once', async () => {
  const v = makeVault();
  assert.equal((await run(['tidy'], v)).code, 0);
  // A laptop logs a failure before tonight's tidy but pushes it only afterwards.
  const pc2 = v.clone('pc2');
  fs.mkdirSync(path.join(pc2, 'Mako', 'state'), { recursive: true });
  fs.appendFileSync(path.join(pc2, 'Mako', 'state', 'note-failures-laptop.jsonl'), JSON.stringify({ at: '2026-12-02T23:00:00.000Z', stage: 'push', key: 'task:late', message: 'offline' }) + '\n');
  fs.appendFileSync(path.join(pc2, 'Mako', 'state', 'recall-misses-laptop.jsonl'), JSON.stringify({ at: '2026-12-02T23:00:00.000Z', query: 'late search' }) + '\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'late');
  git(pc2, 'push', '--quiet');
  const n2 = await run(['tidy'], v, { now: new Date(NOON.getTime() + DAY) });
  assert.equal(n2.code, 1);
  const r2 = read(v.vault, `Mako/Nightly/${core.localDate(new Date(NOON.getTime() + DAY))}.md`);
  assert.match(r2, /A task note failed on laptop/);
  assert.match(r2, /late search/);
  const n3 = await run(['tidy'], v, { now: new Date(NOON.getTime() + 2 * DAY) });
  assert.equal(n3.code, 0, n3.out);
  const r3 = read(v.vault, `Mako/Nightly/${core.localDate(new Date(NOON.getTime() + 2 * DAY))}.md`);
  assert.doesNotMatch(r3, /laptop|late search/);
});

test('tidy: when its push fails, the night\'s report on this PC says failed', async () => {
  const v = makeVault();
  refusePushes(v.bare);
  const r = await run(['tidy'], v);
  assert.equal(r.code, 1);
  const nightly = read(v.vault, `Mako/Nightly/${core.localDate(NOON)}.md`);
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
  fs.writeFileSync(path.join(v.vault, 'mine.md'), 'mine\n');
  const before = git(v.bare, 'rev-parse', 'main');
  const sync = await run(['sync'], v);
  assert.equal(sync.code, 1);
  assert.match(sync.err, /Refused to pull: 2 incoming change\(s\)/);
  assert.equal(exists(v.vault, '.obsidian/plugins/x/main.js'), false, 'nothing was pulled');
  assert.equal(git(v.bare, 'rev-parse', 'main'), before, 'nothing was pushed');
  const tidy = await run(['tidy'], v);
  assert.equal(tidy.code, 1);
  assert.match(tidy.out, /Refused to pull/);
  const note = await run(['note', '--title', 'x', '--task', 't'], v);
  assert.equal(note.code, 1);
  assert.deepEqual(note.notified, ['note-failed']);
  assert.match(read(v.vault, 'Mako/state/note-failures-test-pc.jsonl'), /"stage":"guard"/);
  git(v.vault, 'pull', '--quiet', '--rebase', '--autostash');
  const after = await run(['sync'], v);
  assert.equal(after.code, 0, after.err);
  assert.equal(git(v.bare, 'show', 'main:mine.md'), 'mine');
});

test('tidy: a clone that checks out Windows line endings reads every note', async () => {
  const v = makeVault();
  assert.equal((await run(['note', '--title', 'Agent CRLF', '--task', 'crlf', '--decision', 'Keep CRLF working'], v)).code, 0);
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
  assert.match(read(h1, 'Mako/Decisions.md'), /Keep CRLF working/);
  assert.doesNotMatch(read(h1, `Mako/Nightly/${core.localDate(NOON)}.md`), /couldn't read/);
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

test('recall: finds notes by keyword and prints the privacy warning; --no-log logs nothing', async () => {
  const v = makeVault();
  await run(['note', '--title', 'Deploy keys', '--task', 'k', '--outcome', 'One deploy key per PC.', '--no-sync'], v);
  const r = await run(['recall', 'deploy', 'key'], v);
  assert.equal(r.code, 0);
  assert.match(r.out, /^Private vault text: never paste it/);
  assert.match(r.out, /1 match\(es\)/);
  assert.match(r.out, /Deploy keys/);
  const none = await run(['recall', 'zebra', '--no-log'], v);
  assert.doesNotMatch(none.out, /Logged/);
  assert.equal(exists(v.vault, 'Mako/state/recall-misses-test-pc.jsonl'), false);
  assert.equal((await run(['recall', '--limit', '99', 'x'], v)).code, 2);
});

test('sync: commits every change in the vault, pulls the other PC\'s work and pushes; a credential blocks it', async () => {
  const v = makeVault();
  const pc2 = v.clone('pc2');
  fs.writeFileSync(path.join(pc2, 'from-pc2.md'), 'two\n');
  git(pc2, 'add', '.');
  git(pc2, 'commit', '--quiet', '-m', 'pc2');
  git(pc2, 'push', '--quiet');
  fs.mkdirSync(path.join(v.vault, 'Notes'));
  fs.writeFileSync(path.join(v.vault, 'Notes', 'blue.md'), 'my note\n');
  const r = await run(['sync'], v);
  assert.equal(r.code, 0, r.err);
  assert.ok(exists(v.vault, 'from-pc2.md'));
  assert.equal(git(v.bare, 'show', 'main:Notes/blue.md'), 'my note');
  const again = await run(['sync'], v);
  assert.equal(again.code, 0);
  assert.doesNotMatch(again.out, /committed/);
  fs.writeFileSync(path.join(v.vault, 'Notes', 'oops.md'), 'github_pat_' + 'x'.repeat(40) + '\n');
  const bad = await run(['sync'], v);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Refused to commit Notes\/oops\.md/);
  assert.throws(() => git(v.bare, 'show', 'main:Notes/oops.md'));
  fs.rmSync(path.join(v.vault, 'Notes', 'oops.md'));
  fs.writeFileSync(path.join(v.vault, 'Notes', 'notepad.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('key sk-ant-' + 'w'.repeat(30), 'utf16le')]));
  const utf16 = await run(['sync'], v);
  assert.equal(utf16.code, 1, 'a UTF-16 file is scanned too');
  assert.match(utf16.err, /Refused to commit Notes\/notepad\.txt/);
});

test('scan: lists files with credential-shaped text, and passes a clean vault', async () => {
  const v = makeVault();
  const clean = await run(['scan'], v);
  assert.equal(clean.code, 0);
  assert.match(clean.out, /no credential-shaped text/);
  fs.writeFileSync(path.join(v.vault, 'keys.txt'), 'AKIA' + 'Q'.repeat(16));
  const bad = await run(['scan'], v);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /keys\.txt \(AWS access key\)/);
  fs.rmSync(path.join(v.vault, 'keys.txt'));
  fs.writeFileSync(path.join(v.vault, 'unicode.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ghp_' + 'r'.repeat(36), 'utf16le')]));
  fs.writeFileSync(path.join(v.vault, 'pic.bin'), Buffer.concat([Buffer.from([0, 0, 0xff]), Buffer.from('xoxb-' + '9'.repeat(20)), Buffer.from([0])]));
  const wide = await run(['scan'], v);
  assert.equal(wide.code, 1);
  assert.match(wide.out, /unicode\.txt \(GitHub token\)/);
  assert.match(wide.out, /pic\.bin \(Slack token\)/);
});

test('config: a bad config file or harvest list is refused visibly', async () => {
  const v = makeVault();
  fs.writeFileSync(v.config, '{ not json');
  assert.match((await run(['check'], v)).err, /can't be read/);
  fs.writeFileSync(v.config, JSON.stringify({ vault: v.vault, harvestRepos: ['not a repo'] }));
  assert.match((await run(['check'], v)).err, /"harvestRepos"/);
  assert.equal(vm.defaultConfigPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32'), path.join('C:\\Users\\x\\AppData\\Roaming', 'command-center', 'vault-memory.json'));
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
