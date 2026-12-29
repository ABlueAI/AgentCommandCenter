'use strict';
// Remove, right after a merge (issue #817, item 2). Mako's list of merged PRs can be 20 minutes old
// on a PC with no gh sign-in, so an agent whose PR Blue had just merged was refused until later.
// When that list is all that stands in the way, agent-remove.js asks GitHub's public API here about
// one commit, the worktree's own HEAD: is it the head commit of a merged PR of this repository?
//
// Only an exact answer counts: a PR that is merged, from this repository (not a fork), whose head
// commit is that very commit. Anything else, and any failure, leaves Remove refusing as before.
// No token, one request per Remove, at most ASK_LIMIT an hour: the whole PC shares 60 an hour with
// the readers in agent-prs-fallback.js and commander-read.js.
const commander = require('./commander-read');
const { fromApi } = require('./agent-prs-fallback');

const HOUR_MS = 60 * 60 * 1000;
const ASK_LIMIT = 20;
const ASK_TIMEOUT_MS = 10000;
const SHA = /^[0-9a-f]{40}$/;

// deps: { fetch, now() }. ask({ owner, name }, sha) -> { ok: true, merged } | { ok: false, error }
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
      return { ok: false, error: e instanceof commander.ReadError ? e.code : 'internal-error' };
    }
    const merged = list.map((pr) => fromApi(pr, repo.owner, repo.name))
      .some((p) => p && p.state === 'MERGED' && p.isCrossRepository === false && p.headRefOid === sha);
    return { ok: true, merged };
  }
  return { ask };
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
// The sentence a refusal adds about what GitHub just said.
function askText(res) {
  if (res && res.ok === true) return 'Mako asked GitHub just now: its newest commit is not the last commit of a merged PR.';
  return `Mako's list of merged PRs can be up to 20 minutes old, and it could not ask GitHub just now (${WHY_NOT[res && res.error] || 'an error in Mako'}): if its PR merged just now, try again later.`;
}

module.exports = { ASK_LIMIT, createMergedCommitAsker, askText };
