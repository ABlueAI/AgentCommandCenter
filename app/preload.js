// Preload bridge: the ONLY surface the renderer can see. Keeps Node out of the UI
// while exposing a tidy `window.cc` API that maps 1:1 to the main-process handlers.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cc', {
  // The build of Windows, such as 26100; 0 if Windows doesn't say, null elsewhere. xterm needs it to follow
  // what Windows' console layer does with a pane that changes size (renderer/app.js). Read once, when exposed.
  get windowsBuild() { return process.platform === 'win32' ? Number(process.getSystemVersion().split('.')[2]) || 0 : null; },
  // settings & repos
  getSettings: () => ipcRenderer.invoke('get-settings'),
  buildInfo: () => ipcRenderer.invoke('build-info'),
  saveSettings: (p) => ipcRenderer.invoke('save-settings', p),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  listRepos: () => ipcRenderer.invoke('list-repos'),
  listWorktrees: (repo) => ipcRenderer.invoke('list-worktrees', repo),
  repoGithubUrl: (repo) => ipcRenderer.invoke('repo-github-url', repo),

  // agents
  newAgent: (a) => ipcRenderer.invoke('new-agent', a),
  // S73: cached pull-request data for the agent list (one gh call per repo every few minutes).
  agentPrs: (repo) => ipcRenderer.invoke('agent-prs', repo),
  removeAgent: (a) => ipcRenderer.invoke('remove-agent', a),
  reviewDiff: (a) => ipcRenderer.invoke('review-diff', a),
  // S47: the branch status (ahead/behind, changed files) of a list of worktrees, in the same order;
  // main checks every path.
  worktreeBranchStatus: (worktrees) => ipcRenderer.invoke('worktree-branch-status', worktrees),
  ensureOutputDir: (a) => ipcRenderer.invoke('ensure-output-dir', a),
  // S15: check a page URL and prepare the fenced page-reader folder (main writes the URL into it).
  pageReaderPrepare: (a) => ipcRenderer.invoke('page-reader-prepare', a),
  // S15: main copies the last page report into a fresh folder for the Reviewer (no arguments).
  pageReportToReviewer: () => ipcRenderer.invoke('page-report-to-reviewer'),
  verifyFence: (a) => ipcRenderer.invoke('verify-fence', a),
  getGeminiKeyStatus: () => ipcRenderer.invoke('get-gemini-key-status'),
  setGeminiKey: (key) => ipcRenderer.invoke('set-gemini-key', key),
  clearGeminiKey: () => ipcRenderer.invoke('clear-gemini-key'),
  // S06: the ABlueAgent GitHub token for agent panes (status, save, clear; never read back).
  getAgentTokenStatus: () => ipcRenderer.invoke('get-agent-token-status'),
  setAgentToken: (token) => ipcRenderer.invoke('set-agent-token', token),
  clearAgentToken: () => ipcRenderer.invoke('clear-agent-token'),
  // S79: the safe phrase (Tier 3). Status, the first set, a reset after Windows Hello, and one
  // lane's approval from the app's own phrase window. The phrase goes in; it never comes back.
  safePhraseStatus: () => ipcRenderer.invoke('safe-phrase-status'),
  safePhraseSet: (phrase, confirm) => ipcRenderer.invoke('safe-phrase-set', phrase, confirm),
  safePhraseReset: (phrase, confirm) => ipcRenderer.invoke('safe-phrase-reset', phrase, confirm),
  safePhraseApprove: (scope, phrase) => ipcRenderer.invoke('safe-phrase-approve', scope, phrase),
  // S95: the build mode switch. The mode in force for one rail repository, and Blue's switch
  // ({ repo, mode, ends }; off and full tilt need an end date).
  buildModeGet: (repo) => ipcRenderer.invoke('build-mode-get', repo),
  buildModeSet: (payload) => ipcRenderer.invoke('build-mode-set', payload),

  // one-click launchers
  openVscode: (p) => ipcRenderer.invoke('open-vscode', p),
  openTerminal: (p) => ipcRenderer.invoke('open-terminal', p),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),

  // Quick Links has dedicated invoke-only channels. Open accepts a stored opaque ID only; there is
  // no Quick Links bridge capable of submitting a URL or using the legacy open-external channel.
  quickLinksList: () => ipcRenderer.invoke('quick-links-list'),
  quickLinksSave: (text) => ipcRenderer.invoke('quick-links-save', text),
  quickLinksOpen: (id) => ipcRenderer.invoke('quick-links-open', id),
  quickLinksPresetsList: () => ipcRenderer.invoke('quick-links-presets-list'),
  quickLinksPresetOpen: (id) => ipcRenderer.invoke('quick-links-preset-open', id),

  // S47 piece 1 (invoke-only): the checked launch-crew presets. There is no crew-launch channel: the
  // renderer starts each pane through newAgent and the PTY channels, which main checks as usual.
  crewPresetsList: () => ipcRenderer.invoke('crew-presets-list'),

  // S11 usage panel (invoke-only): validated plan-usage numbers from the status-line snapshot.
  usageRead: () => ipcRenderer.invoke('usage-read'),
  // S81: the brain tab's conversation; read-only, no arguments (app/composer/log-ipc.js).
  composerLogRead: () => ipcRenderer.invoke('composer-log-read'),
  // S82: "What Mako knows" and Topics (app/composer/knows-ipc.js). No path is ever sent: a link is
  // one the panel was shown, and the vault folder is chosen in main's own folder picker.
  knowsRead: () => ipcRenderer.invoke('knows-read'),
  knowsTopics: () => ipcRenderer.invoke('knows-read', 'topics'),
  // S84: the morning brief's and evening summary's states, for the brain tab's "Right now".
  knowsDaily: () => ipcRenderer.invoke('knows-read', 'daily'),
  // S18: the brain tab's right panel: the brief's words and this week's merges (app/brain-right.js).
  brainRightRead: () => ipcRenderer.invoke('brain-right-read'),
  // S98: the brain map (app/brain-map.js). The page names a file by its star's id, never a path, and
  // a folder joins the map only through main's own folder picker.
  brainMapData: () => ipcRenderer.invoke('brain-map-data'),
  brainMapSave: (state) => ipcRenderer.invoke('brain-map-save', state),
  brainMapFile: (id) => ipcRenderer.invoke('brain-map-file', id),
  brainMapAddFolder: () => ipcRenderer.invoke('brain-map-add-folder'),
  brainMapRelink: (id) => ipcRenderer.invoke('brain-map-relink', id),
  knowsSearch: (query) => ipcRenderer.invoke('knows-search', query),
  knowsOpen: (link) => ipcRenderer.invoke('knows-open', link),
  knowsChooseVault: () => ipcRenderer.invoke('knows-choose-vault'),
  topicsPhrase: (text) => ipcRenderer.invoke('topics-phrase', text),

  // in-app terminals (node-pty)
  openTerminalLink: (u) => ipcRenderer.invoke('open-terminal-link', u),
  tlogReset: () => ipcRenderer.invoke('tlog-reset'),
  ptyReserve: () => ipcRenderer.invoke('pty-reserve'),
  ptyRelease: (id) => ipcRenderer.send('pty-release', id),
  ptyStart: (id, opts) => ipcRenderer.invoke('pty-start', opts, id),
  // S80 part 3: Blue's Pause all or Resume all click, passed on to the Composer (main refuses anything but true or false);
  // its pause as the window opens; and a pause the Composer made itself.
  composerPauseSet: (on) => ipcRenderer.invoke('composer-pause-set', on),
  composerPauseState: () => ipcRenderer.invoke('composer-pause-state'),
  onComposerPaused: (cb) => ipcRenderer.on('composer-paused', (_e, s) => cb(s)),
  // S80 part 2: a Composer lane's pane. Main asks with only a request id (composer-lane-open); the
  // pane names it back to pty-start with nothing but its size, and main builds the launch itself.
  ptyStartLane: (id, requestId, size) => ipcRenderer.invoke('pty-start', { cols: size && size.cols, rows: size && size.rows }, id, requestId),
  onComposerLaneOpen: (cb) => ipcRenderer.on('composer-lane-open', (_e, p) => cb(p)),
  // S80 part 2, step 5: LLM Guard's "Try again" button and its warning's state; no arguments.
  composerDetectorRetry: () => ipcRenderer.invoke('composer-detector-retry'),
  composerDetectorStatus: () => ipcRenderer.invoke('composer-detector-status'),
  // S80 part 2: Blue's approval click on the plan card; only these five fields are sent.
  composerApprove: (a) => ipcRenderer.invoke('composer-approve', {
    caller_id: a && a.caller_id, plan_id: a && a.plan_id, lane_id: a && a.lane_id, kind: a && a.kind, brief_id: a && a.brief_id,
  }),
  // S97: Blue opens a worker's held words on the card; only these two fields are sent. The answer
  // is a worker's own text: show it as text, never as markup.
  composerOpenHeld: (a) => ipcRenderer.invoke('composer-open-held', {
    caller_id: a && a.caller_id, variable_id: a && a.variable_id,
  }),
  // S80 part 2c (d): a worker's open questions (no argument) and Blue's answer to one; only these two
  // fields are sent.
  composerQuestionsRead: () => ipcRenderer.invoke('composer-questions-read'),
  composerQuestionAnswer: (a) => ipcRenderer.invoke('composer-question-answer', { question_id: a && a.question_id, answer: a && a.answer }),
  // S96: connected apps. Main checks every call; the open needs Blue's own click in this window.
  appsChoiceGet: (repo) => ipcRenderer.invoke('apps-choice-get', repo),
  appsChoiceSave: (req) => ipcRenderer.invoke('apps-choice-save', req),
  appsPaneOpen: (id, req) => ipcRenderer.invoke('apps-pane-open', id, req),
  claudeVideoScoutRun: (req) => ipcRenderer.invoke('claude-video-scout-run', req),
  claudeVideoScoutTranscript: (req) => ipcRenderer.invoke('claude-video-scout-transcript', req),
  claudeVideoScoutConfirm: (req) => ipcRenderer.invoke('claude-video-scout-confirm', req),
  claudeVideoScoutCancel: (id) => ipcRenderer.send('claude-video-scout-cancel', id),
  onClaudeVideoScoutEvent: (cb) => ipcRenderer.on('claude-video-scout-event', (_e, p) => cb(p)),
  // S09 Resume or Start fresh: what main offers to resume, and "don't offer this one again".
  sessionResumeOffer: () => ipcRenderer.invoke('session-resume-offer'),
  sessionResumeDismiss: (sessionId) => ipcRenderer.invoke('session-resume-dismiss', sessionId),
  // S46 session hygiene: every recorded session's owner, state, done-when and idle time, and setting a
  // session's done-when.
  sessionHygieneList: () => ipcRenderer.invoke('session-hygiene-list'),
  sessionHygieneDoneWhen: (sessionId, text) => ipcRenderer.invoke('session-hygiene-done-when', sessionId, text),
  ptyWrite: (id, data) => ipcRenderer.send('pty-write', { id, data }),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty-resize', { id, cols, rows }),
  ptyKill: (id) => ipcRenderer.send('pty-kill', id),
  onPtyData: (cb) => ipcRenderer.on('pty-data', (_e, p) => cb(p)),
  onPtyExit: (cb) => ipcRenderer.on('pty-exit', (_e, p) => cb(p)),

  // clipboard (terminal copy/paste). The Electron `clipboard` module is undefined in the
  // sandboxed preload, so access goes through main via bounded IPC (main validates the
  // sender/frame/URL, enforces the 1,000,000-char limit, and returns { ok, text?, error? }).
  // These are the ONLY surface: no navigator.clipboard, no direct OS access.
  clipboardRead: () => ipcRenderer.invoke('clipboard-read'),
  clipboardWrite: (t) => ipcRenderer.invoke('clipboard-write', t),

  // V5b2 Library / in-app report reader. List returns bounded metadata + OPAQUE
  // main-issued handles; a report is requested only by handle (library) or by pane ID (Open Report on
  // a live Video Scout pane). The renderer never sends or receives a filesystem path. Main validates
  // the sender/frame/URL, runs the PowerShell library boundary, and enforces every bound.
  libraryList: (generation) => ipcRenderer.invoke('library-list', generation),
  // Acknowledge the new handle table in the same renderer turn that displays it. Main only
  // validates the sender and swaps an in-memory map here. The scan itself is asynchronous.
  libraryAcceptList: (generation) => ipcRenderer.sendSync('library-accept-list', generation),
  libraryRead: (handle) => ipcRenderer.invoke('library-read', handle),
  libraryOpenReport: (paneId) => ipcRenderer.invoke('library-open-report', paneId),
  // V3b follow-up Q&A (invoke-only). The request is a strict discriminated shape carrying ONLY a
  // main-owned identity token (the CURRENT opaque library handle, or the pane ID for Open Report)
  // plus the question text — never a run ID, path, report text, URL, model, or key. Main validates
  // everything, re-reads the report through PowerShell, enforces the cost bounds and the one-in-
  // flight rule, and returns only a bounded plain-text answer + safe usage metadata.
  libraryFollowup: (req) => ipcRenderer.invoke('library-followup', req),

  // surfaced main-process errors (shown in the Logs tab instead of a fatal dialog)
  onMainError: (cb) => ipcRenderer.on('main-error', (_e, m) => cb(m)),
  // S31: routine main-process lines (main-log-level.js), shown as "[main]" rather than "[main error]".
  onMainInfo: (cb) => ipcRenderer.on('main-info', (_e, m) => cb(m)),
  // Issue #906: true while Mako's window is minimized or hidden (document.hidden misses a minimize
  // on Windows). Receive only; the value is one boolean.
  onWindowAway: (cb) => ipcRenderer.on('window-away', (_e, away) => cb(away === true)),
});

// ---- Dockview layout bridge --------------------------------------------------------------------
// Reports MAIN's already-made layout decision and, in production, carries bounded layout operations.
// Nothing here can CHANGE the decision: it only reflects what main forwarded through
// `additionalArguments` at window construction. Renderer script cannot change this process's argv,
// so a query string, hash, saved setting, or injected script cannot flip the engine either way.
//
// The value is computed ONCE at preload time and the exposed object is frozen, so renderer code
// cannot mutate `window.ccDockview.enabled` to conjure layout operations that were not exposed.
const classicLayoutEnabled = process.argv.includes('--cc-classic-layout');

// Two genuinely different shapes, not one shape with an inert flag.
//
// PRODUCTION (default `npm start`): `enabled: true` plus the three bounded operations.
// CLASSIC RECOVERY (`--classic-layout`): `enabled: false` and NO operations at all — `saveLayout`,
// `loadLayout` and `resetLayout` are not merely inert, they are absent. Main has also not registered
// the handlers in that mode, so even a forged call has nothing to reach. That is the work order's
// "classic must not register layout IPC" and "must not read, write, or delete Dockview layout
// state" enforced at both ends rather than by renderer discipline.
contextBridge.exposeInMainWorld('ccDockview', Object.freeze(
  classicLayoutEnabled
    ? {
        // Frozen boolean — the ONLY authority the renderer has for "is Dockview the layout engine?".
        enabled: false,
      }
    : {
        enabled: true,
        // Bounded layout operations. The renderer passes ONLY a layout object; it never supplies a
        // path, a filename, or any part of one. Main owns the location, validation, and refusal.
        saveLayout: (layout) => ipcRenderer.invoke('dockview-layout-save', layout),
        loadLayout: () => ipcRenderer.invoke('dockview-layout-load'),
        resetLayout: () => ipcRenderer.invoke('dockview-layout-reset'),
      }
));

// ---- PRODUCTION pane-status bridge --------------------------------------------------------------
// docs/OSS-PROCUREMENT-pane-status.md — "BLUE SUBSYSTEM VERDICT: BUILD FRESH".
//
// UNCONDITIONAL, and that is the deliberate change from Experiment A. The prototype hid behind a gate
// token so the surface would be ABSENT when disabled. Pane status is now a FEATURE of the app rather
// than an experiment, so the bridge always exists in the trusted window; whether it is SET UP is a
// runtime question the four invokes answer honestly, not a question about whether an object exists.
//
// THE ENTIRE SURFACE IS FOUR ZERO-ARGUMENT INVOKES AND ONE SUBSCRIPTION.
//
// Every invoke takes NO ARGUMENTS. That is the security argument, and it is structural: a handler that
// accepts no request body cannot be asked for a path, a pane, a token, or a file, because there is no
// parameter through which to ask. Main validates the sender against the canonical trusted-sender gate
// before it touches the filesystem, inspects the lock, or runs a child process.
//
// WHAT IS DELIBERATELY ABSENT: any status setter, any enrollment or revocation call, any path, any
// token, any settings content. The renderer may ask what state setup is in, ask to install, ask to
// remove, ask to clear a stale lock, and receive token-free { paneId, state, reason } views. Nothing
// here can authorize or initiate a consequential action.
contextBridge.exposeInMainWorld('ccPaneStatus', Object.freeze({
  getSetupState: () => ipcRenderer.invoke('pane-status-get-setup-state'),
  install: () => ipcRenderer.invoke('pane-status-install'),
  remove: () => ipcRenderer.invoke('pane-status-remove'),
  clearStaleLock: () => ipcRenderer.invoke('pane-status-clear-stale-lock'),
  onView: (cb) => ipcRenderer.on('pane-status-view', (_e, v) => cb(v)),
  onSetupState: (cb) => ipcRenderer.on('pane-status-setup-state', (_e, s) => cb(s)),
}));

// ---- MAIN-OWNED TURN ADMISSION BUDGET bridge ----------------------------------------------------
// docs/OSS-PROCUREMENT-pane-status.md — "BLUE SUBSYSTEM VERDICT: BUILD FRESH".
// Blue's authorization, verbatim: I SELECT TURN-ACCOUNTING OUTCOME B. THE FOURTH TURN REMAINS
// UNEXPLAINED. NO LIVE PANE-STATUS PROVIDER SESSION IS AUTHORIZED UNTIL THE MAIN-OWNED ADMISSION
// BUDGET IS REVIEWED AND LANDED.
//
// ABSENT, NOT INERT. With no controlled run configured, `window.ccAdmission` is undefined: there is no
// method to call and main has registered no handler, so even a forged invoke has nothing to reach.
// Renderer script cannot add a process argument, so it cannot conjure this bridge into existence.
//
// THE SURFACE IS EXACTLY TWO INVOKES, AND NEITHER IS A SETTER:
//   submitPrompt({ paneId, prompt }) -> asks main to spend ONE admission. Main validates the sender,
//     the shape and the prompt, decrements and PERSISTS the ledger, and only then writes to the PTY.
//     Main appends the submission terminator; the renderer cannot supply one (control characters are
//     refused) and therefore cannot get two prompts out of one admission.
//   getState() -> bounded counts for a controlled-run UI.
//
// There is deliberately NO setAllowance, NO reset, NO certify, and NO generic write. The renderer is
// TOLD the numbers; it can never change what they mean. A refusal returns a bounded reason constant
// and never carries prompt text back.
if (process.argv.includes('--blue-helm-admission-budget')) {
  contextBridge.exposeInMainWorld('ccAdmission', Object.freeze({
    enabled: true,
    submitPrompt: (req) => ipcRenderer.invoke('admission-submit-prompt', req),
    getState: () => ipcRenderer.invoke('admission-get-state'),
  }));
}
