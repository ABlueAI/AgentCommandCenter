'use strict';
// Run: node app/composer/lane-pr-ready.test.js
//
// S80 part 3: may the app mark a lane's PR ready (lane-pr-ready.js)? One fixture for each condition of
// AGENTS.md "How work flows" step 5 that fails, one for each that can't be read, one for Blue's own
// login; and the merge-order check on a real git repository, and on its fallback.

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { CHECK_IDS, HOLD_LABELS, mergeOrder, decideReady } = require('./lane-pr-ready');

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const MAIN = 'c'.repeat(40);
const verdict = (sha, n) => `Review verdict: loop done on ${sha}; open high or medium findings: ${n}`;
const review = (over) => ({ author: 'ABlueAgent', at: '2026-12-28T08:00:00Z', editors: [], body: `## Independent review (Opus), run 2 of 5\n\nNo findings.\n\n${verdict(HEAD, 0)}\n`, ...over });
const blue = (body, over) => ({ author: 'ABlueAI', at: '2026-12-28T09:00:00Z', editors: [], body, ...over });
const ask = (over) => ({ author: 'ABlueAgent', at: '2026-12-28T08:30:00Z', editors: [], body: '@ABlueAI needs Blue: which one?', ...over });
function good() {
  return {
    login: 'ABlueAgent',
    lane: { pr_number: 12, branch: 'claude/lane-1' },
    pr: { number: 12, state: 'open', draft: true, base: 'main', branch: 'claude/lane-1', from_this_repo: true, author: 'ABlueAgent', head_sha: HEAD,
      pushed_by: 'ABlueAgent', labels: ['sensitive'], body: `## TLDR\n\n- **Ready to merge:** NOT READY: waiting for Codex's pass on ${HEAD.slice(0, 7)}\n` },
    ci: { sha: HEAD, required: ['App tests (Windows)'], runs: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }, { name: 'CodeQL', status: 'completed', conclusion: 'neutral' }], statuses: [] },
    comments: [review()],
    same_content: [],
    merge_order: { state: 'clean', by: 'git', head: HEAD, main: MAIN, main_sha: MAIN, waits_for: [], skipped: [] },
  };
}
// Only `id` may fail, and the text must name why.
function onlyFails(id, why, change) {
  const f = good();
  change(f);
  const d = decideReady(f);
  assert.equal(d.ready, false);
  assert.deepEqual(d.checks.filter((c) => !c.ok).map((c) => c.id), [id]);
  assert.match(d.text, /^stays a draft: /);
  assert.match(d.text, why);
}

test('every condition holds: it may be marked ready', () => {
  const d = decideReady(good());
  assert.deepEqual([d.ready, d.already, d.text], [true, false, 'may be marked ready']);
  assert.deepEqual(d.checks.map((c) => c.id), [...CHECK_IDS]);
});

test('Blue\'s own login is always refused, however it is spelled', () => {
  for (const login of ['ABlueAI', 'ablueai']) onlyFails('account', /no PR work is done under his login/, (f) => { f.login = login; });
  onlyFails('account', /not signed in as an agent account/, (f) => { f.login = 'someone'; });
});

const FAILS = {
  lane_pr: [
    [/not the PR recorded for this lane/, (f) => { f.pr.number = 13; }],
    [/not the PR recorded for this lane/, (f) => { f.pr.branch = 'claude/other'; }],
    [/comes from a fork/, (f) => { f.pr.from_this_repo = false; }],
    [/does not target main/, (f) => { f.pr.base = 'claude/base'; }],
    [/not open/, (f) => { f.pr.state = 'closed'; }],
  ],
  authors: [
    [/opened or last pushed as Blue/, (f) => { f.pr.author = 'ABlueAI'; }],
    [/opened or last pushed as Blue/, (f) => { f.pr.pushed_by = 'ABlueAI'; }],
    [/not opened and last pushed by an agent/, (f) => { f.pr.pushed_by = 'someone'; }],
  ],
  ci: [
    [/a check failed/, (f) => { f.ci.runs[1].conclusion = 'failure'; }],
    [/a check failed/, (f) => { f.ci.runs[1].conclusion = 'cancelled'; }],
    [/a check failed/, (f) => { f.ci.statuses = [{ context: 'x', state: 'error' }]; }],
    [/still running/, (f) => { f.ci.runs[1] = { name: 'CodeQL', status: 'in_progress', conclusion: null }; }],
    [/still running/, (f) => { f.ci.statuses = [{ context: 'x', state: 'pending' }]; }],
    [/another head/, (f) => { f.ci.sha = OLD; }],
    [/a required check has not run/, (f) => { f.ci.required = ['App tests (Windows)', 'PowerShell tests (Windows)']; }],
    [/a required check has not run/, (f) => { f.ci.runs[0].conclusion = 'skipped'; }],
  ],
  review: [
    [/no independent review/, (f) => { f.comments = []; }],
    [/no independent review/, (f) => { f.comments = [review({ author: 'someone' })]; }],
    [/no independent review/, (f) => { f.comments = [review({ body: `## Independent review (Opus), second review 1 of 2 (D-182)\n${verdict(HEAD, 0)}` })]; }],
    [/2 high or medium finding/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(HEAD, 2)}` })]; }],
    [/earlier head/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: '## Independent review (Opus), run 1\nNo findings.' })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(HEAD, 0)}\n${verdict(HEAD, 1)}` })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n> ${verdict(HEAD, 0)}` })]; }],
    [/no single verdict line/, (f) => { f.comments.push(review({ at: '2026-12-28T08:10:00Z', body: '## Independent review (Opus), run 3 of 5\nOne finding.' })); }],
    [/edited by someone else/, (f) => { f.comments = [review({ editors: ['ABlueAgent', 'someone'] })]; }],
    [/edit history could not be read/, (f) => { f.comments = [review({ editors: null })]; }],
  ],
  tldr: [
    [/does not start with a TLDR/, (f) => { f.pr.body = `Hello\n${f.pr.body}`; }],
    [/no "Ready to merge" line/, (f) => { f.pr.body = '## TLDR\n'; }],
    [/does not name the latest head/, (f) => { f.pr.body = `## TLDR\n- **Ready to merge:** yes, on ${OLD.slice(0, 7)}\n`; }],
  ],
  merge_order: [
    [/conflicts with main/, (f) => { f.merge_order.state = 'needs_main'; }],
    [/it waits for #7, #9/, (f) => { f.merge_order.state = 'waits'; f.merge_order.waits_for = [{ number: 7, files: ['a'] }, { number: 9, files: ['b'] }]; }],
    [/earlier head or an earlier main/, (f) => { f.merge_order.head = OLD; }],
    [/earlier head or an earlier main/, (f) => { f.merge_order.main = OLD; }],
    [/answer is not known/, (f) => { f.merge_order.state = 'odd'; }],
  ],
  labels: HOLD_LABELS.map((l) => [new RegExp(`it carries ${l}`), (f) => { f.pr.labels.push(l); }]),
  blue: [
    [/a question to Blue is still open/, (f) => { f.comments.push(ask()); }],
    [/a question to Blue is still open/, (f) => { f.comments.push(blue('ok', { at: '2026-12-28T08:20:00Z' }), ask()); }],
    [/may ask for it to wait/, (f) => { f.comments.push(blue('Keep this a draft for now')); }],
    [/may ask for it to wait/, (f) => { f.comments.push(blue('Don\'t mark it ready')); }],
    [/edited by someone else/, (f) => { f.comments.push(ask(), blue('Yes, go', { editors: ['ABlueAgent'] })); }],
    [/edit history could not be read/, (f) => { f.comments.push(blue('Yes, go', { editors: null })); }],
  ],
};
test('there are failing fixtures for every check', () => {
  assert.deepEqual(['account', ...Object.keys(FAILS)], [...CHECK_IDS]);
});
for (const [id, cases] of Object.entries(FAILS)) {
  test(`${id}: each way it fails keeps the PR a draft, and only that check says so (${cases.length})`, () => {
    for (const [why, change] of cases) onlyFails(id, why, change);
  });
}

test('each fact that can\'t be read keeps the PR a draft and is named', () => {
  const cases = [
    ['account', (f) => { delete f.login; }], ['lane_pr', (f) => { f.lane = null; }], ['lane_pr', (f) => { delete f.pr.from_this_repo; }],
    ['authors', (f) => { f.pr.pushed_by = null; }], ['ci', (f) => { f.ci = null; }], ['ci', (f) => { f.ci.runs = null; }],
    ['ci', (f) => { f.ci.required = []; }], ['ci', (f) => { delete f.ci.statuses; }], ['tldr', (f) => { f.pr.body = null; }],
    ['merge_order', (f) => { f.merge_order = null; }], ['merge_order', (f) => { f.merge_order.state = 'unread'; }],
    ['merge_order', (f) => { delete f.merge_order.main_sha; }], ['labels', (f) => { f.pr.labels = null; }],
    ['review', (f) => { f.same_content = null; f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })]; }],
  ];
  for (const [id, change] of cases) onlyFails(id, /could not be read/, change);
  for (const change of [(f) => { f.comments = null; }, (f) => { f.comments[0].at = 'x'; f.comments.push(blue('go', { at: null })); }]) {
    const f = good();
    change(f);
    const d = decideReady(f);
    assert.equal(d.ready, false);
    assert.deepEqual(d.checks.filter((c) => !c.ok).map((c) => c.id), ['review', 'blue']);
  }
});

test('nothing at all, or a fact that throws, never reads as ready', () => {
  for (const v of [undefined, null, 'x', {}, []]) {
    const d = decideReady(v);
    assert.equal(d.ready, false);
    assert.ok(d.checks.every((c) => !c.ok));
  }
  const f = good();
  Object.defineProperty(f.pr, 'labels', { get() { throw new Error('secret text'); } });
  const d = decideReady(f);
  assert.equal(d.ready, false);
  assert.ok(!d.text.includes('secret text'));
});

test('a PR already marked ready is left alone; an unknown draft state is a stop', () => {
  const f = good();
  f.pr.draft = false;
  assert.deepEqual([decideReady(f).ready, decideReady(f).already], [false, true]);
  delete f.pr.draft;
  assert.equal(decideReady(f).ready, false);
  assert.match(decideReady(f).text, /whether it is a draft could not be read/);
});

test('a review of an earlier head counts when only main was merged in since', () => {
  const f = good();
  f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })];
  f.same_content = [OLD];
  assert.equal(decideReady(f).ready, true);
});

test('Blue\'s later answer closes a question; a reason never repeats what people wrote', () => {
  const f = good();
  f.comments.push(ask(), blue('Yes, go with A'));
  assert.equal(decideReady(f).ready, true);
  const g = good();
  g.comments.push(blue('hold <img src=x> PLANTED'));
  g.pr.body = 'PLANTED';
  assert.ok(!decideReady(g).text.includes('PLANTED'));
});

// ---- the merge-order check, on a real repository ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pr-ready-'));
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'none') };
const run = (args) => spawnSync('git', args, { cwd: tmp, encoding: 'utf8', env });
const git = async (args) => { const r = run(args); return { status: r.status, stdout: r.stdout }; };
const must = (...args) => { const r = run(args); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
function branch(name, files) {
  must('checkout', '-q', '-b', name, 'start');
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, f), text);
  must('add', '-A'); must('commit', '-q', '-m', name);
  return must('rev-parse', 'HEAD');
}
const repo = {};
function makeRepo() {
  must('init', '-q', '-b', 'main');
  must('config', 'core.autocrlf', 'false');
  for (const f of ['a.txt', 'b.txt', 'old.txt']) fs.writeFileSync(path.join(tmp, f), 'one\n');
  must('add', '-A'); must('commit', '-q', '-m', 'start'); must('branch', 'start');
  fs.writeFileSync(path.join(tmp, 'old.txt'), 'main\n'); must('commit', '-qam', 'main moves');
  repo.main = must('rev-parse', 'HEAD');
  repo.mine = branch('mine', { 'a.txt': 'mine\n' });
  repo.same = branch('same', { 'a.txt': 'theirs\n' });
  repo.apart = branch('apart', { 'b.txt': 'theirs\n' });
  repo.stale = branch('stale', { 'a.txt': 'stale\n', 'old.txt': 'stale\n' });
}
const other = (number, head_sha, over) => ({ number, head_sha, author: 'ABlueAgent', labels: [], from_this_repo: true, ...over });
const input = (over) => ({ git, main: repo.main, head: repo.mine, number: 12, ready: [other(3, repo.apart)], files: async () => null, mergeable: null, ...over });

test('git: clean beside a PR that changes other files, and the commits it makes touch no branch', async () => {
  makeRepo();
  const refs = must('for-each-ref');
  const m = await mergeOrder(input());
  assert.deepEqual([m.state, m.by, m.waits_for], ['clean', 'git', []]);
  assert.equal(must('for-each-ref'), refs);
  const f = good();
  f.pr.head_sha = repo.mine; f.ci.sha = repo.mine; f.pr.body = `## TLDR\n- **Ready to merge:** no, on ${repo.mine}\n`;
  f.comments = [review({ body: `Independent review (Opus)\n${verdict(repo.mine, 0)}` })];
  f.merge_order = { ...m, main_sha: repo.main };
  assert.equal(decideReady(f).ready, true, 'its answer is what decideReady reads');
});

test('git: it waits for a ready PR it conflicts with, and names the file', async () => {
  const m = await mergeOrder(input({ ready: [other(5, repo.same), other(3, repo.apart)] }));
  assert.deepEqual([m.state, m.waits_for], ['waits', [{ number: 5, files: ['a.txt'] }]]);
});

test('git: forks, waiting PRs, Dependabot, itself and a PR that needs main never make it wait', async () => {
  const m = await mergeOrder(input({ ready: [other(4, repo.same, { from_this_repo: false }), other(5, repo.same, { labels: ['waits-for-merge'] }),
    other(6, repo.same, { author: 'dependabot[bot]' }), other(12, repo.same), other(8, repo.stale)] }));
  assert.deepEqual([m.state, m.skipped], ['clean', [8]]);
});

test('git: a conflict with main alone needs main first', async () => {
  assert.equal((await mergeOrder(input({ head: repo.stale }))).state, 'needs_main');
});

test('the fallback: a file both PRs change counts as a conflict', async () => {
  const files = async (n) => ({ 12: ['a.txt', 'z'], 3: ['b.txt'], 5: ['a.txt'] }[n]);
  for (const broken of [async () => ({ status: 128, stdout: '' }), async () => { throw new Error('no git'); }, async () => null, async () => ({ status: 1, stdout: 'usage\n' })]) {
    const m = await mergeOrder(input({ git: broken, files, mergeable: true, ready: [other(5, repo.same), other(3, repo.apart)] }));
    assert.deepEqual([m.state, m.by, m.waits_for], ['waits', 'files', [{ number: 5, files: ['a.txt'] }]]);
  }
  const git128 = async () => ({ status: 128, stdout: '' });
  assert.equal((await mergeOrder(input({ git: git128, files, mergeable: true }))).state, 'clean');
  assert.equal((await mergeOrder(input({ git: git128, files, mergeable: false }))).state, 'needs_main');
  assert.equal((await mergeOrder(input({ git: git128, files, mergeable: null }))).state, 'unread', 'GitHub has not worked it out yet');
  assert.equal((await mergeOrder(input({ git: git128, files: async () => [], mergeable: true }))).state, 'unread');
});

test('a list or a commit that can\'t be read is "unread", never clean', async () => {
  for (const over of [{ ready: null }, { ready: [{ number: 3 }] }, { head: 'HEAD' }, { main: '--help' }, { number: null }]) {
    const m = await mergeOrder(input(over));
    assert.equal(m.state, 'unread');
    assert.ok(m.why);
  }
  assert.equal((await mergeOrder()).state, 'unread');
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); process.stdout.write(`  ✓ ${name}\n`); passed++; }
    catch (e) { process.stderr.write(`  x FAIL ${name}\n    ${e && e.stack}\n`); failed++; }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\nlane-pr-ready: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();
