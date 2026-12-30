'use strict';
// S80 (docs/COMPOSER-V1.md V3, V4): the two kinds of lane a plain Start can't start.
//
//   Tier 3               waits for Blue's safe phrase (dispatch-policy.js tierGate)
//   Opus at max effort   waits for Blue's yes to that effort (modelRule: "Blue is asked first")
//
// The plan card sends only "start", so the core refuses both. This draws their own button: his click
// asks for the phrase in Mako's own window (safe-phrase-view.js askForLane), then approves the effort,
// then sends "start", for that one lane. Nothing loads this file yet: the plan card (#987) will.
//
//   needsOf(row)                { phrase, max }: what this lane needs besides "start"
//   createSpecialStarts(deps)   -> { button(doc, row, approved, say) }: the button, or null for a lane a
//                               plain Start covers. say(text) writes on the card
//   deps: plan_id, isBlueClick(e), askPhrase(scope, label) -> { ok, code?, reason? },
//         approve(laneId, 'max' | 'start', edits) -> { ok, code?, reason? }, onApproved(laneId),
//         refusalOf(row) -> words saying why the card won't start this lane now, or null,
//         log(reason, error?)
// row.edits (#1295: how often the lane was changed) goes with both answers when the card has it, so a
// yes counts only for the lane Blue saw.
//
// "start" goes with the phrase because a plan shaped by untrusted text, or read after a worker's report,
// needs both (injectionGuard, trustCheck). It goes last, so a card never shows "approved" for a lane
// whose phrase or effort was not given. The core checks all of it again when the Composer starts the lane.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccPlanCardStarts = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const PHRASE_MINUTES = 10; // safe-phrase.js APPROVAL_TTL_MS

  function needsOf(row) {
    const r = row || {};
    return { phrase: r.tier === 3, max: /^opus-/.test(String(r.model || '')) && r.effort === 'max' };
  }

  function labelOf(need, approved) {
    const what = need.max ? 'at max effort' : '';
    const how = need.phrase ? 'with your safe phrase' : '';
    return [approved ? 'Start again' : 'Start', [what, how].filter(Boolean).join(', ')].join(' ');
  }

  function createSpecialStarts(deps) {
    const d = deps || {};
    for (const k of ['isBlueClick', 'askPhrase', 'approve', 'onApproved', 'refusalOf', 'log']) {
      if (typeof d[k] !== 'function') throw new TypeError(`plan-card-starts: ${k} is required`);
    }
    if (typeof d.plan_id !== 'string' || !d.plan_id) throw new TypeError('plan-card-starts: plan_id is required');
    let busy = false; // one lane at a time: Blue answers one question at a time

    const reasonOf = (r) => String((r && (r.reason || r.code)) || 'Mako gave no reason').slice(0, 200);

    // Answers the words for the card.
    async function run(row, need, say) {
      let given = '';
      if (need.phrase) {
        say('Waiting for your safe phrase…');
        const r = await d.askPhrase({ kind: 'start', plan_id: d.plan_id, lane_id: row.lane_id, ...(Number.isInteger(row.edits) ? { edits: row.edits } : {}) }, `Start ${row.lane_id}: ${row.does}`);
        if (!r || r.ok !== true) {
          if (r && r.code === 'cancelled') return 'Not started: you closed the phrase window.';
          d.log('phrase-refused');
          return `Not started: ${reasonOf(r)}.`;
        }
        given = ` Your phrase counts for this lane for ${PHRASE_MINUTES} minutes.`;
        // The plan can change while the window is open.
        const why = d.refusalOf(row);
        if (why) return `Not started: ${why}`;
      }
      for (const kind of need.max ? ['max', 'start'] : ['start']) {
        const r = await d.approve(row.lane_id, kind, row.edits);
        if (!r || r.ok !== true) {
          d.log(`${kind}-refused`);
          return `Not started: ${reasonOf(r)}.${given}`;
        }
      }
      d.onApproved(row.lane_id);
      return `Approved: ${row.lane_id}. It starts when Mako next asks for it.${given}`;
    }

    function button(doc, row, approved, say) {
      const need = needsOf(row);
      if (!need.phrase && !need.max) return null;
      const btn = doc.createElement('button');
      btn.className = approved ? 'mk-btn' : 'mk-btn mk-btn-primary';
      btn.textContent = labelOf(need, approved === true);
      btn.setAttribute('type', 'button');
      btn.setAttribute('data-action', 'specialStart');
      btn.setAttribute('data-lane', row.lane_id);
      btn.addEventListener('click', (e) => {
        if (!d.isBlueClick(e)) { say('Only your own click acts on this card.'); return; }
        if (busy) { say('Answer the lane you just clicked first.'); return; }
        const why = d.refusalOf(row);
        if (why) { say(why); return; }
        busy = true;
        btn.disabled = true;
        Promise.resolve()
          .then(() => run(row, need, say))
          .then(say, (err) => { d.log('start-failed', err); say('Not started: Mako did not answer.'); })
          .finally(() => { busy = false; btn.disabled = false; });
      });
      return btn;
    }

    return { button };
  }

  return { needsOf, createSpecialStarts, PHRASE_MINUTES };
});
