'use strict';

// S80 part 2c (f), docs/COMPOSER-V1.md V14 item 1: the checked send path to the Composer pane
// itself, for the wake notice. The lanes' Claude adapter knows only the panes it launched, so the
// Composer pane gets its own two-call adapter (send, status) under the same send-path.js rules:
// nothing typed while the pane works or waits on Blue (queued), a pane that is gone, stalled or
// unreadable is refused, nothing typed during Pause all, and the submit is confirmed.
//
//   const wake = createWakePath(deps);
//   wake.sendPath   send-path.js's createSendPath on the Composer pane's own write
//   wake.adapter    { send(paneId, text), status(paneId) } for that send path
//
// Each notice is recorded in the event log as a `wake` record before any key goes in (V5, intent
// first); a record that can't be written refuses it with launcher_guard_denied, nothing typed.
//
// deps:
//   write(paneId, data)   types into the Composer pane: { ok: true } or { ok: false, reason }
//                         (true and false are taken too)
//   status(paneId)        the Composer pane's PaneStatus (contracts.js), or null when no such pane runs
//   sleep, log, onNotDelivered, isPaused   as send-path.js takes them
//
// The text is Mako's own (built by the dispatch core from checked fields), so it is not masked by
// LLM Guard; it is still checked here for length and control characters, as every typed text is.

const { createSendPath } = require('./send-path');
const { schemas, describeIssues } = require('./contracts');

const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';
const TYPED_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/; // contracts.js TYPED_CONTROL: tab and newline allowed
const MAX_CHARS = 4000;

class WakeError extends Error {
  constructor(code, message) { super(message); this.name = 'WakeError'; this.code = code; }
}

const wrote = (res) => res === true || (!!res && typeof res === 'object' && res.ok === true);

function createWakePath(deps) {
  const d = deps || {};
  for (const n of ['write', 'status', 'sleep', 'onNotDelivered']) if (typeof d[n] !== 'function') throw new TypeError(`wake path needs ${n}`);
  if (!d.log || typeof d.log.append !== 'function') throw new TypeError('wake path needs the event log');
  const adapter = {
    async send(paneId, text) {
      if (typeof text !== 'string' || !text || text.length > MAX_CHARS) throw new WakeError('invalid_arguments', `a wake notice is 1 to ${MAX_CHARS} characters`);
      if (TYPED_CONTROL.test(text)) throw new WakeError('invalid_arguments', 'a wake notice holds a control character');
      // V5, intent first (Codex's P2 on 3c2ce99): the notice is recorded before any key goes in, and
      // a record that can't be written refuses the notice, as the lanes' adapter refuses a brief.
      let rec;
      try { rec = d.log.append({ kind: 'wake', pane_id: paneId, text }); } catch (e) { rec = { ok: false, reason: (e && e.message) || String(e) }; }
      if (!rec || rec.ok !== true) throw new WakeError('launcher_guard_denied', `nothing was typed: the wake notice could not be recorded in the event log (${(rec && rec.reason) || 'no answer from the event log'})`);
      let res;
      try { res = d.write(paneId, PASTE_START + text + PASTE_END + '\r'); } catch (e) {
        throw new WakeError('pty_write_failed', `the write to the Composer pane failed: ${(e && e.message) || e}`);
      }
      if (!wrote(res)) throw new WakeError('pty_write_failed', `the write to the Composer pane failed: ${(res && res.reason) || 'the pane has ended'}`);
      return { pane_id: paneId, delivery: 'delivered' };
    },
    async status(paneId) {
      const st = d.status(paneId);
      if (st === null || st === undefined) return { pane_id: paneId, state: 'gone', since: new Date().toISOString(), model: 'opus-5.5', effort: 'high', tier: 1, reason: 'no Composer pane with this id is running' };
      const parsed = schemas.PaneStatus.safeParse(st);
      if (!parsed.success) throw new WakeError('unknown_pane', `the Composer pane's status is malformed: ${describeIssues(parsed.error)}`);
      if (parsed.data.pane_id !== paneId) throw new WakeError('unknown_pane', 'the status names another pane');
      return parsed.data;
    },
  };
  const write = (id, data) => { try { return wrote(d.write(id, data)) ? { ok: true } : { ok: false, reason: 'the pane has ended' }; } catch (e) { return { ok: false, reason: (e && e.message) || 'error' }; } };
  const sendPath = createSendPath({ write, sleep: d.sleep, log: d.log, onNotDelivered: d.onNotDelivered, isPaused: d.isPaused, ...(Number.isInteger(d.confirmMs) ? { confirmMs: d.confirmMs } : {}), ...(Number.isInteger(d.pollMs) ? { pollMs: d.pollMs } : {}) });
  return { sendPath, adapter };
}

module.exports = { createWakePath, WakeError, MAX_CHARS };
