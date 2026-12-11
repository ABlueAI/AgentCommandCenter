'use strict';
// Run: node app/dispatch.test.js
//
// R4, the dispatcher: .github/scripts/dispatch.js applies docs/WORKER.md step 0 on fixtures, and
// .github/workflows/dispatch.yml keeps its trust boundary (no pull_request_target; the PR-event job
// is read-only with no secrets; only the main-only `worker-fire` environment holds the fire token).

const fs = require('fs');
const path = require('path');
const d = require('../.github/scripts/dispatch.js');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok  ${msg}`); } else { failed++; console.error(`  FAIL ${msg}`); }
}
function throws(fn, re, msg) {
  try { fn(); assert(false, `${msg} (did not throw)`); } catch (e) { assert(re.test(e.message), `${msg} (${e.message})`); }
}
async function rejects(p, re, msg) {
  try { await p; assert(false, `${msg} (did not reject)`); } catch (e) { assert(re.test(e.message), `${msg} (${e.message})`); }
}

const REPO = 'ABlueAI/AgentCommandCenter';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const green = [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }];
function pr(n, over = {}) {
  return {
    number: n, title: `Fix #${n}: thing`, draft: false, state: 'open', body: '- **Ready to merge:** no (draft)',
    user: { login: d.AGENT }, head: { sha: `sha${n}`, repo: { full_name: REPO } }, labels: [],
    mergeable: true, mergeable_state: 'blocked', checks: green, headDate: ago(120),
    comments: [], reviews: [], reviewComments: [], reactions: [], blockers: {}, ...over,
  };
}
const review = (min) => ({ user: { login: d.AGENT }, created_at: ago(min), body: '## Independent review (Opus)\n\nRun 1' });
const thumb = (min) => ({ user: { login: d.CODEX_BOT }, content: '+1', created_at: ago(min) });

// ---------- step 0 d: builder steps ----------
{
  const steps = (p) => d.builderSteps(p, d.facts(p, NOW));
  assert(steps(pr(1, { checks: [{ status: 'completed', conclusion: 'failure' }] })).includes('a check failed'), 'a failed check needs a step');
  assert(steps(pr(1)).length === 0, 'a ready PR with nothing new needs no step');
  assert(steps(pr(1, { reviewComments: [{ user: { login: d.CODEX_BOT }, created_at: ago(30) }] })).some((s) => /Codex/.test(s)), 'an unanswered Codex inline finding needs a step');
  assert(steps(pr(1, { reviewComments: [{ user: { login: d.CODEX_BOT }, created_at: ago(30) }], comments: [{ user: { login: d.AGENT }, created_at: ago(10), body: 'Fixed' }] })).length === 0, 'a Codex finding the agent answered later needs no step');
  assert(steps(pr(1, { reactions: [thumb(30)] })).some((s) => /not READY TO MERGE/.test(s)), 'CI green, Codex passed, TLDR not ready: needs a step');
  assert(steps(pr(1, { reactions: [thumb(30)], body: '- **Ready to merge:** READY TO MERGE' })).length === 0, 'the same PR whose TLDR says READY TO MERGE needs none');
  assert(steps(pr(1, { reactions: [thumb(200)] })).length === 0, 'a thumb from before the head does not count as Codex passing it');
  assert(steps(pr(1, { mergeable: false, mergeable_state: 'dirty' })).includes('conflicts with main'), 'a conflict with main needs a step');
  assert(steps(pr(1, { draft: true })).some((s) => /review loop/.test(s)), 'a green draft with no review since its head needs a step');
  assert(steps(pr(1, { draft: true, comments: [review(30)] })).length === 0, 'a green draft reviewed since its head needs none');
  assert(steps(pr(1, { draft: true, labels: [{ name: 'builds-ahead' }] })).length === 0, 'a builds-ahead draft starts no review');
  assert(steps(pr(1, { draft: true, checks: [{ status: 'in_progress' }] })).length === 0, 'a draft with CI running waits');
  const waits = { labels: [{ name: 'waits-for-merge' }], draft: true, comments: [review(30)], body: '- **Ready to merge:** no (waits for #9; conflicts in a.js)' };
  assert(steps(pr(1, { ...waits, blockers: { 9: 'merged' } })).some((s) => /blocker #9 merged/.test(s)), 'a wait whose blocker merged needs a step');
  assert(steps(pr(1, { ...waits, blockers: { 9: 'open' } })).length === 0, 'a wait whose blocker is open needs none');
}

// ---------- step 0 a, b, c and e: the work list ----------
{
  const failing = { checks: [{ status: 'completed', conclusion: 'failure' }] };
  const open = [
    pr(10, { ...failing, title: 'R2: Context diet, stage 1' }),
    pr(11, failing),
    pr(12, { ...failing, labels: [{ name: 'needs-blue' }] }),
    pr(13, { ...failing, labels: [{ name: 'hold' }] }),
    pr(14, { ...failing, title: 'Sweeper status 2026-12-11: STATUS.md' }),
    pr(15, { ...failing, user: { login: 'dependabot[bot]' } }),
    pr(16, { ...failing, head: { sha: 'x', repo: { full_name: 'someone/fork' } } }),
    pr(17, { ...failing, comments: [{ user: { login: 'x' }, created_at: ago(5) }] }),
    pr(18, { ...failing, body: `<!-- runner-lock: expires=${new Date(NOW + 3600000).toISOString().slice(0, 16)}Z session=s -->` }),
    pr(19, { ...failing, body: `<!-- runner-lock: expires=${new Date(NOW - 3600000).toISOString().slice(0, 16)}Z session=s -->` }),
    pr(20, { ...failing, headDate: ago(10) }),
  ];
  const allPrs = [{ title: 'R1: decisions', state: 'open' }, { title: 'R2: Context diet', state: 'open' }, { title: 'R3: old', state: 'closed', merged_at: null }, { title: 'R4: merged', state: 'closed', merged_at: ago(9) }];
  const w = d.workList({ open, allPrs, repo: REPO, now: NOW });
  assert(w.a.map((i) => i.id).join() === 'PR #10', 'a: the R-item PR that needs a step');
  assert(w.b.map((i) => i.id).join() === 'R3,R5', 'b: R-items with no open or merged PR (a closed, unmerged one does not count)');
  assert(w.c.map((i) => i.n).join() === '11,19', 'c: agent PRs needing a step, without needs-blue, hold, the status PR, Dependabot, forks, recent activity or a live lock (a stale lock does not count)');
  assert(w.skipped.map((s) => s.n).sort().join() === '17,18,20', 'skipped: comment or push in the last 20 minutes, and a live runner lock');
  assert(d.firstItem(w).id === 'PR #10', 'a worker takes a before b before c');
  const idle = d.workList({ open: [pr(30)], allPrs: ['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => ({ title: `${r}: x`, state: 'open' })), repo: REPO, now: NOW });
  assert(!d.firstItem(idle), 'no work: idle');
}

// ---------- merge list, dead-man and fire budget ----------
{
  const ready = pr(40, { reactions: [thumb(30)], body: '- **Ready to merge:** READY TO MERGE' });
  const open = [ready, pr(41, { reactions: [thumb(30)] }), pr(42, { draft: true, reactions: [thumb(30)], body: '- **Ready to merge:** READY TO MERGE' }), pr(43, { reactions: [thumb(30)], body: '- **Ready to merge:** READY TO MERGE' })];
  const list = d.mergeList({ open, now: NOW, conflicts: { 43: [40] } });
  assert(list.map((p) => p.number).join() === '40', 'the merge list: CI green, Codex thumb after head, TLDR ready, out of draft, test-merge clean');
  const text = d.renderMergeList({ ready: list, work: { a: [], b: [{ id: 'R5', steps: ['no PR yet'] }], c: [] }, now: NOW, fires: [] });
  assert(text.startsWith(d.MARKER) && text.includes('- READY TO MERGE: #40') && text.includes('- R5: no PR yet') && text.includes('Merge order: any order: #40'), 'the Merge list issue body');
  assert(!d.renderMergeList({ ready: [pr(1, { title: 'thanks @someone' })], work: { a: [], b: [], c: [] }, now: NOW }).includes('@someone'), 'the Merge list mentions nobody');

  const work = { a: [], b: [{ id: 'R5', steps: [] }], c: [], skipped: [] };
  const none = { a: [], b: [], c: [], skipped: [] };
  assert(d.deadMan({ work: none, lastWorkerActivity: ago(500), now: NOW }) === null, 'no alert without work');
  assert(d.deadMan({ work, lastWorkerActivity: ago(30), now: NOW }) === null, 'no alert when a worker was active within 60 minutes');
  const alert = d.deadMan({ work, lastWorkerActivity: ago(90), now: NOW });
  assert(alert && alert.includes(d.ALERT_MARKER) && alert.includes('NOT READY: workers idle') && alert.includes('R5') && alert.includes('90 minutes'), 'an alert after 60 idle minutes names the waiting work');
  assert(d.deadMan({ work, lastWorkerActivity: ago(90), lastAlertAt: ago(20), now: NOW }) === null, 'at most one alert an hour');
  assert(d.deadMan({ work, lastWorkerActivity: null, now: NOW }).includes('longer than the events list reaches'), 'no worker activity at all still alerts');

  assert(d.shouldFire({ work: none, fires: [], now: NOW }).fire === false, 'no fire without work');
  assert(d.shouldFire({ work, lastWorkerActivity: ago(5), fires: [], now: NOW }).fire === false, 'no fire while a worker was active in the last 15 minutes');
  const f = d.shouldFire({ work, lastWorkerActivity: ago(40), fires: [ago(70)], now: NOW });
  assert(f.fire && f.item === 'R5' && f.fires.length === 1, 'fires the first item and keeps only the last hour\'s fires');
  const six = Array.from({ length: d.FIRE_BUDGET_PER_HOUR }, (_, k) => ago(5 + k));
  assert(/budget/.test(d.shouldFire({ work, lastWorkerActivity: ago(40), fires: six, now: NOW }).why), `at most ${d.FIRE_BUDGET_PER_HOUR} fires an hour, under the 30-an-hour /fire limit`);
  assert(d.FIRE_BUDGET_PER_HOUR < d.FIRE_LIMIT_PER_HOUR, 'the fire budget stays under the routine limit');
  assert(d.parseFires(d.renderMergeList({ ready: [], work: none, now: NOW, fires: [ago(1), ago(2)] })).length === 2, 'the fire log round-trips through the issue body');
}

// ---------- the /fire request ----------
(async () => {
  const url = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire';
  const req = d.fireRequest({ url, token: 'tok', item: 'PR #672' });
  assert(req.init.method === 'POST' && req.init.headers.Authorization === 'Bearer tok' && req.init.headers['anthropic-version'] && JSON.parse(req.init.body).text === 'Dispatcher item: PR #672',
    'the fire POSTs only the item ID with the bearer token and a version header');
  throws(() => d.fireRequest({ url: 'https://evil.example/fire', token: 'tok', item: 'R2' }), /not a routine \/fire URL/, 'the token is never sent to any other URL');
  throws(() => d.fireRequest({ url, token: 'tok', item: 'R2; rm -rf' }), /refusing to fire/, 'only an item ID the dispatcher built is sent');
  throws(() => d.fireRequest({ url, token: '', item: 'R2' }), /no FIRE_TOKEN/, 'no token, no fire');
  const res = (status) => async () => ({ status, ok: status < 300, headers: { get: () => '60' } });
  assert(await d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(200) }), 'a 200 fire succeeds');
  await rejects(d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(429) }), /rate limit.*no retry/, 'a 429 stops with no retry');
  await rejects(d.fireWorker({ url, token: 't', item: 'R2', fetchImpl: res(500) }), /returned 500; no retry/, 'another failure stops with no retry');

  // ---------- the merge-order test-merge ----------
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'merge-tree') {
      const [a, b] = args.slice(-2);
      if (b === 'refs/dispatch/pr/51' && a === 'refs/dispatch/main') { const e = new Error('conflict'); e.status = 1; throw e; }
      if (a === 'C52' && b === 'refs/dispatch/pr/50') { const e = new Error('conflict'); e.status = 1; throw e; }
      return 'tree\n';
    }
    if (args.includes('commit-tree')) return args.includes('refs/dispatch/pr/52') ? 'C52\n' : 'C\n';
    return '';
  };
  const c = d.gitConflicts({ candidates: [pr(50), pr(51)], others: [pr(50), pr(51), pr(52)], git });
  assert(JSON.stringify(c) === '{"50":[52],"51":["main"]}', 'test-merge: a conflict with main alone, and with main plus another PR');
  assert(calls[0].startsWith('fetch --quiet --no-tags origin +refs/heads/main:refs/dispatch/main') && calls[0].includes('+refs/pull/52/head:refs/dispatch/pr/52'), 'fetches main and each PR head without checking them out');
  throws(() => d.gitConflicts({ candidates: [pr(50)], others: [], git: (a) => { if (a[0] === 'merge-tree') { const e = new Error('bad object'); e.status = 128; throw e; } return ''; } }), /bad object/, 'a git error that is not a conflict fails the run');

  // ---------- run(): read-only on PR events, writes on main events ----------
  const fake = (over = {}) => {
    const log = [];
    return {
      log,
      api: {
        openPulls: async () => [{ number: 60, title: 'R2: x', draft: true, user: { login: d.AGENT }, head: { sha: 's', repo: { full_name: REPO } } }],
        allPullTitles: async () => [{ title: 'R2: x', state: 'open' }],
        pull: async (n) => pr(n, { title: 'R2: x', draft: true }),
        checks: async () => green,
        commit: async () => ({ commit: { committer: { date: ago(120) } } }),
        comments: async () => [], reviews: async () => [], reviewComments: async () => [], reactions: async () => [],
        events: async () => [{ type: 'PushEvent', actor: { login: d.AGENT }, created_at: ago(90) }],
        findIssue: async () => null,
        createIssue: async (body) => { log.push(['create', body]); return { number: 1, node_id: 'N', body }; },
        updateIssue: async (n, body) => log.push(['update', n, body]),
        comment: async (n, body) => log.push(['comment', n, body]),
        pin: async () => log.push(['pin']),
        ...over,
      },
    };
  };
  const ro = fake();
  const r1 = await d.run({ api: ro.api, repo: REPO, now: NOW, writes: false });
  assert(ro.log.length === 0 && /read-only/.test(r1.fireResult) && r1.work.a[0].id === 'PR #60', 'a PR event lists work and writes nothing');
  const rw = fake();
  const fired = [];
  const r2 = await d.run({ api: rw.api, repo: REPO, now: NOW, fire: async (i) => fired.push(i) });
  assert(rw.log[0][0] === 'create' && rw.log[1][0] === 'pin', 'a main event creates and pins the Merge list issue');
  assert(rw.log.some((x) => x[0] === 'comment' && x[2].includes('NOT READY: workers idle')), 'and posts the dead-man alert when work waited 90 idle minutes');
  assert(fired.join() === 'PR #60' && r2.fireResult === 'fired PR #60', 'and fires the first item');
  const nofire = fake();
  const r3 = await d.run({ api: nofire.api, repo: REPO, now: NOW, fire: null });
  assert(/skipped: no FIRE_TOKEN secret yet \(would have fired PR #60\)/.test(r3.fireResult), 'without the token it logs that it skipped');
  const pinFails = fake({ pin: async () => { throw new Error('no GraphQL'); } });
  const notes = [];
  await d.run({ api: pinFails.api, repo: REPO, now: NOW, log: (l) => notes.push(l) });
  assert(notes.some((l) => /could not pin the Merge list issue \(#1\)/.test(l)), 'a failed pin is logged, not dropped');

  // ---------- the workflow ----------
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'dispatch.yml'), 'utf8');
  const job = (name) => { const i = yml.indexOf(`\n  ${name}:\n`); const j = yml.indexOf('\n  ', i + 3 + name.length) ; const rest = yml.slice(i + 1); const next = rest.slice(1).search(/\n  [a-z]+:\n/); return next < 0 ? rest : rest.slice(0, next + 1); };
  const scan = job('scan');
  const dispatch = job('dispatch');
  assert(!/pull_request_target/.test(yml.replace(/^#.*$/gm, '')), 'no pull_request_target trigger');
  for (const ev of ['workflow_run:', 'pull_request:', 'pull_request_review:', 'issues:', 'push:', "cron: '*/10 * * * *'"]) assert(yml.includes(ev), `triggers on ${ev}`);
  assert(/workflows: \[CI\]/.test(yml) && /^name: CI$/m.test(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')), 'workflow_run names the CI workflow');
  assert(/^permissions:\n  contents: read\n/m.test(yml), 'the default token is read-only');
  assert(/if: github\.event_name == 'pull_request' \|\| github\.event_name == 'pull_request_review'/.test(scan) && !/issues: write/.test(scan) && !/secrets\./.test(scan) && !/environment:/.test(scan) && /writes: false/.test(scan),
    'the PR-event job is read-only: no issues write, no secrets, no environment');
  assert(/if: github\.event_name != 'pull_request' && github\.event_name != 'pull_request_review'/.test(dispatch) && /environment: worker-fire/.test(dispatch) && /issues: write/.test(dispatch),
    'only the main-event job writes, and it takes the fire token from the worker-fire environment');
  assert((yml.match(/secrets\./g) || []).length === 1 && dispatch.includes('secrets.FIRE_TOKEN'), 'FIRE_TOKEN is the only secret, used only in the main-event job');
  assert((yml.match(/^\s+persist-credentials: false$/gm) || []).length === 2 && (yml.match(/uses: actions\/checkout@/g) || []).length === 2, 'no checkout keeps credentials');

  const worker = fs.readFileSync(path.join(__dirname, '..', 'docs', 'WORKER.md'), 'utf8').replace(/\s+/g, ' ');
  assert(worker.includes('Each checks GitHub for work first and exits before reading anything if there\'s none.') && worker.includes('print "WORKER <X>: idle exit" and end. Read nothing else.') && worker.includes('`.github/scripts/dispatch.js` applies these same rules in CI'),
    'docs/WORKER.md holds step 0 and names the dispatcher as its CI copy');

  process.stdout.write(`\ndispatch: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
