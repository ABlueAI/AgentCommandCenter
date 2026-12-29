'use strict';
// Run: node .github/scripts/merge-audit.test.js
//
// The merge audit alerts on any commit that reached main outside a PR merged into main, and on PRs
// merged by someone other than Blue or without his approval. Fixtures model GitHub's REST answers.

const { auditPush, auditHistory, auditMain, alertBody, alertTitle, githubApi } = require('./merge-audit');
const logins = require('./agent-logins');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function eq(a, b, label) { assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`); }

const HUMAN = 'ABlueAI';

// A fake GitHub: `associated` maps a commit to the PRs GitHub links it to; `prs` holds each PR's
// details, its merge commit (`merge`), its commit list and its reviews.
function fakeApi({ associated = {}, prs = {} }) {
  const pr = (n) => {
    if (!(n in prs)) throw new Error(`unexpected PR #${n}`);
    return prs[n];
  };
  return {
    prsForCommit: async (sha) => (associated[sha] || []).map((n) => ({ number: n, merged_at: pr(n).merged_at, base: { ref: pr(n).base } })),
    recentPrsIntoMain: async () => Object.keys(prs).map((n) => ({ number: Number(n), merged_at: prs[n].merged_at, base: { ref: prs[n].base }, merge_commit_sha: prs[n].merge || null })),
    prCommits: async (n) => pr(n).commits,
    getPr: async (n) => ({ user: { login: pr(n).author }, merged_by: pr(n).merged_by ? { login: pr(n).merged_by } : null }),
    prReviews: async (n) => pr(n).reviews || [],
  };
}

const merged = '2026-10-18T18:18:40Z';

(async () => {
  {
    // Issue #35: PR #33 was stacked on #32's branch, so GitHub links de6599c and eaefbdb only to #33
    // (base claude/finish-1.0-closeout). They reached main inside PR #34, whose merge commit is 37009eb.
    const api = fakeApi({
      associated: { de6599c: [33], eaefbdb: [33], '37009eb': [34] },
      prs: {
        33: { base: 'claude/finish-1.0-closeout', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['de6599c', 'eaefbdb'] },
        34: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['de6599c', 'eaefbdb'] },
      },
    });
    const problems = await auditPush({ shas: ['de6599c', 'eaefbdb', '37009eb'], human: HUMAN, api });
    eq(problems, [], 'commits from a stacked PR that reached main inside a merged PR do not alert');
  }
  {
    // The same push before the fix, if PR #34 had never existed: nothing merged into main covers them.
    const api = fakeApi({
      associated: { de6599c: [33], eaefbdb: [33] },
      prs: { 33: { base: 'claude/finish-1.0-closeout', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['de6599c', 'eaefbdb'] } },
    });
    const problems = await auditPush({ shas: ['de6599c', 'eaefbdb'], human: HUMAN, api });
    eq(problems.length, 2, 'a PR merged into another branch does not cover commits on main');
  }
  {
    const api = fakeApi({ associated: {} });
    const problems = await auditPush({ shas: ['abc1234def'], human: HUMAN, api });
    eq(problems, ['Commit abc1234 reached main without a merged pull request.'], 'a direct push with no PR alerts');
  }
  {
    // A direct push riding along with a proper merge: the PR covers its own commits, not the extra one.
    const api = fakeApi({
      associated: { aaa1111: [40], mmm0000: [40] },
      prs: { 40: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['aaa1111'] } },
    });
    const problems = await auditPush({ shas: ['aaa1111', 'mmm0000', 'zzz9999'], human: HUMAN, api });
    eq(problems, ['Commit zzz9999 reached main without a merged pull request.'], 'an extra commit outside every merged PR still alerts');
  }
  {
    const api = fakeApi({
      associated: { bbb2222: [41] },
      prs: { 41: { base: 'main', merged_at: null, author: HUMAN, merged_by: null, commits: ['bbb2222'] } },
    });
    const problems = await auditPush({ shas: ['bbb2222'], human: HUMAN, api });
    eq(problems.length, 1, 'an open (unmerged) PR into main does not cover a commit');
  }
  {
    const api = fakeApi({
      associated: { ccc3333: [42] },
      prs: { 42: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'someone-else', commits: ['ccc3333'] } },
    });
    const problems = await auditPush({ shas: ['ccc3333'], human: HUMAN, api });
    eq(problems, ['PR #42 was merged by someone-else, not ABlueAI.'], 'a PR merged by someone other than Blue alerts');
  }
  {
    const api = fakeApi({
      associated: { ddd4444: [43] },
      prs: { 43: { base: 'main', merged_at: merged, author: HUMAN, merged_by: null, commits: ['ddd4444'] } },
    });
    const problems = await auditPush({ shas: ['ddd4444'], human: HUMAN, api });
    eq(problems, ['PR #43 was merged by unknown, not ABlueAI.'], 'a missing merged_by alerts as unknown');
  }
  {
    const api = fakeApi({
      associated: { eee5555: [44] },
      prs: { 44: { base: 'main', merged_at: merged, author: 'ablueai-agent', merged_by: HUMAN, commits: ['eee5555'],
        reviews: [{ user: { login: 'ablueai-agent' }, state: 'APPROVED' }, { user: { login: HUMAN }, state: 'COMMENTED' }] } },
    });
    const problems = await auditPush({ shas: ['eee5555'], human: HUMAN, api });
    eq(problems, ['PR #44 by ablueai-agent merged without an approval from ABlueAI.'], 'an agent PR without Blue\'s approval alerts');
  }
  {
    const api = fakeApi({
      associated: { fff6666: [45] },
      prs: { 45: { base: 'main', merged_at: merged, author: 'ablueai-agent', merged_by: HUMAN, commits: ['fff6666'],
        reviews: [{ user: null, state: 'APPROVED' }, { user: { login: HUMAN }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['fff6666'], human: HUMAN, api });
    eq(problems, [], 'an agent PR approved and merged by Blue passes');
  }
  {
    // A stacked agent PR reaching main inside another PR is still checked as that PR.
    const api = fakeApi({
      associated: { ggg7777: [46], hhh8888: [47] },
      prs: {
        46: { base: 'feature-branch', merged_at: merged, author: 'ablueai-agent', merged_by: HUMAN, commits: ['ggg7777'] },
        47: { base: 'main', merged_at: merged, author: 'ablueai-agent', merged_by: HUMAN, commits: ['ggg7777'] },
      },
    });
    const problems = await auditPush({ shas: ['ggg7777', 'hhh8888'], human: HUMAN, api });
    eq(problems, ['PR #47 by ablueai-agent merged without an approval from ABlueAI.'], 'the covering PR still needs Blue\'s approval');
  }
  {
    // Issue #40: PR #39 (agent-authored, approved and merged by Blue) merged as 0b6d432, but GitHub
    // associated none of its commits with any PR. The PR list's merge commit covers it.
    const api = fakeApi({
      associated: {},
      prs: { 39: { base: 'main', merged_at: merged, merge: '0b6d432', author: 'ABlueAgent', merged_by: HUMAN, commits: ['281de31', 'a0798d0'],
        reviews: [{ user: { login: HUMAN }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['281de31', 'a0798d0', '0b6d432'], human: HUMAN, api });
    eq(problems, [], 'a merged PR found by its merge commit covers its commits when GitHub associates none');
  }
  {
    // The same push without Blue's approval still alerts, so the fallback only replaces the lookup.
    const api = fakeApi({
      associated: {},
      prs: { 39: { base: 'main', merged_at: merged, merge: '0b6d432', author: 'ABlueAgent', merged_by: HUMAN, commits: ['281de31', 'a0798d0'] } },
    });
    const problems = await auditPush({ shas: ['281de31', 'a0798d0', '0b6d432'], human: HUMAN, api });
    eq(problems, ['PR #39 by ABlueAgent merged without an approval from ABlueAI.'], 'a PR found by its merge commit still needs Blue\'s approval');
  }
  {
    // A direct push next to a fallback-covered merge: only the PR's own commits are covered.
    const api = fakeApi({
      associated: {},
      prs: { 50: { base: 'main', merged_at: merged, merge: 'mmm5000', author: HUMAN, merged_by: HUMAN, commits: ['aaa5000'] } },
    });
    const problems = await auditPush({ shas: ['aaa5000', 'mmm5000', 'zzz5000'], human: HUMAN, api });
    eq(problems, ['Commit zzz5000 reached main without a merged pull request.'], 'the fallback does not cover a commit outside the PR');
  }
  {
    // Only a PR that merged into main counts: not one closed unmerged, and not one merged elsewhere.
    const api = fakeApi({
      associated: {},
      prs: {
        51: { base: 'main', merged_at: null, merge: 'nnn5100', author: HUMAN, merged_by: null, commits: ['nnn5100'] },
        52: { base: 'feature-branch', merged_at: merged, merge: 'ppp5200', author: HUMAN, merged_by: HUMAN, commits: ['ppp5200'] },
      },
    });
    const problems = await auditPush({ shas: ['nnn5100', 'ppp5200'], human: HUMAN, api });
    eq(problems.length, 2, 'the fallback ignores unmerged PRs and PRs merged into other branches');
  }
  {
    let listed = 0;
    const api = fakeApi({ associated: { qqq5300: [53] }, prs: { 53: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['qqq5300'] } } });
    const recent = api.recentPrsIntoMain;
    api.recentPrsIntoMain = async () => { listed++; return recent(); };
    await auditPush({ shas: ['qqq5300'], human: HUMAN, api });
    eq(listed, 0, 'the PR list is read only when a commit has no associated PR');
  }
  {
    const api = fakeApi({ associated: {} });
    api.recentPrsIntoMain = async () => { throw new Error('API down'); };
    let threw = false;
    try { await auditPush({ shas: ['rrr5400'], human: HUMAN, api }); } catch { threw = true; }
    assert(threw, 'an API error in the fallback fails the audit instead of passing quietly');
  }
  {
    let calls = 0;
    const api = fakeApi({
      associated: { iii9999: [48], jjj0000: [48] },
      prs: { 48: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['iii9999'] } },
    });
    const getPr = api.getPr;
    api.getPr = async (n) => { calls++; return getPr(n); };
    await auditPush({ shas: ['iii9999', 'jjj0000'], human: HUMAN, api });
    eq(calls, 1, 'each PR is checked once even when several commits link to it');
  }
  {
    const api = fakeApi({ associated: { kkk1111: [49] }, prs: { 49: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['kkk1111'] } } });
    api.prCommits = async () => { throw new Error('API down'); };
    let threw = false;
    try { await auditPush({ shas: ['kkk1111'], human: HUMAN, api }); } catch { threw = true; }
    assert(threw, 'an API error fails the audit instead of passing quietly');
  }
  {
    let threw = false;
    try { await auditPush({ shas: [], human: HUMAN, api: fakeApi({}) }); } catch { threw = true; }
    assert(threw, 'an empty commit list fails instead of passing');
    threw = false;
    try { await auditPush({ shas: ['abc'], human: '', api: fakeApi({}) }); } catch { threw = true; }
    assert(threw, 'a missing approver fails instead of passing');
  }
  {
    // PR #133 (2026-10-29): authored by ABlueAI, approved by ABlueAgent, merged by ABlueAgent 11 seconds
    // later. Merged-by and "approval from Blue" are both satisfied by what GitHub shows only if Blue
    // is the merger and approver; here the agent approved, so the audit must alert on the approval.
    const api = fakeApi({
      associated: { p133001: [133] },
      prs: { 133: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['p133001'],
        reviews: [{ user: { login: 'ABlueAgent' }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['p133001'], human: HUMAN, api });
    eq(problems, ['PR #133 by ABlueAI was approved by the agent account ABlueAgent. Agents never approve or merge (the PR #133 pattern).'],
      'an agent approval on a PR Blue authored alerts (PR #133)');
  }
  {
    // The same pattern, with the merge itself also by the agent: both alerts fire.
    const api = fakeApi({
      associated: { p133002: [133] },
      prs: { 133: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'ABlueAgent', commits: ['p133002'],
        reviews: [{ user: { login: 'ABlueAgent' }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['p133002'], human: HUMAN, api });
    eq(problems.length, 2, 'an agent that approved and merged its human-authored PR raises both alerts');
    assert(problems[0] === 'PR #133 was merged by ABlueAgent, not ABlueAI.', 'the existing merged-by alert is kept');
  }
  {
    const api = fakeApi({
      associated: { appr001: [140] },
      prs: { 140: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['appr001'],
        reviews: [{ user: { login: 'mako-agents[bot]' }, state: 'APPROVED' }, { user: { login: 'MAKO-AGENTS[BOT]' }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['appr001'], human: HUMAN, api });
    eq(problems.length, 1, 'the App login counts as an agent; a login is reported once however it is cased');
    assert(problems[0].startsWith('PR #140 by ABlueAI was approved by the agent account mako-agents[bot].'), 'the alert names the App login');
  }
  {
    // Not the pattern: an agent comment or change request, a null reviewer, or a stranger's approval.
    const api = fakeApi({
      associated: { appr002: [141] },
      prs: { 141: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['appr002'],
        reviews: [
          { user: { login: 'ABlueAgent' }, state: 'COMMENTED' },
          { user: { login: 'mako-agents[bot]' }, state: 'CHANGES_REQUESTED' },
          { user: null, state: 'APPROVED' },
          { user: { login: 'some-reviewer' }, state: 'APPROVED' },
        ] } },
    });
    const problems = await auditPush({ shas: ['appr002'], human: HUMAN, api });
    eq(problems, [], 'agent comments and change requests, a null reviewer and other approvers do not trigger the agent-approval alert');
  }
  {
    // An agent PR approved by Blue alone still passes with the App login as the author.
    const api = fakeApi({
      associated: { appr003: [142] },
      prs: { 142: { base: 'main', merged_at: merged, author: 'mako-agents[bot]', merged_by: HUMAN, commits: ['appr003'],
        reviews: [{ user: { login: HUMAN }, state: 'APPROVED' }] } },
    });
    const problems = await auditPush({ shas: ['appr003'], human: HUMAN, api });
    eq(problems, [], 'a PR by the App login approved and merged by Blue passes');
  }
  {
    // The workflow's list can be passed in; the default is the shared list.
    const api = fakeApi({
      associated: { appr004: [143] },
      prs: { 143: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['appr004'],
        reviews: [{ user: { login: 'new-agent[bot]' }, state: 'APPROVED' }] } },
    });
    eq((await auditPush({ shas: ['appr004'], human: HUMAN, api })).length, 0, 'a login outside the shared list does not alert by default');
    eq((await auditPush({ shas: ['appr004'], human: HUMAN, agents: ['new-agent[bot]'], api })).length, 1, 'an agents list passed in is used');
  }
  {
    // The shared list of agent logins.
    eq(Array.from(logins.AGENT_LOGINS), ['ABlueAgent', 'mako-agents[bot]'], 'the shared list holds the machine account and the App');
    assert(logins.isAgentLogin('ablueagent') && logins.isAgentLogin('Mako-Agents[bot]'), 'agent logins match case-insensitively');
    assert(!logins.isAgentLogin('ABlueAI') && !logins.isAgentLogin(undefined) && !logins.isAgentLogin('mako-agents'), 'the human, nothing and a bare slug are not agents');
    assert(logins.sameLogin('ABlueAI', 'ablueai') && !logins.sameLogin('ABlueAI', 'ABlueAgent') && !logins.sameLogin('x', undefined), 'sameLogin compares case-insensitively and rejects non-strings');
    assert(!logins.AGENT_LOGINS.some((l) => logins.sameLogin(l, 'ABlueAI')), 'the human is not an agent login');
    assert(Object.isFrozen(logins.AGENT_LOGINS), 'the list cannot be changed at run time');
  }
  {
    // The adapter paginates every list and passes owner and repo through.
    const seen = [];
    const fn = (name) => { const f = () => {}; f.endpoint = name; return f; };
    const github = {
      rest: {
        repos: { listPullRequestsAssociatedWithCommit: fn('assoc') },
        pulls: {
          listCommits: fn('commits'), listReviews: fn('reviews'), get: async (p) => ({ data: { number: p.pull_number } }),
          list: async (p) => { seen.push(['list', p]); return { data: [{ number: 39 }] }; },
        },
      },
      paginate: async (f, params) => { seen.push([f.endpoint, params]); return f.endpoint === 'commits' ? [{ sha: 's1' }, { sha: 's2' }] : []; },
    };
    const api = githubApi(github, { owner: 'o', repo: 'r' });
    await api.prsForCommit('abc');
    eq(await api.prCommits(7), ['s1', 's2'], 'prCommits returns the SHAs of every page');
    await api.prReviews(7);
    eq((await api.getPr(7)).number, 7, 'getPr returns the PR data');
    eq(seen.map(([e]) => e), ['assoc', 'commits', 'reviews'], 'associated PRs, commits and reviews are all paginated');
    eq(seen[1][1], { owner: 'o', repo: 'r', pull_number: 7, per_page: 100 }, 'listCommits gets owner, repo and the PR number');
    eq(await api.recentPrsIntoMain(), [{ number: 39 }], 'recentPrsIntoMain returns the PR list');
    eq(seen[3][1], { owner: 'o', repo: 'r', state: 'closed', base: 'main', sort: 'updated', direction: 'desc', per_page: 100 },
      'recentPrsIntoMain asks for the newest closed PRs into main');
  }

  // A push that takes commits off main: the pushed commits alone can't show it, so the audit also
  // reads the push's forced flag and checks that the old top of main is still in the new history.
  {
    const A = 'a'.repeat(40), B = 'b'.repeat(40);
    const asked = [];
    const api = (status) => ({ compareStatus: async (base, head) => { asked.push([base, head]); return status; } });
    eq(await auditHistory({ forced: false, before: A, after: B, api: api('ahead') }), [], 'an ordinary push (old top still in the history) raises nothing');
    eq(asked[0], [A, B], 'the old top is compared with the new top');
    const forced = await auditHistory({ forced: true, before: A, after: B, api: api('ahead') });
    assert(forced.length === 1 && /force-pushed/.test(forced[0]), 'a forced push alerts even when no commit was lost');
    for (const status of ['behind', 'diverged']) {
      const lost = await auditHistory({ forced: false, before: A, after: B, api: api(status) });
      assert(lost.length === 1 && lost[0].includes(A.slice(0, 7)) && /no longer in main's history/.test(lost[0]), `old top not an ancestor (${status}) alerts and names it`);
    }
    const both = await auditHistory({ forced: true, before: A, after: B, api: api('diverged') });
    eq(both.length, 2, 'a forced push that drops commits gives both alerts');
    eq(await auditHistory({ forced: false, before: A, after: A, api: api('identical') }), [], 'a push that leaves main where it was raises nothing');
    const throwsWith = async (args, re, label) => {
      let err = null;
      try { await auditHistory(args); } catch (e) { err = e; }
      assert(err && re.test(err.message), label);
    };
    await throwsWith({ forced: undefined, before: A, after: B, api: api('ahead') }, /forced flag/, 'a push with no forced flag fails the run');
    await throwsWith({ forced: false, before: '0'.repeat(40), after: B, api: api('ahead') }, /old top/, 'a push with no old top (all zeros) fails the run');
    await throwsWith({ forced: false, before: 'nope', after: B, api: api('ahead') }, /old top/, 'an old top that is not a commit id fails the run');
    await throwsWith({ forced: false, before: A, after: 'nope', api: api('ahead') }, /new top/, 'a new top that is not a commit id fails the run');
    await throwsWith({ forced: false, before: A, after: B, api: { compareStatus: async () => { throw new Error('Not Found'); } } }, /compare of aaaaaaa\.\.\.bbbbbbb failed: Not Found/, 'a compare that fails fails the run, naming the compare');
    await throwsWith({ forced: false, before: A, after: B, api: api('weird') }, /can't tell/, 'an unknown compare answer fails the run');
  }
  {
    // The adapter asks GitHub's compare endpoint for base...head.
    const calls = [];
    const github = { paginate: async () => [], rest: { repos: { compareCommitsWithBasehead: async (args) => { calls.push(args); return { data: { status: 'ahead' } }; } } } };
    eq(await githubApi(github, { owner: 'o', repo: 'r' }).compareStatus('x1', 'y2'), 'ahead', 'compareStatus returns the compare status');
    eq(calls[0], { owner: 'o', repo: 'r', basehead: 'x1...y2', per_page: 1 }, 'compareStatus asks for before...after');
  }
  {
    // A forced push whose compare fails: the error still carries the force-push alert.
    const A = 'a'.repeat(40), B = 'b'.repeat(40);
    let err = null;
    try { await auditHistory({ forced: true, before: A, after: B, api: { compareStatus: async () => { throw new Error('boom'); } } }); } catch (e) { err = e; }
    assert(err && Array.isArray(err.problems) && err.problems.length === 1 && /force-pushed/.test(err.problems[0]), 'an error after an alert carries the alert');
  }
  {
    // auditMain runs every check whatever another one did, so a check it can't make never hides an alert.
    const A = 'a'.repeat(40), B = 'b'.repeat(40);
    const direct = fakeApi({ associated: {}, prs: {} });
    // 1. The history check can't be made (no forced flag, no old top): the commit check still alerts.
    let r = await auditMain({ payload: { commits: [{ id: 'zzz9999' }] }, sha: 'zzz9999', human: HUMAN, api: { ...direct, compareStatus: async () => 'ahead' } });
    eq(r.problems, ['Commit zzz9999 reached main without a merged pull request.'], 'a history check that cannot be made leaves the commit check\'s alert');
    assert(r.errors.length === 1 && /forced flag/.test(r.errors[0]) && /old top/.test(r.errors[0]), 'the history check that could not be made is returned as an error');
    // 2. The compare fails on a forced push: the force-push alert and the commit alert both stand.
    r = await auditMain({ payload: { forced: true, before: A, after: B, commits: [] }, sha: 'zzz9999', human: HUMAN, api: { ...direct, compareStatus: async () => { throw new Error('Not Found'); } } });
    assert(r.problems.length === 2 && /force-pushed/.test(r.problems[0]) && /zzz9999/.test(r.problems[1]), 'a failed compare keeps the force-push alert and the commit alert');
    assert(r.errors.length === 1 && /Not Found/.test(r.errors[0]), 'the failed compare is an error');
    // 3. The commit check fails: the history alert still stands.
    r = await auditMain({ payload: { forced: false, before: A, after: B, commits: [{ id: 'q1' }] }, sha: 'q1', human: HUMAN,
      api: { prsForCommit: async () => { throw new Error('rate limited'); }, compareStatus: async () => 'diverged' } });
    assert(r.problems.length === 1 && /no longer in main's history/.test(r.problems[0]), 'a commit check that fails leaves the history alert');
    assert(r.errors.length === 1 && /rate limited/.test(r.errors[0]), 'the failed commit check is an error');
    // 4. An empty commits list checks the push's own commit; a clean push gives nothing.
    const clean = fakeApi({ associated: { m1: [60] }, prs: { 60: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['m1'] } } });
    r = await auditMain({ payload: { forced: false, before: A, after: B, commits: [] }, sha: 'm1', human: HUMAN, api: { ...clean, compareStatus: async () => 'ahead' } });
    eq(r, { problems: [], errors: [] }, 'a clean push with no listed commits checks its own commit and gives nothing');
    // 5. No payload at all: errors, never a throw.
    r = await auditMain({ payload: undefined, sha: 'm1', human: HUMAN, api: { ...clean, compareStatus: async () => 'ahead' } });
    assert(r.problems.length === 0 && r.errors.length === 1, 'a missing payload is an error, not a crash');
  }
  {
    // The alert body: nothing to file with no alert; alerts first, then the checks that couldn't be made.
    eq(alertBody({ problems: [], errors: [], human: HUMAN, push: 'p' }), null, 'no alert body when there is no alert and every check was made');
    const body = alertBody({ problems: ['P1'], errors: ['E1'], human: HUMAN, push: 'https://example.invalid/compare' });
    assert(body.startsWith(`@${HUMAN} the merge audit found`) && body.includes('\n- P1\n') && /could not be made[^]*\n- E1\n/.test(body) && body.includes('Push: https://example.invalid/compare'),
      'the alert body lists the alerts, then the checks that could not be made, then the push');
    assert(!/could not be made/.test(alertBody({ problems: ['P1'], errors: [], human: HUMAN, push: 'p' })), 'no incomplete-list note when every check was made');
  }
  {
    // Issue #967: a push the audit can't check opens an alert issue too, not only a red run.
    const body = alertBody({ problems: [], errors: ['E1', 'E2'], human: HUMAN, push: 'https://example.invalid/compare' });
    assert(typeof body === 'string' && body.startsWith(`@${HUMAN} the merge audit could not check a push to main`),
      'a push with only checks that could not be made still gets an alert body, addressed to Blue');
    assert(body.includes('\n- E1\n- E2\n') && body.includes('Push: https://example.invalid/compare'), 'that body lists every check that could not be made, then the push');
    assert(!/found a change on main/.test(body), 'that body does not claim an unapproved change was found');
    eq(alertTitle({ problems: ['P1'], errors: [] }), 'Security alert: unapproved change on main', 'an alert keeps the old issue title');
    eq(alertTitle({ problems: ['P1'], errors: ['E1'] }), 'Security alert: unapproved change on main', 'an alert with a failed check keeps the old issue title');
    eq(alertTitle({ problems: [], errors: ['E1'] }), 'Security alert: the merge audit could not check a push to main', 'a push it could not check gets its own issue title');
  }
  {
    // Issue #966: a lookup that fails part-way keeps the alerts already found, and the other lookups still run.
    const api = fakeApi({
      associated: { s1: [71], s2: [72] },
      prs: {
        71: { base: 'main', merged_at: merged, author: 'ABlueAgent', merged_by: 'someone', commits: ['s1'] },
        72: { base: 'main', merged_at: merged, author: 'ABlueAgent', merged_by: 'other', commits: ['s2'] },
      },
    });
    const getPr = api.getPr;
    api.getPr = async (n) => { if (n === 72) throw new Error('rate limited'); return getPr(n); };
    let err = null;
    try { await auditPush({ shas: ['s1', 's2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && /rate limited/.test(err.message) && /#72/.test(err.message), 'a failed PR lookup still fails the audit, naming the PR');
    assert(err && Array.isArray(err.problems) && err.problems.some((p) => /PR #71 was merged by someone/.test(p)) && err.problems.some((p) => /PR #71 by ABlueAgent merged without an approval/.test(p)),
      'the alerts found for the other PR are kept on the error');
  }
  {
    // Issue #966: the failing PR comes first; the next PR is still checked.
    const api = fakeApi({
      associated: { t1: [73], t2: [74] },
      prs: {
        73: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'helper', commits: ['t1'] },
        74: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'intruder', commits: ['t2'] },
      },
    });
    const reviews = api.prReviews;
    api.prReviews = async (n) => { if (n === 73) throw new Error('API down'); return reviews(n); };
    let err = null;
    try { await auditPush({ shas: ['t1', 't2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && Array.isArray(err.problems) && err.problems.some((p) => /PR #74 was merged by intruder/.test(p)), 'a PR after the failed one is still checked and its alert kept');
    assert(err && /#73/.test(err.message) && err.problems.some((p) => /PR #73 was merged by helper/.test(p)), 'a PR whose reviews could not be read still gets its merged-by check, and the error names it');
  }
  {
    // Issue #966: the fallback PR list fails. The commit that needed it is unchecked, not a direct push,
    // and the alert already found for the other commit's PR is kept.
    const api = fakeApi({
      associated: { x1: [76] },
      prs: { 76: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'intruder', commits: ['x1'] } },
    });
    api.recentPrsIntoMain = async () => { throw new Error('API down'); };
    let err = null;
    try { await auditPush({ shas: ['x1', 'x2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && /list of pull requests merged into main/.test(err.message) && /x2/.test(err.message), 'the error names the PR list lookup and the commit that needed it');
    eq(err && err.problems, ['PR #76 was merged by intruder, not ABlueAI.'], 'the other PR\'s alert is kept, and the unchecked commit is not called a direct push');
  }
  {
    // A GitHub answer of an unexpected shape (no PR author) is a check that couldn't be made; the other PRs' alerts stay.
    const api = fakeApi({
      associated: { y1: [77], y2: [78] },
      prs: {
        77: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'intruder', commits: ['y1'] },
        78: { base: 'main', merged_at: merged, author: HUMAN, merged_by: HUMAN, commits: ['y2'] },
      },
    });
    const getPr = api.getPr;
    api.getPr = async (n) => (n === 78 ? { user: null, merged_by: { login: HUMAN } } : getPr(n));
    let err = null;
    try { await auditPush({ shas: ['y1', 'y2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && /PR #78 could not be checked/.test(err.message), 'a PR answer with no author fails the audit, naming the PR');
    assert(err && Array.isArray(err.problems) && err.problems.some((p) => /PR #77 was merged by intruder/.test(p)), 'the alert found for the other PR is kept');
  }
  {
    // Issue #966: a commit whose PR lookup fails is named as unchecked, and a direct push next to it still alerts.
    const api = fakeApi({ associated: {}, prs: {} });
    const forCommit = api.prsForCommit;
    api.prsForCommit = async (sha) => { if (sha === 'u1') throw new Error('timeout'); return forCommit(sha); };
    let err = null;
    try { await auditPush({ shas: ['u1', 'u2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && /u1/.test(err.message) && /timeout/.test(err.message), 'the commit whose lookup failed is named in the error');
    eq(err && err.problems, ['Commit u2 reached main without a merged pull request.'], 'the direct-push alert for the other commit is kept, and the unchecked commit is not called a direct push');
  }
  {
    // Issue #966: when a PR's commit list can't be read, a commit it might cover is reported as unchecked, not as a direct push.
    const api = fakeApi({
      associated: { v1: [75] },
      prs: { 75: { base: 'main', merged_at: merged, author: HUMAN, merged_by: 'intruder', commits: ['v1', 'v2'] } },
    });
    api.prCommits = async () => { throw new Error('API down'); };
    let err = null;
    try { await auditPush({ shas: ['v1', 'v2'], human: HUMAN, api }); } catch (e) { err = e; }
    assert(err && /#75/.test(err.message) && /v2/.test(err.message), 'the error names the PR whose commits could not be read and the commit left unchecked');
    eq(err && err.problems, ['PR #75 was merged by intruder, not ABlueAI.'], 'the PR checks still run and their alert is kept; the unchecked commit is not called a direct push');
  }
  {
    // Issue #966 through auditMain: the kept alerts reach the issue body next to the error.
    const A = 'a'.repeat(40), B = 'b'.repeat(40);
    const api = fakeApi({ associated: {}, prs: {} });
    const forCommit = api.prsForCommit;
    api.prsForCommit = async (sha) => { if (sha === 'w1') throw new Error('timeout'); return forCommit(sha); };
    const r = await auditMain({ payload: { forced: false, before: A, after: B, commits: [{ id: 'w1' }, { id: 'w2' }] }, sha: 'w2', human: HUMAN, api: { ...api, compareStatus: async () => 'ahead' } });
    eq(r.problems, ['Commit w2 reached main without a merged pull request.'], 'auditMain keeps the alert auditPush found before its error');
    assert(r.errors.length === 1 && /w1/.test(r.errors[0]), 'and returns the failed lookup as one error');
  }
  {
    // The workflow runs auditMain on the push event, files the issue whenever there is an alert or a
    // check it couldn't make, and fails the run on an alert or a check it couldn't make.
    const yml = require('fs').readFileSync(require('path').join(__dirname, '..', 'workflows', 'merge-audit.yml'), 'utf8').replace(/\r\n/g, '\n');
    assert(/const \{ problems, errors \} = await auditMain\(\{ payload: context\.payload, sha: context\.sha, human, api \}\);/.test(yml), 'merge-audit.yml runs auditMain on the push event');
    assert(/if \(problems\.length === 0 && errors\.length === 0\) \{[^\n]*return; \}/.test(yml), 'merge-audit.yml passes quietly only when there is no alert and no error');
    assert(/const body = alertBody\(\{ problems, errors, human,[^\n]*\n\s*if \(body\) \{\n[^]*?issues\.create/.test(yml), 'merge-audit.yml files the issue whenever there is an alert or a check it could not make');
    assert(/const title = alertTitle\(\{ problems, errors \}\);/.test(yml) && /require\('\.\/\.github\/scripts\/merge-audit\.js'\)/.test(yml) && /\balertTitle\b[^\n]*= require\(/.test(yml),
      'merge-audit.yml takes the issue title from alertTitle (issue #967)');
    assert(/core\.setFailed\(\[\.\.\.problems, \.\.\.errors\.map\(/.test(yml), 'merge-audit.yml fails the run on an alert or an error');
    assert(!/auditPush\(|auditHistory\(/.test(yml), 'merge-audit.yml calls the checks only through auditMain');
  }

  process.stdout.write(`\nmerge-audit: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { process.stderr.write(`${err.stack}\n`); process.exit(1); });
