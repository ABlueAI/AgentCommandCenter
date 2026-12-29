'use strict';

// S80 part 2c (e), first piece: freshBase (lane-base.js) finds the remote's default branch, fetches
// it, and names the exact commit a Composer lane's worktree starts from. A fake git records every
// call, so a refusal that still makes a worktree, or a base read from a stale local branch, fails here.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { freshBase, REASON } = require('./lane-base');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

function fakeGit(answers) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    const key = args[0];
    const a = answers[key];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(args) : a;
  };
  return { run, calls };
}
const LS = `ref: refs/heads/main\tHEAD\n${OLD}\tHEAD\n`;

(async () => {
  await test('the default branch is read from the remote, fetched, and its fetched commit is the base', async () => {
    const g = fakeGit({ 'ls-remote': LS, fetch: '', 'rev-parse': `${SHA}\n` });
    const r = await freshBase(g.run);
    assert.deepEqual(r, { ok: true, branch: 'main', commit: SHA });
    assert.deepEqual(g.calls[0], ['ls-remote', '--symref', 'origin', 'HEAD']);
    assert.deepEqual(g.calls[1], ['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    assert.deepEqual(g.calls[2], ['rev-parse', '--verify', '--end-of-options', 'refs/remotes/origin/main^{commit}']);
    assert.equal(g.calls.length, 3);
  });

  await test('another default branch name is used as the remote names it', async () => {
    const g = fakeGit({ 'ls-remote': 'ref: refs/heads/release/1.1\tHEAD\n', fetch: '', 'rev-parse': SHA });
    const r = await freshBase(g.run);
    assert.deepEqual(r, { ok: true, branch: 'release/1.1', commit: SHA });
    assert.equal(g.calls[1][3], '+refs/heads/release/1.1:refs/remotes/origin/release/1.1');
  });

  await test('a remote that can not be reached refuses, and nothing is fetched', async () => {
    const g = fakeGit({ 'ls-remote': Object.assign(new Error('Could not resolve host'), { stderrExcerpt: 'fatal: unable to access' }) });
    const r = await freshBase(g.run);
    assert.equal(r.ok, false);
    assert.equal(r.reason, REASON.REMOTE_UNREADABLE);
    assert.match(r.detail, /unable to access/);
    assert.equal(g.calls.length, 1);
  });

  await test('a remote with no default branch named refuses (no guess at "main")', async () => {
    for (const out of ['', `${OLD}\tHEAD\n`, 'ref: refs/tags/v1\tHEAD\n']) {
      const g = fakeGit({ 'ls-remote': out });
      const r = await freshBase(g.run);
      assert.deepEqual(r, { ok: false, reason: REASON.NO_DEFAULT_BRANCH, detail: 'the remote names no default branch' });
      assert.equal(g.calls.length, 1);
    }
  });

  await test('a branch name git could read as an option, or one with odd characters, is refused', async () => {
    for (const name of ['-x', 'a..b', 'a b', 'a\u0007b', 'a:b', 'x'.repeat(201), 'a/', '/a', 'a.lock', 'a@{1}']) {
      const g = fakeGit({ 'ls-remote': `ref: refs/heads/${name}\tHEAD\n` });
      const r = await freshBase(g.run);
      assert.equal(r.ok, false, name);
      assert.equal(r.reason, REASON.NO_DEFAULT_BRANCH, name);
      assert.equal(g.calls.length, 1, name);
    }
  });

  await test('a failed fetch refuses: the lane never starts from a stale copy', async () => {
    const g = fakeGit({ 'ls-remote': LS, fetch: Object.assign(new Error('fetch failed'), { stderrExcerpt: 'fatal: could not read from remote' }) });
    const r = await freshBase(g.run);
    assert.equal(r.ok, false);
    assert.equal(r.reason, REASON.FETCH_FAILED);
    assert.match(r.detail, /could not read from remote/);
    assert.equal(g.calls.length, 2, 'no rev-parse after a failed fetch');
  });

  await test('a fetched ref that does not read as one commit id refuses', async () => {
    for (const out of ['', 'not-a-sha', `${SHA}\n${SHA}\n`, '-' + 'a'.repeat(39)]) {
      const g = fakeGit({ 'ls-remote': LS, fetch: '', 'rev-parse': out });
      const r = await freshBase(g.run);
      assert.equal(r.ok, false, JSON.stringify(out));
      assert.equal(r.reason, REASON.BASE_UNREADABLE);
    }
    const thrown = fakeGit({ 'ls-remote': LS, fetch: '', 'rev-parse': new Error('unknown revision') });
    assert.equal((await freshBase(thrown.run)).reason, REASON.BASE_UNREADABLE);
  });

  await test('a SHA-256 repository commit id is accepted', async () => {
    const sha256 = 'c'.repeat(64);
    const g = fakeGit({ 'ls-remote': LS, fetch: '', 'rev-parse': sha256 });
    assert.deepEqual(await freshBase(g.run), { ok: true, branch: 'main', commit: sha256 });
  });

  await test('a runner that is not a function is a refusal, not a throw', async () => {
    const r = await freshBase(null);
    assert.equal(r.ok, false);
    assert.equal(r.reason, REASON.REMOTE_UNREADABLE);
  });

  // The wiring in main.js: makeLaneWorktree asks for the fresh base before any worktree is made,
  // refuses with its reason, and passes the commit to makeAgentWorktree, which hands it to
  // new-agent.ps1 as -Base only in that well-formed shape.
  await test('main.js: the lane worktree is made from the fresh base, and only from it', async () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const from = main.indexOf('async function makeLaneWorktree(repoDir, fields) {');
    const fn = main.slice(from, main.indexOf('\n}\n', from));
    assert.ok(from >= 0);
    assert.ok(fn.indexOf('freshLaneBase(') > fn.indexOf('launcherAuthorizer.authorize(') && fn.indexOf('freshLaneBase(') < fn.indexOf('makeAgentWorktree('),
      'the base is fetched after the root check and before the worktree');
    assert.match(fn, /if \(!fresh\.ok\) \{/);
    assert.match(fn, /base: fresh\.commit/);
    const agent = main.slice(main.indexOf('async function makeAgentWorktree('), main.indexOf('\n}\n', main.indexOf('async function makeAgentWorktree(')));
    assert.match(agent, /\{ name, taskText, provider, base \}/);
    assert.match(agent, /if \(base !== undefined && !isCommitId\(base\)\) return refuse\('worktree-base-invalid'\);/);
    assert.match(agent, /\.\.\.\(base !== undefined \? \['-Base', base\] : \[\]\)/);
    assert.match(main, /const \{ freshBase: freshLaneBase, isCommitId \} = require\('\.\/composer\/lane-base'\);/);
  });

  console.log(`lane-base: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
