'use strict';
// Remove, right after a merge (issue #817, item 2). Mako's list of merged PRs can be 20 minutes old
// on a PC with no gh sign-in, so an agent whose PR Blue had just merged was refused until later.
// When that list is all that stands in the way, agent-remove.js asks GitHub's public API here about
// one commit, the worktree's own HEAD: is it the head commit of a merged PR of this repository?
//
// Only an exact answer counts: a PR that is merged, from this repository (not a fork), whose head
// commit is that very commit. Anything else, and any failure, leaves Remove refusing as before.
// No token, one request per Remove, at most ASK_LIMIT an hour: the whole PC shares 60 an hour with
// the other public readers (brain-ready.js names them).
const commander = require('./commander-read');
const { fromApi, githubRepoOf } = require('./agent-prs-fallback');

const HOUR_MS = 60 * 60 * 1000;
const ASK_LIMIT = 20;
const ASK_TIMEOUT_MS = 10000;
const SHA = /^[0-9a-f]{40}$/;

// deps: { fetch, now() }. ask({ owner, name }, sha) -> { ok: true, merged } | { ok: false, error, detail? }
function createMergedCommitAsker({ fetch, now = () => Date.now() } = {}) {
  let asked = [];
  const fetchImpl = typeof fetch === 'function'
    ? (url, opts) => fetch(url, Object.assign({}, opts, { signal: AbortSignal.timeout(ASK_TIMEOUT_MS) })) : null;
  async function ask(repo, sha) {
    if (!repo || !repo.owner || !repo.name) return { ok: false, error: 'not-github' };
    if (!SHA.test(String(sha || ''))) return { ok: false, error: 'internal-error' };
    const t = now();
    asked = asked.filter((x) => t - x < HOUR_MS);
    if (asked.length >= ASK_LIMIT) return { ok: false, error: 'ask-limit' };
    asked.push(t);
    let list;
    try {
      list = await commander.getJson(fetchImpl,
        `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/commits/${sha}/pulls?per_page=100`);
    } catch (e) {
      // GitHub answers 422 for a commit it doesn't have: one that was never pushed, so never merged.
      if (e instanceof commander.ReadError && e.status === 422) return { ok: true, merged: false };
      if (!(e instanceof commander.ReadError)) return { ok: false, error: 'internal-error', detail: String((e && e.message) || e).split(/\r?\n/)[0].slice(0, 200) };
      // 404: a private repository, or none at this address, which asking again later won't change.
      return { ok: false, error: e.status === 404 ? 'not-shown' : e.code, detail: e.status ? `HTTP ${e.status}` : '' };
    }
    const prs = list.map((pr) => fromApi(pr, repo.owner, repo.name));
    const here = prs.filter((p) => p && p.state === 'MERGED' && p.headRefOid === sha);
    if (here.some((p) => p.isCrossRepository === false)) return { ok: true, merged: true };
    // A fork's PR, or this repository under an older name: never taken, and never told as "not merged".
    if (here.length) return { ok: false, error: 'other-repository' };
    // An entry without a state or a head commit means the answer changed shape: that is no "no".
    if (!prs.every((p) => p && p.state && SHA.test(String(p.headRefOid || '')))) return { ok: false, error: 'bad-response' };
    return { ok: true, merged: false };
  }
  return { ask };
}

// main's side of the question: the repository's origin, the one request, and one line in Logs.
// deps: { readOrigin(), toHttps(url), asker, log(line, kind), describe(error) }
async function askAboutCommit({ readOrigin, toHttps, asker, log, describe }, sha) {
  let origin;
  try { origin = String(await readOrigin()).trim(); }
  catch (error) {
    log(`remove-agent: git could not read the origin (${describe(error)}), so GitHub was not asked about a merged PR`, 'error');
    return { ok: false, error: 'origin-unreadable' };
  }
  const res = await asker.ask(githubRepoOf(toHttps(origin)), sha);
  const short = String(sha).slice(0, 8);
  if (res.ok) log(`remove-agent: asked GitHub whether ${short} is a merged PR's last commit: ${res.merged ? 'yes' : 'no'}`);
  else log(`remove-agent: no answer from GitHub about ${short} (${res.error}${res.detail ? `, ${res.detail}` : ''})`, 'error');
  return res;
}

const WHY_NOT = Object.freeze({
  'rate-limited': 'GitHub\'s hourly limit for this PC is used up',
  'network-error': 'GitHub could not be reached',
  'http-error': 'GitHub refused the request',
  'bad-response': 'GitHub\'s answer was not readable',
  'not-github': 'the repository\'s origin is not a github.com address Mako reads',
  'origin-unreadable': 'git could not read the repository\'s origin',
  'ask-limit': `Mako asks at most ${ASK_LIMIT} times an hour`,
});
// GitHub was reached, and asking again later won't change its answer.
const NO_USE = Object.freeze({
  'not-shown': 'GitHub shows no public repository at this address',
  'other-repository': 'the merged PR it names came from a fork, or from another name of this repository',
});
// The sentence a refusal adds about what GitHub just said.
function askText(res) {
  if (res && res.ok === true) return 'Mako asked GitHub just now: its newest commit is not the last commit of a merged PR. If its PR is merged and got more commits on GitHub, fetch the repository (git fetch) and remove it again.';
  const noUse = res && NO_USE[res.error];
  if (noUse) return `Mako asked GitHub just now, but ${noUse}. If its PR is merged, fetch the repository (git fetch) and remove it again.`;
  return `Mako's list of merged PRs can be up to 20 minutes old, and it could not ask GitHub just now (${WHY_NOT[res && res.error] || 'an error in Mako'}): if its PR merged just now, try again later.`;
}

module.exports = { ASK_LIMIT, createMergedCommitAsker, askAboutCommit, askText };
