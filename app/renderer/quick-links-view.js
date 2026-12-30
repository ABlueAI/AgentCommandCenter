'use strict';

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccQuickLinksView = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const SCHEMA_VERSION = 1;
  const MAX_ENTRIES = 12;
  const ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/;
  // Session S12's bundle. Fixed IDs let "Add Mako bundle" skip links already added; main still
  // validates every entry on Save (quick-links-policy.js, including its APP_LAUNCH_URLS list).
  // The "Starboard Platform" seed may already open Blue's business-platform login.
  const BUNDLE_ENTRIES = Object.freeze([
    Object.freeze({ id: 'ql-bundle-claude', label: 'Claude desktop', url: 'claude://claude.ai/new' }),
    Object.freeze({ id: 'ql-bundle-codex', label: 'Codex app', url: 'codex://threads/new' }),
    Object.freeze({ id: 'ql-bundle-prs', label: 'Mako PRs', url: 'https://github.com/ABlueAI/AgentCommandCenter/pulls' }),
    Object.freeze({ id: 'ql-bundle-board', label: 'Project board', url: 'https://github.com/users/ABlueAI/projects' }),
    Object.freeze({ id: 'ql-bundle-obsidian', label: 'Obsidian vault', url: 'obsidian://open' }),
    Object.freeze({ id: 'ql-bundle-hermes', label: 'Hermes docs', url: 'https://hermes-agent.nousresearch.com/docs/' }),
    Object.freeze({ id: 'ql-bundle-dodaios', label: 'Dodaios docs', url: 'https://github.com/Dodaios/Dodaios/tree/main/docs' }),
  ]);

  function boundedReason(value) {
    return typeof value === 'string' && /^[a-z0-9-]{1,64}$/.test(value) ? value : 'unknown-error';
  }

  // Plain words for the refusals Blue can meet; any other reason is shown by its code.
  const REASON_WORDS = Object.freeze({
    'invalid-json': 'it is not valid JSON',
    'invalid-utf8': 'it is not valid UTF-8 text',
    'config-too-large': 'it is too large',
    'config-not-object': 'it does not hold a Quick Links list',
    'config-unknown-field': 'it has a field Quick Links does not know',
    'version-mismatch': 'it is from a different Quick Links version',
    'entries-not-array': 'its list of links is not a list',
    'too-many-entries': `it has more than ${MAX_ENTRIES} links`,
    'entry-not-object': 'a link is not a label and address',
    'entry-unknown-field': 'a link has a field Quick Links does not know',
    'read-failed': 'it could not be read',
    'reparse-point-refused': 'it is a link to another file',
    'not-regular-file': 'it is not a plain file',
    'existing-config-invalid': 'it is damaged, so Save will not write over it',
    'write-failed': 'the file could not be written',
    'id-invalid': 'its ID is not valid',
    'id-too-long': 'its ID is too long',
    'duplicate-id': 'another link has the same ID',
    'label-invalid': 'the label is empty, has spaces at either end or holds a control character',
    'label-bidi-character': 'the label holds an invisible text-direction mark',
    'label-too-long': 'the label is longer than 80 characters',
    'url-not-string': 'the address is missing',
    'url-empty': 'the address is empty',
    'url-too-long': 'the address is longer than 2048 characters',
    'url-surrounding-whitespace': 'the address has spaces at either end',
    'url-control-character': 'the address holds a control character',
    'url-bidi-character': 'the address holds an invisible text-direction mark',
    'url-backslash': 'the address holds a backslash',
    'url-invalid-percent-encoding': 'the address has a broken % code',
    'url-encoded-control': 'the address hides a control character in a % code',
    'url-malformed': 'the address is not a full https:// or http:// address',
    'url-protocol-not-allowed': 'only https://, http:// and the Claude, Codex and Obsidian app links are allowed',
    'url-userinfo-not-allowed': 'the address holds a user name or password before the host',
    'url-host-required': 'the address has no host',
  });
  function reasonWords(reason) {
    const safe = boundedReason(reason);
    return REASON_WORDS[safe] || safe;
  }
  const SUCCESS_CLEAR_MS = 4000;
  // The store's own read and write refusals: the file may be fine, so it is not called damaged.
  const IO_REASONS = new Set(['read-failed', 'write-failed', 'reparse-point-refused', 'not-regular-file', 'existing-config-invalid']);

  function createQuickLinksView(deps) {
    const doc = deps && deps.document;
    const api = deps && deps.api;
    const log = (deps && deps.log) || (() => {});
    const setTimer = (deps && deps.setTimeout) || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = (deps && deps.clearTimeout) || ((handle) => clearTimeout(handle));
    let statusTimer = null;
    let presetTimer = null;
    const makeId = (deps && deps.makeId) || (() => {
      const uuid = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID().toLowerCase()
        : '';
      return uuid ? `ql-${uuid}` : '';
    });
    if (!doc || typeof doc.getElementById !== 'function') throw new Error('quick-links-view: document is required');
    if (!api || typeof api.list !== 'function' || typeof api.save !== 'function' || typeof api.open !== 'function') {
      throw new Error('quick-links-view: list/save/open API is required');
    }

    const state = { entries: [], draft: [], loadStatus: 'loading', managing: false, saving: false };
    const byId = (id) => doc.getElementById(id);
    const canEdit = () => state.loadStatus === 'ready' && state.managing && !state.saving;

    // A success message clears itself after a few seconds (transient); an error stays until the
    // next message replaces it.
    function setStatus(message, error, transient) {
      const node = byId('quickLinksStatus');
      if (statusTimer !== null) { clearTimer(statusTimer); statusTimer = null; }
      node.textContent = message;
      node.classList.toggle('ql-error', error === true);
      node.setAttribute('role', error ? 'alert' : 'status');
      if (transient === true && error !== true && message) {
        statusTimer = setTimer(() => {
          statusTimer = null;
          if (node.textContent === message) node.textContent = '';
        }, SUCCESS_CLEAR_MS);
      }
    }
    // Blue's own typed label, quoted into the message without invisible direction or control
    // marks, so the sentence around it reads in order.
    function quotedLabel(label) {
      const clean = typeof label === 'string' ? label.replace(/[\p{Bidi_Control}\p{Cc}]/gu, '').trim() : '';
      return clean ? `"${clean.slice(0, 80)}"` : 'with no label';
    }
    function fileText(file) {
      if (!file || typeof file.name !== 'string' || typeof file.folder !== 'string') return '';
      return `${file.name.slice(0, 260)} in ${file.folder.slice(0, 1024)}`;
    }
    function failureMessage(operation, result) {
      const reason = result && result.error;
      const safe = boundedReason(reason);
      const file = fileText(result && result.file);
      if (operation === 'Save' && result && Number.isInteger(result.index)
          && result.index >= 0 && result.index < state.draft.length) {
        const entry = state.draft[result.index];
        return `Not saved: link ${result.index + 1} (${quotedLabel(entry.label)}) was refused, because ${reasonWords(safe)}. Nothing was changed.`;
      }
      if (file) {
        // Only a file whose text can't be parsed or fails the rules is called damaged; a file that
        // couldn't be read or written (locked, a link, not a plain file) may be fine.
        if (IO_REASONS.has(safe)) {
          return `${operation} refused: the Quick Links file ${file} can't be used, because ${reasonWords(safe)}. Nothing was changed; Mako leaves that file as it is.`;
        }
        const where = result && Number.isInteger(result.index) && result.index >= 0 && result.index < MAX_ENTRIES
          ? `link ${result.index + 1} in it was refused, because ${reasonWords(safe)}`
          : `${reasonWords(safe)}`;
        return `${operation} refused: the Quick Links file ${file} is damaged: ${where}. Nothing was changed; Mako leaves that file as it is.`;
      }
      const words = reasonWords(safe);
      return words === safe ? `${operation} refused — ${safe}.` : `${operation} refused: ${words} (${safe}).`;
    }
    function announceFailure(operation, reason, result) {
      const safe = boundedReason(reason);
      setStatus(failureMessage(operation, { ...(result || {}), error: reason }), true);
      log(`[quick-links-ui] operation=${operation.toLowerCase()} result=refused reason=${safe}\n`);
    }

    function makeButton(text, className) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = text;
      return button;
    }

    async function openById(id) {
      let result;
      try { result = await api.open(id); }
      catch { announceFailure('Open', 'ipc-failed'); return false; }
      if (!result || !result.ok) { announceFailure('Open', result && result.error, result); return false; }
      setStatus('Opened.', false, true);
      log('[quick-links-ui] operation=open result=ok\n');
      return true;
    }

    function renderList() {
      const host = byId('quickLinksList');
      host.textContent = '';
      byId('quickLinksManage').disabled = state.loadStatus !== 'ready';
      if (state.loadStatus === 'failed') return;
      if (state.loadStatus === 'loading') {
        const pending = doc.createElement('div'); pending.className = 'ql-empty'; pending.textContent = 'Loading…';
        host.appendChild(pending); return;
      }
      if (state.entries.length === 0) {
        const empty = doc.createElement('div'); empty.className = 'ql-empty'; empty.textContent = 'No Quick Links configured.';
        host.appendChild(empty); return;
      }
      for (const entry of state.entries) {
        const button = makeButton(entry.label, 'action ql-open');
        button.setAttribute('data-link-id', entry.id);
        button.onclick = () => { openById(entry.id); };
        host.appendChild(button);
      }
    }

    function updateDraft(id, patch) {
      if (!canEdit()) return false;
      const entry = state.draft.find((candidate) => candidate.id === id);
      if (!entry) return false;
      if (patch && typeof patch.label === 'string') entry.label = patch.label;
      if (patch && typeof patch.url === 'string') entry.url = patch.url;
      return true;
    }

    function removeDraft(id) {
      if (!canEdit()) return false;
      const before = state.draft.length;
      state.draft = state.draft.filter((entry) => entry.id !== id);
      const at = [...byId('quickLinksRows').children].findIndex((row) => row.children[2].contains(doc.activeElement));
      renderEditor();
      // The rows are drawn anew, so the cursor goes to the Remove button that took this one's place.
      if (at >= 0) {
        const rows = byId('quickLinksRows').children;
        (rows.length ? rows[Math.min(at, rows.length - 1)].children[2] : byId('quickLinksAdd')).focus();
      }
      return state.draft.length !== before;
    }

    // Puts the cursor in one field of the editor: 0 is the label, 1 the address.
    function focusField(index, field) {
      const row = byId('quickLinksRows').children[index];
      if (row) row.children[field].focus();
    }
    // False once Blue has clicked somewhere else, such as a pane, while a save was under way: his keys
    // stay there.
    function cursorIsOurs() {
      const at = doc.activeElement;
      return !at || at === doc.body || byId('quickLinksEditor').contains(at);
    }
    // Enter in a label or an address does the same as Save Changes; held down, it saves once.
    function saveOnEnter(event) {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) save();
    }

    // The cursor moves to these buttons by itself, so a key still held down must not press them too.
    function ignoreHeldEnter(event) {
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    }

    function renderEditor() {
      const host = byId('quickLinksRows');
      host.textContent = '';
      for (const entry of state.draft) {
        const row = doc.createElement('div'); row.className = 'ql-edit-row';
        const label = doc.createElement('input');
        label.type = 'text'; label.value = entry.label; label.maxLength = 80;
        label.setAttribute('aria-label', 'Quick Link label'); label.placeholder = 'Label';
        label.oninput = () => { updateDraft(entry.id, { label: label.value }); };
        label.onkeydown = saveOnEnter;
        const url = doc.createElement('input');
        url.type = 'url'; url.value = entry.url; url.maxLength = 2048;
        url.setAttribute('aria-label', `${entry.label || 'Quick Link'} URL`); url.placeholder = 'https://…';
        url.spellcheck = false; url.autocomplete = 'off';
        url.oninput = () => { updateDraft(entry.id, { url: url.value }); };
        url.onkeydown = saveOnEnter;
        const remove = makeButton('Remove', 'ghost ql-remove');
        remove.setAttribute('aria-label', `Remove ${entry.label || 'Quick Link'}`);
        remove.onclick = () => { removeDraft(entry.id); };
        remove.onkeydown = ignoreHeldEnter;
        row.appendChild(label); row.appendChild(url); row.appendChild(remove); host.appendChild(row);
      }
      updateEditorControls();
    }

    function updateEditorControls() {
      const locked = !canEdit();
      const atCapacity = state.draft.length >= MAX_ENTRIES;
      byId('quickLinksAdd').disabled = locked || atCapacity;
      byId('quickLinksAddBundle').disabled = locked || atCapacity;
      byId('quickLinksSave').disabled = locked;
      byId('quickLinksCancel').disabled = locked;
      for (const row of byId('quickLinksRows').children) {
        for (const control of row.children) control.disabled = locked;
      }
    }

    function setManaging(enabled) {
      state.managing = enabled === true;
      byId('quickLinksList').classList.toggle('hidden', state.managing);
      byId('quickLinksManage').classList.toggle('hidden', state.managing);
      byId('quickLinksEditor').classList.toggle('hidden', !state.managing);
    }

    function startManage() {
      if (state.loadStatus !== 'ready' || state.managing) return;
      state.draft = state.entries.map((entry) => ({ ...entry }));
      setManaging(true);
      renderEditor();
      setStatus('Edit links, then Save Changes or Cancel.', false);
    }
    function cancel() {
      if (!canEdit()) return;
      state.draft = [];
      setManaging(false);
      updateEditorControls();
      byId('quickLinksManage').focus();
      setStatus('', false);
    }
    function add() {
      if (!canEdit()) return false;
      if (state.draft.length >= MAX_ENTRIES) { announceFailure('Add', 'too-many-entries'); return false; }
      const id = makeId();
      if (typeof id !== 'string' || id.length > 64 || !ID_PATTERN.test(id)
          || state.draft.some((entry) => entry.id === id)) {
        announceFailure('Add', 'id-generation-failed'); return false;
      }
      state.draft.push({ id, label: '', url: '' });
      renderEditor();
      focusField(state.draft.length - 1, 0);
      return true;
    }

    // Adds the bundle links the draft doesn't already have (same ID or same URL), in order, up to
    // the entry cap. Nothing is stored until Save Changes.
    function addBundle() {
      if (!canEdit()) return 0;
      const missing = BUNDLE_ENTRIES.filter((link) => !state.draft.some(
        (entry) => entry.id === link.id || entry.url === link.url));
      if (missing.length === 0) { setStatus('The Mako bundle is already in your links.', false, true); return 0; }
      const room = MAX_ENTRIES - state.draft.length;
      const added = missing.slice(0, Math.max(0, room));
      for (const link of added) state.draft.push({ ...link });
      renderEditor();
      if (added.length < missing.length) {
        setStatus(`Added ${added.length} of ${missing.length} bundle links: the limit is ${MAX_ENTRIES} links. Remove some, then add the bundle again.`, true);
        log(`[quick-links-ui] operation=add-bundle result=refused reason=too-many-entries count=${added.length}\n`);
        return added.length;
      }
      setStatus(`Added ${added.length} bundle link${added.length === 1 ? '' : 's'}. Save Changes to keep them.`, false);
      return added.length;
    }

    async function save() {
      if (!canEdit()) return false;
      // Normalization is a UI convenience only; main parses, bounds, and validates independently.
      const config = {
        schemaVersion: SCHEMA_VERSION,
        entries: state.draft.map((entry) => ({
          id: entry.id,
          label: typeof entry.label === 'string' ? entry.label.trim() : entry.label,
          url: typeof entry.url === 'string' ? entry.url.trim() : entry.url,
        })),
      };
      let text;
      try { text = JSON.stringify(config); }
      catch { announceFailure('Save', 'serialization-failed'); return false; }
      const from = doc.activeElement;
      state.saving = true;
      updateEditorControls();
      setStatus('Saving Quick Links…', false);
      let result;
      try { result = await api.save(text); }
      catch { result = { error: 'ipc-failed' }; }
      state.saving = false;
      if (!result || !result.ok || !result.config || !Array.isArray(result.config.entries)) {
        updateEditorControls();
        announceFailure('Save', result && result.error, result);
        // The fields were locked while saving, which drops the cursor: it goes to what was refused,
        // or back where it was when the reason isn't about one link.
        if (cursorIsOurs()) {
          if (result && Number.isInteger(result.index)) focusField(result.index, /^label-/.test(result.error) ? 0 : 1);
          else if (from && byId('quickLinksEditor').contains(from)) from.focus();
        }
        return false;
      }
      state.entries = result.config.entries.map((entry) => ({ ...entry }));
      state.draft = [];
      const ours = cursorIsOurs();
      setManaging(false);
      renderList();
      if (ours) byId('quickLinksManage').focus();
      setStatus('Quick Links saved.', false, true);
      log(`[quick-links-ui] operation=save result=ok count=${state.entries.length}\n`);
      return true;
    }

    async function loadPresets() {
      const host = byId('quickLinksPresets');
      const status = byId('quickLinksPresetsStatus');
      host.textContent = '';
      status.textContent = '';
      let result;
      try { result = await api.listPresets(); }
      catch { result = { error: 'ipc-failed' }; }
      if (!result?.ok) {
        const safe = boundedReason(result?.error);
        status.textContent = `Firefox presets unavailable — ${safe}.`;
        log(`[quick-links-ui] operation=presets-list result=refused reason=${safe}\n`);
        return;
      }
      for (const preset of result.presets) {
        const button = makeButton(preset.label, 'action ql-open');
        button.onclick = async () => {
          button.disabled = true;
          let opened;
          try { opened = await api.openPreset(preset.id); }
          catch { opened = { error: 'ipc-failed' }; }
          button.disabled = false;
          if (opened?.ok) {
            status.textContent = 'Firefox launch requested.';
            if (presetTimer !== null) clearTimer(presetTimer);
            presetTimer = setTimer(() => {
              presetTimer = null;
              if (status.textContent === 'Firefox launch requested.') status.textContent = '';
            }, SUCCESS_CLEAR_MS);
            log('[quick-links-ui] operation=preset-open result=ok\n');
          } else {
            const safe = boundedReason(opened?.error);
            if (presetTimer !== null) { clearTimer(presetTimer); presetTimer = null; }
            status.textContent = `Firefox preset refused — ${safe}.`;
            log(`[quick-links-ui] operation=preset-open result=refused reason=${safe}\n`);
          }
        };
        host.appendChild(button);
      }
    }

    async function load() {
      state.loadStatus = 'loading';
      renderList();
      updateEditorControls();
      setStatus('Loading Quick Links…', false);
      if (typeof api.listPresets === 'function') await loadPresets();
      let result;
      try { result = await api.list(); }
      catch { result = { error: 'ipc-failed' }; }
      if (!result || !result.ok || !result.config || !Array.isArray(result.config.entries)) {
        state.loadStatus = 'failed';
        state.entries = [];
        renderList();
        announceFailure('List', result && result.error, result);
        return false;
      }
      state.entries = result.config.entries.map((entry) => ({ ...entry }));
      state.loadStatus = 'ready';
      renderList();
      updateEditorControls();
      setStatus('', false);
      log(`[quick-links-ui] operation=list result=ok count=${state.entries.length}\n`);
      return true;
    }

    function mount() {
      byId('quickLinksManage').onclick = () => startManage();
      byId('quickLinksManage').onkeydown = ignoreHeldEnter;
      byId('quickLinksAdd').onclick = () => add();
      byId('quickLinksAdd').onkeydown = ignoreHeldEnter;
      byId('quickLinksAddBundle').onclick = () => { addBundle(); };
      byId('quickLinksSave').onclick = () => { save(); };
      byId('quickLinksSave').onkeydown = ignoreHeldEnter;
      byId('quickLinksCancel').onclick = () => cancel();
      renderList();
      updateEditorControls();
    }

    return {
      mount, load, startManage, cancel, add, addBundle, save, openById, updateDraft, removeDraft,
      snapshot: () => ({
        entries: state.entries.map((entry) => ({ ...entry })),
        draft: state.draft.map((entry) => ({ ...entry })),
        loaded: state.loadStatus === 'ready',
        managing: state.managing,
      }),
    };
  }

  return { createQuickLinksView, boundedReason, reasonWords, REASON_WORDS, SCHEMA_VERSION, MAX_ENTRIES, BUNDLE_ENTRIES };
});
