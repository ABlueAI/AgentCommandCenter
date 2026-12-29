'use strict';
// Run: node app/composer/merge-list-read.test.js
//
// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): what the READY TO MERGE list is worked out from is read whole
// or not at all. GitHub is a stand-in that answers the reader's real requests; git is the real one, on a
// repository made here.

const fs = require('node:fs');
const path = require('node:path');
const { createMergeListReader, QUERIES } = require('./merge-list-read.js');
const { mergeList } = require('./merge-list.js');
const { REPO } = require('../commander-read.js');

let passed = 0, failed = 0;
function assert(cond, label, got) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); } else { failed++; console.log(`  ✗ FAIL: ${label}${got === undefined ? '' : ` (got ${JSON.stringify(got).slice(0, 600)})`}`); }
}

const { git, must, clone, p2, p4, shaOf, MAIN, HEAD, refsBefore, at, AGENT, CODEX, said, edit, edits, verdict, pass, NOTICE, pull, github, commit } = require('../test-helpers/merge-list-github.js');

const gitHere = async (args) => git(clone, args);
async function read(prs, o = {}) {
  const hub = github(prs, o);
  const reader = createMergeListReader({ repo: o.repo || REPO, fetch: hub.fetch, git: o.git || gitHere, now: () => Date.parse(at(100)) });
  const { details } = reader;
  const got = { asked: hub.asked };
  reader.details = async (rows) => { try { return (got.input = await details(rows)); } catch (e) { got.reason = e.reason || e.stack; throw e; } };
  got.list = await mergeList(reader);
  return got;
}
const only = (got, n) => got.input && got.input.prs.find((p) => p.number === n);

(async () => {
  // ---------- the whole way: read, then the rules ----------
  const all = Object.keys(HEAD).map(Number).filter((n) => n !== 4);
  const pushes = (n, before) => [{ after: HEAD[n], timestamp: at(10), actor: { login: 'ABlueAgent' } }, { after: shaOf(before), timestamp: at(5), actor: { login: 'ABlueAgent' } }];
  {
    const prs = [...all.map((n) => pull(n, n === 12 ? { labels: ['waits-for-merge'] } : n === 2 ? { pushes: pushes(2, p2) } : {})), pull(4, { pushes: pushes(4, p4).slice(0, 1) })];
    const r = await read(prs);
    const l = r.list;
    assert(l.ok && r.input.main_sha === MAIN && l.read_at === at(100), 'the list is worked out from what was read', [l, r.reason]);
    // AGENTS.md is a sensitive path, so #4 needs a security check; #6 conflicts with main; #7 with #1 and #12 waits;
    // #3 changed #2's line; #9 needs a folder where #8 has a file; #11 adds to a folder #10 moves.
    assert(l.ready.join() === '1,2,5,8,10', 'exactly the PRs that can be merged in any order are ready', l);
    const why = (n) => (l.not_ready.find((x) => x.number === n) || { why: [] }).why.join('; ');
    assert(/waits for #2,/.test(why(3)) && /waits for #1,/.test(why(7)) && /waits for #8,/.test(why(9)) && /waits for #10,/.test(why(11)), 'each conflict git finds holds the later PR', l.not_ready);
    assert(/conflicts with main/.test(why(6)) && /security check: none/.test(why(4)) && /waits-for-merge/.test(why(12)), 'the other reasons are the rules\' own', l.not_ready);
    const { merges } = r.input;
    assert(merges.pairs.length === 45 && !merges.pairs.some((p) => [p.a, p.b].includes(6) || [p.a, p.b].includes(12)), 'a pair for every two that are clean with main and don\'t wait', merges.pairs.length);
    // The shortcut for PRs with no file in common, checked against git's own answer for every pair.
    const commitOf = (n) => { const [tree] = git(clone, ['merge-tree', '--write-tree', MAIN, HEAD[n]]).stdout.split('\n'); return must(clone, ['-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit-tree', tree, '-p', MAIN, '-p', HEAD[n], '-m', 't']); };
    const made = {};
    const wrong = merges.pairs.filter((p) => (git(clone, ['merge-tree', '--write-tree', (made[p.a] = made[p.a] || commitOf(p.a)), HEAD[p.b]]).status === 0) !== p.clean);
    assert(!wrong.length, 'every pair has the answer git gives', wrong);

    const then = (n) => only(r, n).heads.map((h) => h.then).join();
    assert(then(1) === ',clean', 'a head before a clean merge of main still counts', only(r, 1).heads);
    assert(then(2) === ',conflict', 'so does one before a conflict that was only resolved', only(r, 2).heads);
    assert(then(4) === ',conflict_sensitive', 'a conflict in a sensitive file is said', only(r, 4).heads);
    assert(then(3) === '' && then(5) === '' && then(7) === '', 'a merge that changed more, or no merge, ends it', [then(3), then(5), then(7)]);
    assert(only(r, 2).heads[1].pushed_at === at(5) && only(r, 4).heads[1].pushed_at === at(10), 'an earlier head has its own push\'s time, or the time of the push it came with');
    assert(must(clone, ['for-each-ref']) === refsBefore && !fs.existsSync(path.join(clone, 'FETCH_HEAD')) && !fs.existsSync(path.join(clone, '.git', 'FETCH_HEAD')), 'no branch and no FETCH_HEAD in the clone moved');
    assert(r.asked.every((a) => /^GET https:\/\/api\.github\.com\/repos\/ABlueAI\/AgentCommandCenter\/|^POST https:\/\/api\.github\.com\/graphql$/.test(a)), 'only GitHub is asked, and only its GraphQL address with a POST');
    assert(!/mutation/.test(Object.values(QUERIES).join()), 'no query is a mutation');
  }

  // ---------- one PR's parts ----------
  {
    const talk = Array.from({ length: 120 }, (x, n) => said(AGENT, 21, `note ${n}`));
    const r = await read([pull(1, { ready: null, files: [...Array.from({ length: 130 }, (x, n) => ({ filename: `app/f${n}.js` })), { filename: 'app/new.js', previous_filename: 'AGENTS.md' }],
      comments: [said(AGENT, 20, verdict(HEAD[1])), ...talk, said(CODEX, 30, pass(HEAD[1]), edits(edit(30, CODEX), edit(40, CODEX))),
        said(null, 31, 'gone'), said(AGENT, 32, 'x', edits(edit(33, null))), said(AGENT, 32, 'y', { lastEditedAt: at(34), userContentEdits: { pageInfo: { hasNextPage: true }, nodes: [edit(34, AGENT)] } }), said(AGENT, 32, 'z', { lastEditedAt: at(34), userContentEdits: null })],
      reviews: [{ author: CODEX, body: 'Here are some suggestions.', state: 'COMMENTED', submittedAt: at(25) }, { author: AGENT, body: '', state: 'PENDING', submittedAt: null }],
      threads: [{ isResolved: false, comments: { pageInfo: { hasNextPage: false }, nodes: [{ author: CODEX, state: 'SUBMITTED', createdAt: at(24), publishedAt: at(25) }, { author: AGENT, state: 'SUBMITTED', createdAt: at(26), publishedAt: at(26) }, { author: AGENT, state: 'PENDING', createdAt: at(27), publishedAt: null }] } }],
      runs: [{ name: 'App tests', status: 'completed', conclusion: 'success', app: { id: 8 } }, { name: 'Pester', status: 'completed', conclusion: 'success', app: { id: 7 } }] })]);
    const p = only(r, 1);
    assert(p && p.comments.length === 126 && p.files.length === 131, 'lists are read to their last page', r.reason);
    assert(p.files[130].previous === 'AGENTS.md' && p.files[0].previous === null, 'a moved file keeps its old path');
    const codex = p.comments.find((c) => c.author === 'chatgpt-codex-connector[bot]');
    assert(codex && codex.edited_at === at(40) && codex.editors.join() === 'chatgpt-codex-connector[bot]', 'an app gets its "[bot]", and its edits are read', codex);
    assert(p.comments[0].edited_at === null && p.comments[0].editors.length === 0, 'a comment never edited has no editors');
    assert(p.comments.some((c) => c.author === 'ghost') && p.comments.slice(-3).every((c) => c.editors === null), 'who edited it isn\'t guessed: a deleted account, a longer history, or none given');
    assert(p.reviews.length === 1 && p.threads[0].at === at(25) && p.threads[0].replies.length === 1, 'what was written but not sent isn\'t read', p.threads);
    assert(p.marked_ready_at === null, 'a PR that was opened ready was never marked ready');
    assert(p.ci.runs[0].name !== 'App tests' && /required check has not passed/.test(JSON.stringify(r.list.not_ready)), 'another app\'s check with a required name is not that check', p.ci);
  }

  // ---------- what Blue wrote on another PR or issue ----------
  {
    const his = (min, body, o) => ({ body, createdAt: at(min), lastEditedAt: null, updatedAt: at(min), issue: { number: 770 }, repository: { nameWithOwner: REPO }, ...o });
    const blue = async (all, prs = [pull(1)]) => { const r = await read(prs, { blue: all }); r.pages = r.asked.length - (await read(prs)).asked.length; return r; };
    const r = await blue([his(45, 'Hold #1'), his(46, 'Hold #1', { repository: { nameWithOwner: 'ABlueAI/Other' } })]);
    assert(r.input && JSON.stringify(r.input.blue_elsewhere) === JSON.stringify([{ on: 770, at: at(45), edited_at: null, body: 'Hold #1' }]), 'his words on another PR are read, those in another repository left out', r.input && r.input.blue_elsewhere);
    assert(r.list.ok && !r.list.ready.length && /Blue named it in a comment on #770/.test(r.list.text), 'and hold the PR they name', r.list);
    const old = await blue([his(3, 'Hold #1', { lastEditedAt: at(44), updatedAt: at(44) }), his(4, 'Hold #1')]);
    assert(old.input.blue_elsewhere.length === 1 && old.input.blue_elsewhere[0].edited_at === at(44), 'only what he wrote or edited since the oldest change', old.input.blue_elsewhere);
    const many = Array.from({ length: 200 }, (x, n) => his(n < 60 ? 45 : 1, `note ${n}`));
    const long = await blue(many);
    assert(long.input.blue_elsewhere.length === 60 && long.pages === 1, 'read to the page where they are older than every change, and no further', [long.input.blue_elsewhere.length, long.pages]);
    const early = await blue([his(7, 'Hold #2')], [pull(1), pull(2, { pushes: [{ after: HEAD[2], timestamp: at(10), actor: { login: 'ABlueAgent' } }, { after: shaOf(p2), timestamp: at(5), actor: { login: 'ABlueAgent' } }] })]);
    assert(early.input.blue_elsewhere.length === 1 && /#2: Blue named it/.test(early.list.text), 'a change from before a merge of main counts from its own push', early.list);
    const none = await read([pull(1)], { noBlue: true });
    assert(!none.list.ok && none.list.code === 'bad-response', 'an account GitHub does not give means no list', none.list);
    const endless = await blue(Array.from({ length: 1100 }, (x, n) => his(45, `note ${n}`)));
    assert(!endless.list.ok && /longer than Mako reads/.test(endless.reason), 'more than Mako reads means no list', endless.reason);
    const odd = await blue([his(45, 'x', { issue: null })]);
    assert(!odd.list.ok, 'a comment without its place means no list', odd.list);
    assert(!(await read([])).asked.some((a) => /graphql/.test(a)), 'with no finished PR they are not read');
  }

  // ---------- another repository ----------
  {
    const Other = 'Some.One/My.Repo';
    const r = await read([pull(1)], { repo: Other, blue: [{ body: 'Hold #1', createdAt: at(45), lastEditedAt: null, updatedAt: at(45), issue: { number: 9 }, repository: { nameWithOwner: REPO } }] });
    assert(r.list.ok && r.list.repo === Other && r.list.ready.join() === '1', 'everything is asked of that repository only, and Blue\'s words in this one say nothing about it', [r.list, r.reason]);
    for (const repo of [undefined, 'x', 'a/..', 'a/b/c']) { let threw = false; try { createMergeListReader({ repo, fetch() {}, git() {} }); } catch (e) { threw = e instanceof TypeError; } assert(threw, `no reader for "${repo}"`); }
  }

  // ---------- anything not read whole: no list ----------
  const none = (label, r, code, reason) => assert(!r.list.ok && r.list.code === code && r.list.ready === undefined && (!reason || reason.test(r.reason)), label, [r.list, r.reason]);
  const on = (part, odd) => ({ odd: (url, options) => ((url + (options.body || '')).includes(part) ? odd : null) });
  const parts = ['/git/ref/heads/main', '/rules/branches/main', '/files?', '/reactions?', '/activity?', '/check-runs?', '/status?', 'graphql'];
  for (const part of parts) none(`${part} refused`, await read([pull(1)], on(part, { status: 502, data: {} })), 'http-error');
  for (const part of parts) none(`${part} in another shape`, await read([pull(1)], on(part, { data: null })), 'bad-response');
  none('no answer', await read([pull(1)], on('/files?', { throws: true })), 'network-error');
  none('GitHub names a rate limit', await read([pull(1)], on('/activity?', { status: 403, data: {}, headers: { 'x-ratelimit-remaining': '0' } })), 'rate-limited');
  none('GraphQL names one with a 200', await read([pull(1)], on('graphql', { data: { errors: [{ type: 'RATE_LIMITED', message: 'x' }] } })), 'rate-limited');
  none('GraphQL gives a part and an error', await read([pull(1)], on('graphql', { data: { errors: [{ type: 'NOT_FOUND' }], data: { repository: {} } } })), 'bad-response');
  none('fewer checks than GitHub counts', await read([pull(1)], { count: 9 }), 'bad-response', /checks are missing/);
  none('a main with no required checks', await read([pull(1)], { rules: [{ type: 'deletion' }] }), 'bad-response', /`main` requires/);
  none('the push of the latest head isn\'t listed', await read([pull(1, { pushes: [{ after: HEAD[2], timestamp: at(1), actor: { login: 'ABlueAgent' } }] })]), 'bad-response', /the push of #1's latest head/);
  none('a push before the PR was read', await read([pull(1, { nowHead: HEAD[2] })]), 'bad-response', /#1 changed/);
  none('a PR closed meanwhile', await read([pull(1), pull(7)], { gone: 7 }), 'bad-response', /#7 changed/);
  none('main moved meanwhile', await read([pull(1)], { mainMoves: true }), 'bad-response', /`main` moved/);
  const badGit = (name, answer) => ({ git: async (a) => (a.includes(name) ? answer : gitHere(a)) });
  for (const name of ['fetch', 'rev-list', 'merge-base', 'merge-tree', 'commit-tree', 'diff']) none(`git ${name} fails`, await read([pull(1), pull(7)], badGit(name, { status: 128, stdout: '' })), 'bad-response', /git [\w-]+ answered 128/);
  none('git isn\'t there', await read([pull(1)], { git: async () => { throw new Error('secret words'); } }), 'bad-response', /^git could not run$/);
  none('git merge-tree gives no tree', await read([pull(1)], badGit('merge-tree', { status: 0, stdout: '' })), 'bad-response', /gave no answer/);
  assert((await read([], {})).list.text === 'Nothing is ready to merge.\nMerge order: none; any order: none', 'no finished PR at all is said in words');

  // ---------- Codex's quota: its last word on any PR ----------
  const spent = (o) => pull(1, { comments: [said(AGENT, 20, verdict(HEAD[1])), said(CODEX, 50, NOTICE)], reactions: [], ...o });
  const bot = { login: 'chatgpt-codex-connector[bot]' };
  const word = async (o) => (await read([spent()], o)).input.codex_last_word_at;
  {
    const quiet = await read([pull(1)]);
    assert(quiet.input.codex_last_word_at === null && !quiet.asked.some((a) => /issues\/comments|pulls\/comments/.test(a)), 'without a usage-limit notice it isn\'t read');
    assert(await word({ said: [{ user: bot, updated_at: at(55), body: NOTICE }, { user: { login: 'ABlueAgent' }, updated_at: at(56), body: 'x' }] }) === null, 'another notice, or an agent\'s words, are not its last word');
    assert(await word({ said: [{ user: bot, updated_at: at(60), body: pass(HEAD[2]) }] }) === at(60), 'a pass on another PR is');
    assert(await word({ inline: [{ user: bot, updated_at: at(61), body: 'P2' }] }) === at(61), 'so is a finding');
    // Found on the real repository (2026-12-29): a notice days old, and over 1,000 comments since.
    const many = Array.from({ length: 1500 }, (x, n) => ({ user: { login: 'ABlueAgent' }, updated_at: at(60 + n), body: 'x' }));
    const long = await read([spent()], { said: [{ user: bot, updated_at: at(58), body: pass(HEAD[2]) }, ...many, { user: bot, updated_at: at(1400), body: pass(HEAD[2]) }] });
    assert(long.list.ok && long.input.codex_last_word_at === at(1400) && long.asked.filter((a) => /issues\/comments/.test(a)).length === 2, 'an old notice with many comments since is read only down to its newest word', [long.list, long.reason]);
    none('more comments than Mako reads, and no word yet', await read([spent()], { said: Array.from({ length: 2100 }, (x, n) => ({ user: { login: 'ABlueAgent' }, updated_at: at(60 + n), body: 'x' })) }), 'bad-response', /longer than Mako reads/);
    const reviewed = (author, min, more = false) => ({ updatedAt: at(70), reviews: { pageInfo: { hasPreviousPage: more }, nodes: [{ author, submittedAt: at(min) }] } });
    assert(await word({ reviewed: [...Array.from({ length: 60 }, () => reviewed(AGENT, 65)), reviewed(CODEX, 62)] }) === at(62), 'and a review, on whatever page');
    none('a list of reviews cut before it could be told', await read([spent()], { reviewed: [reviewed(AGENT, 65, true)] }), 'bad-response', /longer than Mako reads/);
    assert((await read([spent()], { reviewed: [{ ...reviewed(AGENT, 1, true), updatedAt: at(2) }] })).input.codex_last_word_at === null, 'a PR last changed before the notice isn\'t looked into');
  }

  console.log(`merge-list-read: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
