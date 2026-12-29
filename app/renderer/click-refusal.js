'use strict';
// A refused click shows its reason beside the control Blue clicked, and the old value stays
// showing (worker D's checked fixes, item 3a, 2026-12-25). The projects folder, the Gemini key's
// Save and Clear, and the agent token's Clear each run through one of the functions here, so the
// tests drive the same code the buttons do. Workspace buttons with no repo chosen say "Pick a repo
// first", as New agent does. The New agent window keeps Tab inside it, and Esc closes it unless an
// agent is being created (docs/DESIGN-BRIEF-1.1.md 3.6). No IPC of its own, no innerHTML: text only.
// A key or token is never put in a status line or the log: the reason is cut, cleaned and, when
// the secret is known, redacted.
((global) => {
  const MAX_REASON = 200;
  const PICK_REPO_FIRST = 'Pick a repo first (set your projects root with 📁).';

  // -> a short, one-line reason; 'unknown error' when there is none.
  function reasonOf(value, secret) {
    let text = '';
    if (typeof value === 'string') text = value;
    else if (value && typeof value.error === 'string') text = value.error;
    else if (value && typeof value.message === 'string') text = value.message;
    // Electron wraps a rejected invoke: "Error invoking remote method 'x': Error: <reason>".
    text = text.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(?:Error:\s*)+/, '');
    if (typeof secret === 'string' && secret) text = text.split(secret).join('[redacted]');
    text = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
    if (text.length > MAX_REASON) text = `${text.slice(0, MAX_REASON - 1)}…`;
    return text || 'unknown error';
  }

  function show(status, text) {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('error', true);
    status.classList.remove('hidden');
  }

  function clear(status) {
    if (!status) return;
    status.textContent = '';
    status.classList.toggle('error', false);
    status.classList.add('hidden');
  }

  // 📁: pick a projects folder, save it, then list its repos. A failed pick or save leaves the old
  // folder (and its repo list) in place and says why beside the button.
  async function changeProjectsRoot({ pickFolder, saveRoot, refresh, status, log }) {
    clear(status);
    let dir;
    try { dir = await pickFolder(); } catch (e) {
      const why = reasonOf(e);
      show(status, `Folder not changed: ${why}.`);
      log(`[settings] could not open the folder picker: ${why}\n`);
      return { ok: false, reason: 'picker-failed' };
    }
    if (!dir) return { ok: false, reason: 'cancelled' };
    try { await saveRoot(dir); } catch (e) {
      const why = reasonOf(e);
      show(status, `Folder not changed: ${why}.`);
      log(`[settings] the projects folder was not saved: ${why}\n`);
      return { ok: false, reason: 'save-failed' };
    }
    await refresh();
    return { ok: true };
  }

  // Gemini key Save: the input keeps what was typed after a refusal, so it can be fixed.
  async function saveSecret({ input, store, status, onSaved, log, tag }) {
    const value = input.value.trim();
    if (!value) { input.focus(); return { ok: false, reason: 'empty' }; }
    let r;
    try { r = await store(value); } catch (e) { r = { ok: false, error: reasonOf(e, value) }; }
    if (r && r.ok) {
      input.value = '';
      clear(status);
      onSaved();
      return { ok: true };
    }
    const why = reasonOf(r, value);
    show(status, `Not saved: ${why}.`);
    log(`[${tag}] save failed: ${why}\n`);
    input.focus();
    return { ok: false, reason: 'refused' };
  }

  // Clear a stored key or token: a refusal keeps the "stored" line as it was and says why there.
  async function clearSecret({ remove, status, onCleared, log, tag }) {
    let r;
    try { r = await remove(); } catch (e) { r = { ok: false, error: reasonOf(e) }; }
    if (r && r.ok) { clear(status); onCleared(); return { ok: true }; }
    const why = reasonOf(r);
    show(status, `Not cleared: ${why}.`);
    log(`[${tag}] clear failed: ${why}\n`);
    return { ok: false, reason: 'refused' };
  }

  // VS Code, Terminal and GitHub with no repo chosen: say so, as New agent does.
  function needRepo(repo, alertFn) {
    if (repo) return true;
    alertFn(PICK_REPO_FIRST);
    return false;
  }

  const FOCUSABLE = 'button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])';

  // Skips disabled controls, anything inside a .hidden block, and the contents of a closed
  // <details> (its own <summary> stays reachable).
  function usable(el) {
    if (!el || el.disabled) return false;
    if (typeof el.closest !== 'function') return true;
    if (el.closest('.hidden')) return false;
    const shut = el.closest('details:not([open])');
    if (shut && !(el.tagName === 'SUMMARY' && el.parentElement === shut)) return false;
    return true;
  }

  // The New agent window's keys, for window's capture phase so nothing behind it sees them.
  // Esc closes it (and never reaches the pane behind); while an agent is being created Esc is
  // swallowed and does nothing. Tab and Shift+Tab wrap around the window's own controls.
  function createModalKeys({ root, isOpen, isBusy, close, doc }) {
    return function onKeydown(e) {
      if (!isOpen()) return false;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!isBusy()) close();
        return true;
      }
      if (e.key !== 'Tab') return false;
      const list = Array.from(root.querySelectorAll(FOCUSABLE)).filter(usable);
      e.stopImmediatePropagation();
      if (!list.length) { e.preventDefault(); return true; }
      const at = list.indexOf(doc.activeElement);
      // A focused control inside the window that the list doesn't name keeps the browser's own Tab.
      if (at === -1 && doc.activeElement && typeof root.contains === 'function' && root.contains(doc.activeElement)) return true;
      let next = null;
      if (e.shiftKey) { if (at <= 0) next = list[list.length - 1]; }
      else if (at === -1 || at === list.length - 1) next = list[0];
      if (next) { e.preventDefault(); next.focus(); }
      return true;
    };
  }

  const api = { reasonOf, show, clear, changeProjectsRoot, saveSecret, clearSecret, needRepo, createModalKeys, PICK_REPO_FIRST, MAX_REASON };
  global.ccClickRefusal = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
