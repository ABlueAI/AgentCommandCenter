'use strict';

// S80 part 2, step 4a: the calls the Composer's Claude adapter makes on a lane's running pane
// (adapters.js `write(pane_id, data)` and `status(pane_id)`), on main's own pieces.
//
//   const calls = createLanePaneCalls({ writeDirect, viewFor, now, eventAt, log });
//     eventAt(paneId): when pane-status took the pane's last hook event (ms), or null; log: Logs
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
// One attention is not a question: Claude Code's idle reminder, about a minute after a turn ends (asLaneView).
// One working is not work: a turn that an Esc from here ended, since Claude Code sends no hook for it (endedByEsc).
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

// Claude Code sends its idle reminder 60 s after a turn ends. An attention sooner than this is taken as
// a real question.
const IDLE_REMINDER_MIN_MS = 45 * 1000;

// A question's own notification comes about 6 s after the question, so an interrupted lane counts as finished
// only once this long has passed with no message from it.
const ESC_SETTLE_MS = 10 * 1000;
// A message of the interrupted turn can still arrive just after the Esc; a later one is new.
const ESC_TAIL_MS = 2 * 1000;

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
  // paneId -> { model, effort, tier, state, since, fed, wroteAt, esc }
  const lanes = new Map();

  const say = (line) => { if (typeof d.log === 'function') d.log(`[composer] ${line}`); };
  let eventAtFailed = false;
  function eventAt(paneId) {
    try { return typeof d.eventAt === 'function' ? d.eventAt(paneId) : null; } catch (e) {
      if (!eventAtFailed) say(`lane panes: event times can't be read, so a finished lane may show needs you (${sliceWhole(String((e && e.message) || e), 200)})`);
      eventAtFailed = true;
      return null;
    }
  }
  // lane -> { raw, endedAt, reminderAt }: pane-status's last state, and when the events came that ended the
  // turn and that were taken for the reminder
  const lastEvent = new WeakMap();
  // pane-status passes on that Claude Code sent a notification, never which kind, so its idle reminder
  // reads as attention, and a finished lane would look as if it waited on Blue: its next brief would be
  // queued and never typed. The reminder is told apart by what came before it: the turn had ended at least
  // IDLE_REMINDER_MIN_MS earlier, and since then no hook reported and the Composer typed nothing. (Blue's
  // own typing shows only through its hooks.) A later attention is a new event, so it is a question again.
  // Without event times nothing is taken for the reminder.
  function asLaneView(lane, paneId, view) {
    if (!view || typeof view !== 'object') return view;
    const t = lastEvent.get(lane) || { raw: null, endedAt: null, reminderAt: null };
    lastEvent.set(lane, t);
    if (endedByEsc(lane, paneId, view)) {
      Object.assign(t, { raw: 'turn ended', endedAt: lane.esc.at });
      return { ...view, state: 'turn ended', reason: null };
    }
    const was = t.raw;
    t.raw = view.state;
    if (view.state !== 'turn ended' && view.state !== 'attention') return view;
    const at = eventAt(paneId);
    if (!Number.isFinite(at)) { t.endedAt = null; return view; }
    if (view.state === 'turn ended') { t.endedAt = at; return view; }
    if (at !== t.reminderAt) {
      const quiet = was === 'turn ended' && t.endedAt !== null && at - t.endedAt >= IDLE_REMINDER_MIN_MS
        && !(lane.wroteAt !== null && Date.parse(lane.wroteAt) >= t.endedAt);
      if (!quiet) return view;
      t.reminderAt = at;
      say(`lane pane ${paneId} stays finished: its needs-you is taken for Claude's idle reminder (${Math.round((at - t.endedAt) / 1000)} s after its turn ended)`);
    }
    return { ...view, state: 'turn ended' };
  }

  const isWork = (view) => !!view && (view.state === 'working' || (view.state === 'unknown' && view.reason === 'stale'));
  // Esc ends a turn and Claude Code sends no hook for that, so pane-status goes on saying "working" (and "stale"
  // after two minutes): the lane's next brief would be queued and never typed. After an Esc from here into a
  // working lane, ESC_SETTLE_MS without a message from it means the turn is over, until its next message.
  function endedByEsc(lane, paneId, view) {
    if (!lane.esc) return false;
    if (!isWork(view)) { if (view.state !== 'unknown') lane.esc = null; return false; }
    const at = eventAt(paneId);
    if (!Number.isFinite(at)) return false;
    if (at > lane.esc.at + ESC_TAIL_MS) { lane.esc = null; return false; }
    if (now() - lane.esc.at < ESC_SETTLE_MS) return false;
    if (!lane.esc.said) say(`lane pane ${paneId} counts as finished: Mako sent it Esc ${Math.round((now() - lane.esc.at) / 1000)} s ago and nothing has come from it since`);
    lane.esc.said = true;
    return true;
  }

  function noteLanePane(paneId, fields) {
    if (!schemas.Id.safeParse(paneId).success) throw new TypeError('lane pane calls: a lane pane needs a pane id');
    const f = fields || {};
    const picked = { model: f.model, effort: f.effort, tier: f.tier };
    // The request was checked by lane-launch.js; checked again here so a status answer always fits.
    const ok = schemas.PaneStatus.pick({ model: true, effort: true, tier: true }).safeParse(picked);
    if (!ok.success) throw new TypeError('lane pane calls: the lane\'s model, effort or tier is malformed');
    lanes.set(paneId, { ...ok.data, state: null, since: null, fed: null, wroteAt: null, esc: null });
  }

  function write(paneId, data) {
    if (!lanes.has(paneId)) return { ok: false, reason: REASON.NOT_LANE };
    if (typeof data !== 'string' || data.length === 0) return { ok: false, reason: REASON.NOT_TEXT };
    let res;
    try { res = d.writeDirect(paneId, data); } catch { return { ok: false, reason: REASON.WRITE_THREW }; }
    if (!res || typeof res !== 'object') return { ok: false, reason: REASON.NO_ANSWER };
    // Esc alone (the adapters' interrupt) stops a step; it starts no turn, so it doesn't move the
    // turn's start: an Esc just after a turn ended must not make that turn's receipt "earlier".
    if (res.ok === true) {
      const lane = lanes.get(paneId);
      if (!/^\u001b+$/.test(data)) lane.wroteAt = iso();
      else if (isWork(d.viewFor(paneId)) && !(lane.esc && lane.esc.said)) lane.esc = { at: now(), said: false };
      return { ok: true };
    }
    return { ok: false, reason: typeof res.reason === 'string' && res.reason ? sliceWhole(res.reason, 100) : REASON.NO_ANSWER };
  }

  function status(paneId) {
    const lane = lanes.get(paneId);
    if (!lane) return null;
    const view = asLaneView(lane, paneId, d.viewFor(paneId));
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

  function stateChange(published) {
    if (!published || typeof published !== 'object') return null;
    const lane = typeof published.paneId === 'string' ? lanes.get(published.paneId) : undefined;
    if (!lane) return null;
    const view = asLaneView(lane, published.paneId, published);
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

  const api = { noteLanePane, write, status, stateChange, isLanePane: (id) => lanes.has(id) };
  if (typeof d.readStore === 'function') api.readReceipt = readReceipt;
  return Object.freeze(api);
}

module.exports = { createLanePaneCalls, STATE_MAP, REASON, IDLE_REMINDER_MIN_MS, ESC_SETTLE_MS };
