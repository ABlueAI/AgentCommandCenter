'use strict';
// S96: THE APPS PANE, main's side. Everything about one apps pane except the PTY itself, which
// main.js spawns (apps-pane-open). Dependencies are injected so every refusal can be tested without
// Electron, a real Claude Code or a real connector.
//
// Who can open one: only Blue, with a real click (or Enter or Space) in Mako's own window. Main
// records real input from the window's `input-event` (input the operating system delivered, which a
// script in the page can't fake) and each gesture opens at most one pane, within GESTURE_MS. The
// window sends only the repository; main checks it is the selected project, reads the saved choice
// itself (S99's connector-profiles) and builds the launch (connector-launch.appsPaneLaunch). The
// Composer, dispatch, runners and every pane's agent have no way in: pty-start refuses the field,
// and none of them can make a real input event.
//
// Fail closed: a damaged or missing choice, no ticked app, a missing guard or node, a Claude Code
// older than connector-launch.MIN_CLAUDE_VERSION (or one whose version can't be read), or a folder
// Mako can't make outside every repository refuses, with one plain sentence. So does a trust entry
// Mako can't write (Claude Code would ask "do you trust this folder?" on every opening otherwise).

const path = require('node:path');

const GESTURE_MS = 3000;
const PANE_KEY = /^apps-pty[0-9]{1,6}$/; // 'apps-' + main's pane id (pty-reserve: 'pty<n>')
const REQUEST_KEYS = ['repo', 'cols', 'rows'];
const SAVE_KEYS = ['repo', 'apps', 'driveFolderLink'];
const LINK_FIELD = 'driveFolderLink';

class AppsPaneRefusal extends Error {}
// `field` names the one input a refusal is about (only 'driveFolderLink' today), so the Connected
// apps screen keeps what Blue ticked and typed for a wrong link, and redraws the saved choice for
// every other refusal (worker F item 2).
function refuse(message, field) {
  const error = new AppsPaneRefusal(message);
  if (field) error.field = field;
  throw error;
}

function exactKeys(value, keys) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(value, k));
}

function createAppsPane(deps) {
  const {
    userDataDir, profiles, policy, connectorLaunch, fsx, sha256, randomHex,
    guardSource, resolveNode, resolveClaude, readClaudeVersion, trustFolder,
    selectedRepo, projectsRoot, platform = process.platform, now = () => Date.now(),
  } = deps;
  const fold = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const root = path.join(userDataDir, 'connected-apps');
  const storeDir = root; // S99's profiles live here (docs/CONNECTED-APPS.md section 1)
  const liveDir = path.join(root, 'live'); // pane lists and guard copies, removed when a pane closes
  const roomsDir = path.join(root, 'rooms'); // each apps pane's own empty working folder
  const logsDir = path.join(root, 'logs'); // the guard's log lines, kept
  const open = new Map(); // pane key -> { created, project, profile, apps, closing }
  let lastInput = null;
  // Per saved choice (profileKey below): how many saves have begun or ended, and how many are still running.
  // A pane that starts while a save runs, or across one, refuses: it may have read the old choice,
  // and the save's close pass can't see a pane that isn't in `open` yet (final security check on
  // PR #750, 5f6e0658: an app unticked while its apps pane was still starting stayed on).
  const saveCount = new Map();
  const savesRunning = new Map();
  const bump = (m, k, by) => { const n = (m.get(k) || 0) + by; if (n) m.set(k, n); else m.delete(k); };

  function within(child, parent) {
    const c = fold(path.resolve(child));
    const p = fold(path.resolve(parent));
    return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
  }

  // ---- the gesture ------------------------------------------------------------------------------
  // `input` is Electron's input-event object for Mako's own window.
  function noteInput(input) {
    if (!input || typeof input !== 'object') return;
    const key = typeof input.key === 'string' ? input.key : '';
    // Windows delivers a real key press as `rawKeyDown` (then `char`); `keyDown` is what CDP sends.
    const mouse = input.type === 'mouseUp';
    const real = mouse
      || ((input.type === 'keyDown' || input.type === 'rawKeyDown') && (key === 'Enter' || key === ' ' || input.keyCode === 'Enter' || input.keyCode === 'Space' || input.keyCode === 'Return'));
    if (real) lastInput = { time: now(), used: new Set(), mouse };
  }
  // One gesture allows one save and one open (the button saves an edited folder link, then opens).
  // The gesture is window-wide: any real mouse release, Enter or Space in Mako's window in the last
  // 3 seconds, typing in a terminal pane included. Opening the pane needs a mouse release, so typing
  // alone never opens it (review run 1 on PR #750).
  function takeGesture(purpose) {
    const g = lastInput;
    if (purpose !== 'save' && purpose !== 'open') return false;
    if (!g || g.used.has(purpose) || now() - g.time > GESTURE_MS || now() < g.time) return false;
    if (purpose === 'open' && !g.mouse) return false;
    g.used.add(purpose);
    return true;
  }

  // ---- the project ------------------------------------------------------------------------------
  // `reading`: the screen may read the choice of any project folder in the projects root while the
  // new selection is still being saved; a save or an open needs the selected project itself.
  function checkRepo(repo, reading = false) {
    if (typeof repo !== 'string' || !repo || repo.length > 1000 || /[\0\r\n]/.test(repo) || !path.isAbsolute(repo)) {
      refuse('Mako needs the selected project to open the apps pane.');
    }
    const selected = selectedRepo();
    let real;
    let realSelected;
    try {
      real = fsx.realpathSync(repo);
      realSelected = selected ? fsx.realpathSync(selected) : null;
      if (!fsx.statSync(real).isDirectory()) refuse("The project folder isn't a folder.");
    } catch (error) {
      if (error instanceof AppsPaneRefusal) throw error;
      refuse("Mako couldn't find the project folder.");
    }
    if (realSelected && fold(real) === fold(realSelected)) return real;
    if (reading) {
      let realRoot = null;
      try { realRoot = projectsRoot() ? fsx.realpathSync(projectsRoot()) : null; } catch { realRoot = null; }
      if (realRoot && within(real, realRoot) && fold(real) !== fold(realRoot)) return real;
    }
    refuse('The apps pane opens only for the project selected in Mako.');
  }

  // The key of the saved choice a project folder reads: S99 keys it by the repository's main working
  // tree, so every worktree of one repository shares one choice. Closing panes and the save race are
  // matched on this key, not on the folder, so unticking an app in one worktree also ends the apps
  // panes open in its sibling worktrees (Codex's P2 on PR #750, 681ce33). Fails closed: a folder
  // whose repository git can't name gets no pane and no save.
  function profileKey(project) {
    let dir;
    try { dir = profiles.getProjectDir(project); } catch { dir = null; }
    if (typeof dir !== 'string' || !dir) refuse("Mako couldn't tell which repository this project is in, so nothing changed.");
    return fold(path.resolve(dir));
  }

  function knownApps(ticked) {
    return policy.APPS.map((app) => ({ id: app.id, label: app.label, ticked: ticked.includes(app.id) }));
  }

  async function getChoice(repo) {
    try {
      const project = checkRepo(repo, true);
      const profile = await profiles.loadProfile({ storeDir, projectPath: project });
      return {
        ok: true,
        state: profile.state,
        notice: profile.notice,
        apps: knownApps(profile.apps),
        driveFolderId: profile.driveFolderId,
        // Whether an apps pane of this project is still open in main, so a reloaded window, which
        // has lost its tiles, doesn't say no pane is open (review run 9 on PR #750).
        paneOpen: (() => {
          let key = null;
          try { key = profileKey(project); } catch { key = null; }
          return [...open.values()].some((e) => !e.closing && (e.project === fold(project) || (key !== null && e.profile === key)));
        })(),
      };
    } catch (error) {
      return { ok: false, error: plain(error) };
    }
  }

  async function saveChoice(req) {
    try {
      if (!takeGesture('save')) refuse('Only your own click in Mako changes which apps a project may use.');
      if (!exactKeys(req, SAVE_KEYS)) refuse('Mako got a malformed choice, so nothing was saved.');
      const project = checkRepo(req.repo);
      if (!Array.isArray(req.apps) || req.apps.length > policy.APPS.length || !req.apps.every((id) => policy.getApp(id))) {
        refuse("Mako doesn't know one of those apps, so nothing was saved.");
      }
      const apps = [...new Set(req.apps)];
      let driveFolderId = null;
      if (typeof req.driveFolderLink !== 'string' || req.driveFolderLink.length > 500) refuse('The Drive folder link is not valid.', LINK_FIELD);
      if (req.driveFolderLink.trim()) {
        driveFolderId = connectorLaunch.driveFolderIdFromLink(req.driveFolderLink);
        if (!driveFolderId) refuse("That isn't a Google Drive folder link. Paste the link of the folder drafts go to.", LINK_FIELD);
      }
      if (apps.includes('google-drive') && !driveFolderId) refuse('Google Drive needs the link of the folder drafts go to.', LINK_FIELD);
      const key = profileKey(project);
      bump(saveCount, key, 1);
      bump(savesRunning, key, 1);
      try {
        await profiles.saveProfile({ storeDir, projectPath: project, apps, driveFolderId });
      } finally {
        bump(savesRunning, key, -1);
        bump(saveCount, key, 1);
      }
      // Off means off (Mako main's test, 2026-12-23: an open apps pane kept Drive after its box was
      // unticked). Every open apps pane of this project that has an app the new choice leaves out is
      // named here; main closes each (its list goes first, so the guard refuses at once, then its
      // process), and the screen says so. No pop-up question.
      // That includes the panes of the project's other worktrees, which read the same choice.
      const closePanes = [];
      for (const [paneKey, entry] of open) {
        if (entry.closing || entry.profile !== key) continue;
        if (!entry.apps.some((id) => !apps.includes(id))) continue;
        entry.closing = true;
        closePanes.push(paneKey);
      }
      return { ok: true, apps: knownApps(apps), driveFolderId, closePanes };
    } catch (error) {
      if (error instanceof AppsPaneRefusal && error.field === LINK_FIELD) return { ok: false, error: plain(error), field: LINK_FIELD };
      return { ok: false, error: plain(error) };
    }
  }

  // ---- one pane ---------------------------------------------------------------------------------
  function checkRequest(req) {
    if (!exactKeys(req, REQUEST_KEYS)) refuse('Mako got a malformed request, so the apps pane stays closed.');
    for (const k of ['cols', 'rows']) {
      if (!Number.isInteger(req[k]) || req[k] < 2 || req[k] > 1000) refuse('Mako got a malformed request, so the apps pane stays closed.');
    }
  }

  function makeFolders(project) {
    const roots = [project, projectsRoot()].filter(Boolean);
    for (const r of roots) {
      if (within(root, r) || within(r, root)) refuse("Mako's own apps folder is inside a project, so the apps pane stays closed.");
    }
    for (const d of [root, liveDir, roomsDir, logsDir]) fsx.mkdirSync(d, { recursive: true });
    const realRoot = fsx.realpathSync(root);
    // `rooms` and `live` must be plain folders directly in Mako's own apps folder: a junction there
    // would move the pane, and the trust entry written for `rooms`, somewhere wider (review run 6).
    for (const d of [liveDir, roomsDir]) {
      let st;
      let real;
      try { st = fsx.lstatSync(d); real = fsx.realpathSync(d); } catch { refuse("Mako couldn't check its own apps folder, so the apps pane stays closed."); }
      if (!st.isDirectory() || st.isSymbolicLink() || fold(path.dirname(real)) !== fold(realRoot)) {
        refuse("Mako's own apps folder has a link in it, so the apps pane stays closed.");
      }
    }
    for (const r of roots) {
      let realR;
      try { realR = fsx.realpathSync(r); } catch { continue; }
      if (within(realRoot, realR)) refuse("Mako's own apps folder is inside a project, so the apps pane stays closed.");
    }
  }

  async function prepare(req, paneKey) {
    const created = [];
    try {
      if (typeof paneKey !== 'string' || !PANE_KEY.test(paneKey)) refuse('The pane id is not valid.');
      if (open.has(paneKey)) refuse('That apps pane is already open.');
      checkRequest(req);
      const project = checkRepo(req.repo);
      const changed = "The project's apps changed while the apps pane was starting, so it stays closed. Click Open apps pane again.";
      const choiceKey = profileKey(project);
      if (savesRunning.get(choiceKey)) refuse(changed);
      const savesAtStart = saveCount.get(choiceKey) || 0;
      const profile = await profiles.loadProfile({ storeDir, projectPath: project });
      if (profile.state === 'none') refuse('No app is ticked for this project. Tick one and try again.');
      if (profile.state !== 'ok') refuse(profile.notice || 'The saved choice of apps could not be read, so the apps pane stays closed.');
      if (!Array.isArray(profile.apps) || profile.apps.length === 0) refuse('No app is ticked for this project. Tick one and try again.');
      const apps = profile.apps.map((id) => policy.getApp(id) || refuse(`Mako doesn't know the app "${String(id).slice(0, 40)}".`));
      if (!guardSource || !guardSource.length) refuse('The connected-apps guard is missing, so the apps pane stays closed.');
      const node = resolveNode();
      if (!node || node.ok !== true || typeof node.exe !== 'string') refuse("Mako couldn't find Node, which the guard needs, so the apps pane stays closed.");
      const claude = resolveClaude();
      if (!claude || claude.ok !== true || typeof claude.exe !== 'string') refuse("Mako couldn't find Claude Code, so the apps pane stays closed.");
      let version = null;
      try { version = connectorLaunch.parseClaudeVersion(await readClaudeVersion(claude.exe)); } catch { version = null; }
      const versionCheck = connectorLaunch.checkClaudeVersion(version);
      if (!versionCheck.ok) refuse(versionCheck.reason);

      makeFolders(project);
      // Claude Code asks "do you trust this folder?" in a folder it has no entry for, and each pane
      // gets a new one. One entry for the parent `rooms` folder covers them all (app/claude-trust.js),
      // and nothing wider. It is written before every open, so an entry Claude Code dropped returns.
      if (typeof trustFolder !== 'function') refuse("Mako can't mark the apps pane's folder as trusted in Claude Code, so the apps pane stays closed.");
      try { await trustFolder(roomsDir); } catch (error) {
        const code = error && error.code ? String(error.code).slice(0, 40) : 'error';
        refuse(`Mako couldn't mark the apps pane's folder as trusted in Claude Code (${code}), so the apps pane stays closed.`);
      }
      const tag = `${paneKey}-${randomHex()}`;
      const dir = path.join(roomsDir, tag);
      fsx.mkdirSync(dir); // a fresh, empty folder: it fails if the name exists
      created.push({ dir });
      if (fsx.readdirSync(dir).length !== 0) refuse("The apps pane's folder wasn't empty, so the apps pane stays closed.");
      const listFile = path.join(liveDir, `${tag}.json`);
      const guardFile = path.join(liveDir, `${tag}-guard.js`);
      const list = policy.buildPaneList({
        apps: apps.map((a) => a.id), driveFolderId: profile.driveFolderId, paneId: paneKey, logFile: path.join(logsDir, `${paneKey}.log`),
      });
      const listBytes = Buffer.from(JSON.stringify(list), 'utf8');
      fsx.writeFileSync(listFile, listBytes, { flag: 'wx' });
      created.push({ file: listFile });
      fsx.writeFileSync(guardFile, guardSource, { flag: 'wx' });
      created.push({ file: guardFile });
      const launch = connectorLaunch.appsPaneLaunch({
        apps,
        neverDenyRules: policy.neverToolDenyRules(),
        guard: { nodeExe: node.exe, guardScript: guardFile, listFile, paneId: paneKey, listSha256: sha256(listBytes) },
      });
      // The last check before the pane counts as open: no await follows here or in main's start.
      if (savesRunning.get(choiceKey) || (saveCount.get(choiceKey) || 0) !== savesAtStart) refuse(changed);
      open.set(paneKey, { created, project: fold(project), profile: choiceKey, apps: apps.map((a) => a.id), closing: false });
      return {
        ok: true,
        exe: claude.exe,
        // The opening check goes last: Claude Code reads it as the first prompt (connector-launch.js).
        args: [...launch.flags, '--settings', JSON.stringify(launch.settings), launch.prompt],
        cwd: dir,
        labels: apps.map((a) => a.label),
        version,
      };
    } catch (error) {
      removeCreated(created);
      return { ok: false, error: plain(error) };
    }
  }

  // `retry`: rmSync's retries wait synchronously on Mako's main process, so the pass before the
  // kill (the pane's process still holds its folder on Windows) tries each entry once, and the exit
  // pass, after the process is gone, retries (review run 1 on PR #750).
  function removeCreated(created, retry = true) {
    const failures = [];
    for (const entry of [...created].reverse()) {
      try {
        if (entry.file) fsx.rmSync(entry.file, { force: true });
        else if (entry.dir) fsx.rmSync(entry.dir, retry ? { recursive: true, force: true, maxRetries: 3, retryDelay: 100 } : { recursive: true, force: true });
      } catch (error) { failures.push({ entry, code: error && error.code ? error.code : 'error' }); }
    }
    return failures;
  }

  // Closing the pane ends its apps: its list (so the guard refuses every call) and its folder go.
  function release(paneKey, { retry = true } = {}) {
    const entry = open.get(paneKey);
    if (!entry) return { ok: true, released: false };
    const failures = removeCreated(entry.created, retry);
    // What couldn't go yet (Windows holds a running process's folder) stays listed for the next try.
    if (failures.length) {
      open.set(paneKey, { ...entry, created: failures.map((f) => f.entry), closing: true });
      return { ok: false, error: `Mako couldn't remove every file of the closed apps pane (${failures.map((f) => f.code).join(', ')}).` };
    }
    open.delete(paneKey);
    return { ok: true, released: true };
  }

  // At startup and quit: nothing is remembered as on. Lists, guard copies and folders left by a
  // crash are removed; the guard's logs stay.
  function clearLive() {
    const failures = [];
    for (const d of [liveDir, roomsDir]) {
      try { fsx.rmSync(d, { recursive: true, force: true }); } catch (error) { failures.push(error && error.code ? error.code : 'error'); }
    }
    open.clear();
    return failures.length ? { ok: false, error: `Mako couldn't clear old apps pane files (${failures.join(', ')}).` } : { ok: true };
  }

  function isOpen(paneKey) { return open.has(paneKey); }

  return { noteInput, takeGesture, getChoice, saveChoice, prepare, release, clearLive, isOpen, dirs: { root, liveDir, roomsDir, logsDir } };
}

function plain(error) {
  if (error instanceof AppsPaneRefusal) return error.message;
  const msg = error && error.message ? String(error.message).slice(0, 200) : 'no message';
  return `The apps pane stays closed: ${msg}`;
}

module.exports = { AppsPaneRefusal, GESTURE_MS, PANE_KEY, createAppsPane };
