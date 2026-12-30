'use strict';
// Run: node app/agent-prs-fallback.test.js
// Fix four, item 3: an agent reaches "Finished" with no gh sign-in. A real git repository with an
// origin and GitHub-style merge commits ("Merge pull request #N from <owner>/<branch>"): the merged
// worktree is Finished, a fresh worktree with no commits of its own never is, an unmerged one stays
// live, and a fork's merge is left out. GitHub's public API reader: titles and "ready for review",
// one request a page, at most 4 per repository per 15 minutes, a failure cached too, and the plain line the list
// shows when something can't be read. Also pins main.js's and app.js's wiring.

const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');
const F = require('./agent-prs-fallback');
const AL = require('./renderer/agent-list');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-agent-prs-'));
const ENV = Object.assign({}, process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid', GIT_CONFIG_NOSYSTEM: '1' });
const sh = (args, cwd) => childProcess.execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// As main.js runHelper reports it: the exit code as `code`, stderr as `stderrExcerpt`.
const git = async (args, cwd) => {
  try { return sh(args, cwd); } catch (e) { throw Object.assign(e, { code: e.status, stderrExcerpt: String(e.stderr || '') }); }
};

(async () => {
  process.stdout.write('agent-prs-fallback: Finished from git alone\n');
  const origin = path.join(TMP, 'origin.git');
  const repo = path.join(TMP, 'AgentCommandCenter');
  sh(['init', '-q', '--bare', '-b', 'main', origin], TMP);
  sh(['clone', '-q', origin, repo], TMP);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  sh(['add', '.'], repo); sh(['commit', '-qm', 'first'], repo); sh(['push', '-q', 'origin', 'main'], repo);
  // Two agents' worktrees, each with a commit of its own.
  const done = path.join(TMP, 'AgentCommandCenter-done');
  const open = path.join(TMP, 'AgentCommandCenter-open');
  const fresh = path.join(TMP, 'AgentCommandCenter-fresh');
  sh(['worktree', 'add', '-q', '-b', 'claude/done-task', done, 'main'], repo);
  fs.writeFileSync(path.join(done, 'b.txt'), 'b\n'); sh(['add', '.'], done); sh(['commit', '-qm', 'done work'], done);
  sh(['worktree', 'add', '-q', '-b', 'claude/open-task', open, 'main'], repo);
  fs.writeFileSync(path.join(open, 'c.txt'), 'c\n'); sh(['add', '.'], open); sh(['commit', '-qm', 'open work'], open);
  const doneHead = sh(['rev-parse', 'HEAD'], done);
  // A fork's branch, merged too, at the same commit as a branch of ours would be.
  sh(['branch', 'fork-branch', 'claude/open-task'], repo);
  // GitHub merges PR #12 (ours) and PR #13 (from a fork) with merge commits, as on the test repository.
  sh(['merge', '-q', '--no-ff', '-m', 'Merge pull request #12 from ABlueAI/claude/done-task', '-m', 'S12: the done task', 'claude/done-task'], repo);
  sh(['merge', '-q', '--no-ff', '-m', 'Merge pull request #13 from someone-else/claude/open-task', 'fork-branch'], repo);
  sh(['push', '-q', 'origin', 'main'], repo);
  sh(['fetch', '-q', 'origin'], repo);
  sh(['worktree', 'add', '-q', '-b', 'claude/fresh-task', fresh, 'origin/main'], repo);

  const res = await F.readMergedFromGit(git, repo, 'ABlueAI');
  assert(res.ok === true && /origin\/(HEAD|main)$/.test(res.ref), `the merge log is read from the fetched default branch (${res.ref})`);
  eq(res.prs.find((p) => p.number === 12).title, 'S12: the done task', 'the PR title comes from the merge commit\'s body, as GitHub writes it');
  eq(res.prs.map((p) => [p.number, p.headRefName, p.headRefOid === doneHead, p.state, p.isCrossRepository]),
    [[13, 'claude/open-task', false, 'MERGED', true], [12, 'claude/done-task', true, 'MERGED', false]], 'each merge commit gives its PR number, branch and head; the fork is marked cross-repository');

  const kept = res.prs.filter((p) => !p.isCrossRepository);
  const wt = (dir, branch) => ({ path: dir, branch, head: sh(['rev-parse', 'HEAD'], dir) });
  const model = AL.buildModel([wt(done, 'claude/done-task'), wt(open, 'claude/open-task'), wt(fresh, 'claude/fresh-task')], { prs: kept, panes: [], now: new Date() });
  eq(model.groups.finished.map((it) => [path.basename(it.wt.path), it.prNumber]), [['AgentCommandCenter-done', 12]], 'the merged worktree is Finished, as PR #12, with no gh');
  eq(model.live.map((it) => path.basename(it.wt.path)).sort(), ['AgentCommandCenter-fresh', 'AgentCommandCenter-open'], 'the fresh worktree (no commits of its own) and the one only a fork merged stay live');

  // A fast-forwarded head on the first-parent line is never a PR head.
  const ff = F.parseMergeLog([`${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fMerge pull request #5 from ABlueAI/x\x1f\0`, `${'c'.repeat(40)}\x1f${'d'.repeat(40)}\x1fplain\x1f\0`].join('\n'), 'ABlueAI');
  eq(ff.prs.length, 0, 'a merge whose second parent is on main\'s own line is left out');
  eq(F.parseMergeLog(`${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fMerge pull request #5 from ABlueAI/x y\x1f`, 'ABlueAI').prs.length, 0, 'a subject that is not GitHub\'s exact form is left out');

  const bare = path.join(TMP, 'no-origin');
  sh(['init', '-q', '-b', 'main', bare], TMP);
  const none = await F.readMergedFromGit(git, bare, 'ABlueAI');
  eq([none.ok, none.error], [false, 'no-default-branch'], 'a repository with no fetched default branch says so');

  process.stdout.write('agent-prs-fallback: GitHub\'s public API, one request a page, at most 4 per 15 minutes\n');
  eq(F.githubRepoOf('https://github.com/ABlueAI/AgentCommandCenter'), { owner: 'ABlueAI', name: 'AgentCommandCenter' }, 'the origin names the repository');
  eq([F.githubRepoOf('https://gitlab.com/a/b'), F.githubRepoOf('https://github.com/a/..')], [null, null], 'anything else is not read');
  let t = 0;
  const calls = [];
  let answer = 'ok';
  const fakeFetch = async (url, opts) => {
    calls.push({ url, auth: !!(opts && opts.headers && opts.headers.Authorization) });
    if (answer === 'limit') return { ok: false, status: 403, headers: { get: (k) => (k === 'x-ratelimit-remaining' ? '0' : null) }, text: async () => '' };
    const open = /state=open/.test(url);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => (open
      ? [{ number: 20, title: 'S20: ready one', state: 'open', draft: false, head: { ref: 'claude/open-task', sha: 'e'.repeat(40), repo: { full_name: 'ABlueAI/AgentCommandCenter' } } }]
      : [{ number: 12, title: 'S12: the done task', state: 'closed', merged_at: '2026-12-22T10:00:00Z', draft: false, head: { ref: 'claude/done-task', sha: doneHead, repo: { full_name: 'ABlueAI/AgentCommandCenter' } } }]) };
  };
  const reader = F.createPublicPrReader({ fetch: fakeFetch, now: () => t });
  const a = await reader.read('ABlueAI', 'AgentCommandCenter');
  assert(a.ok === true && calls.length === 2 && calls.every((c) => !c.auth && c.url.startsWith('https://api.github.com/repos/ABlueAI/AgentCommandCenter/pulls?')), 'two requests, no Authorization header, to this repository only');
  t += 5 * 60 * 1000;
  await reader.read('ABlueAI', 'AgentCommandCenter');
  eq(calls.length, 2, 'asked again 5 minutes later (main\'s cache life), it answers from its cache');
  t += 11 * 60 * 1000;
  answer = 'limit';
  const b = await reader.read('ABlueAI', 'AgentCommandCenter');
  eq([b.ok, b.error, calls.length], [false, 'rate-limited', 3], 'after 15 minutes it asks again; a used-up hourly limit is named, and the second request is not sent');
  t += 60 * 1000;
  await reader.read('ABlueAI', 'AgentCommandCenter');
  eq(calls.length, 3, 'a failure is cached too: no retry in a loop');
  const both = F.combine(kept, a.list);
  eq(both.map((p) => [p.number, p.title, p.state]), [[20, 'S20: ready one', 'OPEN'], [12, 'S12: the done task', 'MERGED']], 'git and the API combine; the API\'s title wins');
  const m2 = AL.buildModel([wt(done, 'claude/done-task'), wt(open, 'claude/open-task')], { prs: both, panes: [], now: new Date() });
  eq(m2.groups.finished.map((it) => it.label.text), ['S12: the done task'], 'the Finished row carries the PR\'s title, not its branch');
  eq(m2.live.map((it) => [it.status, it.reason, it.prNumber]), [['needs', 'ready-for-review', 20]], 'an open, non-draft PR is "ready for review"');

  process.stdout.write('agent-prs-fallback: the label that says a PR waits on Blue (S81)\n');
  {
    const names = (...n) => n.map((name) => ({ name }));
    eq([F.blueLabel(names('sensitive', 'needs-blue')), F.blueLabel(names('Hold')), F.blueLabel(names('hold', 'needs-blue'))], ['needs-blue', 'hold', 'needs-blue'], 'needs-blue and hold count, in any case; an open question comes first');
    eq([F.blueLabel(names('waits-for-merge', 'on-hold', 'needs-blue-ish')), F.blueLabel([]), F.blueLabel(undefined), F.blueLabel([null, {}])], ['', '', '', ''], 'no other label counts, and an entry without labels has none');
    const api = F.fromApi({ number: 5, title: 't', state: 'open', draft: true, labels: names('needs-blue'), head: { ref: 'claude/x', sha: 'a'.repeat(40), repo: { full_name: 'o/r' } } }, 'o', 'r');
    eq(F.blueLabel(api.labels), 'needs-blue', 'GitHub\'s public API entry keeps its labels for main');
  }

  process.stdout.write('agent-prs-fallback: forks and error branches\n');
  {
    const fork = F.fromApi({ number: 30, title: 'fork', state: 'open', draft: false, head: { ref: 'claude/open-task', sha: 'f'.repeat(40), repo: { full_name: 'someone-else/AgentCommandCenter' } } }, 'ABlueAI', 'AgentCommandCenter');
    const gone = F.fromApi({ number: 31, title: 'deleted fork', state: 'open', draft: false, head: { ref: 'claude/open-task', sha: 'f'.repeat(40), repo: null } }, 'ABlueAI', 'AgentCommandCenter');
    eq([fork.isCrossRepository, gone.isCrossRepository], [true, true], 'an API PR from a fork, or from a deleted fork, is cross-repository');
    const kept2 = F.combine(kept, [fork, gone]).filter((p) => !p.isCrossRepository);
    const m3 = AL.buildModel([wt(open, 'claude/open-task')], { prs: kept2, panes: [], now: new Date() });
    eq(m3.live.map((it) => [it.status, it.prNumber]), [['idle', null]], 'so a fork\'s PR on one of Blue\'s branch names neither labels nor marks the row');
    eq(F.combine([{ number: 12, headRefOid: 'a'.repeat(40) }], [{ number: 12, title: 't', headRefOid: 'b'.repeat(40) }])[0].headRefOid, 'a'.repeat(40), 'git\'s head wins when the API gives another');
    eq(F.parseMergeLog(`${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fMerge pull request #5 from ABlueAI/x\x1f`, 'ablueai').prs[0].isCrossRepository, false, 'the owner matches case-insensitively');
    eq(F.parseMergeLog(`${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fMerge pull request #5 from ABlueAI/x\x1f`, '').prs[0].isCrossRepository, true, 'with no known owner, every merge is cross-repository (nothing Finished)');
    const logFails = async (args) => { if (args[0] === 'log') throw new Error('fatal: bad object'); return ''; };
    const gf = await F.readMergedFromGit(logFails, repo, 'ABlueAI');
    eq([gf.ok, gf.error, gf.detail], [false, 'git-failed', 'fatal: bad object'], 'a failing git log is git-failed, with its reason');
    const noGit = async () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }); };
    eq((await F.readMergedFromGit(noGit, repo, 'ABlueAI')).error, 'git-failed', 'git that can\'t run is git-failed, never "fetch the repository first"');
    const missing = async () => { throw Object.assign(new Error('exit 1'), { code: 1, stderrExcerpt: '' }); };
    eq((await F.readMergedFromGit(missing, repo, 'ABlueAI')).error, 'no-default-branch', 'only a quiet exit 1 means the ref is missing');
    // S18 (last look on #1225): more open PRs than one page of 100. The agent's PR is the oldest of
    // them; its branch also has an older merged one. `prs` is what the renderer gets.
    {
      const BS = require('./renderer/brain-stage');
      const H = 'a'.repeat(40);
      const mk = (n, ref, over) => Object.assign({ number: n, title: `PR ${n}`, state: 'open', draft: true, head: { ref, sha: H, repo: { full_name: 'ABlueAI/Big' } } }, over);
      const asked = [];
      const readBig = async (openCount, failPage) => {
        asked.length = 0;
        const all = Array.from({ length: openCount }, (_, i) => mk(2000 - i, i === openCount - 1 ? 'claude/mine' : `claude/other-${i}`));
        const big = async (url) => {
          asked.push(url);
          const q = new URL(url).searchParams;
          const page = Number(q.get('page') || 1);
          if (q.get('state') === 'open' && page === failPage) return { ok: false, status: 502, headers: { get: () => null }, text: async () => '' };
          const rows = q.get('state') === 'open' ? all.slice((page - 1) * 100, page * 100) : [mk(5, 'claude/mine', { state: 'closed', merged_at: '2026-12-22T10:00:00Z', draft: false })];
          return { ok: true, status: 200, headers: { get: () => null }, json: async () => rows };
        };
        const res = await F.createPublicPrReader({ fetch: big, now: () => 0 }).read('ABlueAI', 'Big');
        const note = F.noteFor({ ok: true }, res);
        const prs = F.combine([], res.ok ? res.list : []);
        const say = (branch) => BS.prVerdict({ worktree: 'C:/wt/x', repo: 'C:/r', worktrees: [{ path: 'C:/wt/x', branch, head: H }], prs, prsNote: note, readAt: null });
        return { res, note, mine: say('claude/mine'), none: say('claude/no-pr-yet') };
      };
      const two = await readBig(186);
      eq([two.note, two.mine, two.none], ['', 'NOT READY: PR #1815 is still a draft.', 'NOT READY: no PR on its branch.'], '186 open PRs: the oldest is found, not taken for the merged one, and a branch with none says so');
      eq(asked.length, 3, 'with one request a page (2 open, 1 closed)');
      eq((await readBig(100)).mine, 'NOT READY: PR #1901 is still a draft.', 'exactly one full page: the next, empty one ends the list');
      const full = await readBig(300);
      assert(asked.length === 4 && /^Only the newest 300 open PRs were read/.test(full.note), `a last page that is full may not be the end, so it is noted too, after at most 4 requests (got ${asked.length}, ${JSON.stringify(full.note)})`);
      const over = await readBig(450);
      assert(/^Only the newest 300 open PRs were read/.test(over.note), `more than that: the agent list says so (got ${JSON.stringify(over.note)})`);
      assert(/^PR not known\. The last one Mako knows is PR #5 \(merged\)/.test(over.mine) && /^PR not known\. The PR list is incomplete/.test(over.none), `and the card never says "merged" or "no PR" from it (got ${JSON.stringify([over.mine, over.none])})`);
      assert(/only the newest 300 open PRs/i.test(F.noteFor({ ok: false, error: 'git-failed' }, over.res)), 'also when git could not be read');
      const broken = await readBig(186, 2);
      eq([broken.res.ok, broken.res.error, broken.res.status], [false, 'http-error', 502], 'a second page that fails fails the read: half a list is never passed on as whole');
    }
    let t2 = 0;
    const r2 = F.createPublicPrReader({ fetch: fakeFetch, now: () => t2 });
    answer = 'ok';
    await r2.read('ABlueAI', 'Other');
    eq(r2._spent('ABlueAI', 'Other'), 2, 'the two requests are counted against the repository');
    assert(/already read in the last 15 minutes/.test(F.noteFor({ ok: true }, { ok: false, error: 'budget-spent' })), 'a spent budget has its own words');
    assert(/git could not read the repository's origin, so nothing is marked Finished/.test(F.noteFor({ ok: true }, { ok: false, error: 'origin-unreadable' }, false)), 'an unreadable origin is named on screen, not taken for "not on github.com"');
    const forged = `${'a'.repeat(40)}\x1f${'b'.repeat(40)} ${'c'.repeat(40)}\x1fMerge pull request #7 from evil/x\x1fT\x1f${'d'.repeat(40)}\x1f${'e'.repeat(40)} ${'f'.repeat(40)}\x1fMerge pull request #8 from ABlueAI/y\0`;
    eq(F.parseMergeLog(forged, 'ABlueAI').prs.length, 0, 'a title holding the field separator is left out, never read as a forged record');
  }

  process.stdout.write('agent-prs-fallback: the one plain line when something can\'t be read\n');
  eq(F.noteFor({ ok: true }, { ok: true }), '', 'nothing is missing: no line');
  assert(/hourly limit for this PC is used up\. Finished, and merged PRs' titles, still come from git\./.test(F.noteFor({ ok: true }, { ok: false, error: 'rate-limited' })), 'GitHub not readable: titles are missing, Finished still works');
  assert(/can't be read from git \(no-default-branch\)/.test(F.noteFor({ ok: false, error: 'no-default-branch' }, { ok: true })), 'git not readable: named');
  assert(/nothing is marked Finished or ready for review/.test(F.noteFor({ ok: false }, { ok: false })), 'neither: said plainly');
  assert(/not a github\.com address Mako reads, so nothing is marked Finished/.test(F.noteFor({ ok: true }, { ok: false, error: 'not-github' }, false)), 'no known owner: the note says nothing is Finished, never "Finished still comes from git"');

  process.stdout.write('agent-prs-fallback: main.js and app.js wiring\n');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert(/return fetchAgentPrsWithoutGh\(repo\);/.test(main), 'a gh failure falls back to git and the public API');
  assert(/await run\(\['remote', 'get-url', 'origin'\], repo\)/.test(main.slice(main.indexOf('async function fetchAgentPrsWithoutGh'))), 'the origin is read through the hardened git run too');
  assert(/readMergedFromGit\(run, repo,/.test(main) && /env: gitEnv/.test(main.slice(main.indexOf('async function fetchAgentPrsWithoutGh'))), 'the git runs get the hardened environment');
  assert(/return Object\.assign\(agentPrsKept\(repo, list\), \{ source: 'git', note \}\);/.test(main), 'the note goes to the renderer');
  const app = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
  assert(/gap\.id = 'agentPrsNote';/.test(app) && /gap\.textContent = state\.agentPrsNote;/.test(app), 'the agent list shows the note as text');

  fs.rmSync(TMP, { recursive: true, force: true });
  process.stdout.write(`\nagent-prs-fallback: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e && e.stack}\n`); process.exit(1); });
