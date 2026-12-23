((global) => {
  'use strict';
  // S96: the "Connected apps" screen in the sidebar, for the selected project: one tick box per app
  // Mako knows (S99's connector-policy), the Drive folder drafts go to, and one button, "Open apps
  // pane". Every pane is apps off; this button is the only way to open one with apps on.
  //
  // Main decides everything: it saves a change only after a real click or Enter in this window,
  // reads the saved choice itself when the pane opens, and refuses with a plain sentence that this
  // screen shows. App labels and notices come from main and reach the DOM only as textContent.
  // IIFE: classic <script> files share one global scope.

  const DRIVE_FOLDER_URL = 'https://drive.google.com/drive/folders/';
  const DRIVE_APP = 'google-drive';
  const NEXT_LINK = 'Next: paste the link of the Drive folder drafts go to, then click Open apps pane.';
  const MAX_TEXT = 300;

  function clean(text, max) {
    const s = typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /**
   * deps: { document, api: { get(repo), save(req) }, getRepo(), openPane(repo), log(line) }
   * Elements (index.html): #appsProject, #appsList, #appsDriveLink, #appsPaneOpen, #appsStatus.
   */
  function createAppsView(deps) {
    const doc = deps.document;
    const el = (id) => doc.getElementById(id);
    let saved = { apps: [], driveFolderId: null };
    let loadedFor = null;
    let busyFor = null; // the project whose save is waiting for main, or null

    function status(text, kind) {
      const box = el('appsStatus');
      if (!box) return;
      box.textContent = clean(text, MAX_TEXT);
      box.className = `apps-status${kind ? ` apps-status-${kind}` : ''}`;
    }

    function setEnabled(on) {
      const open = el('appsPaneOpen');
      const link = el('appsDriveLink');
      if (open) open.disabled = !on;
      if (link) link.disabled = !on;
      const list = el('appsList');
      const boxes = list && typeof list.querySelectorAll === 'function' ? list.querySelectorAll('input[type="checkbox"]') : null;
      if (boxes && typeof boxes.length === 'number') for (const box of Array.from(boxes)) box.disabled = !on;
    }

    function ticked() {
      const list = el('appsList');
      if (!list) return [];
      return Array.from(list.querySelectorAll('input[type="checkbox"]')).filter((b) => b.checked).map((b) => b.getAttribute('data-app'));
    }

    function folderLink(id) {
      return typeof id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(id) ? DRIVE_FOLDER_URL + id : '';
    }

    function renderApps(apps) {
      const list = el('appsList');
      if (!list) return;
      list.textContent = '';
      for (const app of Array.isArray(apps) ? apps : []) {
        if (!app || typeof app.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(app.id)) continue;
        const row = doc.createElement('label');
        row.className = 'apps-row';
        const box = doc.createElement('input');
        box.type = 'checkbox';
        box.checked = app.ticked === true;
        box.setAttribute('data-app', app.id);
        box.addEventListener('change', () => { void onTick(); });
        const name = doc.createElement('span');
        name.className = 'apps-name';
        name.textContent = clean(app.label, 40);
        row.appendChild(box);
        row.appendChild(name);
        list.appendChild(row);
      }
    }

    async function refresh() {
      const repo = deps.getRepo();
      const project = el('appsProject');
      if (project) project.textContent = repo ? `For ${clean(repo.split(/[\\/]/).pop(), 60)}` : 'Select a project first.';
      loadedFor = null;
      if (!repo) { renderApps([]); setEnabled(false); status(''); return; }
      let res;
      try { res = await deps.api.get(repo); } catch { res = { ok: false, error: 'Mako could not read the saved choice.' }; }
      if (repo !== deps.getRepo()) return;
      if (!res || res.ok !== true) {
        renderApps([]); setEnabled(false);
        status((res && res.error) || 'Mako could not read the saved choice.', 'error');
        return;
      }
      loadedFor = repo;
      saved = { apps: res.apps.filter((a) => a.ticked).map((a) => a.id), driveFolderId: res.driveFolderId || null };
      renderApps(res.apps);
      const link = el('appsDriveLink');
      if (link) link.value = folderLink(saved.driveFolderId);
      setEnabled(busyFor !== repo);
      if (res.state === 'ok' || res.state === 'none') status(saved.apps.length ? '' : 'Apps are off. Tick an app, paste the Drive folder link and click Open apps pane, in any order.');
      else status(res.notice || 'The saved choice could not be read; tick the apps again.', 'warn');
    }

    function linkChanged() {
      const link = el('appsDriveLink');
      return !!link && link.value.trim() !== folderLink(saved.driveFolderId);
    }

    function linkText() {
      const link = el('appsDriveLink');
      return link ? link.value.trim() : '';
    }

    function ticksChanged() {
      const now = ticked().slice().sort().join(',');
      return now !== saved.apps.slice().sort().join(',');
    }

    // Blue's first use, 2026-12-22: ticking Google Drive before pasting its folder link was refused
    // and the box unticked, and paste then Open found nothing ticked. Now any order works: a tick
    // that still needs the folder link waits on the screen (nothing is sent), and Open saves the
    // ticks and the link together first.
    function needsLink() {
      return ticked().includes(DRIVE_APP) && !linkText();
    }

    async function onTick() {
      if (!loadedFor || busyFor === loadedFor) return false;
      if (needsLink()) {
        status(NEXT_LINK, 'hint');
        return false;
      }
      return save();
    }

    async function save() {
      const repo = loadedFor;
      if (!repo || busyFor === repo) return false;
      busyFor = repo;
      // The boxes, the link and the button stay disabled until main answers, so a second change
      // can't be made and dropped while this save runs (Codex's P2 on PR #750). Another project
      // selected meanwhile gets its own controls; this save's answer then never touches its screen.
      setEnabled(false);
      const link = el('appsDriveLink');
      let res;
      try {
        res = await deps.api.save({ repo, apps: ticked(), driveFolderLink: link ? link.value : '' });
      } catch { res = { ok: false, error: 'Mako could not save the choice.' }; }
      if (busyFor === repo) busyFor = null;
      // The screen shows another project now: its saved choice was read for it, so this answer,
      // which belongs to the project it was sent for, changes nothing there (Codex's P2 on 8d7e8ee2).
      if (repo !== loadedFor) return !!(res && res.ok === true);
      setEnabled(true);
      if (!res || res.ok !== true) {
        const refused = (res && res.error) || 'Mako could not save the choice.';
        status(refused, 'error');
        // Reload the saved choice, then show the refusal again: refresh() sets its own status.
        await refresh();
        status(refused, 'error');
        return false;
      }
      saved = { apps: res.apps.filter((a) => a.ticked).map((a) => a.id), driveFolderId: res.driveFolderId || null };
      if (link) link.value = folderLink(saved.driveFolderId);
      status(saved.apps.length ? 'Saved. Open an apps pane to use them.' : 'Saved. Apps are off for this project.', 'ok');
      return true;
    }

    async function open() {
      const repo = loadedFor;
      if (!repo) return;
      if (needsLink()) { status(NEXT_LINK, 'hint'); return; }
      // Edited ticks or folder link are saved first (the same click allows one save and one open).
      if ((linkChanged() || ticksChanged()) && !(await save())) return;
      if (repo !== loadedFor) return; // another project was selected while the link was saved
      status('Opening the apps pane…');
      let res;
      try { res = await deps.openPane(repo); } catch { res = { ok: false, error: 'The apps pane did not open.' }; }
      if (res && res.ok === true) status('Apps pane open; its header names the apps that are on. Close it to turn them off.', 'ok');
      else status((res && res.error) || 'The apps pane did not open.', 'error');
    }

    function mount() {
      const openBtn = el('appsPaneOpen');
      const link = el('appsDriveLink');
      if (openBtn) openBtn.addEventListener('click', () => { void open(); });
      if (link) link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } });
      // The controls start disabled in index.html; refresh() turns them on once main has answered.
      // Mount can run after the first refresh, so it never turns them off again.
    }

    return { mount, refresh, save, open, ticked, onTick };
  }

  const api = { DRIVE_APP, DRIVE_FOLDER_URL, NEXT_LINK, createAppsView };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccAppsView = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
