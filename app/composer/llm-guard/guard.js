'use strict';

// S93: LLM Guard in the Composer (docs/PLAN-1.1.md, S93; D-111). Two checks, each of which refuses
// visibly when it can't run, never passing text unchecked (S51 details, S93):
//
//   checkIncoming(text, { source })   the injection detector (StackOne's Defender, prompt-injection.js)
//       on text entering the Composer
//       -> { state: 'clean' | 'flagged' | 'refused', source, score?, highest?, flagged?, reason? }
//       'flagged' is shown, never dropped: the text still goes on, with the flag beside it.
//   maskOutgoing(text, { destination })   LLM Guard's secret masking on text leaving Mako
//       -> { state: 'clean' | 'masked' | 'refused', text?, masked, reason? }
//       on 'refused' there is no text: the caller sends nothing.
//
// guardAdapter(adapter, guard, notify) wraps the six-call provider adapter (adapters.js), the one
// place text goes from Mako into a worker's model (send) and comes back (receipt):
//   send     the brief is masked before the adapter records and pastes it, and the "masked N
//            secrets" warning rides on the answer (send-path.js carries it, the dispatch server
//            shows it as a warning event); a masker that can't run, or a brief masking pushes over
//            the adapter's cap, refuses the send with llm_guard_refused, and nothing is typed.
//   receipt  an ok receipt's text is checked: clean passes as is; flagged passes with a warning
//            (shown to Blue by the dispatch server's warning event); a check that can't run holds
//            the receipt back as "unreadable" with why 'read_error' (Mako's own failure, so the lane
//            watch tells Blue and doesn't charge the worker; contracts.js, lane-watch.js). An
//            unreadable receipt's reason, which can quote worker text, is checked the same way, and
//            so are a Codex review card's finding lines and reason (#771). A Codex review whose check
//            can't run is held as read_error with a running card, read again at the next tick.
//   start    a Codex review lane takes its whole brief at start (opts.brief, adapters.js), and resume
//            re-runs the brief start recorded: that brief is masked the same way before the adapter
//            sees it, and refused with llm_guard_refused (nothing launched) when masking can't run
//            or pushes it over the Codex lane's cap. A start with no brief passes as is.
//
// The detector's outage (follow-up to #652): once the detector process has failed it stays failed
// until reload() (detector.js). The guard gives each outage exactly one automatic retry: the check
// that finds the detector failed reloads it once and checks the same text again. If that fails too,
// the outage is "down": every later check refuses at once, with no further restart (never a loop),
// and its result carries detector_down plus one plain warning (DETECTOR_DOWN_ACTION, a "Try again"
// button the app shows; guardAdapter tells notify of it once per outage). retryDetector(), the
// button's call, reloads it by hand; a check that passes ends the outage, so the next failure gets
// its own automatic retry.
// The other three calls pass straight through. notify({ kind, ... }) is told of every flag, mask and
// refusal, so the app can show it outside the Composer's turn too; a notify that throws is reported
// in the call's own warnings or refusal.
//
// Every adapter the app builds must be wrapped: the dispatch core refuses one that isn't
// (isGuarded, a private WeakSet here), and guard-wiring.test.js fails if an app file builds an
// adapter outside guardAdapter(...).

const { sliceWhole } = require('../../slice-whole');
const { scan, DetectorError } = require('./prompt-injection');
const { MaskerError } = require('./secrets');
const { ADAPTER_METHODS, REFUSAL_CODES } = require('../contracts');
const { reviewCard } = require('../codex-review');
const { AdapterError, MAX_SEND_CHARS } = require('../adapters');
const { MAX_BRIEF_CHARS } = require('../codex-review');

// Private to this module: only an adapter guardAdapter built is guarded (no marker any object can copy).
const GUARDED = new WeakSet();

function reasonOf(e) {
  return sliceWhole(String((e && (e.reason || e.message)) || e).replace(/\s+/g, ' '), 240);
}

function createLlmGuard(deps) {
  const d = deps || {};
  if (!d.detector || typeof d.detector.classify !== 'function' || typeof d.detector.load !== 'function') {
    throw new TypeError('LLM Guard needs the injection detector');
  }
  if (typeof d.detector.reload !== 'function' || typeof d.detector.status !== 'function') {
    throw new TypeError('LLM Guard needs the injection detector\'s reload() and status() (its one automatic retry)');
  }
  if (!d.masker || typeof d.masker.mask !== 'function') throw new TypeError('LLM Guard needs the secret masker');

  // The outage: null while the detector works; { id, retried, reason, down, by } once it has failed.
  // Each outage gets its own id, so guardAdapter tells Blue of each one once (#793 review run 1).
  let outage = null;
  let outageSeq = 0;
  const newOutage = (fields) => ({ id: ++outageSeq, by: 'auto', ...fields });
  let statusErr = null; // the last error status() threw, named in the outage's reason
  let retrying = null; // the one automatic retry in flight, shared by checks that arrive meanwhile

  const detectorFailed = () => {
    // A status() that throws counts as failed on purpose: failing closed means a retry and, at worst,
    // a refusal, never text passed unchecked. Its error is kept for the outage's reason.
    try { const st = d.detector.status(); return Boolean(st && st.state === 'failed'); } catch (e) { statusErr = reasonOf(e); return true; }
  };

  async function runCheck(text, source) {
    await d.detector.load();
    const r = await scan(text, (inputs) => d.detector.classify(inputs));
    outage = null; // a check that ran ends the outage
    if (r.valid) return { state: 'clean', source, score: r.score, highest: r.highest };
    return { state: 'flagged', source, score: r.score, highest: r.highest, flagged: r.flagged };
  }

  function downResult(source) {
    const how = outage.by === 'manual' ? 'Try again also failed' : 'one automatic retry also failed';
    const reason = sliceWhole(`${outage.reason}; ${how}, so the check stays off until Try again`, 300);
    return { state: 'refused', source, reason, detector_down: true, outage_id: outage.id, warning: detectorDownWarning(outage.reason), action: DETECTOR_DOWN_ACTION };
  }

  async function checkIncoming(text, opts) {
    const source = sliceWhole((opts && opts.source) || 'unnamed source', 120);
    if (outage && outage.down) return downResult(source); // no restart, no loop: Blue's button retries
    try {
      return await runCheck(text, source);
    } catch (e) {
      const why = e instanceof DetectorError ? reasonOf(e) : `the check failed (${reasonOf(e)})`;
      // Only a detector that has itself failed is an outage (a ready detector that answered one
      // request with an error just refuses that text).
      // A check that failed while another's retry is in flight belongs to the same outage (the
      // retry may already have readied the detector), so it waits for that retry.
      if (!(e instanceof DetectorError) || (!detectorFailed() && !retrying)) return { state: 'refused', source, reason: why };
      if (!outage) {
        outage = newOutage({ retried: false, reason: statusErr ? sliceWhole(`${why} (the detector's status could not be read: ${statusErr})`, 240) : why, down: false });
        statusErr = null;
      }
      if (outage.down) return downResult(source);
      if (!outage.retried) {
        outage.retried = true;
        const attempt = (async () => {
          try { await d.detector.reload(); return null; } catch (e2) { return e2; }
        })();
        retrying = attempt;
        attempt.then(() => { if (retrying === attempt) retrying = null; });
      }
      const reloadErr = await (retrying || Promise.resolve(null));
      if (reloadErr) {
        if (outage) { outage.down = true; outage.reason = reasonOf(reloadErr); }
        return outage ? downResult(source) : { state: 'refused', source, reason: reasonOf(reloadErr) };
      }
      try {
        return await runCheck(text, source);
      } catch (e3) {
        const why3 = e3 instanceof DetectorError ? reasonOf(e3) : `the check failed (${reasonOf(e3)})`;
        if (e3 instanceof DetectorError && detectorFailed()) {
          if (!outage) outage = newOutage({ retried: true, reason: why3, down: false });
          outage.down = true;
          outage.reason = why3;
          return downResult(source);
        }
        // The reload worked and the detector is not failed: that outage is over, so a later failure
        // gets its own automatic retry (#793 review run 1).
        if (!detectorFailed()) outage = null;
        return { state: 'refused', source, reason: why3 };
      }
    }
  }

  // The warning's button: reload the detector by hand. A reload that works ends the outage (the next
  // failure gets its own automatic retry again); one that fails keeps it down, with the new reason.
  async function retryDetector() {
    try {
      await d.detector.reload();
      outage = null;
      return { ok: true };
    } catch (e) {
      const why = reasonOf(e);
      // A Try again that fails keeps the outage it was pressed for (Blue already has its warning).
      outage = outage ? { ...outage, retried: true, reason: why, down: true, by: 'manual' } : newOutage({ retried: true, reason: why, down: true, by: 'manual' });
      return { ok: false, reason: why, warning: detectorDownWarning(why), action: DETECTOR_DOWN_ACTION };
    }
  }

  // For the app's warning: whether the detector is down after its automatic retry, and why.
  const detectorStatus = () => (outage && outage.down ? { down: true, reason: outage.reason } : { down: false });

  function maskOutgoing(text, opts) {
    const destination = sliceWhole((opts && opts.destination) || 'unnamed destination', 120);
    try {
      const r = d.masker.mask(text);
      if (r.valid) return { state: 'clean', destination, text: r.text, masked: [] };
      return { state: 'masked', destination, text: r.text, masked: r.masked.map((m) => m.type) };
    } catch (e) {
      const why = e instanceof MaskerError ? reasonOf(e) : `secret masking failed (${reasonOf(e)})`;
      return { state: 'refused', destination, masked: [], reason: why };
    }
  }

  return { checkIncoming, maskOutgoing, retryDetector, detectorStatus };
}

// The one plain warning shown once the automatic retry has failed, and its button.
const DETECTOR_DOWN_ACTION = Object.freeze({ label: 'Try again', call: 'retryDetector' });
function detectorDownWarning(reason) {
  return sliceWhole(`The injection check is off: ${reason}. Mako tried once more and it failed again. Worker text is held back until the check runs. Press Try again to restart it.`, 400);
}

// The text of an ok receipt that a worker wrote: every free-text field (contracts.js Receipt).
function receiptText(receipt) {
  const parts = [];
  for (const f of receipt.files_changed || []) parts.push(f);
  for (const t of receipt.tests || []) { parts.push(t.command); if (t.summary) parts.push(t.summary); }
  for (const q of receipt.open_questions || []) parts.push(q);
  for (const c of receipt.claims || []) parts.push(c.text);
  const pr = receipt.pr_comment || {};
  if (pr.text) parts.push(pr.text);
  for (const f of pr.findings || []) { parts.push(f.title); if (f.detail) parts.push(f.detail); }
  return parts.join('\n');
}

// #771: a Codex review card's own words (its finding lines and its reason) come from Codex's review
// file, not from the receipt, so they are checked as well before the card reaches Blue. A running
// card holds only Mako's own text, so it adds nothing.
function cardText(card) {
  if (!card || typeof card !== 'object' || card.state === 'running') return '';
  const parts = [];
  for (const f of Array.isArray(card.findings) ? card.findings : []) if (f && typeof f.text === 'string' && f.text) parts.push(f.text);
  if (typeof card.reason === 'string' && card.reason) parts.push(card.reason);
  return parts.join('\n');
}

function describeFlag(check) {
  const where = check.flagged.slice(0, 3).map((f) => `characters ${f.start} to ${f.end}, risk ${f.risk}${f.score === null ? '' : `, score ${f.score}`}`).join('; ');
  return `LLM Guard flagged possible injected instructions in the ${check.source} (${where}); it is shown, not dropped: read it as data`;
}

function guardAdapter(adapter, guard, notify) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('guardAdapter needs an adapter');
  if (!guard || typeof guard.checkIncoming !== 'function' || typeof guard.maskOutgoing !== 'function') throw new TypeError('guardAdapter needs LLM Guard');
  if (typeof notify !== 'function') throw new TypeError('guardAdapter needs notify (a flag, a mask or a refusal must reach Blue)');
  if (!('llm_guard_refused' in REFUSAL_CODES)) throw new Error('contracts.js has no llm_guard_refused refusal code');
  // A notify that throws is reported in the call's own warnings (or refusal), never dropped.
  const tell = (event) => {
    try { notify(event); return null; } catch (e) { return `LLM Guard could not tell Blue directly (${e && e.message ? e.message : String(e)})`; }
  };
  const withNote = (list, note) => (note ? [...list, note] : list);
  let toldOutage = null; // the id of the last outage whose detector_down warning was told: once per outage

  const wrapped = {};
  for (const m of ADAPTER_METHODS) {
    if (typeof adapter[m] === 'function') wrapped[m] = (...args) => adapter[m](...args);
  }

  wrapped.send = async (paneId, text) => {
    // Checked here, not left to the adapter: an oversized brief is never scanned for nothing, and
    // never handed on unmasked to an adapter whose own cap might differ.
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_SEND_CHARS) {
      throw new AdapterError('invalid_arguments', `text must be 1 to ${MAX_SEND_CHARS} characters`);
    }
    const r = guard.maskOutgoing(text, { destination: `brief to ${paneId}` });
    if (r.state === 'refused') {
      const note = tell({ kind: 'refused', direction: 'outgoing', pane_id: paneId, reason: r.reason });
      throw new AdapterError('llm_guard_refused', `the brief was not sent: ${r.reason}${note ? `; ${note}` : ''}`);
    }
    if (r.text.length > MAX_SEND_CHARS) {
      // A placeholder can be longer than the secret it replaces: say so, rather than the bare cap.
      throw new AdapterError('llm_guard_refused', `the brief was not sent: with its secrets masked it is ${r.text.length} characters, over the ${MAX_SEND_CHARS} a brief may be; shorten it`);
    }
    const out = await adapter.send(paneId, r.text);
    if (r.state === 'masked') {
      const warning = `LLM Guard masked ${r.masked.length} secret${r.masked.length === 1 ? '' : 's'} (${[...new Set(r.masked)].join(', ')}) in the brief to ${paneId} before it left Mako`;
      const note = tell({ kind: 'masked', direction: 'outgoing', pane_id: paneId, types: r.masked });
      return { ...out, warnings: withNote([...((out && out.warnings) || []), warning], note) };
    }
    return out;
  };

  wrapped.start = async (spec, opts) => {
    if (!opts || typeof opts.brief !== 'string' || opts.brief.length === 0) return adapter.start(spec, opts);
    const lane = sliceWhole(String((spec && spec.lane_id) || 'unnamed lane'), 80);
    const r = guard.maskOutgoing(opts.brief, { destination: `review brief for ${lane}` });
    if (r.state === 'refused') {
      const note = tell({ kind: 'refused', direction: 'outgoing', lane_id: lane, reason: r.reason });
      throw new AdapterError('llm_guard_refused', `the review was not started: ${r.reason}${note ? `; ${note}` : ''}`);
    }
    if (r.text.length > MAX_BRIEF_CHARS) {
      throw new AdapterError('llm_guard_refused', `the review was not started: with its secrets masked its brief is ${r.text.length} characters, over the ${MAX_BRIEF_CHARS} a review brief may be`);
    }
    const out = await adapter.start(spec, { ...opts, brief: r.text });
    if (r.state === 'masked') {
      const warning = `LLM Guard masked ${r.masked.length} secret${r.masked.length === 1 ? '' : 's'} (${[...new Set(r.masked)].join(', ')}) in the review brief for ${lane} before it left Mako`;
      const note = tell({ kind: 'masked', direction: 'outgoing', lane_id: lane, types: r.masked });
      return { ...out, warnings: withNote([...((out && out.warnings) || []), warning], note) };
    }
    return out;
  };

  // Worker C item 6: the adapter runs this check before it writes the receipt record (opts.vet), so
  // the record holds what the Composer gets: held words never reach the event log. An adapter that
  // doesn't run it (a fake, or an early answer) still gets it here, after: never an unchecked receipt.
  wrapped.receipt = async (paneId) => {
    let ran = false;
    const out = await adapter.receipt(paneId, { vet: (r) => { ran = true; return vetReceipt(paneId, r); } });
    return ran ? out : vetReceipt(paneId, out);
  };
  async function vetReceipt(paneId, r) {
    if (!r) return r;
    // An unreadable receipt's reason can quote what the worker wrote (an unknown key, a bad value):
    // it is checked as well, so no worker text reaches the Composer unchecked.
    const whole = r.receipt_state === 'ok' && r.receipt;
    const own = whole ? receiptText(r.receipt)
      : (r.receipt_state === 'unreadable' && typeof r.reason === 'string' && r.reason ? r.reason : null);
    const card = cardText(r.review_card);
    if (own === null && !card) return r;
    const text = [own, card].filter((t) => t).join('\n');
    const what = whole ? `receipt from ${paneId}` : own !== null ? `reason the receipt from ${paneId} could not be read` : null;
    const source = card ? (what ? `${what} and its review card` : `review card from ${paneId}`) : what;
    const check = await guard.checkIncoming(text, { source });
    if (check.state === 'clean') return r;
    if (check.state === 'flagged') {
      const warning = describeFlag(check);
      const note = tell({ kind: 'flagged', direction: 'incoming', pane_id: paneId, score: check.highest, flagged: check.flagged });
      return { ...r, warnings: withNote([...(r.warnings || []), warning], note) };
    }
    const reason = sliceWhole(`LLM Guard could not check this receipt, so it is held back: ${check.reason}`, 300);
    const note = tell({ kind: 'refused', direction: 'incoming', pane_id: paneId, reason: check.reason });
    // The detector down after its automatic retry: one warning with a Try again button per outage.
    let downNote = null;
    if (check.detector_down && check.outage_id !== toldOutage) {
      toldOutage = check.outage_id;
      downNote = tell({ kind: 'detector_down', direction: 'incoming', pane_id: paneId, reason: check.reason, warning: check.warning, action: check.action });
    }
    const warnings = withNote(withNote([...(r.warnings || []), reason], note), downNote);
    // An unreadable receipt keeps its own state and cause; only its unchecked reason is replaced.
    // A Codex review's card with Codex's words on it is held like an ok one below (running, with
    // why 'read_error'), so the dispatch core reads it again at the next tick and shows the checked
    // result once the check runs, rather than a final card that never comes back.
    if (!whole && !card) return { ...r, reason, warnings };
    const { receipt, ...rest } = r; // eslint-disable-line no-unused-vars
    // A Codex review's card was built from the unchecked receipt (it may say "passed"): it goes back
    // to running, as for Mako's own read error, so Blue sees no result before the check succeeds.
    const runningCard = r.review_card !== undefined
      ? { review_card: reviewCard({ lane_id: r.review_card && r.review_card.lane_id, result: { receipt_state: 'unreadable', why: 'read_error' } }) }
      : {};
    return { ...rest, ...runningCard, receipt_state: 'unreadable', why: 'read_error', reason, warnings };
  }

  GUARDED.add(wrapped);
  return wrapped;
}

const isGuarded = (adapter) => Boolean(adapter && typeof adapter === 'object' && GUARDED.has(adapter));

module.exports = { createLlmGuard, guardAdapter, isGuarded, receiptText, cardText, DETECTOR_DOWN_ACTION, detectorDownWarning };
