'use strict';

// S78: the app's side of a worker's receipt (docs/COMPOSER-V1.md "V4a", "V4b").
//
// receipt-hook.js writes one record per worker pane when its turn ends (the Stop hook's
// last_assistant_message, size-capped). This reads that record and checks the receipt's fixed
// fields with contracts.parseReceiptMessage() before Mako sees anything. The adapter's `receipt`
// call (adapters.js) uses it as its readReceipt dependency.
//
// Every answer is one of the contract's three states, and every problem is named:
//   ok          a receipt that fits its schema; certainty labels exactly as the worker gave them (V4b)
//   unreadable  with the reason: the record or the receipt didn't fit, was too large, wasn't text,
//               or the file couldn't be read (never read as "no receipt"; that last one, Mako's own
//               read error, also carries why: 'read_error')
//   none        no receipt this turn: no record at all, a record from an earlier turn, or a final
//               message with no receipt block. `why` says which, so the watch can tell "no receipt"
//               from "receipt not received" (no record was written). A read with no turn start
//               (`since`) answers none with why 'no_turn': with no turn, no record can be its.
//               A missing receipts folder is Mako's own fault (the hook had nowhere to write), so
//               it is a read error that names the folder, not the worker's "not received".
//
// deps:
//   fs              node's fs (readFileSync, statSync)
//   fileFor(pane)   the pane's record file (an absolute path receipt-hook.isReceiptFile accepts), or
//                   null when the pane has none (not a worker the app started)

const path = require('path');
const { parseReceiptMessage, RECEIPT_MAX_BYTES } = require('./contracts');
const { isReceiptFile, RECORD_VERSION, RECEIPT_MAX_BYTES: HOOK_MAX } = require('./receipt-hook');

if (HOOK_MAX !== RECEIPT_MAX_BYTES) throw new Error('receipt-hook.js and contracts.js disagree on the receipt size cap');

// A record holds at most a 16 KiB message, which JSON escaping can grow up to six times (\u00XX),
// plus its few fixed fields. Anything bigger is not a record the hook wrote.
const RECORD_MAX_BYTES = RECEIPT_MAX_BYTES * 6 + 1024;
const RECORD_KEYS = { text: ['v', 'at', 'state', 'message'], missing: ['v', 'at', 'state'], not_text: ['v', 'at', 'state'], oversize: ['v', 'at', 'state', 'bytes'] };
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const unreadable = (reason, at) => ({ state: 'unreadable', reason: String(reason).slice(0, 300), ...(at ? { at } : {}) });
// Mako itself couldn't read the file (a busy or locked file, often antivirus on Windows): why says
// so, and the lane watch doesn't charge it to the worker (lane-watch.js).
const readError = (reason) => ({ ...unreadable(reason), why: 'read_error' });

function createReceiptStore(deps) {
  const d = deps || {};
  if (!d.fs || typeof d.fs.readFileSync !== 'function' || typeof d.fs.statSync !== 'function') throw new TypeError('receipt store needs fs');
  if (typeof d.fileFor !== 'function') throw new TypeError('receipt store needs fileFor');

  // No record: "not received" when the receipts folder is there (the hook didn't write), or a read
  // error naming the folder when it is missing (the hook had nowhere to write; Mako's fault).
  function missing(file) {
    const dir = /[\\]/.test(file) ? path.win32.dirname(file) : path.posix.dirname(file);
    try {
      if (!d.fs.statSync(dir).isDirectory()) return readError('the receipts folder is not a folder, so no receipt record could be written');
    } catch (e) {
      if (e && e.code === 'ENOENT') return readError('the receipts folder is missing, so no receipt record could be written');
      return readError(`the receipts folder can't be checked (${(e && e.code) || 'error'})`);
    }
    return { state: 'none', why: 'not_received' };
  }

  // read(paneId, since) -> { state, receipt?, reason?, at?, why? }
  //   since: the ISO time this turn's brief went in; a record written before it is an earlier
  //   turn's and doesn't count. Absent or unreadable: no turn has started, so none, why 'no_turn'.
  function read(paneId, since) {
    if (typeof since !== 'string' || Number.isNaN(Date.parse(since))) return { state: 'none', why: 'no_turn' };
    let file;
    try { file = d.fileFor(paneId); } catch (e) { return readError(`the receipt file for ${paneId} can't be named (${e && e.message ? e.message : e})`); }
    if (file === null || file === undefined) return { state: 'none', why: 'no_receipt_file' };
    if (!isReceiptFile(file)) return unreadable('the receipt file is not in the app\'s receipts folder');
    let size;
    try { size = d.fs.statSync(file).size; } catch (e) {
      if (e && e.code === 'ENOENT') return missing(file);
      return readError(`the receipt record can't be read (${(e && e.code) || 'error'})`);
    }
    if (size > RECORD_MAX_BYTES) return unreadable(`the receipt record is larger than ${RECORD_MAX_BYTES} bytes`);
    let text;
    try { text = d.fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return missing(file);
      return readError(`the receipt record can't be read (${(e && e.code) || 'error'})`);
    }
    if (Buffer.byteLength(text, 'utf8') > RECORD_MAX_BYTES) return unreadable(`the receipt record is larger than ${RECORD_MAX_BYTES} bytes`);
    let rec;
    try { rec = JSON.parse(text); } catch { return unreadable('the receipt record is not JSON'); }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return unreadable('the receipt record is not an object');
    if (rec.v !== RECORD_VERSION) return unreadable(`the receipt record has version ${String(rec.v).slice(0, 20)}, not ${RECORD_VERSION}`);
    const keys = RECORD_KEYS[rec.state];
    if (!keys) return unreadable('the receipt record has an unknown state');
    const got = Object.keys(rec);
    if (got.length !== keys.length || !keys.every((k) => got.includes(k))) return unreadable('the receipt record has unexpected fields');
    if (typeof rec.at !== 'string' || !ISO_RE.test(rec.at) || Number.isNaN(Date.parse(rec.at))) return unreadable('the receipt record has no readable time');
    const at = rec.at;
    if (since && Date.parse(at) < Date.parse(since)) return { state: 'none', why: 'earlier_turn', at };
    if (rec.state === 'missing') return { state: 'none', why: 'no_receipt', at };
    if (rec.state === 'not_text') return unreadable('the worker\'s last message was not text', at);
    if (rec.state === 'oversize') {
      const n = Number.isInteger(rec.bytes) ? rec.bytes : 'more than the cap';
      return unreadable(`message larger than ${RECEIPT_MAX_BYTES} bytes (${n})`, at);
    }
    if (typeof rec.message !== 'string') return unreadable('the receipt record\'s message is not text', at);
    const r = parseReceiptMessage(rec.message);
    if (r.state === 'ok') return { state: 'ok', receipt: r.receipt, at };
    if (r.state === 'unreadable') return unreadable(r.reason, at);
    return { state: 'none', why: 'no_receipt', at };
  }

  return { read };
}

// The adapter's readReceipt for a store and a lane watch (S80 wires it the same way): every read
// passes the turn's start, so an earlier turn's record never counts for this one.
function receiptReader(store, watch) {
  if (!store || typeof store.read !== 'function' || !watch || typeof watch.turnStart !== 'function') throw new TypeError('receiptReader needs a receipt store and a lane watch');
  return (paneId) => store.read(paneId, watch.turnStart(paneId));
}

module.exports = { createReceiptStore, receiptReader, RECORD_MAX_BYTES };
