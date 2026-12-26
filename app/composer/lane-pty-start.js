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
//      (lanePtyOpts: opus-5.6 -> opus, the folder from main's own rail lookup, fenced roles refused);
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
// The lane's session id (minted by the Claude adapter, adapters.js) goes to `start` beside the
// opts, never inside them, so pty-start's renderer-facing fields stay what they were. A lane's resume
// is refused for now: pty-start's resume check reads only session memory's own offer, and a lane's
// record lives in the dispatch core (named in #839's TLDR as a later step).

const { lanePtyOpts } = require('./lane-pty-opts');
const { sliceWhole } = require('../slice-whole');

const SIZE_FIELDS = new Set(['cols', 'rows']);

const REASON = Object.freeze({
  SENDER: 'untrusted-sender',
  RENDERER_FIELDS: 'lane-renderer-fields',
  RESUME: 'lane-resume-not-wired',
  START_THREW: 'lane-start-threw',
  START_REFUSED: 'lane-start-refused',
  UNTRACKED: 'lane-pane-untracked',
});

function createLanePtyStart(deps) {
  const d = deps || {};
  for (const name of ['senderRefusal', 'repoDir', 'start']) {
    if (typeof d[name] !== 'function') throw new TypeError(`lane pty-start needs ${name}`);
  }
  if (!d.lanes || typeof d.lanes.claim !== 'function' || typeof d.lanes.started !== 'function' || typeof d.lanes.failed !== 'function') {
    throw new TypeError('lane pty-start needs the lane launcher');
  }
  if (!(d.validRoles instanceof Set) || !(d.fencedRoles instanceof Set)) throw new TypeError('lane pty-start needs validRoles and fencedRoles');
  const log = typeof d.log === 'function' ? d.log : () => {};
  if (d.onStarted !== undefined && typeof d.onStarted !== 'function') throw new TypeError('lane pty-start: onStarted must be a function');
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
    const built = lanePtyOpts(fields, { repoDir: d.repoDir, validRoles: d.validRoles, fencedRoles: d.fencedRoles, worktrees: d.worktrees });
    if (!built.ok) return refuse(requestId, built.reason, true);
    if (built.resume) return refuse(requestId, REASON.RESUME, true);
    const opts = { ...built.opts };
    if (rendererOpts.cols !== undefined) opts.cols = rendererOpts.cols;
    if (rendererOpts.rows !== undefined) opts.rows = rendererOpts.rows;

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
        try { d.onStarted(res.id, fields); } catch (err) {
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
