'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): which PR is a lane's own. The app finds it on GitHub by the
// branch Mako itself made for the lane, and writes it in the event log. A worker has no say in it: no
// receipt field, pane text or answer of a worker is read here. Nothing calls this yet: main.js will, once
// lanes have their own worktrees (PR #917).
//
//   const prs = createLanePrRecord({ call, append })
//     call(path)       one GET to api.github.com with the agent token -> { status, headers, message, data },
//                      whatever the status; it throws when no answer came (app-github.js, PR #1130)
//     append(event)    the event log's append -> { ok } or { ok: false, reason }
//   prs.restore(records)   once at start-up, with the event log's records
//   await prs.find(lane)   -> { ok: true, pr: { repo, number, branch } }, or { ok: false, code, reason }. A
//                      recorded PR is answered without asking GitHub again
//   prs.prOf(lane)     the recorded { repo, number, branch }, or null
//
// `lane` is { task_id, lane_id, repo, branch }: `repo` is GitHub's 'owner/name', `branch` the one Mako made
// for the lane's worktree. The branch is what names the lane here. Its task and lane ids come from the
// Composer's plan, and two plans may use the same pair, so they are only noted in the record. Nothing
// about a lane is kept but its recorded PR: the caller holds the lane and its branch, after a restart
// too, and doesn't ask for a lane Blue dropped.
//
// A PR is the lane's only when it is the one open PR of that branch, in that same repository (never a
// fork), to `main`, opened by an agent login. Anything else is no PR, with the reason. A recorded number
// is never swapped for another PR of the same branch, and is not read again here: whoever acts on it checks
// that the PR is still open, to main and on this branch, as lane-pr-ready.js (PR #1092) does.
//
// find() throws only when GitHub names a rate limit: the error has GitHub's `status`, `headers` and
// `message`, so the write gate can stop everything. Reasons are fixed text, with at most GitHub's status or
// a fault's code: never its words.

const { isAgentLogin } = require('../../.github/scripts/agent-logins');
const { schemas: { Id, GithubRepo, GitBranch } } = require('./contracts');

const PAGE_SIZE = 100;
const SHARED = new Set(['main', 'master']);

const REASONS = Object.freeze({
  bad_lane: 'the lane, its repository or its branch is not one Mako can follow',
  branch_taken: 'another lane already has this branch',
  no_pr: 'the lane\'s branch has no open PR',
  several_prs: 'the lane\'s branch has more than one open PR',
  other_base: 'the PR of the lane\'s branch does not go to main',
  not_agent: 'the PR of the lane\'s branch was not opened by an agent account',
  unread: 'the lane\'s PR could not be read from GitHub',
  not_saved: 'the lane\'s PR could not be written in the event log',
});
const no = (code, detail) => ({ ok: false, code, reason: detail ? `${REASONS[code]} (${detail})` : REASONS[code] });
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(); // GitHub's names ignore case
const isLane = (l) => !!l && Id.safeParse(l.task_id).success && Id.safeParse(l.lane_id).success && GithubRepo.safeParse(l.repo).success
  && GitBranch.safeParse(l.branch).success && !SHARED.has(l.branch.toLowerCase());
const keyOf = (l) => `${l.repo.toLowerCase()}|${l.branch}`;
const sameLane = (a, b) => a.task_id === b.task_id && a.lane_id === b.lane_id;
// A fault's code or name, when it is a plain word: its message can quote anything.
const wordOf = (e) => { const w = e && (e.code || e.name); return typeof w === 'string' && /^\w{1,40}$/.test(w) ? w : 'error'; };

const header = (headers, name) => (headers ? (typeof headers.get === 'function' ? headers.get(name) : headers[name]) : null);
function namesLimit(r) {
  if (r.status === 429) return true;
  return r.status === 403 && (header(r.headers, 'x-ratelimit-remaining') === '0' || !!header(r.headers, 'retry-after') || /rate[ _-]?limit|abuse/i.test(String(r.message || '')));
}

function createLanePrRecord(deps) {
  const d = deps || {};
  for (const n of ['call', 'append']) if (typeof d[n] !== 'function') throw new TypeError(`the record of the lanes' PRs needs ${n}`);
  const lanes = new Map(); // key -> { task_id, lane_id, repo, branch, number: null while GitHub is read, finding }

  function prOf(lane) {
    const l = isLane(lane) ? lanes.get(keyOf(lane)) : null;
    return l && sameLane(l, lane) && l.number !== null ? { repo: l.repo, number: l.number, branch: l.branch } : null;
  }

  function restore(records) {
    for (const r of Array.isArray(records) ? records : []) {
      if (!r || r.kind !== 'lane_pr' || !isLane(r) || lanes.has(keyOf(r))) continue; // the first one stays
      lanes.set(keyOf(r), { task_id: r.task_id, lane_id: r.lane_id, repo: r.repo, branch: r.branch, number: r.number, finding: null });
    }
  }

  async function ask(l) {
    const [owner] = l.repo.split('/');
    let r;
    try { r = await d.call(`/repos/${l.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${l.branch}`)}&per_page=${PAGE_SIZE}`); }
    catch (e) {
      if (e && Number.isInteger(e.status) && namesLimit(e)) throw e;
      return no('unread', e && Number.isInteger(e.status) ? `GitHub answered ${e.status}` : `no answer: ${wordOf(e)}`);
    }
    if (r && namesLimit(r)) throw Object.assign(new Error(r.message || 'rate limit'), { code: 'rate_limited', status: r.status, headers: r.headers });
    if (!r || r.status !== 200) return no('unread', `GitHub answered ${r && Number.isInteger(r.status) ? r.status : 'nothing'}`);
    // GitHub leaves out a `head` it doesn't understand and lists every open PR instead, so each one is
    // checked, and one that isn't of this branch makes the whole answer unusable.
    const list = r.data;
    const ofBranch = (p) => p && p.state === 'open' && Number.isInteger(p.number) && p.number > 0 && p.base && typeof p.base.ref === 'string'
      && p.head && p.head.ref === l.branch && p.head.repo && same(p.head.repo.full_name, l.repo) && p.base.repo && same(p.base.repo.full_name, l.repo);
    if (!Array.isArray(list) || !list.every(ofBranch)) return no('unread', 'its answer is not about this branch');
    if (list.length === 0) return no('no_pr');
    if (list.length > 1) return no('several_prs');
    const [p] = list;
    if (p.base.ref !== 'main') return no('other_base');
    if (!p.user || !isAgentLogin(p.user.login)) return no('not_agent');
    // Written before it is used: a number only in memory would be gone after a restart.
    let saved;
    try { saved = d.append({ kind: 'lane_pr', task_id: l.task_id, lane_id: l.lane_id, repo: l.repo, branch: l.branch, number: p.number }); }
    catch (e) { return no('not_saved', wordOf(e)); }
    if (!saved || saved.ok !== true) return no('not_saved'); // the log itself says why, in Logs
    l.number = p.number;
    return { ok: true, pr: { repo: l.repo, number: l.number, branch: l.branch } };
  }

  async function find(lane) {
    if (!isLane(lane)) return no('bad_lane');
    const key = keyOf(lane);
    let l = lanes.get(key);
    if (l && !sameLane(l, lane)) return no('branch_taken');
    if (l && l.number !== null) return { ok: true, pr: prOf(lane) };
    if (!l) {
      l = { task_id: lane.task_id, lane_id: lane.lane_id, repo: lane.repo, branch: lane.branch, number: null, finding: null };
      lanes.set(key, l);
      l.finding = ask(l).finally(() => { l.finding = null; if (l.number === null) lanes.delete(key); });
    }
    return l.finding; // asked twice at once, GitHub is read once
  }

  return { restore, find, prOf };
}

module.exports = { createLanePrRecord, REASONS };
