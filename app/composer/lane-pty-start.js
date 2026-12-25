'use strict';

// S80 part 2, step 3b (third piece): pty-start for a Composer lane's pane.
//
// lane-launch.js keeps a lane's launch request in main and asks the window to open a pane for it
// with only the request's id. The renderer then reserves a pane id as for any pane (pty-reserve) and
// calls pty-start naming that request:
//
//   ipcRenderer.invoke('pty-start', { cols, rows }, paneId, requestId)
//
// app/main.js sends that call here instead of to its ordinary start path. This module:
//   1. checks the sender first (main's own ipcSenderRefusal), so an untrusted call spends nothing;
//   2. takes from the renderer only the terminal size (cols, rows), never a launch field;
//   3. claims the request once (lanes.claim) and turns its fields into pty-start's words
//      (lanePtyOpts: opus-5.5 -> opus, the folder from main's own rail lookup, fenced roles refused);
//   4. starts the pane through main's ordinary start path (`start`), so every one of pty-start's
//      checks runs on those main-built opts: classification, the folder authorizer, the role
//      definition, the admission claim and the environment scrub;
//   5. answers the lane: lanes.started(requestId, paneId) when the pane runs, lanes.failed(...) with
//      the refusal's reason otherwise, so the adapter's launch never waits for the 60 s expiry.
//      Before answering a started pane, it tells `onStarted(paneId, fields)` (optional; main.js
//      passes lane-pane-calls.js noteLanePane), so the adapter's write and status reach that pane
//      only. A throw there is logged with the pane id, and the lane is told it failed
//      (lane-pane-untracked: a pane may be running that the Composer can't reach), never started twice.
//
// Its own git worktree (S80 part 2b): with `makeWorktree(repoDir, fields)` given, step 3's folder is
// the repository's checkout only as the source; main makes a new worktree for the lane from it, the
// same way the New agent dialog does (app/main.js makeAgentWorktree), and the pane starts there, never
// in the shared checkout. `handle` then answers a promise. It must answer { ok: true, dir } with an
// absolute folder; a refusal, a rejection or any other answer refuses the lane as
// lane-worktree-failed, with nothing started. Without it, lane-pty-opts.js refuses every lane as
// lane-worktree-not-wired. Making the worktree is awaited and may outlast the request's 60 s
// expiry, so once it answers, the request is checked again (lanes.live) before anything starts: an
// expired request starts no pane (lane-request-expired) and Logs name the worktree that was left,
// which shows in the agent list like any agent (Codex's finding on #917).
//
// Its authority level (S80 part 2b, S10): with `authorityLevel()` given (main's own stored setting,
// never the renderer's), the pane gets `opts.authority`, so pty-start's applyAuthority gives it the
// same permission mode an ordinary pane at that level gets. No stored level is 'medium', the
// renderer's own default (renderer/authority-choice.js); Maximum is refused (a lane never opens a
// cloud session), and so is an unknown or unreadable value. It is read before the worktree is made,
// so a refused level leaves nothing on disk.
//
// The lane's session id (minted by the Claude adapter, adapters.js) goes to `start` beside the
// opts, never inside them, so pty-start's renderer-facing fields stay what they were. A lane's resume
// is refused for now: pty-start's resume check reads only session memory's own offer, and a lane's
// record lives in the dispatch core (named in #839's TLDR as a later step).

const { lanePtyOpts } = require('./lane-pty-opts');
const path = require('node:path');
const { sliceWhole } = require('../slice-whole');

const SIZE_FIELDS = new Set(['cols', 'rows']);

const REASON = Object.freeze({
  SENDER: 'untrusted-sender',
  RENDERER_FIELDS: 'lane-renderer-fields',
  RESUME: 'lane-resume-not-wired',
  START_THREW: 'lane-start-threw',
  START_REFUSED: 'lane-start-refused',
  UNTRACKED: 'lane-pane-untracked',
  WORKTREE_FAILED: 'lane-worktree-failed',
  AUTHORITY_MAXIMUM: 'lane-authority-maximum',
  AUTHORITY_UNKNOWN: 'lane-authority-unknown',
  AUTHORITY_UNREADABLE: 'lane-authority-unreadable',
});
const LOCAL_LEVELS = new Set(['minimum', 'medium', 'high']);
const DEFAULT_LEVEL = 'medium';

function isLaneDir(dir) {
  return typeof dir === 'string' && path.isAbsolute(dir) && !/[\x00-\x1f\x7f]/.test(dir);
}

function createLanePtyStart(deps) {
  const d = deps || {};
  for (const name of ['senderRefusal', 'repoDir', 'start']) {
    if (typeof d[name] !== 'function') throw new TypeError(`lane pty-start needs ${name}`);
  }
  if (!d.lanes || typeof d.lanes.claim !== 'function' || typeof d.lanes.started !== 'function' || typeof d.lanes.failed !== 'function') {
    throw new TypeError('lane pty-start needs the lane launcher');
  }
  if (d.makeWorktree !== undefined && typeof d.lanes.live !== 'function') throw new TypeError('lane pty-start: makeWorktree needs the lane launcher\'s live check');
  if (!(d.validRoles instanceof Set) || !(d.fencedRoles instanceof Set)) throw new TypeError('lane pty-start needs validRoles and fencedRoles');
  const log = typeof d.log === 'function' ? d.log : () => {};
  if (d.onStarted !== undefined && typeof d.onStarted !== 'function') throw new TypeError('lane pty-start: onStarted must be a function');
  if (d.makeWorktree !== undefined && typeof d.makeWorktree !== 'function') throw new TypeError('lane pty-start: makeWorktree must be a function');
  if (d.authorityLevel !== undefined && typeof d.authorityLevel !== 'function') throw new TypeError('lane pty-start: authorityLevel must be a function');
  const { lanes } = d;

  // Answers the lane once. A request that can't be answered any more (expired meanwhile) is logged,
  // never thrown back into pty-start's reply.
  function answer(fn, requestId, value) {
    try { fn(requestId, value); return true; } catch (err) {
      log(`[composer] lane answer not delivered [${(err && err.code) || 'error'}]`);
      return false;
    }
  }
  function refuse(requestId, reason, claimed) {
    if (claimed) answer(lanes.failed, requestId, reason);
    log(`[composer] lane pane refused [${reason}]`);
    return { ok: false, error: reason };
  }

  function handle(event, rendererOpts, paneId, requestId) {
    if (d.senderRefusal(event)) return { ok: false, error: REASON.SENDER };
    // The renderer names the request and the terminal size, nothing else. A launch field here is
    // refused before the request is claimed, so it can't be spent by a call that would be refused.
    if (!rendererOpts || typeof rendererOpts !== 'object' || Array.isArray(rendererOpts)
      || Object.keys(rendererOpts).some((k) => !SIZE_FIELDS.has(k))) {
      return refuse(requestId, REASON.RENDERER_FIELDS, false);
    }
    let fields;
    try { fields = lanes.claim(requestId); } catch (err) {
      return refuse(requestId, `lane-request-${(err && err.code) || 'unreadable'}`, false);
    }
    const worktrees = d.makeWorktree ? true : d.worktrees;
    const built = lanePtyOpts(fields, { repoDir: d.repoDir, validRoles: d.validRoles, fencedRoles: d.fencedRoles, worktrees });
    if (!built.ok) return refuse(requestId, built.reason, true);
    if (built.resume) return refuse(requestId, REASON.RESUME, true);
    const opts = { ...built.opts };
    if (rendererOpts.cols !== undefined) opts.cols = rendererOpts.cols;
    if (rendererOpts.rows !== undefined) opts.rows = rendererOpts.rows;
    if (d.authorityLevel) {
      let level;
      try { level = d.authorityLevel(); } catch { return refuse(requestId, REASON.AUTHORITY_UNREADABLE, true); }
      if (level === undefined || level === null) level = DEFAULT_LEVEL;
      if (level === 'maximum') return refuse(requestId, REASON.AUTHORITY_MAXIMUM, true);
      if (!LOCAL_LEVELS.has(level)) return refuse(requestId, REASON.AUTHORITY_UNKNOWN, true);
      opts.authority = level;
    }
    if (!d.makeWorktree) return startLane(event, opts, paneId, requestId, built, fields);

    let made;
    try { made = Promise.resolve(d.makeWorktree(built.opts.cwd, fields)); } catch (err) { made = Promise.reject(err); }
    return made.then((r) => {
      if (!r || r.ok !== true || !isLaneDir(r.dir)) {
        const why = r && typeof r.reason === 'string' ? sliceWhole(r.reason.replace(/[\x00-\x1f\x7f]/g, ' '), 120) : 'no folder';
        log(`[composer] lane worktree not made [${why}]`);
        return refuse(requestId, REASON.WORKTREE_FAILED, true);
      }
      // The request may have expired while the worktree was made: the adapter has then been told the
      // launch failed, so starting a pane now would leave one the Composer never tracks.
      try { lanes.live(requestId); } catch (err) {
        const why = `lane-request-${(err && err.code) || 'unreadable'}`;
        log(`[composer] lane pane not started after its worktree [${why}]; worktree left at ${sliceWhole(r.dir, 200)}`);
        return { ok: false, error: why };
      }
      return startLane(event, { ...opts, cwd: r.dir }, paneId, requestId, built, fields);
    }, (err) => {
      log(`[composer] lane worktree threw [${(err && (err.code || err.name)) || 'error'}]`);
      return refuse(requestId, REASON.WORKTREE_FAILED, true);
    });
  }

  function startLane(event, opts, paneId, requestId, built, fields) {
    const where = Object.freeze({ worktree: d.makeWorktree ? opts.cwd : null });
    let res;
    try { res = d.start(event, opts, paneId, Object.freeze({ sessionId: built.sessionId, tier: built.tier })); } catch (err) {
      answer(lanes.failed, requestId, REASON.START_THREW);
      throw err;
    }
    if (res && res.ok === true) {
      // A pane that started but couldn't be noted as a lane pane can't be written to or read by the
      // Composer, so the lane is told it failed, with a reason that says a pane may be running.
      let noted = true;
      if (d.onStarted) {
        try { d.onStarted(res.id, fields, where); } catch (err) {
          noted = false;
          log(`[composer] lane pane ${sliceWhole(String(res.id), 40)} started but not noted as a lane pane [${(err && err.name) || 'error'}]`);
        }
      }
      if (noted) answer(lanes.started, requestId, res.id);
      else answer(lanes.failed, requestId, REASON.UNTRACKED);
    } else {
      const why = res && typeof res.error === 'string' && res.error ? res.error : REASON.START_REFUSED;
      answer(lanes.failed, requestId, why);
    }
    return res;
  }

  return { handle };
}

module.exports = { createLanePtyStart, REASON };
