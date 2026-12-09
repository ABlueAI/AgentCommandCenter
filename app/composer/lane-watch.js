'use strict';

// S78: the lane watch (docs/COMPOSER-V1.md "V3a", "V4a", "V4d", "V7"). Pure bookkeeping in the main
// process, fed by the dispatch core (dispatch-server.js); it starts, types and stops nothing. Every
// signal it gives is a warning for Blue: a red node and one line, once. Nothing here ends a process.
//
//   V3a  A failed lane is re-briefed at most once. A receipt saying "failed", an unreadable receipt,
//        or a turn that ends with no receipt (including one whose Stop never arrived) is a failure.
//        After the first, one new brief may go in under the lane's own tier (the core checks the
//        tier); after the second the node turns red, Blue is told once with the last reason, and
//        mayBrief() refuses every further brief with rebrief_limit_reached. A turn that ends because
//        the pane waits on Blue, waits for a usage reset, is paused or is interrupted doesn't count.
//        Every turn is counted before the next brief goes in: unsettled() names a turn that has
//        ended and isn't counted yet, and the core reads its receipt (or holds the brief) first.
//        A done receipt ends the episode: the failure count goes back to 0.
//        Reasons kept here (lastFailure, and the refusal mayBrief gives the Composer) are fixed
//        categories, never the worker's or the parser's words; the details go to Blue only.
//   V4a  "receipt not received": the pane-status reporter fails silently by design, so a Stop that
//        never arrives must still be noticed. Once a briefed pane's turn has ended for
//        RECEIPT_GRACE_MS, tick() asks the core to read the receipt (receipt_due); a missing record
//        is "receipt not received", a failure like "no receipt". Within the grace time a missing
//        record is not counted: the receipt hook and the status reporter are separate Stop hooks,
//        so the record can land a moment after the state. A status that can't be read ('unknown',
//        which is also what a long model call or tool call looks like once the status goes stale)
//        is not the end of a turn: Blue gets a warning after the grace time, and it counts as a
//        turn whose Stop never arrived only after UNKNOWN_GRACE_MS (30 minutes).
//        A receipt Mako itself can't read (why 'read_error': a busy or locked file, a missing
//        receipts folder, a file that can't be named) is not the worker's failure and doesn't count
//        the turn: the brief waits (the refusal names the read error), and Blue is told at the first
//        one and again every READ_ERROR_RETELL_MS while it lasts. A pane the core owns with no
//        receipt file at all (why 'no_receipt_file') is Mako's wiring fault: Blue gets a warning,
//        the turn is counted with no failure, and briefs go on.
//   V4d  "long run": a lane working LONG_RUN_MS (90 minutes, a placeholder until real lanes are
//        measured) since its first brief with no good receipt turns red, once. Nothing stops. Only
//        a lane that is working counts: a turn still open that hasn't ended, isn't waiting on Blue,
//        paused or waiting for a reset, whose pane isn't gone, on a lane that hasn't failed twice.
//   V7   "failed tries": the same lane's tool calls failing FAILED_TRIES_LIMIT (5) times in a row
//        turns the node red "stalled", once per run of failures. Nothing stops.
//        "waiting for reset at HH:MM": a usage stop shows its reset time instead, so it never looks
//        like a stall; a failure count and the long-run clock don't move while it waits.
//
// deps: now() -> Date (fake in the tests); options to shorten the times in tests.

const LONG_RUN_MS = 90 * 60 * 1000;
const RECEIPT_GRACE_MS = 15 * 1000;
const UNKNOWN_GRACE_MS = 30 * 60 * 1000;
const FAILED_TRIES_LIMIT = 5;
const MAX_REBRIEFS = 1; // V3a: one new brief after a failure, never a third try
const READ_ERROR_RETELL_MS = 10 * 60 * 1000; // a read error that lasts is told to Blue again

const EXCUSING_STATES = new Set(['needs_you', 'paused', 'waiting_for_reset']);
// States in which a lane isn't working, for the long-run warning (turn_ended is ended()).
const NOT_WORKING = new Set([...EXCUSING_STATES, 'turn_ended', 'gone']);

function hhmm(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(date.getHours())}:${p(date.getMinutes())}`;
}

function createLaneWatch(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const longRunMs = Number.isInteger(d.longRunMs) ? d.longRunMs : LONG_RUN_MS;
  const graceMs = Number.isInteger(d.receiptGraceMs) ? d.receiptGraceMs : RECEIPT_GRACE_MS;
  const unknownGraceMs = Number.isInteger(d.unknownGraceMs) ? d.unknownGraceMs : UNKNOWN_GRACE_MS;
  const triesLimit = Number.isInteger(d.failedTriesLimit) ? d.failedTriesLimit : FAILED_TRIES_LIMIT;
  const retellMs = Number.isInteger(d.readErrorRetellMs) ? d.readErrorRetellMs : READ_ERROR_RETELL_MS;
  const formatTime = typeof d.formatTime === 'function' ? d.formatTime : hhmm;
  const lanes = new Map();
  const t = () => now().getTime();
  let seq = 0; // orders state events (and excuses), so a brief's start can replay those that came during its send
  const RECENT_MAX = 20;

  function lane(paneId) {
    if (!lanes.has(paneId)) {
      lanes.set(paneId, {
        firstBriefAt: null, turnStart: null, turnOpen: false, turnHandled: false, excused: false,
        idleSince: null, unknownSince: null, unknownTold: false, readError: null, readErrorToldAt: null,
        lastState: null, failures: 0, lastFailure: null, laneFailedTold: false,
        goodReceipt: false, longRunTold: false, failedStreak: 0, streakTold: false, resetAt: null,
        // The last state events, { seq, state, ms }, and excuses, { seq, excuse: true, undone }:
        // an Esc, Pause all or a usage stop.
        recent: [],
      });
    }
    return lanes.get(paneId);
  }

  // The turn has ended: its state says so, or its status has been unreadable past UNKNOWN_GRACE_MS
  // (a Stop that never arrived). pastGrace: and the receipt hook has had its grace time to write.
  const ended = (l, nowMs) => l.idleSince !== null || (l.unknownSince !== null && nowMs - l.unknownSince >= unknownGraceMs);
  const pastGrace = (l, nowMs) => (l.idleSince !== null && nowMs - l.idleSince >= graceMs)
    || (l.unknownSince !== null && nowMs - l.unknownSince >= unknownGraceMs);
  // A turn that has ended and isn't counted yet: the core settles it before another brief goes in.
  function unsettled(paneId) {
    if (!lanes.has(paneId)) return false;
    const l = lanes.get(paneId);
    return l.turnOpen && !l.turnHandled && ended(l, t());
  }

  // Before a brief goes in: null when it may, or a refusal { code, reason }. `rebrief` says this
  // brief is the one re-brief V3a allows, so the core checks the lane's tier for it.
  function mayBrief(paneId) {
    const l = lane(paneId);
    if (l.failures > MAX_REBRIEFS) {
      return { code: 'rebrief_limit_reached', reason: `the lane failed ${l.failures} times; last: ${l.lastFailure || 'no reason recorded'}` };
    }
    return null;
  }
  const isRebrief = (paneId) => lane(paneId).failures === MAX_REBRIEFS;
  const failuresOf = (paneId) => (lanes.has(paneId) ? lanes.get(paneId).failures : 0);
  // The read error that keeps this pane's ended turn uncounted, or null: the core names it when it
  // holds a brief, so the refusal never says "moments ago" about a receipt Mako can't read.
  const readErrorOf = (paneId) => (lanes.has(paneId) ? lanes.get(paneId).readError : null);

  // Taken just before a brief's paste: the state events after it belong to the new turn.
  const mark = () => seq;

  // A brief was delivered (or queued and then delivered): a new turn starts. `at` is the time taken
  // just before the paste, so a record the turn writes is never older than its start. `since`, the
  // mark() taken then, replays the state events that arrived while the send waited for its
  // confirmation: a turn that started and ended between two polls is still seen to have ended. An
  // Esc, Pause all or usage stop that came in that time was aimed at this turn: it stays excused,
  // whatever states the replay shows around it.
  function onBriefSent(paneId, at0, since) {
    const l = lane(paneId);
    const at = at0 instanceof Date ? at0 : now();
    if (l.firstBriefAt === null) l.firstBriefAt = at.getTime();
    l.turnStart = at.toISOString();
    l.turnOpen = true;
    l.turnHandled = false;
    l.excused = false;
    l.idleSince = null;
    l.unknownSince = null;
    l.unknownTold = false;
    l.readError = null;
    l.readErrorToldAt = null;
    l.lastState = null;
    let excusedDuringSend = false;
    if (Number.isInteger(since)) {
      for (const e of l.recent) {
        if (e.seq <= since) continue;
        if (e.excuse) { if (!e.undone) excusedDuringSend = true; } else applyState(l, e.state, e.ms);
      }
    }
    if (excusedDuringSend) l.excused = true;
  }
  const turnStart = (paneId) => (lanes.has(paneId) ? lanes.get(paneId).turnStart : null);

  // A state from pane-status (or 'unknown' when it can't be read).
  function remember(l, e) {
    l.recent.push({ seq: ++seq, ...e });
    if (l.recent.length > RECENT_MAX) l.recent.shift();
    return seq;
  }
  function onState(paneId, state) {
    const l = lane(paneId);
    const ms = t();
    remember(l, { state, ms });
    applyState(l, state, ms);
  }
  function applyState(l, state, ms) {
    l.lastState = state;
    if (EXCUSING_STATES.has(state)) l.excused = true;
    if (state === 'working') { l.excused = false; l.resetAt = null; }
    if (state === 'turn_ended') { if (l.idleSince === null) l.idleSince = ms; } else l.idleSince = null;
    if (state === 'unknown') { if (l.unknownSince === null) l.unknownSince = ms; } else l.unknownSince = null;
  }

  // Interrupt (Esc) or Pause all is about to end the turn: it doesn't count as a failure. Only a
  // turn still running is excused; an Esc into a turn that has already ended changes nothing. The
  // excuse is also remembered, so a brief whose send was waiting for its confirmation (onBriefSent)
  // keeps it. Returns a token for undoInterrupt, when the Esc could not be sent.
  function onInterrupt(paneId) {
    const l = lane(paneId);
    const was = l.excused;
    if (l.turnOpen && !l.turnHandled && !ended(l, t())) l.excused = true;
    const at = remember(l, { excuse: true, undone: false });
    return { was, seq: at };
  }
  function undoInterrupt(paneId, token) {
    const l = lane(paneId);
    const tk = token && typeof token === 'object' ? token : { was: token === true, seq: null };
    const e = l.recent.find((x) => x.excuse && x.seq === tk.seq);
    if (e) e.undone = true;
    l.excused = tk.was === true;
  }

  // A usage limit (V7): returns the signal to show, once per reset time.
  function onUsageLimit(paneId, resetAt) {
    const l = lane(paneId);
    const when = resetAt instanceof Date ? resetAt : new Date(resetAt);
    l.excused = true; // a usage stop is never a failed turn, whether or not its time can be read
    remember(l, { excuse: true, undone: false }); // kept by a brief whose send was in flight
    if (Number.isNaN(when.getTime())) return { type: 'warning', pane_id: paneId, warnings: ['a usage stop came with no readable reset time'] };
    const same = l.resetAt !== null && l.resetAt === when.getTime();
    l.resetAt = when.getTime();
    return same ? null : { type: 'waiting_for_reset', pane_id: paneId, reset_at: when.toISOString().replace(/\.\d{3}Z$/, 'Z'), label: `waiting for reset at ${formatTime(when)}` };
  }
  const isWaitingForReset = (paneId) => lanes.has(paneId) && lanes.get(paneId).resetAt !== null && lanes.get(paneId).resetAt > t();

  // A tool call finished (PostToolUse ok, or failed). Returns the "failed tries" signal once per
  // run of failures; a success ends the run.
  function onToolResult(paneId, ok) {
    const l = lane(paneId);
    if (ok) { l.failedStreak = 0; l.streakTold = false; return null; }
    l.failedStreak += 1;
    if (l.failedStreak >= triesLimit && !l.streakTold && !isWaitingForReset(paneId)) {
      l.streakTold = true;
      return { type: 'failed_tries', pane_id: paneId, tries: l.failedStreak, label: `stalled: ${l.failedStreak} failed tries in a row` };
    }
    return null;
  }

  function fail(paneId, reason) {
    const l = lane(paneId);
    l.failures += 1;
    l.lastFailure = reason;
    if (l.failures > MAX_REBRIEFS) {
      if (l.laneFailedTold) return null;
      l.laneFailedTold = true;
      return { type: 'lane_failed', pane_id: paneId, failures: l.failures, reason, label: 'failed twice: no third brief' };
    }
    return { type: 'rebrief_allowed', pane_id: paneId, failures: l.failures, reason };
  }

  // The checked receipt for this pane's current turn (receipt-store.js read via the adapter).
  // Returns the signals it causes. Counted once per turn, and only once the turn has ended.
  function onReceipt(paneId, r) {
    const l = lane(paneId);
    const out = [];
    if (!r || typeof r.state !== 'string') return [{ type: 'warning', pane_id: paneId, warnings: ['a receipt read gave no state'] }];
    const done = r.state === 'ok' && r.receipt && r.receipt.outcome === 'done';
    if (done) l.goodReceipt = true;
    if (!l.turnOpen || l.turnHandled) return out; // a re-read of a turn already counted
    const nowMs = t();
    const detail = r.reason ? { reason: String(r.reason).slice(0, 300) } : {};
    // Mako couldn't read the file (a busy or locked file, a missing receipts folder, or the read
    // threw): not the worker's failure, and the turn isn't counted. Blue is told at the first one
    // and again every READ_ERROR_RETELL_MS while it lasts; the next good read counts the turn.
    if (r.state === 'unreadable' && r.why === 'read_error') {
      l.readError = detail.reason || 'the receipt could not be read';
      if (l.readErrorToldAt === null || nowMs - l.readErrorToldAt >= retellMs) {
        const again = l.readErrorToldAt !== null;
        l.readErrorToldAt = nowMs;
        out.push({ type: 'receipt_unreadable', pane_id: paneId, ...detail, ...(again ? { again: true } : {}) });
      }
      return out;
    }
    l.readError = null;
    // A pane the core owns has no receipt file: Mako's wiring, never the worker's missing receipt.
    // Blue is warned, and the turn is counted with no failure, so briefs aren't held for good.
    if (r.state === 'none' && r.why === 'no_receipt_file') {
      if (!ended(l, nowMs)) return out;
      l.turnHandled = true;
      return [{ type: 'warning', pane_id: paneId, warnings: ['this pane has no receipt file, so its turn can\'t be checked (a wiring fault in Mako, not the worker\'s missing receipt)'] }];
    }
    let reason = null;
    let node = null;
    // A turn ended by Esc, Pause all, a usage stop or a wait on Blue never counts as a failure,
    // whatever its record says (an Esc can cut a receipt off mid-block). Such a turn gives no failure
    // signal of its own: a "failed" receipt from it shows nothing, and the node shows only the
    // pane's state (interrupted, paused, waiting).
    if (r.state === 'ok') {
      if (r.receipt && r.receipt.outcome === 'failed' && !l.excused) reason = 'the receipt says failed';
    } else if (r.state === 'unreadable') {
      if (!ended(l, nowMs)) return out; // the turn hasn't ended: this isn't its record yet
      node = 'receipt_unreadable';
      if (!l.excused) reason = 'receipt unreadable';
    } else if (r.state === 'none') {
      // Only a turn that has ended counts: a read while the worker still works isn't a failure.
      if (!ended(l, nowMs)) return out;
      if (l.excused) { l.turnHandled = true; return out; }
      const notReceived = r.why === 'not_received' || r.why === 'earlier_turn';
      // The receipt hook may still be writing: a missing record counts only after the grace time.
      if (notReceived && !pastGrace(l, nowMs)) return out;
      reason = notReceived ? 'receipt not received (the turn ended and no receipt record was written)' : 'no receipt';
      node = notReceived ? 'receipt_not_received' : 'no_receipt';
    }
    l.turnHandled = true;
    if (done && l.failures <= MAX_REBRIEFS) { l.failures = 0; l.lastFailure = null; } // the episode ended well
    if (node) out.push({ type: node, pane_id: paneId, ...detail });
    if (reason) { const s = fail(paneId, reason); if (s) out.push(s); }
    return out;
  }

  // V4d: the lane is working now: its turn is open and hasn't ended, it isn't waiting on Blue,
  // paused, waiting for a reset or gone, and it hasn't failed twice.
  const working = (l, nowMs) => l.turnOpen && !l.turnHandled && !ended(l, nowMs) && !l.excused
    && !NOT_WORKING.has(l.lastState) && l.failures <= MAX_REBRIEFS;

  // Called on a timer by the core. Returns signals; receipt_due asks the core to read the receipt
  // of a pane that has been idle past the grace time without one.
  function tick() {
    const out = [];
    const nowMs = t();
    for (const [paneId, l] of lanes) {
      if (l.turnOpen && !l.turnHandled && pastGrace(l, nowMs)) {
        out.push({ type: 'receipt_due', pane_id: paneId });
      } else if (l.turnOpen && !l.turnHandled && l.unknownSince !== null && !l.unknownTold && nowMs - l.unknownSince >= graceMs) {
        l.unknownTold = true;
        out.push({ type: 'warning', pane_id: paneId, warnings: [`the pane's status can't be read; its receipt is not checked until it can, or after ${Math.round(unknownGraceMs / 60000)} minutes`] });
      }
      if (l.firstBriefAt !== null && !l.goodReceipt && !l.longRunTold && !isWaitingForReset(paneId)
          && working(l, nowMs) && nowMs - l.firstBriefAt >= longRunMs) {
        l.longRunTold = true;
        out.push({ type: 'long_run', pane_id: paneId, minutes: Math.floor((nowMs - l.firstBriefAt) / 60000), label: 'long run: no receipt yet' });
      }
    }
    return out;
  }

  const view = (paneId) => {
    if (!lanes.has(paneId)) return null;
    const l = lanes.get(paneId);
    return { failures: l.failures, last_failure: l.lastFailure, long_run: l.longRunTold, failed_tries: l.streakTold, waiting_for_reset: isWaitingForReset(paneId) };
  };

  return { mayBrief, isRebrief, failuresOf, readErrorOf, unsettled, mark, onBriefSent, turnStart, onState, onInterrupt, undoInterrupt, onUsageLimit, isWaitingForReset, onToolResult, onReceipt, tick, view, forget: (id) => lanes.delete(id) };
}

module.exports = { createLaneWatch, LONG_RUN_MS, RECEIPT_GRACE_MS, UNKNOWN_GRACE_MS, FAILED_TRIES_LIMIT, MAX_REBRIEFS, READ_ERROR_RETELL_MS };
