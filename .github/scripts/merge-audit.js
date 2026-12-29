'use strict';
// Decision logic for .github/workflows/merge-audit.yml, kept here so `npm test` can run it on fixtures.
//
// A commit in a push to main is covered when a pull request merged into main includes it: either
// GitHub associates the commit with that PR directly (its merge or squash commit), or the commit is
// in the PR's own commit list. The second case matters when commits were first merged into another
// branch (a stacked PR) and later reached main through a PR whose merge commit is the only one GitHub
// associates with it (issue #35). A commit no merged-to-main PR covers is still an alert.
//
// GitHub's commit-to-PR association can also come back empty for a PR that did merge into main: it
// did for PR #39, the first PR authored by the agent account, and was still empty 10 minutes later
// (issue #40). So when a commit has no associated PR, the audit also looks for a PR merged into main
// whose merge commit is that commit, then covers that PR's own commits as above.
//
// `api` is injected so the workflow passes GitHub's REST client and tests pass fixtures:
//   prsForCommit(sha)    -> [{ number, merged_at, base: { ref } }]
//   recentPrsIntoMain()  -> [{ number, merged_at, base: { ref }, merge_commit_sha }] (closed PRs, newest first)
//   prCommits(number)    -> [sha]
//   getPr(number)        -> { user: { login }, merged_by: { login } | null }
//   prReviews(number)    -> [{ user: { login } | null, state }]
// An error from `api` never passes quietly: the audit still fails, and keeps the alerts it found.
//
// `agents` is the list of agent logins (./agent-logins.js: ABlueAgent and the mako-agents[bot] App).
// It drives the "agents never approve" alert below: PR #133 (authored by ABlueAI) was approved and
// merged by ABlueAgent 11 seconds apart on 2026-10-29, because the ruleset accepts an agent approval
// on a PR the human authored. Only this audit caught it, after the fact (issue #137).

const { AGENT_LOGINS, sameLogin } = require('./agent-logins');

const BASE = 'main';

async function auditPush({ shas, human, agents = AGENT_LOGINS, api }) {
  if (!Array.isArray(shas) || shas.length === 0) throw new Error('merge audit: no commits to check');
  if (!human) throw new Error('merge audit: no human approver configured');

  const problems = [];
  const mergedPrs = new Map();
  const covered = new Set();
  // A lookup that fails is kept here and the other lookups still run, so one failure never drops an
  // alert already found or skips the checks on another PR (issue #966). The audit still fails at the
  // end, carrying the alerts it found as `err.problems`, as auditHistory does.
  const errors = [];
  const unchecked = new Set(); // commits whose own PR lookup failed: neither covered nor alerted
  const attempt = async (what, fn) => {
    try { return { ok: true, value: await fn() }; }
    catch (e) { errors.push(`${what} could not be read: ${(e && e.message) || e}`); return { ok: false }; }
  };
  const short = (sha) => String(sha).slice(0, 7);

  for (const sha of shas) {
    const got = await attempt(`the pull requests linked to commit ${short(sha)}`, () => api.prsForCommit(sha));
    if (!got.ok) { unchecked.add(sha); continue; }
    for (const pr of got.value) {
      if (!pr.merged_at || !pr.base || pr.base.ref !== BASE) continue;
      mergedPrs.set(pr.number, pr);
      covered.add(sha);
    }
  }

  const unassociated = shas.filter((sha) => !covered.has(sha) && !unchecked.has(sha));
  if (unassociated.length > 0) {
    const got = await attempt(`the list of pull requests merged into ${BASE} (needed for ${unassociated.map(short).join(', ')})`, () => api.recentPrsIntoMain());
    if (!got.ok) for (const sha of unassociated) unchecked.add(sha);
    else {
      for (const pr of got.value) {
        if (!pr.merged_at || !pr.base || pr.base.ref !== BASE) continue;
        if (!unassociated.includes(pr.merge_commit_sha)) continue;
        mergedPrs.set(pr.number, pr);
        covered.add(pr.merge_commit_sha);
      }
    }
  }

  const unreadCommitLists = [];
  for (const number of mergedPrs.keys()) {
    const got = await attempt(`the commits of PR #${number}`, () => api.prCommits(number));
    if (!got.ok) { unreadCommitLists.push(number); continue; }
    for (const sha of got.value) covered.add(sha);
  }

  const uncovered = shas.filter((sha) => !covered.has(sha) && !unchecked.has(sha));
  if (unreadCommitLists.length > 0) {
    // A PR whose commit list couldn't be read might cover these, so they are unchecked, not direct pushes.
    if (uncovered.length > 0) {
      errors.push(`commit ${uncovered.map(short).join(', ')} could not be checked, because the commits of PR ${unreadCommitLists.map((n) => `#${n}`).join(', ')} could not be read`);
    }
  } else {
    for (const sha of uncovered) problems.push(`Commit ${short(sha)} reached main without a merged pull request.`);
  }

  for (const number of mergedPrs.keys()) {
    const gotPr = await attempt(`PR #${number}`, () => api.getPr(number));
    const gotReviews = await attempt(`the reviews of PR #${number}`, () => api.prReviews(number));
    if (!gotPr.ok) continue;
    try {
      const full = gotPr.value;
      const mergedBy = full.merged_by && full.merged_by.login;
      if (mergedBy !== human) problems.push(`PR #${number} was merged by ${mergedBy || 'unknown'}, not ${human}.`);
      if (gotReviews.ok) {
        const reviews = gotReviews.value;
        if (full.user.login !== human) {
          const approved = reviews.some((r) => r.user && r.user.login === human && r.state === 'APPROVED');
          if (!approved) problems.push(`PR #${number} by ${full.user.login} merged without an approval from ${human}.`);
        } else {
          // The PR #133 pattern: an agent account approved a PR that the human authored.
          const approvers = new Map(); // lower-cased login -> login as GitHub spelled it
          for (const r of reviews) {
            if (r.state === 'APPROVED' && r.user && agents.some((a) => sameLogin(a, r.user.login))) {
              if (!approvers.has(r.user.login.toLowerCase())) approvers.set(r.user.login.toLowerCase(), r.user.login);
            }
          }
          for (const login of approvers.values()) {
            problems.push(`PR #${number} by ${human} was approved by the agent account ${login}. Agents never approve or merge (the PR #133 pattern).`);
          }
        }
      }
    } catch (e) {
      // An answer of an unexpected shape (no author, say) is a check that couldn't be made, not a pass.
      errors.push(`PR #${number} could not be checked: ${(e && e.message) || e}`);
    }
  }

  if (errors.length) {
    const err = new Error(`merge audit: ${errors.join('; ')}`);
    err.problems = problems;
    throw err;
  }
  return problems;
}

// A push that takes commits off main (a force-push, or a ruleset bypass that rewrites history) can
// carry no new commits at all, so auditPush, which checks only the pushed commits, sees nothing. This
// reads the push event itself: an alert when GitHub marks it forced, or when the old top of main
// (`before`) is no longer an ancestor of the new top (`after`). Anything it can't check (no forced
// flag, no old top, a compare that fails or answers something else) throws, so the run fails; the
// error carries the alerts already found as `err.problems`, so a check it can't make never hides one.
//   api.compareStatus(base, head) -> GitHub's compare status: 'ahead', 'identical', 'behind' or 'diverged'
const SHA = /^[0-9a-f]{40}$/;
async function auditHistory({ forced, before, after, api }) {
  const problems = [];
  const errors = [];
  if (forced === true) problems.push(`main was force-pushed (from ${String(before).slice(0, 7)} to ${String(after).slice(0, 7)}).`);
  else if (forced !== false) errors.push('the push event has no forced flag, so a force-push could not be checked');
  if (!SHA.test(String(before)) || /^0+$/.test(before)) errors.push('the push event has no old top of main, so lost commits could not be checked');
  else if (!SHA.test(String(after))) errors.push('the push event has no new top of main, so lost commits could not be checked');
  else {
    let status;
    try { status = await api.compareStatus(before, after); }
    catch (e) { errors.push(`the compare of ${before.slice(0, 7)}...${after.slice(0, 7)} failed: ${(e && e.message) || e}`); }
    if (status === 'behind' || status === 'diverged') {
      problems.push(`Commit ${before.slice(0, 7)}, the top of main before this push, is no longer in main's history: commits were taken off main.`);
    } else if (status !== undefined && status !== 'ahead' && status !== 'identical') {
      errors.push(`can't tell whether ${before.slice(0, 7)} is still in main's history (compare said ${JSON.stringify(status)})`);
    }
  }
  if (errors.length) {
    const err = new Error(`merge audit: ${errors.join('; ')}`);
    err.problems = problems;
    throw err;
  }
  return problems;
}

// Runs every check on one push to main. Each check runs whatever another one did: a check that
// can't be made is returned in `errors` (and fails the run), and never stops the alerts the other
// check found. Both checks also keep their own alerts found before an error (err.problems).
async function auditMain({ payload, sha, human, agents = AGENT_LOGINS, api }) {
  const event = payload || {};
  const shas = Array.isArray(event.commits) && event.commits.length ? event.commits.map((c) => c.id) : [sha];
  const problems = [];
  const errors = [];
  const run = async (fn) => {
    try { problems.push(...(await fn())); }
    catch (e) {
      if (e && Array.isArray(e.problems)) problems.push(...e.problems);
      errors.push(String((e && e.message) || e));
    }
  };
  await run(() => auditHistory({ forced: event.forced, before: event.before, after: event.after, api }));
  await run(() => auditPush({ shas, human, agents, api }));
  return { problems, errors };
}

// The alert issue's title and body, or a null body when there is nothing to file. An alert lists the
// checks that couldn't be made under it, so Blue knows the list may be incomplete. A push with no
// alert but a check that couldn't be made gets an issue of its own (issue #967): a red run alone is
// easy to miss, and a change that didn't arrive the approved way could hide behind it.
function alertTitle({ problems }) {
  return problems.length ? 'Security alert: unapproved change on main' : 'Security alert: the merge audit could not check a push to main';
}

function alertBody({ problems, errors, human, push }) {
  if (!problems.length && !errors.length) return null;
  const lines = problems.length
    ? [`@${human} the merge audit found a change on main that did not arrive the approved way.`, '', ...problems.map((p) => `- ${p}`)]
    : [`@${human} the merge audit could not check a push to main, so a change that did not arrive the approved way could have gone unnoticed.`];
  if (errors.length) {
    lines.push('', problems.length ? 'Some checks could not be made, so this list may be incomplete:' : 'These checks could not be made:', ...errors.map((e) => `- ${e}`));
  }
  lines.push('', `Push: ${push}`);
  lines.push(problems.length
    ? 'Check docs/SETUP-GUARDRAILS.md. If this was you on purpose, close this issue with a note.'
    : 'If a GitHub lookup failed, re-run the failed "Merge audit" run from the Actions tab; if it passes, close this issue with a note. Otherwise, or if it fails again, check docs/SETUP-GUARDRAILS.md.');
  return lines.join('\n');
}

// Adapter from actions/github-script's `github` client. Every list is paginated except
// recentPrsIntoMain, which reads the 100 most recently updated closed PRs: a PR that just merged is
// among them, and a commit it misses still alerts.
function githubApi(github, { owner, repo }) {
  return {
    prsForCommit: (commit_sha) =>
      github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit, { owner, repo, commit_sha, per_page: 100 }),
    recentPrsIntoMain: async () =>
      (await github.rest.pulls.list({ owner, repo, state: 'closed', base: BASE, sort: 'updated', direction: 'desc', per_page: 100 })).data,
    prCommits: async (pull_number) =>
      (await github.paginate(github.rest.pulls.listCommits, { owner, repo, pull_number, per_page: 100 })).map((c) => c.sha),
    getPr: async (pull_number) => (await github.rest.pulls.get({ owner, repo, pull_number })).data,
    prReviews: (pull_number) => github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number, per_page: 100 }),
    compareStatus: async (base, head) =>
      (await github.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead: `${base}...${head}`, per_page: 1 })).data.status,
  };
}

module.exports = { auditPush, auditHistory, auditMain, alertBody, alertTitle, githubApi };
