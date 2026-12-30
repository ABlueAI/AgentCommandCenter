'use strict';
// Run: node app/composer/lane-pr-facts.test.js
// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): the read behind "may the app mark this lane's PR ready",
// with a stand-in GitHub (no network) and real git in a throwaway clone.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createLanePrReader, QUERIES } = require('./lane-pr-facts');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const REPO = 'ABlueAI/AgentCommandCenter';
const at = (min) => new Date(Date.parse('2026-12-28T13:00:00Z') + min * 60000).toISOString().replace('.000Z', 'Z');
const user = (login) => ({ __typename: 'User', login });
const bot = (login) => ({ __typename: 'Bot', login });
const AGENT = user('ABlueAgent'), BLUE = user('ABlueAI'), CODEX = bot('chatgpt-codex-connector');
const inside = (nodes, more = false) => ({ pageInfo: { hasNextPage: more }, nodes });
const edit = (who, min) => ({ editedAt: at(min), editor: who });
const says = (author, body, min, edits = [], over = {}) => ({ author, body, createdAt: at(min), lastEditedAt: edits.length ? edits[edits.length - 1].editedAt : null,
  userContentEdits: inside(edits), ...over });
const inline = (...a) => ({ ...says(...a), state: 'SUBMITTED', publishedAt: at(a[2]) });
const thread = (isResolved, ...nodes) => ({ isResolved, comments: inside(nodes) });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-pr-facts-'));
const gitIn = (cwd) => (args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 20000, windowsHide: true,
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

(async () => {
  // origin: main m1..m3; the lane's branch: work, a clean merge of main, a clean merge again (head).
  const origin = path.join(root, 'origin');
  const clone = path.join(root, 'clone');
  fs.mkdirSync(origin);
  const g = (...args) => { const r = gitIn(origin)(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const write = (f, text) => fs.writeFileSync(path.join(origin, f), text);
  const commit = (f, text) => { write(f, text); g('add', '-A'); g('commit', '-q', '-m', f); return g('rev-parse', 'HEAD'); };
  g('init', '-q', '-b', 'main');
  g('config', 'uploadpack.allowAnySHA1InWant', 'true');
  g('config', 'core.autocrlf', 'false');
  commit('a.txt', 'a\n');
  g('switch', '-q', '-c', 'claude/lane');
  const work = commit('lane.txt', 'lane\n');
  g('switch', '-q', 'main'); commit('b.txt', 'b\n');
  g('switch', '-q', 'claude/lane'); g('merge', '-q', '--no-edit', 'main'); const merged1 = g('rev-parse', 'HEAD');
  g('switch', '-q', 'main'); const main = commit('c.txt', 'c\n');
  g('switch', '-q', 'claude/lane'); g('merge', '-q', '--no-edit', 'main'); const HEAD = g('rev-parse', 'HEAD');
  const cloned = gitIn(root)(['clone', '-q', '--single-branch', '-b', 'main', origin, clone]);
  if (cloned.status !== 0) throw new Error(cloned.stderr);
  const refs = () => gitIn(clone)(['for-each-ref']).stdout + fs.existsSync(path.join(clone, '.git', 'FETCH_HEAD'));

  const lane = { pr_number: 7, branch: 'claude/lane' };
  const world = () => ({
    main, updatedAt: at(50),
    pr: { number: 7, state: 'OPEN', isDraft: true, baseRefName: 'main', headRefName: 'claude/lane', headRefOid: HEAD, isCrossRepository: false, mergeable: 'MERGEABLE', body: '## TLDR', author: AGENT, labels: inside([{ name: 'sensitive' }]) },
    comments: [says(AGENT, 'Independent review (Opus)', 10)], reviews: [], threads: [],
    open: [{ number: 7, isDraft: true, isCrossRepository: false, headRefOid: HEAD, author: AGENT, labels: inside([]) }],
    runs: [{ name: 'App tests', status: 'completed', conclusion: 'success', app: { id: 15368 } }],
    statuses: [], rules: [{ type: 'deletion' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'App tests', integration_id: 15368 }] } }],
    activity: [{ after: HEAD, activity_type: 'push', actor: { login: 'ABlueAgent' } }],
    files: [{ filename: 'lane.txt' }],
  });
  const KIND = Object.fromEntries(Object.entries(QUERIES).map(([k, q]) => [q, k]));
  const reply = (data, over = {}) => ({ status: 200, headers: new Headers(), message: '', data, ...over });

  async function read(change = () => {}, over = {}) {
    const w = world();
    change(w);
    const asked = [];
    const call = async (p, body) => {
      const what = body ? KIND[body.query] : p.replace(`/repos/${REPO}`, '').split('?')[0].replace(HEAD, 'HEAD');
      asked.push(body ? { what, body } : { what, path: p });
      const special = w.on && w.on(what, asked.filter((a) => a.what === what).length, p, body);
      if (special instanceof Error) throw special;
      if (special) return reply(special.data, special);
      const page = p.includes('page=') ? Number(/[?&]page=(\d+)/.exec(p)?.[1] || 1) : 1;
      const cut = (all) => all.slice((page - 1) * 100, page * 100);
      if (what === 'head') return reply({ data: { repository: { main: { target: { oid: w.main } }, pullRequest: { ...w.pr, updatedAt: w.updatedAt } } } });
      if (body) {
        const size = Number(/first: (\d+), after/.exec(body.query)[1]);
        const from = Number(body.variables.after || 0);
        const items = { pageInfo: { hasNextPage: w[what].length > from + size, endCursor: String(from + size) }, nodes: w[what].slice(from, from + size) };
        return reply({ data: { repository: what === 'open' ? { items } : { on: { items } } } });
      }
      if (what.endsWith('/check-runs')) return reply({ total_count: w.runs.length, check_runs: cut(w.runs) });
      if (what.endsWith('/status')) return reply({ total_count: w.statuses.length, statuses: cut(w.statuses) });
      if (what === '/rules/branches/main') return reply(cut(w.rules));
      if (what === '/activity') return reply(w.activity);
      if (/^\/pulls\/\d+\/files$/.test(what)) return reply(cut(w.files));
      return reply({}, { status: 404, message: 'Not Found' });
    };
    let given = null;
    const reader = createLanePrReader({ call, login: async () => 'ABlueAgent', git: async (a) => gitIn(clone)(a),
      mergeOrder: async (i) => { given = i; return { state: 'clean', by: 'git', head: i.head, main: i.main }; }, ...over });
    try { return { ...(await reader.read({ repo: REPO, lane, app_hold: false, ...over.input })), asked, given: () => given }; } catch (e) { return { threw: e, asked }; }
  }
  const whyOf = (r, part) => (r.unread.find((u) => u.part === part) || {}).why;

  console.log('--- everything read ---');
  const before = refs();
  let r = await read();
  eq(r.unread, [], 'nothing is unread');
  eq(r.facts.pr, { number: 7, state: 'open', draft: true, base: 'main', branch: 'claude/lane', from_this_repo: true, author: 'ABlueAgent', head_sha: HEAD, pushed_by: 'ABlueAgent', labels: ['sensitive'], body: '## TLDR' }, 'the PR');
  eq(r.facts.ci, { sha: HEAD, required: ['App tests'], runs: [{ name: 'App tests', status: 'completed', conclusion: 'success' }], statuses: [] }, 'CI, with main\'s own required checks');
  eq(r.facts.comments, [{ author: 'ABlueAgent', at: at(10), edited_at: null, body: 'Independent review (Opus)', editors: [] }], 'a comment nobody edited');
  eq(r.facts.same_content, [merged1, work], 'the heads before two clean merges of main');
  eq([r.facts.login, r.facts.lane, r.facts.app_hold, r.facts.open_findings], ['ABlueAgent', lane, false, 0], 'the account, the lane, the hold and the findings');
  eq(r.facts.merge_order, { state: 'clean', by: 'git', head: HEAD, main, main_sha: main }, 'the merge-order answer, with main as it is at the end');
  eq([r.given().number, r.given().mergeable, r.given().ready, await r.given().files(7)], [7, true, [], ['lane.txt']], 'and what it was given: a draft is not a ready PR');
  eq(refs(), before, 'the fetch moved no branch and no FETCH_HEAD in the clone');
  assert(r.asked.every((a) => !a.body || /^query\(/.test(a.body.query)) && Object.values(QUERIES).every((q) => !/mutation/i.test(q)), 'every POST is a fixed query, none a mutation');

  console.log('--- who said it, and who edited it ---');
  r = await read((w) => {
    w.comments = [says(AGENT, 'one', 1, [edit(AGENT, 1), edit(BLUE, 5)]), says(CODEX, 'two', 2), says(null, 'three', 3),
      says(AGENT, 'four', 4, [edit(null, 6)]), says(AGENT, 'five', 5, [], { lastEditedAt: at(7) }), says(AGENT, 'six', 6, [], { userContentEdits: inside([edit(AGENT, 8)], true), lastEditedAt: at(8) }),
      says(AGENT, 'seven', 7, [], { userContentEdits: null }), says(AGENT, 'eight', 8, [edit(BLUE, 9)], { lastEditedAt: null })];
    w.reviews = [{ ...says(BLUE, '', 0), state: 'APPROVED', submittedAt: at(9) }, { ...says(AGENT, 'not sent', 0), state: 'PENDING', submittedAt: null }];
  });
  eq(r.facts.comments.map((c) => [c.author, c.at, c.edited_at, c.editors]), [
    ['ABlueAgent', at(1), at(5), ['ABlueAgent', 'ABlueAI']], ['chatgpt-codex-connector[bot]', at(2), null, []], ['ghost', at(3), null, []],
    ['ABlueAgent', at(4), at(6), null], ['ABlueAgent', at(5), at(7), null], ['ABlueAgent', at(6), at(8), null], ['ABlueAgent', at(7), null, []],
    ['ABlueAgent', at(8), at(9), ['ABlueAI']], ['ABlueAI', at(9), null, []]],
  'an app gets its "[bot]", an unknown editor or a cut history is null, an approval with no text counts, an unsent review does not');

  console.log('--- long lists ---');
  r = await read((w) => { w.comments = Array.from({ length: 120 }, (_, i) => says(AGENT, `c${i}`, i)); w.runs = Array.from({ length: 130 }, (_, i) => ({ ...w.runs[0], name: `r${i}` })); });
  eq([r.facts.comments.length, r.facts.comments[119].body, r.facts.ci.runs.length], [120, 'c119', 130], 'every page is read');
  r = await read((w) => { w.on = (what) => (what.endsWith('/check-runs') ? { data: { total_count: 2, check_runs: w.runs } } : null); });
  assert(r.facts.ci === null && /missing/.test(whyOf(r, 'ci')), 'fewer checks than GitHub counts: CI is unread, not shorter');
  r = await read((w) => { w.pr.labels = inside([{ name: 'x' }], true); });
  assert(r.facts.pr === null && /longer/.test(whyOf(r, 'pr')), 'a label list that goes on: the PR is unread, never a part of its labels');
  r = await read((w) => { w.on = (what) => (what === 'comments' ? { data: { data: { repository: { on: { items: { pageInfo: { hasNextPage: true, endCursor: 'same' }, nodes: [] } } } } } } : null); });
  assert(r.facts.comments === null && r.asked.filter((a) => a.what === 'comments').length === 2, 'a list that never moves on is given up');

  console.log('--- Codex\'s findings ---');
  const finding = inline(CODEX, 'P2', 1);
  const open = async (...threads) => (await read((w) => { w.threads = threads; })).facts.open_findings;
  eq(await open(thread(false, finding)), 1, 'one nobody answered is open');
  eq(await open(thread(true, finding)), 0, 'a resolved one is not');
  eq(await open(thread(false, finding, inline(AGENT, 'Fixed', 2))), 0, 'one an agent answered is not');
  eq(await open(thread(false, finding, inline(AGENT, 'Fixed', 2), inline(CODEX, 'Still there', 3))), 1, 'one Codex took up again is');
  eq(await open(thread(false, finding, inline(user('stranger'), 'Fixed', 2))), 1, 'an answer by anyone else doesn\'t count');
  eq(await open(thread(false, finding, inline(AGENT, 'Fixed', 2, [edit(user('stranger'), 3)]))), 1, 'nor an agent\'s that someone else edited');
  eq(await open(thread(false, finding, { ...inline(AGENT, 'Fixed', 2), state: 'PENDING', publishedAt: null })), 1, 'nor one that was never sent');
  eq(await open(thread(false, inline(user('chatgpt-codex-connector'), 'P2', 1))), 0, 'a person with the app\'s name is not Codex');
  r = await read((w) => { w.threads = [{ isResolved: false, comments: inside([finding], true) }]; });
  assert(r.facts.open_findings === null && r.facts.comments === null && /longer/.test(whyOf(r, 'threads')), 'a thread that goes on is unread, never cut');
  r = await read((w) => { w.threads = [thread(false, finding, inline(BLUE, 'wait', 60))]; });
  eq(r.facts.comments.map((c) => c.author), ['chatgpt-codex-connector[bot]', 'ABlueAgent', 'ABlueAI'], 'inline comments are among the comments, by time');
  assert(r.facts.comments.some((c) => c.author === 'ABlueAI' && c.body === 'wait'), 'so Blue\'s word in a thread is seen');

  console.log('--- CI and the push ---');
  r = await read((w) => { w.runs.push({ name: 'App tests', status: 'completed', conclusion: 'success', app: { id: 1 } }); });
  eq(r.facts.ci.runs.map((x) => x.name), ['App tests', 'App tests (not the required app\'s)'], 'a check of the same name from another app is not the required one');
  r = await read((w) => { w.statuses = [{ context: 'x', state: 'pending' }]; w.rules = []; });
  assert(/ref=refs%2Fheads%2Fclaude%2Flane&/.test(r.asked.find((a) => a.what === '/activity').path), 'the push is looked up on the PR\'s own branch');
  eq([r.facts.ci.statuses, r.facts.ci.required], [[{ context: 'x', state: 'pending' }], []], 'statuses are passed on, and no required check is said as none');
  r = await read((w) => { w.statuses = [{ context: 'App tests', state: 'success' }]; });
  eq(r.facts.ci.statuses[0].context, 'App tests (not the required app\'s)', 'nor is a status with its name');
  r = await read((w) => { w.on = (what) => (what.endsWith('/status') ? { data: { total_count: 1, statuses: [] } } : null); });
  assert(r.facts.ci === null && /statuses are missing/.test(whyOf(r, 'ci')), 'a short list of statuses is unread');
  r = await read((w) => { w.activity[0].actor.login = 'stranger'; });
  eq([r.facts.pr.author, r.facts.pr.pushed_by], ['ABlueAgent', 'stranger'], 'who pushed is not who opened it');
  r = await read((w) => { w.activity[0].after = work; });
  assert(r.facts.pr.pushed_by === null && /push of the latest head/.test(whyOf(r, 'pushed_by')), 'a head whose push isn\'t listed: the pusher is unknown');
  r = await read((w) => { w.pr.isCrossRepository = true; }, { git: async () => { throw new Error('git was run'); } });
  assert(r.facts.pr.from_this_repo === false && r.facts.pr.pushed_by === null && !r.asked.some((a) => a.what === '/activity') && r.facts.merge_order === null && r.facts.same_content === null && !r.unread.some((u) => /git could/.test(u.why)), 'a fork\'s PR is said to be one; its branch is not looked up here and its commits are not fetched');

  console.log('--- the other PRs ---');
  r = await read((w) => {
    w.open = [...Array.from({ length: 60 }, (_, i) => ({ number: 100 + i, isDraft: i > 0, isCrossRepository: false, headRefOid: main, author: bot('dependabot'), labels: inside([{ name: 'l' }]) })),
      { number: 300, isDraft: false, isCrossRepository: true, headRefOid: 'f'.repeat(40), author: null, labels: inside([]) }];
    w.pr.mergeable = 'UNKNOWN'; w.files = [{ filename: 'new', previous_filename: 'old' }];
  });
  eq(r.given().ready, [{ number: 100, head_sha: main, author: 'dependabot[bot]', labels: ['l'], from_this_repo: true }, { number: 300, head_sha: 'f'.repeat(40), author: 'ghost', labels: [], from_this_repo: false }], 'every ready PR of both pages, drafts left out');
  eq([r.given().mergeable, await r.given().files(9), r.unread], [undefined, ['new', 'old'], []], 'GitHub\'s "unknown" is no answer, a moved file counts under both names, and a fork\'s commit is not fetched');
  r = await read((w) => { w.files = Array.from({ length: 3000 }, (_, i) => ({ filename: `f${i}` })); });
  let cutOff = null;
  try { await r.given().files(7); } catch (e) { cutOff = e; }
  assert(cutOff && /more files than GitHub lists/.test(cutOff.message), 'a list of files that GitHub may have cut is refused');
  r = await read(undefined, { mergeOrder: async () => ({ state: 'unread', why: 'x' }) });
  assert(whyOf(r, 'merge_order'), 'a merge-order check with no answer is named for Logs too');
  r = await read((w) => { w.on = (what) => (what === 'open' ? { status: 502, data: {} } : null); });
  assert(r.facts.merge_order === null && whyOf(r, 'ready_prs') === 'GitHub answered 502' && r.given() === null, 'unread ready PRs: no merge-order answer at all');

  console.log('--- merges of main ---');
  const sameOf = async (sha) => (await read((w) => { w.pr.headRefOid = sha; w.activity[0].after = sha; })).facts.same_content;
  g('switch', '-q', 'claude/lane'); const more = commit('lane.txt', 'lane 2\n');
  eq(await sameOf(more), [], 'a commit of its own: no earlier head counts');
  g('switch', '-q', '-c', 'evil', HEAD); g('switch', '-q', 'main'); const main4 = commit('d.txt', 'd\n'); g('switch', '-q', 'evil');
  g('merge', '-q', '--no-commit', '--no-ff', 'main'); write('lane.txt', 'slipped in\n'); g('add', '-A'); g('commit', '-q', '-m', 'Merge main');
  const evil = g('rev-parse', 'HEAD');
  const sameAt = async (sha, m) => (await read((w) => { w.main = m; w.pr.headRefOid = sha; w.activity[0].after = sha; })).facts.same_content;
  eq(await sameAt(evil, main4), [], 'a merge of main with a change slipped in: none');
  eq(await sameAt(HEAD, work), [], 'a merge of something that isn\'t on main: none');
  g('switch', '-q', '-c', 'clash', work); write('b.txt', 'mine\n'); g('add', '-A'); g('commit', '-q', '-m', 'b');
  gitIn(origin)(['merge', '-q', '--no-edit', 'main']); write('b.txt', 'both\n'); g('add', '-A'); g('commit', '-q', '-m', 'Merge main');
  eq(await sameAt(g('rev-parse', 'HEAD'), main4), [], 'a merge with a conflict: none, since its resolution can\'t be judged here');
  r = await read(undefined, { git: async () => { throw Object.assign(new Error('spawn'), { code: 'ENOENT' }); } });
  assert(r.facts.same_content === null && whyOf(r, 'same_content') === 'git could not run (ENOENT)' && whyOf(r, 'git_fetch') === 'git could not run (ENOENT)' && r.given() !== null, 'no git: said, null, and the merge-order check still gets its turn (it has a fallback)');

  r = await read((w) => { w.open.push({ ...w.open[0], number: 8, isDraft: false, headRefOid: 'e'.repeat(40) }); });
  eq(whyOf(r, 'git_fetch'), 'git fetch answered 128: GitHub no longer has one of the commits', 'a failed fetch says what kind of fault it was');
  for (const [stderr, says1] of [["fatal: Authentication failed for 'https://x@y/'", 'GitHub refused the sign-in'], ["fatal: unable to access 'https://x@y/': Could not resolve host", 'GitHub was not reached']]) {
    r = await read(undefined, { git: async () => ({ status: 128, stdout: '', stderr }) });
    eq(whyOf(r, 'git_fetch'), `git fetch answered 128: ${says1}`, `${says1}, without git's own words`);
  }

  console.log('--- a part that can\'t be read ---');
  for (const [what, part, key] of [['threads', 'threads', 'open_findings'], ['comments', 'comments', 'comments'], ['reviews', 'comments', 'comments'], ['/commits/HEAD/check-runs', 'ci', 'ci'], ['/commits/HEAD/status', 'ci', 'ci'], ['/rules/branches/main', 'ci', 'ci']]) {
    r = await read((w) => { w.on = (x) => (x === what ? { status: 404, message: 'words of theirs', data: {} } : null); });
    assert(r.facts[key] === null && whyOf(r, part) === 'GitHub answered 404' && r.facts.pr.number === 7 && r.asked.filter((a) => a.what === what).length === 1, `${what}: null and named, the rest is read, nothing is tried twice`);
  }
  r = await read((w) => { w.on = (x) => (x === 'threads' ? { status: 500, data: {} } : null); });
  assert(r.facts.comments === null, 'without the threads the comments are unread too: Blue\'s word may be in one');
  r = await read((w) => { w.on = (x) => (x === 'head' ? { data: { errors: [{ type: 'NOT_FOUND', message: 'words of theirs' }], data: null } } : null); });
  assert(r.facts.pr === null && r.facts.merge_order === null && whyOf(r, 'pr') === 'GitHub answered with an error (NOT_FOUND)' && r.asked.length === 1, 'no PR: nothing else is asked, and GitHub\'s words aren\'t repeated');
  r = await read((w) => { w.on = (x) => (x === 'comments' ? { data: { errors: [{ type: 'SOMETHING' }], data: { repository: { on: { items: inside([]) } } } } } : null); });
  assert(r.facts.comments === null, 'an answer that comes with an error is not used');
  r = await read((w) => { w.on = (x) => (x === 'comments' ? Object.assign(new Error('secret words'), { code: 'no_answer' }) : null); });
  eq(whyOf(r, 'comments'), 'it could not be read (no_answer)', 'no answer is named by its code only');
  r = await read(undefined, { login: async () => { throw new Error('x'); } });
  assert(r.facts.login === null && whyOf(r, 'account'), 'an unread account is null');
  r = await read(undefined, { input: { app_hold: undefined } });
  eq(r.facts.app_hold, null, 'an app hold that wasn\'t given is unknown, not "no"');
  r = await read(undefined, { mergeOrder: async () => { throw new Error('x'); } });
  assert(r.facts.merge_order === null && whyOf(r, 'merge_order'), 'a fault in the merge-order check is named');

  console.log('--- a rate limit, and a PR that moves ---');
  for (const [name, answer] of [['429', { status: 429, message: 'slow down' }], ['403 with none left', { status: 403, headers: new Headers({ 'x-ratelimit-remaining': '0' }) }], ['403 with a wait', { status: 403, headers: new Headers({ 'retry-after': '60' }) }],
    ['403 that says so', { status: 403, message: 'You have exceeded a secondary rate limit' }], ['GraphQL\'s, with a 200', { data: { errors: [{ type: 'RATE_LIMITED' }] } }],
    ['GraphQL\'s other type', { data: { errors: [{ type: 'RATE_LIMIT', code: 'graphql_rate_limit' }] } }], ['GraphQL\'s, in words only', { data: { errors: [{ message: 'You have exceeded a secondary rate limit' }] } }],
    ['GraphQL\'s, in the headers only', { data: { errors: [{ message: 'x' }] }, headers: new Headers({ 'x-ratelimit-remaining': '0' }) }], ['a 200 with a message alone', { data: { message: 'm' }, message: 'secondary rate limit' }]]) {
    r = await read((w) => { w.on = (x) => (x === 'comments' ? { data: {}, ...answer } : null); });
    assert(r.threw && [403, 429].includes(r.threw.status) && r.threw.headers && r.asked[r.asked.length - 1].what === 'comments', `a rate limit (${name}) ends the read at once`);
  }
  // As lane-pr-ready.js's mergeOrder does when git can't run: it catches whatever `files` throws.
  r = await read((w) => { w.on = (x) => (x === '/pulls/9/files' ? { status: 429, data: {} } : null); }, { mergeOrder: async (i) => { try { await i.files(9); } catch { /* its own answer */ } return { state: 'unread', why: 'x' }; } });
  assert(r.threw && r.threw.status === 429 && r.asked[r.asked.length - 1].what === '/pulls/9/files', 'one met inside the merge-order check ends the read too, with no call after it');
  r = await read((w) => { w.on = (x) => (x === 'comments' ? { data: { data: { repository: { on: { items: inside([]) } } } }, headers: new Headers({ 'x-ratelimit-remaining': '0' }) } : null); });
  assert(!r.threw && r.facts.comments.length === 0, 'a good answer that used up the last call is still an answer');
  r = await read(undefined, { login: async () => { throw Object.assign(new Error('x'), { status: 429, headers: null }); } });
  assert(r.threw && r.threw.status === 429 && r.asked.length === 0, 'one named to the account\'s read does too');
  r = await read((w) => { w.on = (x) => (x === 'comments' ? { status: 403, message: 'Resource not accessible', data: {} } : null); });
  eq(whyOf(r, 'comments'), 'GitHub answered 403', 'a 403 about access is no rate limit');
  for (const [name, change] of [['a new head', (w) => { w.pr = { ...w.pr, headRefOid: work }; }], ['a new word', (w) => { w.updatedAt = at(51); }]]) {
    r = await read((w) => { w.on = (x, n) => { if (x === 'head' && n === 2) change(w); return null; }; });
    assert(r.threw && r.threw.code === 'moved' && !r.facts, `${name} during the read: no facts`);
  }
  r = await read((w) => { w.on = (x, n) => { if (x === 'head' && n === 2) w.main = work; return null; }; });
  assert(r.facts.merge_order.main_sha === work && r.facts.merge_order.main === main, 'a main that moved: the check shows as run on an earlier one');
  r = await read((w) => { w.on = (x, n) => (x === 'head' && n === 2 ? { status: 500, data: {} } : null); });
  assert(r.facts.pr === null && whyOf(r, 'pr_again') === 'GitHub answered 500', 'a second look that fails leaves the PR unread');

  console.log('--- what it is given ---');
  for (const input of [{ repo: 'AgentCommandCenter' }, { repo: 'a/..' }, { lane: null }, { lane: { pr_number: 0, branch: 'x' } }]) {
    r = await read(undefined, { input });
    assert(r.threw instanceof TypeError && r.asked.length === 0, `refused before any call: ${JSON.stringify(input)}`);
  }
  let threw = null;
  try { createLanePrReader({}); } catch (e) { threw = e; }
  assert(threw instanceof TypeError, 'a reader without its parts is refused');
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e.stack}\n`); failed += 1; }).finally(() => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { process.stderr.write(`could not remove ${root}: ${e.code}\n`); }
  console.log(`\nlane-pr-facts: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
