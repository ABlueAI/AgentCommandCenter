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
//      hook's UserPromptSubmit), or report a turn that ended after the paste (its `since` is later
//      than the status read just before the paste: the turn started and ended between two polls).
//      If not, press Enter again, at most MAX_RETRIES times. Re-pasting is never done (it would
//      type the brief twice).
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
//   isPaused()  Pause all (the core's); no Enter is pressed while it is on, or if it can't be read
//
// 'starting' counts as sendable (🤖 builder's decision): a fresh pane has had no hook report yet and
// never reaches turn_ended before its first prompt, so queueing there would hold its first brief
// forever. S80's launcher must leave no start-up prompt (workspace trust, login) for that paste to
// answer.

const { sliceWhole } = require('../slice-whole');
const { MAX_SEND_CHARS } = require('./adapters');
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
  if (typeof d.onNotDelivered !== 'function') throw new TypeError('send-path needs onNotDelivered (a brief not delivered must reach Blue)');
  const onNotDelivered = d.onNotDelivered;
  const isPaused = () => { try { return typeof d.isPaused !== 'function' || d.isPaused() !== false; } catch { return true; } };
  const confirmMs = Number.isInteger(d.confirmMs) ? d.confirmMs : CONFIRM_MS;
  const pollMs = Number.isInteger(d.pollMs) ? d.pollMs : POLL_MS;

  const queued = new Map(); // pane_id -> { adapter, text }
  const sending = new Set(); // pane_id while a send runs, so two never interleave in one pane

  // A status that can't be read is 'unknown': never typed into, never read as gone.
  async function statusOf(adapter, paneId) {
    try {
      const st = await adapter.status(paneId);
      if (!st || typeof st.state !== 'string') return { state: 'unknown', since: null };
      return { state: st.state, since: typeof st.since === 'string' ? st.since : null };
    } catch { return { state: 'unknown', since: null }; }
  }
  async function stateOf(adapter, paneId) {
    return (await statusOf(adapter, paneId)).state;
  }
  // The prompt was taken: the pane is working or waiting on Blue (a permission prompt may follow at
  // once), or it reports a turn that ended after `before` (the status read just before the paste),
  // so a turn that started and ended between two polls still confirms the submit.
  function taken(st, before) {
    if (st.state === 'working' || st.state === 'needs_you') return true;
    if (st.state !== 'turn_ended' || !st.since || !before || !before.since) return false;
    const now = Date.parse(st.since), then = Date.parse(before.since);
    return Number.isFinite(now) && Number.isFinite(then) && now > then;
  }
  function tell(info) {
    try { onNotDelivered(info); } catch { /* the node is best effort; the log and the refusal still say it */ }
  }

  async function confirm(adapter, paneId, before) {
    for (let waited = 0; waited < confirmMs; waited += pollMs) {
      await d.sleep(pollMs);
      const st = await statusOf(adapter, paneId);
      if (taken(st, before)) return true;
      if (st.state === 'gone') return false;
    }
    return false;
  }

  // Records a refusal and returns the message to show, naming a failed log write.
  function recordRefusal(paneId, code, message) {
    const res = d.log.append({ kind: 'refusal', tool: 'send_brief', pane_id: paneId, code, message: sliceWhole(message, 500) });
    return res && res.ok === true ? message : `${message} (refusal not recorded: ${(res && res.reason) || 'no answer from the event log'})`;
  }
  function notDelivered(paneId, code, message, unsent) {
    const shown = recordRefusal(paneId, code, message);
    tell({ pane_id: paneId, code, message: shown, unsent_paste: unsent });
    const e = new SendError(code, shown);
    e.recorded = true; // the core doesn't record it a second time
    return e;
  }

  // The caller holds `sending` for paneId. Returns { hold, state } without typing anything when the
  // read just before the paste shows the pane can't take it now (Codex's P2 on 6423b8e): the state
  // send() checked, or the change deliverQueued() was told about, may be stale once this await
  // returns, and Pause all may have come on meanwhile. hold is 'busy' (working or waiting on Blue),
  // 'paused' (Pause all) or 'not_sendable' (any other state); the caller queues, keeps or refuses.
  async function deliverNow(adapter, paneId, text) {
    const before = await statusOf(adapter, paneId); // its `since` tells a later turn from this one
    if (QUEUE.has(before.state)) return { hold: 'busy', state: before.state };
    if (!SENDABLE.has(before.state)) return { hold: 'not_sendable', state: before.state };
    if (isPaused()) return { hold: 'paused', state: before.state };
    const sent = await adapter.send(paneId, text); // bracketed paste + Enter, intent recorded first
    // Warnings the adapter returns (LLM Guard's "masked N secrets", S93) ride on a delivered answer,
    // so the dispatch server shows them. A brief whose submit isn't confirmed is refused below; its
    // masking reached Blue through the guard's own notify.
    const carried = sent && Array.isArray(sent.warnings) && sent.warnings.length ? { warnings: sent.warnings } : {};
    if (await confirm(adapter, paneId, before)) return { pane_id: paneId, delivery: 'delivered', ...carried };
    let why = `the submit was not confirmed after ${MAX_RETRIES} retries`;
    for (let retry = 1; retry <= MAX_RETRIES; retry++) {
      // Re-check before pressing Enter again: only into a pane whose turn has ended (or that never
      // reported), never while paused, never into a pane now waiting on Blue or in any other state.
      const st = await statusOf(adapter, paneId);
      if (taken(st, before)) return { pane_id: paneId, delivery: 'delivered', ...carried };
      const s = st.state;
      if (!SENDABLE.has(s)) { why = `the pane became ${s} before the submit was confirmed`; break; }
      if (isPaused()) { why = 'Pause all came on before the submit was confirmed'; break; }
      const w = d.write(paneId, '\r');
      if (!w || w.ok !== true) { why = `Enter could not be pressed again (${(w && w.reason) || 'no answer'})`; break; }
      if (await confirm(adapter, paneId, before)) return { pane_id: paneId, delivery: 'delivered', ...carried };
    }
    throw notDelivered(paneId, 'submit_not_confirmed', `brief not delivered: ${why}; the pasted brief may still be in the pane's input box (flagged, not cleared). Open the pane.`, 'flagged');
  }

  // send(adapter, pane_id, text) -> { pane_id, delivery } or throws SendError(code)
  // opts.joins: when it has to wait, a later brief may join it (Resume all's "go on"), once.
  async function send(adapter, paneId, text, opts) {
    // Claimed before the first await, so two sends to one pane never both pass this check.
    if (sending.has(paneId)) throw new SendError('thread_not_sendable', 'a brief is already being sent to this pane');
    sending.add(paneId);
    try {
      const s = await stateOf(adapter, paneId);
      if (QUEUE.has(s)) {
        const q = queued.get(paneId);
        const both = q && q.joins ? `${q.text}\n\n${text}` : null;
        if (q && (!both || both.length > MAX_SEND_CHARS)) throw new SendError('thread_not_sendable', 'a brief is already queued for this pane');
        queued.set(paneId, both ? { adapter, text: both } : { adapter, text, joins: !!(opts && opts.joins) });
        return { pane_id: paneId, delivery: 'queued_waiting_on_you' };
      }
      if (!SENDABLE.has(s)) throw new SendError('thread_not_sendable', `the pane is ${s}; nothing is typed into it`);
      if (queued.has(paneId)) throw new SendError('thread_not_sendable', 'a brief is already queued for this pane');
      if (isPaused()) throw new SendError('paused', 'Pause all is on: nothing is typed');
      const out = await deliverNow(adapter, paneId, text);
      if (out.hold === 'busy') {
        queued.set(paneId, { adapter, text, joins: !!(opts && opts.joins) }); // `sending` is held, so nothing queued for it meanwhile
        return { pane_id: paneId, delivery: 'queued_waiting_on_you' };
      }
      if (out.hold === 'paused') throw new SendError('paused', 'Pause all came on before the paste: nothing is typed');
      if (out.hold) throw new SendError('thread_not_sendable', `the pane became ${out.state} before the paste; nothing is typed into it`);
      return out;
    } finally {
      sending.delete(paneId);
    }
  }

  // Drops a pane's queued brief visibly (the lane was stopped, or its pane ended).
  function dropQueued(paneId, why) {
    if (!queued.has(paneId)) return null;
    queued.delete(paneId);
    notDelivered(paneId, 'thread_not_sendable', `brief not delivered: ${why}`, 'none');
    return { pane_id: paneId, delivery: 'dropped' };
  }

  // Puts `text` before a pane's queued brief (Resume all's "go on"). False when they don't fit in one paste.
  function prefixQueued(paneId, text) {
    const q = queued.get(paneId);
    if (!q) return false;
    if (q.text.startsWith(text)) return true;
    const both = `${text}\n\n${q.text}`;
    if (both.length > MAX_SEND_CHARS) return false;
    q.text = both;
    return true;
  }

  // Called when a pane's state changes. Delivers its queued brief once its turn has ended.
  // A queued brief waits while Pause all is on (it is delivered at a later state change after Resume
  // all); the core drops it when the lane is stopped.
  async function deliverQueued(paneId, newState) {
    const q = queued.get(paneId);
    if (!q) return null;
    if (newState === 'gone') return dropQueued(paneId, 'the pane ended while the brief was queued');
    if (newState !== 'turn_ended' || sending.has(paneId) || isPaused()) return null;
    queued.delete(paneId);
    sending.add(paneId);
    try {
      const out = await deliverNow(q.adapter, paneId, q.text);
      if (!out.hold) return out;
      // The pane changed again before the paste: nothing was typed. A pane now gone drops the brief
      // visibly; in any other state it stays queued for the next turn_ended (after Resume all, if
      // Pause all came on), as a brief queued from the start does.
      if (out.state === 'gone') { queued.set(paneId, q); return dropQueued(paneId, 'the pane ended while the brief was queued'); }
      queued.set(paneId, q);
      return null;
    } catch (e) {
      if (e instanceof SendError) return { pane_id: paneId, delivery: 'not_delivered', code: e.code };
      // The adapter refused before or during the paste (a failed PTY write, for one).
      // LLM Guard's refusal (S93) is recorded under its own code; other adapter failures as before.
      const code = e && e.code === 'llm_guard_refused' ? e.code : 'thread_not_sendable';
      // LLM Guard refuses before the adapter pastes anything, so nothing is in the input box.
      notDelivered(paneId, code, `brief not delivered: ${e && e.message ? e.message : String(e)}`, code === 'llm_guard_refused' ? 'none' : 'unknown');
      return { pane_id: paneId, delivery: 'not_delivered', code: (e && e.code) || 'thread_not_sendable' };
    } finally {
      sending.delete(paneId);
    }
  }

  return { send, deliverQueued, dropQueued, prefixQueued, isQueued: (id) => queued.has(id), queuedPanes: () => [...queued.keys()] };
}

module.exports = { createSendPath, SendError, CONFIRM_MS, POLL_MS, MAX_RETRIES };
