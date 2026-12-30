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
//         log(reason, error?): reason is this file's word, the lane and main's code; never typed text
// row.edits (how often the lane was changed) goes with each answer when the card has it. Main checks it
// only once #1295 is on main; until then a plan can't be changed at all.
//
// "start" goes with the phrase because a plan shaped by untrusted text, or read after a worker's report,
// needs both (injectionGuard, trustCheck). It goes last, so a card never shows "approved" for a lane
// whose phrase or effort was not given. An approval that went through can't be taken back here, so when a
// later step fails the card says what still counts: the phrase alone can start a lane. The core checks all of it again when the Composer starts the lane.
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
    const codeOf = (r) => (r && /^[a-z_-]{1,40}$/.test(String(r.code)) ? r.code : 'no-code');

    // What the phrase window says. It cuts its label at 200 characters without a sign, so this one shows it.
    function askLabel(row, need) {
      const chars = [...`Start ${row.lane_id}${need.max ? ' at max effort' : ''}: ${row.does}`];
      return chars.length > 190 ? `${chars.slice(0, 189).join('')}…` : chars.join('');
    }

    // Answers the words for the card.
    async function run(row, need, say) {
      const counts = []; // the approvals main has taken so far, in Blue's words
      const stopped = (why, reason, err) => {
        d.log(`${reason} ${row.lane_id}`, err);
        return [`Not started: ${why}`, ...counts, ...(counts.length ? ['So Mako may still start it.'] : [])].join(' ');
      };
      if (need.phrase) {
        say('Waiting for your safe phrase…');
        let r;
        try { r = await d.askPhrase({ kind: 'start', plan_id: d.plan_id, lane_id: row.lane_id, ...(Number.isInteger(row.edits) ? { edits: row.edits } : {}) }, askLabel(row, need)); }
        catch (err) { return stopped('the phrase window failed; see Logs.', 'phrase-failed', err); }
        if (r && r.code === 'cancelled') return 'Not started: you closed the phrase window.';
        if (!r || r.ok !== true) return stopped(`${reasonOf(r)}.`, `phrase-refused (${codeOf(r)})`);
        counts.push(`Your phrase counts for this lane for ${PHRASE_MINUTES} minutes.`);
        // The plan can change while the window is open.
        let why;
        try { why = d.refusalOf(row); } catch (err) { return stopped('the plan could not be checked again; see Logs.', 'recheck-failed', err); }
        if (why) return stopped(why, 'changed-meanwhile');
      }
      for (const kind of need.max ? ['max', 'start'] : ['start']) {
        let r;
        try { r = await d.approve(row.lane_id, kind, row.edits); }
        catch (err) { return stopped('Mako did not answer; see Logs.', `${kind}-failed`, err); }
        if (!r || r.ok !== true) return stopped(`${reasonOf(r)}.`, `${kind}-refused (${codeOf(r)})`);
        if (kind === 'max') counts.push('Your yes to max effort is kept for this lane.');
      }
      // The approvals stand whether or not the card can be drawn again.
      let drawn = '';
      try { d.onApproved(row.lane_id); } catch (err) { d.log(`redraw-failed ${row.lane_id}`, err); drawn = ' The card could not be drawn again; see Logs.'; }
      return `Approved: ${row.lane_id}. It starts when Mako next asks for it.${need.phrase ? ` ${counts[0]}` : ''}${drawn}`;
    }

    function button(doc, shown, approved, say) {
      // A copy: what Blue approves is the lane as it was drawn, whatever happens to the card's own row.
      const row = Object.freeze({ ...shown });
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
        busy = true;
        btn.disabled = true;
        Promise.resolve()
          .then(() => d.refusalOf(row) || run(row, need, say))
          .then(say)
          .catch((err) => { d.log(`click-failed ${row.lane_id}`, err); say('Mako could not finish this; see Logs.'); })
          .finally(() => { busy = false; btn.disabled = false; });
      });
      return btn;
    }

    return { button };
  }

  return { needsOf, createSpecialStarts, PHRASE_MINUTES };
});
