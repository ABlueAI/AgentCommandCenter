'use strict';
// S79: the safe phrase in the app's own window (docs/COMPOSER-V1.md "The safe phrase").
//
//   mountSettingsBox(doc, host, api, log)   the Settings page's "Safe phrase" box: its state, the
//       first set (two entries), and "Set a new one" after Windows Hello
//   askForLane(doc, api, scope, label)      the app's phrase window for one lane (a modal dialog in
//       Mako's own window, never a pane); resolves { ok, code, reason }. S81's plan card calls it
//       when a Tier 3 lane waits for the phrase.
//
// Typed only: every phrase field takes typing and deleting, and refuses paste, drop, dictation,
// autofill, and any insert that doesn't follow a real key press (typedOnlyAllows). Mako's own
// dictation never targets a text field (stt-target-lock.js: panes only). Limits: Windows' own voice
// typing (Win+H) arrives as key presses and can't be told apart; a script in Mako's own page could
// still set a field's value, but no pane can run one there. The phrase
// goes to main once and is cleared from the field at once; it is never logged, shown or kept here.
// Pure helpers (statusText, resultText, typedOnlyAllows) are tested in safe-phrase-view.test.js.
((global) => {
  // inputType values that come from typing or deleting at the keyboard (Input Events Level 2).
  const TYPED = new Set([
    'insertText', 'insertCompositionText', 'insertFromComposition', 'deleteCompositionText',
    'deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward',
    'deleteSoftLineBackward', 'deleteSoftLineForward', 'deleteHardLineBackward', 'deleteHardLineForward',
  ]);
  // An insert also needs a real key press just before it (msSinceKey: ms since the field's last
  // trusted keydown), because a script's execCommand('insertText') arrives as a trusted insertText.
  const KEY_WINDOW_MS = 1000;
  function typedOnlyAllows(ev, msSinceKey) {
    if (!ev || ev.isTrusted !== true || typeof ev.inputType !== 'string' || !TYPED.has(ev.inputType)) return false;
    if (ev.inputType.startsWith('insert')) return Number.isFinite(msSinceKey) && msSinceKey >= 0 && msSinceKey <= KEY_WINDOW_MS;
    return true;
  }

  function time(ms) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function statusText(st) {
    if (!st || st.ok !== true) return { tone: 'bad', text: `Safe phrase status not available: ${st && st.reason ? st.reason : 'unknown error'}. Tier 3 is refused.` };
    if (st.state === 'not_set') return { tone: 'warn', text: 'No safe phrase is set. Tier 3 lanes are refused until you set one here.' };
    if (st.state === 'ok' && st.lockedUntil) return { tone: 'warn', text: `Set. Locked after three wrong tries, until ${time(st.lockedUntil)}.` };
    if (st.state === 'ok') return { tone: 'ok', text: 'Set, and stored only as a hash in Windows-protected storage.' };
    return { tone: 'bad', text: `Tier 3 is refused: ${st.reason || st.state}. Set a new phrase after Windows Hello.` };
  }

  function resultText(r, what) {
    if (r && r.ok === true) return { ok: true, text: what === 'approve' ? 'Approved for this lane, once.' : 'Safe phrase set.' };
    const reason = r && typeof r.reason === 'string' && r.reason ? r.reason : 'unknown error';
    if (r && r.code === 'locked' && r.lockedUntil) return { ok: false, text: `Locked after three wrong tries, until ${time(r.lockedUntil)}.` };
    if (r && r.code === 'wrong_phrase' && Number.isInteger(r.triesLeft)) return { ok: false, text: `That is not the safe phrase (${r.triesLeft} ${r.triesLeft === 1 ? 'try' : 'tries'} left).` };
    return { ok: false, text: `Not done: ${reason}.` };
  }

  function el(doc, tag, props, kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') n.textContent = v;
      else if (k === 'className') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const c of kids || []) n.appendChild(c);
    return n;
  }

  // A password field that takes typing only.
  function phraseField(doc, id, label) {
    const input = el(doc, 'input', { id, type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': label, 'data-typed-only': 'true' });
    let lastKey = -Infinity;
    input.addEventListener('keydown', (ev) => { if (ev.isTrusted) lastKey = Date.now(); });
    input.addEventListener('beforeinput', (ev) => { if (!typedOnlyAllows(ev, Date.now() - lastKey)) ev.preventDefault(); });
    // execCommand fires no beforeinput, only input: anything that got past puts the last typed value
    // back.
    let typed = '';
    input.addEventListener('input', (ev) => {
      if (typedOnlyAllows(ev, Date.now() - lastKey)) typed = input.value;
      else input.value = typed;
    });
    for (const t of ['paste', 'drop', 'dragover', 'copy', 'cut', 'contextmenu']) input.addEventListener(t, (ev) => ev.preventDefault());
    input.clearPhrase = () => { input.value = ''; typed = ''; };
    return input;
  }

  function mountSettingsBox(doc, host, api, log) {
    while (host.firstChild) host.removeChild(host.firstChild);
    const status = el(doc, 'p', { className: 'mk-meta', role: 'status', 'aria-live': 'polite', id: 'makoSafePhraseStatus' });
    const a = phraseField(doc, 'makoSafePhraseNew', 'New safe phrase');
    const b = phraseField(doc, 'makoSafePhraseAgain', 'The safe phrase again');
    const setBtn = el(doc, 'button', { className: 'mk-btn mk-btn-primary', type: 'button', id: 'makoSafePhraseSet', text: 'Set the phrase' });
    const resetBtn = el(doc, 'button', { className: 'mk-btn', type: 'button', id: 'makoSafePhraseReset', text: 'Set a new one (Windows Hello)' });
    const result = el(doc, 'p', { className: 'mk-meta', role: 'status', 'aria-live': 'polite', id: 'makoSafePhraseResult' });
    host.appendChild(el(doc, 'p', { className: 'mk-meta', text: 'Tier 3 lanes (credentials, killing processes, network listeners, CI, .claude/, payments, client data) wait for this phrase. Type it only here and in Mako\'s own phrase window: never in a chat, the talk box, a pane or the vault. Mako keeps only a hash of it.' }));
    host.appendChild(status);
    host.appendChild(el(doc, 'label', { className: 'mk-check', for: 'makoSafePhraseNew', text: 'Phrase ' }, [a]));
    host.appendChild(el(doc, 'label', { className: 'mk-check', for: 'makoSafePhraseAgain', text: 'Again ' }, [b]));
    host.appendChild(setBtn);
    host.appendChild(resetBtn);
    host.appendChild(result);

    async function refresh() {
      let st;
      try { st = await api.safePhraseStatus(); } catch { st = { ok: false, reason: 'the status check failed' }; }
      const s = statusText(st);
      status.textContent = s.text;
      status.setAttribute('data-tone', s.tone);
      // The first set needs no Hello; once one is set (or the stored one is unusable), a new one does.
      const first = !!st && st.ok === true && st.state === 'not_set';
      setBtn.hidden = !first;
      resetBtn.hidden = first;
      if (st && st.ok !== true) log('[safe-phrase] status not available\n');
    }
    async function submit(fn, what) {
      const p = a.value; const c = b.value;
      a.clearPhrase(); b.clearPhrase();
      if (!p) { result.textContent = 'Type the phrase twice first.'; a.focus(); return; }
      setBtn.disabled = true; resetBtn.disabled = true;
      result.textContent = what === 'reset' ? 'Waiting for Windows Hello…' : 'Saving…';
      let r;
      try { r = await fn(p, c); } catch { r = { ok: false, reason: 'the request failed' }; }
      const t = resultText(r, what);
      result.textContent = t.text;
      setBtn.disabled = false; resetBtn.disabled = false;
      await refresh();
    }
    setBtn.addEventListener('click', () => submit(api.safePhraseSet, 'set'));
    resetBtn.addEventListener('click', () => submit(api.safePhraseReset, 'reset'));
    refresh();
    return { refresh };
  }

  // One lane's approval, asked in Mako's own window. Only Blue's typing can answer it.
  function askForLane(doc, api, scope, label) {
    return new Promise((resolve) => {
      const dlg = el(doc, 'dialog', { className: 'mk-settings', id: 'makoSafePhraseAsk', 'aria-labelledby': 'makoSafePhraseAskTitle' });
      const input = phraseField(doc, 'makoSafePhraseAskInput', 'Safe phrase');
      const ok = el(doc, 'button', { className: 'mk-btn mk-btn-primary', type: 'button', text: 'Approve this lane' });
      const cancel = el(doc, 'button', { className: 'mk-btn', type: 'button', text: 'Cancel' });
      const msg = el(doc, 'p', { className: 'mk-meta', role: 'status', 'aria-live': 'polite' });
      dlg.appendChild(el(doc, 'h2', { className: 'mk-title', id: 'makoSafePhraseAskTitle', text: 'Safe phrase for a Tier 3 lane' }));
      dlg.appendChild(el(doc, 'p', { className: 'mk-meta', text: `${String(label || 'This lane').slice(0, 200)}. One approval covers this lane once; a restart asks again.` }));
      dlg.appendChild(input);
      dlg.appendChild(ok);
      dlg.appendChild(cancel);
      dlg.appendChild(msg);
      doc.body.appendChild(dlg);
      let settled = false;
      const close = (r) => { if (settled) return; settled = true; input.clearPhrase(); try { dlg.close(); } catch { /* already closed */ } dlg.remove(); resolve(r); };
      cancel.addEventListener('click', () => close({ ok: false, code: 'cancelled', reason: 'cancelled' }));
      dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close({ ok: false, code: 'cancelled', reason: 'cancelled' }); });
      async function go() {
        const p = input.value; input.clearPhrase();
        if (ok.disabled) return; // Enter does no more than the button
        if (!p) { input.focus(); return; }
        ok.disabled = true;
        let r;
        try { r = await api.safePhraseApprove(scope, p); } catch { r = { ok: false, reason: 'the request failed' }; }
        ok.disabled = false;
        const t = resultText(r, 'approve');
        if (r && r.ok === true) { close(r); return; }
        msg.textContent = t.text;
        if (r && (r.code === 'locked' || r.code === 'phrase_check_unavailable' || r.code === 'invalid_scope' || r.code === 'lane_moved_on')) { ok.disabled = true; } // lane_moved_on: this window still names the old lane
        else input.focus();
      }
      ok.addEventListener('click', go);
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') go(); });
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
      input.focus();
    });
  }

  const api = { typedOnlyAllows, statusText, resultText, mountSettingsBox, askForLane, TYPED_INPUT_TYPES: [...TYPED] };
  global.ccSafePhraseView = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
