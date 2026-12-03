'use strict';
// Tests for scripts/vault-memory.js and scripts/lib/vault-memory-core.js (S48, docs/VAULT-MEMORY.md).
// Every vault is a temporary Git clone of a temporary bare repository standing in for Blue's
// private vault repository, so commit, pull and push run for real. GitHub is a fake fetch: no
// network, no token. Run: node scripts/vault-memory.test.js (Pester runs it through
// scripts/vault-memory-node.Tests.ps1).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('./lib/vault-memory-core');
const vm = require('./vault-memory');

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

function pr(number, title, mergedAt, body = '') {
  return { number, title, merged_at: mergedAt, updated_at: mergedAt, body, user: { login: 'ABlueAgent' }, head: { ref: `claude/test-${number}` } };
}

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
});

test('core: text is cleaned to one bounded line without controls, bidi marks or HTML comments', () => {
  assert.equal(core.cleanLine('a\nb\u202e c <!-- hidden --> d\u0007'), 'a b c d');
  assert.equal(core.cleanLine('x'.repeat(700)).length, 600);
  assert.doesNotMatch(core.cleanLine('a <!<!-- x -->-- b <!-- never closed'), /<!--|-->/);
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

test('note: a push that fails keeps the commit, logs the failure and notifies', async () => {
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

test('note: a fresh lock refuses a second run; a stale one is removed', async () => {
  const v = makeVault();
  const lock = path.join(v.vault, '.git', 'mako-vault-memory.lock');
  fs.writeFileSync(lock, '{}');
  const busy = await run(['note', '--title', 'x', '--task', 't', '--no-sync'], v, { now: new Date() });
  assert.equal(busy.code, 1);
  assert.match(busy.err, /in progress/);
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const ok = await run(['note', '--title', 'x', '--task', 't', '--no-sync'], v, { now: new Date() });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(fs.existsSync(lock), false);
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
  assert.equal(state.harvestCursor, '2026-12-03T02:00:00Z');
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
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
})();
