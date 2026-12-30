'use strict';
// Run: node app/composer/lane-resume.test.js
//
// S80 (docs/COMPOSER-V1.md "V5"): the folder a cut-off worker is opened again in. Real session record on
// disk, real git worktrees, and pty-start's own resume check (session-resume.js) on what comes out.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createSessionMemoryStore, STOP_REASON } = require('../session-memory');
const { checkResume } = require('../session-resume');
const { laneResumeFolder, TEXT } = require('./lane-resume');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write(`  ✓ ${name}\n`); } catch (e) { failed++; console.error(`  x FAIL: ${name}`); console.error(e); }
}
// The real path: Windows' temp folder can carry a short name, which git spells out.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-resume-')));
const repo = path.join(root, 'shop');
const git = (args, cwd = repo) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
fs.mkdirSync(repo);
git(['init', '-q']);
git(['commit', '-q', '--allow-empty', '-m', 'first']);
const tree = (name) => { const dir = path.join(root, 'agents', name); git(['worktree', 'add', '-q', '-b', name, dir]); return dir; };
const raw = (repoDir) => git(['worktree', 'list', '--porcelain'], repoDir).split(/\r?\n\r?\n/).filter((x) => x.startsWith('worktree '));
const pathOf = (x) => path.normalize(x.split(/\r?\n/)[0].slice(9));
const listed = (repoDir) => raw(repoDir).filter((x) => !/^prunable/m.test(x)).map(pathOf); // as main.js listGitWorktrees
const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const sameFolder = (a, b) => fold(a) === fold(b); // as main.js sameResumeFolder
const SID = (i) => `0f8fad5b-d9cb-469f-a165-${String(i).padStart(12, '0')}`;

let stores = 0;
// Workers started in `where`, then Mako stopped without a word, and the next Mako closed their records.
function stopped(where, o = {}) {
  const dir = path.join(root, `data-${++stores}`);
  fs.mkdirSync(dir);
  let clock = Date.parse('2026-12-30T04:00:00Z');
  const store = createSessionMemoryStore({ userDataDir: dir, now: () => new Date(clock += 1000) });
  where.forEach((worktree, i) => { const r = store.recordStart({ sessionId: SID(i + 1), paneId: `pty${i + 1}`, role: 'builder', cli: 'claude', worktree, ...o }); assert.equal(r.ok, true, r.reason); });
  if (o.ended) store.recordStop(SID(1), o.ended);
  store.closeOpen(STOP_REASON.UNKNOWN);
  const running = new Set();
  const deps = { offer: () => store.resumeOffer(), running: () => running, worktrees: async (r) => listed(r), sameFolder, exists: (p) => fs.existsSync(p) };
  return { store, running, deps, find: (extra = {}, more = {}) => laneResumeFolder({ session_id: SID(1), role: null, repo_dir: repo, ...extra }, { ...deps, ...more }) };
}
const no = async (p, reason, cause) => { assert.ok(TEXT[reason], reason); assert.deepEqual(await p, { ok: false, reason, text: TEXT[reason], ...(cause ? { cause } : {}) }); };

(async () => {
  const a = tree('lane-a');
  const b = tree('lane-b');

  await test('each worker is opened in its own folder, and pty-start\'s own check takes it', async () => {
    const r = stopped([a, b]);
    assert.deepEqual(await r.find(), { ok: true, dir: a });
    assert.deepEqual(await r.find({ session_id: SID(2), role: 'builder' }), { ok: true, dir: b });
    const launch = { ok: true, kind: 'role', role: 'builder', fenced: false };
    const ask = (cwd) => checkResume({ requested: SID(1), launch, cwd, offer: r.store.resumeOffer(), running: r.running, sameFolder });
    assert.deepEqual(ask(a), { ok: true, sessionId: SID(1) });
    assert.equal(ask(b).ok, false, 'and refuses any other folder');
  });
  await test('restarting one leaves the other restartable; one that runs is never opened twice', async () => {
    const r = stopped([a, b]);
    assert.equal(r.store.recordResume({ sessionId: SID(1), paneId: 'pty9' }).ok, true);
    r.running.add(SID(1));
    await no(r.find(), 'lane-resume-running');
    assert.deepEqual(await r.find({ session_id: SID(2) }), { ok: true, dir: b });
  });
  await test('a session that ended, was closed or dismissed, is from an older stop, or was never recorded is refused', async () => {
    const r = stopped([a]);
    r.store.markOffered(SID(1));
    await no(r.find(), 'lane-resume-not-offered');
    await no(stopped([]).find(), 'lane-resume-not-offered');
    for (const ended of [STOP_REASON.EXITED, STOP_REASON.CLOSED]) await no(stopped([a, b], { ended }).find(), 'lane-resume-not-offered');
    const older = stopped([a]);
    assert.equal((await older.find()).ok, true);
    older.store.recordStart({ sessionId: SID(7), paneId: 'pty1', role: 'builder', cli: 'claude', worktree: b });
    older.store.closeOpen(STOP_REASON.UNKNOWN);
    await no(older.find(), 'lane-resume-not-offered');
  });
  await test('never the project\'s shared folder, and never another project\'s', async () => {
    await no(stopped([repo]).find(), 'lane-resume-shared-folder');
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    git(['init', '-q'], other);
    git(['commit', '-q', '--allow-empty', '-m', 'first'], other);
    await no(stopped([a]).find({ repo_dir: other }), 'lane-resume-folder-foreign');
    await no(stopped([root]).find(), 'lane-resume-folder-foreign');
    // The project's folder can itself be a linked worktree.
    await no(stopped([b]).find({ repo_dir: b }), 'lane-resume-shared-folder');
    // Asked from inside a worktree, git still names the shared folder first.
    await no(stopped([repo]).find({ repo_dir: b }), 'lane-resume-shared-folder');
  });
  await test('a folder deleted by hand, and one git no longer lists', async () => {
    const c = tree('lane-c');
    const r = stopped([c]);
    fs.rmSync(c, { recursive: true, force: true });
    assert.ok(raw(repo).some((x) => sameFolder(pathOf(x), c)), 'git still lists it');
    await no(r.find(), 'lane-resume-folder-gone');
    fs.mkdirSync(c);
    await no(r.find(), 'lane-resume-folder-foreign'); // an ordinary folder made again at its place
    const e = tree('lane-e');
    const s = stopped([e]);
    git(['worktree', 'remove', e]);
    fs.mkdirSync(e, { recursive: true });
    await no(s.find(), 'lane-resume-folder-foreign');
  });
  await test('another kind of pane\'s session is not a worker\'s', async () => {
    await no(stopped([a], { role: 'reviewer' }).find(), 'lane-resume-other-pane');
    assert.equal((await stopped([a], { role: 'reviewer' }).find({ role: 'reviewer' })).ok, true);
  });
  await test('what can\'t be read refuses, and nothing throws', async () => {
    const r = stopped([a]);
    const boom = () => { throw new Error('x'); };
    const denied = () => { throw Object.assign(new Error('EACCES: C:\\PRIVATE'), { code: 'EACCES' }); };
    await no(r.find({}, { offer: boom }), 'lane-resume-record-unreadable', 'Error');
    await no(r.find({}, { offer: () => null }), 'lane-resume-record-unreadable');
    await no(r.find({}, { offer: () => ({ ok: false, reason: 'session-memory-invalid' }) }), 'lane-resume-record-unreadable', 'session-memory-invalid');
    await no(r.find({}, { running: boom }), 'lane-resume-panes-unreadable', 'Error');
    await no(r.find({}, { running: () => null }), 'lane-resume-panes-unreadable');
    await no(r.find({}, { worktrees: async () => denied() }), 'lane-resume-git-unreadable', 'EACCES');
    for (const worktrees of [async () => [], async () => null, async () => [repo, undefined]]) await no(r.find({}, { worktrees }), 'lane-resume-git-unreadable');
    await no(r.find({}, { exists: denied }), 'lane-resume-folder-unchecked', 'EACCES');
    await no(r.find({}, { sameFolder: boom }), 'lane-resume-folder-unchecked', 'Error');
    for (const bad of [{ session_id: null }, { session_id: 'x; rm' }]) await no(r.find(bad), 'lane-resume-malformed');
    for (const bad of [{ repo_dir: 'shop' }, { repo_dir: null }]) await no(r.find(bad), 'lane-resume-project-folder');
    await no(stopped([null]).find(), 'lane-resume-malformed');
    await no(laneResumeFolder(null, r.deps), 'lane-resume-malformed');
    await assert.rejects(laneResumeFolder({}, {}), /needs offer/);
  });
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp folder; the OS clears it */ }
  process.stdout.write(`\nlane-resume: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})();
