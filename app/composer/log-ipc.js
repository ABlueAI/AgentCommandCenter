'use strict';
// S81: the brain tab reads the Composer's event log (S76) to draw the conversation (V2).
// One invoke-only channel, `composer-log-read`: trusted-sender gate -> the newest part of
// <userData>/composer/event-log.jsonl (at most TAIL_BYTES, read only when the file changed) ->
// parseLogText (event-log.js) -> the newest MAX_RECORDS records and a count of the lines that
// couldn't be read. Alongside, `paneRecords`: a per-pane summary of the whole log, not only the
// tail, holding just the records that decide a pane's node marks (its receipt in effect and the
// state record that started its current working run), so a mark never drops because unrelated
// events pushed its records out of the tail (Codex's P2 on #500). With `runStartedAt` (main.js
// passes the time this Mako started), the summary holds only this run's records, and a pending
// answer carries `marksSince` so the tail fallback makes the same cut: pane ids restart with every
// launch, so an earlier run's mark is not this run's pane's (worker C item 6 (2)). Every good answer
// also carries `runStartedAt`, so the shark's state ignores a message from an earlier run (#1171).
// The summary is folded over the whole file in FOLD_CHUNK_BYTES reads, at most FOLD_BUDGET_BYTES per brain-tab read so a large log
// never holds the main process for long (issue #715), then only over the bytes appended since.
// Until the fold has caught up, the answer says so (`paneSummaryPending`) and carries no summary,
// so the renderer draws marks from the tail alone rather than from half a log. Line ends are found
// in the raw bytes, so a torn line with broken UTF-8 never moves the offset (issue #710).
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
const FOLD_BUDGET_BYTES = 8 * FOLD_CHUNK_BYTES; // the most one brain-tab read folds (16 MiB, issue #715)
const MAX_PANES = 1000; // panes the summary keeps; the oldest-seen pane is dropped past it
const RECEIPT_STATES = Object.freeze(['ok', 'unreadable', 'none']);

// The per-pane fold, the same rules as brain-conversation.js paneMarks: a receipt record sets the
// receipt in effect; a 'starting' state clears it (a pane that starts has no mark); a 'working'
// state that starts a run clears it and starts the run; any other state ends it, except a stall, a
// usage stop and the 'working' that says the lane got past one: those leave the run as it is. The last
// stall or usage stop is kept until another state or a report ('none' is no report). With
// `since`, a record from before it (or with no readable time) is not folded. Replaying a pane's kept records (at most three) gives the same marks as
// replaying the whole log.
const isFlag = (state) => state === 'stalled' || state === 'waiting_for_reset';
function createPaneFold(opts) {
  const since = opts && typeof opts.since === 'number' ? opts.since : null;
  const panes = new Map(); // pane_id -> { receiptRec, workRec, flagRec }
  function add(r) {
    if (!r || typeof r.pane_id !== 'string' || !r.pane_id) return;
    // Worker C item 6 (2): pane ids restart with every launch, so only this run's records mark a
    // pane: an earlier run's "No receipt" on its pty0 is not today's pty0's.
    if (since !== null && !(Date.parse(r.at) >= since)) return;
    const isReceipt = r.kind === 'receipt' && RECEIPT_STATES.includes(r.receipt_state);
    const isState = r.kind === 'state' && PANE_STATES.includes(r.to);
    if (!isReceipt && !isState) return;
    let p = panes.get(r.pane_id);
    if (!p) {
      p = { receiptRec: null, workRec: null, flagRec: null };
      panes.set(r.pane_id, p);
      if (panes.size > MAX_PANES) panes.delete(panes.keys().next().value);
    }
    if (isReceipt) {
      p.receiptRec = r;
      if (r.receipt_state !== 'none') p.flagRec = null;
    }
    if (isState) p.flagRec = isFlag(r.to) ? r : null;
    if (isState && !isFlag(r.to) && !(r.to === 'working' && isFlag(r.from))) {
      if (r.to === 'starting') p.receiptRec = null; // a pane that starts has no mark yet
      if (r.to === 'working' && p.workRec === null) p.receiptRec = null;
      p.workRec = r.to === 'working' ? (p.workRec || r) : null;
    }
  }
  function records() {
    const out = [];
    for (const p of panes.values()) { if (p.receiptRec) out.push(p.receiptRec); if (p.workRec) out.push(p.workRec); if (p.flagRec) out.push(p.flagRec); }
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
  // readBytes(file, start, length) -> a Buffer of at most `length` bytes from `start`.
  for (const name of ['assessSender', 'getLogFile', 'statFile', 'readBytes']) {
    if (typeof d[name] !== 'function') throw new Error(`composer-log-ipc: ${name} must be a function.`);
  }
  // Worker C item 6 (2): the time this Mako started (ms); the pane summary and the marks' tail
  // fallback hold only records from then on. main.js passes it; absent, every record counts.
  if (d.runStartedAt !== undefined && !Number.isFinite(d.runStartedAt)) throw new Error('composer-log-ipc: runStartedAt must be a time in milliseconds.');
  const runStartedAt = d.runStartedAt === undefined ? null : d.runStartedAt;
  const runStart = runStartedAt !== null ? { runStartedAt } : {}; // #1171: on every good answer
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
  // shrank or changed), at most FOLD_BUDGET_BYTES this call. Only whole lines are folded; a line
  // still being written waits for the next read. Line ends and the offset come from the raw bytes,
  // never from decoded text: a line cut inside a multi-byte character decodes to U+FFFD, which is
  // longer than the bytes it stands for (issue #710). Returns false while the budget ran out
  // before `size`, true otherwise. Throws what readBytes throws.
  function foldTo(file, size) {
    if (!fold || fold.file !== file || size < fold.offset) fold = { file, offset: 0, panes: createPaneFold({ since: runStartedAt }) };
    let budget = FOLD_BUDGET_BYTES;
    while (fold.offset < size) {
      if (budget <= 0) return false; // more to fold: the next read goes on from fold.offset
      const len = Math.min(FOLD_CHUNK_BYTES, size - fold.offset);
      const buf = d.readBytes(file, fold.offset, len);
      if (!Buffer.isBuffer(buf)) throw Object.assign(new Error('not bytes'), { code: 'not-bytes' });
      if (buf.length === 0) {
        // The file shrank (archived) since the stat: the summary is not whole, so it is not served
        // or cached; the next read starts it again from the new file.
        fold = null;
        return false;
      }
      budget -= buf.length;
      const nl = buf.lastIndexOf(0x0a);
      if (nl < 0) {
        // No line end in a whole chunk: a line far over any record's size (corrupt); skip it.
        if (buf.length === FOLD_CHUNK_BYTES) { fold.offset += buf.length; continue; }
        break; // the last line is still being written
      }
      for (const r of parseLogText(buf.toString('utf8', 0, nl + 1)).records) fold.panes.add(r);
      fold.offset += nl + 1;
    }
    return true;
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
      if (e && e.code === 'ENOENT') { fold = null; return { ok: true, records: [], unreadable: 0, truncated: false, paneRecords: [], ...runStart }; }
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : '');
    }
    if (!st || typeof st.size !== 'number') return refuse(REASON.UNREADABLE, 'no size');
    const mtimeMs = typeof st.mtimeMs === 'number' ? st.mtimeMs : null;
    if (cache && cache.file === file && cache.size === st.size && mtimeMs !== null && cache.mtimeMs === mtimeMs) return cache.result;
    const start = Math.max(0, st.size - TAIL_BYTES);
    let text;
    try {
      const buf = d.readBytes(file, start, st.size - start);
      if (!Buffer.isBuffer(buf)) return refuse(REASON.UNREADABLE, 'not bytes');
      text = buf.toString('utf8');
    } catch (e) {
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : '');
    }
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
    let caughtUp;
    try {
      caughtUp = foldTo(file, st.size);
    } catch (e) {
      fold = null; // start the summary again on the next read
      return refuse(REASON.UNREADABLE, e && e.code ? e.code : 'pane summary');
    }
    if (!caughtUp) {
      // Not cached: the next poll goes on folding even if the file hasn't changed.
      return { ok: true, records, unreadable: parsed.problems.length, truncated, paneRecords: null, paneSummaryPending: true, ...runStart, ...(runStartedAt !== null ? { marksSince: runStartedAt } : {}) };
    }
    const result = { ok: true, records, unreadable: parsed.problems.length, truncated, paneRecords: fold.panes.records(), ...runStart };
    cache = { file, size: st.size, mtimeMs, result };
    return result;
  }

  return { handleRead };
}

module.exports = { TAIL_BYTES, MAX_RECORDS, FOLD_CHUNK_BYTES, FOLD_BUDGET_BYTES, MAX_PANES, REASON, createPaneFold, createComposerLogIpc };
