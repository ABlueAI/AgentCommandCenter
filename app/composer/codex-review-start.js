'use strict';

// S80, for S83's Codex review lane (docs/COMPOSER-V1.md V6): which worker's folder a review reads,
// and the pane that runs it. Nothing calls this yet: composer-core.js still answers a Codex lane with
// `not_built`. The wiring gives the Codex adapter (adapters.js createCodexAdapter) both halves:
//
//   const review = createCodexReviewStart({ root, plansOf, foldersOf, readState, open, fs?, platform? })
//   review.worktreeState({ repo, task_id, lane_id })   the adapter's `worktreeState`
//   review.launch(req)                                 the adapter's `launch`
//
//   root                       Mako's review folder, the one createReviewFiles({ root }) writes to
//   plansOf(task_id)           the task's plans, each { repo, lanes: [lane, ...] }
//   foldersOf(task_id, lane_id)   the worktree folder of each pane Mako started for that lane
//   readState(dir)             claim-check.js readWorktreeState for that folder
//   open({ cwd, command, title, task_id, lane_id, model, effort, tier })
//                              starts the visible pane; answers { ok: true, pane_id, command, cwd } with
//                              the line and folder it really started, or { ok: false, reason }
//
// Which folder: a review lane reads one worker's branch, in that worker's own worktree. The worker is
// the one Claude lane the review waits for (`after`). None, several, another Codex lane, or a worker
// with no folder or two is refused by name, never guessed: a review of the wrong branch would read as a
// pass for the right one. The folder must be a linked worktree (its .git is a file), so the shared
// checkout and a folder inside it are refused.
//
// The two halves must mean the same folder: the adapter compares the folder before and after the
// review (#658). So `launch` refuses unless the folder is the one `worktreeState` last read for the lane.
//
// Which command: the adapter hands over a finished PowerShell line. It is not run as given: `launch`
// builds the line again with codex-review.js reviewCommand from the request's model and effort and the
// lane's own run folder, and refuses a line that differs in any character. `codex_review: true` is
// answered only when `open` says it started exactly that line in exactly that folder; otherwise the
// adapter records the pane and refuses it ("a pane may be running that is not the read-only review").

const fs = require('node:fs');
const path = require('node:path');
const { schemas } = require('./contracts');
const { reviewCommand, CARD_TITLE } = require('./codex-review');
const { sliceWhole } = require('../slice-whole');

const FIELDS = ['provider', 'repo', 'model', 'effort', 'tier', 'role', 'task_id', 'lane_id', 'session_id', 'resume', 'codex_review'];
const REVIEW_FIELDS = ['command', 'brief_file', 'output_file', 'exit_file'];
const FILES = Object.freeze({ brief_file: 'brief.md', output_file: 'output.md', exit_file: 'exit.txt' });
const RUN = /^run-[1-9][0-9]{0,3}$/;

const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const why = (e) => sliceWhole(String((e && (e.code || e.message)) || e || 'error'), 200);

class ReviewStartError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'ReviewStartError';
  }
}
const refuse = (reason) => { throw new ReviewStartError(reason); };

function createCodexReviewStart(deps) {
  const d = deps || {};
  for (const n of ['plansOf', 'foldersOf', 'readState', 'open']) if (typeof d[n] !== 'function') throw new TypeError(`the Codex review start needs ${n}`);
  if (typeof d.root !== 'string' || !path.isAbsolute(d.root)) throw new TypeError('the Codex review start needs root, an absolute path');
  const fsi = d.fs || fs;
  const platform = d.platform || process.platform;
  const same = (a, b) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const lastRead = new Map(); // task and lane -> the folder worktreeState last read
  const key = (x) => `${x.task_id}\u0000${x.lane_id}`;

  // The worker the review waits for. A task may have several plans; every one that holds the lane must
  // name the same worker.
  function workerOf(x) {
    const plans = d.plansOf(x.task_id);
    if (!Array.isArray(plans)) refuse('the task\'s plans could not be read');
    const workers = new Set();
    for (const plan of plans) {
      if (!isObject(plan) || !Array.isArray(plan.lanes)) refuse('a plan of the task could not be read');
      const lane = plan.lanes.find((l) => isObject(l) && l.lane_id === x.lane_id);
      if (!lane) continue;
      if (plan.repo !== x.repo) refuse('the plan is for another repository');
      if (lane.provider !== 'codex') refuse(`lane ${x.lane_id} is not a Codex review lane`);
      const after = [...new Set(lane.after || [])];
      if (after.length !== 1) {
        refuse(after.length ? `the review waits for ${after.length} workers, and a review reads one worker's branch: propose one review for each`
          : 'the review names no worker to review: it must wait for exactly one ("after")');
      }
      const worker = plan.lanes.find((l) => isObject(l) && l.lane_id === after[0]);
      if (!worker || worker.provider !== 'claude') refuse(`lane ${after[0]}, which the review waits for, is not a worker with a branch of its own`);
      workers.add(after[0]);
    }
    if (workers.size === 0) refuse(`no plan of this task has lane ${x.lane_id}`);
    if (workers.size > 1) refuse(`the task's plans name different workers for review ${x.lane_id}`);
    return [...workers][0];
  }

  function folderOf(x) {
    const worker = workerOf(x);
    const given = d.foldersOf(x.task_id, worker);
    if (!Array.isArray(given)) refuse(`the folder of worker ${worker} could not be read`);
    const folders = [];
    for (const dir of given) {
      if (typeof dir !== 'string' || !path.isAbsolute(dir) || /[\x00-\x1f\x7f]/.test(dir)) refuse(`the folder of worker ${worker} is not a full path`);
      let real;
      let git;
      try {
        real = fsi.realpathSync.native(dir);
        git = fsi.lstatSync(path.join(real, '.git'));
      } catch (e) { refuse(`the folder of worker ${worker} could not be opened (${why(e)})`); }
      if (!git.isFile()) refuse(`the folder of worker ${worker} is not a worktree of its own`);
      if (!folders.some((f) => same(f, real))) folders.push(real);
    }
    if (folders.length === 0) refuse(`worker ${worker} has no folder on record`);
    if (folders.length > 1) refuse(`worker ${worker} has ${folders.length} folders on record, and Mako can't tell which one to review`);
    return folders[0];
  }

  async function worktreeState(x) {
    if (!isObject(x)) return { state: 'unreadable', reason: 'no lane was named' };
    lastRead.delete(key(x));
    let dir;
    try { dir = folderOf(x); } catch (e) { return { state: 'unreadable', reason: why(e) }; }
    const st = await d.readState(dir); // a throw is the adapter's to name
    if (st && st.state === 'ok') lastRead.set(key(x), dir);
    return st;
  }

  // The line the pane runs, built here from checked parts, or a refusal.
  function commandOf(req) {
    if (!isObject(req)) refuse('the request is not an object');
    const extra = Object.keys(req).find((k) => !FIELDS.includes(k));
    if (extra) refuse(`unknown field ${JSON.stringify(sliceWhole(extra, 40))}`);
    if (req.provider !== 'codex') refuse('this starts only a Codex review lane');
    for (const [n, schema] of [['repo', schemas.RepoName], ['tier', schemas.Tier], ['task_id', schemas.Id], ['lane_id', schemas.Id]]) {
      if (!schema.safeParse(req[n]).success) refuse(`${n} is malformed`);
    }
    if (req.role !== undefined && req.role !== null) refuse('a review lane has no role');
    if (req.resume === true || (req.session_id !== undefined && req.session_id !== null)) refuse('a review lane never resumes a session');
    const r = req.codex_review;
    if (!isObject(r) || Object.keys(r).length !== REVIEW_FIELDS.length || !REVIEW_FIELDS.every((k) => typeof r[k] === 'string')) refuse('the review\'s command and files are malformed');
    // The three files are this lane's own, in one run folder of Mako's review folder.
    const run = path.basename(path.dirname(r.brief_file));
    if (!RUN.test(run)) refuse('the review\'s files are not in a run folder');
    const dir = path.join(d.root, req.task_id, req.lane_id, run);
    for (const [k, name] of Object.entries(FILES)) if (r[k] !== path.join(dir, name)) refuse('the review\'s files are not in this lane\'s own run folder');
    const { command } = reviewCommand({ model: req.model, effort: req.effort, briefFile: r.brief_file, outputFile: r.output_file, exitFile: r.exit_file });
    if (r.command !== command) refuse('the review\'s command is not the one Mako builds for it');
    return command;
  }

  async function launch(req) {
    let command;
    let cwd;
    try {
      command = commandOf(req);
      cwd = folderOf(req);
      const read = lastRead.get(key(req));
      if (read === undefined) refuse('the worker\'s folder was not read before the review');
      if (!same(read, cwd)) refuse('the worker\'s folder is not the one Mako read before the review');
    } catch (e) { return { ok: false, reason: `the Codex review was not started: ${why(e)}` }; }
    const res = await d.open({ cwd, command, title: CARD_TITLE, task_id: req.task_id, lane_id: req.lane_id, model: req.model, effort: req.effort, tier: req.tier });
    if (!isObject(res) || res.ok !== true) {
      return { ok: false, reason: isObject(res) && typeof res.reason === 'string' && res.reason ? sliceWhole(res.reason, 300) : 'the pane\'s start gave no answer' };
    }
    return { ok: true, pane_id: res.pane_id, codex_review: res.command === command && typeof res.cwd === 'string' && same(res.cwd, cwd) };
  }

  return { worktreeState, launch };
}

module.exports = { createCodexReviewStart, ReviewStartError };
