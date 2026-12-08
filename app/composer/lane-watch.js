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
//   V4a  "receipt not received": the pane-status reporter fails silently by design, so a Stop that
//        never arrives must still be noticed. Once a briefed pane has been idle (turn ended, or a
//        status that can't be read) for RECEIPT_GRACE_MS, tick() asks the core to read the receipt
//        (receipt_due); a missing record is "receipt not received", a failure like "no receipt".
//   V4d  "long run": a lane working LONG_RUN_MS (90 minutes, a placeholder until real lanes are
//        measured) since its first brief with no good receipt turns red, once. Nothing stops.
//   V7   "failed tries": the same lane's tool calls failing FAILED_TRIES_LIMIT (5) times in a row
//        turns the node red "stalled", once per run of failures. Nothing stops.
//        "waiting for reset at HH:MM": a usage stop shows its reset time instead, so it never looks
//        like a stall; a failure count and the long-run clock don't move while it waits.
//
// deps: now() -> Date (fake in the tests); options to shorten the times in tests.

const LONG_RUN_MS = 90 * 60 * 1000;
const RECEIPT_GRACE_MS = 15 * 1000;
const FAILED_TRIES_LIMIT = 5;
const MAX_REBRIEFS = 1; // V3a: one new brief after a failure, never a third try

const IDLE_STATES = new Set(['turn_ended', 'unknown']);
const EXCUSING_STATES = new Set(['needs_you', 'paused', 'waiting_for_reset']);

function hhmm(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(date.getHours())}:${p(date.getMinutes())}`;
}

function createLaneWatch(deps) {
  const d = deps || {};
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const longRunMs = Number.isInteger(d.longRunMs) ? d.longRunMs : LONG_RUN_MS;
  const graceMs = Number.isInteger(d.receiptGraceMs) ? d.receiptGraceMs : RECEIPT_GRACE_MS;
  const triesLimit = Number.isInteger(d.failedTriesLimit) ? d.failedTriesLimit : FAILED_TRIES_LIMIT;
  const formatTime = typeof d.formatTime === 'function' ? d.formatTime : hhmm;
  const lanes = new Map();
  const t = () => now().getTime();

  function lane(paneId) {
    if (!lanes.has(paneId)) {
      lanes.set(paneId, {
        firstBriefAt: null, turnStart: null, turnOpen: false, turnHandled: false, excused: false,
        idleSince: null, failures: 0, lastFailure: null, laneFailedTold: false,
        goodReceipt: false, longRunTold: false, failedStreak: 0, streakTold: false, resetAt: null,
      });
    }
    return lanes.get(paneId);
  }

  // Before a brief goes in: null when it may, or a refusal { code, reason }. `rebrief` says this
  // brief is the one re-brief V3a allows, so the core checks the lane's tier for it.
  function mayBrief(paneId) {
    const l = lane(paneId);
    if (l.failures > MAX_REBRIEFS) {
      return { code: 'rebrief_limit_reached', reason: `the lane failed ${l.failures} times; last: ${l.lastFailure || 'no reason recorded'}`.slice(0, 300) };
    }
    return null;
  }
  const isRebrief = (paneId) => lane(paneId).failures === MAX_REBRIEFS;

  // A brief was delivered (or queued and then delivered): a new turn starts now.
  function onBriefSent(paneId) {
    const l = lane(paneId);
    const at = now();
    if (l.firstBriefAt === null) l.firstBriefAt = at.getTime();
    l.turnStart = at.toISOString();
    l.turnOpen = true;
    l.turnHandled = false;
    l.excused = false;
    l.idleSince = null;
  }
  const turnStart = (paneId) => (lanes.has(paneId) ? lanes.get(paneId).turnStart : null);

  // A state from pane-status (or 'unknown' when it can't be read).
  function onState(paneId, state) {
    const l = lane(paneId);
    if (EXCUSING_STATES.has(state)) l.excused = true;
    if (state === 'working') { l.excused = false; l.resetAt = null; }
    if (IDLE_STATES.has(state)) { if (l.idleSince === null) l.idleSince = t(); } else l.idleSince = null;
  }

  // Interrupt (Esc) or Pause all ended the turn: it doesn't count as a failure.
  function onInterrupt(paneId) { lane(paneId).excused = true; }

  // A usage limit (V7): returns the signal to show, once per reset time.
  function onUsageLimit(paneId, resetAt) {
    const l = lane(paneId);
    const when = resetAt instanceof Date ? resetAt : new Date(resetAt);
    if (Number.isNaN(when.getTime())) return { type: 'warning', pane_id: paneId, warnings: ['a usage stop came with no readable reset time'] };
    l.excused = true;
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
  // Returns the signals it causes. Counted once per turn.
  function onReceipt(paneId, r) {
    const l = lane(paneId);
    const out = [];
    if (!r || typeof r.state !== 'string') return [{ type: 'warning', pane_id: paneId, warnings: ['a receipt read gave no state'] }];
    if (r.state === 'ok') {
      if (r.receipt && r.receipt.outcome === 'done') l.goodReceipt = true;
    }
    if (!l.turnOpen || l.turnHandled) return out; // a re-read of a turn already counted
    let reason = null;
    let node = null;
    if (r.state === 'ok' && r.receipt && r.receipt.outcome === 'failed') reason = 'the receipt says failed';
    else if (r.state === 'unreadable') { reason = `receipt unreadable: ${r.reason || 'no reason'}`; node = 'receipt_unreadable'; }
    else if (r.state === 'none') {
      // Only a turn that has ended counts: a read while the worker still works isn't a failure.
      if (l.idleSince === null) return out;
      if (l.excused) { l.turnHandled = true; return out; }
      const notReceived = r.why === 'not_received' || r.why === 'earlier_turn';
      reason = notReceived ? 'receipt not received (the turn ended and no Stop record arrived)' : 'no receipt';
      node = notReceived ? 'receipt_not_received' : 'no_receipt';
    }
    l.turnHandled = true;
    if (node) out.push({ type: node, pane_id: paneId, ...(r.reason ? { reason: String(r.reason).slice(0, 300) } : {}) });
    if (reason) { const s = fail(paneId, reason); if (s) out.push(s); }
    return out;
  }

  // Called on a timer by the core. Returns signals; receipt_due asks the core to read the receipt
  // of a pane that has been idle past the grace time without one.
  function tick() {
    const out = [];
    const nowMs = t();
    for (const [paneId, l] of lanes) {
      if (l.turnOpen && !l.turnHandled && l.idleSince !== null && nowMs - l.idleSince >= graceMs) {
        out.push({ type: 'receipt_due', pane_id: paneId });
      }
      if (l.firstBriefAt !== null && !l.goodReceipt && !l.longRunTold && !isWaitingForReset(paneId)
          && nowMs - l.firstBriefAt >= longRunMs) {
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

  return { mayBrief, isRebrief, onBriefSent, turnStart, onState, onInterrupt, onUsageLimit, isWaitingForReset, onToolResult, onReceipt, tick, view, forget: (id) => lanes.delete(id) };
}

module.exports = { createLaneWatch, LONG_RUN_MS, RECEIPT_GRACE_MS, FAILED_TRIES_LIMIT, MAX_REBRIEFS };
