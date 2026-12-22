'use strict';
// S81: the brain tab reads the Composer's event log (S76) to draw the conversation (V2).
// One invoke-only channel, `composer-log-read`: trusted-sender gate -> the newest part of
// <userData>/composer/event-log.jsonl (at most TAIL_BYTES, read only when the file changed) ->
// parseLogText (event-log.js) -> the newest MAX_RECORDS records and a count of the lines that
// couldn't be read. Alongside, `paneRecords`: a per-pane summary of the whole log, not only the
// tail, holding just the records that decide a pane's node marks (its receipt in effect and the
// state record that started its current working run), so a mark never drops because unrelated
// events pushed its records out of the tail (Codex's P2 on #500). The summary is folded once over
// the whole file in FOLD_CHUNK_BYTES reads, then only over the bytes appended since.
//
// Read-only: it never opens the log for writing, never changes the log's own state (event-log.js
// readBack/append) and takes nothing from the renderer, so no path or record comes from the page.
// The renderer checks every record again (brain-conversation.js readEvents) and draws text only.
// Pure apart from the injected file calls; main.js wires it (tested in log-ipc.test.js).

const { parseLogText } = require('./event-log');
const { PANE_STATES } = require('./contracts');
const { sliceWhole } = require('../slice-whole');

const TAIL_BYTES = 2 * 1024 * 1024; // the conversation shows the newest 200 entries; 2 MiB is plenty
const MAX_RECORDS = 1000;
const FOLD_CHUNK_BYTES = 2 * 1024 * 1024; // each read of the whole-log fold; above any record's line
const MAX_PANES = 1000; // panes the summary keeps; the oldest-seen pane is dropped past it
const RECEIPT_STATES = Object.freeze(['ok', 'unreadable', 'none']);

// The per-pane fold, the same rules as brain-conversation.js paneMarks: a receipt record sets the
// receipt in effect; a 'working' state that starts a run clears it and starts the run; any other
// state ends the run. Replaying a pane's kept records (at most two) gives the same marks as
// replaying the whole log.
function createPaneFold() {
  const panes = new Map(); // pane_id -> { receiptRec, workRec }
  function add(r) {
    if (!r || typeof r.pane_id !== 'string' || !r.pane_id) return;
    const isReceipt = r.kind === 'receipt' && RECEIPT_STATES.includes(r.receipt_state);
    const isState = r.kind === 'state' && PANE_STATES.includes(r.to);
    if (!isReceipt && !isState) return;
    let p = panes.get(r.pane_id);
    if (!p) {
      p = { receiptRec: null, workRec: null };
      panes.set(r.pane_id, p);
      if (panes.size > MAX_PANES) panes.delete(panes.keys().next().value);
    }
    if (isReceipt) p.receiptRec = r;
    if (isState) {
      if (r.to === 'working' && p.workRec === null) p.receiptRec = null;
      p.workRec = r.to === 'working' ? (p.workRec || r) : null;
    }
  }
  function records() {
    const out = [];
    for (const p of panes.values()) { if (p.receiptRec) out.push(p.receiptRec); if (p.workRec) out.push(p.workRec); }
    return out.sort((a, b) => a.seq - b.seq);
  }
  return { add, records };
}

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
  let fold = null; // { file, offset, panes }: the whole-log pane summary, folded up to byte offset

  // Fold the bytes appended since the last read (the whole file the first time, or after the file
  // shrank or changed). Only whole lines are folded; a line still being written waits for the
  // next read. Throws what readTail throws.
  function foldTo(file, size) {
    if (!fold || fold.file !== file || size < fold.offset) fold = { file, offset: 0, panes: createPaneFold() };
    while (fold.offset < size) {
      const len = Math.min(FOLD_CHUNK_BYTES, size - fold.offset);
      const text = d.readTail(file, fold.offset, len);
      if (typeof text !== 'string') throw Object.assign(new Error('not text'), { code: 'not-text' });
      const nl = text.lastIndexOf('\n');
      if (nl < 0) {
        // No line end in a whole chunk: a line far over any record's size (corrupt); skip it.
        if (len === FOLD_CHUNK_BYTES) { fold.offset += len; continue; }
        break; // the last line is still being written
      }
      const whole = text.slice(0, nl + 1);
      for (const r of parseLogText(whole).records) fold.panes.add(r);
      fold.offset += Buffer.byteLength(whole, 'utf8');
    }
    return fold.panes.records();
  }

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
      if (e && e.code === 'ENOENT') { fold = null; return { ok: true, records: [], unreadable: 0, truncated: false, paneRecords: [] }; }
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
    let paneRecords;
    try {
      paneRecords = foldTo(file, st.size);
    } catch (e) {
      fold = null; // start the summary again on the next read
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : 'pane summary');
    }
    const result = { ok: true, records, unreadable: parsed.problems.length, truncated, paneRecords };
    cache = { file, size: st.size, mtimeMs, result };
    return result;
  }

  return { handleRead };
}

module.exports = { TAIL_BYTES, MAX_RECORDS, FOLD_CHUNK_BYTES, MAX_PANES, REASON, createPaneFold, createComposerLogIpc };
