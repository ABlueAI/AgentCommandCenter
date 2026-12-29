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
//   prs.opened({ task_id, lane_id, repo, branch })   a lane's worktree is made: `repo` is GitHub's
//                      'owner/name', `branch` the one Mako made. Another branch for the same lane forgets
//                      the PR of the one before it -> { ok } or { ok: false, code, reason }
//   await prs.find({ task_id, lane_id })   -> { ok: true, pr: { repo, number, branch } }, or
//                      { ok: false, code, reason }. A recorded PR is answered without asking GitHub again
//   prs.prOf({ task_id, lane_id })   the recorded { repo, number, branch }, or null
//   prs.forTask(task_id)   (lane_id) => prOf(...): the `lanePr` that lane-pr-comment.js (PR #1103) takes. Two
//                      plans may both have a lane "a", so a lane id alone names no lane
//
// A PR is the lane's only when it is the one open PR of that branch, in that same repository (never a
// fork), to `main`, opened by an agent login. Anything else is no PR, with the reason. A recorded number
// is never swapped for another PR of the same branch: if it is closed, whoever reads it next sees that.
//
// find() throws only when GitHub names a rate limit: the error has GitHub's `status`, `headers` and
// `message`, so the write gate can stop everything. Reasons are fixed text, never GitHub's or a worker's
// words.

const { isAgentLogin } = require('../../.github/scripts/agent-logins');
const { sliceWhole } = require('../slice-whole');
const { schemas: { Id, GithubRepo, GitBranch } } = require('./contracts');

const PAGE_SIZE = 100;
const SHARED = new Set(['main', 'master']);

const REASONS = Object.freeze({
  bad_lane: 'the lane, its repository or its branch is not one Mako can follow',
  branch_taken: 'another lane already has this branch',
  no_lane: 'Mako has no branch for this lane',
  no_pr: 'the lane\'s branch has no open PR',
  several_prs: 'the lane\'s branch has more than one open PR',
  other_base: 'the PR of the lane\'s branch does not go to main',
  not_agent: 'the PR of the lane\'s branch was not opened by an agent account',
  unread: 'the lane\'s PR could not be read from GitHub',
  not_saved: 'the lane\'s PR could not be written in the event log',
  moved: 'the lane got another branch while its PR was read',
});
const no = (code, detail) => ({ ok: false, code, reason: detail ? `${REASONS[code]} (${detail})` : REASONS[code] });
const keyOf = (x) => (x && Id.safeParse(x.task_id).success && Id.safeParse(x.lane_id).success ? `${x.task_id}|${x.lane_id}` : null);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase(); // GitHub's names ignore case
const sameBranch = (a, b) => same(a.repo, b.repo) && a.branch === b.branch;

const header = (headers, name) => (headers ? (typeof headers.get === 'function' ? headers.get(name) : headers[name]) : null);
function namesLimit(r) {
  if (r.status === 429) return true;
  return r.status === 403 && (header(r.headers, 'x-ratelimit-remaining') === '0' || !!header(r.headers, 'retry-after') || /rate[ _-]?limit|abuse/i.test(String(r.message || '')));
}

function createLanePrRecord(deps) {
  const d = deps || {};
  for (const n of ['call', 'append']) if (typeof d[n] !== 'function') throw new TypeError(`the record of the lanes' PRs needs ${n}`);
  const lanes = new Map(); // key -> { task_id, lane_id, repo, branch, number: null | n, finding: null | promise }

  const prOf = (which) => {
    const l = lanes.get(keyOf(which));
    return l && l.number !== null ? { repo: l.repo, number: l.number, branch: l.branch } : null;
  };

  function restore(records) {
    for (const r of Array.isArray(records) ? records : []) {
      const key = keyOf(r);
      if (key === null) continue;
      if (r.kind === 'lane_pr') lanes.set(key, { task_id: r.task_id, lane_id: r.lane_id, repo: r.repo, branch: r.branch, number: r.number, finding: null });
      // A lane started anew gets a new worktree and branch; one Blue dropped is no longer followed.
      else if ((r.kind === 'intent' && r.action === 'start') || r.kind === 'drop') lanes.delete(key);
    }
  }

  function opened(lane) {
    const key = keyOf(lane);
    if (key === null || !GithubRepo.safeParse(lane.repo).success || !GitBranch.safeParse(lane.branch).success || SHARED.has(lane.branch.toLowerCase())) return no('bad_lane');
    for (const [k, l] of lanes) if (k !== key && sameBranch(l, lane)) return no('branch_taken');
    const had = lanes.get(key);
    if (!had || !sameBranch(had, lane)) lanes.set(key, { task_id: lane.task_id, lane_id: lane.lane_id, repo: lane.repo, branch: lane.branch, number: null, finding: null });
    return { ok: true };
  }

  async function ask(key, l) {
    const [owner] = l.repo.split('/');
    let r;
    try { r = await d.call(`/repos/${l.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${l.branch}`)}&per_page=${PAGE_SIZE}`); }
    catch (e) {
      if (e && Number.isInteger(e.status) && namesLimit(e)) throw e;
      return no('unread', 'no answer');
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
    if (lanes.get(key) !== l) return no('moved');
    // Written before it is used: a number only in memory would be gone after a restart.
    let saved;
    try { saved = d.append({ kind: 'lane_pr', task_id: l.task_id, lane_id: l.lane_id, repo: l.repo, branch: l.branch, number: p.number }); }
    catch (e) { saved = { reason: (e && (e.code || e.name)) || 'error' }; }
    if (!saved || saved.ok !== true) return no('not_saved', sliceWhole(String((saved && saved.reason) || 'no answer'), 200));
    l.number = p.number;
    return { ok: true, pr: { repo: l.repo, number: l.number, branch: l.branch } };
  }

  async function find(which) {
    const key = keyOf(which);
    const l = lanes.get(key);
    if (!l) return no('no_lane');
    if (l.number !== null) return { ok: true, pr: prOf(which) };
    if (!l.finding) l.finding = ask(key, l).finally(() => { l.finding = null; }); // asked twice at once, GitHub is read once
    return l.finding;
  }

  return { restore, opened, find, prOf, forTask: (taskId) => (laneId) => prOf({ task_id: taskId, lane_id: laneId }) };
}

module.exports = { createLanePrRecord, REASONS };
