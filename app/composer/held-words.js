'use strict';

// S97: worker words held back from the Composer (docs/PLAN-1.1.md, "S97 details"; D-161; record:
// docs/decisions/OSS-injection-defense.md, "S97").
//
// Two parts:
//
// 1. FIDES's hide-by-default, a FORK of a named part (D-126). Ported from microsoft/agent-framework
//    (MIT, Copyright (c) Microsoft Corporation; text in LICENSES/MIT-agent-framework.txt),
//    python/packages/core/agent_framework/security.py at e48a96ed0026881e20c1cace1cf514922aca7390:
//    LabelTrackingFunctionMiddleware's auto_hide_untrusted (on by default), hide_threshold,
//    _should_hide and _hide_item, with get_variable_metadata and list_variables. The tests for that
//    part are TestAutomaticHiding in python/packages/core/tests/test_security.py at the same commit,
//    ported in held-words.test.js. It stores through S92's port (trust-labels.js
//    ContentVariableStore and VariableReferenceContent).
//    What Mako changed, on purpose:
//      - _should_hide's third condition is dropped: upstream stops hiding once the conversation is
//        already untrusted ("no point hiding if context is already tainted"). Mako hides a worker's
//        words whatever the context's tag, so one stray untrusted read can't open the door to the
//        rest.
//      - its fourth condition (the inspect_variable tool exposes content) has no Mako counterpart:
//        the Composer has no tool that opens a held value. Only Blue opens one, on the card
//        (openHeld, an app-only method).
//      - the placeholder carries no description: upstream's "Result from <function>" is harmless,
//        but Mako's sources are not functions, and S92 already drops free-text descriptions.
//      - the metadata's timestamp comes from the caller's clock (the dispatch core's), not the
//        wall clock, so the tests are deterministic.
//
// 2. OpenAPPA's fixed-answers rule (archestra-ai/OpenAPPA, MIT, appa-engine/src/shape.rs at
//    ae368d0933119a0f4fa7eb0ddf77f64d89050dd3), a named reference with no verdict (D-126): taken as
//    a listed part under FIDES and written as Mako's own JavaScript. What crosses from a worker to
//    the Composer is a fact of a declared shape: a boolean, a whole number within set limits, or a
//    choice from a closed list. Free text is refused, never passed on. No OpenAPPA code is taken.
//
// Failure paths ("S51 details", S97): facts that don't fit their shape are "facts unreadable
// (reason)" (FactsError), and words the store can't write are "words not stored (reason)"
// (HeldWordsError); the dispatch core holds the lane for Blue on either, and never passes the
// words on.

const labels = require('./trust-labels');
const { sliceWhole } = require('../slice-whole');

// The sources a worker's words come from (PLAN-1.1.md S97's Tests cell).
const WORD_SOURCES = Object.freeze(['receipt', 'receipt_reason', 'pane_message', 'ask', 'codex_finding', 'vault_note', 'status_reason']);

class FactsError extends Error {
  constructor(reason) {
    super(sliceWhole(`facts unreadable (${reason})`, 300));
    this.name = 'FactsError';
    this.code = 'facts_unreadable';
  }
}
class HeldWordsError extends Error {
  constructor(reason) {
    super(sliceWhole(`words not stored (${reason})`, 300));
    this.name = 'HeldWordsError';
    this.code = 'words_not_stored';
  }
}

// ---------------------------------------------------------------------------------------------
// Part 1: FIDES's hide-by-default

// _should_hide. Upstream: auto_hide_untrusted and integrity == hide_threshold and the context is
// still trusted and the tool is not inspect_variable. Mako: the first two only (see above).
function shouldHide(label, opts) {
  const o = opts || {};
  const autoHide = o.autoHideUntrusted === undefined ? true : o.autoHideUntrusted === true;
  const threshold = o.hideThreshold === undefined ? labels.IntegrityLabel.UNTRUSTED : o.hideThreshold;
  if (!(label instanceof labels.ContentLabel)) return true; // a value with no readable tag is hidden (fail closed)
  return autoHide && label.integrity === threshold;
}

// The held-words store: S92's variable store plus upstream's variable metadata.
function createHeldStore(opts) {
  const o = opts || {};
  const store = o.store || new labels.ContentVariableStore(o.randomBytes ? { randomBytes: o.randomBytes } : undefined);
  if (!(store instanceof labels.ContentVariableStore)) throw new TypeError('a held store needs a ContentVariableStore');
  const now = typeof o.now === 'function' ? o.now : () => new Date();
  const metadata = new Map(); // var_id -> { source, original_type, timestamp }

  // _hide_item: store the content, record its metadata, return the reference that goes into the
  // Composer's context instead. A store that fails on write is HeldWordsError, never a silent drop.
  function hideItem(content, label, source) {
    if (!WORD_SOURCES.includes(source)) throw new TypeError(`unknown word source ${sliceWhole(String(source), 40)}`);
    let id;
    try {
      id = store.store(content, label);
    } catch (e) {
      throw new HeldWordsError(e && e.message ? e.message : String(e));
    }
    if (typeof id !== 'string' || !labels.VAR_ID_RE.test(id) || !store.exists(id)) throw new HeldWordsError('the store gave no usable reference');
    metadata.set(id, { source, original_type: typeof content === 'string' ? 'text' : 'json', timestamp: now().toISOString() });
    return new labels.VariableReferenceContent(id, label);
  }

  return {
    store,
    // FIDES's switchable form, kept for the ported upstream tests. Never the Composer's path: the
    // dispatch core and S80's wiring use hold(), which has no switch.
    // Hides a worker's words when shouldHide says so (always, for an untrusted tag). Returns
    // { hidden: true, ref } or { hidden: false, content }.
    hide(source, content, opts2) {
      const label = (opts2 && opts2.label) || labels.untrusted({ source });
      if (!shouldHide(label, opts2)) return { hidden: false, content };
      return { hidden: true, ref: hideItem(content, label, source) };
    },
    // Hides always (the Composer's path: there is no switch to turn it off).
    hold(source, content) {
      return hideItem(content, labels.untrusted({ source }), source);
    },
    // get_variable_metadata: null when the value isn't in the store.
    metadataOf(varId) {
      if (!store.exists(varId)) return null;
      const m = metadata.get(varId);
      return m ? { ...m } : null;
    },
    listVariables: () => store.listVariables(),
    // Blue's card only: the held words and where they came from. A reference the store can't find
    // refuses with a named reason (FIDES's retrieve error, code unknown_variable).
    open(varId) {
      const [content, label] = store.retrieve(varId);
      return { content, source: (metadata.get(varId) || {}).source || label.metadata.source || 'unknown', label: label.toDict() };
    },
  };
}

// The text that goes into the Composer's context for a held value: the reference only, with its
// source, never a word of the value.
function heldPlaceholder(ref, source) {
  return { ...ref.toDict(), source };
}

// ---------------------------------------------------------------------------------------------
// Part 2: fixed facts (OpenAPPA's rule, Mako's own code)

// A shape is { field: spec }. A spec is { type: 'boolean' }, { type: 'int', min, max } or
// { type: 'choice', of: [...] }. Every field is required: a missing one is unreadable, never a
// default.
// Issue #723: fields are matched as own properties only, so a name the object prototype gives every
// object (toString, constructor, __proto__) is neither a declared fact nor a present one; and an
// undeclared field's name, which the worker chose, never goes into the refusal.
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function checkFacts(shape, facts) {
  if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) throw new FactsError('facts are not an object');
  const undeclared = Object.keys(facts).filter((k) => !own(shape, k)).length;
  if (undeclared) throw new FactsError(`${undeclared} field${undeclared === 1 ? ' is' : 's are'} not a declared fact`);
  const out = {};
  for (const [k, spec] of Object.entries(shape)) {
    if (!own(facts, k)) throw new FactsError(`field ${k} is missing`);
    const v = facts[k];
    if (spec.type === 'boolean') {
      if (typeof v !== 'boolean') throw new FactsError(`field ${k} is not yes or no`);
    } else if (spec.type === 'int') {
      if (!Number.isInteger(v)) throw new FactsError(`field ${k} is not a whole number`);
      if (v < spec.min || v > spec.max) throw new FactsError(`field ${k} is outside ${spec.min} to ${spec.max}`);
    } else if (spec.type === 'choice') {
      if (typeof v !== 'string' || !spec.of.includes(v)) throw new FactsError(`field ${k} is not one of its choices`);
    } else {
      throw new FactsError(`field ${k} has no shape`); // a Mako bug, refused like a bad value
    }
    out[k] = v;
  }
  return Object.freeze(out);
}

const int = (max) => Object.freeze({ type: 'int', min: 0, max });
const choice = (...of) => Object.freeze({ type: 'choice', of: Object.freeze(of) });
const bool = Object.freeze({ type: 'boolean' });

// What a worker read at its start (docs/COMPOSER-V1.md V14 item 2); contracts.js's Receipt uses it too.
const BRAIN_READS = Object.freeze(['slim', 'fallback']);

// The facts a receipt gives the Composer (docs/COMPOSER-CONTRACTS.md "Receipts": the limits are the
// Receipt schema's own, contracts.js).
const RECEIPT_FACTS = Object.freeze({
  receipt_state: choice('ok', 'unreadable', 'none'),
  outcome: choice('done', 'failed', 'no_receipt'),
  files_changed: int(200),
  tests_pass: int(50),
  tests_fail: int(50),
  tests_not_run: int(50),
  open_questions: int(50),
  claims: int(50),
  claim_check: choice('match', 'mismatch', 'not_checked', 'not_wired'),
  claim_mismatches: int(400),
  brain: choice(...BRAIN_READS, 'not_said'),
});
// A worker's "ask" (V2b): only that it asked and how many answer buttons it gave.
const ASK_FACTS = Object.freeze({ asked: bool, options: int(4) });
// A Codex review's findings (S83): the card's state (a review with findings Mako can't read is
// "failed", never "passed"), how many it lists by severity, and how many more it didn't list.
const CODEX_FINDING_FACTS = Object.freeze({ review: choice('running', 'passed', 'failed'), critical: int(50), high: int(50), medium: int(50), low: int(50), more: int(100000) });
// The pane's last message and a vault note the Composer reads: only that there is one and its size
// band, never a word of it.
const TEXT_FACTS = Object.freeze({ present: bool, size: choice('empty', 'short', 'long', 'over_cap') });

function sizeBand(text, cap) {
  if (typeof text !== 'string' || text.length === 0) return 'empty';
  if (Buffer.byteLength(text, 'utf8') > cap) return 'over_cap';
  return text.length <= 2000 ? 'short' : 'long';
}

// A read_receipt answer (the adapter's, checked against contracts.js) to its facts.
function receiptFacts(r) {
  if (!r || typeof r !== 'object') throw new FactsError('no receipt answer');
  const state = r.receipt_state;
  const rc = state === 'ok' ? r.receipt : null;
  if (state === 'ok' && (!rc || typeof rc !== 'object')) throw new FactsError('an "ok" receipt with no receipt');
  const count = (arr, field) => {
    if (!Array.isArray(arr)) throw new FactsError(`field ${field} is not a list`);
    return arr.length;
  };
  const tests = rc ? rc.tests : [];
  if (rc && !Array.isArray(tests)) throw new FactsError('field tests is not a list');
  const cc = r.claim_check;
  const facts = {
    receipt_state: state,
    outcome: rc ? rc.outcome : 'no_receipt',
    files_changed: rc ? count(rc.files_changed, 'files_changed') : 0,
    tests_pass: tests.filter((t) => t && t.result === 'pass').length,
    tests_fail: tests.filter((t) => t && t.result === 'fail').length,
    tests_not_run: tests.filter((t) => t && t.result === 'not_run').length,
    open_questions: rc ? count(rc.open_questions, 'open_questions') : 0,
    claims: rc ? count(rc.claims, 'claims') : 0,
    claim_check: cc ? cc.state : 'not_wired',
    claim_mismatches: cc ? count(cc.mismatches, 'claim_check.mismatches') : 0,
    brain: rc && rc.brain !== undefined ? rc.brain : 'not_said',
  };
  if (rc && facts.tests_pass + facts.tests_fail + facts.tests_not_run !== tests.length) throw new FactsError('a test result is not pass, fail or not run');
  return checkFacts(RECEIPT_FACTS, facts);
}

function askFacts(input) {
  if (!input || typeof input !== 'object') throw new FactsError('no ask');
  return checkFacts(ASK_FACTS, { asked: typeof input.question === 'string' && input.question.length > 0, options: Array.isArray(input.options) ? input.options.length : 0 });
}

// From the review's card (codex-review.js reviewCard): its state, and counts from its findings list,
// so the counts and the state always agree. A running card has no counts yet (all 0).
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
function codexFindingFacts(card) {
  if (!card || typeof card !== 'object') throw new FactsError('the review has no card');
  const out = { review: card.state, critical: 0, high: 0, medium: 0, low: 0, more: 0 };
  if (card.state !== 'running') {
    if (!Array.isArray(card.findings)) throw new FactsError('the review card has no findings list');
    for (const f of card.findings) {
      const sev = f && typeof f.severity === 'string' ? f.severity.toLowerCase() : null;
      if (!SEVERITIES.includes(sev)) throw new FactsError('a finding has no known severity');
      out[sev] += 1;
    }
    out.more = card.more;
  }
  return checkFacts(CODEX_FINDING_FACTS, out);
}

function textFacts(text, cap) {
  return checkFacts(TEXT_FACTS, { present: typeof text === 'string' && text.length > 0, size: sizeBand(text, cap) });
}

module.exports = {
  WORD_SOURCES,
  FactsError,
  HeldWordsError,
  shouldHide,
  createHeldStore,
  heldPlaceholder,
  checkFacts,
  BRAIN_READS,
  RECEIPT_FACTS,
  ASK_FACTS,
  CODEX_FINDING_FACTS,
  TEXT_FACTS,
  receiptFacts,
  askFacts,
  codexFindingFacts,
  textFacts,
};
