'use strict';
// S81: the brain tab reads the Composer's event log (S76) to draw the conversation (V2).
// One invoke-only channel, `composer-log-read`: trusted-sender gate -> the newest part of
// <userData>/composer/event-log.jsonl (at most TAIL_BYTES, read only when the file changed) ->
// parseLogText (event-log.js) -> the newest MAX_RECORDS records and a count of the lines that
// couldn't be read.
//
// Read-only: it never opens the log for writing, never changes the log's own state (event-log.js
// readBack/append) and takes nothing from the renderer, so no path or record comes from the page.
// The renderer checks every record again (brain-conversation.js readEvents) and draws text only.
// Pure apart from the injected file calls; main.js wires it (tested in log-ipc.test.js).

const { parseLogText } = require('./event-log');
const { sliceWhole } = require('../slice-whole');

const TAIL_BYTES = 2 * 1024 * 1024; // the conversation shows the newest 200 entries; 2 MiB is plenty
const MAX_RECORDS = 1000;

const REASON = Object.freeze({
  NOT_OPEN: 'composer-log-not-open',
  UNREADABLE: 'composer-log-unreadable',
});

function createComposerLogIpc(deps) {
  const d = deps || {};
  for (const name of ['assessSender', 'getLogFile', 'statFile', 'readTail']) {
    if (typeof d[name] !== 'function') throw new Error(`composer-log-ipc: ${name} must be a function.`);
  }
  const logRefusal = typeof d.logRefusal === 'function' ? d.logRefusal : () => {};
  // The brain tab polls every 5 seconds: a refusal is logged once per reason, not on every poll.
  const logged = new Set();
  function refuse(reason, detail) {
    if (!logged.has(reason)) {
      logged.add(reason);
      try { logRefusal(`[composer] the brain tab can't read the event log (${reason})${detail ? `: ${detail}` : ''}`); }
      catch { /* the error log failed; the result below still names the reason */ }
    }
    return { ok: false, reason };
  }
  let cache = null; // { file, size, mtimeMs, result }

  function handleRead(event) {
    const g = d.assessSender(event);
    if (!g || g.ok !== true) {
      const reason = (g && g.reason) || 'untrusted-sender';
      try { logRefusal(`[composer] composer-log-read refused: ${reason}`); } catch { /* see refuse() */ }
      return { ok: false, reason };
    }
    // getLogFile() -> { file } while this Mako holds the open log, or { reason } when it doesn't.
    const target = d.getLogFile();
    const file = target && typeof target.file === 'string' && target.file ? target.file : null;
    if (!file) return refuse(REASON.NOT_OPEN, target && typeof target.reason === 'string' ? sliceWhole(target.reason, 300) : '');
    let st;
    try {
      st = d.statFile(file);
    } catch (e) {
      // No log yet is an empty log, not an error (event-log.js readBack does the same).
      if (e && e.code === 'ENOENT') return { ok: true, records: [], unreadable: 0, truncated: false };
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : '');
    }
    if (!st || typeof st.size !== 'number') return refuse(REASON.UNREADABLE, 'no size');
    const mtimeMs = typeof st.mtimeMs === 'number' ? st.mtimeMs : null;
    if (cache && cache.file === file && cache.size === st.size && mtimeMs !== null && cache.mtimeMs === mtimeMs) return cache.result;
    const start = Math.max(0, st.size - TAIL_BYTES);
    let text;
    try {
      text = d.readTail(file, start, st.size - start);
    } catch (e) {
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : '');
    }
    if (typeof text !== 'string') return refuse(REASON.UNREADABLE, 'not text');
    let truncated = false;
    if (start > 0) {
      // The read began mid-file: drop the partial first line, which is not a problem in the log.
      const nl = text.indexOf('\n');
      text = nl < 0 ? '' : text.slice(nl + 1);
      truncated = true;
    }
    const parsed = parseLogText(text);
    let records = parsed.records;
    if (records.length > MAX_RECORDS) { records = records.slice(-MAX_RECORDS); truncated = true; }
    const result = { ok: true, records, unreadable: parsed.problems.length, truncated };
    cache = { file, size: st.size, mtimeMs, result };
    return result;
  }

  return { handleRead };
}

module.exports = { TAIL_BYTES, MAX_RECORDS, REASON, createComposerLogIpc };
