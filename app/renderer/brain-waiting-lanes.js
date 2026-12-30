'use strict';
// S80 (docs/COMPOSER-V1.md V14 item 5): the workers that wait for others, on one card above the
// conversation: what each waits for, or why it can't start, and that it doesn't get the other's work yet.
// It only shows. Main starts such a worker by itself (composer/lane-after-wiring.js); Blue's Start is on
// the plan card.
//
//   readWaiting(res)              main's answer checked: { ok, lanes, unreadable } or { ok: false, reason }
//   createWaitingCard(doc, host)  show(readWaiting's answer)
//   start(deps)                   the app's: reads now, every 5 seconds and when the tab is shown
//
// The reasons are Mako's own sentences but can name a file, so everything is drawn as text.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccBrainWaitingLanes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const READ_MS = 5000;
  const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  // lane-after.js's states; `proposed` and `started` are never listed.
  const WORDS = Object.freeze({ waiting: 'waits', not_started: 'can\'t start yet', needs_you: 'needs you', paused: 'is paused', starting: 'is starting' });
  const CAN_HIDE = new Set(['not_started', 'needs_you']); // these can stay for good, when Blue lets the plan go
  const isId = (v) => typeof v === 'string' && ID_RE.test(v);
  const str = (v, max) => { const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' '); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

  function readWaiting(res) {
    if (!Array.isArray(res)) return { ok: false, reason: 'waiting-malformed' };
    const lanes = [];
    let unreadable = 0;
    for (const l of res) {
      if (!l || typeof l.plan_id !== 'string' || !isId(l.lane_id) || !Object.hasOwn(WORDS, l.state) || typeof l.reason !== 'string' || typeof l.note !== 'string') { unreadable++; continue; }
      const text = str(l.reason.replace(/^not started: /, ''), 400);
      lanes.push({ key: `${l.plan_id}\u0000${l.lane_id}`, who: l.lane_id, task: isId(l.task_id) ? l.task_id : null, state: l.state, reason: text, note: str(l.note, 300) });
    }
    return { ok: true, lanes, unreadable };
  }

  function createWaitingCard(doc, host) {
    const hidden = new Map(); // key -> what the line said when Blue hid it; anything new shows it again
    let drawn = '';
    let last = null;
    const h = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const says = (l) => `${l.state}|${l.reason}`;

    function row(l) {
      const el = h('div', null, null, { 'data-waiting-lane': l.who, 'data-state': l.state });
      el.appendChild(h('p', 'mk-msg-text', `${l.who}${l.task ? ` (on ${l.task})` : ''} ${WORDS[l.state]}: ${l.reason}.`.replace(/([.!?])\.$/, '$1')));
      el.appendChild(h('p', 'mk-meta', l.note));
      if (CAN_HIDE.has(l.state)) {
        const b = h('button', 'mk-btn', 'Hide', { type: 'button', 'data-action': 'hideWaiting', 'aria-label': `Hide ${l.who} until something changes` });
        b.addEventListener('click', () => { hidden.set(l.key, says(l)); show(last); });
        el.appendChild(b);
      }
      return el;
    }

    // A failed read keeps what was shown, and says so.
    function show(res) {
      const ok = !!res && res.ok === true;
      if (ok) last = res;
      const all = last ? last.lanes : [];
      for (const [key, said] of [...hidden]) { const l = all.find((x) => x.key === key); if (!l || says(l) !== said) hidden.delete(key); }
      const lanes = all.filter((l) => !hidden.has(l.key));
      const trouble = !ok ? `Mako can't read which workers wait (${str(res && res.reason, 60) || 'read-failed'}).`
        : res.unreadable ? `${res.unreadable} waiting worker${res.unreadable === 1 ? '' : 's'} couldn't be read.` : '';
      // Redrawn only when it changes, so a selection or the keyboard's place stays.
      const next = JSON.stringify([lanes, trouble]);
      if (next === drawn) return;
      drawn = next;
      host.replaceChildren();
      if (lanes.length) {
        const needs = lanes.some((l) => l.state === 'needs_you');
        const card = h('article', needs ? 'mk-card mk-card-alert' : 'mk-card', null, { 'data-kind': 'waiting-workers', 'aria-label': 'Workers that wait for another' });
        const head = h('div', 'mk-card-head');
        head.appendChild(h('span', 'mk-chip', needs ? 'Needs you' : 'Waiting'));
        head.appendChild(h('span', 'mk-meta', `${lanes.length} worker${lanes.length === 1 ? '' : 's'} not started yet`));
        card.appendChild(head);
        for (const l of lanes) card.appendChild(row(l));
        host.appendChild(card);
      }
      if (trouble) host.appendChild(h('p', 'mk-meta mk-shark-error', trouble, { 'data-waiting-note': '' }));
    }
    return { show };
  }

  // deps: doc, logHost (the conversation's column; the card goes right above it), read(), onScreen(),
  // log(reason, error?), every(fn, ms), onShown(fn).
  function start(deps) {
    const host = deps.doc.createElement('div');
    host.id = 'makoWaitingWorkers';
    host.className = 'mk-convo-cards';
    deps.logHost.parentNode.insertBefore(host, deps.logHost);
    const card = createWaitingCard(deps.doc, host);
    let busy = false;
    let logged = '';
    const once = (reason, err) => { if (reason && reason !== logged) deps.log(reason, err); logged = reason; };
    function refresh() {
      if (busy || !deps.onScreen()) return Promise.resolve();
      busy = true;
      return Promise.resolve().then(() => deps.read())
        .then(readWaiting, (e) => ({ ok: false, reason: 'read-failed', error: e }))
        .then((res) => { card.show(res); once(res.ok ? (res.unreadable ? 'waiting-unreadable' : '') : res.reason, res.error); })
        .catch((e) => { once('draw-failed', e); })
        .finally(() => { busy = false; });
    }
    deps.every(refresh, READ_MS);
    deps.onShown(refresh);
    refresh();
    return { refresh };
  }

  return { readWaiting, createWaitingCard, start, READ_MS };
});
