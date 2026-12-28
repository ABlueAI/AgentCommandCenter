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
//   V4d  "long run": a lane working LONG_RUN_MS (90 minutes, a placeholder until real lanes are
//        measured) since its first brief with no good receipt turns red, once. Nothing stops. It
//        fires only while the lane works (its turn is open, hasn't ended and isn't excused), never
//        for a lane that is idle, waits on Blue, was stopped or already failed twice (lane_failed).
//   V7   "failed tries": the same lane's tool calls failing FAILED_TRIES_LIMIT (5) times in a row
//        turns the node red "stalled", once per run of failures. Nothing stops.
//        "waiting for reset at HH:MM": a usage stop shows its reset time instead, so it never looks
//        like a stall; a failure count and the long-run clock don't move while it waits.
//
// deps: now() -> Date (fake in the tests); options to shorten the times in tests.

const { sliceWhole } = require('../slice-whole');
const LONG_RUN_MS = 90 * 60 * 1000;
const RECEIPT_GRACE_MS = 15 * 1000;
const UNKNOWN_GRACE_MS = 30 * 60 * 1000;
const FAILED_TRIES_LIMIT = 5;
const MAX_REBRIEFS = 1; // V3a: one new brief after a failure, never a third try

const EXCUSING_STATES = new Set(['needs_you', 'paused', 'waiting_for_reset']);
// Kept with the state events (never pane states), so a brief's start can replay them too.
const INTERRUPT = Symbol('interrupt');
const USAGE_STOP = Symbol('usage stop');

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
  const formatTime = typeof d.formatTime === 'function' ? d.formatTime : hhmm;
  const lanes = new Map();
  const t = () => now().getTime();
  let seq = 0; // orders state events, so a brief's start can replay those that came during its send
  const RECENT_MAX = 20;

  function lane(paneId) {
    if (!lanes.has(paneId)) {
      lanes.set(paneId, {
        firstBriefAt: null, turnStart: null, turnOpen: false, turnHandled: false, excused: false,
        idleSince: null, unknownSince: null, unknownTold: false, readErrorTold: false,
        failures: 0, lastFailure: null, laneFailedTold: false,
        goodReceipt: false, doneCounted: false, manualSince: null, longRunTold: false, failedStreak: 0, streakTold: false, resetAt: null, gone: false,
        recent: [], // the last state events: { seq, state, ms }
      });
    }
    return lanes.get(paneId);
  }

  // The turn has ended: its state says so, or its status has been unreadable past UNKNOWN_GRACE_MS
  // (a Stop that never arrived). pastGrace: and the receipt hook has had its grace time to write.
  const ended = (l, nowMs) => l.idleSince !== null || (l.unknownSince !== null && nowMs - l.unknownSince >= unknownGraceMs);
  const pastGrace = (l, nowMs) => (l.idleSince !== null && nowMs - l.idleSince >= graceMs)
    || (l.unknownSince !== null && nowMs - l.unknownSince >= unknownGraceMs);
  // The lane is working: its pane is there, its turn is open, not counted, hasn't ended and isn't
  // excused (Esc, Pause all, a usage stop, a wait on Blue), and it hasn't failed twice.
  const working = (l, nowMs) => !l.gone && l.turnOpen && !l.turnHandled && !l.excused && !ended(l, nowMs) && l.failures <= MAX_REBRIEFS;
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

  // Taken just before a brief's paste: the state events after it belong to the new turn.
  const mark = () => seq;

  // A brief was delivered (or queued and then delivered): a new turn starts. `at` is the time taken
  // just before the paste, so a record the turn writes is never older than its start. `since`, the
  // mark() taken then, replays the state events that arrived while the send waited for its
  // confirmation: a turn that started and ended between two polls is still seen to have ended.
  function onBriefSent(paneId, at0, since) {
    const l = lane(paneId);
    const at = at0 instanceof Date ? at0 : now();
    if (l.firstBriefAt === null) l.firstBriefAt = at.getTime();
    l.turnStart = at.toISOString();
    l.turnOpen = true;
    l.turnHandled = false;
    l.doneCounted = false;
    l.manualSince = null;
    l.excused = false;
    l.idleSince = null;
    l.unknownSince = null;
    l.unknownTold = false;
    l.readErrorTold = false;
    if (Number.isInteger(since)) {
      let started = false;
      for (const e of l.recent) if (e.seq > since) { if (e.state === 'working') started = true; replay(l, e, started); }
    }
  }
  // A state event, or an Esc or usage stop, that came while the brief's send waited for its
  // confirmation: it belongs to the new turn, so it is applied again now that the turn is open.
  // A replayed Esc excuses the turn only once a 'working' shows the paste had started it: an Esc
  // that may have gone in before the paste (or whose 'working' fell between two polls) excuses
  // nothing, so the turn is counted rather than silently let off.
  function replay(l, e, started) {
    if (e.state === INTERRUPT) { if (started && l.turnOpen && !l.turnHandled && !ended(l, e.ms)) l.excused = true; return; }
    if (e.state === USAGE_STOP) { l.excused = true; return; }
    applyState(l, e.state, e.ms);
  }
  function remember(l, state) {
    const e = { seq: ++seq, state, ms: t() };
    l.recent.push(e);
    if (l.recent.length > RECENT_MAX) l.recent.shift();
    return e;
  }
  const turnStart = (paneId) => (lanes.has(paneId) ? lanes.get(paneId).turnStart : null);

  // A state from pane-status (or 'unknown' when it can't be read).
  function onState(paneId, state) {
    const l = lane(paneId);
    const e = remember(l, state);
    // #972 (Codex's P2): a turn that starts after the lane's last turn was counted, with no brief
    // (Blue typed into the lane), is a new, unbriefed turn: the old done receipt no longer finishes
    // the lane, the turn is mid-turn until it ends, and only a done receipt written after it started
    // finishes the lane again. Nothing about it is ever the worker's failure.
    if (state === 'working' && l.turnOpen && l.turnHandled) openUnbriefed(l, e.ms);
    applyState(l, state, e.ms);
  }
  function openUnbriefed(l, ms) {
    l.manualSince = ms;
    l.turnStart = new Date(ms).toISOString(); // a reader that passes the turn's start skips older records
    l.turnHandled = false;
    l.doneCounted = false;
    l.idleSince = null;
    l.unknownSince = null;
    l.unknownTold = false;
    l.readErrorTold = false;
  }
  function applyState(l, state, ms) {
    if (EXCUSING_STATES.has(state)) l.excused = true;
    if (state === 'working') { l.excused = false; l.resetAt = null; }
    // The pane or its process is no longer there, until a later state shows it again ('unknown'
    // only says the status couldn't be read, so it doesn't bring the pane back).
    if (state === 'gone') l.gone = true; else if (state !== 'unknown') l.gone = false;
    // Worker C item 5 (2): a pane gone after its turn ended keeps the end, so tick() still reads
    // and counts that turn's receipt (a lane waiting for it can then start). Gone mid-turn, there is
    // no end to keep, and the turn is never counted.
    if (state === 'turn_ended') { if (l.idleSince === null) l.idleSince = ms; } else if (state !== 'gone') l.idleSince = null;
    if (state === 'unknown') { if (l.unknownSince === null) l.unknownSince = ms; } else l.unknownSince = null;
  }

  // Interrupt (Esc) or Pause all is about to end the turn: it doesn't count as a failure. Only a
  // turn still running is excused; an Esc into a turn that has already ended changes nothing.
  // Returns the previous value, for undoInterrupt when the Esc could not be sent. An Esc that lands
  // while a brief's send waits for its confirmation is kept and replayed into the new turn.
  function onInterrupt(paneId) {
    const l = lane(paneId);
    const was = l.excused;
    if (l.turnOpen && !l.turnHandled && !ended(l, t())) l.excused = true;
    remember(l, INTERRUPT);
    return was;
  }
  function undoInterrupt(paneId, was) {
    const l = lane(paneId);
    l.excused = was === true;
    // The Esc never went in: it is not replayed into a turn either.
    for (let i = l.recent.length - 1; i >= 0; i--) if (l.recent[i].state === INTERRUPT) { l.recent.splice(i, 1); break; }
  }

  // A usage limit (V7): returns the signal to show, once per reset time.
  function onUsageLimit(paneId, resetAt) {
    const l = lane(paneId);
    const when = resetAt instanceof Date ? resetAt : new Date(resetAt);
    l.excused = true; // a usage stop is never a failed turn, whether or not its time can be read
    remember(l, USAGE_STOP);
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
    const detail = r.reason ? { reason: sliceWhole(String(r.reason), 300) } : {};
    // Mako couldn't read the file (a busy or locked file, or the read threw): not the worker's
    // failure. Blue is told once per turn and the next read counts the turn.
    if (r.state === 'unreadable' && r.why === 'read_error') {
      if (!l.readErrorTold) { l.readErrorTold = true; out.push({ type: 'receipt_unreadable', pane_id: paneId, ...detail }); }
      return out;
    }
    // #972: an unbriefed turn, read once it has ended (and past the grace time for a missing
    // record), is counted with no failure, whatever its record says. It finishes the lane only with
    // a done receipt whose time is at or after the turn's start: an earlier turn's record, or one
    // with no time, never does.
    // Codex's P2 on d348ce2: a record from before the turn (or with no time), whatever it says, is
    // the earlier turn's, read before this turn's Stop hook wrote its own; like a missing record, it
    // settles the turn only past the grace time, so the later read of the turn's own record still
    // counts. Only a wiring fault settles it at once: waiting brings no record.
    if (l.manualSince !== null) {
      if (!ended(l, nowMs)) return out;
      const at = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
      const fresh = Number.isFinite(at) && at >= l.manualSince;
      const noFile = r.state === 'none' && (r.why === 'no_receipt_file' || r.why === 'no_receipts_folder');
      if (!fresh && !noFile && !pastGrace(l, nowMs)) return out;
      l.turnHandled = true;
      l.doneCounted = done && fresh;
      return out;
    }
    let reason = null;
    let node = null;
    // A turn ended by Esc, Pause all, a usage stop or a wait on Blue never counts as a failure,
    // whatever its record says (an Esc can cut a receipt off mid-block). An unreadable record
    // still shows its node; an excused "failed" receipt or missing record gives no signal.
    if (r.state === 'ok') {
      if (r.receipt && r.receipt.outcome === 'failed' && !l.excused) reason = 'the receipt says failed';
    } else if (r.state === 'unreadable') {
      if (!ended(l, nowMs)) return out; // the turn hasn't ended: this isn't its record yet
      node = 'receipt_unreadable';
      if (!l.excused) reason = 'receipt unreadable';
    } else if (r.state === 'none') {
      // Only a turn that has ended counts: a read while the worker still works isn't a failure.
      if (!ended(l, nowMs)) return out;
      // A briefed pane with no receipt file, or a missing receipts folder, is Mako's wiring fault,
      // not the worker's missing receipt: Blue is told, and the turn is counted without a failure.
      if (r.why === 'no_receipt_file' || r.why === 'no_receipts_folder') {
        l.turnHandled = true;
        out.push({ type: 'warning', pane_id: paneId, warnings: [r.why === 'no_receipt_file'
          ? 'this pane has no receipt file set up (a wiring fault in Mako), so its receipt can\'t be checked'
          : 'the receipts folder is missing, so no receipt record could be written (a wiring fault in Mako, not the worker\'s)'] });
        return out;
      }
      if (l.excused) { l.turnHandled = true; return out; }
      const notReceived = r.why === 'not_received' || r.why === 'earlier_turn';
      // The receipt hook may still be writing: a missing record counts only after the grace time.
      if (notReceived && !pastGrace(l, nowMs)) return out;
      reason = notReceived ? 'receipt not received (the turn ended and no receipt record was written)' : 'no receipt';
      node = notReceived ? 'receipt_not_received' : 'no_receipt';
    }
    l.turnHandled = true;
    l.doneCounted = done; // worker C item 5 (2): only this counts a lane as finished for lanes after it
    if (done && l.failures <= MAX_REBRIEFS) { l.failures = 0; l.lastFailure = null; } // the episode ended well
    if (node) out.push({ type: node, pane_id: paneId, ...detail });
    if (reason) { const s = fail(paneId, reason); if (s) out.push(s); }
    return out;
  }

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

  // Worker C item 5 (2): the lane's latest turn was counted with a done receipt. A lane named in
  // another's `after` is finished only then: a pane that went away, or a turn that ended with no
  // receipt, a failed one or an unreadable one, is not finished work.
  const countedDone = (paneId) => lanes.has(paneId) && lanes.get(paneId).turnHandled && lanes.get(paneId).doneCounted;
  // A turn that was briefed, has not ended and is not counted (for "the pane went away mid-turn").
  const midTurn = (paneId) => lanes.has(paneId) && lanes.get(paneId).turnOpen && !lanes.get(paneId).turnHandled && !ended(lanes.get(paneId), t());

  const view = (paneId) => {
    if (!lanes.has(paneId)) return null;
    const l = lanes.get(paneId);
    return { failures: l.failures, last_failure: l.lastFailure, long_run: l.longRunTold, failed_tries: l.streakTold, waiting_for_reset: isWaitingForReset(paneId) };
  };

  return { mayBrief, isRebrief, failuresOf, unsettled, mark, onBriefSent, turnStart, onState, onInterrupt, undoInterrupt, onUsageLimit, isWaitingForReset, onToolResult, onReceipt, countedDone, midTurn, tick, view, forget: (id) => lanes.delete(id) };
}

module.exports = { createLaneWatch, LONG_RUN_MS, RECEIPT_GRACE_MS, UNKNOWN_GRACE_MS, FAILED_TRIES_LIMIT, MAX_REBRIEFS };
