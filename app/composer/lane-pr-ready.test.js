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
const { CHECK_IDS, mergeOrder, decideReady } = require('./lane-pr-ready');

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const MAIN = 'c'.repeat(40);
const verdict = (sha, n) => `Review verdict: loop done on ${sha}; open high or medium findings: ${n}`;
const review = (over) => ({ author: 'ABlueAgent', at: '2026-12-28T08:00:00Z', edited_at: null, editors: [], body: `## Independent review (Opus), run 2 of 5\n\nNo findings.\n\n${verdict(HEAD, 0)}\n`, ...over });
const blue = (body, over) => ({ author: 'ABlueAI', at: '2026-12-28T09:00:00Z', edited_at: null, editors: [], body, ...over });
const ask = (over) => ({ author: 'ABlueAgent', at: '2026-12-28T08:30:00Z', edited_at: null, editors: [], body: '@ABlueAI needs Blue: which one?', ...over });
const SUMMARY = '<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {} -->';
const codex = (over) => ({ author: 'chatgpt-codex-connector[bot]', at: '2026-12-28T08:30:00Z', edited_at: null, editors: [], body: '**<sub><sub>![P2 Badge](https://img.shields.io/badge/P2-yellow)</sub></sub>  Keep the lane**', ...over });
function good() {
  return {
    login: 'ABlueAgent',
    lane: { pr_number: 12, branch: 'claude/lane-1' },
    pr: { number: 12, state: 'open', draft: true, base: 'main', branch: 'claude/lane-1', from_this_repo: true, author: 'ABlueAgent', head_sha: HEAD,
      pushed_by: 'ABlueAgent', labels: ['sensitive'], body: `## TLDR\n\n- **Ready to merge:** NOT READY: waiting for Codex's pass on ${HEAD.slice(0, 7)}\n` },
    ci: { sha: HEAD, required: ['App tests (Windows)'], runs: [{ name: 'App tests (Windows)', status: 'completed', conclusion: 'success' }, { name: 'CodeQL', status: 'completed', conclusion: 'neutral' }], statuses: [] },
    comments: [review()],
    same_content: [],
    open_findings: 0,
    app_hold: false,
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
  assert.deepEqual([d.ready, d.already, d.text, d.number, d.head_sha], [true, false, 'may be marked ready', 12, HEAD]);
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
    [/not opened and last pushed by an agent/, (f) => { f.pr.author = 'someone'; }],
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
    [/a required check has not run/, (f) => { f.ci.runs.shift(); f.ci.statuses = [{ context: 'App tests (Windows)', state: 'success' }]; }],
  ],
  review: [
    [/no independent review/, (f) => { f.comments = []; }],
    [/no independent review/, (f) => { f.comments = [review({ author: 'someone' })]; }],
    [/1 high or medium finding/, (f) => { f.comments.push(review({ at: '2026-12-28T08:20:00Z', body: `## Independent review (Opus), second review 1 of 2 (D-182)\n${verdict(HEAD, 1)}` })); }],
    [/no single verdict line/, (f) => { f.comments.push(review({ at: '2026-12-28T08:20:00Z', body: '## Final security check 1 of 2\nOne HIGH.' })); }],
    [/2 high or medium finding/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(HEAD, 2)}` })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: 'Independent review (Opus)\nOne finding.' }), review({ at: '2026-12-28T08:20:00Z', body: `Final security check 1 of 2\n${verdict(HEAD, 0)}` })]; }],
    [/final security check has no single verdict line/, (f) => { f.comments.unshift(review({ at: '2026-12-28T07:20:00Z', edited_at: '2026-12-28T08:30:00Z', body: 'Final security check 1 of 2\nOne HIGH.' })); }],
    [/no independent review/, (f) => { f.comments = [review({ body: `Final security check 1 of 2\n${verdict(HEAD, 0)}` })]; }],
    [/earlier head/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: '## Independent review (Opus), run 1\nNo findings.' })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n${verdict(HEAD, 0)}\n${verdict(HEAD, 1)}` })]; }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n> ${verdict(HEAD, 0)}` })]; }],
    [/no single verdict line/, (f) => { f.comments.push(review({ at: '2026-12-28T08:10:00Z', body: '## Independent review (Opus), run 3 of 5\nOne finding.' })); }],
    [/no single verdict line/, (f) => { f.comments.unshift(review({ at: '2026-12-28T08:10:00Z', body: '<!-- x -->\n**Independent review (Opus), run 3**\nOne finding.' })); }],
    [/no single verdict line/, (f) => { f.comments.push(review({ body: '## Independent review (Opus), run 3 of 5\nThe same second, later in the list.' })); }],
    [/edited after the latest one was posted/, (f) => { f.comments.unshift(review({ at: '2026-12-28T07:00:00Z', edited_at: '2026-12-28T08:30:00Z' })); }],
    [/no single verdict line/, (f) => { f.comments = [review({ body: `Independent review (Opus)\n\`\`\`\n${verdict(HEAD, 0)}\n\`\`\`` })]; }],
    [/no single verdict line/, (f) => { f.comments.push(review({ at: '2026-12-28T08:10:00Z', body: '## Run 3: Independent review (Opus)\nOne finding.' })); }],
    [/edited by someone else/, (f) => { f.comments = [review({ editors: ['ABlueAgent', 'someone'] })]; }],
    [/edit history could not be read/, (f) => { f.comments = [review({ editors: null })]; }],
  ],
  findings: [
    [/2 are open/, (f) => { f.open_findings = 2; }],
    // Its thread is off the count (an agent replied, or someone clicked Resolve), but no review has judged it.
    [/posted after the latest review/, (f) => { f.comments.push(codex()); }],
    [/posted after the latest review/, (f) => { f.comments.push(codex(), ask({ at: '2026-12-28T08:40:00Z', body: 'Not fixed yet.' })); }],
    [/posted after the latest review/, (f) => { f.comments.unshift(codex({ at: '2026-12-28T08:00:00Z' })); }],
    [/posted after the latest review/, (f) => { f.comments.unshift(codex({ at: '2026-12-28T07:00:00Z', edited_at: '2026-12-28T08:10:00Z' })); }],
    [/posted after the latest review/, (f) => { f.comments.push(codex({ author: 'ChatGPT-Codex-Connector[bot]' })); }],
    [/posted after the latest review/, (f) => { f.comments.push(codex({ body: 'Something new Codex says.' })); }],
    [/posted after the latest review/, (f) => { f.comments.push(codex({ body: `Note\n${SUMMARY}` })); }],
    // A newer security check only holds the PR; it says nothing of Codex's findings.
    [/posted after the latest review/, (f) => { f.comments.push(codex(), review({ at: '2026-12-28T08:40:00Z', body: `Final security check 1 of 2\n${verdict(HEAD, 0)}` })); }],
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
  labels: ['needs-blue', 'hold', 'waits-for-merge', 'builds-ahead'].map((l) => [new RegExp(`it carries ${l}`), (f) => { f.pr.labels.push(l === 'hold' ? 'Hold' : l); }]),
  blue: [
    [/asked in Mako for it to wait/, (f) => { f.app_hold = true; }],
    [/a question to Blue is still open/, (f) => { f.comments.push(ask()); }],
    [/a question to Blue is still open/, (f) => { f.comments.push(blue('go ahead', { at: '2026-12-28T08:20:00Z' }), ask({ body: '<!-- x -->\n**@ABlueAI needs Blue:** which one?' })); }],
    ...['Don\u2019t mark it ready', 'This isn\'t ready to go', 'No go ahead from me', 'Is it OK to go ahead?', 'Go ahead?', 'Not until I\'ve looked', 'Hang on', 'Go ahead, but wait for #7', 'Nice work', '']
      .map((t) => [/a person reads it first/, (f) => { f.comments.push(blue(t)); }]),
    [/a person reads it first/, (f) => { f.comments.push(blue('go ahead'), blue('What does lane 2 do?', { at: '2026-12-28T09:30:00Z' })); }],
    [/a person reads it first/, (f) => { f.comments.push(blue('What does lane 2 do?', { at: '2026-12-28T09:30:00Z' }), blue('go ahead')); }],
    [/a person reads it first/, (f) => { f.comments.push(blue('Keep this a draft', { edited_at: '2026-12-28T10:00:00Z' }), blue('go ahead', { at: '2026-12-28T09:30:00Z' })); }],
    [/a person reads it first/, (f) => { f.comments.push(blue('go ahead', { edited_at: '2026-12-28T10:00:00Z', editors: ['ABlueAI'] })); }],
    [/a person reads it first/, (f) => { f.comments.push(blue('go ahead', { editors: ['ABlueAgent'] })); }],
    [/a person reads it first/, (f) => { f.comments.push(blue('go ahead', { editors: null })); }],
    [/whether a comment was edited could not be read/, (f) => { f.comments.push(blue('go ahead', { edited_at: undefined })); }],
  ],
};
test('there are failing fixtures for every check', () => {
  assert.deepEqual(['account', ...Object.keys(FAILS), 'draft'], [...CHECK_IDS], 'account and draft have their own tests');
  assert.ok(Object.values(FAILS).every((c) => c.length > 0));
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
    ['merge_order', (f) => { f.merge_order = null; }], ['merge_order', (f) => { f.merge_order.state = 'unread'; }], ['draft', (f) => { delete f.pr.draft; }], ['findings', (f) => { f.open_findings = null; }], ['blue', (f) => { delete f.app_hold; }], ['authors', (f) => { delete f.pr.author; }],
    ['ci', (f) => { delete f.ci.sha; }], ['ci', (f) => { f.ci.runs.push({}); }], ['lane_pr', (f) => { delete f.lane.branch; }],
    ['merge_order', (f) => { delete f.merge_order.main_sha; }], ['labels', (f) => { f.pr.labels = null; }],
    ['review', (f) => { f.same_content = null; f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })]; }],
  ];
  for (const [id, change] of cases) onlyFails(id, /could not be read/, change);
  for (const change of [(f) => { f.comments = null; }, (f) => { f.comments[0].at = 'x'; f.comments.push(blue('go', { at: null })); }]) {
    const f = good();
    change(f);
    const d = decideReady(f);
    assert.equal(d.ready, false);
    assert.deepEqual(d.checks.filter((c) => !c.ok).map((c) => c.id), ['review', 'findings', 'blue']);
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

test('a PR already marked ready is left alone, and what no longer holds is still said', () => {
  const f = good();
  f.pr.draft = false;
  assert.deepEqual([decideReady(f).ready, decideReady(f).already], [false, true]);
  f.ci.runs[1].conclusion = 'failure';
  assert.deepEqual([decideReady(f).ready, decideReady(f).already], [false, true]);
  assert.match(decideReady(f).text, /^already marked ready, but CI on the latest head: a check failed$/, 'never called a draft');
});

test('a review of an earlier head counts when only main was merged in since', () => {
  const f = good();
  f.comments = [review({ body: `Independent review (Opus)\n${verdict(OLD, 0)}` })];
  f.same_content = [OLD];
  assert.equal(decideReady(f).ready, true);
});

test('what may vary without holding a PR back', () => {
  for (const change of [
    (f) => { f.comments[0].editors = ['ABlueAgent']; f.comments[0].edited_at = '2026-12-28T08:05:00Z'; },
    (f) => { f.comments.push(review({ at: '2026-12-28T08:20:00Z', body: '## Independent review (Opus), second review 1 of 2 (D-182)\nNo findings.\n' + verdict(HEAD, 0) })); },
    (f) => { f.pr.body = `<!-- a -->\n<!-- b -->\n${f.pr.body}`; },
    (f) => { f.ci.statuses = [{ context: 'legacy', state: 'success' }]; },
    (f) => { f.comments.push(blue('Hold this'), blue('OK, go ahead.', { at: '2026-12-28T09:30:00Z' })); },
    (f) => { f.comments.push(review({ at: '2026-12-28T08:20:00Z', body: `Final security check 1 of 2\n${verdict(HEAD, 0)}` })); },
    (f) => { f.comments.unshift(review({ at: '2026-12-28T07:20:00Z', body: 'Final security check 1 of 2\nOne HIGH, fixed since.' })); },
    (f) => { f.merge_order.by = 'files'; },
    (f) => { f.comments.unshift(codex({ at: '2026-12-28T07:59:59Z' })); }, // the review came after it and judged it
    (f) => { f.comments.push(codex(), review({ at: '2026-12-28T08:40:00Z' })); }, // a later review judged it
    (f) => { f.comments.push(codex({ body: SUMMARY, edited_at: '2026-12-28T08:45:00Z' })); },
    (f) => { f.comments.push(codex({ body: 'You have reached your Codex usage limits for code reviews. See your dashboard.' })); },
  ]) {
    const f = good();
    change(f);
    assert.equal(decideReady(f).ready, true, `${change}: ${decideReady(f).text}`);
  }
  const f = good();
  Object.assign(f.merge_order, { by: 'files', why: 'git was missing' });
  assert.match(decideReady(f).checks.find((c) => c.id === 'merge_order').why, /files each PR changes; git was missing/, 'the fallback is never silent');
  Object.assign(f.merge_order, { state: 'unread', why: 'the other ready PRs could not be listed' });
  assert.match(decideReady(f).text, /could not be listed/);
});

test('a body of many comments and no TLDR is read at once', () => {
  const f = good();
  f.pr.body = '<!-- x -->\n'.repeat(5000);
  const t = Date.now();
  assert.equal(decideReady(f).ready, false);
  assert.ok(Date.now() - t < 2000);
});

test('Blue\'s later answer closes a question; a reason never repeats what people wrote', () => {
  const f = good();
  f.comments.push(ask(), blue('Yes, go ahead'));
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

test('a git that stops half-way falls back; another PR whose files can\'t be read, or a fault, is "unread"', async () => {
  const half = async (args) => (args.includes('commit-tree') ? { status: 128, stdout: '', stderr: 'fatal: no\nmore' } : git(args));
  const files = async (n) => (n === 12 ? ['a.txt'] : ['b.txt']);
  const m = await mergeOrder(input({ git: half, files, mergeable: true }));
  assert.deepEqual([m.state, m.by], ['clean', 'files']);
  assert.match(m.why, /commit-tree gave no commit: fatal: no\)/);
  const one = await mergeOrder(input({ git: half, files: async (n) => (n === 12 ? ['a.txt'] : null), mergeable: true }));
  assert.equal(one.state, 'unread');
  assert.match(one.why, /files of #3/);
  const fault = await mergeOrder(input({ files, mergeable: true, git: async () => ({ status: 0, get stdout() { throw new TypeError('x'); } }) }));
  assert.deepEqual([fault.state, fault.by], ['unread', null]);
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
