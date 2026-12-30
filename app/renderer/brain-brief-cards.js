'use strict';
// S80 part 3 (docs/COMPOSER-CONTRACTS.md, brief-approval.js): a brief (the text Mako writes for a worker)
// that waits for Blue's "start" is shown as a card above the conversation: every word of it, the held
// words that go in with it, and one button. His click approves that text only, by its fingerprint.
//
//   readBriefs(res)                    main's answer checked: { ok, briefs, unreadable } or { ok: false, reason }
//   createBriefCards(doc, host, deps)  deps: approve({ caller_id, plan_id, lane_id, brief_id }), askPhrase(scope,
//                                      label) -> Promise<{ ok, code?, reason? }>, isBlueClick(e), log(reason, error?),
//                                      now() (optional). show(readBriefs' answer)
//   start(deps)                        the app's: reads now, every 5 seconds and when the tab is shown
//
// Once approved, the app sends the text (waiting-briefs.js) and the card goes; until then it says why not.
// Only Blue's own click approves (isBlueClick), and not in the first half second after the cards moved. A
// brief with a part that can't be shown has no button. All of it is drawn as text, never as HTML.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccBrainBriefCards = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const BRIEF_ID_RE = /^[0-9a-f]{64}$/;
  const MOVE_GUARD_MS = 500;
  const READ_MS = 5000;
  // Why it waits (dispatch-server.js BRIEF_WAITS).
  const OUTSIDE = 'Mako read text from outside (a worker\'s, or a web page\'s) before it wrote this, so it waits for you.';
  const WHY = Object.freeze({
    tier_needs_start: 'This worker failed. This is its one retry, and it waits for you.',
    tier_needs_phrase: 'This worker failed. This is its one retry, and its work is sensitive, so it waits for your safe phrase.',
    runtime_mode_escalation_denied: OUTSIDE,
    untrusted_needs_blue: OUTSIDE,
  });
  const APPROVED = 'Approved, this text only. Mako is giving it to the worker now.';
  const HOLDS = Object.freeze({
    paused: 'Approved, this text only. Pause all is on: it goes in after you press Resume all.',
    receipt: 'Approved, this text only. It goes in once Mako has read the worker\'s last report.',
  });
  // Where an approved text stands (waiting-briefs.js `holds` and `refused`).
  const standing = (b) => (b.refused ? `Approved, but it did not go in: ${b.refused} Ask Mako to send it again.` : (b.holds ? HOLDS[b.holds] : APPROVED));
  const isId = (v) => typeof v === 'string' && ID_RE.test(v);
  const isText = (v) => typeof v === 'string';
  const optional = (v) => v === undefined || isText(v);

  function fits(b) {
    return !!b && isId(b.caller_id) && isId(b.plan_id) && isId(b.lane_id) && isText(b.brief_id) && BRIEF_ID_RE.test(b.brief_id)
      && Object.hasOwn(WHY, b.code) && Number.isInteger(b.tier) && Number.isInteger(b.asked) && typeof b.approved === 'boolean'
      && (b.holds === null || Object.hasOwn(HOLDS, b.holds)) && (b.refused === null || isText(b.refused))
      && !!b.text && isText(b.text.brief) && Array.isArray(b.text.done_checks) && b.text.done_checks.every(isText)
      && optional(b.text.blue_words) && optional(b.text.evidence)
      && Array.isArray(b.attached) && b.attached.every((a) => !!a && isText(a.id) && (a.unreadable === true || (isText(a.text) && isText(a.source))));
  }
  const keyOf = (b) => `${b.plan_id} ${b.lane_id}`;

  function readBriefs(res) {
    if (!res || res.ok !== true || !Array.isArray(res.briefs)) return { ok: false, reason: 'briefs-malformed' };
    const briefs = [];
    for (const b of res.briefs) if (fits(b) && !briefs.some((x) => keyOf(x) === keyOf(b))) briefs.push(b);
    return { ok: true, briefs, unreadable: res.briefs.length - briefs.length };
  }

  function createBriefCards(doc, host, deps) {
    const cards = new Map(); // keyOf -> { el, id, code, asked, busy, done }
    const now = typeof deps.now === 'function' ? deps.now : () => performance.now();
    let movedAt = -Infinity;
    const h = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const line = h('p', 'mk-meta mk-shark-error', '', { 'data-brief-note': '' });
    let noted = '';
    const note = (text) => {
      if (text === noted) return;
      line.textContent = text;
      if (!noted) host.appendChild(line);
      if (!text) line.remove();
      noted = text;
      movedAt = now();
    };

    function make(b) {
      const el = h('article', 'mk-card mk-card-alert', null, { 'data-kind': 'waiting-brief', 'data-lane': b.lane_id, 'aria-label': `A brief for ${b.lane_id} waits for you` });
      const part = (name, text) => { el.appendChild(h('p', 'mk-overline', name)); el.appendChild(h('p', 'mk-msg-text', text)); };
      const head = h('div', 'mk-card-head');
      head.appendChild(h('span', 'mk-chip', 'Waits for your start'));
      head.appendChild(h('span', 'mk-meta', `What Mako wants to tell ${b.lane_id} (a worker${isId(b.task_id) ? ` on ${b.task_id}` : ''}, tier ${b.tier})`));
      el.appendChild(head);
      el.appendChild(h('p', 'mk-meta', WHY[b.code]));
      part('The task', b.text.brief);
      part('Done when', b.text.done_checks.map((x) => `• ${x}`).join('\n'));
      if (b.text.blue_words) part('Your words, as Mako quotes them', b.text.blue_words);
      if (b.text.evidence) part('Evidence', b.text.evidence);
      for (const a of b.attached) {
        const what = a.what === 'report' ? 'the worker\'s own last report' : `${a.id}, text from outside`;
        if (a.unreadable) { el.appendChild(h('p', 'mk-meta mk-shark-error', `Also goes in: ${what}. Mako can't show it.`)); continue; }
        const box = h('details', null, null, { 'data-attached': a.id });
        box.appendChild(h('summary', 'mk-meta', `Also goes in: ${what} (open to read)`));
        box.appendChild(h('p', 'mk-msg-text', a.text));
        el.appendChild(box);
      }
      const acts = h('div', 'mk-card-actions');
      const status = h('p', 'mk-meta', '', { 'aria-live': 'polite', 'data-brief-status': '' });
      const c = { el, status, id: b.brief_id, code: b.code, asked: b.asked, busy: false, done: b.approved };
      const approved = () => { c.done = true; acts.replaceChildren(); status.textContent = APPROVED; movedAt = now(); };
      if (b.approved) status.textContent = standing(b);
      else if (b.attached.some((a) => a.unreadable)) status.textContent = 'You can\'t approve what Mako can\'t show you. Nothing goes in; ask Mako to write it again.';
      else {
        const phrase = b.code === 'tier_needs_phrase';
        const btn = h('button', 'mk-btn', phrase ? 'Approve with your safe phrase' : 'Approve this text', { type: 'button', 'data-action': 'approveBrief' });
        acts.appendChild(btn);
        status.textContent = 'Until you approve it, nothing goes in.';
        btn.addEventListener('click', (e) => {
          if (!deps.isBlueClick(e)) { status.textContent = 'Only your own click can approve this.'; return; }
          if (c.busy || c.done) return;
          if (now() - movedAt < MOVE_GUARD_MS) { status.textContent = 'The cards just moved. Click again if you meant this one.'; return; }
          c.busy = true;
          btn.disabled = true;
          status.textContent = phrase ? 'Waiting for your safe phrase…' : 'One moment…';
          const names = { plan_id: b.plan_id, lane_id: b.lane_id, brief_id: b.brief_id };
          const failed = (words, reason, err) => { btn.disabled = false; status.textContent = `Not approved: ${words}.`; if (reason) deps.log(reason, err); };
          Promise.resolve().then(() => (phrase ? deps.askPhrase({ kind: 'rebrief', ...names }, `The text shown for ${b.lane_id}`) : deps.approve({ caller_id: b.caller_id, ...names }))).then((r) => {
            c.busy = false;
            if (r && r.ok === true) { approved(); return; }
            const code = r && r.code;
            if (code === 'cancelled') failed('you closed the phrase window');
            else if (code === 'brief_changed') failed('Mako has changed or already sent this text since; the card follows in a moment', 'brief-changed');
            else failed(String((r && r.reason) || 'Mako gave no reason').slice(0, 200), 'approve-refused');
          }).catch((err) => { c.busy = false; failed('Mako did not answer', 'approve-failed', err); });
        });
      }
      el.appendChild(acts);
      el.appendChild(status);
      return c;
    }

    function show(res) {
      if (!res || res.ok !== true) { note(`Mako can't read which briefs wait for you (${String((res && res.reason) || 'read-failed').slice(0, 60)}).`); return; }
      const listed = new Map(res.briefs.map((b) => [keyOf(b), b]));
      const place = (key, b) => {
        const c = make(b);
        const old = cards.get(key);
        if (old) old.el.replaceWith(c.el); else host.appendChild(c.el);
        cards.set(key, c);
        movedAt = now();
      };
      for (const [key, c] of [...cards]) {
        const b = listed.get(key);
        if (c.busy && b && b.brief_id === c.id) continue;
        if (!b) { c.el.remove(); cards.delete(key); movedAt = now(); continue; }
        // The same text asked for again after an approval: that approval was used up or no longer counts.
        if (b.brief_id !== c.id || b.code !== c.code || (c.done ? b.asked !== c.asked : b.approved)) place(key, b);
        else if (c.done && b.approved && c.status.textContent !== standing(b)) { c.status.textContent = standing(b); movedAt = now(); }
      }
      for (const [key, b] of listed) if (!cards.has(key)) place(key, b);
      note(res.unreadable ? `${res.unreadable} waiting brief${res.unreadable === 1 ? '' : 's'} couldn't be shown, so nothing of it goes in.` : '');
    }
    return { show, size: () => cards.size };
  }

  // deps: doc, logHost (the conversation's column; the cards go right above it), read(), approve(...),
  // askPhrase(...), isBlueClick(e), onScreen(), log(reason, error?), every(fn, ms), onShown(fn).
  function start(deps) {
    const host = deps.doc.createElement('div');
    host.id = 'makoWaitingBriefs';
    host.className = 'mk-convo-cards';
    deps.logHost.parentNode.insertBefore(host, deps.logHost);
    const cards = createBriefCards(deps.doc, host, deps);
    let busy = false;
    let logged = '';
    const once = (reason, err) => { if (reason && reason !== logged) deps.log(reason, err); logged = reason; };
    function refresh() {
      if (busy || !deps.onScreen()) return Promise.resolve();
      busy = true;
      return Promise.resolve().then(() => deps.read())
        .then(readBriefs, (e) => ({ ok: false, reason: 'read-failed', error: e }))
        .then((res) => { cards.show(res); once(res.ok ? (res.unreadable ? 'brief-unreadable' : '') : res.reason, res.error); })
        .catch((e) => { once('draw-failed', e); })
        .finally(() => { busy = false; });
    }
    deps.every(refresh, READ_MS);
    deps.onShown(refresh);
    refresh();
    return { refresh, cards };
  }

  return { readBriefs, createBriefCards, start, MOVE_GUARD_MS, READ_MS, WHY };
});
