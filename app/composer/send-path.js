'use strict';

// S77: the checked send path (docs/COMPOSER-V1.md "V4", re-scout item 4; AWS CLI Agent
// Orchestrator's delivery rules). One new path on top of the raw PTY write:
//
//   1. Never type into a pane waiting on Blue. A brief for a pane that is waiting on Blue (needs_you)
//      or still working is queued, not typed ("queued: waiting on you"), and delivered by
//      deliverQueued() once the pane's turn has ended. A pane that is gone, paused, stalled or
//      waiting for a usage reset is refused (thread_not_sendable).
//   2. Paste as one bracketed paste, then press Enter (the adapter's send).
//   3. Confirm the submit: within CONFIRM_MS the pane must report it is working (the pane-status
//      hook's UserPromptSubmit). If not, press Enter again, at most MAX_RETRIES times. Re-pasting is
//      never done (it would type the brief twice).
//   4. Still unconfirmed: the brief is "not delivered" (submit_not_confirmed). The node turns red
//      with the refusal code and Open pane, the event log records it, and the unsent paste is
//      FLAGGED (it may still sit in the pane's input box). It is not cleared: clearing would mean
//      typing more keys into a pane whose state the app can't confirm.
//
// Dependencies are passed in, so the tests drive it with a fake clock and a fake pane:
//   adapter   the six-call adapter for the pane's provider (send, status)
//   write(pane_id, data)  the raw PTY write, used only to press Enter again
//   log       the event log ({ append })
//   sleep(ms) resolves after ms (setTimeout in the app)
//   onNotDelivered(info)  draws the red "brief not delivered" node (the brain tab, S81)

const CONFIRM_MS = 8000; // "re-check within about 8 seconds"
const POLL_MS = 250;
const MAX_RETRIES = 2; // "at most 2 retries"

const SENDABLE = new Set(['turn_ended', 'starting']);
const QUEUE = new Set(['needs_you', 'working']);
// Everything else (gone, paused, stalled, waiting_for_reset) is refused.

class SendError extends Error {
  constructor(code, reason) {
    super(reason);
    this.name = 'SendError';
    this.code = code;
  }
}

function createSendPath(deps) {
  const d = deps || {};
  for (const n of ['write', 'sleep']) if (typeof d[n] !== 'function') throw new TypeError(`send-path needs ${n}`);
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('send-path needs the event log');
  const onNotDelivered = typeof d.onNotDelivered === 'function' ? d.onNotDelivered : () => {};
  const confirmMs = Number.isInteger(d.confirmMs) ? d.confirmMs : CONFIRM_MS;
  const pollMs = Number.isInteger(d.pollMs) ? d.pollMs : POLL_MS;

  const queued = new Map(); // pane_id -> { adapter, text }
  const sending = new Set(); // pane_id while a send runs, so two never interleave in one pane

  async function stateOf(adapter, paneId) {
    const st = await adapter.status(paneId);
    return st && typeof st.state === 'string' ? st.state : 'gone';
  }

  async function confirm(adapter, paneId) {
    for (let waited = 0; waited < confirmMs; waited += pollMs) {
      await d.sleep(pollMs);
      const s = await stateOf(adapter, paneId);
      if (s === 'working' || s === 'needs_you') return true; // the prompt was taken (a permission prompt may follow at once)
      if (s === 'gone') return false;
    }
    return false;
  }

  function recordRefusal(paneId, code, message) {
    const res = d.log.append({ kind: 'refusal', tool: 'send_brief', pane_id: paneId, code, message: message.slice(0, 500) });
    return res && res.ok === true ? null : `refusal not recorded: ${(res && res.reason) || 'no answer from the event log'}`;
  }

  async function deliverNow(adapter, paneId, text) {
    sending.add(paneId);
    try {
      await adapter.send(paneId, text); // bracketed paste + Enter, intent recorded first
      if (await confirm(adapter, paneId)) return { pane_id: paneId, delivery: 'delivered' };
      for (let retry = 1; retry <= MAX_RETRIES; retry++) {
        // Re-check before pressing Enter again: never press it into a pane now waiting on Blue.
        const s = await stateOf(adapter, paneId);
        if (s === 'working' || s === 'needs_you') return { pane_id: paneId, delivery: 'delivered' };
        if (s === 'gone') break;
        const w = d.write(paneId, '\r');
        if (!w || w.ok !== true) break;
        if (await confirm(adapter, paneId)) return { pane_id: paneId, delivery: 'delivered' };
      }
      const message = `brief not delivered: the submit was not confirmed after ${MAX_RETRIES} retries; the pasted brief may still be in the pane's input box (flagged, not cleared). Open the pane.`;
      const logProblem = recordRefusal(paneId, 'submit_not_confirmed', message);
      try { onNotDelivered({ pane_id: paneId, code: 'submit_not_confirmed', message, unsent_paste: 'flagged' }); } catch { /* the node is best effort; the log and the refusal still say it */ }
      throw new SendError('submit_not_confirmed', logProblem ? `${message} (${logProblem})` : message);
    } finally {
      sending.delete(paneId);
    }
  }

  // send(adapter, pane_id, text) -> { pane_id, delivery } or throws SendError(code)
  async function send(adapter, paneId, text) {
    if (sending.has(paneId)) throw new SendError('thread_not_sendable', 'a brief is already being sent to this pane');
    const s = await stateOf(adapter, paneId);
    if (QUEUE.has(s)) {
      if (queued.has(paneId)) throw new SendError('thread_not_sendable', 'a brief is already queued for this pane');
      queued.set(paneId, { adapter, text });
      return { pane_id: paneId, delivery: 'queued_waiting_on_you' };
    }
    if (!SENDABLE.has(s)) throw new SendError('thread_not_sendable', `the pane is ${s}; nothing is typed into it`);
    return deliverNow(adapter, paneId, text);
  }

  // Called when a pane's state changes. Delivers its queued brief once its turn has ended.
  async function deliverQueued(paneId, newState) {
    const q = queued.get(paneId);
    if (!q) return null;
    if (newState === 'gone') {
      queued.delete(paneId);
      const message = 'brief not delivered: the pane ended while the brief was queued';
      recordRefusal(paneId, 'thread_not_sendable', message);
      try { onNotDelivered({ pane_id: paneId, code: 'thread_not_sendable', message, unsent_paste: 'none' }); } catch { /* best effort */ }
      return { pane_id: paneId, delivery: 'dropped' };
    }
    if (!SENDABLE.has(newState) || sending.has(paneId)) return null;
    queued.delete(paneId);
    try {
      return await deliverNow(q.adapter, paneId, q.text);
    } catch (e) {
      if (e instanceof SendError) return { pane_id: paneId, delivery: 'not_delivered', code: e.code };
      const message = `brief not delivered: ${e && e.message ? e.message : String(e)}`;
      recordRefusal(paneId, 'submit_not_confirmed', message);
      try { onNotDelivered({ pane_id: paneId, code: 'submit_not_confirmed', message, unsent_paste: 'flagged' }); } catch { /* best effort */ }
      return { pane_id: paneId, delivery: 'not_delivered', code: e && e.code ? e.code : 'submit_not_confirmed' };
    }
  }

  return { send, deliverQueued, isQueued: (id) => queued.has(id) };
}

module.exports = { createSendPath, SendError, CONFIRM_MS, POLL_MS, MAX_RETRIES };
