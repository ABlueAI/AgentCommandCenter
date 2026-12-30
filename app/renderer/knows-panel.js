'use strict';
// S82: the "What Mako knows" panel (docs/COMPOSER-V1.md "V9") and the Topics list (V13), drawn from
// `cc.knowsRead()` (main's app/composer/knows-ipc.js). Clicking the shark opens it over the right
// side of the brain tab; the control room shows the same Topics list (renderTopics).
//
// Sections: today's brief (with S84's job states), the latest evening summary, the Composer's numbers
// so far (V14 "Metrics"; also shown when the vault can't be read, because they come from the event
// log), recent decisions with dates, recent session notes, a plain-text vault
// search, "What Mako is unsure of" (so a guess is never mistaken for a fact), and Topics with a
// box for "new topic: ..." and "close topic ...". Every line that has a file opens it (Obsidian for
// a vault note), and only on Blue's own click (isBlueClick: a real input event), never from code.
//
// A refusal is never an empty panel (docs/PLAN-1.1.md "S51 details", S82): "Vault not readable"
// with the path and the reason, and a button to choose the vault folder.
//
// Every value is untrusted text (it comes from Blue's notes and the agents' notes), so it reaches the
// DOM only through textContent and setAttribute on fixed attribute names, never as HTML.
//
// Dual browser-<script> / CommonJS module; tested in plain node (knows-panel.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccKnowsPanel = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const REASON_WORDS = Object.freeze({
    'vault-not-set': 'No vault folder is chosen yet.',
    'vault-not-readable': 'Vault not readable.',
    'vault-network-path': 'Vault not readable: it is a network or device path.',
    'vault-not-absolute': 'Vault not readable: the saved folder is not a full path.',
    'untrusted-sender': 'Refused: this page is not Mako\'s own.',
    'internal-error': 'Mako hit an error reading the vault.',
  });
  const STATE_WORDS = Object.freeze({ working: 'working', needs_you: 'needs you', waiting: 'waiting', done: 'done' });
  // A topic's session as Mako's start-up read it (topics.js withLedger over S76's recovery card).
  // Until S80 wires live panes into the card, start-up gives only "pane gone" or "not started".
  const LEDGER_WORDS = Object.freeze({
    resumed: 'running again',
    waiting_on_you: 'waiting on you',
    pane_gone: 'pane gone',
    not_started: 'not started',
    not_in_ledger: 'not on the restart card (it was not running when Mako last stopped)',
  });
  const LEDGER_MAX = 20; // topics.js MAX_SESSIONS
  const PHRASE_WORDS = Object.freeze({
    'not-a-topic-phrase': 'Type "new topic: <name>" or "close topic <name>".',
    'topic-name-invalid': 'That topic name needs a letter or digit, and at most 80 characters.',
    'topic-exists': 'That topic is already open.',
    'topic-not-found': 'No topic has that name.',
    'topic-already-closed': 'That topic is already closed.',
    'topic-write-failed': 'The topic note could not be written.',
    'topic-folder-refused': 'Mako/Topics in the vault is a link or not a folder, so Mako will not write there.',
    'too-many-topics': 'There are too many topics; close some first.',
  });

  // Blue's own input: a real event (isTrusted) of the type the control listens for, "click" for a
  // button and "submit" for a form, so an event with no type or another type never counts (#779,
  // like #714 on the cards).
  function isBlueClick(e, type = 'click') {
    return !!e && e.isTrusted === true && e.type === type;
  }

  function str(v, max) {
    const s = String(v == null ? '' : v);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  function h(doc, tag, cls, txt, attrs) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (txt !== undefined && txt !== null) el.textContent = txt;
    if (attrs) for (const k of Object.keys(attrs)) el.setAttribute(k, attrs[k]);
    return el;
  }

  function reasonWords(r) {
    const words = REASON_WORDS[r && r.reason] || `Refused (${str(r && r.reason, 60)}).`;
    return words;
  }

  // Why an Open or a folder choice failed, in words, shown where Blue clicked (never only in Logs).
  function failWords(what, r) {
    return `${what}: ${reasonWords(r)}${r && r.detail ? ` (${str(r.detail, 160)})` : ''}`;
  }

  // One line: its text, and an Open button when it has a link. The button acts only on Blue's click;
  // a failed open is written on the line itself.
  function line(doc, cls, text, link, handlers) {
    const li = h(doc, 'li', cls);
    li.appendChild(h(doc, 'span', 'mk-knows-text', text));
    if (typeof link === 'string' && link) {
      const b = h(doc, 'button', 'mk-btn mk-btn-ghost mk-knows-open', 'Open', { type: 'button', 'data-link': str(link, 1000), title: str(link, 300) });
      const fail = h(doc, 'span', 'mk-meta mk-shark-error mk-knows-open-note', '', { 'aria-live': 'polite' });
      b.addEventListener('click', (e) => {
        if (!isBlueClick(e) || !handlers || typeof handlers.onOpen !== 'function') return;
        fail.textContent = '';
        handlers.onOpen(link, e, (r) => { fail.textContent = r && r.ok === true ? '' : failWords('Did not open', r); });
      });
      li.appendChild(b);
      li.appendChild(fail);
    }
    return li;
  }

  function section(doc, title, id) {
    const s = h(doc, 'section', 'mk-knows-section', null, { 'data-section': id });
    s.appendChild(h(doc, 'h3', 'mk-overline', title));
    return s;
  }

  function list(doc, items, empty) {
    const ul = h(doc, 'ul', 'mk-knows-list');
    if (!items.length) ul.appendChild(h(doc, 'li', 'mk-meta', empty));
    for (const it of items) ul.appendChild(it);
    return ul;
  }

  // A whole dated note (the brief or the evening summary), every line in order: a heading stays a
  // heading, the first line carries the note's Open button, and a note past main's safety limit ends
  // with "N more lines, open the note" and the link, so a cut is never silent.
  function noteList(doc, n, empty, handlers) {
    const heads = new Set(Array.isArray(n.heads) ? n.heads : []);
    const lines = Array.isArray(n.lines) ? n.lines : [];
    const items = lines.map((l, i) => {
      const li = line(doc, heads.has(i) ? 'mk-knows-line mk-knows-heading' : 'mk-knows-line', l, i === 0 ? n.link : null, handlers);
      if (heads.has(i)) {
        const t = li.children[0]; // line()'s text span
        t.setAttribute('role', 'heading');
        t.setAttribute('aria-level', '4');
      }
      return li;
    });
    const more = Number.isInteger(n.more) && n.more > 0 ? n.more : 0;
    if (more) {
      const li = line(doc, 'mk-knows-line mk-knows-more', `${more} more line${more === 1 ? '' : 's'}, open the note`, n.link, handlers);
      li.setAttribute('data-knows-more', String(more));
      items.push(li);
    }
    return list(doc, items, empty);
  }

  // A topic's sessions and their state at Mako's start-up, one line each; an unreadable restart record
  // is named once on the topic. Nothing when the topic has no `ledger` (no sessions).
  function renderLedger(doc, led) {
    if (!led || typeof led !== 'object') return null;
    if (led.ok !== true) {
      return h(doc, 'p', 'mk-meta mk-shark-error mk-topic-ledger', `Its sessions' state after a restart can't be read: ${str(led.reason || 'unknown reason', 200)}`, { 'data-ledger': 'refused' });
    }
    const probs = Number.isInteger(led.problems) && led.problems > 0 ? led.problems : 0;
    const ul = h(doc, 'ul', 'mk-knows-list mk-topic-ledger', null, { 'aria-label': 'Sessions at Mako\'s start-up' });
    if (probs) {
      ul.appendChild(h(doc, 'li', 'mk-meta mk-shark-error', `The restart record has ${probs} damaged line${probs === 1 ? '' : 's'} (see the recovery card), so a session may be missing from it.`, { 'data-ledger': 'problems' }));
    }
    for (const s of (Array.isArray(led.sessions) ? led.sessions : []).slice(0, LEDGER_MAX)) {
      if (!s || typeof s !== 'object') continue;
      let words = LEDGER_WORDS[s.state] || `unknown state (${str(s.state, 40)})`;
      if (s.state === 'not_in_ledger' && probs) words = 'not on the restart card (it may have been on a damaged line)';
      const where = [s.lane_id ? `lane ${str(s.lane_id, 40)}` : null, s.pane_id ? `pane ${str(s.pane_id, 40)}` : null].filter(Boolean).join(', ');
      ul.appendChild(h(doc, 'li', 'mk-meta', `Session ${str(s.session_id, 9)}${where ? ` (${where})` : ''}, at Mako's start-up: ${words}`, { 'data-session-state': str(s.state, 40) }));
    }
    return ul;
  }

  // The Topics list, shared by the panel and the control room. `res` is topics.js list()'s result.
  function renderTopics(doc, res, handlers) {
    const wrap = h(doc, 'div', 'mk-topics');
    if (!res || res.ok !== true) {
      wrap.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Topics can't be read: ${reasonWords(res)}${res && res.detail ? ` (${str(res.detail, 160)})` : ''}`, { 'data-topics': 'refused' }));
    } else {
      const open = res.topics.filter((t) => t.state !== 'done');
      const items = open.map((t) => {
        const parts = [t.name, STATE_WORDS[t.state] || t.state];
        if (t.repo) parts.push(t.repo);
        if (t.next) parts.push(`next: ${t.next}`);
        if (t.holder) parts.push(`held by ${t.holder}`);
        parts.push(`${t.sessions.length} open session${t.sessions.length === 1 ? '' : 's'}`);
        const li = line(doc, 'mk-topic', parts.join(' · '), t.link, handlers);
        li.setAttribute('data-topic', str(t.slug, 80));
        const led = renderLedger(doc, t.ledger);
        if (led) li.appendChild(led);
        return li;
      });
      wrap.appendChild(list(doc, items, 'No open topics.'));
      const closed = res.topics.length - open.length;
      if (closed) wrap.appendChild(h(doc, 'p', 'mk-meta', `${closed} closed topic${closed === 1 ? '' : 's'} kept in the vault.`));
      for (const p of (res.problems || []).slice(0, 10)) wrap.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Couldn't read ${str(p.file, 200)}: ${str(p.detail, 160)}`, { 'data-problem': 'topic' }));
    }
    // "new topic: ..." and "close topic ...", typed. The box acts only on Blue's own submit.
    const form = h(doc, 'form', 'mk-topic-phrase', null, { 'aria-label': 'New or close a topic' });
    const input = h(doc, 'input', 'mk-topic-input', null, { type: 'text', maxlength: '400', placeholder: 'new topic: … or close topic …', 'aria-label': 'Topic phrase' });
    const go = h(doc, 'button', 'mk-btn', 'Go', { type: 'submit' });
    const note = h(doc, 'p', 'mk-meta mk-topic-note', '', { 'aria-live': 'polite' });
    form.appendChild(input);
    form.appendChild(go);
    form.appendChild(note);
    form.addEventListener('submit', (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (!isBlueClick(e, 'submit') || !handlers || typeof handlers.onPhrase !== 'function') return;
      handlers.onPhrase(String(input.value || ''), e, (r) => { note.textContent = phraseWords(r); if (r && r.ok) input.value = ''; });
    });
    wrap.appendChild(form);
    return wrap;
  }

  function phraseWords(r) {
    if (r && r.ok) {
      const name = r.topic && r.topic.name ? r.topic.name : 'the topic';
      if (r.action === 'close') return `Closed "${str(name, 80)}".`;
      return r.reopened ? `Opened "${str(name, 80)}" again.` : `New topic "${str(name, 80)}".`;
    }
    if (r && REASON_WORDS[r.reason]) return `${REASON_WORDS[r.reason]}${r.detail ? ` (${str(r.detail, 160)})` : ''}`;
    const w = PHRASE_WORDS[r && r.reason] || `Refused (${str(r && r.reason, 60)}).`;
    return r && r.detail && r.reason !== 'topic-name-invalid' ? `${w} (${str(r.detail, 160)})` : w;
  }

  function renderSearch(doc, res, handlers) {
    const wrap = h(doc, 'div', 'mk-knows-results');
    if (!res || res.ok !== true) {
      const words = res && res.reason === 'search-query-invalid' ? 'Type at least 2 characters.' : `Search refused: ${reasonWords(res)}`;
      wrap.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${words}${res && res.detail && res.reason !== 'search-query-invalid' ? ` (${str(res.detail, 160)})` : ''}`));
      return wrap;
    }
    const items = res.results.map((r) => line(doc, 'mk-knows-hit', `${r.folder ? `${r.folder}/` : ''}${r.title}${r.snippet ? `: ${r.snippet}` : ''}`, r.link, handlers));
    wrap.appendChild(list(doc, items, `Nothing found for "${str(res.query, 80)}".`));
    if (res.partial) wrap.appendChild(h(doc, 'p', 'mk-meta', `Search stopped early (${str(res.partial, 40)}); ${res.searched} notes searched.`));
    for (const p of (res.problems || []).slice(0, 5)) wrap.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Couldn't read ${str(p.file, 200)}: ${str(p.detail, 160)}`));
    return wrap;
  }

  // S84: words for each job's state (daily-notes.js status), as [{ text, error }]. A missing or
  // refused status is one error line, never nothing.
  const JOB_STATE_WORDS = Object.freeze({
    done: 'done', late: 'ran late (Mako was not running at its time)', 'done-github-error': 'written, but GitHub could not be read',
    waiting: 'not run yet', due: 'due now', running: 'running', retrying: 'GitHub could not be read, trying again', failed: 'failed', unreadable: 'its note can\'t be read',
  });
  function dailyLines(daily) {
    if (!daily || typeof daily !== 'object') return [{ text: 'Brief and summary: state unknown (daily-notes-missing).', error: true }];
    if (daily.ok !== true) return [{ text: `Brief and summary: not running (${str(daily.reason || 'unknown', 60)}${daily.detail ? `: ${str(daily.detail, 120)}` : ''}).`, error: true }];
    const out = [];
    for (const j of Array.isArray(daily.jobs) ? daily.jobs : []) {
      const known = Object.prototype.hasOwnProperty.call(JOB_STATE_WORDS, j.state);
      const words = known ? JOB_STATE_WORDS[j.state] : 'state unknown';
      const when = j.ranAt ? ` at ${str(j.ranAt, 16).slice(11)}` : '';
      const detail = j.detail ? ` (${str(j.detail, 120)})` : (j.github && j.github !== 'ok' ? ` (${str(j.github, 40)})` : '');
      out.push({ text: `${str(j.name, 40)} ${str(j.time, 5)}, ${str(j.date, 10)}: ${words}${when}${detail}.`, error: !known || ['failed', 'unreadable', 'done-github-error', 'retrying'].includes(j.state) });
    }
    const missed = Array.isArray(daily.missed) ? daily.missed : [];
    for (const id of ['brief', 'summary']) {
      const days = missed.filter((m) => m && m.id === id).map((m) => str(m.date, 10));
      if (days.length) out.push({ text: `${id === 'brief' ? 'Morning brief' : 'Evening summary'} missed (Mako was not running): ${days.join(', ')}.`, error: true });
    }
    if (!out.length) out.push({ text: 'Brief and summary: state unknown (no jobs listed).', error: true });
    return out;
  }

  // V14 "Metrics": the Composer's numbers so far (day-metrics.js soFar). The totals and any gap in the
  // log always show; each task and lane fold away under one line. A missing or odd result is one error
  // line, never nothing.
  function renderNumbers(doc, m) {
    const s = section(doc, 'The Composer\'s numbers', 'numbers');
    if (!m || !['head', 'tasks', 'gaps'].every((k) => Array.isArray(m[k])) || !m.head.length) {
      s.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', 'Unavailable (Mako sent no numbers).'));
      return s;
    }
    const rows = (lines, cls) => lines.map((l) => h(doc, 'li', cls, str(l, 1000)));
    s.appendChild(list(doc, [...rows(m.head, m.unread ? 'mk-meta mk-shark-error' : 'mk-meta'), ...rows(m.gaps, 'mk-meta mk-shark-error')], ''));
    if (m.tasks.length) {
      const fold = h(doc, 'details', 'mk-knows-fold');
      fold.appendChild(h(doc, 'summary', 'mk-meta', 'Each task and lane'));
      fold.appendChild(list(doc, rows(m.tasks, 'mk-meta'), ''));
      s.appendChild(fold);
    }
    return s;
  }

  // The whole panel. `res` is knows-read's result: { ok, knows, topics, daily, metrics } or a refusal (with metrics).
  function renderKnows(doc, res, handlers) {
    const panel = h(doc, 'div', 'mk-knows-panel');
    const head = h(doc, 'div', 'mk-knows-head');
    head.appendChild(h(doc, 'h2', 'mk-title', 'What Mako knows'));
    const close = h(doc, 'button', 'mk-btn mk-btn-ghost', 'Close', { type: 'button', 'aria-label': 'Close "What Mako knows"' });
    close.addEventListener('click', (e) => { if (handlers && typeof handlers.onClose === 'function') handlers.onClose(e); });
    head.appendChild(close);
    panel.appendChild(head);
    // The button and, after it, where a failed choice is written (the panel redraws on success).
    const choose = (label) => {
      const wrap = h(doc, 'span', 'mk-knows-choose');
      const b = h(doc, 'button', 'mk-btn', label || 'Choose vault folder', { type: 'button' });
      const fail = h(doc, 'span', 'mk-meta mk-shark-error mk-knows-choose-note', '', { 'aria-live': 'polite' });
      b.addEventListener('click', (e) => {
        if (!isBlueClick(e) || !handlers || typeof handlers.onChooseVault !== 'function') return;
        fail.textContent = '';
        handlers.onChooseVault(e, (r) => { fail.textContent = !r || r.ok === true || r.reason === 'cancelled' ? '' : failWords('The vault folder was not saved', r); });
      });
      wrap.appendChild(b);
      wrap.appendChild(fail);
      return wrap;
    };
    if (!res || res.ok !== true) {
      const r = res || { reason: 'internal-error' };
      const box = h(doc, 'div', 'mk-knows-refused', null, { 'data-knows': 'refused', role: 'alert' });
      box.appendChild(h(doc, 'p', 'mk-shark-error', reasonWords(r)));
      if (r.path) box.appendChild(h(doc, 'p', 'mk-meta', `Folder: ${str(r.path, 500)}`, { 'data-knows-path': '' }));
      if (r.detail) box.appendChild(h(doc, 'p', 'mk-meta', `Reason: ${str(r.detail, 200)}`, { 'data-knows-reason': '' }));
      box.appendChild(choose());
      panel.appendChild(box);
      if (r.metrics) panel.appendChild(renderNumbers(doc, r.metrics));
      return panel;
    }
    const k = res.knows;
    // Today's brief
    const brief = section(doc, 'Today\'s brief', 'brief');
    if (k.brief.state === 'ok') {
      brief.appendChild(noteList(doc, k.brief, 'The brief is empty.', handlers));
    } else if (k.brief.state === 'error') {
      brief.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Today's brief can't be read (${str(k.brief.detail, 160)}).`));
    } else {
      brief.appendChild(h(doc, 'p', 'mk-meta', `No brief yet today (${str(k.brief.date, 10)}). The brief is written at 7:30.`));
    }
    // S84: each job's state (done, late, failed with its reason, missed days), never left out.
    const jobs = h(doc, 'ul', 'mk-knows-list', null, { 'data-daily': '' });
    for (const d of dailyLines(res.daily)) jobs.appendChild(h(doc, 'li', d.error ? 'mk-meta mk-shark-error' : 'mk-meta', d.text));
    brief.appendChild(jobs);
    panel.appendChild(brief);
    // S84: the latest evening summary
    const sum = section(doc, 'Evening summary', 'summary');
    const sm = k.summary || { state: 'none' };
    if (sm.state === 'ok') {
      sum.appendChild(noteList(doc, sm, 'The summary is empty.', handlers));
    } else if (sm.state === 'error') {
      sum.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `The evening summary can't be read (${str(sm.detail, 160)}).`));
    } else {
      sum.appendChild(h(doc, 'p', 'mk-meta', 'No evening summary yet. It is written at 22:00.'));
    }
    panel.appendChild(sum);
    panel.appendChild(renderNumbers(doc, res.metrics));
    // This app's project folder in the vault (S48, D-169; issue #743): a folder not written yet or one
    // that can't be read is said in words in both of the sections it feeds, never an empty list.
    const proj = k.project || null;
    const projNote = (host) => {
      if (!proj || proj.state === 'ok') return;
      if (proj.state === 'none') {
        host.appendChild(h(doc, 'p', 'mk-meta', `No vault notes yet for ${str(proj.name, 64)}.`, { 'data-knows-project': 'none' }));
      } else {
        host.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${proj.name ? `The vault notes for ${str(proj.name, 64)}` : "This project's vault notes"} can't be read (${str(proj.detail, 160)}).`, { 'data-knows-project': 'error' }));
      }
    };
    // Recent decisions
    const dec = section(doc, 'Recent decisions', 'decisions');
    projNote(dec);
    dec.appendChild(list(doc, k.decisions.map((x) => line(doc, 'mk-knows-line', `${x.date} · ${x.text}`, x.link, handlers)), 'No decisions found.'));
    panel.appendChild(dec);
    // Recent session notes
    const ses = section(doc, 'Recent session notes', 'sessions');
    projNote(ses);
    ses.appendChild(list(doc, k.sessions.map((x) => line(doc, 'mk-knows-line', `${x.date ? `${x.date} · ` : ''}${x.title}${x.status ? ` · ${x.status}` : ''}`, x.link, handlers)), 'No session notes yet.'));
    panel.appendChild(ses);
    // What Mako is unsure of
    const uns = section(doc, 'What Mako is unsure of', 'unsure');
    uns.appendChild(list(doc, k.unsure.map((x) => line(doc, 'mk-knows-line mk-knows-unsure', x.text, x.link, handlers)), 'Nothing marked unsure.'));
    panel.appendChild(uns);
    // Topics
    const top = section(doc, 'Topics', 'topics');
    top.appendChild(renderTopics(doc, res.topics, handlers));
    panel.appendChild(top);
    // Search
    const srch = section(doc, 'Search the vault', 'search');
    const form = h(doc, 'form', 'mk-knows-search', null, { role: 'search', 'aria-label': 'Search the vault' });
    const input = h(doc, 'input', 'mk-knows-query', null, { type: 'search', maxlength: '200', placeholder: 'Plain text', 'aria-label': 'Search text' });
    form.appendChild(input);
    form.appendChild(h(doc, 'button', 'mk-btn', 'Search', { type: 'submit' }));
    const results = h(doc, 'div', 'mk-knows-results-host', null, { 'aria-live': 'polite' });
    form.addEventListener('submit', (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (!isBlueClick(e, 'submit') || !handlers || typeof handlers.onSearch !== 'function') return;
      handlers.onSearch(String(input.value || ''), e, (r) => { results.replaceChildren(renderSearch(doc, r, handlers)); });
    });
    srch.appendChild(form);
    srch.appendChild(results);
    panel.appendChild(srch);
    // Problems and limits, never hidden
    const probs = k.problems || [];
    for (const p of probs.slice(0, 10)) panel.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Couldn't read ${str(p.file, 200)}: ${str(p.detail, 160)}`, { 'data-problem': 'knows' }));
    const unlisted = Math.max(0, probs.length - 10) + (Number.isInteger(k.moreProblems) ? k.moreProblems : 0);
    if (unlisted) panel.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `And ${unlisted} more file${unlisted === 1 ? '' : 's'} that couldn't be read.`, { 'data-problem': 'more' }));
    if (k.partial) panel.appendChild(h(doc, 'p', 'mk-meta', `The lists stopped early (${str(k.partial, 120)}).`));
    const foot = h(doc, 'p', 'mk-meta mk-knows-foot', 'Read from your vault folder. ');
    foot.appendChild(choose('Change vault folder'));
    panel.appendChild(foot);
    return panel;
  }

  return { REASON_WORDS, PHRASE_WORDS, LEDGER_WORDS, JOB_STATE_WORDS, dailyLines, isBlueClick, renderKnows, renderTopics, renderSearch, phraseWords, reasonWords };
});
