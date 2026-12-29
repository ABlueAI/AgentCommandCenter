'use strict';
// S80 (docs/COMPOSER-CONTRACTS.md, `lane_held`): a worker whose report Mako couldn't check is held for
// Blue: it gets no new work until he lets it go on. This draws that hold as a card above the
// conversation, with why, and its one button.
//
//   readHeld(res)                     main's answer checked: { ok, lanes, unreadable } or { ok: false, reason }
//   createHeldCards(doc, host, deps)  deps: release(paneId) -> Promise<{ ok, reason? }>, isBlueClick(e),
//                                     log(reason, error?), now() (optional). show(readHeld's answer)
//   start(deps)                       the app's: reads now, every 5 seconds and when the tab is shown
//
// Only Blue's own click lets a worker go on (isBlueClick), and not in the first half second after the
// cards moved. The reason is Mako's own sentence but can name a file, so it is drawn as text.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccBrainHeldLanes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const MOVE_GUARD_MS = 500;
  const DONE_MS = 15000; // how long "goes on" stays up
  const READ_MS = 5000;
  // Why a worker gets no new work even once Mako no longer holds it (dispatch-server.js heldList, `still`).
  const STILL = Object.freeze({
    stopped: 'It was also stopped for writing outside its files, so it gets no new work either way.',
    review: 'A Codex review runs only once, so it gets no new work either way. Ask Mako for a new review.',
    failed: 'It failed twice, so it gets no new work either way. Ask Mako for a new worker.',
    gone: 'It has ended. Ask Mako for a new worker.',
  });
  const isId = (v) => typeof v === 'string' && ID_RE.test(v);
  const str = (v, max) => { const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' '); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };

  function readHeld(res) {
    if (!Array.isArray(res)) return { ok: false, reason: 'held-malformed' };
    const lanes = [];
    let unreadable = 0;
    for (const l of res) {
      if (!l || !isId(l.pane_id) || typeof l.reason !== 'string' || !(l.still === null || Object.hasOwn(STILL, l.still)) || lanes.some((x) => x.pane_id === l.pane_id)) { unreadable++; continue; }
      lanes.push({ pane_id: l.pane_id, who: isId(l.lane_id) ? l.lane_id : l.pane_id, task: isId(l.task_id) ? l.task_id : null, reason: l.reason, still: l.still });
    }
    return { ok: true, lanes, unreadable };
  }

  function createHeldCards(doc, host, deps) {
    const cards = new Map(); // pane_id -> { el, reason, busy, doneAt }
    const now = typeof deps.now === 'function' ? deps.now : () => performance.now();
    let movedAt = -Infinity;
    const h = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const line = h('p', 'mk-meta mk-shark-error', '', { 'data-held-note': '' });
    let noted = '';
    const note = (text) => {
      if (text === noted) return;
      line.textContent = text;
      if (!noted) host.appendChild(line);
      if (!text) line.remove();
      noted = text;
      movedAt = now();
    };

    function make(l) {
      const el = h('article', 'mk-card mk-card-alert', null, { 'data-kind': 'held-worker', 'data-pane': l.pane_id, 'aria-label': `${l.who} is held for you` });
      const head = h('div', 'mk-card-head');
      head.appendChild(h('span', 'mk-chip', 'Held for you'));
      head.appendChild(h('span', 'mk-meta', `${l.who} (a worker${l.task ? ` on ${l.task}` : ''}) gets no new work`));
      el.appendChild(head);
      el.appendChild(h('p', 'mk-msg-text', `Mako couldn't check its last report: ${str(l.reason, 300)}`));
      if (l.still) el.appendChild(h('p', 'mk-msg-text', STILL[l.still]));
      const acts = h('div', 'mk-card-actions');
      const b = h('button', 'mk-btn', l.still ? 'Close this card' : 'Let it go on', { type: 'button', 'data-action': 'releaseWorker' });
      acts.appendChild(b);
      el.appendChild(acts);
      const status = h('p', 'mk-meta', '', { 'aria-live': 'polite', 'data-held-status': '' });
      el.appendChild(status);
      const c = { el, reason: l.reason, still: l.still, busy: false, doneAt: null };
      b.addEventListener('click', (e) => {
        if (!deps.isBlueClick(e)) { status.textContent = 'Only your own click can do this.'; return; }
        if (c.busy || c.doneAt !== null) return;
        if (now() - movedAt < MOVE_GUARD_MS) { status.textContent = 'The cards just moved. Click again if you meant this one.'; return; }
        c.busy = true;
        b.disabled = true;
        status.textContent = 'One moment…';
        const failed = (words, reason, err) => { b.disabled = false; status.textContent = `Not done: ${words}.`; deps.log(reason, err); };
        Promise.resolve().then(() => deps.release(l.pane_id)).then((r) => {
          c.busy = false;
          if (!r || r.ok !== true) { failed(str(r && r.reason, 200) || 'Mako gave no reason', 'release-refused'); return; }
          c.doneAt = now();
          acts.replaceChildren();
          movedAt = now(); // the cards below move up
          status.textContent = l.still ? `Mako no longer holds ${l.who}.` : `Mako no longer holds ${l.who}, so it can get new work. If a task was waiting for it, that was dropped: ask Mako for it again.`;
        }).catch((err) => { c.busy = false; failed('Mako did not answer; this card goes by itself if it worked', 'release-failed', err); });
      });
      return c;
    }
    function drop(id) { cards.get(id).el.remove(); cards.delete(id); movedAt = now(); }

    function show(res) {
      if (!res || res.ok !== true) { note(`Mako can't read which workers it holds for you (${str(res && res.reason, 60) || 'read-failed'}).`); return; }
      const listed = new Map(res.lanes.map((l) => [l.pane_id, l]));
      for (const [id, c] of [...cards]) {
        if (c.busy) continue;
        const l = listed.get(id);
        // Held again (after a release too, or for another reason): a new card, with the new reason.
        if (l ? c.doneAt !== null || l.reason !== c.reason || l.still !== c.still : c.doneAt === null || now() - c.doneAt >= DONE_MS) drop(id);
      }
      for (const [id, l] of listed) {
        if (cards.has(id)) continue;
        const c = make(l);
        host.appendChild(c.el);
        cards.set(id, c);
        movedAt = now();
      }
      note(res.unreadable ? `${res.unreadable} held worker${res.unreadable === 1 ? '' : 's'} couldn't be read.` : '');
    }
    return { show, size: () => cards.size };
  }

  // deps: doc, logHost (the conversation's column; the cards go right above it), read(), release(paneId),
  // isBlueClick(e), onScreen(), log(reason, error?), every(fn, ms), onShown(fn).
  function start(deps) {
    const host = deps.doc.createElement('div');
    host.id = 'makoHeldWorkers';
    host.className = 'mk-convo-cards';
    deps.logHost.parentNode.insertBefore(host, deps.logHost);
    const cards = createHeldCards(deps.doc, host, deps);
    let busy = false;
    let logged = '';
    const once = (reason, err) => { if (reason && reason !== logged) deps.log(reason, err); logged = reason; };
    function refresh() {
      if (busy || !deps.onScreen()) return Promise.resolve();
      busy = true;
      return Promise.resolve().then(() => deps.read())
        .then(readHeld, (e) => ({ ok: false, reason: 'read-failed', error: e }))
        .then((res) => { cards.show(res); once(res.ok ? (res.unreadable ? 'held-unreadable' : '') : res.reason, res.error); })
        .catch((e) => { once('draw-failed', e); })
        .finally(() => { busy = false; });
    }
    deps.every(refresh, READ_MS);
    deps.onShown(refresh);
    refresh();
    return { refresh, cards };
  }

  return { readHeld, createHeldCards, start, MOVE_GUARD_MS, DONE_MS, READ_MS };
});
