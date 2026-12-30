// Command Center — renderer logic. Talks to main only through `window.cc` (preload).
// No Node here by design; this file is pure UI + IPC calls.

const $ = (sel) => document.querySelector(sel);
// A refused click says why beside its control (click-refusal.js, loaded before this file).
const clickRefusal = window.ccClickRefusal;
const state = { repo: '', githubUrl: '', worktrees: [], chosenRole: 'builder', chosenCli: 'claude', hardTask: false, theme: 'obsidian', ttsVoice: '', ttsSpeed: 1, videoModel: 'gemini-2.5-flash-lite', mediaResolution: 'MEDIUM', analysisMode: 'transcript', authority: window.ccAuthorityChoice.DEFAULT_LEVEL };
// S73: the selected repo's cached pull-request data, and which agent-list groups are open.
state.agentPrs = null;
state.agentPrsReadAt = 0; // S18 Open PR: when the PR list it reads was last read (ms)
state.agentPrsNote = ''; // fix four, item 3: why PR data is incomplete, shown atop the agent list
state.agentGroupsOpen = new Set();
const pendingPreferenceSaves = new Map();
const preferenceSaveErrors = new Map();

function sameSettingValue(a, b) {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b) && a !== undefined; }
  catch { return false; }
}
async function savePreference(key, value, label) {
  const partial = { [key]: value };
  pendingPreferenceSaves.set(key, partial);
  let saved;
  let reason = '';
  try {
    const result = await cc.saveSettings(partial);
    // main's save-settings returns the saved settings, copied over IPC, so a list value (S73's
    // agentGroupsOpen and railFavourites) is a new array: compare by value, not by identity.
    saved = result && result.ok !== false && (result.ok === true || sameSettingValue(result[key], value));
    if (!saved) reason = (result && result.error) || 'save refused';
  } catch (e) {
    saved = false;
    reason = (e && e.message) || String(e);
  }
  if (!saved) appendLog('[settings] could not save ' + key + ': ' + reason + '\n');
  // An older reply must not overwrite the status of a newer change to the same preference.
  if (pendingPreferenceSaves.get(key) !== partial) return;
  pendingPreferenceSaves.delete(key);
  if (saved) {
    preferenceSaveErrors.delete(key);
  } else {
    const message = 'Could not save ' + label + '. The change may be lost when Mako restarts. Details in Logs.';
    preferenceSaveErrors.set(key, message);
  }
  const banner = $('#preferenceSaveErrors');
  banner.textContent = [...preferenceSaveErrors.values()].join(' ');
  banner.classList.toggle('hidden', preferenceSaveErrors.size === 0);
}

const audioModules = window.ccAudioModuleHealth.createAudioModuleHealth();
// S96: the Connected apps screen (apps-view.js) and its one button.
function openAppsPane(repo) {
  return new Promise((resolve) => {
    const name = String(repo).split(/[\\/]/).pop();
    Promise.resolve(openInAppTerminal({ appsPane: { repo }, title: `Apps pane · ${name}`, onStarted: (res) => resolve(res) }))
      .then((id) => { if (id === null || id === undefined) resolve({ ok: false, error: 'No pane was made (see Logs).' }); },
        () => resolve({ ok: false, error: 'No pane was made (see Logs).' }));
  });
}
const appsView = window.ccAppsView.createAppsView({
  document,
  api: { get: (repo) => cc.appsChoiceGet(repo), save: (req) => cc.appsChoiceSave(req) },
  getRepo: () => state.repo,
  openPane: (repo) => openAppsPane(repo),
  // Main has already closed these apps panes (an app they had was unticked): their tiles go too.
  closePanes: (ids) => { for (const id of ids) { const t = terms.get(id); if (t && typeof t.closePane === 'function') t.closePane(); } },
  openLink: (url) => cc.openExternal(url),
  log: (line) => appendLog(line),
});
const quickLinksView = window.ccQuickLinksView.createQuickLinksView({
  document,
  api: {
    list: () => cc.quickLinksList(),
    save: (text) => cc.quickLinksSave(text),
    open: (id) => cc.quickLinksOpen(id),
    listPresets: () => cc.quickLinksPresetsList(),
    openPreset: (id) => cc.quickLinksPresetOpen(id),
  },
  log: (line) => appendLog(line),
});
// S11: plan usage panel in the top bar (usage-view.js).
const usageView = window.ccUsageView.createUsageView({
  document,
  api: {
    read: () => cc.usageRead(),
    copy: (text) => cc.clipboardWrite(text),
    openExternal: (url) => cc.openExternal(url),
  },
  log: (line) => appendLog(line),
});
// MAIN-OWNED TURN ADMISSION BUDGET — ABSENT, NOT INERT.
// `window.ccAdmission` exists only when main put the controlled-run token in `additionalArguments`,
// which it does only when a run is configured in ITS OWN startup environment. Renderer script cannot
// add a process argument, so it cannot make this non-null. With no run configured this stays null,
// nothing is constructed, `mount()` is never reached, and #admissionHost keeps zero children.
//
// This view is NOT a second way into a PTY. It can only ask main to spend one admission over
// `ccAdmission.submitPrompt`; ordinary `cc.ptyWrite` traffic to the controlled pane is refused in
// main at the single `pty-write` chokepoint, and that refusal is not something this file can waive.
const admissionView = window.ccAdmission
  ? window.ccAdmissionView.createAdmissionView({
      document,
      bridge: window.ccAdmission,
      log: (line) => appendLog(line),
    })
  : null;

function audioModuleFromFailure(source, detail) {
  const text = `${source || ''} ${detail || ''}`.toLowerCase();
  if (text.includes('tts.js') || text.includes('kokoro')) return 'tts';
  // Recognize the OFFICIAL bundle's identifiers (transformers.min / @huggingface/transformers)
  // as well as this module's own filename; transformers.web stays for the legacy vendor path.
  if (text.includes('stt.js') || text.includes('transformers.web')
    || text.includes('transformers.min') || text.includes('@huggingface/transformers')) return 'stt';
  return '';
}

function renderAudioModuleState(kind) {
  const moduleState = audioModules.get(kind);
  const el = $(kind === 'tts' ? '#ttsStatus' : '#sttStatus');
  if (!el || moduleState.phase !== 'failed') return;
  el.textContent = `engine unavailable — ${moduleState.detail}`;
}

function reportAudioModuleFailure(kind, detail) {
  const before = audioModules.get(kind);
  const after = audioModules.markFailed(kind, detail);
  renderAudioModuleState(kind);
  if (before.phase !== 'failed' || before.detail !== after.detail) appendLog(`[${kind}] engine unavailable: ${after.detail}\n`);
}

// app.js is deliberately loaded before the deferred audio modules. Catch an
// import-time failure here, because a module that dies before its ready event
// cannot report its own failure.
window.addEventListener('error', (event) => {
  const source = (event && event.filename) || (event && event.target && event.target.src);
  const kind = audioModuleFromFailure(source, event && event.message);
  if (kind) reportAudioModuleFailure(kind, (event && event.message) || 'browser module failed to load');
}, true);
window.addEventListener('unhandledrejection', (event) => {
  const reason = event && event.reason;
  const detail = (reason && (reason.message || String(reason))) || 'browser module failed to load';
  const kind = audioModuleFromFailure('', detail);
  if (kind) reportAudioModuleFailure(kind, detail);
});
// A content security policy block otherwise shows only as a generic fetch failure
// (issue #269): name the directive and the blocked origin in the Logs tab.
// A missing helper must not stop the app from starting, so it is reported, not thrown.
if (window.ccCspViolationLog) {
  window.addEventListener('securitypolicyviolation',
    window.ccCspViolationLog.createCspViolationReporter((line) => appendLog(line)));
} else {
  console.error('[csp] csp-violation-log.js did not load: policy blocks will not reach the Logs tab');
}

// Blue Helm role metadata (UI + flow only — the tools allowlist that ENFORCES read-only
// lives in agent-roles/*.md / ~/.claude/agents). Keep colors in sync with styles.css and
// the build spec. needsWorktree=false roles make no worktree: the read-only roles run against a
// target checkout, the fenced roles in a fenced output sandbox, and Video Scout through its own
// launch (launchVideoScout; main writes its output under VIDEO_SCOUT_RUN_ROOT).
const ROLES = {
  builder:          { label: 'Builder',        glyph: '🔨', cli: 'claude', readOnly: false, needsWorktree: true,  newAgent: true },
  reviewer:         { label: 'Reviewer',       glyph: '🔎', cli: 'claude', readOnly: true,  needsWorktree: false, newAgent: false },
  'codebase-scout': { label: 'Codebase Scout', glyph: '🧭', cli: 'claude', readOnly: true,  needsWorktree: false, newAgent: false },
  // `fenced: true` matches main's FENCED_ROLES (app/main.js; authority-launch-paths.test.js checks it):
  // main gives a fenced role no permission mode at any level, so its header shows "fenced" (#503).
  'web-scout':      { label: 'Web Scout',       glyph: '🌐', cli: 'claude', readOnly: false, needsWorktree: false, newAgent: true, fenced: true },
  'source-scout':   { label: 'Source Scout',    glyph: '🔍', cli: 'claude', readOnly: false, needsWorktree: false, newAgent: true, fenced: true },
  operator:         { label: 'Operator',        glyph: '📣', cli: 'claude', readOnly: false, needsWorktree: false, newAgent: true, fenced: true },
  // Gemini uses the videoScout
  // path, not claude --agent. Input is a URL, not a task name.
  'video-scout':    { label: 'Video Scout',     glyph: '🎥', cli: 'gemini', readOnly: false, needsWorktree: false, newAgent: true, video: true },
  // S15: reads one web page in Playwright's own browser and writes report.md in a fenced folder.
  // Input is a page URL, which MAIN checks and writes into that folder (page-reader-prepare).
  'page-reader':    { label: 'Page Reader',     glyph: '📄', cli: 'claude', readOnly: false, needsWorktree: false, newAgent: true, page: true, fenced: true },
};

// ---- in-app terminals (xterm.js front-end; real ConPTY lives in main) -------
const terms = new Map();
let activeTermId = null;  // last-focused pane (dictation LOCKS its target from this at record start)
let sttDictationTargetId = null; // pane locked when recording started; transcript goes ONLY here
const THEMES_XTERM = {
  obsidian:  { background: '#06090d', foreground: '#c8d2dc', cursor: '#20c5b7', selectionBackground: 'rgba(32,197,183,.35)' },
  void:      { background: '#070510', foreground: '#d6cdf0', cursor: '#a78bfa', selectionBackground: 'rgba(167,139,250,.35)' },
  dracula:   { background: '#21222c', foreground: '#f8f8f2', cursor: '#bd93f9', selectionBackground: 'rgba(189,147,249,.35)' },
  nord:      { background: '#272c36', foreground: '#e5e9f0', cursor: '#88c0d0', selectionBackground: 'rgba(136,192,208,.35)' },
  synthwave: { background: '#191223', foreground: '#f3e9ff', cursor: '#ff7edb', selectionBackground: 'rgba(255,126,219,.35)' },
};
// Shared ANSI palette so agent output stays readable across all themes.
const ANSI = { black: '#0b0f14', red: '#e0556b', green: '#3ad29f', yellow: '#d9b54a', blue: '#38bdf8', magenta: '#8b7cf6', cyan: '#20c5b7', white: '#c8d2dc', brightBlack: '#6b7785', brightWhite: '#e6edf3' };
function xtermTheme() { return { ...ANSI, ...(THEMES_XTERM[state.theme] || THEMES_XTERM.obsidian) }; }
function applyTheme(name) {
  if (!THEMES_XTERM[name]) name = 'obsidian';
  state.theme = name;
  document.documentElement.setAttribute('data-theme', name);
  const sel = $('#themeSelect'); if (sel) sel.value = name;
  const t = xtermTheme();
  for (const x of terms.values()) { x.term.options.theme = t; } // re-theme live terminals
}
function changeTheme(name) {
  applyTheme(name);
  return savePreference('theme', state.theme, 'the theme');
}
function switchTab(name) {
  const log = $('#logView');
  if (log.clientHeight > 0) followLogTail = logsAtBottom(log);
  // Leaving the Terminals view must not strand maximize state (V1a): coming back
  // always lands on the normal grid, never on a half-forgotten maximized layout.
  if (name !== 'terminals') paneMaximizer.handleViewSwitch();
  // V5b2: same rule for the Library reader — leaving the Library tab restores its layout.
  if (name !== 'library') libMaximizer.handleViewSwitch();
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach((x) => x.classList.toggle('active', x.dataset.pane === name));
  if (name === 'logs' && followLogTail) log.scrollTop = log.scrollHeight;
}
// RESIZE OWNERSHIP. A Dockview-hosted terminal is fitted ONLY by its guarded fit controller, which
// checks visibility and geometry inside an animation frame and refuses zero/hidden/non-finite sizes.
// This global path is the CLASSIC-grid fitter, so it must skip docked panes: running both would give
// a hosted terminal two effective resize senders and let ungated geometry reach `pty-resize`.
function fitAllTerms() {
  for (const [id, t] of terms) {
    if (paneIsDocked(id)) continue;   // the fit controller owns this pane
    try { t.fit.fit(); } catch {}
  }
}

// V1a maximize: the state machine lives in pane-maximize.js; every side effect
// (refit + PTY resize + focus + button glyphs) lives HERE in onLayout, so all exit
// paths — toggle, Escape, close-while-maximized, view switch — behave identically.
const paneMaximizer = window.ccPaneMaximize.createPaneMaximizer({
  grid: $('#terminalGrid'),
  log: (line) => appendLog(line),
  onLayout: (maximizedId, previousId) => {
    for (const [tid, t] of terms) {
      const btn = t.pane.querySelector('.max');
      if (btn) {
        btn.textContent = maximizedId === tid ? '🗗' : '⛶';
        btn.title = maximizedId === tid ? 'Restore the grid (Esc)' : 'Maximize pane (Esc restores the grid)';
      }
      // Refit and tell ConPTY the new geometry so long lines REFLOW to the new width
      // instead of becoming unreachable. Hidden panes no-op (FitAddon proposes nothing
      // for a zero-size container) and refit again when the grid returns.
      try { t.fit.fit(); resizeLivePty(tid, t.term.cols, t.term.rows); } catch {}
    }
    // Predictable focus: the maximized pane on maximize; the same pane back in the
    // grid on restore (previousId). Close-while-maximized passes neither — the pane
    // is gone and focus stays wherever the user puts it next.
    const focusId = (maximizedId && terms.has(maximizedId)) ? maximizedId
      : (previousId && terms.has(previousId)) ? previousId : null;
    if (focusId) { activeTermId = focusId; try { terms.get(focusId).term.focus(); } catch {} }
  },
});
// V5b2: the Library report reader reuses the SAME maximize state machine (pane-maximize.js) — one
// controller for the reader panel inside the library split. onLayout only flips the button glyph;
// the CSS (.lib-grid.has-maximized) hides the run list and lets the reader fill the tab.
const libMaximizer = window.ccPaneMaximize.createPaneMaximizer({
  grid: $('#libGrid'),
  log: (line) => appendLog(line),
  onLayout: (maximizedId) => {
    const btn = $('#libMax');
    if (btn) {
      btn.textContent = maximizedId ? '🗗' : '⛶';
      btn.title = maximizedId ? 'Restore (Esc)' : 'Maximize (Esc restores)';
    }
  },
});
// Escape restores the grid while a pane is maximized, and is CONSUMED (capture phase,
// before xterm sees it) so the same press doesn't also reach the PTY; press again for
// a normal terminal ESC. With nothing maximized the key flows to the terminal untouched.
// V5b2: the Library reader's maximizer is offered the same key when nothing terminal consumed it.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (paneMaximizer.handleEscape() || libMaximizer.handleEscape())) { e.preventDefault(); e.stopPropagation(); }
}, true);
// ---- V5b2 Library / in-app report reader -------------------------------------
// The Library lists bounded, schema-valid Video Scout records and reads their reports through
// main-owned identities (opaque handles / pane IDs). Every manifest-derived value is inserted with
// textContent via the shared safe builder (agent-dom.js `el`) or into a <pre>.textContent — never
// innerHTML/Markdown/URL attributes. Copy Report and Maximize REUSE the V1a clipboard consumer and
// the pane-maximize controller (no duplicate implementations).
const LV = window.ccLibraryView;
const libState = { entries: [], selectedHandle: null, currentReportText: '', loaded: false, scanning: false, rescanAfter: false, scanError: '', rootExists: null, rootPath: null };
const libClip = window.ccClipboardConsumer.createClipboardConsumer({
  invokeRead: () => cc.clipboardRead(),
  invokeWrite: (s) => cc.clipboardWrite(s),
  log: appendLog,
  paneId: 'library',
});
// V3b follow-up Q&A: one explicit question about the displayed stored report. The controller owns
// the renderer-local epoch (stale-response suppression) and the follow-up section's DOM; the ONLY
// submission path is its Ask button. It sends main nothing but {source, handle|paneId, question}.
const libFollowup = window.ccReportFollowup.createReportFollowup({
  el: agentDom.el,
  doc: document,
  submit: (req) => cc.libraryFollowup(req),
  log: appendLog,
});

function libFilters() {
  return {
    title: $('#libSearch').value,
    mode: $('#libMode').value,
    route: $('#libRoute').value,
    outcome: $('#libOutcome').value,
    dateKind: $('#libDateKind').value,
  };
}

function renderLibraryList() {
  const listEl = $('#libList');
  const filtered = LV.sortEntries(LV.filterEntries(libState.entries, libFilters()), $('#libSort').value);
  listEl.textContent = '';   // clear via textContent, never innerHTML
  if (filtered.length === 0) {
    listEl.appendChild(agentDom.el(document, 'div', {
      className: 'empty muted',
      text: LV.emptyListMessage({
        scanError: libState.scanError, entryCount: libState.entries.length,
        rootExists: libState.rootExists, rootPath: libState.rootPath,
      }),
    }));
  } else {
    for (const entry of filtered) {
      const row = LV.buildRunRow({ el: agentDom.el, doc: document }, entry);
      if (entry.handle === libState.selectedHandle) row.classList.add('selected');
      row.onclick = () => selectLibraryEntry(entry);
      listEl.appendChild(row);
    }
  }
  const c = LV.computeCounts(libState.entries);
  $('#libStatus').textContent = libState.scanning ? 'Scanning…' : libState.scanError ||
    `${c.total} run(s) · ${c.available} with report · ${c.notPersisted} metadata-only · ${c.incomplete} incomplete · ${c.approximate} approx · ${c.unknown} unknown`;
}

// One scan at a time (#237): the list is inert and Refresh is disabled until the scan settles.
// Main prepares the new handles under this scan's generation and swaps them in only when this
// window accepts that generation, so a scan that fails or is refused leaves the list, the open
// report, its question and Ask as they were: their handles are still the ones main holds.
async function refreshLibrary({ preserveReader = false } = {}) {
  if (libState.scanning) return 'superseded';
  const generation = crypto.randomUUID();
  const readerEpoch = libFollowup.currentEpoch();
  libState.loaded = true;
  libState.scanning = true;
  libState.scanError = '';
  $('#libList').inert = true;
  $('#libRefresh').disabled = true;
  $('#libStatus').textContent = 'Scanning…';
  let outcome = 'failed';
  let step = 'list';
  try {
    let res = await cc.libraryList(generation);
    if (res?.ok === true) {
      if (!Array.isArray(res.entries)) res = { ok: false, error: 'invalid-list-response' };
      else {
        // Keep main's handles aligned with what this renderer accepts: the accept is synchronous,
        // so the list below renders in the same turn main swaps its handle table.
        step = 'accept';
        const accepted = cc.libraryAcceptList(generation);
        if (accepted?.ok !== true) res = accepted;
      }
    }
    if (res?.ok !== true) {
      appendLog(`[library] list refused: ${res?.error || 'unknown-error'}\n`);
      libState.scanError = 'Scan refused.';
    } else {
      libState.entries = res.entries;
      libState.rootExists = res.rootExists !== false;
      libState.rootPath = typeof res.rootPath === 'string' ? res.rootPath : null;
      if (!libState.rootExists) appendLog('[library] the Video Scout folder is missing; the Library names it.\n');
      if (!preserveReader && libFollowup.isCurrent(readerEpoch)) {
        libState.selectedHandle = null;
        clearReader();
      }
      outcome = 'ok';
      // Metadata only. The scan results can include excluded or unlisted runs.
      appendLog(`[library] scanned root: total=${res.total} valid=${libState.entries.length} invalid=${res.invalidCount} capExceeded=${res.capExceeded === true}\n`);
      if (res.capExceeded) appendLog('[library] NOTE: run-directory cap reached; some runs are not listed.\n');
      if (res.invalidCount > 0) {
        const byReason = {};
        for (const iv of (res.invalid || [])) byReason[iv.reason] = (byReason[iv.reason] || 0) + 1;
        appendLog(`[library] ${res.invalidCount} invalid record(s) excluded: ${Object.entries(byReason).map(([k, v]) => `${k}x${v}`).join(', ')}\n`);
      }
    }
  } catch (e) {
    // The error's name and step only: its message can carry a path.
    appendLog(`[library] list failed: ipc-failed (${step}: ${(e && e.name) || 'Error'})\n`);
    libState.scanError = 'Scan failed.';
  } finally {
    libState.scanning = false;
    $('#libList').inert = false;
    $('#libRefresh').disabled = false;
    renderLibraryList();
  }
  // A run saved while this scan was going on may have been missed by it: scan once more for it.
  if (libState.rescanAfter) {
    libState.rescanAfter = false;
    showNewLibraryRun();
  }
  return outcome;
}

// Mako worker D, item 0 (c): a Claude Video Scout run saved to the Library shows there at once.
// Returns false when it can't, so the pane can say to press Refresh:
// - a Library never opened in this window scans when it is first opened, so it needs nothing (true);
// - a Library report open in the reader holds a handle that every scan replaces in main
//   (library-ipc.js), so a scan behind Blue's back would leave its Ask refused as stale: no scan;
// - a scan already going on may have listed the folder before this run was saved, so it is
//   followed by one more scan.
// The reader stays as it is (preserveReader): it shows a Library report only in the case above.
function showNewLibraryRun() {
  if (!libState.loaded) return true;
  if (libState.selectedHandle !== null) return false;
  if (libState.scanning) { libState.rescanAfter = true; return true; }
  refreshLibrary({ preserveReader: true });
  return true;
}

function clearReader() {
  libFollowup.noteCleared();
  $('#libMetaHost').textContent = '';
  $('#libReportText').textContent = '';
  const st = $('#libReportStatus'); st.textContent = ''; st.classList.add('hidden');
  libState.currentReportText = '';
}
function showReportStatus(msg) {
  const st = $('#libReportStatus');
  st.textContent = msg;                       // textContent — inert
  st.classList.remove('hidden');
  $('#libReportText').textContent = '';
  libState.currentReportText = '';
}
function showReportText(text) {
  const st = $('#libReportStatus'); st.textContent = ''; st.classList.add('hidden');
  $('#libReportText').textContent = text;     // textContent — inert plain text (no HTML/Markdown)
  libState.currentReportText = text;
}
function renderMeta(entryLike) {
  const host = $('#libMetaHost');
  host.textContent = '';
  host.appendChild(LV.buildMetaPanel({ el: agentDom.el, doc: document }, entryLike));
}

async function selectLibraryEntry(entry) {
  if (libState.scanning || !libState.entries.includes(entry)) return;
  // V3b: selecting bumps the epoch — clears the previous follow-up question/answer/errors and
  // makes any in-flight read or follow-up response stale. Selection NEVER submits anything.
  const myEpoch = libFollowup.noteSelection();
  libState.selectedHandle = entry.handle;
  renderLibraryList();          // re-mark selection
  renderMeta(entry);
  showReportStatus('Loading…');
  let res;
  try { res = await cc.libraryRead(entry.handle); }
  catch (e) {
    if (libFollowup.isCurrent(myEpoch)) showReportStatus('The report could not be read.');
    appendLog(`[library] read failed: ${(e && e.message) || e}\n`);
    return;
  }
  if (!libFollowup.isCurrent(myEpoch)) return;   // a newer selection/open/refresh owns the reader
  applyReadResult(res, entry);
  // Record the follow-up identity ONLY after the read displayed: the CURRENT opaque handle when a
  // completed report is shown, otherwise no source (controls stay hidden/disabled).
  const available = !!(res && res.ok && res.status === 'available' && typeof res.text === 'string');
  libFollowup.setSource(available ? { kind: 'library', handle: entry.handle } : null, available);
}

function applyReadResult(res, entryLike) {
  if (res && res.ok && res.status === 'available' && typeof res.text === 'string') {
    showReportText(res.text);
    appendLog(`[library] report opened: chars=${res.chars} status=available\n`);  // metadata only
    return;
  }
  const status = (res && res.status) || 'unsafe';
  const outcome = (res && res.outcome) || (entryLike && entryLike.outcome) || null;
  showReportStatus(LV.reportStatusMessage(status, outcome));
  appendLog(`[library] report unavailable: status=${status}\n`);                  // metadata only
}

async function openReportForPane(paneId) {
  // Bring the Library surface forward through the ONE navigation path, so Open Report lands on the
  // docked panel when Dockview is live and on the Library tab in classic mode. `firstLoadRefresh`
  // is off because the ordered algorithm below owns the initial scan — flipping `libState.loaded`
  // here would make it skip the await and reintroduce the V3b ordering defect.
  focusLibrarySurface({ firstLoadRefresh: false });
  // V3b ordering fix: the awaited-initial-scan / epoch algorithm is openPaneReportOrdered in
  // report-followup.js (unit-tested there) — the initial scan completes BEFORE the pane report is
  // read/displayed, a superseding action wins the reader, and a successful read records the PANE
  // identity as the follow-up source (no Library handle is minted for Open Report).
  await window.ccReportFollowup.openPaneReportOrdered(libFollowup, {
    isLoaded: () => libState.loaded,
    refresh: () => refreshLibrary({ preserveReader: true }),
    beforeRead: () => {
      libState.selectedHandle = null;
      renderLibraryList();
      showReportStatus('Loading…');
    },
    readPane: (id) => cc.libraryOpenReport(id).catch((e) => {
      appendLog(`[library] open-report failed: ${(e && e.message) || e}\n`);
      throw e;
    }),
    displayError: () => showReportStatus('The report could not be read.'),
    display: (res) => {
      // The renderer never learns the run ID/path — build a minimal meta from the read result only.
      const entryLike = {
        title: (res && res.title) || 'Video Scout run',
        displayRunLabel: '(from Video Scout pane)',
        mode: res && res.mode, route: res && res.route, outcome: res && res.outcome,
        totalTokens: null, dateKind: 'unknown', date: null, sortMs: null,
        reportStatus: (res && res.reportStatus) || (res && res.status) || 'incomplete',
        startOffsetSeconds: null, endOffsetSeconds: null,
      };
      renderMeta(entryLike);
      applyReadResult(res, entryLike);
    },
  }, paneId);
}

function copyReport() {
  let sel = '';
  const g = window.getSelection && window.getSelection();
  const readerEl = $('#libReportText');
  if (g && g.rangeCount > 0 && !g.isCollapsed && readerEl.contains(g.getRangeAt(0).commonAncestorContainer)) sel = g.toString();
  const src = sel || libState.currentReportText || '';
  if (!src) { appendLog('[library-copy] nothing to copy (no report shown).\n'); return; }
  const bounded = window.ccTermCopy.applyCopyBound(src, window.ccTermCopy.COPY_OUTPUT_BOUND);
  libClip.writeText(bounded.text).then((r) => {
    if (r.ok) {
      appendLog(`[library-copy] copied=${bounded.copiedChars} available=${bounded.totalChars} truncated=${bounded.truncated}\n`); // metadata only
      if (bounded.truncated) alert(`Copy Report: copied the newest ${bounded.copiedChars.toLocaleString('en-US')} of ${bounded.totalChars.toLocaleString('en-US')} characters (the ${window.ccTermCopy.COPY_OUTPUT_BOUND.toLocaleString('en-US')}-character limit).`);
    } else {
      appendLog(`[library-copy] clipboardWrite FAILED: ${r.error}\n`);
      alert(`Copy Report failed — nothing was copied.\n\n${r.error}`);
    }
  }).catch(() => {});
}

function setupLibrary() {
  // V3b: build the follow-up section (safe builders only) into its reader host. Mounting never
  // submits anything; the Ask button is the only submission path.
  libFollowup.mount($('#libFollowupHost'));
  $('#libRefresh').onclick = () => refreshLibrary();
  for (const idSel of ['#libSearch', '#libMode', '#libRoute', '#libOutcome', '#libDateKind', '#libSort']) {
    const elx = $(idSel);
    elx.addEventListener(idSel === '#libSearch' ? 'input' : 'change', () => renderLibraryList());
  }
  $('#libCopy').onclick = (e) => { e.preventDefault(); copyReport(); };
  $('#libMax').onclick = (e) => { e.preventDefault(); libMaximizer.toggle('lib-reader', $('#libReader')); };
}

function showTermEmpty() {
  if (!$('#termEmpty')) {
    const d = document.createElement('div');
    d.className = 'empty muted'; d.id = 'termEmpty';
    d.innerHTML = 'No terminals open. Open an agent from the <b>Agents</b> tab, or click <b>+ Shell</b>.';
    $('#terminalGrid').appendChild(d);
  }
}
function resizeLivePty(id, cols, rows) {
  if (terms.get(id)?.ptyState === 'running') cc.ptyResize(id, cols, rows);
}
// Main refuses a single pty-write over 64 KB (UTF-8). xterm hands a whole paste to onData as one
// string, so large input is sent in order as several writes. 16384 UTF-16 units is at most 48 KB of
// UTF-8 (3 bytes per unit; a surrogate pair is 4 bytes for 2 units), and a chunk never ends between
// the two halves of a surrogate pair.
const PTY_WRITE_CHUNK_UNITS = 16384;
// #510: Blue's Pause all or Interrupt reaches a pane: stop its switch to auto mode first, so Mako
// presses no key into a pane he just paused or interrupted.
function stopModeSwitch(id) {
  const t = terms.get(id);
  if (t && t.modeSwitch) t.modeSwitch.noteUserInput();
}

function ptyWriteChunked(id, data) {
  if (typeof data !== 'string' || data.length <= PTY_WRITE_CHUNK_UNITS) { cc.ptyWrite(id, data); return; }
  for (let at = 0; at < data.length;) {
    let end = Math.min(at + PTY_WRITE_CHUNK_UNITS, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    cc.ptyWrite(id, data.slice(at, end));
    at = end;
  }
}

// S80 part 2: main asks for a Composer lane's pane with a request id and a short label only. The
// pane is a plain Claude pane in the renderer's eyes; main holds what runs in it (lane-launch.js) and
// builds the launch in pty-start (lane-pty-start.js). A malformed request is refused in Logs, and
// main's request then expires, which tells the lane it never started.
const COMPOSER_LANE_REQUEST = /^[0-9a-f]{32}$/;
function openComposerLane(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.request_id !== 'string' || !COMPOSER_LANE_REQUEST.test(msg.request_id)) {
    appendLog('[composer] a lane pane request was refused: it has no valid request id\n');
    return null;
  }
  const label = typeof msg.label === 'string' ? msg.label.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 80) : 'lane';
  const laneOpts = { cli: 'claude', title: `Composer · ${label}`, laneRequestId: msg.request_id };
  // S10: at Maximum a Claude pane goes to a cloud session. A lane is the Composer's, not Blue's click,
  // so no cloud session is opened for it: it is refused here (main refuses it first, by name).
  if (window.ccAuthorityChoice.routeLaunch(laneOpts, state.authority) === 'cloud') {
    appendLog('[composer] a lane pane was not started: Maximum runs no local Claude pane, and a lane opens no cloud session\n');
    return null;
  }
  return openInAppTerminal(laneOpts);
}

async function openInAppTerminal(opts = {}) {
  // S19: nothing new starts while Pause all is on (pause-all.js says so in Logs and the banner).
  // Every launch and resume path funnels through here (New agent, Resume and Start fresh, the
  // Agents list, + Shell, the Dockview prototype's new pane, the Reviewer and Video Scout). Refused
  // before a pane id is reserved, so it returns null: no pane was made and no PTY was requested.
  // S96: the apps pane (only from the Connected apps button, apps-view.js). Main opens it, from the
  // repository alone, and refuses anything that isn't Blue's own click.
  const appsPane = opts.appsPane && typeof opts.appsPane.repo === 'string' ? { repo: opts.appsPane.repo } : null;
  const pauseLabel = appsPane ? 'the apps pane' : opts.role ? (ROLES[opts.role] ? ROLES[opts.role].label : 'an agent') : 'a shell';
  if (pauseAll && pauseAll.refuseStart(pauseLabel)) return null;
  // S10: Maximum never runs a Claude agent on this PC (authority-choice.js). No pane is created and
  // no PTY is requested: the task goes to a cloud session instead, through the vetted open-external
  // path. Main refuses a Claude pane at Maximum as well (app/authority-level.js).
  if (!appsPane && window.ccAuthorityChoice.routeLaunch(opts, state.authority) === 'cloud') {
    appendLog('[authority] Maximum: no local Claude pane started; opening a cloud session (claude.ai/code). Start the task there.\n');
    Promise.resolve(cc.openExternal(window.ccAuthorityChoice.CLOUD_SESSION_URL))
      .then((r) => { if (!r || r.ok !== true) appendLog(`[authority] could not open claude.ai/code: ${(r && r.reason) || 'unknown'}\n`); })
      .catch(() => appendLog('[authority] could not open claude.ai/code: open-failed\n'));
    return;
  }
  const { worktree, title, claudeVideoScout } = opts;
  // S80 part 2: a Composer lane's pane names main's launch request and sends nothing else to pty-start.
  const laneRequestId = typeof opts.laneRequestId === 'string' ? opts.laneRequestId : null;
  const cli = appsPane ? 'claude' : (opts.cli || opts.agent || null);
  const role = !appsPane && (opts.role && ROLES[opts.role]) ? opts.role : null;
  // The return value is the pane id (or null when no pane was made), which the Dockview host needs.
  // A caller that must know whether main started the PTY (session recovery) passes `onStarted`: it
  // is called exactly once for every returned id, with main's acknowledgement (`{ ok: true, id }`)
  // or a refusal (`{ ok: false, error }`), and never for a launch that returned null.
  let startAcknowledged = false;
  const acknowledgeStart = (res) => {
    if (startAcknowledged || typeof opts.onStarted !== 'function') return;
    startAcknowledged = true;
    try { opts.onStarted(res); }
    catch (error) {
      const detail = (error && typeof error.message === 'string') ? error.message.slice(0, 200) : 'unknown error';
      appendLog(`[pty] start acknowledgement handler failed for ${id}: ${detail}\n`);
    }
  };
  let reservation;
  try { reservation = await cc.ptyReserve(); }
  catch { appendLog('[pty] Pane reservation failed: IPC unavailable\n'); return null; }
  if (reservation?.ok !== true) {
    appendLog(`[pty] Pane reservation refused: ${reservation?.error || 'unexpected response'}\n`);
    return null;
  }
  const { id } = reservation;
  // S19: Pause all may have been turned on while main reserved the id (the one wait above). Refuse
  // again and hand the id back, before any pane is built or a PTY requested: a pane started now
  // would also miss the pause's one Esc, since it was not open when the pause began.
  if (pauseAll && pauseAll.refuseStart(pauseLabel)) {
    cc.ptyRelease(id);
    return null;
  }
  if (laneRequestId && pauseAll) pauseAll.noteComposerLane(id);
  switchTab('terminals');
  const empty = $('#termEmpty'); if (empty) empty.remove();
  const wtName = worktree ? worktree.split(/[\\/]/).pop() : 'shell';
  const label = title || (role ? `${ROLES[role].label} · ${wtName}` : `${cli ? cli + ' · ' : ''}${wtName}`);
  // Role badge (tinted + lock for read-only) replaces the plain CLI dot when a role is set.
  const badge = role
    ? { kind: 'role', role, glyph: ROLES[role].glyph, readOnly: ROLES[role].readOnly, label: ROLES[role].label }
    : { kind: 'cli', cli: cli || 'codex' };
  // Build the pane with safe DOM APIs (agent-dom.js): `label` and `worktree` derive from git
  // worktree metadata and must never be interpolated into innerHTML (AUDIT-REPORT.md finding #1).
  const pane = agentDom.buildTermPane(document, { badge, label, worktreeTitle: worktree || '', openReport: role === 'video-scout' && !claudeVideoScout });
  // S19: the header's branch and authority tags (pane-header.js). The authority is the level this
  // launch sends to pty-start below; the branch is from the worktree list (text only).
  let authorityNotice = null;
  if (window.ccPaneHeader) {
    const wt = worktree ? state.worktrees.find((w) => w.path === worktree) : null;
    const headerOpts = { cli, readOnly: role ? ROLES[role].readOnly === true : false, fenced: role ? ROLES[role].fenced === true : false, authority: state.authority, branch: wt && wt.branch ? wt.branch : '' };
    // S96: the apps pane names its apps; a pane that starts Claude Code says "apps off". The apps pane has no
    // authority level (its own tool list is its fence), so it shows only its apps.
    // Only where it is true: no "apps off" on a shell, Codex or Gemini pane (pane-header.js).
    const appsTag = window.ccPaneHeader.describeAppsTag({ appsPane: appsPane !== null,
      startsClaude: window.ccPaneHeader.startsClaude({ cli, role, videoScout: opts.videoScout === true, claudeVideoScout: !!claudeVideoScout }) });
    window.ccPaneHeader.mountTags(document, pane.querySelector('.term-head'),
      appsPane ? [appsTag] : [...window.ccPaneHeader.describeTags(headerOpts), ...(appsTag ? [appsTag] : [])]);
    // #503: a High launch says in the Logs tab that Claude Code starts it in default mode.
    authorityNotice = window.ccPaneHeader.launchNotice(headerOpts);
    if (appsPane) authorityNotice = null; // the apps pane has no authority level
  } else {
    appendLog('[pane-header] pane-header.js is missing; the header shows no branch or authority\n');
  }
  $('#terminalGrid').appendChild(pane);
  const termBody = pane.querySelector('.term-body');
  // xterm calls a link's handler on every release of any button over the link it was pressed on. Only a plain
  // left click asks: not a drag that selects the link, a right-click (copy or paste, below) or a second click.
  let pressedAt = null;
  termBody.addEventListener('mousedown', (e) => { pressedAt = { x: e.clientX, y: e.clientY }; }, true);
  const wasDragged = (e) => !!pressedAt && Math.max(Math.abs(e.clientX - pressedAt.x), Math.abs(e.clientY - pressedAt.y)) > 5;
  const openTerminalLink = async (event, uri) => {
    if (event && (event.button !== 0 || event.detail > 1 || wasDragged(event))) return;
    try {
      const result = await cc.openTerminalLink(uri);
      // Main logs policy, confirmation, and OS refusals with bounded reason codes.
      if (typeof result?.ok !== 'boolean') appendLog(`[terminal ${id}] Link open failed: unexpected response\n`);
    } catch {
      appendLog(`[terminal ${id}] Link open failed: IPC unavailable\n`);
    }
  };
  const term = new Terminal({
    theme: xtermTheme(), fontFamily: "'Cascadia Code','Consolas',monospace", fontSize: 13, cursorBlink: true, allowProposedApi: true, scrollback: 5000,
    disableStdin: true,
    // Route OSC 8 through the same app policy as detected text links, including rejected schemes.
    linkHandler: { activate: openTerminalLink, allowNonHttpProtocols: true },
    // Windows' console layer (ConPTY) keeps the top of its screen where it is when a pane gets higher.
    // Without this xterm moves scrolled-back lines onto the screen instead, and ConPTY then writes over
    // them (pane-resize-app-integration.test.js). Claude Video Scout's pane has no console behind it.
    windowsPty: typeof cc.windowsBuild !== 'number' || claudeVideoScout ? {} : { backend: 'conpty', ...(cc.windowsBuild ? { buildNumber: cc.windowsBuild } : {}) },
  });
  if (cc.windowsBuild === 0 && !claudeVideoScout) appendLog(`[terminal ${id}] the build of Windows could not be read; long lines may wrap wrongly when this pane changes width\n`);
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openTerminalLink));
  // Correct width for wide/emoji glyphs so the agents' box-drawing TUIs render cleanly.
  try { term.loadAddon(new Unicode11Addon.Unicode11Addon()); term.unicode.activeVersion = '11'; } catch {}
  term.open(termBody);
  // GPU renderer for smooth large output; fall back to DOM if the WebGL context is lost.
  try {
    const webgl = new WebglAddon.WebglAddon();
    webgl.onContextLoss(() => { try { webgl.dispose(); } catch {} });
    term.loadAddon(webgl);
  } catch { /* no WebGL here — xterm keeps its DOM renderer */ }
  fit.fit();
  if (!claudeVideoScout) term.onData((d) => ptyWriteChunked(id, d));
  // #510: the switch to auto mode for a High pane (created once main accepts the start, below). Blue's
  // own input in the pane stops it, so his keys win over Mako's: a key (onKey), and the inputs the
  // custom key handler and paste listeners below take before xterm sees them (Shift+Enter, Ctrl+V,
  // right-click and native paste). Pause all and Interrupt stop it through stopModeSwitch (boot).
  let modeSwitch = null;
  const noteBlueInput = () => { if (modeSwitch) modeSwitch.noteUserInput(); };
  term.onKey(noteBlueInput);
  term.onResize(({ cols, rows }) => resizeLivePty(id, cols, rows));
  // Clipboard, mirroring Windows Terminal / VS Code (not the purist xterm convention):
  //   Ctrl+V (or Ctrl+Shift+V)  -> paste
  //   Ctrl+C                    -> copy when text is selected, otherwise send SIGINT (^C)
  //   Ctrl+Shift+C              -> always copy the selection
  //   right-click               -> copy selection, else paste
  // The CLI this pane actually runs: a role always launches its role CLI.
  const paneCli = role ? ROLES[role].cli : cli;
  // Paste behaviour per pane (clipboard-consumer.js pastePolicyFor): shell panes confirm a multiline
  // paste; none turns bracketed paste off, a Gemini pane included.
  const pastePolicy = window.ccClipboardConsumer.pastePolicyFor({ paneCli, claudeVideoScout });
  if (pastePolicy.ignoreBracketedPaste) term.options.ignoreBracketedPasteMode = true;
  const clip = window.ccClipboardConsumer.createClipboardConsumer({
    invokeRead: () => cc.clipboardRead(),
    invokeWrite: (s) => cc.clipboardWrite(s),
    paste: (text) => {
      if (!terms.has(id) || term.options.disableStdin) return false;
      term.paste(text); // xterm brackets only when the program has enabled bracketed paste.
    },
    confirmMultiline: pastePolicy.confirmMultiline
      ? () => window.confirm('Paste multiple lines into this shell? Pasted lines can run commands.')
      : undefined,
    log: appendLog,
    paneId: id,
  });
  const clipboardFailed = () => appendLog(`[clipboard ${id}] Clipboard operation failed\n`);
  // #510: a paste is Blue's input, so it stops the switch to auto mode (Ctrl+V and right-click).
  const pasteFromClipboard = () => { noteBlueInput(); clip.pasteIntoPty().catch(clipboardFailed); };
  // Blank cells give spaces or line ends: a marking with only those in it has nothing to copy.
  const markedText = () => { const s = term.getSelection(); return s.trim() ? s : ''; };
  term.attachCustomKeyEventHandler((e) => {
    // Shift+Enter -> newline in Claude Code panes (term-keys.js). preventDefault stops the browser
    // keypress that would otherwise make xterm also send a submitting CR.
    const remap = window.ccTermKeys.resolveKey(e, paneCli);
    if (remap.handled) {
      noteBlueInput();
      if (remap.send) {
        e.preventDefault();
        if (!term.options.disableStdin) ptyWriteChunked(id, remap.send);
      }
      return false;
    }
    // Ctrl+V / Ctrl+Shift+V: paste once and cancel the browser's own paste (term-keys.js, S31).
    if (window.ccTermKeys.handlePasteKey(e, pasteFromClipboard)) return false;
    if (e.type !== 'keydown' || !e.ctrlKey) return true;
    const isC = e.code === 'KeyC' || (e.key && e.key.toLowerCase() === 'c');
    if (isC) {
      const sel = markedText();
      const gone = !sel && term.hasSelection();
      appendLog(`[copy ${id}] Ctrl+${e.shiftKey ? 'Shift+' : ''}C: ${sel ? sel.length + ' chars selected' : (gone ? 'the marked text is no longer on the screen; nothing copied or sent' : 'no selection → SIGINT')}\n`);
      if (sel) { clip.writeClip(sel).catch(clipboardFailed); term.clearSelection(); return false; } // copy
      if (gone) { term.clearSelection(); return false; }     // redrawn away: end the marking, never interrupt
      if (e.shiftKey) return false;                          // Ctrl+Shift+C, nothing selected: swallow
      return true;                                           // plain Ctrl+C, nothing selected: SIGINT
    }
    return true;
  });
  appendLog(`[copy ${id}] key handler registered\n`);
  termBody.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const s = markedText();
    if (s) { clip.writeClip(s).catch(clipboardFailed); term.clearSelection(); }
    else if (term.hasSelection()) { term.clearSelection(); appendLog(`[copy ${id}] right-click: the marked text is no longer on the screen; nothing copied or pasted\n`); }
    else pasteFromClipboard();
  });
  // Intercept native paste (e.g. Shift+Insert or an Edit menu) before xterm's own listeners.
  termBody.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    noteBlueInput();
    try { clip.pasteText(e.clipboardData?.getData('text/plain')); }
    catch { clipboardFailed(); }
  }, true);
  // Consume OSC 52 without decoding the payload. The first refusal says what to do instead; repeats
  // are counted and logged again at most once a minute (clipboard-consumer.js).
  term.parser.registerOscHandler(52, window.ccClipboardConsumer.createOscClipboardRefusal({
    log: appendLog, paneId: id,
  }));
  // Keep this terminal fit to its grid cell whenever the layout changes — a pane added/removed,
  // the window resized, the tab shown. This is the canonical xterm.js pattern (observe the
  // container + debounce + fit); without it a reflowed pane keeps its old size and overflows.
  let rafPending = false;
  const ro = new ResizeObserver(() => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; try { fit.fit(); } catch {} });
  });
  ro.observe(pane.querySelector('.term-body'));
  // RESIZE OWNERSHIP. `ro` above is the APP-OWNED (classic grid) resize owner and it is live from
  // here. A Dockview-hosted pane must have exactly ONE owner, so the adapter suspends this one and
  // its gated fit controller takes over; an adoption rollback hands it straight back. A
  // ResizeObserver exposes no "am I observing?" state, so `paneData.roConnected` below is the
  // record — `ro.disconnect()` and `ro.observe()` are called from exactly three places (the
  // suspend host op, resumeAppResizeObserver, and this pane's close path) and each updates it.
  const speakBtn = pane.querySelector('.spk');
  const speakSelectionMemory = window.ccTTSSelection.createSelectionMemory();
  let selectionAtSpeakPointerDown = '';
  const selectedTextInPane = () => {
    const terminalText = term.getSelection();
    if (terminalText) return terminalText;
    const selection = window.getSelection && window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return '';
    const range = selection.getRangeAt(0);
    return pane.contains(range.commonAncestorContainer) ? selection.toString() : '';
  };
  const rememberSpeakSelection = () => speakSelectionMemory.remember(selectedTextInPane());
  // Interactive agent TUIs can clear xterm's live selection while focus moves to
  // the header. Remember the last non-empty value when xterm first observes it;
  // PowerShell and agent panes now use the same pane-local handoff.
  const selectionDisposable = term.onSelectionChange(rememberSpeakSelection);
  termBody.addEventListener('pointerdown', () => speakSelectionMemory.clear(), true);
  const mouseSelectionFallback = window.ccTTSSelection.installMouseTrackingSelectionFallback({
    term,
    element: termBody,
    remember: (text) => speakSelectionMemory.remember(text),
    onCapture: (charCount) => appendLog(`[tts] mouse-mode selection captured: pane=${id} role=${role || 'shell'} chars=${charCount}\n`),
  });
  pane.addEventListener('mouseup', rememberSpeakSelection);
  speakBtn.addEventListener('pointerdown', (event) => {
    // Snapshot first: the generic pane focus handler below can otherwise clear
    // xterm's visible selection before the click handler reads it.
    selectionAtSpeakPointerDown = selectedTextInPane() || speakSelectionMemory.peek();
    event.preventDefault();
    event.stopPropagation();
  });
  speakBtn.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!window.ccTTS) {
      const moduleState = audioModules.get('tts');
      const detail = moduleState.phase === 'failed' ? moduleState.detail : 'module is still starting';
      appendLog(`[tts] voice engine unavailable: ${detail}\n`);
      return;
    }
    const action = window.ccTTSSelection.resolveSpeakAction({
      selectionAtPointerDown: selectionAtSpeakPointerDown,
      selectionAtClick: selectedTextInPane(),
      selectionRemembered: speakSelectionMemory.peek(),
      paneId: id,
      role,
    });
    selectionAtSpeakPointerDown = '';
    // S31 item 7: the remembered selection is kept after speaking, so 🔊 reads the pane's last
    // selection again (for example after the speed menu took focus). A pointerdown in the terminal,
    // which starts a new selection, is what clears it.
    appendLog(action.log);
    if (!action.ok) return;
    window.ccTTS.speak(action.text);
  };
  // V1a Copy Output — ONE shared path for every pane type, including Video Scout.
  // A live selection wins. A pointer click can also use the selection visible at the
  // start of its own press, before the header takes focus. Otherwise use bounded scrollback.
  const copyBtn = pane.querySelector('.copy-out');
  let copyPointer = null;
  let copyFlashTimer = null;
  const flashCopyBtn = (ok) => {
    copyBtn.textContent = ok ? '✓' : '⚠';
    copyBtn.classList.toggle('flash-ok', ok);
    copyBtn.classList.toggle('flash-err', !ok);
    if (copyFlashTimer) clearTimeout(copyFlashTimer);
    copyFlashTimer = setTimeout(() => { copyBtn.textContent = '⧉'; copyBtn.classList.remove('flash-ok', 'flash-err'); }, 1400);
  };
  copyBtn.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    copyPointer = { id: event.pointerId, selection: selectedTextInPane() };
    event.preventDefault();
    event.stopPropagation();
  });
  copyBtn.addEventListener('pointercancel', () => { copyPointer = null; });
  copyBtn.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const snapshot = copyPointer && event.detail > 0 && event.pointerId === copyPointer.id
      ? copyPointer.selection : '';
    copyPointer = null;
    const result = window.ccTermCopy.resolveCopyRequest({
      selection: selectedTextInPane(),
      snapshot,
      bound: window.ccTermCopy.COPY_OUTPUT_BOUND, // EVERY source is bounded — selections included
      reconstruct: () => window.ccTermCopy.reconstructBufferText(term.buffer.active, window.ccTermCopy.COPY_OUTPUT_BOUND),
    });
    if (!result.ok) {
      // e.g. an empty pane — refuse visibly (⚠ flash + Logs), never a silent no-op.
      appendLog(window.ccTermCopy.buildCopyLogLine({ paneId: id, role, source: result.source, failed: true, reason: result.reason }));
      flashCopyBtn(false);
      return;
    }
    // The clipboard write is async IPC to main; do NOT report success until it RESOLVES
    // with { ok:true }. A rejection or { ok:false } flashes ⚠ + a metadata-only FAILED
    // Logs line and an alert.
    const clipboardFailed = (reason) => {
      appendLog(window.ccTermCopy.buildCopyLogLine({ paneId: id, role, source: result.source, failed: true, reason }));
      flashCopyBtn(false);
      alert(`Copy Output failed — nothing was copied.\n\n${reason}`);
    };
    clip.writeText(result.text).then((res) => {
      if (!res.ok) {
        clipboardFailed(`clipboardWrite: ${res.error}`);
        return;
      }
      // Logs carry metadata only, by construction: buildCopyLogLine never receives the text.
      appendLog(window.ccTermCopy.buildCopyLogLine({ paneId: id, role, source: result.source, copiedChars: result.copiedChars, totalChars: result.totalChars, truncated: result.truncated }));
      flashCopyBtn(true);
      if (result.truncated) alert(window.ccTermCopy.buildTruncationNotice({ copiedChars: result.copiedChars, totalChars: result.totalChars, role }));
    }).catch(() => clipboardFailed('clipboardWrite: IPC failed'));
  };
  // MAXIMIZE ROUTES BY OWNERSHIP. Two maximizers exist and exactly one may run for a given pane:
  //   * the classic grid maximizer (pane-maximize.js), which hides the siblings inside
  //     `#terminalGrid` and refits them through `t.fit.fit()` + cc.ptyResize in its onLayout;
  //   * Dockview's own group maximizer, which hides the sibling leaf views inside the dock and
  //     whose panes are refit by their gated fit controllers.
  // `paneIsDocked` — adapter ownership, not a DOM guess — is the single source of truth, so the
  // choice is made once and the two mechanisms can never both fire for one click.
  pane.querySelector('.max').onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (paneIsDocked(id)) { maximizeDockedPane(id); return; }
    paneMaximizer.toggle(id, pane);
  };
  // V5b2: Open Report (Video Scout panes only). The renderer sends ONLY this pane's id; main resolves
  // it to the run through V5b1's internal pane->runId registry (never terminal parsing / a path) and
  // returns the re-validated report, which we show in the in-app Library reader — no OS file open.
  const openReportBtn = pane.querySelector('.open-report');
  if (openReportBtn) {
    openReportBtn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      openReportForPane(id);
    };
  }
  let ptyRequested = false;
  const cancelPty = () => {
    if (!ptyRequested) return;
    ptyRequested = false;
    cc.ptyKill(id);
  };
  // Xterm is the only terminal history view. The SDK Video Scout still needs the
  // line-buffered, ANSI-stripped usage record in Logs, even when split across PTY chunks.
  // The pane's other lines are model output, so only an exact usage line is copied
  // (video-scout-usage-line.js).
  const usageLogGate = (role === 'video-scout' && !claudeVideoScout)
    ? window.ccVideoScoutUsage.createUsageLogGate() : null;
  const usageParser = usageLogGate
    ? new PtyParser((ev) => {
        if (ev.partial || !ev.text) return;
        const logLine = usageLogGate.consider(ev.text);
        if (logLine) appendLog(logLine);
      }, { completedLinesOnly: true, maxPendingChars: 4096 })
    : null;
  const paneData = { term, fit, pane, ro, roConnected: true, role, usageParser };
  // S73: which worktree and CLI this pane runs, for the agent list's status and badge.
  paneData.worktree = worktree || null;
  paneData.cli = paneCli || null;
  // S20: what the aquarium's creature and crew row show for this pane (text only).
  paneData.aquarium = { label, repo: aquariumRepoLabel() };
  // S18: what the brain tab's task node shows for this pane. Text only; brain-stage.js never
  // writes any of it back into a pane. Its output lines are read from this pane's own terminal
  // screen when the brain tab asks (brainScreenLines), so the pane keeps no parsed copy (#235).
  // The authority this pane was started at (the selector applies only to panes started after it).
  // The project and branch come from the pane's own folder (as the header's branch tag does), not
  // from whatever the repo picker shows: brainResolveProject fills them in, now and on later reads.
  paneData.brain = { label, repo: '', branch: '', projectFixed: false, authority: state.authority || '', openedAt: Date.now(), lastOutputAt: Date.now(), workMarker: null };
  // The ONE close path for this pane. Extracted from the close button's handler (behaviour and
  // ordering are unchanged) and made IDEMPOTENT so that a second caller cannot double-kill a PTY or
  // double-dispose an xterm. On the Dockview prototype branch a panel-removal event is that second
  // caller; on the default path the close button is still the only one, and `terms.delete(id)` below
  // makes any repeat call a no-op.
  const closeThisPane = () => {
    if (!terms.has(id)) return;   // already closed — exactly-once guarantee
    // CLOSE CONVERGENCE, direction 2 of 2. If this pane is hosted in a Dockview panel, remove the
    // panel too, so closing from the pane's own ✕ does not leave a ghost panel behind. The adapter
    // suppresses its own close-convergence while doing so, and this whole call is inside the
    // `terms.has(id)` guard, so the two directions cannot recurse: whichever fires first deletes the
    // map entry, and the other returns immediately. Exactly one ptyKill, one xterm disposal, one
    // observer disconnect, one map deletion.
    //
    // `layoutInstance` is a module-local, not a window global, so nothing outside this file can
    // substitute a fake and redirect closure. In classic mode it is null and this is one falsy check.
    if (layoutInstance && typeof layoutInstance.onAppPaneClosed === 'function') {
      try { layoutInstance.onAppPaneClosed(id); } catch { /* layout teardown must not block a close */ }
    }
    // Closing the maximized pane restores the grid cleanly (V1a) — clear the maximize
    // state FIRST so the surviving panes un-hide and refit.
    paneMaximizer.handlePaneClosed(id);
    ro.disconnect(); paneData.roConnected = false;
    try { selectionDisposable.dispose(); } catch {}
    try { mouseSelectionFallback.dispose(); } catch {}
    if (copyFlashTimer) { clearTimeout(copyFlashTimer); copyFlashTimer = null; }
    if (claudeVideoScout) {
      // Stop local Whisper too (Codex finding), so Dictate and the next run aren't left busy.
      if (window.ccSTT && window.ccSTT.cancelVideoTranscription) window.ccSTT.cancelVideoTranscription(id);
      cc.claudeVideoScoutCancel(id);
    }
    else cancelPty();
    if (modeSwitch) modeSwitch.noteExit('the pane closed');
    if (appsPane) appsView.paneClosed(id); // S96: the Connected apps screen says its apps are off
    term.dispose(); pane.remove(); terms.delete(id);
    agentPaneStatus.delete(id);
    if (needsYouStrip) needsYouStrip.remove(id);
    if (pauseAll) pauseAll.forget(id);
    if (stallWatch) stallWatch.forget(id);
    if (controlFocus) controlFocus.forget(id);
    if (terms.size === 0) showTermEmpty();
    brainRefresh({ force: true });
    aquariumRefresh();
    scheduleAgentRender();
  };
  // ---- LOCAL ROLLBACK (pre-PTY only) ----------------------------------------------------------
  // Undo everything this function built in the RENDERER, for the window in which no PTY exists yet.
  // It is deliberately NOT `closeThisPane`: this path must invoke neither `ptyStart` nor `ptyKill`.
  // Release the unused reservation separately from process control.
  const rollbackLocalPane = () => {
    if (!terms.has(id)) return;
    paneMaximizer.handlePaneClosed(id);
    ro.disconnect(); paneData.roConnected = false;
    try { selectionDisposable.dispose(); } catch {}
    try { mouseSelectionFallback.dispose(); } catch {}
    if (copyFlashTimer) { clearTimeout(copyFlashTimer); copyFlashTimer = null; }
    term.dispose(); pane.remove(); terms.delete(id);
    agentPaneStatus.delete(id);
    if (needsYouStrip) needsYouStrip.remove(id);
    if (pauseAll) pauseAll.forget(id);
    if (stallWatch) stallWatch.forget(id);
    if (controlFocus) controlFocus.forget(id);
    if (terms.size === 0) showTermEmpty();
    brainRefresh({ force: true });
    aquariumRefresh();
    scheduleAgentRender();
  };
  paneData.closePane = closeThisPane;
  pane.querySelector('.x').onclick = closeThisPane;
  pane.addEventListener('mousedown', (event) => {
    if (event.target.closest('.spk, .copy-out, .max')) return;
    activeTermId = id; term.focus();
    if (controlFocus) controlFocus.select(id);
  });
  term.textarea && term.textarea.addEventListener('focus', () => { activeTermId = id; if (controlFocus) controlFocus.select(id); });
  terms.set(id, paneData);
  // The stage keeps a pane in its history only once it has drawn it, so a pane opened while the
  // brain tab is hidden is drawn into it at once; a close then finds it and lists it as finished.
  if (brainStageOnScreen()) brainRefreshSoon(); else brainRefresh({ force: true });
  aquariumRefresh();
  scheduleAgentRender();

  // ---- TERMINAL LAUNCH TRANSACTION -------------------------------------------------------------
  // ORDER IS LOAD-BEARING: dock FIRST, start the PTY only once the dock has succeeded.
  //
  // The earlier shape started the PTY and then, if docking failed, immediately killed it. That is a
  // race, not a transaction: `ptyStart` is asynchronous IPC, so the kill can be sent while main is
  // still inside `pty.spawn`. Main resolves `pty-kill` against its `ptys` map, and a handle that is
  // not in that map yet cannot be killed — leaving an orphan ConPTY that nothing in the app owns or
  // can reach. Docking first removes the window entirely: on the failure path there is no PTY,
  // because none was ever requested.
  //
  // The pane itself is real and complete before this point — real xterm, real clipboard / OSC 52 /
  // TTS / Dictate / Open Report wiring — because Dockview must host THAT element, never a copy.
  if (layoutInstance) {
    let docked = null;
    try { docked = layoutInstance.addPane(id, 'terminal'); }
    catch { docked = { ok: false, reason: 'add-pane-threw' }; }
    if (!docked || docked.ok !== true) {
      appendLog(`[dockview] REFUSED to dock ${id}: ${(docked && docked.reason) || 'unknown'} — the `
        + 'pane was removed and NO terminal process was started, so there is no orphan PTY, no '
        + 'hidden pane, and nothing to kill\n');
      rollbackLocalPane();
      cc.ptyRelease(id);
      return null;
    }
  }

  // A Claude Video Scout pane starts no PTY, so there is nothing for main to acknowledge.
  if (claudeVideoScout) acknowledgeStart({ ok: false, error: 'no-pty' });
  if (claudeVideoScout) {
    cc.ptyRelease(id); // This pane uses the Claude Video Scout IPC, without a PTY.
    runClaudeVideoInPane(id, opts.videoUrl, opts.analysisFocus, opts.claudeVideoSettings);
    return id;
  }

  // #510: switch this pane to the mode main named, once Claude Code's prompt is up. Reads the live
  // screen (not scrolled history) from xterm's buffer; never fails silently: a missing module, or any
  // outcome, is one Logs line, and a failure also marks the pane's High tag.
  function startModeSwitch(mode) {
    const switcher = window.ccPermissionModeSwitch;
    const head = pane.querySelector('.term-head');
    if (!switcher) {
      const r = { ok: false, target: mode, mode: null, presses: 0, reason: 'permission-mode-switch.js is missing' };
      appendLog(`[authority] Mako could NOT put the pane in ${mode} mode: ${r.reason}. Press Shift+Tab in the pane yourself.\n`);
      if (window.ccPaneHeader) window.ccPaneHeader.markModeSwitch(head, r);
      return;
    }
    const s = switcher.createPermissionModeSwitch({
      target: mode,
      readLines: () => {
        const buf = term.buffer.active;
        const lines = [];
        for (let i = 0; i < term.rows; i += 1) {
          const line = buf.getLine(buf.baseY + i);
          lines.push(line ? line.translateToString(true) : '');
        }
        return lines;
      },
      write: (data) => cc.ptyWrite(id, data),
      onDone: (r) => {
        modeSwitch = null;
        paneData.modeSwitch = null;
        appendLog(`[terminal ${id}] ${switcher.describeResult(r)}`);
        if (window.ccPaneHeader) window.ccPaneHeader.markModeSwitch(head, r);
      },
    });
    modeSwitch = s;
    paneData.modeSwitch = s;
    s.start();
  }

  // Exactly one ptyStart for shell or agent launches, after the pane is visible and owned.
  // S09: `resumeSessionId` comes only from main's own offer (offerResume, above boot); main checks it again.
  ptyRequested = true;
  const startResult = appsPane
    ? cc.appsPaneOpen(id, { repo: appsPane.repo, cols: term.cols, rows: term.rows })
    : laneRequestId ? cc.ptyStartLane(id, laneRequestId, { cols: term.cols, rows: term.rows })
    : cc.ptyStart(id, { cwd: worktree, cli, role, authority: state.authority, resumeSessionId: opts.resumeSessionId, model: opts.model, effort: opts.effort, initialPrompt: opts.initialPrompt, videoScout: opts.videoScout, videoUrl: opts.videoUrl, videoModel: opts.videoModel, mediaResolution: opts.mediaResolution, analysisMode: opts.analysisMode, startOffset: opts.startOffset, endOffset: opts.endOffset, sliceRanges: opts.sliceRanges, analysisFocus: opts.analysisFocus, cols: term.cols, rows: term.rows });
  // A refused or rejected start must not leave a Dockview panel behind: the panel would be a ghost
  // host for a terminal that never ran, and a later Save would persist it. Convergence goes through
  // the SAME idempotent close path the ✕ uses, so the panel, the observer, the xterm and the map
  // entry each go exactly once. Main retires a refused start. If the invoke fails before returning
  // a result, cancel the reservation or close the process if it already started.
  //
  // In CLASSIC mode this only logs: the pane stays exactly as it always has, because there is no
  // panel to strand and main already surfaces its own refusal through `main-error`.
  const onStartFailed = (reason, cancel) => {
    // Acknowledge first, even if the pane is already closed, so a caller waiting on `onStarted`
    // always hears back and a throw in the teardown below cannot leave it waiting.
    acknowledgeStart({ ok: false, error: reason });
    if (!terms.has(id)) return;             // the user closed it first — nothing to undo
    if (cancel) cancelPty();
    ptyRequested = false;
    term.options.disableStdin = true;
    appendLog(`[pty] start FAILED for ${id}: ${reason}`
      + (layoutInstance ? ' — removing the pane and its layout panel\n' : '\n'));
    if (layoutInstance) closeThisPane();
  };
  Promise.resolve(startResult).then(
    async (res) => {
      if (res?.ok === false) { onStartFailed(res.error || 'refused', false); return; }
      if (res?.ok !== true || res.id !== id) { onStartFailed('unexpected-response', true); return; }
      acknowledgeStart({ ok: true, id });
      if (authorityNotice) appendLog(authorityNotice);
      if (appsPane && window.ccPaneHeader) window.ccPaneHeader.markApps(pane.querySelector('.term-head'), res.apps);
      if (!terms.has(id)) return;
      if (paneData.ptyState !== 'exited') {
        paneData.ptyState = 'running';
        term.options.disableStdin = false;
        resizeLivePty(id, term.cols, term.rows);
        // #510: main names the mode to switch to (only 'auto', only for an unfenced Claude pane at
        // High); the renderer never picks one. It reads the pane's live screen and presses Shift+Tab
        // through the same pty-write path as typing. Its outcome goes to Logs and the High tag.
        if (res.switchMode) startModeSwitch(res.switchMode);
      }
      // `ptyStart` is the operation that lets main bind an eligible pane. Boot's earlier snapshot can
      // therefore be legitimately unbound; pull main's post-start truth before Blue uses the bar.
      // With no controlled run `admissionView` is null, so ordinary launches add no IPC call.
      if (admissionView) await admissionView.refresh();
    },
    () => onStartFailed('ipc-rejected', true),
  );
  // The settle-in refit. Guarded on the pane still being live, because a start failure can close it
  // inside this window and fitting a disposed xterm would throw out of a timer callback.
  setTimeout(() => {
    if (!terms.has(id)) return;
    fit.fit(); resizeLivePty(id, term.cols, term.rows); activeTermId = id; term.focus();
  }, 40);
  return id;
}

// ---- Dockview layout engine scripts ------------------------------------------------------------
// Loaded on every normal launch. Classic recovery mode returns from startLayoutEngine() before this
// list is touched, so `--classic-layout` creates no Dockview script tag at all — index.html itself
// references none of them, which is what makes that guarantee checkable rather than asserted.
//
// Injected dynamically rather than listed in index.html precisely so recovery mode can decline
// them. They load in dependency order, from LOCAL FILES ONLY — no CDN, no remote asset.
const DOCKVIEW_SCRIPTS = [
  '../node_modules/dockview/dist/dockview.js',   // vendor UMD bundle -> window.dockview
  'dockview-fit-policy.js',
  'dockview-panel-policy.js',
  // The SAME schema module main validates with, loaded here as a classic script so the renderer can
  // validate immediately before every fromJSON. It lives beside main.js rather than in renderer/
  // precisely because both processes load it — one file, one set of rules, no drift.
  '../dockview-layout-policy.js',
  'dockview-prototype.js',                       // last: it depends on all three policies
];

// ---- Library singleton docking (PROTOTYPE ONLY) ------------------------------------------------
// The Library is ONE element that lives in the tab strip and carries every listener library-view.js
// and report-followup.js bound to it. The prototype moves that exact node into a Dockview panel and
// must be able to return it to the precise position it came from.
//
// `#libraryPane` is an inert id added to the existing production section purely as this seam's
// anchor; nothing on the default path reads it. If it is ever missing, every caller here reports a
// bounded refusal — there is deliberately no fallback markup and no silent null path, because a
// silent null is exactly what made Add Library discard clicks without a trace.
const LIBRARY_SELECTOR = '#libraryPane';
// A zero-size marker parked at the Library's original position. Storing the parent alone is not
// enough: siblings can change while the Library is docked, and only a placeholder survives that.
let libraryHomePlaceholder = null;
// A HELD REFERENCE to the docked element. This is load-bearing, not defensive: the adapter unmounts
// a pane (detaching it from the document) BEFORE releasing it, so by the time undock runs a
// `document.querySelector` lookup returns null and the singleton would be stranded outside the DOM
// with no way back. The real-Electron bootstrap harness caught exactly that.
let libraryDockedElement = null;

function libraryElement() { return document.querySelector(LIBRARY_SELECTOR) || libraryDockedElement; }

/**
 * Move the Library out of the tab strip, leaving a placeholder at its exact position.
 * Returns the element on success, or null if the Library DOM is missing.
 * Idempotent: docking an already-docked Library returns the same element and moves nothing.
 */
function dockLibraryElement() {
  const el = libraryElement();
  if (!el) return null;
  if (libraryHomePlaceholder) return el;      // already docked — do not create a second placeholder
  const placeholder = document.createComment('dockview-prototype: Library home');
  el.parentNode.insertBefore(placeholder, el);
  libraryHomePlaceholder = placeholder;
  libraryDockedElement = el;
  return el;
}

/**
 * Return the Library to the exact position it was taken from and drop the placeholder.
 * Idempotent: undocking a Library that is not docked is a no-op, never a throw.
 */
function undockLibraryElement() {
  const el = libraryDockedElement || document.querySelector(LIBRARY_SELECTOR);
  const placeholder = libraryHomePlaceholder;
  libraryHomePlaceholder = null;
  libraryDockedElement = null;
  if (!el || !placeholder || !placeholder.parentNode) return false;
  placeholder.parentNode.insertBefore(el, placeholder);
  placeholder.parentNode.removeChild(placeholder);
  return true;
}

// ---- The audio-control seam is GONE -----------------------------------------------------------
// The prototype borrowed the app-owned `.tts-controls` element into its own slot, because its
// full-screen opaque overlay covered the Terminals toolbar and made Dictate unreachable. The
// production surface is embedded BELOW that toolbar, so the controls are never covered and never
// need to move. The whole borrow/restore mechanism — selector, placeholder, held reference,
// last-resort parent, dock/undock helpers, count preflight and the adapter's rollback — is deleted
// rather than left dormant: dead machinery around a live audio surface is a liability, and the
// safest reparenting code is the code that does not exist.
//
// `.tts-controls` therefore stays exactly where index.html puts it, keeping every handler
// setupSTTControls()/setupTTSControls() and the ccSTT/ccTTS modules bind to it, and dictation
// destination locking continues to key off `activeTermId` rather than DOM position.

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error(`failed to load ${src}`));
    document.head.appendChild(el);
  });
}

// ---- Production layout engine ------------------------------------------------------------------
// THE LIVE ADAPTER INSTANCE, held in module scope. The prototype published this on
// `window.ccDockviewPrototypeInstance` and then read it back as an authority in the close path,
// which meant any script in the renderer could substitute a fake and redirect pane closure. It is
// now a module-local that nothing outside this file can reach or replace.
let layoutInstance = null;

/** True when Dockview is the live terminal workspace. */
function dockviewIsActive() { return layoutInstance !== null; }

/** True when THIS adapter owns `paneId`. The single source of truth for resize/maximize routing. */
function paneIsDocked(paneId) {
  if (!layoutInstance) return false;
  try { return layoutInstance.ownedPaneIds().indexOf(paneId) !== -1; }
  catch { return false; }
}

/**
 * Give a pane's resizing back to the app's OWN grid ResizeObserver.
 *
 * The exact inverse of the adapter's `suspendAppResizeObserver`, and the reason a rolled-back
 * adoption leaves a pane that still resizes. It reconnects the EXISTING observer object —
 * `observe()` on an already-constructed ResizeObserver re-establishes the subscription — because a
 * freshly constructed one would be a SECOND owner alongside the original, which is the exact
 * double-resize failure the suspend exists to prevent.
 *
 * Idempotent by the `roConnected` record, so calling it on a pane that already owns its resizing
 * cannot subscribe twice. A missing terminal body is a visible refusal, never a silent no-op:
 * a pane that resizes with nobody listening looks identical to one that works until the window moves.
 *
 * @returns {boolean} true when the pane's own observer is (or already was) live.
 */
function resumeAppResizeObserver(paneId) {
  const t = terms.get(paneId);
  if (!t || !t.ro) return false;
  if (t.roConnected === true) return true;
  const body = t.pane.querySelector('.term-body');
  if (!body) {
    appendLog(`[dockview] REFUSED to resume grid resizing for ${paneId}: the terminal body is missing\n`);
    return false;
  }
  t.ro.observe(body);
  t.roConnected = true;
  return true;
}

/**
 * Maximize / restore a DOCKVIEW-OWNED pane. Only ever reached for a pane `paneIsDocked` reports as
 * owned, so the classic grid maximizer is not an alternative here and is deliberately never called:
 * it would hide the siblings of a grid that is not even on screen.
 *
 * A refusal from the layout engine is a FULL STOP with a visible reason. Refits are the adapter's,
 * through its gated fit controllers — running `fitAllTerms` here would be a second resize owner.
 */
function maximizeDockedPane(paneId) {
  let result = null;
  try { result = layoutInstance.maximizePane(paneId); }
  catch { result = null; }
  if (!result) {
    appendLog(`[dockview] maximize REFUSED for ${paneId} — the layout engine owns this pane and `
      + 'declined the request; the classic grid maximizer was NOT used and nothing changed\n');
    return false;
  }
  refreshDockedMaximizeGlyphs();
  return true;
}

/**
 * Keep the ⛶/🗗 glyph on every DOCKED pane truthful. Dockview permits one maximized group at a
 * time, so maximizing pane B while A is maximized silently restores A — and A's button would
 * otherwise still claim to be maximized. Docked panes only: a classic pane's glyph belongs to
 * pane-maximize.js's own onLayout and must not be written from here.
 */
function refreshDockedMaximizeGlyphs() {
  for (const [tid, t] of terms) {
    if (!paneIsDocked(tid)) continue;
    const btn = t.pane.querySelector('.max');
    if (!btn) continue;
    let maximized = null;
    try { maximized = layoutInstance.isPaneMaximized(tid); } catch { maximized = null; }
    if (maximized === null) continue;   // the engine cannot answer — leave the glyph alone
    btn.textContent = maximized ? '🗗' : '⛶';
    btn.title = maximized ? 'Restore the layout' : 'Maximize pane';
  }
}

/**
 * Library navigation while Dockview is the live workspace.
 *
 * The Library is ONE element. When it is docked it physically lives inside `#terminalDock`, so
 * "go to the Library" means activating the Terminals workspace and adding — or focusing — that
 * singleton panel. Activating the (now empty) Library tabpane instead would hide the workspace the
 * Library is actually in, which is the same class of bug as showing an empty shell.
 *
 * @param {{firstLoadRefresh?: boolean}} options  `firstLoadRefresh:false` for Open Report, whose own
 *   ordered algorithm (report-followup.js `openPaneReportOrdered`) owns the initial scan and must
 *   not have `libState.loaded` flipped underneath it.
 * @returns {boolean} true when the Library is open and focused.
 */
function openLibraryInDock(options = {}) {
  switchTab('terminals');
  let result = null;
  try { result = layoutInstance.addPane('library', 'library'); }
  catch { result = { ok: false, reason: 'add-pane-threw' }; }
  // `library-already-open` is the SUCCESS shape for NAVIGATION: the adapter focused the panel the
  // user already has rather than creating a second one. Every other non-ok reason is a refusal.
  const opened = !!result && (result.ok === true || result.reason === 'library-already-open');
  if (!opened) {
    appendLog(`[dockview] Library REFUSED: ${(result && result.reason) || 'unknown'} — the Library `
      + 'was not opened, no element was moved, and no copy was made\n');
    return false;
  }
  // The existing V5b2 first-load behaviour, unchanged: the run library is scanned the first time the
  // Library is opened, and ⟳ Refresh re-scans thereafter.
  if (options.firstLoadRefresh !== false && !libState.loaded) refreshLibrary();
  return true;
}

/**
 * Bring the Library surface to the front, whichever engine is live. Classic mode and every
 * bootstrap refusal take the original tab path, byte-for-byte.
 */
function focusLibrarySurface(options = {}) {
  if (dockviewIsActive()) return openLibraryInDock(options);
  switchTab('library');
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'library'));
  return true;
}

/**
 * Show exactly one terminal surface. Both containers exist at all times; this only toggles which is
 * visible, so the classic grid is never destroyed and is always one attribute away from usable.
 */
function showTerminalSurface(which) {
  const grid = $('#terminalGrid');
  const dock = $('#terminalDock');
  if (!grid || !dock) return false;
  const useDock = which === 'dock';
  dock.hidden = !useDock;
  grid.hidden = useDock;
  return true;
}

/** One bounded, content-free refusal, and a guaranteed landing on the working grid. */
function refuseLayoutEngine(reason) {
  appendLog(`[dockview] REFUSED: ${reason} — layout engine not started, classic grid left usable\n`);
  showTerminalSurface('grid');
}

/**
 * Adopt terminal panes that already exist — panes created while the Dockview scripts were still
 * loading, which is a real race because startup is async and `+ Shell` is clickable immediately.
 *
 * ALL-OR-NOTHING. A partially adopted workspace would leave the unadopted panes parented to the
 * hidden classic grid: alive, holding a PTY, and invisible. That is precisely the "hidden pane"
 * the work order forbids, so a single failure rolls every adoption back and the caller falls back
 * to the grid. No PTY is created or killed on any path here.
 *
 * @returns {boolean} true when every existing pane was adopted.
 */
function adoptExistingPanes() {
  if (!layoutInstance) return false;
  const adopted = [];
  for (const id of [...terms.keys()]) {
    let result = null;
    try { result = layoutInstance.addPane(id, 'terminal'); }
    catch { result = { ok: false, reason: 'adopt-threw' }; }
    if (result && result.ok) { adopted.push(id); continue; }

    appendLog(`[dockview] adopt REFUSED for ${id}: ${(result && result.reason) || 'unknown'} — `
      + `rolling back ${adopted.length} adopted pane(s); no PTY was created or killed\n`);
    // Release each adopted pane from the adapter FIRST. That disposes its fit controller and
    // disconnects the adapter's own ResizeObserver, so the pane arrives back at the grid with NO
    // resize owner at all — which `returnAllPanesToGrid` then fixes by reconnecting the app's.
    for (const doneId of adopted) {
      try { layoutInstance.onAppPaneClosed(doneId); } catch { /* rollback is best effort */ }
    }
    returnAllPanesToGrid();
    return false;
  }
  return true;
}

/**
 * Put every live terminal pane back under classic-grid ownership: the DOM position AND the resize
 * owner, which are two halves of the same handover and are useless apart.
 *
 * Adoption disconnects each adopted pane's app-owned ResizeObserver, because the adapter's gated
 * fit controller took over. When adoption then rolls back, the controller is disposed with it — so
 * a pane returned to the grid without this reconnect has ZERO resize owners: it looks correct until
 * the first window resize, then keeps a stale geometry forever. Reparenting by object identity
 * means the xterm, its PTY and every handler ride along with the element.
 *
 * Ends with ONE bounded refit for the whole transition (not one per pane): `fitAllTerms` skips
 * docked panes, and by this point nothing is docked, so it is exactly the classic-grid fitter doing
 * exactly one pass. A fit that changes the geometry sends its own `pty-resize` through xterm's
 * `onResize`, so no separate resize message is issued here.
 */
function returnAllPanesToGrid() {
  const grid = $('#terminalGrid');
  if (!grid) return;
  for (const [id, t] of terms) {
    if (t && t.pane && t.pane.parentNode !== grid) {
      try { grid.appendChild(t.pane); } catch { /* best effort — the refusal already reported */ }
    }
    resumeAppResizeObserver(id);
  }
  fitAllTerms();
}

async function startLayoutEngine() {
  // STRICT in the direction that matters. `enabled` is main's frozen boolean: true on a normal
  // launch, false under --classic-layout. The renderer cannot flip it either way, because it is
  // computed in the preload from an argv token no renderer script can write.
  if (!window.ccDockview || window.ccDockview.enabled !== true) {
    appendLog('[classic-layout] CLASSIC RECOVERY MODE ACTIVE — Dockview is not loaded and layout '
      + 'operations are unavailable. The classic grid is the terminal workspace.\n');
    showTerminalSurface('grid');
    return;
  }

  try {
    for (const src of DOCKVIEW_SCRIPTS) await loadScriptOnce(src);
  } catch {
    // The rejection carries only a src we already control; one bounded reason is the contract.
    refuseLayoutEngine('script-load-failed');
    return;
  }

  // A script element's `onload` fires when the file was FETCHED — NOT when it parsed and published
  // its API. That distinction is not theoretical: two policy scripts once fetched fine, failed to
  // parse on a global `const api` collision, and left the adapter undefined while onload reported
  // success. Verify the actual exports before anything is committed to the visible UI.
  const engine = window.ccDockviewPrototype;
  if (!engine || typeof engine.bootstrap !== 'function' || typeof engine.activate !== 'function') {
    refuseLayoutEngine('adapter-export-missing');
    return;
  }
  // Names come from the adapter's own closed literal list, so this reason cannot carry state.
  const missing = typeof engine.missingBrowserExports === 'function' ? engine.missingBrowserExports(window) : [];
  if (missing.length > 0) {
    refuseLayoutEngine(`missing-exports:${missing.join('+')}`);
    return;
  }

  // bootstrap() binds to the EMBEDDED #terminalDock, re-verifies the exports itself, wraps
  // activation in an error boundary, and strips any partial surface on failure. The grid is still
  // the visible workspace at this point and stays that way unless everything below succeeds.
  let result = null;
  try {
    result = engine.bootstrap({ win: window, doc: document, log: appendLog, buildHost: buildDockviewHost });
  } catch {
    refuseLayoutEngine('bootstrap-threw');
    return;
  }
  if (!result || result.ok !== true || !result.instance) {
    refuseLayoutEngine((result && result.reason) || 'activation-refused');
    return;
  }
  layoutInstance = result.instance;

  // Adopt first, still hidden, so a failed adoption never flashes a broken workspace.
  if (!adoptExistingPanes()) {
    try { layoutInstance.dispose(); } catch { /* teardown must not mask the refusal */ }
    layoutInstance = null;
    const dock = $('#terminalDock');
    while (dock && dock.firstChild) dock.removeChild(dock.firstChild);
    refuseLayoutEngine('pane-adoption-failed');
    return;
  }

  // ONLY NOW is the visible workspace switched. Everything above can fail with the classic grid
  // still on screen and still usable, which is the whole point of the ordering.
  showTerminalSurface('dock');
  appendLog('[dockview] production layout engine active (dockview 7.0.4).\n');

  // A READ-ONLY, bounded diagnostic surface for tests, human acceptance and support transcripts.
  // It is deliberately NOT an authority: nothing in this file (or any other) reads it, it exposes
  // no element, handle, or mutator, every accessor returns a fresh plain value, and the property is
  // non-writable and non-configurable so it cannot be swapped for a fake that lies about the state.
  // Removing it would change no application behaviour whatsoever — that is the test of whether a
  // diagnostic has quietly become load-bearing.
  try {
    Object.defineProperty(window, 'ccDockviewDiagnostics', {
      value: Object.freeze({
        snapshot: () => (layoutInstance ? layoutInstance.diagnostics() : null),
        active: () => layoutInstance !== null,
        /**
         * Who owns each live pane's resizing right now. Exactly one of the two must be true per
         * pane at every stable point: the app's grid ResizeObserver, or the adapter's gated fit
         * controller. Both true is the double-resize defect; both false is the silently-dead-resize
         * defect that a rolled-back adoption used to produce.
         */
        resizeOwners: () => [...terms.entries()].map(([paneId, t]) => ({
          paneId,
          appObserver: t.roConnected === true,
          fitController: !!(layoutInstance && layoutInstance.registry.has(paneId)),
        })),
      }),
      writable: false,
      configurable: false,
      enumerable: false,
    });
  } catch { /* a diagnostic surface must never be able to break startup */ }
}

// PANE STATUS badge instance, held at module scope because two different scopes need it: `boot()`
// constructs it and subscribes it to main's view pushes, while `buildDockviewHost()` — which runs in
// its own scope — has to reach it to re-attach badges after a Dockview layout change. It stays `null`
// until boot() runs, and every call site tolerates null rather than assuming construction succeeded.
let paneStatusBadge = null;
// S19: the "Needs you" strip, at module scope for the same reason: the pane close paths reach it.
let needsYouStrip = null;
// S19: what Pause all does to the panes (pause-all.js). Same reason: the close paths and
// openInAppTerminal reach it.
let pauseAll = null;
// S19: the cheat sheet (cheat-sheet.js); the palette command reaches it.
let cheatSheet = null;
// S19: the stall watch in the pane headers (stall-watch.js); the PTY data and close paths reach it.
let stallWatch = null;
// S19: the control room's right panel (control-focus.js); pane focus, views and closes reach it.
let controlFocus = null;

// The controlled surface the adapter is allowed to use. Everything privileged stays on this side:
// the adapter never sees cc.*, a path, a role, a prompt, or report content.
function buildDockviewHost(container) {
  return {
    bridge: window.ccDockview,
    getDockviewGlobal: () => window.dockview,
    getContainer: () => container,
    log: appendLog,
    isTerminalPane: (paneId) => terms.has(paneId),
    getPaneElement: (paneId) => {
      const t = terms.get(paneId);
      if (t) return t.pane;
      return paneId === 'library' ? libraryElement() : null;
    },
    getTerminalBody: (paneId) => {
      const t = terms.get(paneId);
      return t ? t.pane.querySelector('.term-body') : null;
    },
    fitTerminal: (paneId) => { const t = terms.get(paneId); if (t) t.fit.fit(); },
    // Hand the gated fit controller sole ownership of this pane's resizing: the app's own
    // per-pane ResizeObserver has no visibility or geometry gate, and leaving it attached would
    // give a Dockview-hosted terminal two observers and two PTY-resize senders.
    suspendAppResizeObserver: (paneId) => {
      const t = terms.get(paneId);
      if (!t || !t.ro || t.roConnected !== true) return false;
      try { t.ro.disconnect(); } catch { /* already disconnected */ }
      t.roConnected = false;
      return true;
    },
    // The inverse. Narrowly scoped to ONE pane and reconnects the EXISTING observer rather than
    // constructing a second one — see resumeAppResizeObserver. The adapter calls nothing here on a
    // normal close; this exists for the transitions where a pane leaves Dockview alive.
    resumeAppResizeObserver: (paneId) => resumeAppResizeObserver(paneId),
    measureTerminal: (paneId) => {
      const t = terms.get(paneId);
      return t ? { cols: t.term.cols, rows: t.term.rows } : null;
    },
    sendResize: resizeLivePty,
    focusPane: (paneId) => {
      const t = terms.get(paneId);
      if (t) { activeTermId = paneId; try { t.term.focus(); } catch {} }
      if (t && controlFocus) controlFocus.select(paneId);
    },
    // PANE STATUS re-attachment after a Dockview layout change. Dockview reparents pane elements,
    // which can drop the badge NODE; the STATE lives in the badge module keyed by pane id and is
    // unaffected, so this restores the visual without inventing or resetting a status. Returns the
    // number of badges re-attached so the adapter's own tests can assert it actually ran.
    reattachPaneStatus: () => (paneStatusBadge ? paneStatusBadge.reattachAll() : 0),
    // Pane creation goes through the EXISTING code path, so the prototype's terminals are real
    // PTYs carrying the app's own clipboard, OSC 52, TTS, Dictate, and close wiring — not stand-ins.
    createTerminalPane: () => openInAppTerminal({}),
    // The Library is a SINGLETON element that already lives in the tab strip. The prototype docks
    // that exact element and must be able to put it back; it never clones or rebuilds it, because a
    // clone would lose every listener library-view.js and report-followup.js bound to it.
    libraryAvailable: () => libraryElement() !== null,
    dockLibrary: () => dockLibraryElement(),
    undockLibrary: () => undockLibraryElement(),
    isLibraryDocked: () => libraryHomePlaceholder !== null,
    // No audio members. The adapter has no knowledge of `.tts-controls` and no way to reach it:
    // the production surface never covers the toolbar, so the element never moves.
    // Diagnostics for acceptance: a monotonic ID like "Terminal 17" does NOT mean 17 live
    // terminals. This reports what is actually live so the two can never be confused.
    liveTerminalCount: () => terms.size,
    liveTerminalIds: () => [...terms.keys()],
    // The app's single idempotent close path. Calling it twice kills one PTY once.
    closePane: (paneId) => {
      const t = terms.get(paneId);
      if (t && typeof t.closePane === 'function') t.closePane();
    },
  };
}

// ---- boot -------------------------------------------------------------------
// ---- S09: Resume or Start fresh ------------------------------------------------------------------
// Asked once at startup. Main lists the Claude panes that were open when Mako last closed
// (app/session-resume.js) and checks every Resume again in pty-start, so a row here is only a
// suggestion. Resume reopens the same role in the same folder with `claude --resume`; Start fresh
// opens it with a new conversation; either way main stops offering that session.
// Worker F item 4b: the Resume offer waits for main's start-up status check (session-resume-view.js). Made
// here, before offerResume, so it exists before any launch; the setup-state listener below feeds it.
const statusWait = (window.ccSessionResumeView && window.ccPaneStatus && window.ccPaneStatusBadge)
  ? window.ccSessionResumeView.createStatusWait() : null;
// The first screen's "N panes to resume" button (#resumeBanner). Mako opens on the Agents screen
// (or the brain tab), while the offer lives on the Terminals screen, so Blue saw "nothing to resume"
// (2026-12-23). The banner sits outside the top bar, which the three-tab layout hides off the control
// room, so it shows on every tab. A click goes to the control room's Terminals screen and focuses the
// offer's first button.
function showResumeBanner(n) {
  const banner = $('#resumeBanner');
  const btn = $('#resumeBannerBtn');
  if (!banner || !btn) return;
  banner.hidden = !(n > 0);
  btn.textContent = n > 0 ? window.ccSessionResumeView.countLabel(n) : '';
}
// It focuses the first Resume button that can be pressed, never the offer's "Not now" (which
// would dismiss every pane on Enter), and says in Logs why when there is none.
function openResumeOffer() {
  if (!goToView('terminals', 'Terminals')) return false;
  const host = $('#resumeHost');
  const target = host && host.querySelector('.resume-row button.accent:not([disabled])');
  if (target) { target.scrollIntoView({ block: 'nearest' }); target.focus(); return true; }
  const waiting = host && host.querySelector('.resume-row button.accent');
  appendLog(waiting ? '[resume] a pane is still starting\n' : '[resume] nothing left to resume\n');
  return false;
}
async function offerResume() {
  const host = $('#resumeHost');
  if (!host || !window.ccSessionResumeView) return;
  const bannerBtn = $('#resumeBannerBtn');
  if (bannerBtn) bannerBtn.onclick = openResumeOffer;
  const dismiss = async (row) => {
    try {
      const result = await cc.sessionResumeDismiss(row.sessionId);
      if (!result || result.ok !== true) appendLog(`[resume] could not record your choice: ${(result && result.error) || 'unknown'}\n`);
    } catch {
      appendLog('[resume] could not record your choice: ipc-rejected\n');
    }
  };
  async function launch(row, resume) {
    // Maximum sends Claude tasks to a cloud session, which cannot use this local recovery offer.
    if (state.authority === 'maximum') {
      appendLog('[resume] Maximum starts no local Claude pane. Pick another authority level and try again.\n');
      return false;
    }
    // S19: while Pause all is on nothing starts, and the row stays on offer (Start fresh dismisses
    // the session only after its pane started, so a refused one is still offered later).
    if (pauseAll && pauseAll.refuseStart(resume ? 'a resumed pane' : 'a fresh pane')) return false;
    // Worker F item 4b: a pane started while main still checks Claude status at start-up never
    // reports, so wait for that check (at most 20 s), then go on and say how to get its status.
    if (statusWait) {
      if (statusWait.waiting()) appendLog(window.ccSessionResumeView.WAITING_LOG);
      const waited = await statusWait.whenSettled();
      if (!waited.settled) appendLog(window.ccSessionResumeView.TIMED_OUT_LOG);
    }
    if (resume) appendLog(`[resume] resuming a ${row.role || 'claude'} pane with claude --resume\n`);
    try {
      // openInAppTerminal returns the pane id; main's acknowledgement arrives through onStarted,
      // which is called once for every returned id. No id means no pane and no PTY was requested.
      let acknowledged;
      const started = new Promise((resolve) => { acknowledged = resolve; });
      const id = await openInAppTerminal({
        worktree: row.worktree, role: row.role || undefined, cli: 'claude',
        // The model and effort the pane was started with ("Hard task": opus, xhigh), from main's
        // record; main checks both again. None recorded: the defaults, as before.
        model: row.model || undefined, effort: row.effort || undefined,
        ...(resume ? { resumeSessionId: row.sessionId } : {}),
        onStarted: acknowledged,
      });
      if (!id) return false;
      const result = await started;
      if (result?.ok !== true) return false;
    } catch {
      appendLog('[resume] could not start the pane. The recovery offer is still available.\n');
      return false;
    }
    if (!resume) await dismiss(row);
    return true;
  }
  const resumeView = window.ccSessionResumeView.create({
    document,
    host,
    roleLabel: (r) => (ROLES[r] ? ROLES[r].label : r),
    onResume: (row) => launch(row, true),
    onFresh: (row) => launch(row, false),
    onDismiss: dismiss,
    onLaunchError: () => appendLog('[resume] could not start the pane\n'),
    onCount: showResumeBanner,
  });
  let offer = null;
  try { offer = await cc.sessionResumeOffer(); } catch { offer = null; }
  if (!offer || offer.ok !== true) {
    appendLog(`[resume] could not read what to offer: ${(offer && offer.error) || 'ipc-rejected'}\n`);
    return;
  }
  if (offer.rows.length) appendLog(`[resume] ${offer.rows.length} Claude pane(s) were open when Mako last closed; offering Resume or Start fresh\n`);
  resumeView.render(offer.rows);
}

// ---- S46: the daily idle-sessions list -------------------------------------------------------------
// Main lists every recorded Claude session with its owner, state, done-when and idle time, and
// archives finished ones (app/session-hygiene.js). Checked at startup and every hour; the sessions
// idle 3 days or more show once per local day. A failed read is logged, never hidden.
const HYGIENE_CHECK_MS = 60 * 60 * 1000;
let hygieneShownDay = null;
let hygieneView = null;
async function checkSessionHygiene() {
  const host = $('#hygieneHost');
  if (!host || !window.ccSessionHygieneView) return;
  if (!hygieneView) {
    hygieneView = window.ccSessionHygieneView.create({
      document,
      host,
      roleLabel: (r) => (ROLES[r] ? ROLES[r].label : r),
      onSaveDoneWhen: (row, text) => cc.sessionHygieneDoneWhen(row.sessionId, text),
    });
  }
  let answer = null;
  try { answer = await cc.sessionHygieneList(); } catch { answer = null; }
  if (!answer || answer.ok !== true) {
    appendLog(`[hygiene] could not read the session list: ${(answer && answer.error) || 'ipc-rejected'}\n`);
    return;
  }
  if (!window.ccSessionHygieneView.shouldShow(hygieneShownDay, answer)) return;
  hygieneShownDay = answer.day;
  appendLog(`[hygiene] ${answer.idle.length} Claude session(s) idle ${answer.idleDays} days or more\n`);
  hygieneView.render(answer.idle, answer.idleDays);
}

// ---- S66 shared navigation ------------------------------------------------------------------
// The three-tab shell (shell-nav.js) wraps today's layout as the control room tab. If it can't
// start, it says so in the Logs tab and the old layout stays the whole app (index.html keeps the
// shell hidden in markup), never a blank window.
let shell = null;
let emblemRail = null;
// The emblem rail mirrors the repo picker's options (S66).
function refreshEmblemRail() {
  if (!emblemRail) return;
  const sel = $('#repoSelect');
  const repos = Array.from(sel.options).filter((o) => o.value).map((o) => ({ value: o.value, name: o.textContent }));
  emblemRail.render(repos, sel.value);
}
// Go to a view of today's app: leave the Settings page, bring the control room forward, and press
// the view's own tab button (so the Library keeps its Dockview routing). Refuses visibly before
// boot has wired the button.
function goToView(tab, label) {
  if (shell) {
    shell.closeSettings();
    if (shell.getState().layout === 'tabs') shell.setTab('control');
  }
  const btn = document.querySelector(`.tab[data-tab="${tab}"]`);
  if (!btn) { appendLog(`[shell] the ${label} view is missing\n`); return false; }
  if (typeof btn.onclick !== 'function') { appendLog(`[shell] the ${label} view is still starting\n`); if (shell) shell.showNotice(`${label} is still starting. Try again in a moment.`, 6000); return false; }
  btn.click();
  return true;
}
const VIEWS = [['agents', 'Agents'], ['terminals', 'Terminals'], ['library', 'Library and Video Scout'], ['logs', 'Logs']];
function shellCommands() {
  const cmds = [];
  for (const [tab, label] of VIEWS) cmds.push({ id: `view:${tab}`, label: `Open ${label}`, group: 'Control room', run: () => goToView(tab, label) });
  cmds.push({ id: 'cheat-sheet', label: 'Show the cheat sheet (keys and phrases)', group: 'Control room', run: () => {
    if (!cheatSheet) { appendLog('[cheat-sheet] not available (see the line above)\n'); if (shell) shell.showNotice('The cheat sheet is not available. The keys are on the Settings page.', 6000); return; }
    cheatSheet.open();
  } });
  cmds.push({ id: 'agent:new', label: 'New agent', group: 'Control room', run: () => {
    if (shell) { shell.closeSettings(); if (shell.getState().layout === 'tabs') shell.setTab('control'); }
    const btn = $('#newAgent');
    if (typeof btn.onclick !== 'function') { appendLog('[shell] New agent is still starting\n'); if (shell) shell.showNotice('New agent is still starting. Try again in a moment.', 6000); return; }
    btn.click();
  } });
  // Agents (worktrees) of the repo in use: the Agents view, with that agent's card focused. S73: live
  // agents have a card, and so do the worktrees of each group open in the sidebar.
  state.worktrees.forEach((wt, i) => {
    cmds.push({ id: `agent:${i}`, label: `Agent: ${displayNameOf(wt)}`, group: 'Agents', run: () => {
      if (!goToView('agents', 'Agents')) return;
      const card = agentCards.get(wt.path);
      const target = card && card.querySelector('button');
      if (target) target.focus(); else appendLog('[shell] that agent has no card on the Agents view (its sidebar group is closed, or it is no longer listed)\n');
    } });
  });
  // Repos, from the repo picker's own options (text only; the picker's change handler switches).
  const sel = $('#repoSelect');
  if (sel) {
    for (const opt of Array.from(sel.options)) {
      if (!opt.value) continue;
      cmds.push({ id: `repo:${opt.value}`, label: `Repo: ${opt.textContent}`, group: 'Repos', run: () => {
        if (shell) { shell.closeSettings(); if (shell.getState().layout === 'tabs') shell.setTab('control'); }
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change'));
      } });
    }
  }
  return cmds;
}
// The sidebar's "Everything else" section (brief 8); the shell adds Settings itself.
function shellSidebarItems() {
  return [
    { label: 'Library and Video Scout', run: () => goToView('library', 'Library and Video Scout') },
    { label: 'Quick Links', run: () => { if (goToView('agents', 'Agents')) { const q = $('#quickLinksTitle'); if (q) q.scrollIntoView({ block: 'nearest' }); } } },
    { label: 'Logs', run: () => goToView('logs', 'Logs') },
  ];
}
// Today's settings on the Settings page: the theme (the same select's options and handler) and the
// projects folder (today's 📁 button).
// S79: the safe phrase's box on the Settings page (safe-phrase-view.js). The phrase window for a
// Tier 3 lane is window.ccSafePhraseView.askForLane, which S81's plan card calls.
function fillSafePhraseSettings() {
  const body = $('#makoSettings-phrase-body');
  if (!body || !window.ccSafePhraseView) { appendLog('[safe-phrase] the Settings box could not be placed; Tier 3 stays refused until a phrase is set\n'); return; }
  window.ccSafePhraseView.mountSettingsBox(document, body, cc, appendLog);
}
// S95: the build mode switch in the top bar, next to Pause all (build-mode-switch.js). It names the
// rail repository by its folder name, as main's build-mode channels take it.
let buildModeSwitch = null;
function buildModeRepo() { return state.repo ? String(state.repo).split(/[\\/]/).pop() : ''; }
function mountBuildModeSwitch() {
  const slot = $('#makoStatusSlot');
  if (!slot || !window.ccBuildModeSwitch) { appendLog('[build-mode] the top-bar switch could not be placed; the mode in force still applies to every lane start\n'); return; }
  buildModeSwitch = window.ccBuildModeSwitch.mount(document, slot, cc, buildModeRepo, appendLog);
}
function fillGeneralSettings() {
  const body = $('#makoSettings-general-body');
  const theme = $('#themeSelect');
  const root = $('#changeRoot');
  if (!body || !theme || !root) { appendLog('[shell] today\'s settings could not be placed on the Settings page; they stay in the top bar\n'); return; }
  while (body.firstChild) body.removeChild(body.firstChild);
  const label = document.createElement('label');
  label.className = 'mk-check';
  label.htmlFor = 'makoThemeSelect';
  label.textContent = 'Theme (the old layout and the control room\'s panes) ';
  const pick = document.createElement('select');
  pick.id = 'makoThemeSelect';
  for (const o of Array.from(theme.options)) { const c = document.createElement('option'); c.value = o.value; c.textContent = o.textContent; pick.appendChild(c); }
  pick.value = theme.value;
  pick.onchange = () => changeTheme(pick.value);
  label.appendChild(pick);
  const folder = document.createElement('button');
  folder.type = 'button';
  folder.className = 'mk-btn';
  folder.id = 'makoChangeRoot';
  folder.textContent = 'Change projects folder';
  folder.onclick = () => root.click();
  body.appendChild(label);
  body.appendChild(folder);
  window.addEventListener('mako-shell-change', () => { pick.value = theme.value; });
}
function startShell(settings) {
  storedSharkView = settings ? settings.uiSharkView : undefined;
  // shell-nav.js reports a bad stored glow in Logs; here it only falls back to Dusk's.
  storedSharkGlow = window.ccShellNav && typeof window.ccShellNav.normalizeSharkGlow === 'function' ? window.ccShellNav.normalizeSharkGlow(settings ? settings.uiSharkGlow : undefined).glow : null;
  // S81: the saved look (uiSharkLook), checked the same way; with no glow saved, the look's own glow.
  storedSharkLook = window.ccShellNav && typeof window.ccShellNav.normalizeSharkLook === 'function' ? window.ccShellNav.normalizeSharkLook(settings ? settings.uiSharkLook : undefined).look : null;
  // A bad saved glow also gives the look's own (shell-nav.js reports it), so drawing and Settings agree.
  const glowFellBack = window.ccShellNav && typeof window.ccShellNav.normalizeSharkGlow === 'function' && settings && settings.uiSharkGlow !== undefined && settings.uiSharkGlow !== null
    && window.ccShellNav.normalizeSharkGlow(settings.uiSharkGlow).fellBack;
  if (storedSharkLook && (!settings || settings.uiSharkGlow === undefined || settings.uiSharkGlow === null || glowFellBack)) storedSharkGlow = window.ccShellNav.sharkLookGlow(storedSharkLook);
  try {
    shell = window.ccShellNav.createShell({
      doc: document, win: window, tokens: window.ccUiTokens,
      settings: settings || {},
      saveSettings: (partial) => cc.saveSettings(partial),
      log: (line) => appendLog(line),
      controlPanel: $('#makoPanel-control'),
      usagePanel: $('#usagePanel'),
      currentScope: () => { const sel = $('#repoSelect'); const o = sel && sel.selectedOptions && sel.selectedOptions[0]; return o && o.value ? o.textContent : ''; },
      extraCommands: shellCommands,
      sidebarItems: shellSidebarItems,
      // S81: the Settings page's frame rate goes to the shark's clock; 'not-started' until it has
      // started (it reads the saved rate then), and the clock's own false when it refuses the rate.
      onSharkFrameRate: (rate) => (sharkClock ? sharkClock.setFrameRate(rate) : 'not-started'),
      // The Settings page's inner glow (colours and strength, 0% hides it): drawn at once on a
      // running shark; one not started yet takes it when it starts (startShark reads storedSharkGlow).
      onSharkGlow: (glow) => {
        storedSharkGlow = glow;
        if (!sharkRenderer) return 'not-started';
        return sharkRenderer.setLook(window.ccShellNav.sharkGlowLook(glow, storedSharkLook));
      },
      // S81: the Settings page's look (the colour family), with that look's own glow: drawn at once
      // on a running shark; one not started yet takes both when it starts.
      onSharkLook: (look, glow) => {
        storedSharkLook = look;
        storedSharkGlow = glow;
        if (!sharkRenderer) return 'not-started';
        return sharkRenderer.setLook({ look, ...window.ccShellNav.sharkGlowLook(glow, look) });
      },
    });
  } catch (e) {
    shell = null;
    // createShell checks its dependencies before touching the page and takes back what it built
    // if its first render fails; these lines make sure no tab-layout marker is left either way.
    for (const a of ['data-mako-layout', 'data-mako-view', 'data-mako-tab', 'data-mako-quiet', 'data-mako-paused']) document.documentElement.removeAttribute(a);
    const shellHost = $('#makoShell'); if (shellHost) shellHost.hidden = true;
    const controlHost = $('#makoPanel-control'); if (controlHost) controlHost.hidden = false;
    appendLog(`[shell] REFUSED: the tab shell did not start (${window.ccShellNav ? window.ccShellNav.reasonOf(e) : 'shell-module-missing'}${e && e.kind ? `, ${e.kind}` : ''}); the old layout stays\n`);
    const btn = $('#makoSettingsTopbar');
    if (btn) btn.onclick = () => { appendLog('[shell] Settings is unavailable: the shell did not start (see the line above)\n'); document.querySelector('.tab[data-tab="logs"]').click(); };
    return;
  }
  const settingsBtn = $('#makoSettingsTopbar');
  if (settingsBtn) settingsBtn.onclick = () => shell.openSettings();
  fillGeneralSettings();
  fillSafePhraseSettings();
  mountBuildModeSwitch();
  try {
    emblemRail = window.ccEmblemRail.createEmblemRail({
      doc: document, host: $('#makoRail'), log: (line) => appendLog(line),
      onFavouritesChange: (list) => { void savePreference('railFavourites', list, 'the rail favourites'); },
      onSelect: (value) => {
        const sel = $('#repoSelect');
        if (shell.getState().layout === 'tabs' && shell.getState().view !== 'tab') shell.closeSettings();
        sel.value = value;
        sel.dispatchEvent(new Event('change'));
      },
    });
  } catch {
    emblemRail = null;
    appendLog('[shell] REFUSED: the repo emblem rail did not start (rail-start-failed); use the repo picker\n');
  }
  startBrainStage();
  // #728: the aquarium tab is hidden (D-163 moved it to 1.2), so its tank starts only when a hand
  // edit of settings.json shows the tab again (shell-nav.js shownTabs). Hidden, nothing is logged.
  if (shell && shell.tabs().includes('aquarium')) startAquarium();
  // Coming back to the control room: its terminals were display:none, so refit the classic grid
  // (docked panes refit through their own observers).
  window.addEventListener('mako-shell-change', (e) => {
    const d = e.detail || {};
    if (d.view === 'tab' && (d.layout === 'old' || d.tab === 'control')) setTimeout(fitAllTerms, 0);
  });
}

// ---- S18: the brain tab (brain-stage.js) ----------------------------------------------------------
// The stage reads three things per pane: its pane-status state (S06/S07's hook view), when its PTY
// last printed, and its last output lines (for the permission or question menu on screen). A card
// answer goes back through `cc.ptyWrite`, main's one `pty-write` chokepoint, and brain-stage.js only
// ever produces a digit the menu offered or Esc.
let brainStage = null;
const brainStatus = new Map(); // paneId -> { state, since }
// The latest usage figures (S11's usage read), kept by the control room's stall watch on its
// 30-second read below, so a pane stopped by its usage window shows "Waiting for reset at hh:mm"
// on the stage, never "Stalled" (brain-stage.js usageResetAt uses the stall watch's own rule).
let brainUsage = null;
// A pane's last output lines for the brain tab, read from its own terminal screen when asked (a
// stage refresh, or a card click checking the prompt still on screen) rather than kept as they
// arrive: xterm already holds the pane's output in its bounded scrollback, so the brain tab adds no
// parser and no copy (#235). Only rows since the pane last started working are read (its work
// marker; a menu answered before that is never shown again), and at most BRAIN_SCAN_ROWS of them.
// If a screen redraw starts above the marker, the tool's header may be left out: the request is
// then marked incomplete and the card shows the lines above the question, never a guessed key.
const BRAIN_SCAN_ROWS = 400;
function brainScreenLines(t) {
  const buf = t.term.buffer.active;
  const end = buf.length - 1;
  const m = t.brain.workMarker;
  // Markers live in the normal buffer; a full-screen program's alternate screen is read whole.
  const floor = buf.type === 'normal' && m && !m.isDisposed && m.line >= 0 ? m.line : 0;
  const start = Math.max(floor, end - BRAIN_SCAN_ROWS + 1);
  const rows = [];
  for (let y = start; y <= end; y++) {
    const row = buf.getLine(y);
    if (!row) continue;
    const next = y < end ? buf.getLine(y + 1) : null;
    // Keep a row's trailing spaces when the next row continues it, so a wrapped line joins whole.
    rows.push({ text: row.translateToString(!(next && next.isWrapped)), wrapped: y > start && row.isWrapped === true });
  }
  return window.ccBrainStage.screenLines(rows, { isChrome: window.PtyParser.isChrome, cutAbove: start > floor });
}
function brainNoteStatus(view) {
  if (!view || typeof view.paneId !== 'string' || !view.paneId) return;
  // A stale unknown keeps the working history; another unknown reason drops it (nextStatus).
  const prev = brainStatus.get(view.paneId);
  const next = window.ccBrainStage.nextStatus(brainStatus.get(view.paneId), view);
  if (next) {
    const state = next.state;
    // An attention straight after a turn ended (audit fix (b)) also keeps the turn's end, which
    // buildTask uses as the time only when it reads the attention as Claude's idle reminder.
    const afterEndSince = next.afterEnd === true && prev && typeof prev.since === 'number' ? prev.since : null;
    brainStatus.set(view.paneId, { state, reason: next.reason, since: Date.now(), staleFrom: next.staleFrom,
      afterEnd: next.afterEnd === true, afterEndFrom: next.afterEndFrom || '', afterEndSince });
    // Working again means any menu on screen was answered: from now on only rows from the cursor's
    // line down are read, so a later "needs you" never shows a card for a menu that is gone.
    const t = terms.get(view.paneId);
    if (state === 'working' && t && t.brain) {
      if (t.brain.workMarker) t.brain.workMarker.dispose();
      t.brain.workMarker = t.term.registerMarker(0) || null;
    }
    // Only a changed state or reason redraws the stage: a heartbeat that repeats the status (one per
    // pane every 5 seconds) changes nothing on it, and the 5-second timer below moves the clocks.
    // The Activity list records it now, tab shown or not, so the line has the time it happened.
    brainActivityNote();
    brainRefreshSoon();
  }
}
// S18: what each open pane is doing, noted for the brain tab's Activity list. No screen is read and
// nothing is drawn, so it runs while the tab is hidden too (brain-stage.js noteActivity).
let brainActivityLogged = false;
function brainActivityNote() {
  if (!brainStage) return;
  const facts = [];
  for (const id of terms.keys()) { const p = brainInput(id, { screen: false }); if (p) facts.push(p); }
  try { brainStage.noteActivity(facts); }
  catch { if (!brainActivityLogged) { brainActivityLogged = true; appendLog('[brain] REFUSED: a change could not be noted for the Activity list (activity-failed)\n'); } }
}
// Which project and branch the brain tab names for a pane, from its own folder (pane-header.js
// paneProject). Once found, a pane's project stays (its folder never moves). Until then it is asked
// again on every read, so a pane opened while the worktree list was loading, or had failed, or
// before its new worktree was listed, is named once the list has it. While the list is unread
// the tab says the repo is unknown, never "No repo".
const BRAIN_REPO_UNKNOWN = 'Repo unknown (agent list not read; see Logs)';
function brainResolveProject(t) {
  if (!t || !t.brain || t.brain.projectFixed) return;
  if (!window.ccPaneHeader) { t.brain.repo = BRAIN_REPO_UNKNOWN; return; } // logged once at the pane's start
  const p = window.ccPaneHeader.paneProject({ worktree: t.worktree, repoPath: state.repo, repoLabel: aquariumRepoLabel(),
    worktrees: state.worktrees, primaryBranch: state.primaryBranch, listed: !!state.repo && worktreesListedFor === state.repo });
  if (p.repo) { t.brain.repo = p.repo; t.brain.branch = p.branch; t.brain.projectFixed = true; return; }
  t.brain.repo = p.known ? '' : BRAIN_REPO_UNKNOWN;
  t.brain.branch = '';
}
// opts.screen false: everything but the pane's screen lines (brainActivityNote needs none).
function brainInput(id, opts) {
  const t = terms.get(id);
  if (!t || !t.brain) return null;
  brainResolveProject(t);
  const s = brainStatus.get(id);
  const screen = opts && opts.screen === false ? { lines: [], truncated: false } : brainScreenLines(t);
  return {
    id, title: t.brain.label, repo: t.brain.repo, branch: t.brain.branch, role: t.role || '', authority: t.brain.authority,
    status: s ? s.state : 'unknown', statusSince: s ? s.since : t.brain.openedAt, lastOutputAt: t.brain.lastOutputAt,
    staleFrom: s && s.staleFrom ? s.staleFrom : '',
    afterEnd: !!(s && s.afterEnd), afterEndFrom: s && s.afterEndFrom ? s.afterEndFrom : '', afterEndSince: s ? s.afterEndSince : null,
    failedTries: stallWatch ? stallWatch.failedTries(id) : 0, // issue #463: the control room's count
    recovered: stallWatch ? stallWatch.recovered(id) : false, // its new turn clearly worked since
    usageResetAt: window.ccBrainStage.usageResetAt({ status: s ? s.state : 'unknown', staleFrom: s && s.staleFrom ? s.staleFrom : '', lastOutputAt: t.brain.lastOutputAt },
      brainUsage, Date.now(), window.ccStallWatch),
    lines: screen.lines, linesTruncated: screen.truncated, inputAt: screen.inputAt,
  };
}
// Output can reach the screen after its pane's "needs you" status (xterm parses writes in batches),
// so a pane that waits on Blue refreshes the stage once its output is on screen, at most every 100 ms.
let brainOutputTimer = null;
function brainOutputParsed(id) {
  if (!brainStage || brainOutputTimer !== null) return;
  const s = brainStatus.get(id);
  if (!s || s.state !== 'attention') return;
  brainOutputTimer = setTimeout(() => { brainOutputTimer = null; brainRefreshSoon(); }, 100);
}
function brainInputs() {
  const out = [];
  for (const id of terms.keys()) { const p = brainInput(id); if (p) out.push(p); }
  return out;
}
// A redraw reads up to 400 screen rows per pane, so it runs only while the brain tab is on screen.
// brainRefreshSoon joins the events of one 16 ms frame (status changes, a pane opened) into one
// redraw; it uses a timer, not requestAnimationFrame, which stops while the window is covered though
// the page still counts as shown. While the tab is hidden it only marks the stage out of date, and
// showing the tab (mako-shell-change) or the window (visibilitychange) redraws it once.
// brainRefresh() redraws at once (the timers, the tab being shown); { force: true } redraws even
// while hidden, so a pane closed off-screen still joins the stage's finished list.
let brainRefreshFrame = null;
let brainStageStale = false;
// A minimized window counts as hidden too (windowAway, issue #906): document.hidden misses it on
// Windows, so without it a minimized Mako on the brain tab kept redrawing (last look on PR #955).
function brainStageOnScreen() { return !document.hidden && !windowAway && brainTabShowing(); }
function brainRefresh(opts) {
  if (!brainStage) return;
  if (!(opts && opts.force) && !brainStageOnScreen()) { brainStageStale = true; return; }
  if (brainRefreshFrame !== null) { clearTimeout(brainRefreshFrame); brainRefreshFrame = null; }
  // A forced redraw off screen leaves the stage due for one more when it shows (S81: its pulses wait).
  const onScreen = brainStageOnScreen();
  brainStageStale = !onScreen;
  try { brainStage.update(brainInputs(), { onScreen }); }
  catch { appendLog('[brain] REFUSED: the stage could not update (update-failed)\n'); }
}
function brainRefreshSoon() {
  if (!brainStage) return;
  if (!brainStageOnScreen()) { brainStageStale = true; return; }
  if (brainRefreshFrame !== null) return;
  brainRefreshFrame = setTimeout(() => { brainRefreshFrame = null; brainRefresh(); }, 16);
}
document.addEventListener('visibilitychange', () => { if (brainStageStale && brainStageOnScreen()) brainRefresh(); });
// S80 part 2c (d): workers' questions (V2b) as cards above the conversation, from
// `cc.composerQuestionsRead`, drawn by brain-conversation.js (createQuestionCards). Answered through
// `cc.composerQuestionAnswer` on Blue's own click only. One read at a time; a failure is shown there
// and logged once per run of failures.
let brainQuestions = null;
let brainQuestionsBusy = false;
let brainQuestionsLogged = '';
function brainQuestionsLog(reason, e) { appendLog(`[brain] REFUSED: a worker's question (${reason}${e ? `: ${brainConvoErrorKind(e)}` : ''})\n`); }
function brainQuestionsRefresh() {
  const conv = window.ccBrainConversation;
  const log = brainStage && brainStage.convoLogHost;
  if (!conv || !log || !log.parentNode || brainQuestionsBusy) return;
  if (!brainQuestions) {
    const host = document.createElement('div');
    host.id = 'makoWorkerQuestions';
    host.className = 'mk-convo-cards';
    log.parentNode.insertBefore(host, log);
    brainQuestions = conv.createQuestionCards(document, host, { answer: (id, text) => cc.composerQuestionAnswer({ question_id: id, answer: text }), log: brainQuestionsLog });
  }
  brainQuestionsBusy = true;
  Promise.resolve()
    .then(() => cc.composerQuestionsRead())
    .then((res) => conv.readQuestions(res), (e) => ({ ok: false, reason: 'read-failed', error: e }))
    .then((res) => {
      brainQuestions.show(res);
      const bad = res.ok ? (res.unreadable ? 'question-unreadable' : '') : res.reason;
      if (bad && bad !== brainQuestionsLogged) brainQuestionsLog(bad, res.error);
      brainQuestionsLogged = bad;
    })
    .catch((e) => {
      if (brainQuestionsLogged !== 'draw-failed') brainQuestionsLog('draw-failed', e);
      brainQuestionsLogged = 'draw-failed';
      brainQuestions.show({ ok: false, reason: 'draw-failed' });
    })
    .catch((e) => brainQuestionsLog('failure-line-not-drawn', e))
    .finally(() => { brainQuestionsBusy = false; });
}
// Once, when the brain tab starts (startBrainStage).
function brainQuestionsStart() {
  setInterval(() => { if (brainStageOnScreen()) brainQuestionsRefresh(); }, 5000);
  window.addEventListener('mako-shell-change', () => { if (brainTabShowing()) brainQuestionsRefresh(); });
  brainQuestionsRefresh();
}
// S81: the drawn conversation (docs/COMPOSER-V1.md V2) from the Composer's event log, read through
// `cc.composerLogRead` (read-only, main's app/composer/log-ipc.js) and drawn by
// brain-conversation.js as text only. One read in flight at a time; the column is redrawn only
// when what it shows changed. A refusal is shown in the column with its reason, never a blank.
let brainConvoBusy = false;
let brainConvoKey = '';
// The last refusal written to Logs, so a refusal that lasts is logged once per failure run, not
// on every 5-second refresh; a good read clears it.
let brainConvoLogged = '';
function brainConvoLogOnce(reason, detail) {
  if (brainConvoLogged === reason) return;
  brainConvoLogged = reason;
  appendLog(`[brain] REFUSED: the conversation could not be ${reason === 'draw-failed' ? 'drawn' : 'read'} (${reason}${detail ? `: ${detail}` : ''})\n`);
}
// A bounded, path-free word for an error: its class name and an errno code, never its message
// (as shell-nav.js errorKind).
function brainConvoErrorKind(e) {
  const name = e && typeof e.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
  const code = e && typeof e.code === 'string' && /^E[A-Z]{2,20}$/.test(e.code) ? ` ${e.code}` : '';
  return name + code;
}
function brainConvoShow(key, node) {
  if (!brainStage || !brainStage.convoLogHost || key === brainConvoKey) return;
  brainConvoKey = key;
  brainStage.convoLogHost.replaceChildren(node);
  brainStage.convoLogHost.scrollTop = brainStage.convoLogHost.scrollHeight;
}
// S81 step 2 (V4a, V4d): each node's marks ("No receipt", "Receipt unreadable", "Long run", "5 failed tries") from
// the same log read, recomputed every refresh because "Long run" depends on the clock. A read that
// fails clears them (the column says why), so no node keeps a stale mark.
function brainMarksShow(conv, records, since) {
  if (!brainStage || typeof brainStage.setMarks !== 'function') return;
  const words = new Map();
  try {
    for (const [id, mark] of conv.paneMarks(records, Date.now(), since)) words.set(id, conv.markWords(mark));
  } catch {
    brainStage.setMarks(new Map());
    appendLog('[brain] REFUSED: the node marks could not be read (marks-failed)\n');
    return;
  }
  if (!brainStage.setMarks(words)) appendLog('[brain] REFUSED: the node marks were malformed (marks-malformed)\n');
}
// S81 (S2): the shark's state is Mako's own, one of four: Listening while Blue holds Ctrl Space,
// Speaking while Mako's voice plays (tts.js reports 'speaking'), Thinking while Blue's newest
// message in the Composer log has no reply, else Idle. A message from before this Mako started
// doesn't count (#1171). The log part is kept from the last good read; a refused read drops it, so
// a stale Thinking never stays.
let sharkListening = false;
let sharkSpeaking = false;
// The glow's steady level while Mako speaks, for when the voice's own loudness can't be read. The
// clock otherwise asks tts.js for it on each frame (sharkVoiceLevelNow; voice-level.js).
const SHARK_VOICE_LEVEL = 0.6;
let sharkLogRecords = [];
let sharkLogSince; // when this Mako started (log-ipc.js runStartedAt)
let sharkStateFailed = false;
const SHARK_WORDS = { idle: 'Idle', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
function sharkStateApply() {
  const conv = window.ccBrainConversation;
  const live = sharkListening ? 'listening' : (sharkSpeaking ? 'speaking' : 'idle');
  let state = live;
  if (conv && typeof conv.sharkState === 'function') {
    try {
      state = conv.sharkState(sharkLogRecords, { listening: sharkListening, speaking: sharkSpeaking, since: sharkLogSince });
      sharkStateFailed = false;
    } catch {
      // Logged once per failure run, not every 5-second refresh.
      if (!sharkStateFailed) appendLog('[brain] REFUSED: the shark\'s state could not be read from the log (shark-state-failed); it shows Listening, Speaking or Idle, never Thinking\n');
      sharkStateFailed = true;
    }
  }
  if (!Object.prototype.hasOwnProperty.call(SHARK_WORDS, state)) state = live;
  if (sharkClock) {
    sharkClock.setState(state);
    if (typeof sharkClock.setVoiceLevel === 'function') sharkClock.setVoiceLevel(state === 'speaking' ? SHARK_VOICE_LEVEL : 0);
  }
  if (brainStage) brainStage.setShark({ state: SHARK_WORDS[state] });
}
// S81 (S2): Mako's voice status from tts.js. Only 'speaking' is Speaking; synthesizing, loading,
// an error and idle are not, so a failed or stopped voice never leaves the shark Speaking.
function sharkVoiceStatus(st) {
  const now = st === 'speaking';
  if (now === sharkSpeaking) return;
  sharkSpeaking = now;
  sharkStateApply();
}
function brainConvoRefused(reason) {
  if (brainStage && typeof brainStage.setMarks === 'function') brainStage.setMarks(new Map());
  sharkLogRecords = [];
  sharkStateApply();
  const p = document.createElement('p');
  p.className = 'mk-meta mk-convo-line mk-shark-error';
  p.setAttribute('data-entry', 'refused');
  p.textContent = `The conversation can't be read (${reason}). Your panes and the raw terminal still work.`;
  brainConvoShow(`refused:${reason}`, p);
}
function brainConvoRefresh() {
  if (!brainStage || !brainStage.convoLogHost || brainConvoBusy) return;
  const conv = window.ccBrainConversation;
  if (!conv || typeof cc.composerLogRead !== 'function') {
    brainConvoLogOnce('conversation-module-missing', !conv ? 'brain-conversation.js did not load' : 'preload has no composerLogRead');
    brainConvoRefused('conversation-module-missing');
    return;
  }
  brainConvoBusy = true;
  Promise.resolve()
    .then(() => cc.composerLogRead().catch((e) => { const err = new Error('read rejected'); err.name = brainConvoErrorKind(e).split(' ')[0]; err.code = e && e.code; err.brainReadFailed = true; throw err; }))
    .then((res) => {
      if (!res || res.ok !== true) {
        const reason = res && typeof res.reason === 'string' && /^[a-z0-9-]{1,60}$/.test(res.reason) ? res.reason : 'read-failed';
        brainConvoRefused(reason);
        return;
      }
      const records = Array.isArray(res.records) ? res.records : [];
      const unreadable = Number.isInteger(res.unreadable) ? res.unreadable : 0;
      // Marks come from the reader's whole-log pane summary, so a pane's mark survives records
      // falling out of the tail; an answer without one falls back to the tail.
      brainMarksShow(conv, Array.isArray(res.paneRecords) ? res.paneRecords : records, Number.isFinite(res.marksSince) ? res.marksSince : undefined); // worker C item 6 (2): the tail, this run's records only
      sharkLogSince = Number.isFinite(res.runStartedAt) ? res.runStartedAt : undefined;
      sharkLogRecords = records;
      sharkStateApply();
      const last = records.length ? records[records.length - 1] : null;
      const key = `ok:${records.length}:${last && Number.isInteger(last.seq) ? last.seq : 0}:${unreadable}:${res.truncated === true}`;
      // A good read ends a failure run only once the column is drawn (or already shows this log),
      // so a drawing bug that lasts is logged once, not on every refresh.
      if (key === brainConvoKey) { brainConvoLogged = ''; return; }
      const entries = conv.conversation(records, unreadable);
      if (res.truncated === true) entries.unshift({ type: 'line', seq: 0, at: null, text: 'Older entries are in the vault note and the raw terminal.' });
      if (!entries.length) entries.push({ type: 'line', seq: 0, at: null, text: 'No conversation with Mako yet.' });
      brainConvoShow(key, conv.renderEntries(document, entries));
      brainConvoLogged = '';
    })
    .catch((e) => {
      // A rejected read is read-failed; anything thrown while turning records into entries or
      // drawing them is draw-failed, so Logs names the right cause.
      const reason = e && e.brainReadFailed ? 'read-failed' : 'draw-failed';
      brainConvoLogOnce(reason, brainConvoErrorKind(e));
      try { brainConvoRefused(reason); } catch (e2) { appendLog(`[brain] REFUSED: the refusal line could not be drawn either (${brainConvoErrorKind(e2)})\n`); }
    })
    .finally(() => { brainConvoBusy = false; });
}
// S82: "What Mako knows" (V9) and Topics (V13), from `cc.knowsRead` (main's knows-ipc.js), drawn by
// knows-panel.js as text only over the right side of the brain tab. Opening a line, searching,
// choosing the vault folder and a topic phrase all act on Blue's own click or submit (the panel
// checks isTrusted before calling these). A refusal is drawn with its reason, never a blank panel.
let knowsOpen = false;
let knowsBusy = false;
function knowsRefusedLine(where, r) {
  const reason = r && typeof r.reason === 'string' && /^[a-z0-9-]{1,60}$/.test(r.reason) ? r.reason : 'read-failed';
  const detail = r && typeof r.detail === 'string' && r.detail ? `: ${r.detail.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 200)}` : '';
  appendLog(`[knows] REFUSED: ${where} (${reason}${detail})\n`);
  return reason;
}
const knowsHandlers = {
  onClose: () => knowsToggle(false),
  // A failure is written on the line Blue clicked (done) and in Logs.
  onOpen: (link, _e, done) => {
    const show = typeof done === 'function' ? done : () => {};
    Promise.resolve().then(() => cc.knowsOpen(link))
      .then((r) => { if (!r || r.ok !== true) { knowsRefusedLine('the note did not open', r); show(r || { ok: false, reason: 'read-failed' }); } else show(r); })
      .catch(() => { const r = { ok: false, reason: 'read-failed' }; knowsRefusedLine('the note did not open', r); show(r); });
  },
  onSearch: (query, _e, done) => {
    Promise.resolve().then(() => cc.knowsSearch(query))
      .then((r) => done(r || { ok: false, reason: 'read-failed' }))
      .catch(() => done({ ok: false, reason: 'read-failed' }));
  },
  onChooseVault: (_e, done) => {
    const show = typeof done === 'function' ? done : () => {};
    Promise.resolve().then(() => cc.knowsChooseVault())
      .then((r) => {
        const res = r || { ok: false, reason: 'read-failed' };
        if (res.ok !== true && res.reason !== 'cancelled') {
          knowsRefusedLine('the vault folder was not saved', res);
          // Nothing was saved (a bad pick is refused before the save), so the panel keeps the old
          // vault and every refusal is written next to the button; a redraw would hide it.
          show(res); return;
        }
        knowsRefresh(); controlDispatchRefresh();
      })
      .catch(() => { const r = { ok: false, reason: 'read-failed' }; knowsRefusedLine('the vault folder was not saved', r); show(r); });
  },
  onPhrase: (text, _e, done) => {
    Promise.resolve().then(() => cc.topicsPhrase(text))
      // A refusal stays on screen with its reason; a change redraws the lists.
      .then((r) => { done(r || { ok: false, reason: 'read-failed' }); if (r && r.ok === true) { knowsRefresh(); controlDispatchRefresh(); } })
      .catch(() => done({ ok: false, reason: 'read-failed' }));
  },
};
function knowsShow(node) {
  if (!brainStage || !brainStage.knowsHost) return;
  // Keep the search results and the typed phrase while the panel stays open: redraw only on open
  // or after an action, not on the 5-second refresh.
  const host = brainStage.knowsHost;
  const hadKeyboard = host.contains(document.activeElement);
  // A half-typed topic phrase is Blue's words: it is there again when the panel is next drawn.
  const typed = host.querySelector('.mk-topic-input');
  const words = typed ? typed.value : '';
  host.replaceChildren(node);
  const topic = host.querySelector('.mk-topic-input');
  if (topic && words) topic.value = words;
  if (hadKeyboard && !host.contains(document.activeElement)) host.focus({ preventScroll: true });
}
// Esc closes the panel, from anywhere in it (design brief 3.6 asks this of dialogs; this panel is no
// dialog, so the keyboard isn't trapped in it). In the search box with words in it, Esc clears them
// first, as in every search box. It is read on the way down (window, capture), before a pane left maximized in the hidden control room
// takes the key.
function knowsKeydown(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  if (!knowsOpen || !brainStage || !brainStage.knowsHost.contains(e.target)) return;
  e.stopPropagation();
  if (e.target.type === 'search' && e.target.value) return;
  e.preventDefault();
  knowsToggle(false);
}
function knowsRefresh() {
  if (!knowsOpen || knowsBusy || !brainStage || !brainStage.knowsHost) return;
  const panel = window.ccKnowsPanel;
  if (!panel || typeof cc.knowsRead !== 'function') {
    const p = document.createElement('p');
    p.className = 'mk-meta mk-shark-error';
    p.textContent = '"What Mako knows" can\'t start (knows-module-missing).';
    knowsShow(p);
    return;
  }
  knowsBusy = true;
  Promise.resolve().then(() => cc.knowsRead())
    .then((r) => { knowsShow(panel.renderKnows(document, r || { ok: false, reason: 'read-failed' }, knowsHandlers)); })
    .catch(() => { knowsShow(panel.renderKnows(document, { ok: false, reason: 'internal-error', detail: 'the read failed' }, knowsHandlers)); appendLog('[knows] REFUSED: the vault could not be read (read-failed)\n'); })
    .finally(() => { knowsBusy = false; });
}
function knowsToggle(force) {
  if (!brainStage || !brainStage.knowsHost) return;
  const host = brainStage.knowsHost;
  const wasOpen = knowsOpen;
  const hadKeyboard = host.contains(document.activeElement);
  knowsOpen = typeof force === 'boolean' ? force : !knowsOpen;
  host.hidden = !knowsOpen;
  // The keyboard goes into the panel as it opens, so the next Tab is its Close button and not the
  // stage behind it, and to the Mako button as the panel closes (a click on the shark opens it too).
  if (knowsOpen && !wasOpen) { host.tabIndex = -1; window.addEventListener('keydown', knowsKeydown, true); host.focus({ preventScroll: true }); }
  const makoButton = document.getElementById('makoShark');
  if (!knowsOpen && hadKeyboard && makoButton) makoButton.focus({ preventScroll: true });
  if (knowsOpen) knowsRefresh();
}
// S82: the control room's Topics list and dispatch log (V5), in its Logs view. The dispatch log is
// built from the same read-only event-log read as the brain tab's conversation (dispatch-log.js).
let controlDispatchBusy = false;
function controlDispatchRefresh() {
  const topicsHost = document.getElementById('controlTopics');
  const logHost = document.getElementById('controlDispatchLog');
  if (!topicsHost || !logHost || controlDispatchBusy) return;
  const panel = window.ccKnowsPanel;
  const dlog = window.ccDispatchLog;
  if (!panel || !dlog || typeof cc.knowsTopics !== 'function' || typeof cc.composerLogRead !== 'function') {
    const missing = (host, tag) => {
      const el = document.createElement(tag);
      el.className = 'mk-meta mk-shark-error';
      el.textContent = 'Topics and the dispatch log can\'t start (dispatch-module-missing).';
      host.replaceChildren(el);
    };
    missing(topicsHost, 'p');
    missing(logHost, 'li');
    return;
  }
  controlDispatchBusy = true;
  // The 10-second refresh must not throw away a topic phrase Blue is typing, its focus, or the
  // result line under it: they are carried over into the redrawn list.
  const redrawTopics = (res) => {
    const oldInput = topicsHost.querySelector('.mk-topic-input');
    const oldNote = topicsHost.querySelector('.mk-topic-note');
    const keep = {
      value: oldInput ? oldInput.value : '',
      focused: !!(oldInput && document.activeElement === oldInput),
      note: oldNote ? oldNote.textContent : '',
    };
    topicsHost.replaceChildren(panel.renderTopics(document, res, knowsHandlers));
    const input = topicsHost.querySelector('.mk-topic-input');
    const note = topicsHost.querySelector('.mk-topic-note');
    if (input && keep.value) input.value = keep.value;
    if (note && keep.note) note.textContent = keep.note;
    if (input && keep.focused) input.focus();
  };
  // Topics only (knows-read "topics"): this refresh never walks the vault in the main process.
  const topics = Promise.resolve().then(() => cc.knowsTopics())
    .then((r) => { redrawTopics(r && r.ok === true ? r.topics : (r || { ok: false, reason: 'read-failed' })); })
    .catch(() => { redrawTopics({ ok: false, reason: 'internal-error', detail: 'the read failed' }); });
  const log = Promise.resolve().then(() => cc.composerLogRead())
    .then((r) => {
      if (!r || r.ok !== true) {
        const li = document.createElement('li');
        li.className = 'mk-meta mk-shark-error';
        li.textContent = `The dispatch log can't be read (${knowsRefusedLine('the dispatch log could not be read', r)}).`;
        logHost.replaceChildren(li);
        return;
      }
      logHost.replaceChildren(dlog.renderRows(document, dlog.buildDispatchLog(Array.isArray(r.records) ? r.records : []), r));
    })
    .catch(() => {
      // The old rows must not stand as if current.
      const li = document.createElement('li');
      li.className = 'mk-meta mk-shark-error';
      li.textContent = `The dispatch log can't be read (${knowsRefusedLine('the dispatch log could not be read', null)}).`;
      logHost.replaceChildren(li);
    });
  Promise.allSettled([topics, log]).then(() => { controlDispatchBusy = false; });
}
function logsTabShowing() {
  const pane = document.querySelector('.tabpane[data-pane="logs"]');
  return !!(pane && pane.classList.contains('active'));
}
function brainTabShowing() {
  return !!(shell && shell.getState().layout === 'tabs' && shell.getState().view === 'tab' && shell.getState().tab === 'brain');
}
// The shark (brief 7): shark-renderer.js (an ES module, loaded after the classic scripts) draws it;
// shark-shape.js's clock decides when. It draws only while the brain tab is showing and the window
// is visible, at 30 fps by default, and holds still under reduced motion. A renderer that can't
// start (no WebGL, the module failed to load) is shown on the stage with its reason.
// A refusal's fixed kind (brain-stage.js and shark-renderer.js set `kind` on what they throw);
// anything else becomes the fallback. An exception's own text is never echoed.
function refusalKind(e, fallback) {
  return e && typeof e.kind === 'string' && /^[a-z0-9-]{1,40}$/.test(e.kind) ? e.kind : fallback;
}
let sharkClock = null;
let sharkRenderer = null;
// The window listeners startShark adds are added once (a restart after a graphics reset reuses them),
// and the restarts after a reset are counted (shark-shape.js createSharkRecovery).
let sharkWired = false;
let sharkRecovery = null;
// Issue #906: true while main says the window is minimized or hidden, which document.hidden misses
// on Windows; set by cc.onWindowAway in boot.
let windowAway = false;
// The saved stage view (uiSharkView: the shark, stars and glow, or stars only), read in startShell;
// brain-stage.js checks it and owns the picker.
let storedSharkView;
// The saved inner glow (uiSharkGlow, checked by shell-nav.js's normalizeSharkGlow), or null before
// startShell has read it (the shark then draws Dusk's glow).
let storedSharkGlow = null;
// The saved look (uiSharkLook, a shark-renderer.js LOOKS id checked by shell-nav.js's
// normalizeSharkLook), or null before startShell has read it (the shark then draws Dusk).
let storedSharkLook = null;
// The shark renderer's show switches for a stage view, or null for a value not on the list.
function sharkViewShow(view) {
  return window.ccBrainStage ? window.ccBrainStage.sharkViewShow(view) : null;
}
// The graphics came back after a reset (a driver update, sleep): the lost renderer is let go and a
// new one starts through startShark, at most SHARK_RESTART_LIMIT times; past that the stage says so.
function sharkRestored(shape) {
  if (!sharkRecovery) {
    sharkRecovery = window.ccSharkShape.createSharkRecovery({
      // Answers startShark's 'started', 'waiting' or 'failed' (createSharkRecovery logs which).
      restart: () => {
        const old = sharkRenderer;
        sharkRenderer = null;
        sharkClock = null;
        if (old) { try { old.dispose(); } catch (e) { appendLog(`[shark] REFUSED: the lost renderer did not close (${refusalKind(e, 'dispose-failed')}); starting a new one, and the old one's events are ignored\n`); } }
        return startShark(shape, { restarted: true });
      },
      log: (line) => appendLog(line),
    });
  }
  const r = sharkRecovery.restored();
  if (!r.ok && brainStage) {
    const why = r.reason === 'restart-limit' ? `it started again ${r.restarts} times, so it stays off until Mako restarts` : 'it did not start again';
    brainStage.setShark({ note: `The shark stopped after a graphics reset; ${why}`, error: true });
  }
}
// Answers 'started' (drawing now), 'waiting' (it starts once the brain tab shows or the renderer
// module loads) or 'failed' (the stage already says why).
function startShark(shape, opts) {
  const o = opts || {};
  const begin = () => {
    if (sharkRenderer || !brainStage) return false;
    // This start's own renderer: an event from an older one (a canvas a restart let go, whose WebGL
    // context lives until it is collected) is ignored, so it can't stop or restart the new shark.
    let mine = null;
    const sharkFailed = (kind) => {
      brainStage.setShark({ note: `The shark stopped (${kind})`, error: true });
      appendLog(`[shark] REFUSED: the shark stopped drawing (${kind})\n`);
    };
    try {
      // `shape` is the checked inner shape object (createShapeLoader's res.shape), never the whole
      // file. onView: Blue dragged, zoomed or reset the view, or the look changed; the clock draws a
      // frame for it (under reduced motion it has stopped after its still frame).
      sharkRenderer = window.ccSharkRenderer.create({
        host: brainStage.sharkHost, shape,
        // The stage view Blue picked (brain-stage.js SHARK_VIEWS): the shark, or only its stars and glow.
        // and the inner glow set on the Settings page.
        look: {
          ...(storedSharkLook ? { look: storedSharkLook } : {}),
          ...(storedSharkGlow ? window.ccShellNav.sharkGlowLook(storedSharkGlow, storedSharkLook) : {}),
          show: sharkViewShow(brainStage.sharkView()) || { shark: true, glow: true, stars: true },
        },
        onError: (kind) => { if (mine !== null && sharkRenderer !== mine) return; if (sharkClock) sharkClock.fail(kind); else sharkFailed(kind); },
        onRestored: () => { if (mine !== null && sharkRenderer === mine) sharkRestored(shape); },
        onView: () => { if (sharkClock) sharkClock.start(); },
        // S82: a click on the shark's body opens "What Mako knows", through brain-stage.js's
        // isBlueClick check, the same way the Mako button does.
        onSharkClick: (e) => brainStage.sharkClicked(e),
        log: (line) => appendLog(line),
      });
    } catch (e) {
      const reason = refusalKind(e, 'renderer-failed');
      brainStage.setShark({ note: `The shark can't draw here (${reason})`, error: true });
      appendLog(`[shark] REFUSED: the renderer did not start (${reason})\n`);
      return false;
    }
    mine = sharkRenderer;
    const reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    sharkClock = window.ccSharkShape.createSharkClock({
      draw: (frame) => sharkRenderer.draw(frame),
      requestFrame: (cb) => requestAnimationFrame(cb),
      cancelFrame: (id) => cancelAnimationFrame(id),
      now: () => performance.now(),
      isHidden: () => document.hidden || windowAway || !brainTabShowing(),
      prefersReducedMotion: () => !!(reduced && reduced.matches),
      voiceLevel: sharkVoiceLevelNow, // S81 (S2): the glow swells with Mako's voice
      log: (line) => appendLog(line),
      onError: sharkFailed,
    });
    // S81: the frame rate chosen on the Settings page (30 fps unless Blue chose another).
    const rate = shell ? shell.getState().sharkFrameRate : null;
    if (rate && !sharkClock.setFrameRate(rate)) appendLog('[shark] the saved frame rate was refused; drawing at 30 fps\n');
    if (!sharkWired) {
      sharkWired = true;
      // They read the current renderer and clock, so a restart after a graphics reset keeps them.
      const wake = () => { if (sharkClock) sharkClock.visibilityChanged(); };
      const fit = () => { if (sharkRenderer && brainTabShowing()) sharkRenderer.resize(); wake(); };
      document.addEventListener('visibilitychange', wake);
      window.addEventListener('mako-shell-change', fit);
      // A resize clears the canvas (setSize), so wake the clock too: under reduced motion it has
      // stopped after its still frame and would otherwise leave the stage blank.
      window.addEventListener('resize', fit);
      if (reduced && typeof reduced.addEventListener === 'function') reduced.addEventListener('change', wake);
    }
    // A new clock starts unpaused: if Blue paused the view (it still shows Resume), the shark stays
    // still, also after a graphics reset or a start deferred until the brain tab shows.
    if (brainStage.state().paused) sharkClock.pause();
    sharkClock.start();
    if (o.restarted) brainStage.setShark({ note: 'The shark is drawing again' });
    return true;
  };
  // The renderer starts the first time the brain tab shows, so a session spent in the control room
  // never creates a WebGL context.
  const whenShown = (fn) => {
    if (brainTabShowing()) { fn(); return; }
    const onChange = () => { if (brainTabShowing()) { window.removeEventListener('mako-shell-change', onChange); fn(); } };
    window.addEventListener('mako-shell-change', onChange);
  };
  if (window.ccSharkRenderer) {
    if (brainTabShowing()) return begin() ? 'started' : 'failed';
    whenShown(begin);
    return 'waiting';
  }
  let done = false;
  window.addEventListener('mako-shark-renderer-ready', () => { if (!done) { done = true; whenShown(begin); } }, { once: true });
  setTimeout(() => {
    if (done) return;
    done = true;
    if (window.ccSharkRenderer) { whenShown(begin); return; }
    brainStage.setShark({ note: 'The shark can\'t draw here (renderer-module-missing)', error: true });
    appendLog('[shark] REFUSED: the renderer module did not load (renderer-module-missing)\n');
  }, 10000);
  return 'waiting';
}
// What the finished card's Open PR and its line about the PR read: the agent list's own lists.
function brainPrLists(t) {
  return { worktree: t.worktree, repo: state.repo, worktrees: state.worktrees, worktreesListed: worktreesListedFor === state.repo,
    prs: state.agentPrs, prsNote: state.agentPrsNote, readAt: state.agentPrsReadAt, githubUrl: state.githubUrl };
}
function startBrainStage() {
  const frame = $('#makoPanel-brain');
  const host = frame && frame.querySelector('.mk-frame-main');
  if (!host || !window.ccBrainStage || !window.ccInFocusCard || !window.PtyParser || typeof window.PtyParser.isChrome !== 'function') {
    appendLog('[brain] REFUSED: the brain tab did not start (brain-module-missing); your agents are in the control room\n');
    return;
  }
  try {
    const note = host.querySelector('.mk-frame-note');
    if (note) note.remove();
    brainStage = window.ccBrainStage.createBrainStage({
      doc: document, host, inFocus: window.ccInFocusCard,
      onViewPaused: (paused) => { if (sharkClock) { if (paused) sharkClock.pause(); else sharkClock.resume(); } },
      log: (line) => appendLog(line),
      readPane: (id) => brainInput(id),
      onKeys: (id, keys) => {
        if (!terms.has(id)) return { ok: false, reason: 'pane-closed' };
        cc.ptyWrite(id, keys);
        return { ok: true };
      },
      // S18: a folded repo's emblem on the stage, by the rail's own rule for its letter and colour. The
      // groups of panes with no repo, or whose repo is not known, are no repo and get none.
      emblem: (name) => (name && name !== 'No repo' && name !== BRAIN_REPO_UNKNOWN && window.ccEmblemRail
        ? { letter: window.ccEmblemRail.emblemLetter(name), slot: window.ccEmblemRail.colourSlot(name) } : null),
      // S18: the finished card's Open PR. The PR on the pane's own branch, from the agent list's
      // worktree and PR lists of the selected project (nothing new is fetched), opened through the
      // vetted open-external path; brain-stage.js says which PR opened, or why none did.
      onOpenPr: (id) => {
        const t = terms.get(id);
        if (!t) return { ok: false, reason: 'pane-closed' };
        // The last agent refresh failed: the lists may be empty or old, so no branch is trusted.
        if (state.repo && agentRefreshFailedFor === state.repo) return { ok: false, reason: 'agents-not-read' };
        const link = window.ccBrainStage.prLinkFor(brainPrLists(t));
        if (!link.ok) return link;
        return Promise.resolve(cc.openExternal(link.url)).then((r) => {
          if (r && r.ok === true) return { ok: true, number: link.number };
          appendLog(`[brain] could not open PR #${link.number}: ${(r && r.reason) || 'unknown'}\n`);
          return { ok: false, reason: 'open-failed' };
        // The error's type only (this file never echoes an exception's message: dockview-default-path
        // test (d)); main logs open-external's own refusal with its reason.
        }, (e) => { appendLog(`[brain] could not open PR #${link.number}: open-external threw (${String((e && e.name) || 'error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'error'})\n`); return { ok: false, reason: 'open-failed' }; });
      },
      // S18: the finished card's line about that same PR. After a failed agent refresh the lists count
      // as unread, as Open PR has it.
      verdict: (id) => {
        const t = terms.get(id);
        if (!t) return '';
        const lists = { ...brainPrLists(t), branch: t.brain.branch };
        return window.ccBrainStage.prVerdict(state.repo && agentRefreshFailedFor === state.repo ? { ...lists, prs: null, agentsFailed: true } : lists);
      },
      // Open pane shows the pane itself: the control room's Terminals view, its docked tab brought
      // forward or another maximized pane restored, then focus (the aquarium's reveal path).
      onOpenPane: (id) => aquariumRevealPane(id, 'brain-open'),
      // S18: a "Ready to merge" row opens its PR on GitHub, through open-external's URL check.
      onOpenReadyPr: (n) => (Number.isInteger(n) && n > 0
        ? cc.openExternal(`https://github.com/ABlueAI/AgentCommandCenter/pull/${n}`)
        : { ok: false, reason: 'bad-pr-number' }),
      // S82: the shark opens "What Mako knows" (V9); brain-stage.js calls this on Blue's click only.
      onShark: () => knowsToggle(),
      // The stage view picker (the shark, stars and glow, or stars only): redraw a running shark at
      // once (the renderer asks the clock for a frame, so it shows under reduced motion too), and
      // save it. A shark not started yet takes it when it starts (startShark).
      sharkView: storedSharkView,
      onSharkView: (view) => {
        const show = sharkViewShow(view);
        if (!show) throw new Error('bad-shark-view');
        if (sharkRenderer && !sharkRenderer.setLook({ show })) appendLog('[shark] REFUSED: the renderer did not take the stage view\n');
        savePreference('uiSharkView', view, 'the stage view');
      },
    });
  } catch (e) {
    brainStage = null;
    appendLog(`[brain] REFUSED: the brain tab did not start (${refusalKind(e, 'start-failed')}); your agents are in the control room\n`);
    return;
  }
  // The Activity list's own notes, with their own timer, which runs while the tab is hidden too: a
  // stall is time passing, not an event. This first one is the starting point: a pane opened from
  // now on is a change.
  brainActivityNote();
  setInterval(brainActivityNote, 5000);
  brainQuestionsStart();
  // The shark's shape file (brief 7): checked strictly; a bad or missing file is shown and logged,
  // and the last good shape stays. shark-renderer.js draws it (startShark).
  if (window.ccSharkShape) {
    const loader = window.ccSharkShape.createShapeLoader({ log: (line) => appendLog(line) });
    loader.load(() => fetch('../assets/shark/shark-shape-B3.json').then((r) => { if (!r.ok) throw new Error('missing'); return r.text(); }))
      .then((res) => {
        if (res.ok) brainStage.setShark({ note: 'The shark is ready' });
        else brainStage.setShark({ note: `Shark shape refused (${res.reason})${res.fellBack ? '; using the last good shape' : ''}`, error: true });
        if (res.shape) startShark(res.shape);
      })
      .catch(() => {
        brainStage.setShark({ note: 'The shark can\'t draw here (start-failed)', error: true });
        appendLog('[shark] REFUSED: the shark did not start (start-failed)\n');
      });
  } else {
    brainStage.setShark({ note: 'Shark shape refused (shape-module-missing)', error: true });
    appendLog('[shark] REFUSED: the shape module did not load\n');
  }
  // Ctrl+F on the brain tab finds a node; elsewhere it is left alone (terminals keep their own).
  window.addEventListener('keydown', (e) => {
    if (brainStage && brainTabShowing() && window.ccBrainStage.isFindChord(e)) { e.preventDefault(); e.stopPropagation(); brainStage.focusFind(); }
  }, true);
  // Waiting minutes, the stall watch and "updated n seconds ago" move with time, not only events.
  setInterval(() => { if (brainStageOnScreen()) { brainRefresh(); brainConvoRefresh(); } }, 5000);
  setInterval(() => { if (brainStageOnScreen()) { brainDailyRefresh(); brainRightRefresh(); } }, 30000);
  window.addEventListener('mako-shell-change', () => { if (brainTabShowing()) { brainRefresh(); brainConvoRefresh(); brainDailyRefresh(); brainRightRefresh(); } });
  brainRefresh();
  brainConvoRefresh();
  brainDailyRefresh();
  brainRightRefresh();
}
// S84: the morning brief's and evening summary's states in "Right now", from knows-read('daily')
// (main's daily-notes.js status), worded by knows-panel.js's dailyLines. A failed read is an error
// line, never an empty section.
let brainDailyBusy = false;
function brainDailyRefresh() {
  if (!brainStage || typeof brainStage.setDaily !== 'function' || brainDailyBusy) return;
  const panel = window.ccKnowsPanel;
  if (!panel || typeof panel.dailyLines !== 'function' || typeof cc.knowsDaily !== 'function') {
    brainStage.setDaily([{ text: 'Brief and summary: state unknown (daily-module-missing).', error: true }]);
    return;
  }
  brainDailyBusy = true;
  Promise.resolve().then(() => cc.knowsDaily())
    .then((r) => {
      // A refused read is the read's problem, not the jobs': it is worded as such.
      if (!r || r.ok !== true) brainStage.setDaily([{ text: `Brief and summary: state not read (${String((r && r.reason) || 'read-failed').slice(0, 60)}).`, error: true }]);
      else brainStage.setDaily(panel.dailyLines(r.daily));
    })
    .catch((e) => {
      // The error's kind only: app.js never echoes an exception's text (dockview-default-path.test.js).
      const why = String((e && e.name) || 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40);
      brainStage.setDaily([{ text: `Brief and summary: state not read (read-failed: ${why}).`, error: true }]);
      appendLog(`[brain] REFUSED: the brief and summary state could not be read (read-failed: ${why})\n`);
    })
    .finally(() => { brainDailyBusy = false; });
}

// S18: the brief's own words and this week's merges in "Right now", from brain-right-read (main's
// brain-right.js: the vault's brief note, git and, at most every 30 minutes, GitHub's public API).
// A failed read is an error in both sections, never an empty panel.
let brainRightBusy = false;
let brainRightMalformedLogged = false;
function brainRightRefresh() {
  if (!brainStage || typeof brainStage.setRight !== 'function' || brainRightBusy) return;
  const refused = (reason) => ({ ok: true,
    brief: { state: 'error', reason, detail: '' },
    merges: { ok: false, reason, total: 0, items: [], sources: {} },
    ready: { ok: false, at: null, total: 0, items: [], reason } });
  if (typeof cc.brainRightRead !== 'function') { brainStage.setRight(refused('right-module-missing')); return; }
  brainRightBusy = true;
  Promise.resolve().then(() => cc.brainRightRead())
    .then((r) => {
      // Logged once per run of malformed answers: the panel reads every 30 seconds.
      const ok = brainStage.setRight(r);
      if (!ok && !brainRightMalformedLogged) appendLog('[brain] REFUSED: the right panel\'s data was malformed (right-malformed)\n');
      brainRightMalformedLogged = !ok;
    })
    .catch((e) => {
      // The error's kind only: app.js never echoes an exception's text (dockview-default-path.test.js).
      const why = String((e && e.name) || 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40);
      brainStage.setRight(refused(`read-failed: ${why}`));
      appendLog(`[brain] REFUSED: the brief and this week's merges could not be read (read-failed: ${why})\n`);
    })
    .finally(() => { brainRightBusy = false; });
}

// S19: give the shell's Pause all button its effect. A pause restored from the last run sends no
// Esc (the panes are new) but still holds new panes back; later changes come from the shell's event.
function connectPauseAll() {
  if (!pauseAll || !shell) return;
  pauseAll.setPaused(shell.getState().pausedSince, { restored: true });
  // #836: the hold follows the shell's own state, never the event's detail. Any code can dispatch a
  // 'mako-shell-change' event, and a forged one now lifts or sets nothing. Today only the shell's
  // Pause all and Resume all clicks (Blue's own click, shell-nav.js onBlueClick) call its setPaused,
  // and showComposerPause below, which only ever turns the pause on;
  // shell.setPaused is public, so a new caller must check Blue's click itself.
  window.addEventListener('mako-shell-change', () => {
    pauseAll.setPaused(shell.getState().pausedSince || null, pauseShownAs || undefined);
  });
  shell.enableSwitch('pause');
  connectComposerPause();
}

// S80 part 3: the Composer and Pause all are one pause (app/composer/pause-link.js). A pause the
// Composer made, or was in when Mako stopped, turns the shell's banner on, so Resume all is there.
let pauseShownAs = null; // how pause-all.js takes the shell change showComposerPause makes
function showComposerPause(since, opts) {
  pauseShownAs = opts;
  try { shell.setPaused(true, since); } finally { pauseShownAs = null; }
}
function connectComposerPause() {
  if (typeof cc.composerPauseState !== 'function' || typeof cc.onComposerPaused !== 'function') {
    appendLog('[pause-all] the preload bridge has no Composer pause: a pause the Composer makes can not be shown or lifted here\n');
    return;
  }
  cc.onComposerPaused((s) => {
    if (s && s.paused === true) showComposerPause(s.since, { fromComposer: true });
    if (s && s.problem) shell.showNotice(`The Composer paused, but met a problem (see Logs): ${String(s.problem).slice(0, 100)}`, 0);
  });
  const asks = pauseAll.asks();
  cc.composerPauseState()
    .then((s) => window.ccPauseAll.matchComposer(s, {
      overtaken: () => pauseAll.asks() !== asks, isPaused: () => pauseAll.isPaused(), show: showComposerPause, tellComposer: (on) => pauseAll.tellComposer(on),
      log: appendLog, notify: (text, ms) => shell.showNotice(text, ms),
    }))
    .catch((e) => {
      appendLog(`[pause-all] the Composer's pause could not be read (${brainConvoErrorKind(e)})\n`);
      shell.showNotice('Mako could not read whether the Composer is paused (see Logs).', 0);
    });
}

// S19: turn on the shell's Quiet hours switch. Its effect lives in main: while uiQuietSince is set,
// pane pop-ups are held and shown when it ends if their pane still waits (main.js isQuiet,
// pane-status-notifications.js); the taskbar dot still shows. Read aloud and dictation are Blue's own
// clicks and never read the quiet state, so they work as usual. A manual switch only; no schedule.
function connectQuietHours() {
  if (!shell) return;
  if (!shell.enableSwitch('quiet')) appendLog('[shell] REFUSED: the Quiet hours switch could not be turned on\n');
}

// ---- S20: the aquarium tab (aquarium.js, on aquarium-engine.js) -----------------------------------
// One creature per live pane, in its pane-status colour; a click on a creature or its crew row opens
// that pane in the control room. The aquarium reads each pane's id, title, repo, role and
// pane-status state (with its reason when unknown), and never writes to a pane. The tank draws only
// while the aquarium tab shows and the window is visible.
let aquarium = null;
const aquariumStatus = new Map(); // paneId -> { state, reason } from main's pane-status view
let aquariumSetupState = null; // the Claude status toolbar's setup state word, once known
function aquariumRepoLabel() {
  const sel = $('#repoSelect');
  const o = sel && sel.selectedOptions && sel.selectedOptions[0];
  return o && o.value ? o.textContent : '';
}

function aquariumPanes() {
  const out = [];
  for (const [id, t] of terms) {
    const a = t.aquarium || {};
    const s = aquariumStatus.get(id);
    out.push({ id, title: a.label || id, repo: a.repo || '', role: t.role || '', status: s ? s.state : 'unknown', reason: s ? s.reason : null });
  }
  return out;
}
// A refusal's fixed kind (aquarium.js sets `kind` on what it throws); anything else is the
// fallback. An exception's own text is never echoed.
function aquariumKind(e, fallback) {
  return e && typeof e.kind === 'string' && /^[a-z0-9-]{1,40}$/.test(e.kind) ? e.kind : fallback;
}
let aquariumSync = () => {}; // names the tank and shows or hides it; set by startAquarium
let aquariumUpdateFailed = null; // the last update failure's kind, logged once until an update works
function aquariumRefresh() {
  for (const id of Array.from(aquariumStatus.keys())) if (!terms.has(id)) aquariumStatus.delete(id);
  if (!aquarium) return;
  try {
    aquarium.update(aquariumPanes());
    aquariumUpdateFailed = null;
  } catch (e) {
    const kind = aquariumKind(e, 'update-failed');
    if (aquariumUpdateFailed !== kind) {
      aquariumUpdateFailed = kind;
      appendLog(`[aquarium] REFUSED: the tank could not update (${kind}); the crew list may be out of date\n`);
    }
  }
}
function aquariumNoteStatus(view) {
  if (!aquarium || !view || typeof view.paneId !== 'string' || !view.paneId) return;
  // The reason says why a pane is unknown (status off, no signal yet, opened before status was on);
  // aquarium.js keeps only the reasons it has words for.
  aquariumStatus.set(view.paneId, {
    state: typeof view.state === 'string' ? view.state : 'unknown',
    reason: typeof view.reason === 'string' ? view.reason : null,
  });
  aquariumRefresh();
}
// Whether Claude status is on: the toolbar's setup state word, from main's pane-status-setup-state
// and the startup read. With status off the tank says so and where to turn it on.
function aquariumNoteSetup(state) {
  aquariumSetupState = typeof state === 'string' ? state : null;
  if (!aquarium) return;
  try { aquarium.setStatusSetup(aquariumSetupState); }
  catch (e) { appendLog(`[aquarium] REFUSED: the tank could not show the Claude status setting (${aquariumKind(e, 'setup-failed')})\n`); }
}
// Bring a pane into view in the control room: switch it to its Terminals view, un-maximize another
// pane or bring a docked pane's tab forward, then focus it. Throws a refusal with a kind if the pane can't be shown.
// The brain tab's Open pane uses it too (S18), with its own reason in the restore log.
function aquariumRevealPane(id, reason = 'aquarium-open') {
  if (!terms.has(id)) { const e = new Error('pane-closed'); e.kind = 'pane-closed'; throw e; }
  shell.setTab('control');
  // The control room's own Terminals view (it may be on Agents, Library or Logs).
  switchTab('terminals');
  if (paneIsDocked(id)) {
    let panel = null;
    try { panel = layoutInstance.api().getPanel(id); } catch { panel = null; }
    if (!panel || !panel.api || typeof panel.api.setActive !== 'function') { const e = new Error('panel-missing'); e.kind = 'panel-missing'; throw e; }
    panel.api.setActive();
    // Dockview leaves a maximized group when another becomes active: keep the ⛶/🗗 buttons true.
    refreshDockedMaximizeGlyphs();
  } else if (paneMaximizer.maximizedId && paneMaximizer.maximizedId !== id) {
    paneMaximizer.restore(reason);
  }
  const t = terms.get(id);
  activeTermId = id;
  // Focus is a convenience: a pane closed in between simply isn't focused.
  setTimeout(() => { try { t.term.focus(); } catch { /* pane gone: nothing to focus */ } }, 0);
}
function aquariumShowing() {
  if (!shell || document.hidden) return false;
  const st = shell.getState();
  return st.layout === 'tabs' && st.view === 'tab' && st.tab === 'aquarium';
}
function startAquarium() {
  const frame = $('#makoPanel-aquarium');
  const host = frame && frame.querySelector('.mk-frame-main');
  // A refusal is shown on the tab itself (replacing S66's placeholder) as well as in the log.
  const refuse = (kind) => {
    appendLog(`[aquarium] REFUSED: the aquarium tab did not start (${kind}); your agents are in the control room\n`);
    if (!host) return;
    const note = host.querySelector('.mk-frame-note');
    if (note) {
      note.textContent = `The aquarium didn't start (${kind}). Your agents are in the control room.`;
      note.setAttribute('id', 'makoAquariumRefused');
    }
  };
  if (!host || !window.ccAquarium || !window.ccAquariumEngine || !window.ccUiTokens) {
    refuse('aquarium-module-missing');
    return;
  }
  const reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  try {
    aquarium = window.ccAquarium.createAquarium({
      doc: document, host, engine: window.ccAquariumEngine, tokens: window.ccUiTokens,
      log: (line) => appendLog(line),
      prefersReducedMotion: () => !!(reduced && reduced.matches),
      onOpenPane: (id) => aquariumRevealPane(id),
    });
  } catch (e) {
    aquarium = null;
    refuse(aquariumKind(e, 'start-failed'));
    return;
  }
  const frameNote = host.querySelector('.mk-frame-note');
  if (frameNote) frameNote.remove();
  aquariumNoteSetup(aquariumSetupState);
  // A failure here is logged, never thrown into boot() or an event listener.
  aquariumSync = () => {
    if (!aquarium) return;
    try {
      aquarium.setTankName(aquariumRepoLabel());
      aquarium.setShown(aquariumShowing());
    } catch (e) {
      appendLog(`[aquarium] REFUSED: the tank could not show or hide (${aquariumKind(e, 'sync-failed')})\n`);
    }
  };
  const sync = () => aquariumSync();
  window.addEventListener('mako-shell-change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('resize', () => {
    if (!aquarium || !aquariumShowing()) return;
    try { aquarium.resize(); }
    catch (e) { appendLog(`[aquarium] REFUSED: the tank could not resize (${aquariumKind(e, 'resize-failed')})\n`); }
  });
  const repoSel = $('#repoSelect');
  if (repoSel) repoSel.addEventListener('change', sync);
  aquariumRefresh();
  sync();
}

async function boot() {
  // Listen before the first await: main sends its startup notices (credential store, issue #249)
  // once the page has loaded, and ipcRenderer drops a message that arrives with no listener.
  cc.onMainError((m) => appendLog('\n[main error] ' + m + '\n'));
  cc.onMainInfo((m) => appendLog('\n[main] ' + m + '\n'));
  // Issue #906: a minimized window stops the shark, and a restore starts it again.
  cc.onWindowAway((away) => { windowAway = away; if (sharkClock) sharkClock.visibilityChanged(); if (!away && brainStageStale && brainStageOnScreen()) brainRefresh(); });
  // S82: the control room's Topics and dispatch log refresh while its Logs view shows. Started
  // before the settings read, so a refused settings file (which switches to Logs) still shows them.
  setInterval(() => { if (!document.hidden && logsTabShowing()) controlDispatchRefresh(); }, 10000);
  let s;
  try { s = await cc.getSettings(); }
  catch (error) {
    appendLog(`[settings] ${error.message}\n`);
    switchTab('logs');
    return;
  }
  applyTheme((s && s.theme) || 'obsidian');
  startShell(s);
  // S19: Pause all. Process control (a sensitive area): one Esc to each WORKING pane when Pause all
  // turns on, through the same cc.ptyWrite every keystroke uses; nothing is killed, and nothing new
  // starts while paused. The shell's button turns on only once this exists (connectPauseAll).
  pauseAll = window.ccPauseAll
    ? window.ccPauseAll.createPauseAll({
        write: (paneId, data) => { stopModeSwitch(paneId); cc.ptyWrite(paneId, data); },
        livePanes: () => [...terms.keys()],
        log: appendLog,
        notify: (text, ms) => { if (shell) shell.showNotice(text, ms); },
        composerPause: typeof cc.composerPauseSet === 'function' ? (on) => cc.composerPauseSet(on) : undefined,
        showPaused: (since) => showComposerPause(since, { restored: true }),
      })
    : null;
  if (!pauseAll) appendLog('[pause-all] pause-all.js is missing; the Pause all button stays off\n');
  // This runs right after startShell(), before anything in boot() is awaited and before wireUi() or
  // offerResume(), so a pause saved from the last run holds before any launch control can be used
  // (Codex, 270eeef).
  connectPauseAll();
  connectQuietHours();
  bindPushToTalk();
  if (s && s.ttsVoice) state.ttsVoice = s.ttsVoice;
  if (s && s.ttsSpeed) state.ttsSpeed = s.ttsSpeed;
  {
    // S10: the remembered authority level. An unknown stored value falls back to the default, visibly.
    const a = window.ccAuthorityChoice.normalizeLevel(s ? s.authority : undefined);
    state.authority = a.level;
    if (a.fellBack) appendLog(`[authority] stored level not recognised; using ${a.level}\n`);
  }
  // S73: the agent-list groups left open last time (main checked the shape when it read settings).
  if (s && s.agentGroupsOpen !== undefined) {
    if (window.ccAgentList.validOpenGroups(s.agentGroupsOpen)) state.agentGroupsOpen = new Set(s.agentGroupsOpen);
    else appendLog('[settings] agentGroupsOpen not recognised; every agent group starts closed\n');
  }
  // S73 (D-100): the rail's favourites in Blue's order (the rail refuses a bad list visibly).
  if (emblemRail && s) emblemRail.setFavourites(s.railFavourites);
  // Issue #161: a refused status check says why (the reply carries the reason, so it doesn't depend
  // on main's main-error line) and shows the key banner, never a silent "no key".
  updateKeyBanner(await geminiKeyStatusOrLog());
  // S06: not awaited, so the token check adds no IPC round trip to the boot path (pane startup is
  // timing-sensitive); a failed check leaves the banner showing and says so in the Logs tab.
  agentTokenStatusCheck.read(cc.getAgentTokenStatus);
  await refreshRepos();
  cc.onPtyExit(async ({ id, closed }) => {
    appsView.paneClosed(id); // S96: an apps pane that exited has its apps off (main removed its list)
    const t = terms.get(id);
    if (t && !closed) {
      t.ptyState = 'exited';
      if (t.modeSwitch) t.modeSwitch.noteExit('its process exited');
      scheduleAgentRender();
      t.term.options.disableStdin = true;
      t.usageParser?.flush();
      t.term.write('\r\n\x1b[90m[process exited — close this pane]\x1b[0m\r\n');
    }
    if (admissionView) {
      await admissionView.refresh().catch(() => appendLog('[admission-ui] refresh after pane exit failed\n'));
    }
  });
  wireUi();
  await quickLinksView.load();
  // Pull the controlled run's bounded counts once the bar exists. No-op with no run configured.
  if (admissionView) await admissionView.refresh();
  // The running build, from main's build-info (version + branch@commit of this checkout).
  let buildLabel = 'Mako · build unknown';
  try { const info = await cc.buildInfo(); if (info && typeof info.label === 'string') buildLabel = info.label; }
  catch { appendLog('[build] build info unavailable\n'); }
  document.title = buildLabel;
  const buildBadge = $('#audioBuild');
  if (buildBadge) { buildBadge.textContent = buildLabel; buildBadge.title = 'Running build: version, branch and commit of this checkout'; }
  appendLog(`[build] ${buildLabel}\n`);
  cc.onPtyData(({ id, data }) => {
    const t = terms.get(id);
    if (t) {
      // The brain tab reads this pane's screen, so it hears when this chunk is on it (brainOutputParsed).
      t.term.write(data, t.brain ? () => brainOutputParsed(id) : undefined);
      t.usageParser?.feed(data);
      if (t.brain) t.brain.lastOutputAt = Date.now();
    }
    if (stallWatch) stallWatch.noteOutput(id);
  });
  cc.onClaudeVideoScoutEvent(handleClaudeVideoEvent);
  if (typeof cc.onComposerLaneOpen === 'function') cc.onComposerLaneOpen(openComposerLane);
  else appendLog('[composer] the preload bridge has no onComposerLaneOpen: a Composer lane can not open a pane\n');
  // S09: the main-error listener (top of boot) is up, so a session-memory refusal or a refused Resume is shown.
  await offerResume();
  await checkSessionHygiene();
  setInterval(() => { checkSessionHygiene(); }, HYGIENE_CHECK_MS);
  setInterval(refreshAgentPrsOnTimer, AGENT_PR_REFRESH_MS);
  // S47: keep each agent's branch status current while the window is in view.
  setInterval(() => { if (!document.hidden) refreshBranchStatuses(); }, BRANCH_STATUS_POLL_MS);

// EXPERIMENT A — PROTOTYPE pane status (Claude only, one pane).
// docs/OSS-PROCUREMENT-pane-status.md — "BLUE SUBSYSTEM VERDICT: PROTOTYPE".
//
// Receive-only. Main pushes a token-free { paneId, state, reason, prototype } view; the renderer has
// no way to request status, enroll a pane, or reach the transport.
//
// PRODUCTION. The bridge is exposed unconditionally in the trusted window, so the badge and the
// toolbar control are always constructed. Whether pane status is SET UP is a runtime question the
// toolbar control asks and answers honestly — it is not a question about whether an object exists.
//
// State is keyed by the app's pane id — the same key `terms`, main's PTY map, and Dockview's registry
// use — so a badge follows its PROCESS, not its position. That is what makes a Dockview drag unable
// to hand one pane's status to another.
paneStatusBadge = (window.ccPaneStatus && window.ccPaneStatusBadge)
  ? window.ccPaneStatusBadge.createPaneStatusBadge({
      document,
      log: appendLog,
      getPaneElement: (paneId) => { const t = terms.get(paneId); return t ? t.pane : null; },
    })
  : null;
// The compact Claude status control in the existing Terminals toolbar. Its three possible actions map
// one-to-one onto three of the four zero-argument invokes; there is no control here that sets a pane's
// status, reaches a token, or names a path.
//
// CORRECTED (advisory review, finding 2). This used to query `#terminals-toolbar`, `.term-toolbar` and
// `#term-toolbar` — three selectors, NONE of which exists anywhere in index.html. Every one returned
// null, so `createSetupControl` mounted nothing and the entire setup surface was unreachable in the
// running application: there was no way to install or remove the hooks from the UI at all. The suite
// that "covered" it passed because it injected its own `getToolbarElement`, which is precisely the
// mistake — a test that supplies the integration point cannot prove the integration point exists.
//
// The real element is `.term-bar` (app/renderer/index.html), which is what Work Order 1 J.1 specified,
// and `#paneStatusHost` is the empty placeholder inside it — a sibling of `.tts-controls`, immediately
// before `#newTermShell`, mirroring `#admissionHost`. Falling back to the bar itself keeps the control
// reachable if the placeholder is ever removed, and both halves are asserted against the REAL markup.
const paneStatusSetup = (window.ccPaneStatus && window.ccPaneStatusBadge)
  ? window.ccPaneStatusBadge.createSetupControl({
      document,
      log: appendLog,
      bridge: window.ccPaneStatus,
      // No `getToolbarElement` here. The mount point is resolved by the production
      // `resolveSetupHost` inside the badge module, against this document, so a suite cannot make the
      // integration work by supplying an element the real page does not have.
    })
  : null;
// S19: the control room's "Needs you" strip (needs-you-strip.js). It reads the same token-free
// pane-status views as the badge, keyed by pane id, and its chips and the F8 jump key only focus a
// pane: nothing here sends anything to a PTY.
function focusPaneFromStrip(paneId) {
  const t = terms.get(paneId);
  if (!t) return false;
  if (!goToView('terminals', 'Terminals')) return false;
  if (layoutInstance) {
    try {
      const panel = layoutInstance.api().getPanel(paneId);
      if (panel && panel.api && typeof panel.api.setActive === 'function') panel.api.setActive();
    } catch {
      appendLog(`[needs-you] could not bring ${paneId} to the front (activate-failed)\n`);
    }
  }
  // Classic grid: another pane maximized keeps this one at display:none, so give the grid back first
  // (as the aquarium's openPaneFromAquarium does).
  if (!paneIsDocked(paneId) && paneMaximizer.maximizedId && paneMaximizer.maximizedId !== paneId) {
    paneMaximizer.restore('needs-you-jump');
  }
  activeTermId = paneId;
  try { t.term.focus(); } catch { return false; }
  return true;
}
const needsYouHost = document.getElementById('needsYouStrip');
needsYouStrip = (window.ccNeedsYouStrip && needsYouHost)
  ? window.ccNeedsYouStrip.createNeedsYouStrip({
      doc: document,
      host: needsYouHost,
      log: appendLog,
      getLabel: (paneId) => {
        const t = terms.get(paneId);
        const name = t && t.pane ? t.pane.querySelector('.name') : null;
        return name ? name.textContent : paneId;
      },
      onFocus: focusPaneFromStrip,
    })
  : null;
// S19: the stall watch. Every 30 seconds it reads S11's usage figures (a usage stop is never
// "stalled") and repaints the pane headers.
try {
  stallWatch = window.ccStallWatch.createStallWatch({
    doc: document, log: appendLog,
    getHead: (paneId) => { const t = terms.get(paneId); return t && t.pane ? t.pane.querySelector('.term-head') : null; },
  });
} catch {
  stallWatch = null;
  appendLog('[stall-watch] REFUSED: the stall watch did not start (start-failed); pane headers show no stall, and the brain tab stalls a pane on 20 silent minutes only\n');
}
if (stallWatch) {
  let stallBusy = false;
  let usageFailLogged = false;
  setInterval(async () => {
    if (stallBusy) return;
    stallBusy = true;
    try {
      let usage = null;
      try { usage = await cc.usageRead(); }
      catch { if (!usageFailLogged) { usageFailLogged = true; appendLog('[stall-watch] usage figures unreadable (usage-read-failed); a usage stop may show as stalled\n'); } }
      brainUsage = usage && usage.ok !== false ? usage : null; // the brain tab's usage stop (S18)
      stallWatch.setUsage(usage);
      stallWatch.tick();
    } finally { stallBusy = false; }
  }, 30000);
}
// S19: the right panel: S66's In-focus card for the selected pane. Open pane and Terminal focus it;
// Interrupt sends one Esc to that pane through cc.ptyWrite (process control); nothing is killed.
try {
  controlFocus = window.ccControlFocus.createControlFocus({
    doc: document, host: $('#controlFocus'), log: appendLog,
    buildCard: (d, task, hs) => window.ccInFocusCard.buildInFocusCard(d, task, hs),
    getPane: (paneId) => {
      const t = terms.get(paneId);
      if (!t || !t.pane) return null;
      const text = (sel) => { const n = t.pane.querySelector(sel); return n ? n.textContent : ''; };
      return { title: text('.term-head .name'), branch: text('.term-head .branch-tag'), authority: text('.term-head .auth-tag'), role: t.role && ROLES[t.role] ? ROLES[t.role].label : '' };
    },
    focusPane: focusPaneFromStrip,
    write: (paneId, data) => { stopModeSwitch(paneId); cc.ptyWrite(paneId, data); },
  });
} catch {
  controlFocus = null;
  appendLog('[control-focus] REFUSED: the right panel did not start (start-failed); panes work as before\n');
}
// S19: the cheat sheet, read from S66's one shortcut list each time it opens.
try {
  cheatSheet = window.ccCheatSheet.createCheatSheet({
    doc: document, buttonHost: $('#cheatSheetHost'), dialogHost: document.body,
    getShortcuts: () => (window.ccShellNav ? window.ccShellNav.SHORTCUTS : null),
    log: appendLog,
  });
} catch {
  cheatSheet = null;
  appendLog('[cheat-sheet] REFUSED: the cheat sheet did not start (start-failed); the keys are on the Settings page\n');
}
// S18 (COMPOSER-V1 V7): on the brain tab the jump key goes to the oldest red node, not away to the
// control room. true: it went there. null: no node is red. false: another tab, or a stage that may be
// out of date (its view is paused, or it could not update). null and false leave the key to the strip.
function jumpToRedNode() {
  if (!brainStage || !brainTabShowing() || brainStage.state().paused) return false;
  try {
    brainStage.update(brainInputs()); // a pane that turned red a moment ago is on the stage first
    if (!brainStage.jumpToRed()) return null;
  } catch { appendLog('[brain] REFUSED: F8 could not show the red node (jump-failed)\n'); return false; }
  if (knowsOpen) knowsToggle(false); // "What Mako knows" lies over the card
  return true;
}
if (!needsYouStrip) appendLog('[needs-you] the strip is missing (needs-you-strip.js or #needsYouStrip); panes that need you show only on their badges\n');
if (needsYouStrip) {
  // F8 on window in the capture phase, so the terminal never sees it.
  window.addEventListener('keydown', (e) => {
    if (!window.ccNeedsYouStrip.isJumpKey(e)) return;
    e.preventDefault(); e.stopPropagation();
    const went = jumpToRedNode();
    if (went === true) return;
    // No red node: the strip may still hold an agent whose turn ended (Claude Code reminds about a
    // minute later). It asks nothing, so it doesn't take Blue away from the brain tab.
    const next = went === null ? needsYouStrip.jumpNext((id) => !brainStage.asksNothing(id)) : needsYouStrip.jumpNext();
    if (next === null && brainStage && brainTabShowing()) brainStage.sayNobodyWaits(went === null);
  }, true);
  // Keep the waiting minutes current.
  setInterval(() => needsYouStrip.render(), 30000);
}
if (paneStatusBadge) {
  window.ccPaneStatus.onView((view) => {
    // The stall watch counts a failed try first, so the brain tab's refresh below already sees it.
    // A recovery repaints the headers at once, not on the next 30-second tick, and redraws the brain
    // tab (a recovery can come on a heartbeat that repeats "working"), so both tabs clear together.
    if (stallWatch && stallWatch.noteView(view) && stallWatch.recovered(view.paneId)) { stallWatch.tick(); brainRefreshSoon(); }
    brainNoteStatus(view);
    aquariumNoteStatus(view);
    if (view && typeof view.paneId === 'string' && view.paneId) {
      // The heartbeat republishes every pane's view every few seconds: rebuild the agent list only
      // when a pane's state really changed (a rebuild replaces its controls).
      const nextState = typeof view.state === 'string' ? view.state : '';
      if (agentPaneStatus.get(view.paneId) !== nextState) {
        agentPaneStatus.set(view.paneId, nextState);
        scheduleAgentRender();
      }
    }
    if (needsYouStrip) needsYouStrip.update(view);
    if (pauseAll) pauseAll.noteView(view);
    if (controlFocus) controlFocus.noteView(view);
    // Log a pane's status only when its state or reason changed: the heartbeat repeats every view
    // every few seconds, and logging each repeat pushed real errors out of the Logs tab.
    const diff = paneStatusBadge.updateAndDiff(view);
    if (diff && diff.changed && view && view.paneId) {
      appendLog(`[pane-status] ${view.paneId} -> ${diff.shown.label}${view.reason ? ` (${view.reason})` : ''}\n`);
    }
  });
}
if (paneStatusSetup) {
  window.ccPaneStatus.onSetupState((setup) => {
    if (statusWait) statusWait.note(setup);
    const shown = paneStatusSetup.render(setup);
    aquariumNoteSetup(shown && shown.state);
  });
  // Ask once at startup so the control is honest before main pushes anything.
  Promise.resolve(paneStatusSetup.refresh()).then((shown) => {
    // A state main pushed meanwhile is newer than this first read, so it is kept.
    // A failed read waits for nothing: the Resume would otherwise stall its full limit.
    if (statusWait && !statusWait.current()) statusWait.note(shown || { state: 'unread' });
    if (shown) aquariumNoteSetup(shown.state);
    // An ok:false answer (or no bridge) resolves null: say so, as a rejection does below.
    else appendLog('[pane-status] could not read setup state at startup; the control shows "off" until it can.\n');
  }).catch(() => {
    if (statusWait && !statusWait.current()) statusWait.note({ state: 'unread' });
    // A failed first read must be VISIBLE, not silent: the control stays at its "off" default and the
    // Logs tab says why. Fixed constant — no path, no settings content, no token.
    appendLog('[pane-status] could not read setup state at startup; the control shows "off" until it can.\n');
  });
}
  window.addEventListener('resize', fitAllTerms);
  // PRODUCTION layout engine. On a normal launch this loads Dockview and, only after activation and
  // pane adoption both succeed, switches the visible terminal workspace from the grid to the dock.
  // Under `--classic-layout` it returns immediately and NOTHING about Dockview is fetched, parsed,
  // styled, persisted, or initialized. See startLayoutEngine above.
  // The .catch is required, not decorative: this is a floating promise, and an unhandled rejection
  // here would be an invisible failure. Every internal path already refuses in a bounded way, so
  // this only fires if the bootstrap itself broke — and it still refuses visibly.
  startLayoutEngine().catch(() => refuseLayoutEngine('startup-failed'));
  // TTS/STT modules load after this script. Every state has an explicit UI:
  // ready wires the control; a missed ready event becomes a visible refusal.
  const ttsReady = () => { audioModules.markReady('tts'); setupTTSControls(); appendLog('[tts] module ready\n'); };
  const sttReady = () => { audioModules.markReady('stt'); setupSTTControls(); appendLog('[stt] module ready\n'); };
  if (window.ccTTS) ttsReady();
  else window.addEventListener('cc-tts-ready', ttsReady, { once: true });
  if (window.ccSTT) sttReady();
  else {
    installSTTUnavailableControl();
    window.addEventListener('cc-stt-ready', sttReady, { once: true });
  }
  setTimeout(() => {
    for (const kind of ['tts', 'stt']) {
      if (audioModules.get(kind).phase !== 'pending') continue;
      reportAudioModuleFailure(kind, 'module did not initialize; required browser bundle may be missing');
    }
  }, 2500);
}

// S66: Ctrl Space push to talk, on every tab and in both layouts. Holding it presses today's
// Dictate control (which locks the destination pane and refuses visibly); letting go of Space or
// Ctrl, or leaving the window, presses it again to stop and type the one finalized transcript.
// The hold/release logic is shell-nav.js createPushToTalk (unit-tested), including a release that
// comes before the microphone has opened. The key is consumed so it doesn't reach the terminal.
// What it is doing, or why it refused, shows in the notice line on every tab (sttNotice).
let pushToTalk = null;
function sttNotice(text, ms) {
  if (shell) shell.showNotice(text, ms);
}
function bindPushToTalk() {
  if (!window.ccShellNav || typeof window.ccShellNav.createPushToTalk !== 'function') {
    appendLog('[stt] push to talk unavailable: shell-module-missing\n');
    return;
  }
  pushToTalk = window.ccShellNav.createPushToTalk({
    isRecording: () => !!(window.ccSTT && window.ccSTT.isRecording()),
    press: () => {
      const btn = $('#sttMic');
      if (!btn || typeof btn.onclick !== 'function') {
        appendLog('[stt] push to talk: dictation is still starting; try again in a moment\n');
        sttNotice('Push to talk: dictation is still starting. Try again in a moment.', 6000);
        return false;
      }
      // Call the handler directly so its answer (started or refused) is known.
      return btn.onclick() === true;
    },
    notify: (text, ms) => { appendLog(`[stt] push to talk: ${text}\n`); sttNotice(text, ms); },
  });
  window.addEventListener('keydown', (e) => {
    if (pushToTalk.keydown(e)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('keyup', (e) => {
    if (pushToTalk.keyup(e)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('blur', () => { pushToTalk.blur(); });
}

function installSTTUnavailableControl() {
  const micBtn = $('#sttMic');
  if (!micBtn) return;
  micBtn.onclick = () => {
    const moduleState = audioModules.get('stt');
    const detail = moduleState.phase === 'failed' ? moduleState.detail : 'module is still starting';
    appendLog(`[stt] dictation engine unavailable: ${detail}\n`);
    sttNotice('Dictation is unavailable right now. Details in Logs.', 8000);
    return false;   // refused: push to talk must not wait for a recording (shell-nav createPushToTalk)
  };
}

// Wire the Whisper dictation control: push-to-talk that types the FINALIZED transcript
// into the pane LOCKED at recording start (we own the PTY write channel, so no OS
// dictation needed). Logs carry pane ID/role, character count, lifecycle, and errors
// only — never the dictated text itself.
function setupSTTControls() {
  const stt = window.ccSTT; if (!stt) return;
  const micBtn = $('#sttMic');
  // Item 3f: "Try again" transcribes the last recording stt.js kept in memory after the speech
  // model failed, for the pane that recording was locked to.
  const retryBtn = $('#sttRetry');
  let sttRetryTargetId = null;
  // S81: dictation can also go to the brain tab's message box (stt-target-lock.js MESSAGE_BOX).
  const lock = window.ccSttTargetLock;
  const messageBox = () => $('#makoMessageInput') || null;
  const isBox = (id) => !!id && id === lock.MESSAGE_BOX;
  const targetOpen = (id) => (isBox(id) ? !!messageBox() : !!id && terms.has(id));
  let sttReplaceKeptUntil = 0; // a first Dictate press over a kept recording only warns (item 3f)
  const showRetry = (show) => { if (retryBtn) retryBtn.classList.toggle('hidden', !show); };
  const showStatus = ({ state: st, detail, kept, log }) => {
    if (st === 'error' && kept === true) {
      // This failure just kept the recording: it belongs to the pane it was locked to.
      sttRetryTargetId = sttDictationTargetId;
      showRetry(true);
    } else if (st === 'error' && typeof stt.hasRetry === 'function' && stt.hasRetry()) {
      // Another failure (a new Dictate click refused before recording) while a recording is still
      // kept: the kept words keep their own pane, never the pane of the click that failed.
      showRetry(true);
    } else if (st === 'recording' || st === 'idle' || st === 'error') {
      sttRetryTargetId = null;
      showRetry(false);
    }
    if (st === 'recording') sttNotice(`Recording for ${lock.targetWords(sttDictationTargetId || '?')}. Let go of Ctrl Space (or press Stop) to type it.`, 0);
    else if (st === 'transcribing') sttNotice(isBox(sttDictationTargetId) ? 'Transcribing… The words go into the message box on the brain tab.' : 'Transcribing…', 0);
    else if (st === 'error' && typeof stt.hasRetry === 'function' && stt.hasRetry()) {
      // Item 3f: the notice says plainly that the words are not lost, and where Try again is.
      sttNotice('Dictation failed. Recording kept: press Try again on the Terminals tab of the control room. Details in Logs.', 15000);
    } else if (st === 'error') sttNotice('Dictation failed. Details in Logs.', 8000);
    else if (st === 'idle') sttNotice('', 0);
    const el = $('#sttStatus'); if (el) el.textContent = (st && st !== 'idle') ? (st + (detail ? ' — ' + detail : '')) : '';
    if (micBtn) { micBtn.textContent = st === 'recording' ? '⏺ Stop' : '🎤 Dictate'; micBtn.classList.toggle('rec', st === 'recording'); }
    if (st === 'error') {
      sttDictationTargetId = null;
      if (detail) appendLog('[stt] ' + detail + '\n');
    } else if (log === true && detail) appendLog('[stt] ' + detail + '\n'); // a recovered failure (Codex on bd6dfaa)
    // Last, and after this handler returns: a pending push-to-talk stop calls the engine, which
    // reports 'transcribing' at once; doing it here would let this 'recording' update overwrite it.
    if (pushToTalk) setTimeout(() => pushToTalk.onSttStatus(st), 0);
    // S18: the shark listens while Blue holds Ctrl Space (Mako's own state, never a task's);
    // S81: otherwise it thinks while Blue's newest message has no reply (sharkStateApply).
    sharkListening = st === 'recording';
    sharkStateApply();
  };
  // start() and stopAndTranscribe() report their expected failures themselves; anything that
  // still throws or rejects here is unexpected, so its reason is shown, never swallowed.
  const reportToggleFailure = (e) => {
    showStatus({ state: 'error', detail: stt.describeUnexpectedFailure(e) });
  };
  const runToggle = () => {
    let pending;
    try { pending = stt.toggle(); } catch (e) { reportToggleFailure(e); return false; }
    Promise.resolve(pending).catch(reportToggleFailure);
    return true;
  };
  if (micBtn && !micBtn.dataset.sttWired) {
    micBtn.dataset.sttWired = '1';
    micBtn.onclick = () => {
      // Returns true when it sent a start or stop to the engine, false when it refused (push to
      // talk reads this, so a refused start is never waited on). The click itself stays
      // synchronous; the engine's promise is watched by runToggle.
      if (stt.isStarting()) { appendLog('[stt] still waiting for the microphone…\n'); return false; } // #232: one request
      if (stt.isRecording()) return runToggle(); // second click: stop + one finalized transcript
      if (stt.isBusy()) { appendLog('[stt] still transcribing the previous dictation…\n'); sttNotice('Still typing the last dictation. Try again in a moment.', 6000); return false; }
      // S81: with the cursor in the message box, the words are for the box, never for the agent
      // pane that was used last, which the brain tab hides.
      const box = messageBox();
      const forBox = !!box && document.activeElement === box;
      if (!forBox && (!activeTermId || !terms.has(activeTermId))) { appendLog('[stt] click into an agent pane first, then 🎤.\n'); sttNotice('Dictation needs a pane or the message box: click into an agent pane in the control room, or into the message box on the brain tab.', 8000); return false; }
      // Item 3f: a new recording drops the kept one (stt.js start), so never silently. Ctrl Space
      // works on every tab while Try again sits on the control room's Terminals tab: the first press only says so,
      // and a second press within 10 seconds records the new one.
      if (typeof stt.hasRetry === 'function' && stt.hasRetry()) {
        if (!(sttReplaceKeptUntil > Date.now())) {
          sttReplaceKeptUntil = Date.now() + 10000;
          appendLog('[stt] a new dictation was held: a recording is kept for Try again\n');
          sttNotice('A recording is kept for Try again on the Terminals tab of the control room. Press Dictate or Ctrl Space again within 10 seconds to record a new one instead; the kept one is then dropped.', 10000);
          return false;
        }
        appendLog('[stt] the kept recording is dropped for a new dictation (pressed again)\n');
      }
      sttReplaceKeptUntil = 0;
      // Lock the destination NOW, before the microphone is requested: however long the
      // permission prompt or model load takes, and whatever pane is clicked meanwhile, the
      // finished transcript goes here or is refused visibly.
      sttDictationTargetId = activeTermId;
      if (forBox) sttDictationTargetId = lock.MESSAGE_BOX;
      const paneRole = (terms.get(sttDictationTargetId) || {}).role || 'shell';
      appendLog(`[stt] dictation requested — locked to ${lock.targetWords(sttDictationTargetId)}${forBox ? '' : ` (${paneRole})`}\n`);
      return runToggle(); // first click: recording starts once the microphone opens (item 3f: the model starts loading then too)
    };
  }
  if (retryBtn && !retryBtn.dataset.sttWired && typeof stt.retryLast === 'function') {
    retryBtn.dataset.sttWired = '1';
    retryBtn.onclick = () => {
      if (!stt.hasRetry()) { showRetry(false); return false; }
      if (stt.isStarting() || stt.isRecording() || stt.isBusy()) {
        appendLog('[stt] try again refused: dictation is busy\n');
        sttNotice('Dictation is busy. Try again when it finishes.', 6000);
        return false;
      }
      // The kept words go to the pane they were spoken for. If that pane has closed, Blue's own
      // Try again click is the new lock: they go to the pane in focus now, and the log says so
      // (an exception to stt-target-lock.js's "or nowhere", which applies to the recording itself).
      // Words spoken for the message box never move to an agent.
      let target = targetOpen(sttRetryTargetId) ? sttRetryTargetId : null;
      if (!target && !isBox(sttRetryTargetId) && activeTermId && terms.has(activeTermId)) target = activeTermId;
      if (!target && isBox(sttRetryTargetId)) {
        appendLog('[stt] try again refused: the message box is not there for the kept recording\n');
        sttNotice('Try again needs the message box on the brain tab, and it is not there. The recording is still kept.', 8000);
        return false;
      }
      if (!target) {
        appendLog('[stt] try again refused: no pane is open for the kept recording\n');
        sttNotice('Try again needs a pane: click into an agent pane first.', 8000);
        return false;
      }
      sttDictationTargetId = target;
      appendLog(`[stt] trying the kept recording again — locked to ${lock.targetWords(target)}${target === sttRetryTargetId ? '' : ' (its first pane has closed)'}\n`);
      Promise.resolve(stt.retryLast()).catch(reportToggleFailure);
      return true;
    };
  }
  stt.onStatus(showStatus);
  stt.onResult((text) => {
    const targetId = sttDictationTargetId;
    sttDictationTargetId = null;
    const action = window.ccSttTargetLock.resolveTranscriptDelivery({
      targetId,
      paneExists: targetOpen(targetId),
      charCount: (text || '').length,
    });
    if (isBox(targetId)) {
      let failure = '';
      if (action.deliver) { try { lock.typeInto(messageBox(), text); } catch (e) { failure = (e && e.name) || 'Error'; } }
      appendLog(failure ? `[stt] the message box did not take the ${(text || '').length}-char transcript (${failure}).\n` : action.log);
      // Not taken: stt.js keeps the recording, and it stays the box's, so Try again can't give it to an agent.
      if (!action.deliver || failure) { sttDictationTargetId = targetId; return false; }
      return true;
    }
    appendLog(action.log); // pane id + char count only, by construction — never the text
    if (!action.deliver) return false; // stt.js keeps the recording and shows Try again (item 3f)
    ptyWriteChunked(targetId, text + ' ');
    return true;
  });
}

// How loud Mako's voice is now, 0 to 1, asked by the shark's clock on each frame while it speaks;
// null (the voice module hasn't loaded) keeps the steady level.
function sharkVoiceLevelNow() { return window.ccTTS ? window.ccTTS.level() : null; }

// Populate + wire the Kokoro TTS controls (voice, speed, stop, status) once the module is up.
function setupTTSControls() {
  const tts = window.ccTTS; if (!tts) return;
  const voiceSel = $('#ttsVoice');
  if (voiceSel && !voiceSel.dataset.filled) {
    for (const v of tts.voices) {
      const o = document.createElement('option'); o.value = v.id; o.textContent = v.label; voiceSel.appendChild(o);
    }
    voiceSel.dataset.filled = '1';
    voiceSel.value = state.ttsVoice || tts.getVoice();
    tts.setVoice(voiceSel.value);
    voiceSel.onchange = () => {
      tts.setVoice(voiceSel.value);
      state.ttsVoice = voiceSel.value;
      return savePreference('ttsVoice', state.ttsVoice, 'the speech voice');
    };
  }
  const speedSel = $('#ttsSpeed');
  if (speedSel) {
    speedSel.value = String(state.ttsSpeed || 1);
    tts.setSpeed(speedSel.value);
    speedSel.onchange = () => {
      tts.setSpeed(speedSel.value);
      state.ttsSpeed = Number(speedSel.value);
      return savePreference('ttsSpeed', state.ttsSpeed, 'the speech speed');
    };
  }
  const stopBtn = $('#ttsStop');
  if (stopBtn) stopBtn.onclick = () => tts.stop();
  tts.onStatus(({ state: st, detail }) => {
    const el = $('#ttsStatus'); if (el) el.textContent = (st && st !== 'idle') ? (st + (detail ? ' — ' + detail : '')) : '';
    if (stopBtn) stopBtn.classList.toggle('hidden', st !== 'speaking' && st !== 'synthesizing' && st !== 'loading');
    if (st === 'error' && detail) appendLog('[tts] ' + detail + '\n');
    if (st === 'ready' && detail) appendLog('[tts] engine ready: ' + detail + '\n');
    sharkVoiceStatus(st);
  });
}

let repoChangeGeneration = 0;
let worktreeRefreshGeneration = 0;
// The repo whose last agent refresh failed ('' when it succeeded); the cards show it, not "No agents".
let agentRefreshFailedFor = '';
// Which repo's worktree list state.worktrees holds (set only by a successful read), so the brain
// tab can tell "not one of this repo's folders" from "the list isn't read yet".
let worktreesListedFor = '';

async function refreshRepos() {
  const generation = repoChangeGeneration;
  let response;
  try { response = await cc.listRepos(); }
  catch (e) { appendLog(`[repositories] list failed: ${e?.message || e}\n`); return; }
  if (generation !== repoChangeGeneration) return;
  if (!Array.isArray(response?.repos)) { appendLog('[repositories] list refused: invalid response\n'); return; }
  const { repos, selectedRepo } = response;
  const sel = $('#repoSelect');
  sel.innerHTML = '';
  if (repos.length === 0) {
    const o = document.createElement('option');
    // Issue #568: a folder that is missing or can't be read says so, not "no repos".
    o.textContent = response.error === 'unreadable' ? "(projects folder can't be read — see Logs)"
      : response.error === 'missing' ? '(projects folder not found — set projects root 📁; see Logs)'
        : '(no repos found — set projects root 📁)';
    o.value = '';
    sel.appendChild(o);
  }
  for (const r of repos) {
    const o = document.createElement('option');
    o.value = r;
    o.textContent = r.split(/[\\/]/).pop();
    sel.appendChild(o);
  }
  const repo = repos.includes(selectedRepo) ? selectedRepo : (repos[0] || '');
  sel.value = repo;
  await onRepoChange(repo);
}

async function onRepoChange(repo) {
  const generation = ++repoChangeGeneration;
  const github = $('#openGithub');
  if (repo !== state.repo) {
    state.repo = repo;
    state.githubUrl = '';
    state.worktrees = [];
    state.primaryBranch = '';
    worktreesListedFor = '';
    state.agentPrs = null;
    state.agentPrsReadAt = 0;
    state.agentPrsNote = '';
    agentRefreshFailedFor = '';
    renderAgents();
  }
  if (shell) shell.refreshScope();   // S66: the scope stripe names the repo in use
  void appsView.refresh();            // S96: the Connected apps screen follows the selected project
  if (buildModeSwitch) buildModeSwitch.refresh(); // S95: the switch shows this repo's mode
  refreshEmblemRail();
  aquariumSync();                     // S20: the tank is named after the repo in use
  github.disabled = !state.githubUrl;
  const agents = refreshAgents();
  // Saving the selection must not hold up repository data or startup's control wiring.
  // savePreference logs and shows its own failure, so nothing here waits on it.
  void savePreference('selectedRepo', repo, 'the selected repository');
  let url = '';
  try {
    if (repo) url = await cc.repoGithubUrl(repo);
  } catch (e) {
    appendLog(`[repositories] could not read the GitHub link: ${e?.message || e}\n`);
  }
  if (generation === repoChangeGeneration && repo === state.repo) {
    state.githubUrl = url;
    github.disabled = !url;
  }
  await agents;
}

// ---- agents -----------------------------------------------------------------
async function refreshAgents() {
  const repo = state.repo;
  const generation = ++worktreeRefreshGeneration;
  appendLog('[TIMING] refreshAgents: listWorktrees START\n');
  let all;
  let failure = '';
  try { all = repo ? await cc.listWorktrees(repo) : []; }
  catch (e) { failure = `could not refresh agents: ${e?.message || e}`; }
  if (!failure && !Array.isArray(all)) failure = 'agent refresh refused: invalid response';
  if (failure) {
    appendLog(`[repositories] ${failure}\n`);
    // Only the newest refresh of the selected repo may change what the cards say. An empty list
    // after a failure must not look like a repo with no agents, so the cards name the failure.
    if (generation !== worktreeRefreshGeneration || repo !== state.repo) return;
    agentRefreshFailedFor = repo;
    renderAgents();
    return;
  }
  appendLog(`[TIMING] refreshAgents: listWorktrees END (${all.length} items)\n`);
  if (generation !== worktreeRefreshGeneration || repo !== state.repo) return;
  agentRefreshFailedFor = '';
  // Git lists the primary checkout first, regardless of its branch.
  state.worktrees = all.slice(1);
  state.primaryBranch = all[0] && typeof all[0].branch === 'string' ? all[0].branch : '';
  // main's list-worktrees answers [] when Git fails, and a real repo always lists its primary
  // checkout, so an empty answer is an unread list: the brain tab keeps "Repo unknown" and asks again.
  worktreesListedFor = all.length > 0 ? repo : '';
  renderAgents();
  requestAgentPrs(repo);
  refreshBranchStatuses();
}

// Redraw the sidebar rows and the Agents-view cards. Every redraw tracks its .branch-status nodes
// afresh, so the poller never keeps a node or a worktree path that is no longer on screen: not the
// old repo's after a repo switch, nor the detached nodes of a redraw after a failed refresh (#635).
// It keeps keyboard focus on the same group header, card button or row Remove button, as
// scheduleAgentRender does, since the PR-data timer below redraws through here every few minutes.
function renderAgents() {
  branchStatusNodes = new Map();
  const focused = agentFocusKey();
  renderAgentList();
  renderAgentGrid();
  restoreAgentFocus(focused);
}

// ---- S47 piece 3: branch status per agent --------------------------------------
// Each agent's card and sidebar row carry a .branch-status line ("↑2 ↓1 · 3 changed"). Main reads
// them with a lock-free `git status --porcelain=v2` (app/branch-status.js), for paths it checks
// itself; the renderer only asks and shows. The refresh loop (one at a time, batches of 64, each
// failure logged once per reason) is createBranchStatusPoller in branch-status-view.js.
const BRANCH_STATUS_POLL_MS = 20000;
let branchStatusNodes = new Map();          // worktree path -> [.branch-status nodes]
// S73 rebuilds the list and the cards on every pane-status change and group toggle, not only on a
// worktree refresh, so each new node gets its path's last view at once instead of staying empty
// until the next poll (BRANCH_STATUS_POLL_MS).
const branchStatusLast = new Map();         // worktree path -> last view from the poller
const branchStatusPoller = branchStatusView.createBranchStatusPoller({
  ask: (paths) => cc.worktreeBranchStatus(paths),
  // Look the nodes up when the answer arrives: a re-render meanwhile replaced them.
  apply: (wtPath, view) => {
    branchStatusLast.set(wtPath, view);
    for (const node of branchStatusNodes.get(wtPath) || []) agentDom.applyBranchStatus(node, view);
  },
  log: (line) => appendLog(line + '\n'),
  maxBatch: 64,
});

function trackBranchStatusNode(wtPath, root) {
  const node = root.querySelector('.branch-status');
  if (!node) return;
  const list = branchStatusNodes.get(wtPath) || [];
  list.push(node);
  branchStatusNodes.set(wtPath, list);
  const last = branchStatusLast.get(wtPath);
  if (last) agentDom.applyBranchStatus(node, last);
}

function refreshBranchStatuses() {
  return branchStatusPoller.refresh([...branchStatusNodes.keys()]);
}

// S73: pull-request data (titles, ready for review, merged) for the selected repo. Main runs at most
// one `gh pr list` per repo every few minutes and caches it; this is never awaited by a refresh, and
// the list re-renders when it lands. Without it (no gh, not signed in) main logs one line and the list
// shows branches.
// The list asks again on its own just past main's 5-minute cache (AGENT_PR_TTL_MS in main.js), so a
// PR that becomes ready for review or merges reaches the list without a repository switch or a
// worktree change. Main's cache keeps it to one `gh pr list` per repository per 5 minutes; the 15
// seconds over the cache's life keep a tick from landing just inside it. A hidden window doesn't ask,
// and neither does the timer for a repository that has never had PR data this session (no gh, not
// signed in): main logs that once per ask, so the timer would repeat the line every 5 minutes. A
// repository that had PR data once is asked again on every tick, so a passing failure (no network
// after sleep, a GitHub outage) heals on its own. A repository change or a new or removed agent
// still asks again, as before.
// Each tick refreshes the worktree list too, not only the PR data (Codex's P2 on bd702dd): "Finished"
// needs a merged PR whose head is the worktree's current commit, so an agent that committed again
// and merged after the repository was opened would otherwise stay Idle on its first commit.
// refreshAgents() asks for the PR data itself once the list lands.
const AGENT_PR_REFRESH_MS = 5 * 60 * 1000 + 15000;
let agentPrsUnavailableFor = '';
const agentPrsSeen = new Set(); // repositories that returned PR data this session
function refreshAgentPrsOnTimer() {
  if (document.hidden || !state.repo) return;
  if (agentPrsUnavailableFor === state.repo && !agentPrsSeen.has(state.repo)) return;
  return refreshAgents();
}
function requestAgentPrs(repo) {
  if (!repo || typeof cc.agentPrs !== 'function') return;
  Promise.resolve(cc.agentPrs(repo)).then((res) => {
    const prs = res && res.ok === true && Array.isArray(res.prs) ? res.prs : null;
    if (prs) { agentPrsSeen.add(repo); if (agentPrsUnavailableFor === repo) agentPrsUnavailableFor = ''; }
    else agentPrsUnavailableFor = repo;
    if (repo !== state.repo) return;
    // S18 Open PR names when Mako last got this list (main's caches can make it older than that).
    if (prs) state.agentPrsReadAt = Date.now();
    // Fix four, item 3: what main could not read (no gh, no git history, GitHub not readable) is one
    // plain line at the top of the agent list, not only in Logs.
    const note = res && typeof res.note === 'string' ? res.note.slice(0, 300) : '';
    const noteChanged = note !== state.agentPrsNote;
    state.agentPrsNote = note;
    if (!noteChanged && (prs === state.agentPrs || (!prs && !state.agentPrs))) return;
    state.agentPrs = prs;
    scheduleAgentRender();
  }).catch((e) => {
    agentPrsUnavailableFor = repo;
    appendLog(`[repositories] pull-request data refused: ${e?.message || e}\n`);
  });
}

// Pane status words by pane id, for the agent list's "Needs you" (pane-status pushes below).
const agentPaneStatus = new Map();
let agentRenderPending = false;
// Pane status pushes, pane open and close, and PR data arrive at any time: one re-render per frame.
function scheduleAgentRender() {
  if (agentRenderPending) return;
  agentRenderPending = true;
  requestAnimationFrame(() => {
    agentRenderPending = false;
    // A status change rebuilds the list and the cards; keyboard focus on a group header, a card's
    // button or a row's Remove button moves to the same control in the new ones.
    const focused = agentFocusKey();
    renderAgentList();
    renderAgentGrid();
    restoreAgentFocus(focused);
  });
}

// Which agent-list control has keyboard focus, as a key that survives a rebuild: a group header by
// its group id, a card's button by the card's folder and the button's action, or a sidebar row's
// Remove button by its worktree path (issue #479). Null otherwise.
function agentFocusKey() {
  const active = document.activeElement;
  if (!active) return null;
  const list = $('#agentList');
  if (list && Array.from(list.querySelectorAll('.agent-group-head')).some((head) => head === active)) {
    return { group: active.getAttribute('data-group') };
  }
  for (const [folder, card] of agentCards) {
    if (Array.from(card.querySelectorAll('[data-act]')).some((button) => button === active)) {
      return { folder, act: active.getAttribute('data-act') };
    }
  }
  for (const [folder, row] of agentRows) {
    if (row.querySelector('.x') === active) return { row: folder };
  }
  return null;
}

function restoreAgentFocus(key) {
  if (!key) return;
  let target = null;
  if (key.group) {
    target = Array.from($('#agentList').querySelectorAll('.agent-group-head')).find((head) => head.getAttribute('data-group') === key.group) || null;
  } else if (key.row) {
    // A row whose Remove is now disabled, or that left the list, takes no focus (as a gone card).
    const row = agentRows.get(key.row);
    const x = row ? row.querySelector('.x') : null;
    if (x && x.getAttribute('disabled') === null) target = x;
  } else {
    const card = agentCards.get(key.folder);
    if (card) target = Array.from(card.querySelectorAll('[data-act]')).find((button) => button.getAttribute('data-act') === key.act) || null;
  }
  if (target && typeof target.focus === 'function') target.focus();
}

// The live panes on each worktree, for agent-list.js: folder, CLI, status word, and whether its
// process is still running.
function agentPanes() {
  const out = [];
  for (const [id, t] of terms) {
    if (!t.worktree) continue;
    out.push({ worktree: t.worktree, cli: t.cli || null, status: agentPaneStatus.get(id) || '', live: t.ptyState !== 'exited' });
  }
  return out;
}

function agentListModel() {
  return window.ccAgentList.buildModel(state.worktrees, { prs: state.agentPrs, panes: agentPanes(), now: new Date() });
}

// The task slug for an app-created worktree, whose folder is named "<repo>-<task>". Returns null
// when the folder does NOT match that convention (a manually-created or foreign worktree): there is
// then no app-derivable task name, and the remove path must never be handed an unvalidatable name
// (finding M1). Callers treat a falsy result (null, or the '' from a degenerate "<repo>-" folder)
// as non-removable and DISABLE the Remove control; displayNameOf() decides the label.
function taskOf(wt) {
  const base = wt.path.split(/[\\/]/).pop();
  const repoName = state.repo.split(/[\\/]/).pop();
  return base.startsWith(repoName + '-') ? base.slice(repoName.length + 1) : null;
}

// What to LABEL a worktree in the UI — independent of whether it's app-removable. Prefer the branch,
// then the derived task, then the raw folder name, so a row always shows something meaningful even
// when taskOf() is null.
function displayNameOf(wt) {
  return wt.branch || taskOf(wt) || wt.path.split(/[\\/]/).pop();
}

// The repo path comes from disk, so it is set as text, never as HTML.
function agentRefreshFailedNote(className) {
  const note = document.createElement('div');
  note.className = className;
  note.textContent = `Could not list agents for ${agentRefreshFailedFor.split(/[\\/]/).pop()}; see Logs.`;
  return note;
}

// Issue #405: what Remove sends for a worktree, or null when Mako can't remove it. An agent Mako
// created in its own worktree folder is named by its record's id (main finds the folder itself);
// an older <repo>-<task> sibling by its task name.
function removeTargetOf(wt) {
  if (wt.record && typeof wt.record.id === 'string' && wt.record.id) return { id: wt.record.id };
  const task = taskOf(wt);
  return task ? { task } : null;
}

// S73: live rows by status ("Needs you", "Working", "Idle"), at most MAX_VISIBLE_LIVE showing and the
// rest scrolling inside the list; then the collapsed groups ("Automatic", "Other apps", "Finished"),
// whose open state is remembered. A closed group renders no rows.
function agentRowFor(item) {
  const wt = item.wt;
  const target = removeTargetOf(wt);
  // wt.branch / wt.path / the label are git- or user-derived — built with safe DOM APIs, never
  // innerHTML (finding #1). removable=false (a folder Mako did not create: no record and not a
  // <repo>-<task> sibling) disables Remove rather than sending an unvalidatable name (finding M1).
  const row = agentDom.buildAgentRow(document, {
    status: item.status, colorClass: 'idle', label: item.label, name: item.label.text, path: wt.path,
    provider: item.provider, removable: !!target,
  });
  if (target) {
    const x = row.querySelector('.x');
    x.onclick = () => removeAgent(target, x);
    // Issue #817 item 4: a redraw while this agent's Remove runs keeps the new button grey.
    if (removingAgents.has(removeKeyOf(target))) x.setAttribute('disabled', '');
  }
  trackBranchStatusNode(wt.path, row);
  // Issue #479: kept by worktree path, so focus on its Remove button survives a rebuild.
  if (!agentRows.has(wt.path)) agentRows.set(wt.path, row);
  return row;
}

// The live box's height cap (styles.css .agent-live): MAX_VISIBLE_LIVE rows plus only the status
// headings that sit above the last of them, so exactly that many rows are in view whatever the mix
// of statuses; a heading after the cap scrolls with the rows below it.
function setAgentLiveCap(box, headingsInView) {
  box.style.setProperty('--agent-live-max', String(window.ccAgentList.MAX_VISIBLE_LIVE));
  box.style.setProperty('--agent-live-heads', String(headingsInView));
}

function renderAgentList() {
  const list = $('#agentList');
  // Every rebuild starts a fresh node map: renderAgentList always runs before renderAgentGrid, so
  // the map ends up holding exactly the rows and cards on screen (S47 x S73).
  branchStatusNodes = new Map();
  agentRows.clear();
  if (state.worktrees.length === 0) {
    if (agentRefreshFailedFor) { list.innerHTML = ''; list.appendChild(agentRefreshFailedNote('empty')); return; }
    list.innerHTML = '<div class="empty">No agents yet. Click <b>+ New</b>.</div>';
    return;
  }
  // A re-render (status pushes, panes opening) keeps the live box where Blue scrolled it.
  const oldLive = list.querySelector('.agent-live');
  const keepScroll = oldLive ? oldLive.scrollTop : 0;
  list.innerHTML = '';
  if (state.agentPrsNote) {
    // Text from main, set as text (never HTML).
    const gap = document.createElement('div');
    gap.className = 'agent-prs-note muted';
    gap.id = 'agentPrsNote';
    gap.setAttribute('role', 'status');
    gap.textContent = state.agentPrsNote;
    list.appendChild(gap);
  }
  // The last good list stays on screen after a failed refresh, under the failure's note.
  if (agentRefreshFailedFor) list.appendChild(agentRefreshFailedNote('agent-prs-note muted'));
  const AL = window.ccAgentList;
  const model = agentListModel();
  const live = document.createElement('div');
  live.className = 'agent-live';
  let headingsInView = 0;
  let rowsSoFar = 0;
  for (const status of AL.STATUS_ORDER) {
    const rows = model.live.filter((it) => it.status === status);
    if (!rows.length) continue;
    if (rowsSoFar < AL.MAX_VISIBLE_LIVE) headingsInView += 1;
    live.appendChild(agentDom.buildListHeading(document, { status, label: AL.STATUS_LABEL[status], count: rows.length }));
    for (const it of rows) live.appendChild(agentRowFor(it));
    rowsSoFar += rows.length;
  }
  if (model.live.length === 0) {
    const none = document.createElement('div');
    none.className = 'empty';
    none.textContent = 'No live agents. Older ones are in the groups below.';
    live.appendChild(none);
  }
  setAgentLiveCap(live, headingsInView);
  list.appendChild(live);
  if (keepScroll) live.scrollTop = keepScroll;
  for (const id of AL.GROUP_ORDER) {
    const count = AL.groupCount(model, id);
    if (!count) continue;
    const open = state.agentGroupsOpen.has(id);
    const group = document.createElement('div');
    group.className = 'agent-group';
    const head = agentDom.buildGroupHeader(document, { id, label: AL.GROUP_LABEL[id], count, open });
    head.onclick = () => toggleAgentGroup(id);
    group.appendChild(head);
    if (open) {
      const body = document.createElement('div');
      body.className = 'agent-group-body';
      if (id === AL.GROUP.OTHER) {
        for (const sub of ['codex', 'claude']) {
          const rows = model.groups.other[sub];
          if (!rows.length) continue;
          body.appendChild(agentDom.buildListHeading(document, { label: AL.OTHER_SUB_LABEL[sub], count: rows.length }));
          for (const it of rows) body.appendChild(agentRowFor(it));
        }
      } else {
        for (const it of model.groups[id]) body.appendChild(agentRowFor(it));
      }
      group.appendChild(body);
    }
    list.appendChild(group);
  }
}

function toggleAgentGroup(id) {
  if (state.agentGroupsOpen.has(id)) state.agentGroupsOpen.delete(id);
  else state.agentGroupsOpen.add(id);
  renderAgentList();
  renderAgentGrid();
  const head = $('#agentList').querySelector(`.agent-group-head[data-group="${id}"]`);
  if (head && typeof head.focus === 'function') head.focus();
  const order = window.ccAgentList.GROUP_ORDER.filter((g) => state.agentGroupsOpen.has(g));
  void savePreference('agentGroupsOpen', order, 'which agent groups are open');
}

// The main screen shows the live agents first, then the worktrees of each group open in the
// sidebar (under the group's name; Codex and Claude under Other apps), so a grouped worktree keeps
// every launch and open action. A closed group shows nothing here. At most MAX_VISIBLE_LIVE cards
// are in view; the rest scroll inside the grid.
function agentCardFor(item, group) {
  const wt = item.wt;
  const target = removeTargetOf(wt);
  // wt.branch / wt.path are git-derived — build with safe DOM APIs, never innerHTML (finding #1).
  // removable=false disables the card's Remove button for a folder Mako did not create (finding M1).
  const card = agentDom.buildAgentCard(document, {
    status: item.status, colorClass: 'idle', label: item.label, branchText: item.label.text, path: wt.path,
    provider: item.provider, removable: !!target,
  });
  if (group) card.setAttribute('data-group', group);
  card.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = () => {
      const act = b.dataset.act;
      if (['claude', 'codex', 'gemini'].includes(act)) openInAppTerminal({ worktree: wt.path, cli: act });
      // read-only roles operate on the existing checkout — no new worktree
      else if (act === 'review') launchReviewer(wt.path);
      else if (act === 'scout') openInAppTerminal({ worktree: wt.path, role: 'codebase-scout', cli: 'claude' });
      else if (act === 'code') cc.openVscode(wt.path);
      else if (act === 'term') cc.openTerminal(wt.path);
      else if (act === 'rm') { if (target) removeAgent(target, b); } // disabled button won't fire; guard anyway
    };
    // Issue #817 item 4: a redraw while this agent's Remove runs keeps the new button grey.
    if (b.dataset.act === 'rm' && target && removingAgents.has(removeKeyOf(target))) b.setAttribute('disabled', '');
  });
  agentCards.set(wt.path, card);
  trackBranchStatusNode(wt.path, card);
  return card;
}

function agentGridHeading(label, count) {
  const head = agentDom.buildListHeading(document, { label, count });
  head.classList.add('agent-grid-heading');
  return head;
}

function renderAgentGrid() {
  const grid = $('#agentGrid');
  grid.innerHTML = '';
  agentCards.clear();
  if (state.worktrees.length === 0) {
    if (agentRefreshFailedFor) { grid.appendChild(agentRefreshFailedNote('empty muted')); return; }
    grid.innerHTML = '<div class="empty muted">No active agents. Use <b>+ New</b> in the sidebar.</div>';
    return;
  }
  const AL = window.ccAgentList;
  const model = agentListModel();
  grid.style.setProperty('--agent-live-max', String(window.ccAgentList.MAX_VISIBLE_LIVE));
  if (agentRefreshFailedFor) grid.appendChild(agentRefreshFailedNote('empty muted'));
  if (model.live.length === 0) {
    const none = document.createElement('div');
    none.className = 'empty muted';
    none.textContent = 'No live agents. Finished, automatic and other apps\u2019 worktrees are grouped in the sidebar; open a group to see its cards here.';
    grid.appendChild(none);
  }
  for (const item of model.live) grid.appendChild(agentCardFor(item, null));
  for (const id of AL.GROUP_ORDER) {
    if (!state.agentGroupsOpen.has(id) || AL.groupCount(model, id) === 0) continue;
    grid.appendChild(agentGridHeading(AL.GROUP_LABEL[id], AL.groupCount(model, id)));
    if (id === AL.GROUP.OTHER) {
      for (const sub of ['codex', 'claude']) {
        const items = model.groups.other[sub];
        if (!items.length) continue;
        grid.appendChild(agentGridHeading(AL.OTHER_SUB_LABEL[sub], items.length));
        for (const item of items) grid.appendChild(agentCardFor(item, id));
      }
    } else {
      for (const item of model.groups[id]) grid.appendChild(agentCardFor(item, id));
    }
  }
}
// The cards on screen by worktree path, for the command palette's "Agent:" commands.
const agentCards = new Map();
// The sidebar rows on screen by worktree path (issue #479), rebuilt by every renderAgentList.
const agentRows = new Map();

// Issue #405: the agents whose Remove is running, so a second click starts nothing. Keyed by
// removeKeyOf; the row and card builders read it too, so a redraw mid-remove keeps Remove grey (#817).
const removingAgents = new Set();
function removeKeyOf(target) { return target.id ? `id:${target.id}` : `task:${target.task}`; }

async function removeAgent(target, button) {
  // Normalized contract: remove-agent returns { ok, error? }. On refusal (e.g. a bypassed renderer
  // sent an invalid name), surface it the same way worktreeOk() does on the create side — log +
  // alert — instead of silently swallowing it (finding L3). target is { id } or { task }
  // (removeTargetOf). The clicked button is disabled while it runs (main refuses a second request
  // for the same id too).
  const key = removeKeyOf(target);
  if (removingAgents.has(key)) return;
  removingAgents.add(key);
  if (button) button.setAttribute('disabled', '');
  let res;
  try { res = await cc.removeAgent(Object.assign({ repo: state.repo }, target)); }
  catch (error) { res = { ok: false, error: (error && error.message) || String(error) }; }
  finally {
    removingAgents.delete(key);
    if (button) button.removeAttribute('disabled');
  }
  if (res && res.ok === false) {
    appendLog(`[agent] remove refused: ${res.error || 'unknown error'}\n`);
    alert(`Could not remove the worktree:\n\n${res.error || 'unknown error'}`);
  }
  await refreshAgents();
}

// Launch the read-only Reviewer against a checkout: build the diff (this branch vs main)
// first, then open it with an opening prompt pointing at the saved diff so it reviews a
// concrete change set rather than an empty tree.
async function launchReviewer(worktree) {
  const name = worktree.split(/[\\/]/).pop();
  const r = await cc.reviewDiff({ worktree, base: 'main' });
  let initialPrompt;
  if (r && r.empty) {
    appendLog(`[reviewer] no changes vs main in ${name}.\n`);
    initialPrompt = 'There are no changes versus main to review in this checkout. Say so, and ask which branch or files to review.';
  } else if (r && r.ok) {
    appendLog(`[reviewer] diff ready for ${name}: ${r.files} file(s), ${r.bytes} bytes.\n`);
    // S94: main wrote the diff Spotlighting-marked; the opening line names its block tag.
    for (const notice of (Array.isArray(r.notices) ? r.notices : [])) appendLog(`[reviewer] spotlighting: ${notice}\n`);
    initialPrompt = `Review the change set in ./${r.fileName} (this branch vs main, ${r.files} file(s)). Read that file, then report findings per your role instructions. The diff is only what sits between the BEGIN-UNTRUSTED-${r.tag} and END-UNTRUSTED-${r.tag} lines.`;
  } else {
    appendLog(`[reviewer] could not build diff for ${name}: ${(r && r.error) || 'unknown error'}\n`);
    alert('Could not start Reviewer. ' + ((r && r.error) || 'The diff could not be generated.'));
    return;
  }
  openInAppTerminal({ worktree, role: 'reviewer', cli: 'claude', initialPrompt, title: `Reviewer · ${name}` });
}

// ---- Gemini key banner ------------------------------------------------------
// Issue #161: the status call can be refused (trusted-sender gate). A refusal is logged with its
// reason and returned as null, so no caller mistakes it for "no key stored".
async function geminiKeyStatusOrLog() {
  const ks = await cc.getGeminiKeyStatus();
  if (ks && ks.ok) return ks;
  appendLog(`[key] status check refused: ${(ks && ks.error) || 'unknown error'}\n`);
  return null;
}

function updateKeyBanner(status) {
  const hasKey = status && status.hasKey;
  $('#keyBanner').classList.toggle('hidden', !!hasKey);
  $('#keyStored').classList.toggle('hidden', !hasKey);
  // An old refusal never comes back beside a row that is shown again (click-refusal.js).
  clickRefusal.clear($('#geminiKeyStatus'));
  clickRefusal.clear($('#geminiKeyClearStatus'));
}

// ---- ABlueAgent token banner (S06) ------------------------------------------
const agentTokenStatusCheck = window.ccAgentTokenView.createStatusCheck(updateAgentTokenBanner, appendLog);
function updateAgentTokenBanner(status) {
  const hasToken = !!(status && status.ok && status.hasToken);
  $('#agentTokenBanner').classList.toggle('hidden', hasToken);
  $('#agentTokenStored').classList.toggle('hidden', !hasToken);
  clickRefusal.clear($('#agentTokenClearStatus'));
}

// ---- logs -------------------------------------------------------------------
const LOG_TEXT_LIMIT = 128 * 1024;
const LOG_PENDING_LIMIT = LOG_TEXT_LIMIT + 4096;
const LOG_TRUNCATED = '[Older log output truncated]\n';
let visibleLogText = '';
let pendingLogText = '';
let pendingLogTruncated = false;
let logTruncated = false;
let logFrame = null;
let followLogTail = true;

function logsAtBottom(log) {
  return log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
}

function trimmedLogPrefix(text) {
  const overflow = text.length - LOG_TEXT_LIMIT;
  if (overflow <= 0) return 0;
  // Prefer a whole-line boundary if nearby. A single long line still has a hard bound.
  const newline = text.slice(overflow - 1, overflow + 1024).indexOf('\n');
  if (newline >= 0 && overflow + newline < text.length) return overflow + newline;
  const first = text.charCodeAt(overflow);
  return first >= 0xdc00 && first <= 0xdfff ? overflow + 1 : overflow;
}

function logTextTop(log, offset) {
  const range = document.createRange();
  range.setStart(log.firstChild, offset);
  range.collapse(true);
  return range.getBoundingClientRect().top + log.scrollTop;
}

function flushLogs() {
  logFrame = null;
  const log = $('#logView');
  const visible = log.clientHeight > 0;
  const atBottom = visible && logsAtBottom(log);
  const combined = pendingLogTruncated ? pendingLogText : visibleLogText + pendingLogText;
  const trim = trimmedLogPrefix(combined);
  const dropped = pendingLogTruncated ? visibleLogText.length : trim;
  const scrollTop = log.scrollTop;
  // Measure the first surviving character's position before and after removing the prefix.
  // This keeps the same content in view when the log wraps.
  const anchor = visible && !atBottom && dropped > 0 && dropped < visibleLogText.length
    ? logTextTop(log, (logTruncated ? LOG_TRUNCATED.length : 0) + dropped) : null;
  logTruncated ||= pendingLogTruncated || trim > 0;
  visibleLogText = combined.slice(trim);
  pendingLogText = '';
  pendingLogTruncated = false;
  log.textContent = (logTruncated ? LOG_TRUNCATED : '') + visibleLogText;
  if (!visible) return;
  if (atBottom) log.scrollTop = log.scrollHeight;
  else if (anchor !== null) log.scrollTop = Math.max(0, scrollTop + logTextTop(log, LOG_TRUNCATED.length) - anchor);
  else log.scrollTop = dropped ? 0 : scrollTop;
}

function appendLog(text) {
  pendingLogText += text;
  if (pendingLogText.length > LOG_PENDING_LIMIT) {
    pendingLogText = pendingLogText.slice(trimmedLogPrefix(pendingLogText));
    pendingLogTruncated = true;
  }
  if (logFrame === null) logFrame = requestAnimationFrame(flushLogs);
}

// ---- wiring -----------------------------------------------------------------
function wireUi() {
  $('#repoSelect').onchange = (e) => onRepoChange(e.target.value);
  $('#themeSelect').onchange = (e) => changeTheme(e.target.value);
  {
    // S10: one click sets the authority for every Claude pane started after it (not running ones).
    const sel = $('#authoritySelect');
    sel.value = state.authority;
    sel.onchange = (e) => {
      state.authority = window.ccAuthorityChoice.normalizeLevel(e.target.value).level;
      sel.value = state.authority;
      Promise.resolve(cc.saveSettings({ authority: state.authority }))
        .catch(() => appendLog('[authority] could not save the level; Mako will not remember it after a restart\n'));
      appendLog(`[authority] new Claude panes start at ${window.ccAuthorityChoice.LABELS[state.authority]}\n`);
    };
  }
  $('#refresh').onclick = refreshRepos;
  // A failed pick or save leaves the old folder showing and says why beside 📁 (click-refusal.js).
  $('#changeRoot').onclick = () => clickRefusal.changeProjectsRoot({
    pickFolder: () => cc.pickFolder(), saveRoot: (dir) => cc.saveSettings({ projectsRoot: dir }),
    refresh: refreshRepos, status: $('#rootStatus'), log: appendLog,
  });

  $('#openVscode').onclick = () => clickRefusal.needRepo(state.repo, alert) && cc.openVscode(state.repo);
  $('#openTerminal').onclick = () => clickRefusal.needRepo(state.repo, alert) && cc.openTerminal(state.repo);
  $('#openGithub').onclick = () => clickRefusal.needRepo(state.repo, alert) && state.githubUrl && cc.openExternal(state.githubUrl);

  // tabs
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => {
      // PRODUCTION Dockview: the Library is a docked panel inside the Terminals workspace, so its
      // tab navigates there and adds or focuses the singleton — never a clone, never a duplicate.
      // Classic mode and every bootstrap refusal leave `layoutInstance` null and fall through to
      // the original tab behaviour below, unchanged.
      if (t.dataset.tab === 'library' && dockviewIsActive()) { openLibraryInDock(); return; }
      switchTab(t.dataset.tab);
      if (t.dataset.tab === 'terminals') setTimeout(fitAllTerms, 0);
      if (t.dataset.tab === 'logs') controlDispatchRefresh();
      // V5b2: scan the run library the first time the Library tab is opened (Refresh re-scans).
      if (t.dataset.tab === 'library' && !libState.loaded) refreshLibrary();
    };
  });
  setupLibrary();   // V5b2: wire the Library controls (refresh / filters / sort / copy / maximize)
  quickLinksView.mount();
  appsView.mount();
  usageView.mount();
  // Builds the controlled-run bar into #admissionHost. With no run configured `admissionView` is null
  // and this line does nothing at all — no element, no handler, no listener.
  if (admissionView) admissionView.mount();
  $('#newTermShell').onclick = () => openInAppTerminal({ worktree: state.repo || undefined });

  // Gemini key banner
  // A refusal shows its reason beside Save and keeps what was typed; the key is never shown or logged.
  $('#geminiKeySave').onclick = () => clickRefusal.saveSecret({
    input: $('#geminiKeyInput'), store: (key) => cc.setGeminiKey(key), status: $('#geminiKeyStatus'),
    onSaved: () => updateKeyBanner({ hasKey: true }), log: appendLog, tag: 'key',
  });
  $('#geminiKeyInput').onkeydown = (e) => { if (e.key === 'Enter') $('#geminiKeySave').click(); };
  $('#geminiKeyChange').onclick = () => updateKeyBanner({ hasKey: false });
  // Issue #161: a refused or failed clear leaves "Key ✓" as it was and says why beside it.
  $('#geminiKeyClear').onclick = () => clickRefusal.clearSecret({
    remove: () => cc.clearGeminiKey(), status: $('#geminiKeyClearStatus'),
    onCleared: () => updateKeyBanner({ hasKey: false }), log: appendLog, tag: 'key',
  });

  // ABlueAgent token banner (S06). The token is sent once to main and never read back.
  $('#agentTokenSave').onclick = async () => {
    // S31: main strips invisible characters and checks the shape. A refusal shows its reason in the
    // banner and keeps the input so the token can be fixed; the input is cleared only once stored.
    const input = $('#agentTokenInput');
    const status = $('#agentTokenStatus');
    const button = $('#agentTokenSave');
    const token = input.value;
    if (!token.trim()) { status.textContent = 'Paste the token first.'; input.focus(); return; }
    button.disabled = true;
    status.textContent = 'Saving…';
    status.classList.toggle('error', false);
    let r;
    let invokeFailure;
    try {
      r = await cc.setAgentToken(token);
    } catch (error) {
      invokeFailure = 'token save request failed';
      const reason = typeof error === 'string' ? error : error?.message;
      r = { ok: false, error: typeof reason === 'string' && reason ? reason.replaceAll(token, '[redacted]') : invokeFailure };
    } finally {
      button.disabled = false;
    }
    const msg = window.ccAgentTokenView.saveResultMessage(r);
    status.textContent = msg.text;
    status.classList.toggle('error', !msg.ok);
    if (msg.ok) { input.value = ''; agentTokenStatusCheck.update({ ok: true, hasToken: true }); }
    else {
      // An unexpected rejection can carry arbitrary text. Only log the known IPC failure.
      appendLog(`[agent token] save failed: ${invokeFailure || msg.text}\n`);
      input.focus();
    }
  };
  $('#agentTokenInput').onkeydown = (e) => { if (e.key === 'Enter') $('#agentTokenSave').click(); };
  $('#agentTokenChange').onclick = () => agentTokenStatusCheck.update({ ok: true, hasToken: false });
  $('#agentTokenClear').onclick = () => clickRefusal.clearSecret({
    remove: () => cc.clearAgentToken(), status: $('#agentTokenClearStatus'),
    onCleared: () => agentTokenStatusCheck.update({ ok: true, hasToken: false }), log: appendLog, tag: 'agent token',
  });

  // new-agent modal
  $('#newAgent').onclick = openModal;
  $('#modalCancel').onclick = closeModal;
  $('#modalCreate').onclick = () => trackAgentCreate(createAgent());
  // S47 piece 1: start the crew picked in the dialog (launch-crew.js).
  if ($('#crewLaunch')) $('#crewLaunch').onclick = launchPickedCrew;
  if ($('#crewSelect')) $('#crewSelect').onchange = showPickedCrew;
  $('#taskName').oninput = () => showVideoUrlError('');
  // S15: hand the last page-reader report to the Reviewer. MAIN copies report.md into a fresh folder
  // (never the page-reader's own, which a page-reading agent can write) and names that folder and the
  // Reviewer's fixed opening line; the renderer supplies neither.
  $('#sendReportToReviewer').onclick = async () => {
    const r = await cc.pageReportToReviewer();
    if (!r || !r.ok) {
      appendLog(`[reviewer] page report not sent: ${(r && r.error) || 'unknown error'}\n`);
      alert(`Could not send the page report:\n\n${(r && (r.hint || r.error)) || 'unknown error'}`);
      return;
    }
    closeModal();
    appendLog(`\n[reviewer] reading a copy of the page report in ${r.dir}…\n`);
    openInAppTerminal({ worktree: r.dir, role: 'reviewer', cli: 'claude', initialPrompt: r.initialPrompt, title: 'Reviewer · page report' });
  };
  // Role picker: switches behavior + reveals builder/plain sub-options.
  document.querySelectorAll('.role-choices .choice').forEach((c) => {
    c.onclick = () => {
      document.querySelectorAll('.role-choices .choice').forEach((x) => x.classList.remove('active'));
      c.classList.add('active');
      state.chosenRole = c.dataset.role;
      const r = ROLES[state.chosenRole] || {};
      $('#builderOpts').classList.toggle('hidden', state.chosenRole !== 'builder');
      $('#cliRow').classList.toggle('hidden', state.chosenRole !== 'plain');
      $('#targetRow').classList.toggle('hidden', !r.readOnly);
      $('#videoScoutOpts').classList.toggle('hidden', !r.video);
      $('#pageReaderOpts').classList.toggle('hidden', !r.page);
      setTaskInputMode(r.video ? 'video' : (r.page ? 'page' : null)); // video-scout and page-reader use the same field for a URL
      updateVideoRangeVisibility();
      updateModalHint();
    };
  });
  // CLI sub-picker (only relevant for the Plain role).
  document.querySelectorAll('.cli-choice').forEach((c) => {
    c.onclick = () => {
      document.querySelectorAll('.cli-choice').forEach((x) => x.classList.remove('active'));
      c.classList.add('active');
      state.chosenCli = c.dataset.cli;
      updateModalHint();
    };
  });
  $('#hardTask').onchange = (e) => { state.hardTask = e.target.checked; };
  $('#videoProviderSelect').onchange = syncVideoProvider;
  $('#claudeVideoSettingsReset').onclick = () => {
    fillClaudeVideoSettings(claudeVideoSettings.defaultClaudeVideoSettings());
    showClaudeVideoSettingsError('');
  };
  // Video-scout's Gemini options (model / media-resolution). Server-side allowlists in main.js
  // (VALID_VIDEO_MODELS / VALID_MEDIA_RESOLUTIONS) are the actual enforcement — these dropdowns
  // only offer known-good values, they are not the security boundary.
  // V4Q Phase B: the model dropdown PINS a manual choice for the rest of this modal session. An
  // out-of-allowlist value is refused rather than substituted, and the control is snapped back to
  // the concrete model still held in state — the dropdown must never display one model while
  // ptyStart sends another.
  //
  // CORRECTION: `change` alone was insufficient. A <select> emits NO change event when the user
  // picks the option ALREADY DISPLAYED, so deliberately keeping the automatic Flash-Lite left the
  // session unpinned and switching to video then silently escalated it to Pro (and symmetrically,
  // a deliberately kept Pro was silently downgraded). Deliberate ACTIVATION now pins the displayed
  // model; a subsequent `change` replaces that pin with the newly selected model.
  const modelSelect = $('#videoModelSelect');
  const pinFromInteraction = (interaction) => {
    const outcome = videoModelPolicy.applyModelInteraction(modelPolicy, interaction);
    if (outcome.error) { syncVideoModelControls(outcome.error); return; }
    if (!outcome.handled) return; // focus/tab/modifier-only: no choice was expressed
    modelPolicy = outcome.state;
    syncVideoModelControls();
  };
  // Primary pointer only — right/middle activation is not a choice. Fires BEFORE the native
  // selector changes the value, so the displayed model is pinned even if the user dismisses.
  modelSelect.onpointerdown = (e) => pinFromInteraction({
    type: 'pointerdown', button: e.button, isPrimary: e.isPrimary, displayedModel: modelSelect.value,
  });
  modelSelect.onkeydown = (e) => pinFromInteraction({
    type: 'keydown', key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, displayedModel: modelSelect.value,
  });
  modelSelect.onchange = (e) => pinFromInteraction({ type: 'change', displayedModel: e.target.value });
  $('#mediaResolutionSelect').onchange = (e) => { state.mediaResolution = e.target.value; };
  // V4Q Phase B: a mode change re-applies the AUTOMATIC policy only while the session is unpinned.
  // After a manual pick the mode still changes (slice rows follow it) but the model does not.
  $('#analysisModeSelect').onchange = (e) => {
    modelPolicy = videoModelPolicy.applyAnalysisMode(modelPolicy, e.target.value);
    syncVideoModelControls();
    updateVideoRangeVisibility();
  };
  // V4: add a slice row (capped at MAX_SLICES; the handler disables itself via renumberSliceRows).
  const addSliceBtn = $('#addSliceBtn');
  if (addSliceBtn) addSliceBtn.onclick = () => addSliceRow();
  // V3a: live character counter for the optional analysis-focus field. Counts the NORMALIZED length
  // (so trailing whitespace / newlines don't misreport it), and marks the counter when over the bound.
  // This is UX only — main.js (video-scout-args.js) and feed-gemini.ps1 are the real enforcement.
  const focusInput = $('#analysisFocusInput');
  if (focusInput) focusInput.oninput = updateAnalysisFocusCounter;
}

// Update the "N / 2,000" analysis-focus counter from the current textarea value. The shared module
// counts the normalized length (trim + CRLF/CR/LF/tab -> space), exactly what will be validated. The
// box has no maxlength (nothing is ever cut): past the limit the counter turns red and says by how much.
function updateAnalysisFocusCounter() {
  const el = $('#analysisFocusInput'); const counter = $('#analysisFocusCounter');
  if (!el || !counter) return;
  const state = analysisFocus.analysisFocusCounterState(el.value);
  counter.textContent = state.text;
  counter.classList.toggle('over', state.over);
}

// The task field doubles as the URL field for video-scout and page-reader — relabel it accordingly.
// `mode` is 'video', 'page' or anything else for a task name (a bare `true` still means video).
function setTaskInputMode(mode) {
  const lbl = $('#taskNameLabel'); const inp = $('#taskName');
  showVideoUrlError('');
  if (mode === true || mode === 'video') {
    if (lbl) {
      lbl.textContent = 'Video URL ';
      const sites = document.createElement('span');
      sites.className = 'muted';
      sites.textContent = `(${videoUrlCheck.SUPPORTED_SITES_TEXT})`;
      lbl.append(sites);
    }
    if (inp) inp.placeholder = 'https://youtu.be/…, https://vimeo.com/… or https://x.com/…/status/…';
  } else if (mode === 'page') {
    if (lbl) lbl.innerHTML = 'Page URL <span class="muted">(https)</span>';
    if (inp) inp.placeholder = 'https://www.reddit.com/r/…/comments/…';
  } else if (agentRoleMakesWorktree(state.chosenRole)) {
    // S73: a worktree agent's name is optional and shown as typed; the folder and branch use an id.
    if (lbl) lbl.innerHTML = 'Name <span class="muted">(optional, shown in quotation marks)</span>';
    if (inp) inp.placeholder = 'e.g. Search bar';
  } else {
    if (lbl) lbl.innerHTML = 'Task name <span class="muted">(kebab-case)</span>';
    if (inp) inp.placeholder = 'e.g. search-bar';
  }
  const taskRow = $('#agentTaskRow');
  if (taskRow) taskRow.classList.toggle('hidden', !(mode !== true && mode !== 'video' && mode !== 'page' && agentRoleMakesWorktree(state.chosenRole)));
}
function agentRoleMakesWorktree(role) { return role === 'plain' || !!(ROLES[role] && ROLES[role].needsWorktree); }

// V4 slice rows: the DOM row list lives here; ALL decision logic lives in video-range-ui.js
// (classifySliceRows / computeSliceAggregate / detectStaleSliceRows). Each entry is one visible
// "Slice N" row. Rows are read fresh from the DOM at launch — never mirrored into `state`.
const sliceRows = [];

function collectSliceRowValues() {
  return sliceRows.map((r) => ({ startValue: r.startEl.value, endValue: r.endEl.value }));
}

// Build one slice row (label + start/end inputs + a per-row Remove button). Row numbering is
// recomputed on every add/remove so the visible "Slice N" labels always match positional order —
// the same order every downstream layer (args JSON, provider parts, prompt, manifest) preserves.
function createSliceRow() {
  const rowEl = document.createElement('div');
  rowEl.className = 'slice-row';
  const label = document.createElement('span');
  label.className = 'slice-label muted small';
  const startEl = document.createElement('input');
  startEl.type = 'text'; startEl.placeholder = 'Start (MM:SS or seconds)'; startEl.className = 'slice-start';
  const endEl = document.createElement('input');
  endEl.type = 'text'; endEl.placeholder = 'End (MM:SS or seconds)'; endEl.className = 'slice-end';
  const removeBtn = document.createElement('button');
  removeBtn.type = 'button'; removeBtn.className = 'ghost small-btn slice-remove'; removeBtn.textContent = '✕';
  removeBtn.title = 'Remove this slice';
  const row = { rowEl, label, startEl, endEl, removeBtn };
  removeBtn.onclick = () => {
    const idx = sliceRows.indexOf(row);
    if (idx !== -1) { sliceRows.splice(idx, 1); rowEl.remove(); }
    if (sliceRows.length === 0) addSliceRow(); // never zero rows: one blank row = whole video
    renumberSliceRows(); updateSliceAggregate();
  };
  startEl.oninput = updateSliceAggregate;
  endEl.oninput = updateSliceAggregate;
  rowEl.append(label, startEl, endEl, removeBtn);
  return row;
}

function addSliceRow() {
  if (sliceRows.length >= videoRangeUi.MAX_SLICES) return; // the button is disabled too; belt check
  const row = createSliceRow();
  sliceRows.push(row);
  const host = $('#sliceRowsHost');
  if (host) host.appendChild(row.rowEl);
  renumberSliceRows(); updateSliceAggregate();
}

function renumberSliceRows() {
  sliceRows.forEach((r, i) => { r.label.textContent = `Slice ${i + 1}`; });
  const addBtn = $('#addSliceBtn');
  if (addBtn) addBtn.disabled = sliceRows.length >= videoRangeUi.MAX_SLICES;
}

// Reset to exactly ONE blank row with no lingering errors — the modal-open / clear-on-hide state.
function resetSliceRows() {
  const host = $('#sliceRowsHost');
  sliceRows.splice(0).forEach((r) => r.rowEl.remove());
  if (host) addSliceRow();
  clearSliceRowErrors();
}

function clearSliceRowErrors() {
  const errEl = $('#videoRangeError');
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
  for (const r of sliceRows) { r.startEl.classList.remove('invalid'); r.endEl.classList.remove('invalid'); }
}

// V4Q Phase B — the per-modal-session model policy. Held OUTSIDE `state` because it is session
// scoped: openModal() replaces it wholesale, which is what guarantees a manual choice never leaks
// into the next modal session. `state.videoModel` remains the single value the launch path reads
// and always holds a CONCRETE allowlisted model — never 'auto', never blank, never a sentinel.
let modelPolicy = videoModelPolicy.initialPolicyState();

// The ONE place the policy is pushed into the DOM and into `state`, so the dropdown, the status
// line, and the value ptyStart will send can never disagree. `refusal` shows an invalid-selection
// message while leaving the previously chosen concrete model intact on the wire.
function syncVideoModelControls(refusal) {
  state.videoModel = modelPolicy.model;
  state.analysisMode = modelPolicy.analysisMode;
  const select = $('#videoModelSelect');
  if (select) select.value = modelPolicy.model;
  const modeSelect = $('#analysisModeSelect');
  if (modeSelect) modeSelect.value = modelPolicy.analysisMode;
  const status = $('#videoModelStatus');
  if (status) {
    status.textContent = refusal || videoModelPolicy.describeModelSelection(modelPolicy);
    status.classList.toggle('over', Boolean(refusal));
  }
}

// Live "N slices · Xs / 1800s" display, driven by the same math the classifier enforces, so the
// user sees the aggregate and the cap BEFORE submitting (display-only; never the validation).
function updateSliceAggregate() {
  const el = $('#sliceAggregate');
  if (!el) return;
  const agg = videoRangeUi.computeSliceAggregate({ rows: collectSliceRowValues() });
  if (agg.populatedCount === 0) { el.textContent = 'whole video (no slices)'; el.classList.remove('over'); return; }
  const label = agg.populatedCount === 1 ? '1 slice' : `${agg.populatedCount} slices`;
  const capNote = agg.populatedCount >= 2 ? ` / ${videoRangeUi.AGGREGATE_SLICE_CAP_SECONDS}s cap` : '';
  el.textContent = `${label} · ${agg.aggregateSeconds}s${capNote}`;
  el.classList.toggle('over', agg.populatedCount >= 2 && agg.overCap);
}

// Show the slice rows only in video mode, and CLEAR them (reset to one blank row) when leaving
// video mode so a value the user can no longer see is never silently dropped into (or applied
// over) a launch — the same clear-on-hide invariant as before, extended to the whole row set.
function updateVideoRangeVisibility() {
  const rangeOpts = $('#videoRangeOpts');
  const isVideo = state.analysisMode === 'video';
  if (rangeOpts) rangeOpts.classList.toggle('hidden', !isVideo);
  if (!isVideo) resetSliceRows();
}

// Lightweight YouTube-host check for the same immediate-feedback purpose as classifySliceRows —
// mirrors YOUTUBE_HOSTS in video-scout-args.js and the YouTube subset of VIDEO_HOSTS in main.js
// (which remain the authority; a bypassed renderer is still refused there). Used only to block a
// range + non-YouTube launch in the UI before a dead pane is ever created.
function isYouTubeHost(host) {
  return host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'youtu.be';
}

function showVideoUrlError(message) {
  const error = $('#videoUrlError');
  error.textContent = message;
  error.classList.toggle('hidden', !message);
  $('#taskName').setAttribute('aria-invalid', String(Boolean(message)));
}

function syncVideoProvider() {
  const claude = $('#videoProviderSelect').value === 'claude';
  $('#geminiVideoOptions').classList.toggle('hidden', claude);
  $('#claudeVideoOptions').classList.toggle('hidden', !claude);
  updateModalHint();
}

// Reflect what the modal will actually launch.
function updateModalHint() {
  const hint = $('#modalHint');
  if (!hint) return;
  const role = state.chosenRole;
  if (role === 'plain') {
    hint.innerHTML = `Creates a git worktree on <code>agent/&lt;task&gt;</code> and launches <code>${state.chosenCli}</code>.`;
  } else if (ROLES[role].video && $('#videoProviderSelect').value === 'claude') {
    hint.textContent = 'Uses your Claude Code subscription (no API key). You see the frame count and estimated tokens before anything is sent. The report appears in the Video Scout pane.';
  } else if (ROLES[role].video) {
    hint.innerHTML = `Downloads the video (yt-dlp) and analyzes it with <code>Gemini</code> — visual + spoken. Needs <code>GEMINI_API_KEY</code>.`;
  } else if (ROLES[role].page) {
    hint.innerHTML = `Runs in a fenced output sandbox — launches <code>claude --agent page-reader</code> with Playwright MCP (navigate and snapshot only).`;
  } else if (ROLES[role].readOnly) {
    hint.innerHTML = `Read-only — launches <code>claude --agent ${role}</code> against the target checkout (no worktree, no edits).`;
  } else if (ROLES[role].needsWorktree) {
    hint.innerHTML = `Creates a git worktree on <code>agent/&lt;task&gt;</code> and launches <code>claude --agent ${role}</code>.`;
  } else {
    hint.innerHTML = `Runs in a fenced output sandbox (can't write to any repo) — launches <code>claude --agent ${role}</code>.`;
  }
}

// Fill the read-only-role target dropdown: the main checkout + every live agent worktree.
function populateTargets() {
  const sel = $('#targetSelect');
  if (!sel) return;
  sel.innerHTML = '';
  const add = (val, text) => { const o = document.createElement('option'); o.value = val; o.textContent = text; sel.appendChild(o); };
  if (state.repo) add(state.repo, state.repo.split(/[\\/]/).pop() + ' (main checkout)');
  for (const wt of state.worktrees) add(wt.path, displayNameOf(wt));
}

// A pending video submission belongs to this opening of the dialog. Closing or reopening it
// invalidates the submission so a late key check cannot launch from, or close, the next dialog.
let videoSubmission = null;
function releaseVideoSubmission() {
  videoSubmission = null;
  $('#modalCreate').disabled = false;
}

// The New agent window's keys (click-refusal.js): Esc closes it unless an agent is being created,
// and Tab stays inside it. Registered on window's capture phase only while it is open.
// "Being created" belongs to one opening of the window: a start whose window already closed
// (a worktree agent closes it at once) never holds Esc in the next opening.
let modalOpening = 0;
const creatingIn = new Map();
function trackAgentCreate(run) {
  const id = modalOpening;
  creatingIn.set(id, (creatingIn.get(id) || 0) + 1);
  return Promise.resolve(run).finally(() => {
    const left = (creatingIn.get(id) || 1) - 1;
    if (left > 0) creatingIn.set(id, left); else creatingIn.delete(id);
  });
}
let modalKeys = null;
function newModalKeys() {
  return clickRefusal.createModalKeys({
    root: { querySelectorAll: (sel) => $('#modal').querySelectorAll(sel), contains: (node) => $('#modal').contains(node) },
    isOpen: () => !$('#modal').classList.contains('hidden'),
    isBusy: () => !!videoSubmission || creatingIn.has(modalOpening),
    close: () => closeModal(),
    doc: document,
  });
}
function openModal() {
  if (!state.repo) { alert('Pick a repo first (set your projects root with 📁).'); return; }
  if ($('#modal').classList.contains('hidden')) modalOpening++;
  releaseVideoSubmission();
  $('#taskName').value = '';
  const agentTaskText = $('#agentTaskText');
  if (agentTaskText) agentTaskText.value = '';
  // reset to Builder default
  state.chosenRole = 'builder'; state.hardTask = false;
  $('#hardTask').checked = false;
  document.querySelectorAll('.role-choices .choice').forEach((x) => x.classList.toggle('active', x.dataset.role === 'builder'));
  populateTargets();
  setTaskInputMode(false);
  $('#builderOpts').classList.remove('hidden');
  $('#cliRow').classList.add('hidden');
  $('#targetRow').classList.add('hidden');
  $('#videoScoutOpts').classList.add('hidden');
  // Reset the Gemini options to their defaults every time the modal opens (mirrors hardTask reset
  // above) so a previous run's choice never silently carries over into the next one. analysisMode
  // resets to transcript (cheapest) so the expensive full-video pass is always a fresh opt-in.
  // V4Q Phase B: reset the POLICY SESSION first, then synchronize every control from it. This is
  // the only reset path, so a manual model choice can never survive a close/reopen: the new session
  // starts unpinned, in transcript mode, on the economy model.
  modelPolicy = videoModelPolicy.resetPolicyState();
  $('#videoProviderSelect').value = 'gemini';
  syncVideoProvider();
  buildClaudeVideoSettings();
  showClaudeVideoSettingsError('');
  fillClaudeVideoSettings(loadClaudeVideoSettings());
  state.mediaResolution = 'MEDIUM';
  $('#mediaResolutionSelect').value = state.mediaResolution;
  syncVideoModelControls();
  // Slice rows are read fresh from the DOM at launch (not mirrored into `state`), so resetting
  // them here is what makes a previous run's slices never carry over. Reopening restores exactly
  // ONE blank row with no stale values or errors; updateVideoRangeVisibility (clear-on-hide, mode
  // is 'transcript' here) hides the block and re-resets defensively.
  resetSliceRows();
  updateVideoRangeVisibility();
  // V3a: clear the optional analysis-focus field, its inline error, and reset its counter every time
  // the modal opens, so a previous run's focus (or a prior error) never silently carries over.
  const focusInput = $('#analysisFocusInput');
  if (focusInput) { focusInput.value = ''; focusInput.classList.remove('invalid'); }
  const focusErr = $('#analysisFocusError');
  if (focusErr) { focusErr.textContent = ''; focusErr.classList.add('hidden'); }
  updateAnalysisFocusCounter();
  updateModalHint();
  refreshCrewPicker();
  // Belt-and-suspenders: disable pointer events on the terminal grid so
  // xterm's WebGL compositing layer can't intercept modal clicks, and
  // blur any active terminal so keystrokes reach the name input.
  $('#terminalGrid').style.pointerEvents = 'none';
  for (const t of terms.values()) { try { t.term.blur(); } catch {} }
  $('#modal').classList.remove('hidden');
  if (!modalKeys) modalKeys = newModalKeys();
  window.removeEventListener('keydown', modalKeys, true);
  window.addEventListener('keydown', modalKeys, true);
  $('#taskName').focus();
}
function closeModal() {
  releaseVideoSubmission();
  if (modalKeys) window.removeEventListener('keydown', modalKeys, true);
  $('#modal').classList.add('hidden');
  $('#terminalGrid').style.pointerEvents = '';
}

// Guard: did new-agent actually create the worktree? If not, surface the real reason
// instead of launching a terminal into a directory that doesn't exist.
function worktreeOk(res, task) {
  if (res && res.ok) return true;
  const why = (res && res.error) || 'unknown error';
  appendLog(`[agent] could not create worktree for "${task}": ${why}\n`);
  alert(`Could not create the worktree for "${task}":\n\n${why}`);
  return false;
}

function readVideoAnalysisFocus() {
  const focusEl = $('#analysisFocusInput');
  const focusErrEl = $('#analysisFocusError');
  if (focusErrEl) { focusErrEl.classList.add('hidden'); focusErrEl.textContent = ''; }
  if (focusEl) focusEl.classList.remove('invalid');
  const focusRes = analysisFocus.normalizeAnalysisFocus(focusEl ? focusEl.value : undefined);
  if (!focusRes.ok) {
    const message = analysisFocus.analysisFocusRejectionMessage(focusRes.reason);
    if (focusErrEl) { focusErrEl.textContent = message; focusErrEl.classList.remove('hidden'); }
    if (focusEl) focusEl.classList.add('invalid');
    appendLog(`[video-scout] launch blocked: analysis focus ${focusRes.reason}\n`);
    return null;
  }
  return focusRes.provided ? { analysisFocus: focusRes.value } : {};
}

function writeClaudeVideoPane(id, text) {
  const pane = terms.get(id);
  if (!pane) return;
  // The report may quote untrusted video or transcript text. Pass only printable
  // characters, tabs, and newlines to xterm so the report can't emit controls.
  const data = text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\n/g, '\r\n');
  pane.term.write(data + '\r\n');
}

// S54 settings (D-065). Each default is a setting the user can change; the values are remembered
// in this window's localStorage as a convenience, and MAIN re-validates them on every run.
const CLAUDE_VIDEO_SETTINGS_KEY = 'mako.claudeVideoScout.settings';

function claudeSettingInput(key) { return document.getElementById(`claudeSetting-${key}`); }

function buildClaudeVideoSettings() {
  const host = $('#claudeVideoSettingsHost');
  if (host.childElementCount) return;
  for (const [key, spec] of Object.entries(claudeVideoSettings.CLAUDE_VIDEO_SETTINGS)) {
    const label = document.createElement('label');
    label.htmlFor = `claudeSetting-${key}`;
    label.textContent = `${spec.label} (${spec.min}–${spec.max}; default ${spec.default})`;
    const input = document.createElement('input');
    input.type = 'number';
    input.id = `claudeSetting-${key}`;
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = spec.integer ? '1' : '0.05';
    host.append(label, input);
  }
}

function fillClaudeVideoSettings(settings) {
  $('#claudeDetailMode').checked = settings.detailMode;
  for (const key of Object.keys(claudeVideoSettings.CLAUDE_VIDEO_SETTINGS)) {
    claudeSettingInput(key).value = String(settings[key]);
  }
}

function showClaudeVideoSettingsError(message) {
  const el = $('#claudeVideoSettingsError');
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

function loadClaudeVideoSettings() {
  let stored = null;
  try {
    const raw = localStorage.getItem(CLAUDE_VIDEO_SETTINGS_KEY);
    stored = raw === null ? null : JSON.parse(raw);
  } catch {
    showClaudeVideoSettingsError('Your saved Claude Video Scout settings could not be read, so the defaults are shown.');
    return claudeVideoSettings.defaultClaudeVideoSettings();
  }
  const checked = claudeVideoSettings.normalizeClaudeVideoSettings(stored);
  if (!checked.ok) {
    showClaudeVideoSettingsError(`Your saved Claude Video Scout settings were refused (${checked.error}), so the defaults are shown.`);
    return claudeVideoSettings.defaultClaudeVideoSettings();
  }
  return checked.settings;
}

// Returns the validated settings, or null with a visible error (the modal stays open).
function readClaudeVideoSettings() {
  const raw = { detailMode: $('#claudeDetailMode').checked };
  for (const key of Object.keys(claudeVideoSettings.CLAUDE_VIDEO_SETTINGS)) {
    const text = claudeSettingInput(key).value.trim();
    raw[key] = text === '' ? NaN : Number(text);
  }
  const checked = claudeVideoSettings.normalizeClaudeVideoSettings(raw);
  if (!checked.ok) {
    showClaudeVideoSettingsError(checked.error);
    $('#claudeVideoSettings').open = true;
    appendLog('[video-scout] launch blocked: Claude Video Scout setting out of range\n');
    return null;
  }
  showClaudeVideoSettingsError('');
  try {
    localStorage.setItem(CLAUDE_VIDEO_SETTINGS_KEY, JSON.stringify(checked.settings));
  } catch {
    appendLog('[video-scout] Claude Video Scout settings could not be saved; they apply to this run only\n');
  }
  return checked.settings;
}

function showClaudeVideoEstimate(id, token, estimate) {
  const paneData = terms.get(id);
  if (!paneData) return;
  writeClaudeVideoPane(id, '\n' + estimate);
  paneData.pane.querySelector('.claude-video-confirm')?.remove();
  const bar = document.createElement('div');
  bar.className = 'claude-video-confirm';
  const send = document.createElement('button');
  send.type = 'button';
  send.className = 'small-btn';
  send.textContent = 'Send to Claude';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'ghost small-btn';
  cancel.textContent = 'Cancel';
  const answer = async (proceed) => {
    bar.remove();
    writeClaudeVideoPane(id, proceed ? 'Sending to Claude…' : 'Cancelling at the estimate…');
    try {
      const result = await cc.claudeVideoScoutConfirm({ id, token, proceed });
      if (!result.ok) writeClaudeVideoPane(id, result.error);
    } catch {
      writeClaudeVideoPane(id, 'Could not return your answer to Mako. The run is cancelled.');
      cc.claudeVideoScoutCancel(id);
    }
  };
  send.onclick = () => answer(true);
  cancel.onclick = () => answer(false);
  bar.append(send, cancel);
  paneData.pane.querySelector('.term-head').after(bar);
}

async function runClaudeVideoInPane(id, url, focus, settings) {
  writeClaudeVideoPane(id, 'Starting Claude Video Scout…');
  try {
    const result = await cc.claudeVideoScoutRun({ id, url, focus, settings });
    writeClaudeVideoPane(id, result.ok ? '\n' + result.report : `Claude Video Scout refused: ${result.error}`);
    // Item 3e: the parts that finished before a later part failed, marked incomplete in their text.
    if (!result.ok && typeof result.partial === 'string' && result.partial) writeClaudeVideoPane(id, '\n' + result.partial);
    if (result.saved) {
      writeClaudeVideoPane(id, result.saved.ok
        ? (result.ok ? 'Saved to the Library.' : 'Saved to the Library as a failed run.')
        : `Not saved to the Library: ${result.saved.error}`);
      if (result.saved.ok && !showNewLibraryRun()) {
        writeClaudeVideoPane(id, 'Press Refresh in the Library to list it (a report is open there).');
      }
    }
  } catch {
    writeClaudeVideoPane(id, 'Claude Video Scout could not communicate with Mako.');
  }
}

async function handleClaudeVideoEvent({ id, token, status, estimate, pcm }) {
  if (!terms.has(id)) return;
  if (status) { writeClaudeVideoPane(id, status); return; }
  if (estimate) { showClaudeVideoEstimate(id, token, estimate); return; }
  let result;
  try {
    result = window.ccSTT
      ? await window.ccSTT.transcribeVideoPcm(pcm, (detail) => writeClaudeVideoPane(id, detail), id)
      : { ok: false, error: 'unavailable' };
  } catch {
    // stt.js catches and words its own failures (detail), so a throw here is unexpected.
    result = { ok: false, error: 'failed', detail: 'transcription failed unexpectedly in Mako’s Whisper module.' };
  }
  if (!terms.has(id)) return;
  // Show why Whisper failed (a model download or backend error), as Dictate does.
  if (!result.ok && result.detail) writeClaudeVideoPane(id, 'Local Whisper: ' + result.detail);
  try {
    const submission = await cc.claudeVideoScoutTranscript({
      id, token, ...(result.ok ? { text: result.text } : { error: result.error }),
    });
    if (!submission.ok) writeClaudeVideoPane(id, submission.error);
  } catch {
    writeClaudeVideoPane(id, 'Could not return the local transcription result to Mako.');
    cc.claudeVideoScoutCancel(id);
  }
}

async function launchVideoScout(role, url, submission) {
  const taskInput = $('#taskName');
  showVideoUrlError('');
  // Refuse here, under the URL field, any link main.js would refuse (video-url-check.js mirrors its
  // VIDEO_HOSTS), so an unsupported site never becomes a pane that main closes again.
  const checked = videoUrlCheck.checkVideoUrl(url);
  if (!checked.ok) {
    showVideoUrlError(checked.message);
    taskInput.focus();
    return;
  }
  const { host } = checked;
  const provider = $('#videoProviderSelect').value;
  if (provider !== 'claude' && provider !== 'gemini') {
    alert('Choose Gemini or Claude Code for Video Scout.');
    return;
  }
  if (provider === 'claude') {
    const focusOpt = readVideoAnalysisFocus();
    if (!focusOpt) return;
    const claudeSettings = readClaudeVideoSettings();
    if (!claudeSettings) return;
    await resetCreateAgentTiming();
    if (videoSubmission !== submission) return;
    closeModal();
    openInAppTerminal({
      role, claudeVideoScout: true, videoUrl: url, ...focusOpt, claudeVideoSettings: claudeSettings,
      title: `Video Scout · Claude · ${host}`,
    });
    return;
  }

  const { repo, analysisMode, videoModel, mediaResolution } = state;
  // Time slices: only meaningful in video mode (transcript/audio have no video stream to slice —
  // the rows are hidden then too, see updateVideoRangeVisibility). On ANY failure we BLOCK
  // submission with visible inline feedback, mark the offending row(s), and do NOT fall back to
  // whole-video — a user who asked for slices must never be silently downgraded to (and billed
  // for) the whole video. Whole-video is only the explicit all-blank path. This is immediate-
  // feedback UX; main.js (video-scout-args.js) independently refuses on the pty-start IPC handler
  // as the bypass-proof enforcement boundary.
  const rangeErrEl = $('#videoRangeError');
  const showRangeError = (msg, badRows) => {
    if (rangeErrEl) { rangeErrEl.textContent = msg; rangeErrEl.classList.remove('hidden'); }
    const bad = Array.isArray(badRows) && badRows.length ? badRows : sliceRows.map((_, i) => i);
    for (const i of bad) {
      const r = sliceRows[i];
      if (r) { r.startEl.classList.add('invalid'); r.endEl.classList.add('invalid'); }
    }
    appendLog(`[video-scout] launch blocked: ${msg}\n`);
  };
  clearSliceRowErrors();

  // Belt check: clear-on-hide (updateVideoRangeVisibility) guarantees a non-video mode has blank
  // rows, so this is unreachable in normal operation. If it ever fires, some path bypassed
  // clear-on-hide — log it loudly rather than let stale slices slip by unnoticed.
  const stale = videoRangeUi.detectStaleSliceRows({ analysisMode, rows: collectSliceRowValues() });
  if (stale) appendLog(`[video-scout] ${stale}\n`);

  let rangeOpts = {};
  let rangeLogSuffix = '';
  if (analysisMode === 'video') {
    const cls = videoRangeUi.classifySliceRows({ rows: collectSliceRowValues() });
    if (cls.kind === 'error') {
      showRangeError(cls.message, cls.badRows);
      return; // modal stays open, rows + error visible — do not launch, no pane
    }
    if ((cls.kind === 'single' || cls.kind === 'multi') && !isYouTubeHost(host)) {
      showRangeError('Time slices only work for YouTube URLs (analyzed directly via the Gemini API). Clear the slices, or use a YouTube URL.');
      return; // modal stays open — do not create a pane that main would refuse anyway
    }
    if (cls.kind === 'single') {
      // One populated row = the existing single-slice scalar path, unchanged end to end.
      rangeOpts = { startOffset: cls.startOffset, endOffset: cls.endOffset };
      rangeLogSuffix = `, range: ${cls.startOffset}s-${cls.endOffset}s`;
    } else if (cls.kind === 'multi') {
      // 2-8 rows = the V4 path: ONE submission, ONE provider request with N ordered parts.
      rangeOpts = { sliceRanges: cls.ranges };
      rangeLogSuffix = `, slices: ${cls.ranges.length} (aggregate ${cls.aggregateSeconds}s)`;
    }
  }
  const focusOpt = readVideoAnalysisFocus();
  if (!focusOpt) return;
  const focusLogSuffix = focusOpt.analysisFocus ? `, focus: ${focusOpt.analysisFocus.length} chars` : '';
  await resetCreateAgentTiming();
  if (videoSubmission !== submission) return;
  const ks = await geminiKeyStatusOrLog();
  if (videoSubmission !== submission) return;
  if (!ks) {
    alert('Could not check the Gemini key status. See Logs for details, then try again.');
    return;
  }
  if (!ks.hasKey) {
    closeModal();
    appendLog('[video-scout] GEMINI_API_KEY not stored — enter it in the key setup banner.\n');
    updateKeyBanner({ hasKey: false });
    $('#geminiKeyInput').focus();
    return;
  }

  closeModal();
  appendLog(`\n[video-scout] downloading + analyzing ${url}… (mode: ${analysisMode}, model: ${videoModel}, media resolution: ${mediaResolution}${rangeLogSuffix}${focusLogSuffix})\n`);
  // The dialog is closed by now and a refused pane is removed, so a launch that fails from here on
  // (main's main-error line goes only to the Logs tab) is also shown where Blue launched it.
  const paneId = await openInAppTerminal({
    worktree: repo || undefined, role, videoScout: true, videoUrl: url,
    videoModel, mediaResolution, analysisMode, ...rangeOpts, ...focusOpt,
    title: `Video Scout · ${host}`,
    onStarted: (res) => {
      if (res.ok) return;
      appendLog(`[video-scout] did not start: ${res.error}\n`);
      // openInAppTerminal tears the refused pane down right after this call; a microtask lets that
      // (and any cancel it sends main) finish before the alert blocks the window.
      Promise.resolve().then(() => alert(videoUrlCheck.refusedStartMessage(res.error)));
    },
  });
  if (paneId === null) {
    // No pane was reserved or docked (openInAppTerminal logged why), so onStarted never runs.
    appendLog('[video-scout] did not start: no pane could be opened\n');
    alert(videoUrlCheck.refusedStartMessage('pane-not-opened'));
  }
}

async function resetCreateAgentTiming() {
  await cc.tlogReset();
  appendLog('[TIMING] createAgent: START\n');
}

async function createAgent() {
  if (videoSubmission) return;
  // S19: while Pause all is on, refuse before any worktree, branch, sandbox or Video Scout check is
  // made (the dialog stays open). openInAppTerminal refuses again if a pause starts mid-launch.
  if (pauseAll && pauseAll.refuseStart('a new agent')) return;
  const { chosenRole: role, chosenCli, hardTask, repo } = state;
  const meta = role !== 'plain' ? ROLES[role] : null;
  const input = $('#taskName').value.trim();

  if (meta && meta.video) {
    const submission = {};
    videoSubmission = submission;
    $('#modalCreate').disabled = true;
    try {
      await launchVideoScout(role, input, submission);
    } catch (error) {
      appendLog(`[video-scout] launch failed: ${(error && error.message) || String(error)}\n`);
      if (videoSubmission === submission) alert('Could not start Video Scout. See Logs for details, then try again.');
    } finally {
      if (videoSubmission === submission) releaseVideoSubmission();
    }
    return;
  }

  const needsWorktree = role === 'plain' || meta?.needsWorktree;
  // S73: a worktree agent takes an optional name and one line of task text, both shown as typed;
  // main checks them and names the folder and branch with an id it generates.
  const agentTaskEl = $('#agentTaskText');
  const agentTaskText = agentTaskEl && typeof agentTaskEl.value === 'string' ? agentTaskEl.value.trim() : '';
  // A fenced-sandbox role still takes a task name: refuse a bad one with its reason instead of
  // rewriting it (#330; main checks it again before using it).
  const taskCheck = window.ccTaskName.validateTask($('#taskName').value);
  const task = taskCheck.ok ? taskCheck.task : '';
  const refuseTask = () => { alert(taskCheck.error); $('#taskName').focus(); };
  if (needsWorktree) closeModal();
  try {
    await resetCreateAgentTiming();
  } catch {
    appendLog('[agent] could not start launch timing: ipc-rejected\n');
    alert('Could not start the launch. See Logs for details, then try again.');
    return;
  }

  // S15 Page Reader: the input is a page URL. Main checks it and prepares the fenced folder; the
  // check here is immediate feedback only. FAIL CLOSED on the fence exactly like the other fenced roles.
  if (meta && meta.page) {
    const url = $('#taskName').value.trim();
    if (!/^https:\/\/\S+$/.test(url)) { alert('Enter a page URL starting with https://'); $('#taskName').focus(); return; }
    const fence = await cc.verifyFence({ role });
    if (!fence || !fence.ok) {
      appendLog(`[agent] BLOCKED ${role}: fence not active — ${fence && fence.error}\n`);
      alert(`Refusing to launch "${meta.label}" — its fence isn't active:\n\n${(fence && fence.error) || 'unknown error'}`);
      return;
    }
    const r = await cc.pageReaderPrepare({ url });
    if (!r || !r.ok) {
      appendLog(`[page-reader] refused: ${(r && r.error) || 'unknown error'}\n`);
      alert(`Could not start the Page Reader:\n\n${(r && (r.hint || r.error)) || 'unknown error'}`);
      return;
    }
    closeModal();
    const sendBtn = $('#sendReportToReviewer');
    if (sendBtn) sendBtn.disabled = false;
    let host = 'page';
    try { host = new URL(url).hostname; } catch (e) { /* main already checked it */ }
    appendLog(`\n[page-reader] reading a page on ${host} in fenced sandbox ${r.dir}…\n`);
    openInAppTerminal({ worktree: r.dir, role, cli: 'claude', title: `${meta.label} · ${host}` });
    return;
  }

  // Read-only roles: no worktree, no task needed — point at the chosen target checkout.
  if (meta && meta.readOnly) {
    const target = $('#targetSelect').value || state.repo;
    closeModal();
    if (role === 'reviewer') { await launchReviewer(target); return; }
    appendLog(`\n[agent] ${role} (read-only) on ${target}…\n`);
    openInAppTerminal({ worktree: target, role, cli: 'claude', title: `${meta.label} · ${target.split(/[\\/]/).pop()}` });
    return;
  }

  if (needsWorktree) {
    await launchWorktreeAgent({ repo, role, cli: chosenCli, hardTask, name: input, taskText: agentTaskText });
  } else {
    if (!taskCheck.ok) { refuseTask(); return; }
    closeModal();
    // Web-Scout / Operator: run in a dedicated fenced sandbox outside any repo. Its
    // PreToolUse write-fence confines writes to this dir — it can't touch a repo.
    // FAIL CLOSED: confirm the fence is actually deployed before launching a write-capable
    // role. If sync-roles.ps1 wasn't run, the fence wouldn't apply and the role would be
    // unconfined — refuse rather than give a false sense of containment.
    appendLog('[TIMING] createAgent: verifyFence START\n');
    const fence = await cc.verifyFence({ role });
    appendLog(`[TIMING] createAgent: verifyFence END ok=${fence && fence.ok}\n`);
    if (!fence || !fence.ok) {
      appendLog(`[agent] BLOCKED ${role}: write-fence not active — ${fence && fence.error}\n`);
      alert(`Refusing to launch "${ROLES[role].label}" — its write-fence isn't active:\n\n${(fence && fence.error) || 'unknown error'}`);
      return;
    }
    appendLog('[TIMING] createAgent: ensureOutputDir START\n');
    const r = await cc.ensureOutputDir({ role });
    appendLog(`[TIMING] createAgent: ensureOutputDir END ok=${r && r.ok}\n`);
    if (!r || !r.ok) { appendLog(`[agent] could not create sandbox: ${r && r.error}\n`); alert('Could not create the output sandbox:\n' + ((r && r.error) || 'unknown error')); return; }
    appendLog(`\n[agent] ${role} in fenced sandbox ${r.dir}…\n`);
    appendLog('[TIMING] createAgent: openInAppTerminal (sandbox)\n');
    openInAppTerminal({ worktree: r.dir, role, cli: 'claude', title: `${meta.label} · ${task}` });
  }
}

// The worktree launch the New Agent dialog's Builder and Plain choices use, shared with S47's crews
// (launch-crew.js), so a crew pane gets exactly the checks a hand-made one does. Resolves true once
// the pane's terminal is opened (and, when `waitForStart` is set, main has acknowledged its PTY),
// false after saying why in Logs and an alert, or (with `waitForStart`) 'unconfirmed' when main gave
// no answer within 60 seconds.
// A crew's Builder pane passes `initialPrompt` (its task, its opening message) and `onRefused`, which
// hears main's refusal reason; the dialog's own launch passes neither and is unchanged.
async function launchWorktreeAgent({ repo, role, cli: chosenCli, hardTask, name: input, taskText: agentTaskText, waitForStart, initialPrompt, onRefused }) {
  const meta = role !== 'plain' ? ROLES[role] : null;
  const opened = (opts) => {
    if (!waitForStart) { openInAppTerminal(opts); return true; }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      // No answer from main in 60 seconds: the PTY may still start later, so this is "unconfirmed",
      // never "not started", and a late answer is written to Logs.
      const timer = setTimeout(() => {
        appendLog(`[agent] no start confirmation from main within 60 seconds for the pane in ${opts.worktree}; it may still start\n`);
        settle('unconfirmed');
      }, 60000);
      const onStarted = (res) => {
        const ok = !!(res && res.ok === true);
        if (!ok && typeof onRefused === 'function') onRefused(res && typeof res.error === 'string' ? res.error : 'refused');
        if (settled) appendLog(`[agent] the pane in ${opts.worktree} answered after its 60-second wait: ${ok ? 'started' : 'refused'}\n`);
        settle(ok);
      };
      Promise.resolve(openInAppTerminal({ ...opts, onStarted }))
        .then((paneId) => { if (paneId === null || paneId === undefined) settle(false); })
        .catch(() => settle(false));
    });
  };
  const description = role === 'plain' ? `plain ${chosenCli}` : `${role}${hardTask ? ', opus/xhigh' : ''}`;
  const request = { repo, provider: role === 'plain' ? chosenCli : (meta ? meta.cli : 'claude') };
  if (input) request.name = input;
  if (agentTaskText) request.taskText = agentTaskText;
  const shown = input || agentTaskText || 'new agent';
  appendLog(`\n[agent] new worktree agent (${description})…\n`);
  let res;
  try {
    appendLog('[TIMING] createAgent: newAgent START\n');
    res = await cc.newAgent(request);
    appendLog('[TIMING] createAgent: newAgent END\n');
    // S73: the worktree exists but main could not save its record (name, badge): say so now.
    if (res && res.ok === true && typeof res.warning === 'string') appendLog(`[agent] WARNING: ${res.warning}\n`);
    appendLog('[TIMING] createAgent: refreshAgents START\n');
    await refreshAgents();
    appendLog('[TIMING] createAgent: refreshAgents END\n');
  } catch (error) {
    const why = (error && error.message) || String(error);
    if (!res) {
      appendLog(`[agent] could not create worktree for "${shown}": ${why}\n`);
      alert('Could not create the worktree. See Logs for details, then try again.');
    } else if (worktreeOk(res, shown)) {
      appendLog(`[agent] could not refresh the worktree list; the terminal was not started: ${why}\n`);
      alert('The worktree was created, but Mako could not refresh the Agents list to open it. See Logs for details.');
    }
    return false;
  }
  if (!worktreeOk(res, shown)) return false;
  if (role === 'plain') {
    appendLog('[TIMING] createAgent: openInAppTerminal (plain)\n');
    return opened({ worktree: res.worktree, cli: chosenCli });
  }
  const model = hardTask ? 'opus' : undefined;
  const effort = hardTask ? 'xhigh' : undefined;
  appendLog('[TIMING] createAgent: openInAppTerminal (builder)\n');
  return opened({ worktree: res.worktree, role, cli: 'claude', model, effort, initialPrompt, title: `${meta.label} · ${input || agentTaskText || res.id || 'agent'}` });
}


// S47 piece 1: the crew picker in the New Agent dialog (docs/CREW-PRESETS.md). Main reads and checks
// crew-presets.json; the row stays hidden while no crew is saved, and shows main's reason when the file
// is refused, so a typo in it is never silently ignored.
let crewList = [];
let crewLauncher = null;
let crewRepo = null;       // the repo when Launch crew was clicked, so one crew never spans two repos
let crewRefreshSeq = 0;    // only the newest crew list read fills the picker
function crewLauncherNow() {
  if (!crewLauncher) {
    crewLauncher = window.ccLaunchCrew.createCrewLauncher({
      // Fix four, item 4: a Builder pane gets its task as its opening message (main's pty-start checks
      // it with opening-prompt.js); a Plain pane can't take one, so it gets none.
      launchOne: (pane, onRefused) => launchWorktreeAgent({
        repo: crewRepo, role: pane.role, cli: pane.cli, hardTask: pane.hard === true,
        name: pane.name, taskText: pane.task, waitForStart: true, onRefused,
        initialPrompt: pane.role === 'builder' && pane.task ? pane.task : undefined,
      }),
      refuseStart: (what) => !!(pauseAll && pauseAll.refuseStart(what)),
      log: appendLog,
    });
  }
  return crewLauncher;
}

function showPickedCrew() {
  const crew = crewList.find((c) => c.id === $('#crewSelect').value);
  $('#crewHint').textContent = crew ? window.ccLaunchCrew.describeCrew(crew) : '';
}

async function refreshCrewPicker() {
  const row = $('#crewRow');
  const select = $('#crewSelect');
  const button = $('#crewLaunch');
  if (!row || !select || !button) return;
  const seq = ++crewRefreshSeq;
  crewList = [];
  row.classList.add('hidden');
  if (typeof cc === 'undefined' || !cc || typeof cc.crewPresetsList !== 'function') return;
  let res;
  try { res = await cc.crewPresetsList(); }
  catch { res = { ok: false, reason: 'ipc-rejected' }; }
  if (seq !== crewRefreshSeq) return;
  select.textContent = '';
  if (!res || res.ok !== true || !Array.isArray(res.crews)) {
    let reason = (res && typeof res.reason === 'string') ? res.reason.slice(0, 60) : 'unexpected-response';
    if (res && typeof res.code === 'string' && /^E[A-Z]{1,15}$/.test(res.code)) reason += ` (${res.code})`;
    appendLog(`[crew] crew-presets.json refused: ${reason}\n`);
    button.disabled = true;
    $('#crewHint').textContent = `Your saved crews (crew-presets.json) could not be read: ${reason}. See docs/CREW-PRESETS.md.`;
    row.classList.remove('hidden');
    return;
  }
  if (res.crews.length === 0) return;
  crewList = res.crews;
  for (const crew of crewList) {
    const option = document.createElement('option');
    option.value = crew.id;
    option.textContent = `${crew.label} (${crew.panes.length} pane${crew.panes.length === 1 ? '' : 's'})`;
    select.appendChild(option);
  }
  button.disabled = false;
  showPickedCrew();
  row.classList.remove('hidden');
}

async function launchPickedCrew() {
  const crew = crewList.find((c) => c.id === $('#crewSelect').value);
  if (!crew) return;
  if (!state.repo) { alert('Pick a repo first (set your projects root with 📁).'); return; }
  // Refuse a second click before touching crewRepo, so it never moves a running crew to another repo.
  if (crewLauncherNow().isRunning()) {
    alert('A crew is still starting. Wait for it to finish, then try again.');
    return;
  }
  closeModal();
  crewRepo = state.repo;
  const result = await crewLauncherNow().run(crew);
  if (result.ok) return;
  if (result.reason === 'opening-refused') {
    alert(`The crew "${crew.label}" did not start: ${result.detail}. Nothing was started. Change that task in crew-presets.json (docs/CREW-PRESETS.md).`);
  } else if (result.reason === 'pane-failed') {
    alert(`The crew "${crew.label}" stopped after ${result.started} of ${crew.panes.length} panes. `
      + `Not started: ${result.notStarted.join(', ')}. `
      + (result.refusal ? `Main refused ${result.notStarted[0]}: ${result.refusal}.` : 'See Logs for why.'));
  } else if (result.reason === 'pane-unconfirmed') {
    alert(`The crew "${crew.label}" stopped: main did not confirm that ${result.notStarted[0]} started within `
      + `60 seconds, so it may still be running. Check its pane before starting it again. `
      + `Not started: ${result.notStarted.slice(1).join(', ') || 'none'}.`);
  } else if (result.reason === 'crew-busy') {
    alert('A crew is still starting. Wait for it to finish, then try again.');
  }
}
boot();
