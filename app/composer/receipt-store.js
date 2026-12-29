'use strict';

// S78: the app's side of a worker's receipt (docs/COMPOSER-V1.md "V4a", "V4b").
//
// receipt-hook.js writes one record per worker pane when its turn ends (the Stop hook's
// last_assistant_message, size-capped). This reads that record and checks the receipt's fixed
// fields with contracts.parseReceiptMessage() before Mako sees anything. The adapter's `receipt`
// call (adapters.js) uses it as its readReceipt dependency.
//
// Every answer is one of the contract's three states, and every problem is named:
//   ok          a receipt that fits its schema; certainty labels exactly as the worker gave them
//               (V4b), except `brain`: "fallback" when the hook noted that reading the brief failed in
//               this pane's run, whatever the worker wrote (V14 item 2)
//   unreadable  with the reason: the record or the receipt didn't fit, was too large, wasn't text,
//               or the file couldn't be read (never read as "no receipt"; that last one, Mako's own
//               read error, also carries why: 'read_error')
//   none        no receipt this turn: no record at all, a record from an earlier turn, or a final
//               message with no receipt block. `why` says which, so the watch can tell "no receipt"
//               from "receipt not received" (the hook never wrote). Also no_receipts_folder (the hook
//               couldn't write), no_receipt_file (the pane has none) and no_turn (no `since`).
//
// deps:
//   fs              node's fs (readFileSync, statSync)
//   fileFor(pane)   the pane's record file (an absolute path receipt-hook.isReceiptFile accepts), or
//                   null when the pane has none (not a worker the app started)

const { sliceWhole } = require('../slice-whole');
const path = require('path');
const { parseReceiptMessage, RECEIPT_MAX_BYTES } = require('./contracts');
const { isReceiptFile, brainFileFor, RECORD_VERSION, RECEIPT_MAX_BYTES: HOOK_MAX } = require('./receipt-hook');

if (HOOK_MAX !== RECEIPT_MAX_BYTES) throw new Error('receipt-hook.js and contracts.js disagree on the receipt size cap');

// A record holds at most a 16 KiB message, which JSON escaping can grow up to six times (\u00XX),
// plus its few fixed fields. Anything bigger is not a record the hook wrote.
const RECORD_MAX_BYTES = RECEIPT_MAX_BYTES * 6 + 1024;
const RECORD_KEYS = { text: ['v', 'at', 'state', 'message'], missing: ['v', 'at', 'state'], not_text: ['v', 'at', 'state'], oversize: ['v', 'at', 'state', 'bytes'] };
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const unreadable = (reason, at) => ({ state: 'unreadable', reason: sliceWhole(String(reason), 300), ...(at ? { at } : {}) });
// Mako itself couldn't read the file (a busy or locked file, often antivirus on Windows): why says
// so, and the lane watch doesn't charge it to the worker (lane-watch.js).
const readError = (reason) => ({ ...unreadable(reason), why: 'read_error' });

function createReceiptStore(deps) {
  const d = deps || {};
  if (!d.fs || typeof d.fs.readFileSync !== 'function' || typeof d.fs.statSync !== 'function') throw new TypeError('receipt store needs fs');
  if (typeof d.fileFor !== 'function') throw new TypeError('receipt store needs fileFor');

  // No record: the hook never wrote. When the receipts folder itself is missing, the hook couldn't
  // have written: why 'no_receipts_folder' names that, and the watch tells Blue it is Mako's wiring
  // fault, not the worker's. (A 'none' answer carries no reason in the contract, so `why` does.)
  function notReceived(file) {
    try { d.fs.statSync(path.dirname(file)); } catch (e) {
      if (e && e.code === 'ENOENT') return { state: 'none', why: 'no_receipts_folder' };
      // Mako can't look at its own folder: a read error, never charged to the worker.
      return readError(`the receipts folder can't be read (${(e && e.code) || 'error'})`);
    }
    return { state: 'none', why: 'not_received' };
  }

  // V14 item 2: did reading the brief fail in this pane's run? The hook writes its note only then, and
  // the app removes an old one when it starts the pane (main.js laneReceiptPart), so the note being
  // there is the answer; its content isn't read. It counts for every receipt of the run, since the
  // brief is read once, at the start. A folder Mako can't look at counts as a failure, not as none.
  function brainFailed(file) {
    try { d.fs.statSync(brainFileFor(file)); return true; } catch (e) { return !(e && e.code === 'ENOENT'); }
  }

  // read(paneId, since) -> { state, receipt?, reason?, at?, why? }
  //   since: the ISO time this turn's brief went in; a record written before it is an earlier
  //   turn's and doesn't count. Without one there is no turn to check: none, why 'no_turn'.
  function read(paneId, since) {
    if (typeof since !== 'string' || Number.isNaN(Date.parse(since))) return { state: 'none', why: 'no_turn' };
    let file;
    try { file = d.fileFor(paneId); } catch (e) { return readError(`the receipt file for ${paneId} can't be named (${e && e.message ? e.message : e})`); }
    if (file === null || file === undefined) return { state: 'none', why: 'no_receipt_file' };
    if (!isReceiptFile(file)) return unreadable('the receipt file is not in the app\'s receipts folder');
    let size;
    try { size = d.fs.statSync(file).size; } catch (e) {
      if (e && e.code === 'ENOENT') return notReceived(file);
      return readError(`the receipt record can't be read (${(e && e.code) || 'error'})`);
    }
    if (size > RECORD_MAX_BYTES) return unreadable(`the receipt record is larger than ${RECORD_MAX_BYTES} bytes`);
    let text;
    try { text = d.fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return notReceived(file);
      return readError(`the receipt record can't be read (${(e && e.code) || 'error'})`);
    }
    if (Buffer.byteLength(text, 'utf8') > RECORD_MAX_BYTES) return unreadable(`the receipt record is larger than ${RECORD_MAX_BYTES} bytes`);
    let rec;
    try { rec = JSON.parse(text); } catch { return unreadable('the receipt record is not JSON'); }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return unreadable('the receipt record is not an object');
    if (rec.v !== RECORD_VERSION) return unreadable(`the receipt record has version ${sliceWhole(String(rec.v), 20)}, not ${RECORD_VERSION}`);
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
    if (r.state === 'ok') return { state: 'ok', receipt: brainFailed(file) ? { ...r.receipt, brain: 'fallback' } : r.receipt, at };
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
