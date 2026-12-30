'use strict';
// S80 (docs/COMPOSER-V1.md "V5"): the "this was running when Mako stopped" card above the brain tab's
// conversation: each worker a stop cut off, what it was doing, and Restart and Drop.
//
//   readCard(res)                       main's answer (composer/restart-card.js) checked:
//                                       { ok, unreadable, problems, tasks, bad } or { ok: false, reason }
//   createRestartCards(doc, host, deps) deps: restart(input), drop(input), askPhrase(task) -> Promise<{ ok, reason? }>,
//                                       isBlueClick(e), log(reason, error?), now() (optional). show(readCard's answer)
//   start(deps)                         the app's: reads now, every 5 seconds and when the tab is shown
//
// Only Blue's own click acts (isBlueClick), and not in the first half second after the rows moved. Drop
// takes a second click, since a dropped worker can't be restarted. Every text is drawn as text.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ccBrainRestartCard = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const MOVE_GUARD_MS = 500;
  const DONE_MS = 15000; // how long a row's last word stays up
  const READ_MS = 5000;
  const SEEN = Object.freeze({
    working: 'It was in the middle of its work.',
    waited_on_you: 'It was waiting on you.',
    reported: 'Its report had already come in, so it may be finished.',
    failed: 'Its last try had failed.',
    not_started: 'It had not started yet.',
  });
  // The two refusals that Blue's own click answers: his "start", and his safe phrase.
  const BY_CLICK = new Set(['tier_needs_start', 'tier_needs_phrase']);
  const isId = (v) => typeof v === 'string' && ID_RE.test(v);
  const str = (v, max) => { const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' '); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
  const keyOf = (t) => `${t.task_id} ${t.lane_id}`;

  function readTask(t) {
    if (!t || !isId(t.task_id) || !isId(t.lane_id) || !Object.hasOwn(SEEN, t.last_seen) || !t.restart || typeof t.restart.ready !== 'boolean') return null;
    const r = t.restart;
    if (!r.ready && (typeof r.code !== 'string' || typeof r.reason !== 'string')) return null;
    return { task_id: t.task_id, lane_id: t.lane_id, repo: typeof t.repo === 'string' ? str(t.repo, 100) : '', seen: SEEN[t.last_seen], busy: t.busy === true,
      can: r.ready || BY_CLICK.has(r.code), start: r.code === 'tier_needs_start', phrase: r.code === 'tier_needs_phrase', why: r.ready ? '' : str(r.reason, 300) };
  }
  function readCard(res) {
    if (!res || res.ok !== true) return { ok: false, reason: (res && typeof res.reason === 'string' && res.reason) || 'restart-malformed' };
    if (!Array.isArray(res.tasks) || !Number.isInteger(res.problems) || !(res.unreadable === null || typeof res.unreadable === 'string')) return { ok: false, reason: 'restart-malformed' };
    const tasks = new Map();
    let bad = 0;
    for (const x of res.tasks) {
      const t = readTask(x);
      if (!t || tasks.has(keyOf(t))) bad += 1; else tasks.set(keyOf(t), t);
    }
    return { ok: true, unreadable: res.unreadable, problems: res.problems, tasks: [...tasks.values()], bad };
  }

  function createRestartCards(doc, host, deps) {
    const rows = new Map(); // key -> { el, sig, busy, doneAt }
    const now = typeof deps.now === 'function' ? deps.now : () => performance.now();
    let movedAt = -Infinity;
    let hidden = ''; // the note Blue closed; another note shows again
    let noted = '';
    const h = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const button = (cls, text, action, onClick) => {
      const b = h('button', cls, text, { type: 'button', 'data-action': action });
      b.addEventListener('click', onClick);
      return b;
    };
    // Why a click does nothing, or '' when it is Blue's own and the rows stood still.
    const refused = (e) => (!deps.isBlueClick(e) ? 'Only your own click can do this.'
      : now() - movedAt < MOVE_GUARD_MS ? 'The rows just moved. Click again if you meant this one.' : '');

    const card = h('article', 'mk-card mk-card-alert', null, { 'data-kind': 'restart-card', 'aria-label': 'Running when Mako stopped' });
    const head = h('div', 'mk-card-head');
    head.appendChild(h('span', 'mk-chip', 'This was running when Mako stopped'));
    card.appendChild(head);
    const list = h('div', 'mk-convo-cards');
    card.appendChild(list);
    const noteEl = h('p', 'mk-meta mk-shark-error', '', { 'data-restart-note': '' });
    card.appendChild(noteEl);
    const foot = h('div', 'mk-card-actions');
    foot.appendChild(button('mk-btn', 'Close', 'closeRestartNote', (e) => { if (!deps.isBlueClick(e)) return; hidden = noted; place(); }));
    let shown = false;

    // The card is up while it has a row, or a note Blue hasn't closed. Close is there only without rows.
    function place() {
      const note = noted !== hidden ? noted : '';
      noteEl.textContent = note;
      if (note && !rows.size) card.appendChild(foot); else foot.remove();
      const want = rows.size > 0 || note !== '';
      if (want !== shown) { if (want) host.appendChild(card); else card.remove(); shown = want; movedAt = now(); }
    }

    function make(t) {
      const el = h('section', 'mk-card mk-card-small', null, { 'data-restart': keyOf(t) });
      el.appendChild(h('p', 'mk-msg-text', `${t.lane_id} (a worker on ${t.task_id}${t.repo ? `, in ${t.repo}` : ''})`));
      el.appendChild(h('p', 'mk-meta', t.seen));
      const status = h('p', 'mk-meta', '', { 'aria-live': 'polite', 'data-restart-status': '' });
      const acts = h('div', 'mk-card-actions');
      const row = { el, sig: JSON.stringify(t), busy: false, doneAt: null };
      let sure = false; // Drop was clicked once
      const dropWord = () => { sure = false; drop.textContent = 'Drop'; };

      function run(what, call, done) {
        row.busy = true;
        for (const b of acts.children) b.disabled = true;
        status.textContent = 'One moment…';
        const failed = (words, reason, err) => { for (const b of acts.children) b.disabled = false; dropWord(); status.textContent = `Not done: ${words}.`; if (reason) deps.log(reason, err); };
        Promise.resolve().then(call).then((r) => {
          row.busy = false;
          if (!r || r.ok !== true) { failed((str(r && r.reason, 300) || 'Mako gave no reason').replace(/\.$/, ''), r && r.asked ? '' : `${what}-refused`); return; }
          row.doneAt = now();
          acts.replaceChildren();
          movedAt = now(); // the rows below move up
          status.textContent = done;
        }).catch((err) => { row.busy = false; failed('Mako did not answer; this row goes by itself if it worked', `${what}-failed`, err); });
      }
      const input = { task_id: t.task_id, lane_id: t.lane_id };
      const click = (act) => (e) => {
        if (row.busy || row.doneAt !== null) return;
        const no = refused(e);
        if (no) { status.textContent = no; return; }
        act();
      };
      const drop = button('mk-btn', 'Drop', 'dropWorker', click(() => {
        if (!sure) { sure = true; drop.textContent = 'Yes, drop it'; status.textContent = 'A dropped worker can\'t be restarted. Its folder and what it changed stay.'; return; }
        run('drop', () => deps.drop(input), `${t.lane_id} is dropped. Its folder and what it changed stay.`);
      }));
      if (t.busy) status.textContent = 'One moment…';
      else {
        if (t.can) {
          const back = `${t.lane_id} is back in a new pane. It waits there until Mako gives it work.`;
          acts.appendChild(button('mk-btn mk-btn-primary', t.phrase ? 'Restart with your safe phrase' : 'Restart', 'restartWorker', click(() => {
            dropWord();
            run('restart', async () => {
              if (t.phrase) {
                const p = await deps.askPhrase(t);
                if (!p || p.ok !== true) return { ok: false, asked: true, reason: (p && p.reason) || 'the safe phrase was not given' };
              }
              return deps.restart(t.start ? { ...input, approval: 'start' } : input);
            }, back);
          })));
        } else el.appendChild(h('p', 'mk-meta', `It can't be restarted now: ${t.why}`, { 'data-restart-why': '' }));
        acts.appendChild(drop);
      }
      el.appendChild(acts);
      el.appendChild(status);
      return row;
    }

    function show(res) {
      if (!res || res.ok !== true) {
        noted = `Mako can't read what was running when it stopped (${str(res && res.reason, 200) || 'read-failed'}).`;
        place();
        return;
      }
      const listed = new Map(res.tasks.map((t) => [keyOf(t), t]));
      for (const [key, row] of [...rows]) {
        if (row.busy) continue;
        const t = listed.get(key);
        if (t ? row.doneAt === null && row.sig === JSON.stringify(t) : row.doneAt !== null && now() - row.doneAt < DONE_MS) continue;
        row.el.remove();
        rows.delete(key);
        movedAt = now();
      }
      for (const [key, t] of listed) {
        if (rows.has(key)) continue;
        const row = make(t);
        rows.set(key, row);
        list.appendChild(row.el);
        movedAt = now();
      }
      const parts = [];
      if (res.unreadable !== null) parts.push(`Mako can't tell what was running: ${str(res.unreadable, 200)}.`);
      if (res.problems) parts.push(`${res.problems} line${res.problems === 1 ? '' : 's'} of Mako's record couldn't be read, so a worker may be missing here. Logs name ${res.problems === 1 ? 'it' : 'them'}.`);
      if (res.bad) parts.push(`${res.bad} worker${res.bad === 1 ? '' : 's'} couldn't be shown.`);
      noted = parts.join(' ');
      place();
    }
    return { show, size: () => rows.size };
  }

  // deps: doc, logHost (the conversation's column; the card goes right above it), read(), restart(input),
  // drop(input), askPhrase(task), isBlueClick(e), onScreen(), log(reason, error?), every(fn, ms), onShown(fn).
  function start(deps) {
    const host = deps.doc.createElement('div');
    host.id = 'makoRestartCard';
    host.className = 'mk-convo-cards';
    deps.logHost.parentNode.insertBefore(host, deps.logHost);
    const cards = createRestartCards(deps.doc, host, deps);
    let busy = false;
    let logged = '';
    const once = (reason, err) => { if (reason && reason !== logged) deps.log(reason, err); logged = reason; };
    function refresh() {
      if (busy || !deps.onScreen()) return Promise.resolve();
      busy = true;
      return Promise.resolve().then(() => deps.read())
        .then(readCard, (e) => ({ ok: false, reason: 'read-failed', error: e }))
        .then((res) => { cards.show(res); once(res.ok ? (res.bad ? 'restart-unreadable' : '') : 'read-failed', res.error); })
        .catch((e) => { once('draw-failed', e); })
        .finally(() => { busy = false; });
    }
    deps.every(refresh, READ_MS);
    deps.onShown(refresh);
    refresh();
    return { refresh, cards };
  }

  return { readCard, createRestartCards, start, MOVE_GUARD_MS, DONE_MS, READ_MS };
});
