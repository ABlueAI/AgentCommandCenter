'use strict';

const path = require('node:path');

// S80 part 2, step 4a: the calls the Composer's Claude adapter makes on a lane's running pane
// (adapters.js `write(pane_id, data)` and `status(pane_id)`), on main's own pieces.
//
//   const calls = createLanePaneCalls({ writeDirect, viewFor, now });
//   calls.noteLanePane(paneId, fields)  lane-pty-start.js's onStarted: the pane runs for a lane
//   calls.write(paneId, data)           { ok: true } or { ok: false, reason }
//   calls.status(paneId)                the contract's PaneStatus, or null when no lane pane has it
//   calls.isLanePane(paneId)
//   calls.stateChange(view)             main.js's pane-status publishView: { paneId, state } when a lane
//                                       pane's state changed since the last one fed, else null
//   calls.readReceipt(paneId)           only when `readStore` is given: the lane pane's receipt
//                                       (receipt-store.js read), for this turn only
//
// Only panes that lane-pty-start.js started for a Composer lane are reachable. A pane Blue opened
// himself is never written to or read here, whatever id a call names: `write` refuses it as
// 'not-a-lane-pane' and `status` answers null, which the adapter reports as "gone".
//
// write: through the one production PTY write primitive, admission-pty-boundary.js writeDirect (main
// passes it in), so the turn admission budget's direct-input block holds for a lane's pane exactly
// as for Blue's typing. Nothing here writes to a PTY handle itself.
//
// status: the pane-status registry's view (viewFor), mapped onto the dispatch contract's states, plus
// the model, effort and tier the lane was started with (the request's own words, such as
// "opus-5.5", never the launcher's "opus"). `since` is when this module first saw the mapped state.
//   idle        -> starting      the session is up and no turn has run yet (send-path.js sends)
//   working     -> working
//   attention   -> needs_you     a permission prompt or a question
//   turn ended  -> turn_ended
//   exited      -> gone
//   failed      -> stalled       the turn failed (StopFailure); its own "Failed" state is a later
//                                step of part 2 (#839's TLDR), so for now it is held, not sent to
//   unknown     -> stalled       no hook signal: a brief is never sent into a pane Mako can't read
// A view the registry doesn't have (the pane was closed and released) is null, so "gone".
//
// stateChange (S80 part 2, step 4c): the feed of pane states into the dispatch core
// (dispatch-server.js core.onPaneState), which delivers a queued brief once a lane's turn has ended
// and keeps the lane watch's clock. It takes the view pane-status publishes, and answers only for a
// lane pane whose state differs from the last one it answered, so a repeated view is fed once. It
// keeps its own last fed state, apart from status()'s: a status() poll that saw the change first must
// not swallow the feed. Each published change also updates status()'s state and `since`, so a turn
// that starts and ends between two status() polls still answers with a new `since`. The state is status()'s, except pane-status's "unknown", which is fed as
// lane-watch.js's own 'unknown' ("the status couldn't be read"), never as stalled: the watch keeps
// a pane it can't read apart from one that is gone or stalled. A view that names no pane, or any
// pane no lane started, answers null.
//
// readReceipt (S80 part 2, step 4b): the adapter's `readReceipt(pane_id)` (adapters.js), through
// receipt-store.js's read(paneId, since), which main passes in as `readStore`. `since` is when this
// module last wrote to that pane with an { ok: true } answer (Esc alone excepted: it starts no turn), so a receipt from an earlier turn never
// counts as this one's; a pane nothing was written to yet answers the store's own "none, no_turn". A
// pane no lane started answers "none, no_receipt_file", never another pane's receipt. A store that
// throws or answers something that isn't an object is a read error ("unreadable", why 'read_error'),
// which the lane watch doesn't charge to the worker. Without `readStore` there is no readReceipt, and
// composer-app.js refuses to start with pane_calls_not_wired, as it does today.
//
// Pure: no Electron, filesystem or process; main.js passes the pieces, the tests pass fakes.

const { schemas } = require('./contracts');
const { sliceWhole } = require('../slice-whole');

const STATE_MAP = Object.freeze({
  idle: 'starting',
  working: 'working',
  attention: 'needs_you',
  'turn ended': 'turn_ended',
  exited: 'gone',
  failed: 'stalled',
  unknown: 'stalled',
});
const STATE_REASON = Object.freeze({
  failed: 'the pane\'s turn failed (pane-status: failed)',
  unknown: 'the pane\'s state is unknown (pane-status has no signal)',
});

const REASON = Object.freeze({
  NOT_LANE: 'not-a-lane-pane',
  NOT_TEXT: 'lane-write-not-text',
  WRITE_THREW: 'lane-write-failed',
  NO_ANSWER: 'lane-write-no-answer',
});

function createLanePaneCalls(deps) {
  const d = deps || {};
  for (const name of ['writeDirect', 'viewFor']) {
    if (typeof d[name] !== 'function') throw new TypeError(`lane pane calls need ${name}`);
  }
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const iso = () => new Date(now()).toISOString().replace(/(\.\d{3})\d*Z$/, '$1Z');
  if (d.readStore !== undefined && typeof d.readStore !== 'function') throw new TypeError('lane pane calls: readStore must be a function');
  // paneId -> { model, effort, tier, state, since, fed, wroteAt, worktree }
  const lanes = new Map();

  // S80 part 2b: `where.worktree` is the lane's own git worktree (lane-pty-start.js, made by main), so
  // the dispatch core can place a worker's write path inside it (worktreeOf). Optional; a malformed
  // folder is refused, never stored.
  function noteLanePane(paneId, fields, where) {
    if (!schemas.Id.safeParse(paneId).success) throw new TypeError('lane pane calls: a lane pane needs a pane id');
    const f = fields || {};
    const picked = { model: f.model, effort: f.effort, tier: f.tier };
    // The request was checked by lane-launch.js; checked again here so a status answer always fits.
    const ok = schemas.PaneStatus.pick({ model: true, effort: true, tier: true }).safeParse(picked);
    if (!ok.success) throw new TypeError('lane pane calls: the lane\'s model, effort or tier is malformed');
    let worktree = null;
    if (where !== undefined && where !== null) {
      const w = where.worktree;
      if (w !== undefined && w !== null) {
        if (typeof w !== 'string' || !(path.isAbsolute(w) || path.win32.isAbsolute(w)) || /[\x00-\x1f\x7f]/.test(w)) {
          throw new TypeError('lane pane calls: the lane\'s worktree is not an absolute folder');
        }
        worktree = w;
      }
    }
    lanes.set(paneId, { ...ok.data, state: null, since: null, fed: null, wroteAt: null, worktree });
  }

  function write(paneId, data) {
    if (!lanes.has(paneId)) return { ok: false, reason: REASON.NOT_LANE };
    if (typeof data !== 'string' || data.length === 0) return { ok: false, reason: REASON.NOT_TEXT };
    let res;
    try { res = d.writeDirect(paneId, data); } catch { return { ok: false, reason: REASON.WRITE_THREW }; }
    if (!res || typeof res !== 'object') return { ok: false, reason: REASON.NO_ANSWER };
    // Esc alone (the adapters' interrupt) stops a step; it starts no turn, so it doesn't move the
    // turn's start: an Esc just after a turn ended must not make that turn's receipt "earlier".
    if (res.ok === true) { if (!/^\u001b+$/.test(data)) lanes.get(paneId).wroteAt = iso(); return { ok: true }; }
    return { ok: false, reason: typeof res.reason === 'string' && res.reason ? sliceWhole(res.reason, 100) : REASON.NO_ANSWER };
  }

  function status(paneId) {
    const lane = lanes.get(paneId);
    if (!lane) return null;
    const view = d.viewFor(paneId);
    if (!view || typeof view !== 'object') return null;
    const raw = typeof view.state === 'string' && Object.prototype.hasOwnProperty.call(STATE_MAP, view.state) ? view.state : 'unknown';
    const state = STATE_MAP[raw];
    if (lane.state !== state) { lane.state = state; lane.since = iso(); }
    const out = { pane_id: paneId, state, since: lane.since, model: lane.model, effort: lane.effort, tier: lane.tier };
    if (STATE_REASON[raw]) {
      const detail = raw === 'unknown' && typeof view.reason === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(view.reason) ? ` [${view.reason}]` : '';
      out.reason = STATE_REASON[raw] + detail;
    }
    return out;
  }

  function stateChange(view) {
    if (!view || typeof view !== 'object') return null;
    const lane = typeof view.paneId === 'string' ? lanes.get(view.paneId) : undefined;
    if (!lane) return null;
    const raw = typeof view.state === 'string' && Object.prototype.hasOwnProperty.call(STATE_MAP, view.state) ? view.state : 'unknown';
    // A published change also moves status()'s own state and `since`, so a turn that starts and ends
    // between two of send-path.js's polls still shows a `since` later than the send (Codex, #839).
    if (lane.state !== STATE_MAP[raw]) { lane.state = STATE_MAP[raw]; lane.since = iso(); }
    const state = raw === 'unknown' ? 'unknown' : STATE_MAP[raw];
    if (lane.fed === state) return null;
    lane.fed = state;
    return { paneId: view.paneId, state };
  }

  function readReceipt(paneId) {
    const lane = lanes.get(paneId);
    if (!lane) return { state: 'none', why: 'no_receipt_file' };
    let r;
    try { r = d.readStore(paneId, lane.wroteAt === null ? undefined : lane.wroteAt); } catch (e) {
      return { state: 'unreadable', reason: sliceWhole(`the receipt couldn't be read (${(e && e.message) || 'error'})`, 300), why: 'read_error' };
    }
    if (!r || typeof r !== 'object') return { state: 'unreadable', reason: 'the receipt store gave no answer', why: 'read_error' };
    return r;
  }

  const worktreeOf = (id) => { const lane = lanes.get(id); return lane ? lane.worktree : null; };
  const api = { noteLanePane, write, status, stateChange, isLanePane: (id) => lanes.has(id), worktreeOf };
  if (typeof d.readStore === 'function') api.readReceipt = readReceipt;
  return Object.freeze(api);
}

module.exports = { createLanePaneCalls, STATE_MAP, REASON };
