'use strict';
// S80 part 2c (c): the plan cards Blue sees in the brain tab (docs/COMPOSER-V1.md V3).
//
// The dispatch core announces each plan it accepts (`plan_proposed`, with the plan as the Composer
// sent it and the answer it got) and each approval Blue gives (`approved`). This keeps the newest
// MAX_PLANS of them in main's memory, so the window can read them with `composer-plans-read` (a
// fixed, sender-checked IPC call, no argument) and draw them with brain-conversation.js. It decides
// nothing: the core checks every approval and every start again.
//
// A plan's text came from the Composer's model and can quote a worker, so it is data: kept as given,
// never written to Logs, and drawn only as text. Plans live as long as this run of Mako: after a
// restart the core no longer knows them, so a card for one could only be refused.

const { sliceWhole } = require('../slice-whole');

const MAX_PLANS = 10;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A plain copy: what the window reads can't change what the core was told, and back.
const copy = (v) => JSON.parse(JSON.stringify(v));

function createPlanCards(opts = {}) {
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : MAX_PLANS;
  const plans = new Map(); // plan_id -> { caller_id, plan_id, input, output, approved: Set }

  /** One event from the core's onEvent. Answers true when it changed a card. */
  function note(event) {
    if (!isObj(event)) return false;
    if (event.type === 'plan_proposed') {
      if (!isId(event.caller_id) || !isId(event.plan_id) || !isObj(event.plan) || !isObj(event.answer)) return false;
      if (event.answer.plan_id !== event.plan_id) return false;
      plans.delete(event.plan_id);
      // The plan's S92 label: trusted only when the core said so; anything else reads as untrusted.
      const t = isObj(event.trust) ? event.trust : {};
      const trusted = t.trusted === true;
      const source = !trusted && typeof t.source === 'string' && t.source ? sliceWhole(t.source, 60) : null;
      plans.set(event.plan_id, { caller_id: event.caller_id, plan_id: event.plan_id, input: copy(event.plan), output: copy(event.answer), trusted, untrusted_source: source, approved: new Set() });
      while (plans.size > max) plans.delete(plans.keys().next().value);
      return true;
    }
    if (event.type === 'approved') {
      const p = plans.get(event.plan_id);
      // Only a start counts as approved on the card; Opus 5.5 at max is the model's own approval.
      if (!p || p.caller_id !== event.caller_id || event.kind !== 'start' || !Array.isArray(event.lanes)) return false;
      for (const id of event.lanes) if (isId(id)) p.approved.add(id);
      return true;
    }
    return false;
  }

  /** The cards, newest first: { ok: true, plans: [{ caller_id, plan_id, input, output, trusted, untrusted_source, approved }] }. */
  function read() {
    const list = [...plans.values()].reverse().map((p) => ({
      caller_id: p.caller_id, plan_id: p.plan_id, input: copy(p.input), output: copy(p.output), trusted: p.trusted, untrusted_source: p.untrusted_source, approved: [...p.approved],
    }));
    return { ok: true, plans: list };
  }

  return { note, read, size: () => plans.size };
}

module.exports = { createPlanCards, MAX_PLANS };
