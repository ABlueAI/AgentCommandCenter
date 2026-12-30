'use strict';
// The agent list's PR data without a GitHub sign-in (fix four, item 3). On Blue's PC `gh` is signed
// out on purpose and for good (BLUE-CHECKLIST.md step 49), so `gh pr list` (main.js fetchAgentPrs)
// fails there and merged work stayed "Idle" with its branch name. main.js uses gh only when it
// works; otherwise it builds the same PR list from two sources, neither of which needs a sign-in:
//
//   1. git itself: the merge commits on the fetched default branch's first-parent line. Each
//      "Merge pull request #N from <owner>/<branch>" commit's second parent is that PR's head
//      commit, so a worktree whose HEAD is exactly that commit has been merged through PR #N: it is
//      "Finished" (agent-list.js mergedPrOf). A commit that is itself on the first-parent line (a
//      fresh worktree cut from main, with no commits of its own) is never taken as a PR head, so a
//      fresh worktree is never Finished. A merge from another owner (a fork) is left out, as gh's
//      isCrossRepository entries are.
//   2. GitHub's public REST API with no token (commander-read.js getJson, as daily-notes.js reads it),
//      for titles and "ready for review": the open PRs, one request a page of 100 up to
//      MAX_OPEN_PAGES pages, and the newest 100 closed ones, at most once per repository per
//      PUBLIC_TTL_MS. More open PRs than that is `partial`, which noteFor names. The whole PC shares
//      60 unauthenticated requests an hour (brain-ready.js lists who else uses them), so a failed
//      read is cached for the same time and never retried in a loop.
//
// Everything here returns entries in gh's own shape (number, title, state, isDraft, headRefName,
// headRefOid, isCrossRepository), so main.js runs them through the same checks as gh's output.
// Dependencies are passed in (git, fetch, clock), so agent-prs-fallback.test.js runs it all offline.

const commander = require('./commander-read');

const PUBLIC_TTL_MS = 15 * 60 * 1000;
const PAGE_SIZE = 100; // GitHub's most per request
const MAX_OPEN_PAGES = 3; // this repository had 186 open PRs on 2026-12-30: 2 pages, 12 requests an hour with the closed ones
const PUBLIC_REQUESTS = MAX_OPEN_PAGES + 1; // at most, per repository per PUBLIC_TTL_MS
const MERGE_LOG_LIMIT = 3000;
const FETCH_TIMEOUT_MS = 20000;
// The default branch as last fetched: origin/HEAD when the clone has it, else main, else master.
const DEFAULT_REFS = Object.freeze(['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']);
const MERGE_SUBJECT = /^Merge pull request #([1-9][0-9]{0,8}) from ([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?)\/(\S{1,255})$/;
const SHA = /^[0-9a-f]{40}$/;

// "https://github.com/<owner>/<name>" (main.js remoteToHttps) -> { owner, name }, or null for a
// remote that is not on github.com.
function githubRepoOf(httpsUrl) {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?)\/([A-Za-z0-9._-]{1,100})\/?$/.exec(String(httpsUrl || '').trim());
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return { owner: m[1], name: m[2].replace(/\.git$/, '') };
}

// `git log --first-parent -z --format=%H%x1f%P%x1f%s%x1f%b` output -> { prs, merges }. prs: one MERGED entry
// per "Merge pull request" commit from `owner` (case-insensitive, as GitHub logins are), newest
// first, titled from the merge commit's body (the public API's title wins when it has one).
function parseMergeLog(text, owner) {
  const firstParent = new Set();
  const found = [];
  // `git log -z`: one record per commit, ended by NUL, which no commit message can hold; fields split
  // by \x1f. A record whose subject or body holds \x1f (text a PR's author chose) is left out, so a
  // title can never forge another record or field.
  for (const rec of String(text || '').split('\0')) {
    const line = rec.replace(/^\r?\n/, '');
    if (!line) continue;
    const fields = line.split('\x1f');
    if (fields.length !== 4) continue;
    const [hash, parents, subject, body] = fields;
    if (!SHA.test(hash || '')) continue;
    firstParent.add(hash);
    const ps = String(parents || '').split(' ');
    if (ps.length !== 2 || !ps.every((p) => SHA.test(p))) continue;
    const m = MERGE_SUBJECT.exec(String(subject || ''));
    if (!m) continue;
    // GitHub writes the PR's title as the first line of the merge commit's body (merge-history.js
    // reads it the same way). Checked again in main (prEntryProblem, then agentPrsKept's control and
    // direction check) like any title.
    const title = String(body || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    found.push({ number: Number(m[1]), owner: m[2], branch: m[3], head: ps[1], title: title.slice(0, 1024) });
  }
  const own = String(owner || '').toLowerCase();
  const seen = new Set();
  const prs = [];
  for (const f of found) {
    // A head on the first-parent line is main's own commit (a fast-forward), never a worktree's
    // own work: matching it would mark a fresh worktree Finished.
    if (firstParent.has(f.head) || seen.has(f.number)) continue;
    seen.add(f.number);
    prs.push({ number: f.number, title: f.title, state: 'MERGED', isDraft: false, headRefName: f.branch, headRefOid: f.head,
      isCrossRepository: !own || f.owner.toLowerCase() !== own });
  }
  return { prs, merges: found.length };
}

// Reads the merge log through `git(args, cwd)`, trying each default ref in turn.
// -> { ok: true, prs, ref } | { ok: false, error: 'no-default-branch' | 'git-failed', detail }
async function readMergedFromGit(git, repo, owner) {
  let lastError = null;
  for (const ref of DEFAULT_REFS) {
    // `--quiet` makes a missing ref exit 1 with nothing on stderr; any other failure (no git, a
    // timeout, a safe.directory refusal, a damaged repository) is git failing, and is named as such.
    try { await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo); } catch (e) {
      const missing = e && e.code === 1 && !String(e.stderrExcerpt || '').trim();
      if (!missing) lastError = e;
      continue;
    }
    try {
      const out = await git(['log', '--first-parent', `-n${MERGE_LOG_LIMIT}`, '-z', '--format=%H%x1f%P%x1f%s%x1f%b', ref, '--'], repo);
      return Object.assign({ ok: true, ref }, parseMergeLog(out, owner));
    } catch (e) { lastError = e; }
  }
  if (lastError) return { ok: false, error: 'git-failed', detail: String((lastError && lastError.message) || lastError).split(/\r?\n/)[0].slice(0, 200) };
  return { ok: false, error: 'no-default-branch', detail: 'no origin/HEAD, origin/main or origin/master (fetch the repository first)' };
}

// One public-API pull request -> gh's shape, or null when it is not as expected.
function fromApi(pr, owner, name) {
  if (!pr || typeof pr !== 'object' || !pr.head || typeof pr.head !== 'object') return null;
  const full = `${owner}/${name}`.toLowerCase();
  const headRepo = pr.head.repo && typeof pr.head.repo.full_name === 'string' ? pr.head.repo.full_name.toLowerCase() : null;
  let state = null;
  if (pr.state === 'open') state = 'OPEN';
  else if (pr.state === 'closed') state = typeof pr.merged_at === 'string' && pr.merged_at ? 'MERGED' : 'CLOSED';
  return {
    number: pr.number, title: pr.title, state, isDraft: pr.draft === true ? true : (pr.draft === false ? false : pr.draft),
    headRefName: pr.head.ref, headRefOid: pr.head.sha, isCrossRepository: headRepo !== full,
    labels: pr.labels,
  };
}

// S81 (the violet node, "Held by Blue"): the label that says a PR waits on Blue, or ''. AGENTS.md puts
// `needs-blue` on a PR with an open question for him; `hold` is one he parked. Only this fixed word
// goes on, never a label's own text. GitHub's label names ignore case.
const BLUE_LABELS = Object.freeze(['needs-blue', 'hold']);
function blueLabel(labels) {
  const names = Array.isArray(labels) ? labels.map((l) => (l && typeof l.name === 'string' ? l.name.toLowerCase() : '')) : [];
  return BLUE_LABELS.find((name) => names.includes(name)) || '';
}

// The public API reader, with its own cache and request budget per repository.
// deps: { fetch, now() }. read(owner, name) -> { ok: true, list, partial, at } | { ok: false, error, status, at }
function createPublicPrReader(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const cache = new Map(); // owner/name -> { at, promise }
  const spent = new Map(); // owner/name -> [request times]
  const fetchImpl = typeof d.fetch === 'function' ? (url, opts) => {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
    return d.fetch(url, signal ? Object.assign({}, opts, { signal }) : opts);
  } : null;
  function budgetLeft(key, t) {
    const list = (spent.get(key) || []).filter((x) => t - x < PUBLIC_TTL_MS);
    spent.set(key, list);
    return PUBLIC_REQUESTS - list.length;
  }
  async function load(owner, name, key, t) {
    if (budgetLeft(key, t) < PUBLIC_REQUESTS) return { ok: false, error: 'budget-spent', status: 0, at: t };
    const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls`;
    const list = [];
    let partial = true; // until an open page that is not full: a full last page may not be the end
    const ask = async (query) => {
      spent.get(key).push(t); // the read's own time, so the budget window and the cache window match
      const got = await commander.getJson(fetchImpl, `${base}?${query}`);
      list.push(...got);
      return got.length;
    };
    try {
      for (let page = 1; page <= MAX_OPEN_PAGES && partial; page++) {
        partial = await ask(`state=open&per_page=${PAGE_SIZE}&page=${page}`) >= PAGE_SIZE;
      }
      await ask(`state=closed&sort=updated&direction=desc&per_page=${PAGE_SIZE}`);
    } catch (e) {
      const code = e instanceof commander.ReadError ? e.code : 'internal-error';
      return { ok: false, error: code, status: e && Number.isInteger(e.status) ? e.status : 0, at: t };
    }
    return { ok: true, list: list.map((pr) => fromApi(pr, owner, name)), partial, at: t };
  }
  function read(owner, name) {
    const key = `${owner}/${name}`.toLowerCase();
    const t = now();
    const hit = cache.get(key);
    if (hit && t - hit.at < PUBLIC_TTL_MS) return hit.promise;
    const entry = { at: t, promise: load(owner, name, key, t) };
    cache.set(key, entry);
    return entry.promise;
  }
  return { read, _spent: (owner, name) => (spent.get(`${owner}/${name}`.toLowerCase()) || []).length };
}

// git's merged entries and the API's entries -> one list, newest first. The API's entry for a PR
// wins (it has the title and the draft state); a git entry fills in a merge the API's newest 100
// closed PRs don't reach.
function combine(gitPrs, apiPrs) {
  const byNumber = new Map();
  for (const p of Array.isArray(gitPrs) ? gitPrs : []) byNumber.set(p.number, p);
  for (const p of Array.isArray(apiPrs) ? apiPrs : []) {
    if (!p || !Number.isInteger(p.number)) continue;
    const g = byNumber.get(p.number);
    // git's head for a merged PR is the commit that was merged, which the API also gives; if the two
    // differ (a force-push after a merge is not possible, but a malformed answer is), git wins.
    byNumber.set(p.number, g && g.headRefOid !== p.headRefOid ? Object.assign({}, p, { headRefOid: g.headRefOid }) : p);
  }
  return [...byNumber.values()].sort((a, b) => b.number - a.number);
}

// The one plain line the agent list shows when part of its PR data can't be read, or ''.
const PUBLIC_WORDS = Object.freeze({
  'rate-limited': 'GitHub\'s hourly limit for this PC is used up',
  'network-error': 'GitHub could not be reached',
  'http-error': 'GitHub refused the request',
  'bad-response': 'GitHub\'s answer was not readable',
  'budget-spent': 'it was already read in the last 15 minutes',
  'not-github': 'the repository is not on github.com',
  'origin-unreadable': 'git could not read the repository\'s origin',
  'internal-error': 'Mako hit an error reading it',
});
function noteFor(gitRes, apiRes, ownerKnown = true) {
  const gitOk = gitRes && gitRes.ok === true;
  const apiOk = apiRes && apiRes.ok === true;
  // Any note makes the brain tab say "PR not known", not "no PR" (brain-stage.js panePr, prVerdict).
  const cut = apiOk && apiRes.partial === true ? `Only the newest ${MAX_OPEN_PAGES * PAGE_SIZE} open PRs were read, so an older open PR may be missing here.` : '';
  if (gitOk && apiOk) return cut;
  // With no github.com origin, no merge can be told from a fork's, so nothing is Finished.
  if (!ownerKnown && !apiOk) {
    const why = apiRes && apiRes.error === 'origin-unreadable' ? 'git could not read the repository\'s origin' : 'the repository\'s origin is not a github.com address Mako reads';
    return `Pull-request data can't be read: ${why}, so nothing is marked Finished or ready for review.`;
  }
  if (!gitOk && !apiOk) return 'Pull-request data can\'t be read (no gh sign-in, no merge history in git, and GitHub not readable): nothing is marked Finished or ready for review.';
  if (!gitOk) return `Merged work can't be read from git (${(gitRes && gitRes.error) || 'git-failed'}): only the newest 100 closed PRs can mark an agent Finished.${cut && ` ${cut}`}`;
  const why = PUBLIC_WORDS[apiRes && apiRes.error] || 'it could not be read';
  return `Open PRs' titles and "ready for review" are missing: ${why}. Finished, and merged PRs' titles, still come from git.`;
}

module.exports = {
  PUBLIC_TTL_MS, PUBLIC_REQUESTS, MAX_OPEN_PAGES, DEFAULT_REFS, MERGE_SUBJECT,
  githubRepoOf, parseMergeLog, readMergedFromGit, fromApi, blueLabel, createPublicPrReader, combine, noteFor,
};
