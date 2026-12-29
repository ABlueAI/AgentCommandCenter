'use strict';
// S97: the brain tab's "Workers' own words" card. Mako keeps a worker's own words away from the
// Composer; here Blue can open and read them. Each held value is one row with a button; the words are
// fetched only on Blue's own click and are drawn as text only (textContent), never as markup.
//
// The card is updated in place: a refresh adds and removes rows and never closes one he has open.
//
// Dual browser-<script> / CommonJS module; tested in plain node (held-words-card.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccHeldWordsCard = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  // Kept equal to app/composer/held-words.js WORD_SOURCES (the test checks both lists).
  const SOURCE_WORDS = Object.freeze({
    receipt: 'its report', receipt_reason: 'why its report could not be read', pane_message: 'its last message',
    ask: 'its question', codex_finding: 'a Codex finding', vault_note: 'a vault note', status_reason: 'the reason for its state',
  });
  const REFUSED = Object.freeze({
    unknown_variable: 'Mako no longer keeps these words.',
    not_started: 'The Composer is not running, so its held words can\'t be opened.',
    'not-blue': 'Only your own click opens these words.',
  });
  const ABOUT = 'Kept away from the Composer. Written by a worker, not checked by Mako.';
  const ABOUT_NOTES = 'Kept away from the Composer. Written by a worker or from your vault, not checked by Mako.';
  const MAX_DEPTH = 8;

  // Characters that draw nothing or turn text around (a worker could hide or reverse words with
  // them) are written out by their code, so what Blue reads is what is there.
  const visible = (s) => String(s).replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => (c === '\n' || c === '\t' ? c : `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`));
  const label = (k) => { const w = visible(k).replace(/_/g, ' '); return w.charAt(0).toUpperCase() + w.slice(1); };

  function lines(value, depth) {
    const pad = '  '.repeat(depth);
    if (value === null || typeof value !== 'object') return visible(value).split('\n').map((l) => pad + l);
    if (depth >= MAX_DEPTH) return visible(JSON.stringify(value)).split('\n').map((l) => pad + l);
    const out = [];
    for (const [k, v] of Object.entries(value)) {
      const isList = Array.isArray(value);
      const name = isList ? '-' : `${label(k)}:`;
      const empty = v !== null && typeof v === 'object' && !Object.keys(v).length;
      const inner = empty ? [`${pad}  none`] : lines(v, depth + 1);
      if (empty || v === null || typeof v !== 'object') {
        out.push(`${pad}${name} ${inner[0].trimStart()}`, ...inner.slice(1));
      } else if (isList) out.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
      else out.push(`${pad}${name}`, ...inner);
    }
    return out;
  }

  /** The held value as plain lines: Mako stores a report as JSON, which is no way to read it. Text
   *  that isn't a JSON object or list is shown as it came. */
  function readable(content) {
    let v;
    try { v = JSON.parse(content); } catch { return visible(content); }
    if (v === null || typeof v !== 'object' || !Object.keys(v).length) return visible(content);
    // Nested too deep to lay out: shown as it came, never left out.
    try { return lines(v, 0).join('\n'); } catch { return visible(content); }
  }

  function el(doc, tag, className, text, attrs) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = String(text);
    for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
    return n;
  }
  const clock = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  /** deps: open({ caller_id, variable_id }) -> { ok, content } or { ok: false, code } (cc.composerOpenHeld);
   *  isBlueClick(event); log(line). Answers { el, update(answer), fail() }. */
  function createHeldWordsCard(doc, deps) {
    const card = el(doc, 'section', 'mk-card mk-held-card', null, { 'aria-label': 'Workers\' own words' });
    card.hidden = true;
    card.appendChild(el(doc, 'h3', 'mk-card-title', 'Workers\' own words'));
    const about = el(doc, 'p', 'mk-meta', ABOUT);
    card.appendChild(about);
    const list = el(doc, 'ul', 'mk-held-list');
    card.appendChild(list);
    const note = el(doc, 'p', 'mk-meta mk-held-note', '', { 'aria-live': 'polite' });
    card.appendChild(note);
    const rows = new Map(); // caller + reference -> the row's element

    function row(e) {
      const li = el(doc, 'li', 'mk-held-row');
      const from = e.source === 'vault_note' ? visible(e.note) : e.lane_id; // a note has a path, not a lane
      const head = el(doc, 'div', 'mk-held-head');
      head.appendChild(el(doc, 'span', 'mk-meta', [from, SOURCE_WORDS[e.source] || 'its words', clock(e.at)].filter(Boolean).join(' · ')));
      const btn = el(doc, 'button', 'mk-btn', 'Read', { type: 'button', 'aria-expanded': 'false', 'aria-label': `Read the words of ${from}` });
      head.appendChild(btn);
      li.appendChild(head);
      const words = el(doc, 'pre', 'mk-held-words', '', { tabindex: '0' });
      words.hidden = true;
      li.appendChild(words);
      const said = el(doc, 'p', 'mk-meta mk-shark-error', '', { 'aria-live': 'polite' });
      said.hidden = true;
      li.appendChild(said);
      let busy = false;
      const refuse = (code) => {
        said.textContent = Object.prototype.hasOwnProperty.call(REFUSED, code) ? REFUSED[code] : 'These words could not be opened. Logs say why.';
        said.hidden = false;
      };
      btn.addEventListener('click', async (ev) => {
        if (!deps.isBlueClick(ev)) { refuse('not-blue'); return; }
        if (busy) return;
        said.hidden = true;
        if (!words.hidden) {
          words.hidden = true;
          words.textContent = ''; // the words leave the page with the row closed
          btn.textContent = 'Read';
          btn.setAttribute('aria-expanded', 'false');
          return;
        }
        busy = true;
        try {
          const res = await deps.open({ caller_id: e.caller_id, variable_id: e.variable_id });
          if (!res || res.ok !== true || typeof res.content !== 'string') { refuse(res && res.code); return; }
          words.textContent = readable(res.content);
          words.hidden = false;
          btn.textContent = 'Hide';
          btn.setAttribute('aria-expanded', 'true');
        } catch (err) {
          // The kind only: an error's own text could quote the worker.
          deps.log(`[brain] REFUSED: a worker's held words could not be opened (${(err && err.name) || 'Error'})\n`);
          refuse('open_failed');
        } finally { busy = false; }
      });
      return li;
    }

    function update(answer) {
      if (!answer || answer.ok !== true || !Array.isArray(answer.held)) { fail(); return false; }
      const keep = new Set();
      let before = list.firstChild;
      for (const e of answer.held) {
        const key = `${e.caller_id}\u0000${e.variable_id}`;
        keep.add(key);
        let li = rows.get(key);
        if (!li) { li = row(e); rows.set(key, li); }
        if (li === before) before = before.nextSibling;
        else list.insertBefore(li, before);
      }
      for (const [key, li] of rows) if (!keep.has(key)) { li.remove(); rows.delete(key); }
      about.textContent = answer.held.some((e) => e.source === 'vault_note') ? ABOUT_NOTES : ABOUT;
      note.textContent = answer.dropped > 0 ? `${answer.dropped} older ${answer.dropped === 1 ? 'one is' : 'ones are'} no longer listed.` : '';
      card.hidden = !rows.size;
      return true;
    }
    // The list can't be read: said on the card, and the rows he has stay.
    function fail() {
      note.textContent = 'The list of held words can\'t be read right now. Logs say why.';
      card.hidden = false;
    }
    return { el: card, update, fail };
  }

  return { createHeldWordsCard, readable, SOURCE_WORDS };
});
