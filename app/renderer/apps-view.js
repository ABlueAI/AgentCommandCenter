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
  const CONNECTORS_URL = 'https://claude.ai/customize/connectors';
  const NO_PANE = 'No apps pane is open, so no pane has these apps. Click Open apps pane to use them.';
  const PANE_CLOSED = 'The apps pane is closed, so its apps are off.';
  const PANE_OPEN = 'Apps pane open; its header names the apps that are on. Close it to turn them off.';
  // After a window reload main still runs the apps pane, but this window has no tile for it.
  const PANE_RUNNING = 'An apps pane of this project is still running in Mako. Untick its apps to close it.';
  // Only Google Drive needs a folder link: with Canva alone ticked, the screen asks for none.
  const APPS_OFF = 'Apps are off. Tick an app and click Open apps pane. Google Drive also asks for the link of its drafts folder. Any order works.';

  function clean(text, max) {
    const s = typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /**
   * deps: { document, api: { get(repo), save(req) }, getRepo(), openPane(repo), closePanes(ids),
   *         openLink(url), log(line) }
   * Elements (index.html): #appsProject, #appsList, #appsDriveFolder (the Drive link and its label),
   * #appsDriveLink, #appsPaneOpen, #appsStatus, #appsConnectorsLink.
   */
  function createAppsView(deps) {
    const doc = deps.document;
    const el = (id) => doc.getElementById(id);
    let saved = { apps: [], driveFolderId: null };
    let loadedFor = null;
    let busyFor = null; // the project whose save is waiting for main, or null
    // The apps panes this window opened and that are still open: pane id -> project. Only for what
    // the screen says; main alone decides what a pane may use.
    const openPanes = new Map();
    const openFor = (repo) => [...openPanes.values()].some((r) => r === repo);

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
      if (!list || typeof list.querySelectorAll !== 'function') return [];
      return Array.from(list.querySelectorAll('input[type="checkbox"]')).filter((b) => b.checked).map((b) => b.getAttribute('data-app'));
    }

    // The Drive folder field shows only while Google Drive is ticked (worker E's queue, 2026-12-24:
    // "stop asking for the Google Drive link and folder when only Canva is ticked"). A saved link
    // is kept, unseen, while Drive is unticked, so ticking it again brings the link back.
    function showDriveFolder() {
      const box = el('appsDriveFolder');
      if (box) box.hidden = !ticked().includes(DRIVE_APP);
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
      showDriveFolder();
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
      // A ticked box means "allowed in an apps pane", never "on": after a restart, or once the last
      // apps pane is closed, the screen says no pane has them (Mako main's test, 2026-12-23).
      if (res.state === 'ok' || res.state === 'none') {
        if (!saved.apps.length) status(APPS_OFF);
        else if (openFor(repo)) status(PANE_OPEN);
        else status(res.paneOpen === true ? PANE_RUNNING : NO_PANE);
      }
      else status(res.notice || 'The saved choice could not be read; tick the apps again.', 'warn');
    }

    // While Google Drive is unticked its field is hidden, so its text is never what is saved or
    // compared: the saved link is (review run 1 on PR #926). A wrong link left in the hidden field
    // then can't refuse a Canva tick with a message about a field Blue can't see.
    function linkToSend() {
      const link = el('appsDriveLink');
      if (!ticked().includes(DRIVE_APP)) return folderLink(saved.driveFolderId);
      return link ? link.value : '';
    }

    function linkChanged() {
      const link = el('appsDriveLink');
      return !!link && linkToSend().trim() !== folderLink(saved.driveFolderId);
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
      showDriveFolder();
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
      const sent = { apps: ticked(), link: link ? link.value : '', driveFolderLink: linkToSend() };
      let res;
      try {
        res = await deps.api.save({ repo, apps: sent.apps, driveFolderLink: sent.driveFolderLink });
      } catch { res = { ok: false, error: 'Mako could not save the choice.' }; }
      if (busyFor === repo) busyFor = null;
      // The screen shows another project now: its saved choice was read for it, so this answer,
      // which belongs to the project it was sent for, changes nothing there (Codex's P2 on 8d7e8ee2).
      if (repo !== loadedFor) return !!(res && res.ok === true);
      setEnabled(true);
      if (!res || res.ok !== true) {
        const refused = (res && res.error) || 'Mako could not save the choice.';
        status(refused, 'error');
        // A refused link (main names the field, worker F item 2: a wrong link used to wipe his ticks
        // and the link) keeps what Blue ticked and typed on screen to correct. Any other refusal (a
        // click that wasn't his, an app Mako doesn't know) shows the saved choice again, so the
        // screen never shows a choice main didn't save.
        const keepInputs = !!res && res.field === 'driveFolderLink';
        const keepTicks = new Set(sent.apps);
        const keepLink = sent.link;
        await refresh();
        // The reload failed (its own error stays) or another project is on screen now.
        if (repo !== loadedFor) return false;
        if (keepInputs) {
          const list = el('appsList');
          const boxes = list ? Array.from(list.querySelectorAll('input[type="checkbox"]')) : [];
          for (const box of boxes) box.checked = keepTicks.has(box.getAttribute('data-app'));
          const again = el('appsDriveLink');
          if (again) again.value = keepLink;
        }
        status(refused, 'error');
        return false;
      }
      saved = { apps: res.apps.filter((a) => a.ticked).map((a) => a.id), driveFolderId: res.driveFolderId || null };
      if (link) link.value = folderLink(saved.driveFolderId);
      // Main has already closed every open apps pane of this project that had an app now unticked
      // (its list first, then its process); the window closes their tiles and the screen says so.
      const closed = Array.isArray(res.closedPanes) ? res.closedPanes.filter((id) => typeof id === 'string') : [];
      for (const id of closed) openPanes.delete(id);
      if (closed.length && typeof deps.closePanes === 'function') {
        try { deps.closePanes(closed); } catch { if (deps.log) deps.log('[apps] a closed apps pane\'s tile could not be removed\n'); }
      }
      const paneWord = closed.length === 1 ? 'its open apps pane was' : `its ${closed.length} open apps panes were`;
      if (!saved.apps.length) {
        status(closed.length ? `Saved. Apps are off for this project, and ${paneWord} closed.` : 'Saved. Apps are off for this project.', 'ok');
      } else if (closed.length) {
        status(`Saved. ${closed.length === 1 ? 'The open apps pane had' : 'The open apps panes had'} an app you unticked, so Mako closed ${closed.length === 1 ? 'it' : 'them'}. Open a new one to use the rest.`, 'ok');
      } else {
        status(openFor(repo) ? 'Saved. The open apps pane keeps the apps and Drive folder it started with; open a new one to use the change.' : 'Saved. Open an apps pane to use them.', 'ok');
      }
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
      if (res && res.ok === true) {
        if (typeof res.id === 'string') openPanes.set(res.id, repo);
        if (repo === loadedFor) status(PANE_OPEN, 'ok');
      }
      else status((res && res.error) || 'The apps pane did not open.', 'error');
    }

    // An apps pane closed or exited: its apps are off (main removed its list). The screen says so
    // once the project has no apps pane left open.
    function paneClosed(id) {
      const repo = openPanes.get(id);
      if (repo === undefined) return false;
      openPanes.delete(id);
      if (repo === loadedFor && !openFor(repo)) status(saved.apps.length ? `${PANE_CLOSED} ${NO_PANE}` : PANE_CLOSED);
      return true;
    }

    function mount() {
      const connectors = el('appsConnectorsLink');
      if (connectors) {
        connectors.addEventListener('click', (e) => {
          if (e && typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof deps.openLink !== 'function') { status(`Open ${CONNECTORS_URL} in your browser.`, 'warn'); return; }
          Promise.resolve(deps.openLink(CONNECTORS_URL)).then((r) => {
            if (!r || r.ok !== true) status(`Mako couldn't open the link: open ${CONNECTORS_URL} in your browser.`, 'error');
          }, () => status(`Mako couldn't open the link: open ${CONNECTORS_URL} in your browser.`, 'error'));
        });
      }
      const openBtn = el('appsPaneOpen');
      const link = el('appsDriveLink');
      if (openBtn) openBtn.addEventListener('click', () => { void open(); });
      if (link) link.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } });
      // The controls start disabled in index.html; refresh() turns them on once main has answered.
      // Mount can run after the first refresh, so it never turns them off again.
    }

    return { mount, refresh, save, open, ticked, onTick, paneClosed };
  }

  const api = { APPS_OFF, CONNECTORS_URL, DRIVE_APP, DRIVE_FOLDER_URL, NEXT_LINK, NO_PANE, PANE_CLOSED, PANE_OPEN, PANE_RUNNING, createAppsView };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccAppsView = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
