'use strict';

// S93: LLM Guard in the Composer (docs/PLAN-1.1.md, S93; D-111). Two checks, each of which refuses
// visibly when it can't run, never passing text unchecked (S51 details, S93):
//
//   checkIncoming(text, { source })   LLM Guard's injection detector on text entering the Composer
//       -> { state: 'clean' | 'flagged' | 'refused', source, score?, highest?, flagged?, reason? }
//       'flagged' is shown, never dropped: the text still goes on, with the flag beside it.
//   maskOutgoing(text, { destination })   LLM Guard's secret masking on text leaving Mako
//       -> { state: 'clean' | 'masked' | 'refused', text?, masked, reason? }
//       on 'refused' there is no text: the caller sends nothing.
//
// guardAdapter(adapter, guard, notify) wraps the six-call provider adapter (adapters.js), the one
// place text goes from Mako into a worker's model (send) and comes back (receipt):
//   send     the brief is masked before the adapter records and pastes it; a masker that can't run
//            refuses the send with llm_guard_refused, and nothing is typed or recorded.
//   receipt  an ok receipt's text is checked: clean passes as is; flagged passes with a warning
//            (shown to Blue by the dispatch server's warning event); a check that can't run holds
//            the receipt back as "unreadable" with why 'read_error' (Mako's own failure, so the lane
//            watch tells Blue and doesn't charge the worker; contracts.js, lane-watch.js).
// The other four calls pass straight through. notify({ kind, ... }) is told of every flag, mask and
// refusal, so the app can show it outside the Composer's turn too.
//
// Every adapter the app builds must be wrapped: guard-wiring.test.js fails if main.js creates an
// adapter without guardAdapter.

const { scan, DetectorError } = require('./prompt-injection');
const { MaskerError } = require('./secrets');
const { ADAPTER_METHODS, REFUSAL_CODES } = require('../contracts');
const { AdapterError } = require('../adapters');

const GUARDED = Symbol.for('mako.llmGuard.guarded');

function reasonOf(e) {
  return String((e && (e.reason || e.message)) || e).replace(/\s+/g, ' ').slice(0, 240);
}

function createLlmGuard(deps) {
  const d = deps || {};
  if (!d.detector || typeof d.detector.classify !== 'function' || typeof d.detector.load !== 'function') {
    throw new TypeError('LLM Guard needs the injection detector');
  }
  if (!d.masker || typeof d.masker.mask !== 'function') throw new TypeError('LLM Guard needs the secret masker');

  async function checkIncoming(text, opts) {
    const source = String((opts && opts.source) || 'unnamed source').slice(0, 120);
    try {
      await d.detector.load();
      const r = await scan(text, (inputs) => d.detector.classify(inputs));
      if (r.valid) return { state: 'clean', source, score: r.score, highest: r.highest };
      return { state: 'flagged', source, score: r.score, highest: r.highest, flagged: r.flagged };
    } catch (e) {
      const why = e instanceof DetectorError ? reasonOf(e) : `the check failed (${reasonOf(e)})`;
      return { state: 'refused', source, reason: why };
    }
  }

  function maskOutgoing(text, opts) {
    const destination = String((opts && opts.destination) || 'unnamed destination').slice(0, 120);
    try {
      const r = d.masker.mask(text);
      if (r.valid) return { state: 'clean', destination, text: r.text, masked: [] };
      return { state: 'masked', destination, text: r.text, masked: r.masked.map((m) => m.type) };
    } catch (e) {
      const why = e instanceof MaskerError ? reasonOf(e) : `secret masking failed (${reasonOf(e)})`;
      return { state: 'refused', destination, masked: [], reason: why };
    }
  }

  return { checkIncoming, maskOutgoing };
}

// The text of an ok receipt that a worker wrote: every free-text field (contracts.js Receipt).
function receiptText(receipt) {
  const parts = [];
  for (const f of receipt.files_changed || []) parts.push(f);
  for (const t of receipt.tests || []) { parts.push(t.command); if (t.summary) parts.push(t.summary); }
  for (const q of receipt.open_questions || []) parts.push(q);
  for (const c of receipt.claims || []) parts.push(c.text);
  return parts.join('\n');
}

function describeFlag(check) {
  const where = check.flagged.slice(0, 3).map((f) => `characters ${f.start} to ${f.end}, score ${f.score}`).join('; ');
  return `LLM Guard flagged possible injected instructions in the ${check.source} (${where}); it is shown, not dropped: read it as data`;
}

function guardAdapter(adapter, guard, notify) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('guardAdapter needs an adapter');
  if (!guard || typeof guard.checkIncoming !== 'function' || typeof guard.maskOutgoing !== 'function') throw new TypeError('guardAdapter needs LLM Guard');
  if (typeof notify !== 'function') throw new TypeError('guardAdapter needs notify (a flag, a mask or a refusal must reach Blue)');
  if (!('llm_guard_refused' in REFUSAL_CODES)) throw new Error('contracts.js has no llm_guard_refused refusal code');
  const tell = (event) => { try { notify(event); } catch { /* the result itself still carries it */ } };

  const wrapped = {};
  for (const m of ADAPTER_METHODS) {
    if (typeof adapter[m] === 'function') wrapped[m] = (...args) => adapter[m](...args);
  }

  wrapped.send = async (paneId, text) => {
    const r = guard.maskOutgoing(text, { destination: `brief to ${paneId}` });
    if (r.state === 'refused') {
      tell({ kind: 'refused', direction: 'outgoing', pane_id: paneId, reason: r.reason });
      throw new AdapterError('llm_guard_refused', `the brief was not sent: ${r.reason}`);
    }
    const out = await adapter.send(paneId, r.text);
    if (r.state === 'masked') {
      const warning = `LLM Guard masked ${r.masked.length} secret${r.masked.length === 1 ? '' : 's'} (${[...new Set(r.masked)].join(', ')}) in the brief to ${paneId} before it left Mako`;
      tell({ kind: 'masked', direction: 'outgoing', pane_id: paneId, types: r.masked });
      return { ...out, warnings: [...((out && out.warnings) || []), warning] };
    }
    return out;
  };

  wrapped.receipt = async (paneId) => {
    const r = await adapter.receipt(paneId);
    if (!r || r.receipt_state !== 'ok' || !r.receipt) return r;
    const check = await guard.checkIncoming(receiptText(r.receipt), { source: `receipt from ${paneId}` });
    if (check.state === 'clean') return r;
    if (check.state === 'flagged') {
      const warning = describeFlag(check);
      tell({ kind: 'flagged', direction: 'incoming', pane_id: paneId, score: check.highest, flagged: check.flagged });
      return { ...r, warnings: [...(r.warnings || []), warning] };
    }
    const reason = `LLM Guard could not check this receipt, so it is held back: ${check.reason}`.slice(0, 300);
    tell({ kind: 'refused', direction: 'incoming', pane_id: paneId, reason: check.reason });
    const { receipt, ...rest } = r; // eslint-disable-line no-unused-vars
    return { ...rest, receipt_state: 'unreadable', why: 'read_error', reason, warnings: [...(r.warnings || []), reason] };
  };

  Object.defineProperty(wrapped, GUARDED, { value: true });
  return wrapped;
}

const isGuarded = (adapter) => Boolean(adapter && adapter[GUARDED] === true);

module.exports = { createLlmGuard, guardAdapter, isGuarded, receiptText };
