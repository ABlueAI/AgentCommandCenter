// Command Center — Electron main process.
// This is the "orchestrator": it owns the window and shells out to the real tools
// (git worktrees, VSCode, Windows Terminal, the browser). The renderer
// never touches Node directly — everything goes through the IPC handlers below.

const { app, BrowserWindow, ipcMain, shell, dialog, session, safeStorage, clipboard, Notification, nativeImage } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const settingsFile = require('./settings-file');
const helpers = require('./helper-programs');
const gitHardening = require('./git-hardening');
const ghHardening = require('./gh-hardening');
const crypto = require('crypto');
// The one load of `net` (app/no-network-listener.test.js): injected into the pane-status pipe and the
// Composer's dispatch pipe, both named pipes, never a TCP port.
const nodeNet = require('net');
const os = require('os');
// prebuilt ConPTY — powers in-app terminals. Its spawn is wrapped only to note the folder each pane
// starts in (issue #405: Remove refuses while a pane is open in an agent's folder), so the pinned
// pty-start handler is unchanged. A WeakMap, so a pane's entry goes with its pty.
const ptyCwds = new WeakMap();
const ptyModule = require('@lydell/node-pty');
const pty = Object.freeze({
  spawn(file, args, options) {
    const p = ptyModule.spawn(file, args, options);
    if (p && typeof p === 'object' && options && typeof options.cwd === 'string') ptyCwds.set(p, options.cwd);
    return p;
  },
});
// Video-scout's Gemini model/media-resolution options are untrusted IPC input, same posture as
// every other renderer-supplied field. The allowlists + arg-building logic live in this small,
// dependency-free, unit-tested module (see app/video-scout-args.test.js) so they don't have to be
// re-verified by hand every time this file changes.
const { buildVideoScoutArgs } = require('./video-scout-args');
const { createClaudeVideoScoutIpc } = require('./claude-video-scout-ipc');
const claudeVideoScoutMod = require('./claude-video-scout');
const claudeVideoLeftovers = require('./claude-video-scout-leftovers');
// Item 3e: a Claude Video Scout run is saved as a Video Scout run (route 'claude') so the Library has it.
const { createClaudeVideoRunSaver } = require('./claude-video-scout-save');
// V5b1: MAIN-issued video-scout run identity. main generates the run ID (never the renderer, never
// from a path, never parsed from terminal output), passes it to feed-gemini.ps1 as -RunId, and keeps
// a pane->runId registry so a finished pane can open its report in V5b2. See app/video-scout-run-id.js.
const { generateRunId, createRunIdRegistry } = require('./video-scout-run-id');
// Untrusted IPC `task` names flow into a filesystem path and a git branch name; validate them here
// (the enforcement boundary) before any fs/git/spawn call. See app/task-name.js / finding #4.
const { validBranchName, validateTask, validateDisplayName, validateTaskText, hasControlOrBidi } = require('./task-name');
// S73: where a new agent's worktree goes (outside the workspace, never temp) and main's record of it.
const agentStorage = require('./agent-storage');
const agentRecordsMod = require('./agent-records');
const agentRemove = require('./agent-remove');
const agentRemoveFresh = require('./agent-remove-fresh');
const { readBuildInfo } = require('./build-info');
// Navigation-lockdown decisions (deny window.open / off-app navigation) and the shell-free launcher
// arg builders. Both dependency-free + unit-tested (nav-guard.test.js / launchers.test.js).
const { createNavGuards } = require('./nav-guard');
// P12 launcher hardening: shell-free launcher arg builders + deterministic Code.exe / wt.exe
// resolution (no cmd.exe intermediary), and the main-owned directory AUTHORIZER (a launcher may open
// only the current repo root or one of its live git worktrees). Both dependency-free + unit-tested
// (launchers.test.js / launcher-authz.test.js); the byte-invariance of the fenced-role gate + the
// whole pty-start handler is asserted by launcher-fence-invariant.test.js.
const { createLauncherAuthorizer } = require('./launcher-authz');
const { createPreparedSandboxes } = require('./prepared-sandboxes');
const {
  answerBranchStatus, listAuthorizedDirs: listBranchStatusDirs, gitEnv: branchStatusGitEnv, MAX_PATHS: BRANCH_STATUS_MAX_PATHS,
} = require('./branch-status');
// A cut of text bound for Logs that never splits a surrogate pair (issues #616 and #621).
const { sliceWhole } = require('./slice-whole');
const { isNetworkOrDevicePath } = require('./launchers');
// The launcher IPC boundary: gate -> authorize -> resolve exe -> shell-free spawn. Pure + unit-tested
// (launcher-ipc.test.js); an untrusted sender or unauthorized dir spawns zero children.
const { createLauncherIpc } = require('./launcher-ipc');
// The one canonical fail-closed sender/frame/URL trust gate (shared with clipboard/library/followup).
// P12 adds the two launcher handlers as callers so they, too, refuse any non-trusted-window sender.
const { createTrustedSenderGate } = require('./trusted-ipc-sender');
const pageReaderMod = require('./page-reader');
const spotlight = require('./spotlight');
const pageReaderBrowser = require('./page-reader-browser');
const pageReaderLast = require('./page-reader-last');
const { createUsageIpc } = require('./usage-ipc');
const { defaultUsageFilePath } = require('./usage/usage-file');
// FENCE COMPLETION — main-owned launch authority for `pty-start`. Classification happens ONCE here
// instead of being re-derived from renderer fields at three separate decision points; the effective
// role definition is resolved across the documented scopes and refuses when it cannot be
// established; and the fenced-role declaration must carry the canonical fence hook and declare only
// allowlisted tools. Admission eligibility is still derived separately (see buildAgentCommand).
// See docs/history/BUILDER-HANDOFF-fence-completion.md.
const { classifyPtyLaunch, KIND: LAUNCH_KIND } = require('./pty-launch-classify');
// S10: the authority level Blue picks maps to a main-owned Claude permission mode (authority-level.js).
const { applyAuthority, authorityArgs, modeToSwitchTo } = require('./authority-level');
const { channelFor, safePhraseKind } = require('./main-log-level');
const { createRoleDefinitionResolver, encodeRoleArg, ROLE_ARG_ENV, ROLE_SETTINGS_ENV } = require('./role-definition-resolver');
// S96: connected apps off at every launch, and the apps pane (app/connector-launch.js).
const connectorLaunch = require('./connector-launch');
const { assertFencedRoleDefinition, CLI_DENIED_TOOLS, controlledWebFetchLaunch } = require('./role-fence-policy');
const { openFenceRefusalLog } = require('./fence-refusal-log');
const { createPtyStartAuthority } = require('./pty-start-authority');
const { readOnlyToolsDrift } = require('./read-only-roles');
// PRODUCTION PANE STATUS — docs/OSS-PROCUREMENT-pane-status.md,
// "BLUE SUBSYSTEM VERDICT: BUILD FRESH". Advisory, pane-ID-bound Claude Code lifecycle status with
// reversible setup and removal. Requiring these modules is inert: the controller listens on nothing,
// mints nothing, and changes no PTY environment until startup reconciliation finds a VERIFIED
// installation, which only exists after a human explicitly ran setup from the Terminals toolbar.
//
// PANE STATUS CANNOT AUTHORIZE OR INITIATE A CONSEQUENTIAL ACTION. Nothing under app/pane-status/
// imports an admission module, spawns or controls a process on any provider-event path, or reaches
// approval, merge, push, pane closure, or credentials. See pane-status-isolation.test.js.
const { createPaneStatusController } = require('./pane-status/pane-status-controller');
const { registerPaneStatusIpc, createPublishers } = require('./pane-status/pane-status-ipc');
const { createPaneStatusNotifications } = require('./pane-status/pane-status-notifications');
const { createNeedsYouTaskbar } = require('./needs-you-taskbar');
const { createWorkerQuestionAlert } = require('./composer/worker-question-alert');
const { isQuietSince } = require('./quiet-hours');
const paneStatusDoc = require('./pane-status/pane-status-settings-doc');
const paneStatusShim = require('./pane-status/pane-status-runtime-shim');
// The pane-equivalent version resolver (dependency A) and the bounded absolute PowerShell used by the
// natively-confirmed stale-lock liveness check (dependency B). Both are injected into the controller
// below and nowhere else; no provider-event path can reach either.
const paneStatusVersionMod = require('./pane-status/pane-status-version');
// MAIN-OWNED TURN ADMISSION BUDGET — Blue's turn-accounting OUTCOME B. For a controlled live evidence
// run, main owns a durable per-pane allowance: direct terminal input to the controlled pane is blocked
// here, and a paid prompt reaches the PTY only through the narrow controlled-submission handler, which
// decrements and PERSISTS before it writes. Requiring these modules is inert — with the gate unset,
// parseAdmissionConfig returns the disabled plan and createAdmissionBudget returns an object whose
// every method refuses, so no pane is controlled and `pty-write` behaves exactly as it did before.
// The budget is deliberately independent of the pane-status hook it exists to bound: NO SUPPORTED
// PANE-STATUS MODULE API MUTATES ADMISSION STATE — nothing under app/pane-status/ imports an
// admission module, and no admission method increments, refunds, resets or extends an allowance.
//
// That is a CODE-LEVEL property, not a claim of OS-level inaccessibility. This is an ACCIDENTAL-SPEND
// control over Blue Helm's own input paths, NOT a security boundary against a malicious or compromised
// process running as the same Windows user — such a process can locate, delete, replace or rewrite the
// ledger file directly. Read the threat-boundary header in app/admission-budget.js before relying on
// this for anything.
const admissionConfig = require('./admission-budget-config');
// P1 fenced-role environment containment. The pure builder keeps unfenced panes on the existing
// admission-scrubbed environment expression while constructing fenced role environments only from
// Blue's explicit Tier 1 Windows allowlist. See app/pty-env.test.js.
const { buildPtyEnv } = require('./pty-env');
// S06: local agent panes push as ABlueAgent with the token from Mako's key setup (agent-git-env.js).
const { isAgentToken, isAgentPane, normalizeAgentToken } = require('./agent-git-env');
// S06: kill a pane's whole process tree (taskkill /T) before pty.kill(); see process-tree.js.
const { createProcessTreeKiller } = require('./process-tree');
// node-pty beta.19 ends a failed ConPTY start as an exit: name it (app/pane-exit-note.js).
const { paneExitBeforeOutputLine } = require('./pane-exit-note');
const { createWindowCrash } = require('./window-crash');
const processTree = createProcessTreeKiller({
  platform: process.platform, resolveTaskkill: () => helpers.path('taskkill'),
  execFile: helpers.execFile, execFileSync: helpers.execFileSync,
  log: tlog,
});
const { createAdmissionBudget, REASON: ADMISSION_REASON } = require('./admission-budget');
const { createAdmissionLedgerStore } = require('./admission-budget-store');
const { createAdmissionIpc, CHANNEL_SUBMIT: ADMISSION_CHANNEL_SUBMIT } = require('./admission-ipc');
const {
  createAdmissionPtyBoundary,
} = require('./admission-pty-boundary');
const { prepareAdmissionPaneLaunch, closeAfterFailedSpawn } = require('./admission-pane-launch');
// #341: one opening-prompt rule for pty-start's check and the command builder's own splice.
const { isSafeOpeningPrompt, openingPromptArg, INVALID_OPENING_PROMPT } = require('./opening-prompt');
// K8 media-permission boundary: both session permission handlers come from this pure,
// dependency-free, unit-tested module (media-permission-policy.test.js). A grant requires
// the trusted window's main frame + the exact entry document + audio-only proof; every
// other permission, requester, or media shape is denied fail-closed with a visible,
// bounded refusal (reason constant only — never a URL, transcript, or device label).
const { createMediaPermissionHandlers } = require('./media-permission-policy');
// V1a clipboard security boundary: the OS clipboard is reachable only through main
// (the sandboxed preload's `clipboard` is undefined). This pure, unit-tested module
// (clipboard-ipc.test.js) validates every request comes from the trusted window's main
// frame at the exact entry document, enforces a 1,000,000-char hard limit both ways,
// accepts only strings, and never logs clipboard content — same posture as K8.
const { createClipboardIpcHandlers } = require('./clipboard-ipc');
// V5b2 Library/report read boundary: the renderer lists/reads only bounded, schema-valid Video Scout
// records/reports selected through MAIN-OWNED identities (opaque handles / pane IDs) — never a path or
// actionable run ID. PowerShell (video-scout-library.ps1) is the sole manifest validator and the only
// code that touches the filesystem; this pure, unit-tested module (library-ipc.test.js) owns the trust
// gate, the opaque-handle table, and the path-free projection (one exception: main's own fixed Video
// Scout folder, `rootPath`, only when that folder is missing). Same posture as K8 / the clipboard.
const { createLibraryIpc } = require('./library-ipc');
// V3b stored-report follow-up: one explicit user submission asks one bounded question about an
// already-persisted, main-validated report. followup-ipc.js owns the trust/cost boundary (sender
// gate, discriminated library-handle/pane-ID identity, PS-backed re-read, 200k context cap, global
// single-flight); followup-child.js owns the provider child (process.execPath + child-only
// ELECTRON_RUN_AS_NODE=1, allowlisted env, stdin-only content transport, bounded stdout/stderr,
// hard timeout). Both are pure, unit-tested modules; the key never leaves main except into the
// child's own environment. This path is NOT a PTY launch and lives entirely outside the fenced-role
// cwd gate below (which is byte-for-byte unchanged).
const { createFollowupIpc } = require('./followup-ipc');
const { createFollowupChildRunner } = require('./followup-child');
// The main-owned Dockview layout trust boundary. Saved layout state is a file on disk and therefore
// untrusted input, and dockview's own fromJSON does no validation, so this module owns the fixed
// userData path, the reparse/size/UTF-8 guards, and the strict allowlist validator. Requiring it has
// no effect in classic recovery mode: the IPC handlers below are not registered there, and the
// renderer cannot reach a layout operation the preload never exposed.
const { createLayoutStore } = require('./dockview-layout-store');
// Quick Links: a separate pure URL/config policy, fixed userData store, and trusted open-by-ID IPC.
// This boundary intentionally does not reuse or modify the legacy open-external handler below.
const { createQuickLinksPresets } = require('./quick-links-presets');
const { createCrewPresets } = require('./crew-presets');
const { createQuickLinksStore } = require('./quick-links-store');
const sessionMemoryMod = require('./session-memory');
// S76: the Composer's event log, read back at start-up into the restart-recovery card's data.
const { composerStartup } = require('./composer/startup');
const { createComposerLogIpc } = require('./composer/log-ipc');
// Worker C item 6 (2): when this Mako started; the brain tab's node marks use only its records.
const MAKO_RUN_STARTED_AT = Date.now();
const { createVaultKnows, projectFromDefaultConfig: vaultProjectFromDefaultConfig } = require('./composer/vault-knows');
const { createTopics } = require('./composer/topics');
const { createKnowsIpc } = require('./composer/knows-ipc');
const { createDailyNotes, readUsageFile } = require('./composer/daily-notes');
const { createClaimSample } = require('./composer/claim-sample');
const { createBrainRight } = require('./brain-right');
const { createBrainMap } = require('./brain-map');
const { createBrainReady } = require('./brain-ready');
const { createMergeHistoryStore } = require('./merge-history');
let stopDailyNotes = null; // S84: set when the jobs' check starts (app.whenReady below)
const sessionResume = require('./session-resume');
const sessionHygiene = require('./session-hygiene');
const { createQuickLinksIpc } = require('./quick-links-ipc');
const { buildDefaultConfig: buildQuickLinksDefaultConfig, validateUrl: validateQuickLinkUrl } = require('./quick-links-policy');
// S06: the legacy open-external channel goes through the same URL policy (open-external-ipc.js).
const { createOpenExternalIpc } = require('./open-external-ipc');
const { createGeminiKeyIpc } = require('./gemini-key-ipc');
// S79: the safe phrase (Tier 3's approval): scrypt hash in safeStorage, its Settings box and window.
const safePhraseMod = require('./composer/safe-phrase');
const { createHelloVerifier } = require('./composer/windows-hello');
const { laneTokenCounter } = require('./composer/lane-tokens');
const { createLaneLauncher } = require('./composer/lane-launch');
const { createLanePtyStart } = require('./composer/lane-pty-start');
const { createLanePaneCalls } = require('./composer/lane-pane-calls');
const { createComposerPane, isOn: composerPaneIsOn } = require('./composer/composer-pane');
const { createPauseLink } = require('./composer/pause-link');
const { createComposerPaneHost } = require('./composer/composer-pane-host');
const { createReplyWatch } = require('./composer/composer-reply');
const { laneReceiptLaunch, withStopHook, withDenyRules, receiptFileFor, RECEIPTS_FOLDER } = require('./composer/lane-receipt');
const { brainFileFor } = require('./composer/receipt-hook');
const { workerDenyRules } = require('./composer/dispatch-policy');
const { createReceiptStore } = require('./composer/receipt-store');
const { createComposerApp } = require('./composer/composer-app');
const { createInjectionDetector } = require('./composer/llm-guard/detector');
const { createSecretMasker } = require('./composer/llm-guard/secrets');
const { createLlmGuard } = require('./composer/llm-guard/guard');
const { createSafePhraseIpc } = require('./safe-phrase-ipc');
// S95: the build mode switch (per-repository mode, its store and its two IPC channels).
const { createBuildModeStore } = require('./build-mode-store');
const { createBuildModeIpcHandlers } = require('./build-mode-ipc');
// S07: which copy this process is (stable or dev), decided once from argv (instance-profile.js).
const { resolveInstanceProfile, createDevPaneStatusController, DEV_REFUSAL } = require('./instance-profile');

// ---- Windows taskbar identity (branding) --------------------------------------------------------
// One stable, explicit AppUserModelID, so Windows attributes this process's windows to Mako rather
// than to the implicit identity of the shared, unpackaged electron.exe (whose atom icon is what the
// taskbar button showed). Windows requires a process-level ID to be set during startup, before any
// UI exists, so this runs at module evaluation: before app.whenReady(), createWindow() and every
// BrowserWindow. It changes the shell identity only; the `command-center` app name, and (for the
// stable copy) the userData directory and the admission ledger stored there, are untouched.
//
// S07: the dev copy (`--dev-instance`) takes its own ID, so Windows shows it as a separate taskbar
// button, and its own userData folder. Electron only honours a userData change made before the app
// is ready, and nothing above this line reads userData, so it is set here at module evaluation.
const instanceProfile = resolveInstanceProfile(process.argv);
const MAKO_APP_USER_MODEL_ID = instanceProfile.appUserModelId;
if (process.platform === 'win32') app.setAppUserModelId(MAKO_APP_USER_MODEL_ID);
if (instanceProfile.userDataDirName) {
  app.setPath('userData', path.join(app.getPath('appData'), instanceProfile.userDataDirName));
}

// ---- Layout engine selection (MAIN decides; the renderer can never change it) -------------------
// Blue's ADOPT verdict makes Dockview the PRODUCTION pane-layout engine, so `npm start` — no flag —
// gets Dockview. The former hand-built grid survives as a bounded EMERGENCY RECOVERY surface behind
// an explicit opt-out flag, not as a second production layout.
//
// The polarity is deliberately inverted from the prototype branch. There the flag turned Dockview
// ON and its absence was the safe default; here the flag turns Dockview OFF. That means the DEFAULT
// path is now the one that must be proven: `dockview-app-integration.test.js` proves it in a real
// Electron renderer running the real app, and `dockview-default-path.test.js` pins the code shape
// (including this polarity) that keeps it true.
//
// This is a main-process decision read once, at startup, from this process's own argv. It is not a
// setting, not an env var, and not anything the renderer can influence: a renderer query string, a
// hash, a saved setting, or an injected script cannot change main's argv.
const CLASSIC_LAYOUT_FLAG = '--classic-layout';
// The token forwarded into the renderer/preload process argv. It is a DIFFERENT string from the
// launch flag so that the renderer's copy can never be confused with (or used to re-derive) the
// main-process launch decision — the preload only ever reports what main already decided.
const CLASSIC_LAYOUT_RENDERER_ARG = '--cc-classic-layout';
const classicLayoutEnabled = process.argv.includes(CLASSIC_LAYOUT_FLAG);
// Dockview is the production engine: everything Dockview-related is gated on this, and it is true
// unless the operator explicitly asked for recovery mode.
const dockviewLayoutEnabled = !classicLayoutEnabled;
// PRODUCTION PANE STATUS needs no launch-time gate. The prototype had one because its renderer
// surface had to be ABSENT when disabled; the production bridge is exposed unconditionally in the
// trusted window, and "is it set up?" is answered at runtime by the four IPC invokes.
// TURN ADMISSION BUDGET: parsed ONCE, here, from this process's own startup environment — before the
// window exists and before any PTY is spawned. The renderer and the provider process are downstream of
// this line and cannot reach it: renderer script cannot alter this process's environment, and every
// admission key is stripped from each child PTY environment below (see ptyEnv in `pty-start`).
// Complete absence is ordinary mode. Any present-but-invalid admission configuration is a protective
// failure: eligible Claude-pane startup is visibly refused rather than silently becoming ordinary.
const admissionPlan = admissionConfig.parseAdmissionConfig(process.env);
const admissionEnabled = admissionPlan.enabled === true;
// The renderer's controlled-run surface is ABSENT, not inert, when no run is configured — the same
// posture as the Dockview and pane-status tokens above.
const ADMISSION_RENDERER_ARG = '--blue-helm-admission-budget';
// PRE-READY PLACEHOLDER — ALWAYS BUILT FROM A DISABLED PLAN, NEVER FROM `admissionPlan`.
//
// The live budget needs three things that DO NOT EXIST at module-evaluation time: Electron
// `userData` (available only after app readiness), the ledger store built on it, and the
// module-private admitted PTY writer. `createAdmissionBudget` enforces that dependency by THROWING
// when it is handed an enabled plan without storage and a writer.
//
// Passing `admissionPlan` here therefore crashed the main process at `require` time for exactly the
// configuration this control exists to serve — before `app.whenReady()`, before any uncaught-exception
// handler, and before a window could report it. A valid controlled run could never start. The bug was
// invisible to the suite because main.js was only ever READ AS TEXT, never evaluated; see
// admission-main-startup.test.js, which now evaluates this entry under all three configuration shapes.
//
// So the pre-ready object is built from a DISABLED plan unconditionally. It refuses every method with
// `admission-not-initialized`, which is safe in the strongest sense: before readiness there is no
// window, no PTY and no pane, so a refusing object cannot create an admission opportunity — it can
// only deny one. The live, store-backed budget replaces it EXACTLY ONCE inside app readiness below.
//
// `admissionPlan` itself is untouched and still governs the launch policy: absence stays ordinary and
// a malformed REQUEST still refuses eligible Claude startup, because `prepareAdmissionPaneLaunch`
// reads the plan directly and rejects an invalid one before it ever consults this object.
let admissionBudget = createAdmissionBudget({
  plan: admissionConfig.disabledPlan(ADMISSION_REASON.NOT_INITIALIZED),
});
let admissionIpc = null;

// ---- tunable defaults (marked ? — change to taste) --------------------------
const DEFAULT_PROJECTS_ROOT = 'D:\\Workspace';            // (?) where your git repos live
const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts'); // new-agent.ps1 etc. live one level up in this repo
// V5b2: the ONE main-owned Video Scout run root. The renderer never supplies or modifies it. Reused
// as feed-gemini.ps1's -OutDir (below), the Library listing root, and the report-resolution root, so
// the launch path and the read path can never point at different directories. This is exactly
// feed-gemini.ps1's own default OutDir — now passed explicitly so main is the single owner.
const VIDEO_SCOUT_RUN_ROOT = 'D:\\Gemini_Video_Review\\downloads';
const LIBRARY_SCRIPT = path.join(SCRIPTS_DIR, 'video-scout-library.ps1');
// Item 3e: writes a Claude Video Scout run into the same run root the Library lists.
const CLAUDE_VIDEO_SAVE_SCRIPT = path.join(SCRIPTS_DIR, 'save-claude-video-scout-run.ps1');
const LIBRARY_TIMEOUT_MS = 30000;              // fixed timeout: a hung enumeration/read is killed
const LIBRARY_MAX_BUFFER = 32 * 1024 * 1024;   // bounded stdout/stderr (a 4 MiB report + JSON overhead fits)

// Run the V5b2 library PowerShell boundary shell-free (execFile) and parse its JSON-only stdout.
// -RunRoot is the fixed main-owned root; -RunId (Read only) is a main-issued identity. The script
// reports application-level errors as JSON. Launch and transport errors reject the request.
function runLibraryAction({ action, runId }) {
  return new Promise((resolve, reject) => {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LIBRARY_SCRIPT,
      '-Action', action, '-RunRoot', VIDEO_SCOUT_RUN_ROOT];
    if (action === 'Read') args.push('-RunId', String(runId == null ? '' : runId));
    helpers.execFile(helpers.path('powershell'), args,
      { timeout: LIBRARY_TIMEOUT_MS, maxBuffer: LIBRARY_MAX_BUFFER, windowsHide: true, encoding: 'buffer' },
      (error, stdout) => {
        const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout || '');
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* reported below */ }
        if (error && !(error.code === 1 && !error.killed && parsed?.ok === false)) {
          return reject(new Error(`library: ${helperError(error)}`));
        }
        if (parsed && typeof parsed === 'object') return resolve(parsed);
        return reject(new Error('library: no JSON on stdout'));
      });
  });
}
const AGENT_CMD = { claude: 'claude', codex: 'codex', gemini: 'gemini' }; // CLI launched per agent

// Blue Helm roles: launch `claude --agent <role>` with optional per-task overrides.
// Everything is validated against allowlists before it is spliced into a shell command,
// so the renderer can never inject arbitrary text through the IPC channel.
const VALID_ROLES = new Set(['builder', 'reviewer', 'codebase-scout', 'web-scout', 'operator', 'source-scout', 'page-reader']);
// Roles whose PTY cwd must resolve inside the ensure-output-dir sandbox before spawning.
// Matches the roles that carry a PreToolUse path-fence hook.
const FENCED_ROLES = new Set(['web-scout', 'operator', 'source-scout', 'page-reader']);
const VALID_MODELS = new Set(['sonnet', 'opus', 'haiku', 'fable']);
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

let webScoutFenceLog;
function webScoutFenceLogPrefix() {
  try {
    webScoutFenceLog ??= openFenceRefusalLog(app.getPath('temp'), (line) => sendMainLog(line, 'error'));
    return webScoutFenceLog.commandPrefix;
  } catch {
    sendMainLog('Web Scout fence: could not start refusal diagnostics [fence-log-setup-failed]', 'error');
    return '';
  }
}

// S96: CONNECTED APPS OFF for every Claude Code a pane starts (app/connector-launch.js). Returns the
// definition the command and the environment read: the role's own (its `--agents` text), with ONE
// `--settings` that merges the role's fence hook, the safe-phrase deny rules and the off switches,
// and `appsOff: true`. A launch that starts no Claude Code (a shell, Codex, Gemini, the Gemini Video
// Scout) gets its definition back unchanged ({ ok: true } when it has none). A failure refuses.
function appsOffDefinition(launch, definition) {
  const claude = launch.videoScout !== true && (launch.kind === LAUNCH_KIND.ROLE
    || (launch.kind === LAUNCH_KIND.CLI && launch.cli === 'claude'));
  if (!claude) return definition || { ok: true };
  try {
    const off = connectorLaunch.appsOffLaunch({
      settings: definition && definition.settings ? definition.settings : undefined,
      denyRules: safePhraseMod.PHRASE_DENY_RULES,
    });
    const settingsArg = encodeRoleArg(off.settings);
    if (settingsArg.length + ((definition && definition.roleArg) || '').length > 24000) return { ok: false, reason: 'apps-off-settings-too-long' };
    return { ...(definition || { ok: true, roleArg: null }), settingsArg, appsOff: true, appsOffFlags: off.flags.slice() };
  } catch (error) {
    tlog(`pty-start: apps-off settings refused (${boundedDetail((error && error.message) || 'no message')})`);
    return { ok: false, reason: 'apps-off-settings-refused' };
  }
}
// Resolve a launch spec to the command run inside the PTY. Three cases:
//   role set    -> `claude --agent <role> [--model x] [--effort y] [--permission-mode m]` (roles are a Claude feature)
//   cli only    -> bare CLI (claude/codex/gemini); `claude` may carry `--permission-mode m`
//   neither     -> undefined => plain PowerShell shell
function buildAgentCommand({ cli, agent, role, model, effort, initialPrompt }, launch, webFetch, sessionId, resume, definition, pageReaderConfig) {
  // `pageReaderConfig`: the MCP config page-reader-prepare wrote for this pane's sandbox alone (pty-start).
  // S08: `sessionId` is MAIN-MINTED (crypto.randomUUID in pty-start) and re-checked as a UUID before
  // it is spliced in, so only hex digits and hyphens can reach the -Command string. It goes last,
  // after any opening prompt, which leaves every earlier argument in place.
  // S09: `resume` (strictly true) resumes that session instead: the ID then comes from main's own
  // session-memory record (session-resume.js checkResume), never from the renderer, and the same UUID
  // check applies. checkResume refuses an opening prompt with a resume, so none precedes it.
  const sessionArg = sessionMemoryMod.isSessionId(sessionId)
    ? (resume === true ? ' --resume ' : ' --session-id ') + sessionId : '';
  // FENCE COMPLETION: identity comes from the MAIN-OWNED classification when one is supplied, so the
  // command, the fence decision and the environment tier read one result rather than each
  // re-deriving from renderer fields. The admission verdict does NOT read it: prepareAdmissionPaneLaunch
  // still derives eligibility from the raw opts through isEligibleClaudePane, and the two derivations
  // agree by test (pty-launch-classify.test.js), not by construction. `launch.role` is already
  // validated against VALID_ROLES by the classifier; the `role` fallback preserves the pre-existing
  // behaviour for the pure-unit call sites that pass no classification.
  const effectiveRole = (launch && launch.kind === 'role') ? launch.role : role;
  if (effectiveRole && VALID_ROLES.has(effectiveRole)) {
    // `--agent` is a Claude feature, so roles always launch on the Claude CLI regardless
    // of any cli hint (the Gemini video-scout path injects its brief differently — Phase C).
    // S79: every Claude pane denies reading or editing the safe-phrase hash file. The rules are
    // main-owned constants (safePhraseMod.PHRASE_DENY_RULES) in one `--disallowedTools` list per
    // launch: joined to a fenced role's list, to the authority level's, or, when neither applies,
    // given before `--agent` so the variadic list can't swallow a later opening prompt.
    const authority = authorityArgs(launch, safePhraseMod.PHRASE_DENY_RULES);
    const phraseDeny = (launch && launch.fenced === true) || authority ? '' : ' --disallowedTools ' + safePhraseMod.phraseDenyList();
    let cmd = AGENT_CMD.claude + phraseDeny + ' --agent ' + effectiveRole;
    // S15 PAGE READER. Its fixed opening line goes FIRST, before any option that takes several values
    // (`--disallowedTools`, `--mcp-config`, `--allowedTools`) and would swallow it. Every piece is a
    // main-owned constant or main-owned path from page-reader.js; no renderer field reaches it.
    const pageArgs = (launch && launch.fenced === true && launch.kind === 'role' && launch.role === pageReaderMod.ROLE)
      ? pageReaderMod.pageReaderCliArgs(pageReaderConfig) : null;
    if (pageArgs) cmd += pageArgs.prompt;
    // P4 DIRECT ENFORCEMENT. Inspecting the role declaration proves what the file SAYS; these
    // arguments change what the launched CLI can DO. Bare-name denials remove the tools from model
    // context and remain effective through the permission evaluation path. They are MAIN-ISSUED
    // constants — `CLI_DENIED_TOOLS` from role-fence-policy.js (FORBIDDEN_TOOLS and the other tools the
    // policy refuses by name, #270) — and no renderer field reaches them.
    // The declaration checks are retained alongside as drift/refusal evidence, not replaced by this.
    if (launch && launch.fenced === true) cmd += ' --disallowedTools ' + CLI_DENIED_TOOLS.concat(pageArgs ? pageArgs.deny : []).join(' ') + ' ' + safePhraseMod.phraseDenyList();
    // S15: the one pinned Playwright MCP server (`--strict-mcp-config` loads no other) and its two tools.
    if (pageArgs) cmd += pageArgs.options;
    // CONTROLLED WEBFETCH GRANT. `webFetch` comes only from controlledWebFetchLaunch(), computed in
    // pty-start from main-owned values AFTER the admission claim; its rule is non-null for the
    // admission-controlled fenced web-scout pane alone. Single quotes keep the parentheses literal
    // inside the powershell -Command string. The fence hook's origin gate is the narrower layer.
    if (launch && launch.fenced === true && webFetch && typeof webFetch.allowedToolsRule === 'string') {
      cmd += " --allowedTools '" + webFetch.allowedToolsRule + "'";
    }
    if (VALID_MODELS.has(model)) cmd += ' --model ' + model;
    if (VALID_EFFORTS.has(effort)) cmd += ' --effort ' + effort;
    // S10: the authority level's permission mode, a main-owned constant chosen in the classify step
    // (authority-level.js). Never set for a fenced role; permissionModeArg re-checks both. S31: with
    // the level's explicit tool lists first, because the env scrub forces the mode to default.
    cmd += authority;
    // #341: the builder guards its own splice. openingPromptArg applies pty-start's allowlist again
    // and throws on anything else, so no caller can put a quote, `$` or backtick into -Command.
    cmd += openingPromptArg(initialPrompt);
    // S96: apps off (appsOffDefinition): `--strict-mcp-config` unless the page reader's own pinned
    // config already carries it, and the one `--settings` with the off switches. A role launch without
    // them refuses (command-build-failed), never starts with apps on.
    cmd += appsOffArgs(launch, definition, pageArgs);
    if (definition && definition.roleArg) cmd += ' --agents $env:' + ROLE_ARG_ENV;
    if (definition && definition.settingsArg) cmd += ' --settings $env:' + ROLE_SETTINGS_ENV;
    const prefix = launch?.fenced === true && launch.role === 'web-scout' ? webScoutFenceLogPrefix() : '';
    return prefix + cmd + sessionArg;
  }
  // S10: a bare `claude` pane carries the authority level's permission mode too; S08's session ID goes last.
  // S79: with the safe-phrase rules in its one deny list (the authority level's, or its own).
  // S96: with apps off, and its one `--settings` (the off switches and the safe-phrase rules).
  if (launch && launch.kind === 'cli' && launch.cli === 'claude') {
    return AGENT_CMD.claude + (authorityArgs(launch, safePhraseMod.PHRASE_DENY_RULES) || ' --disallowedTools ' + safePhraseMod.phraseDenyList())
      + appsOffArgs(launch, definition, null) + ' --settings $env:' + ROLE_SETTINGS_ENV + sessionArg;
  }
  const bare = AGENT_CMD[launch ? launch.cli : (cli || agent)]; // undefined when unknown/falsy -> plain shell
  // #750 follow-up: a Codex pane starts with Codex's own connected apps off too, and without Codex's
  // shared background server, which refuses such a session (connector-launch.js).
  if (bare === AGENT_CMD.codex) return connectorLaunch.CODEX_PANE_COMMAND;
  return bare === AGENT_CMD.claude ? bare + ' --disallowedTools ' + safePhraseMod.phraseDenyList() + appsOffArgs(null) + sessionArg : bare;
}

// The flag part of apps off for one command. Throws when the launch has no apps-off definition, so
// the builder's caller refuses visibly. The page reader's own options already hold the strict flag.
function appsOffArgs(launch, definition, pageArgs) {
  if (!launch) return ' ' + connectorLaunch.STRICT_FLAG;
  if (!definition || definition.appsOff !== true || !Array.isArray(definition.appsOffFlags)
    || typeof definition.settingsArg !== 'string' || !definition.settingsArg) {
    throw new Error('apps-off settings missing for a Claude Code launch');
  }
  const flags = definition.appsOffFlags.filter((flag) => !(pageArgs && pageArgs.options.includes(' ' + flag)));
  return flags.map((flag) => ' ' + flag).join('');
}

// Video-scout: download a video and analyze it with Gemini (visual + spoken) via feed-gemini.ps1.
// The URL is user-pasted and untrusted. Two defenses: (1) validate hard here, and (2) the caller
// passes it to PowerShell as a discrete `-File` argument (never spliced into a `-Command` string),
// so no shell ever parses it — a crafted URL cannot break out of quoting regardless of this regex.
//
// Beyond "is it a URL", yt-dlp can be steered at internal targets (SSRF-shaped: file://, localhost,
// link-local 169.254 cloud-metadata) or at huge playlists. So we allow only known video hosts and
// reject anything private/local. Extend VIDEO_HOSTS (?) to taste, together with the launch dialog's
// copy in renderer/video-url-check.js and scripts/feed-gemini.ps1 $videoHosts (the SDK keeps the YouTube
// hosts; renderer/video-url-check.test.js fails if any copy differs); the download size/playlist
// caps live in feed-gemini.ps1 (--no-playlist / --max-filesize / duration match-filter).
const VIDEO_HOSTS = new Set([                 // (?) hosts the video-scout is allowed to fetch
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be',
  'vimeo.com', 'www.vimeo.com', 'player.vimeo.com',
  // X video posts (Blue, 2026-12-05: "Add it in 1.1"): yt-dlp download + Gemini CLI attach, like Vimeo.
  'x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com',
]);
function validateVideoUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) return null;
  // Cheap belt-and-suspenders: no quotes/$/backtick even though we no longer shell-splice it.
  if (!/^https?:\/\/[^\s"\\$\x00-\x1f\x60\x7f]+$/.test(url)) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;  // reject file:, etc.
  if (u.username || u.password || u.port || u.href.length > 2048) return null;
  const host = u.hostname.toLowerCase();
  // Reject obvious internal targets (localhost / private + link-local IPs / GCP metadata).
  if (/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|::1|metadata\.google\.internal)/.test(host)) return null;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
  if (!VIDEO_HOSTS.has(host)) return null;     // allowlist: only known video platforms
  return u.href;
}

// ---- tiny settings store (userData/settings.json) ---------------------------
const SETTING_KEYS = new Set([
  'projectsRoot', 'selectedRepo', 'theme', 'ttsVoice', 'ttsSpeed', 'authority',
  'uiLayout', 'uiTab', 'uiQuietSince', 'uiPausedSince', 'uiSharkFrameRate', 'uiSharkView', 'agentGroupsOpen',
  'railFavourites', 'uiSharkGlow', 'uiSharkLook',
]);
// S73: which collapsed groups of the agent list are open (app/renderer/agent-list.js GROUP_ORDER).
const AGENT_LIST_GROUPS = ['automatic', 'other', 'finished'];
function validAgentGroupsOpen(v) {
  return Array.isArray(v) && v.length <= AGENT_LIST_GROUPS.length
    && v.every((g) => AGENT_LIST_GROUPS.includes(g)) && new Set(v).size === v.length;
}
// S73 (D-100): the rail's favourite repos in Blue's order: repo paths, each once, at most 64 of at
// most 1024 characters (the same shape as validFavourites in app/renderer/emblem-rail.js).
function validRailFavourites(v) {
  return Array.isArray(v) && v.length <= 64
    && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 1024)
    && new Set(v).size === v.length;
}
// The shark's inner glow: its centre and edge colours and its strength, 0 to 200 percent of Dusk's
// (the same shape as validSharkGlow in app/renderer/shell-nav.js). Checked when it is saved, not
// when settings.json is read: like the shark's other look keys, a bad hand edit there falls back
// to Dusk's glow in the renderer with a Logs line, and never stops the rest of Mako reading the file.
function validSharkGlow(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 3
    && typeof v.hot === 'string' && /^#[0-9a-f]{6}$/.test(v.hot)
    && typeof v.deep === 'string' && /^#[0-9a-f]{6}$/.test(v.deep)
    && Number.isInteger(v.strength) && v.strength >= 0 && v.strength <= 200;
}
// S81: the shark's look, one of the colour family's ids (app/renderer/shell-nav.js SHARK_LOOKS; a
// test keeps the two lists the same). Checked when it is saved, like uiSharkGlow; a bad hand edit
// falls back to Dusk in the renderer.
const SHARK_LOOK_IDS = ['dusk', 'duskneb', 'orion', 'carina', 'helix', 'veil', 'pillars', 'rosette'];
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const defaultSettings = () => ({ projectsRoot: DEFAULT_PROJECTS_ROOT, selectedRepo: '' });
function settingsError(message) {
  sendMainLog(message);
  return new Error(message);
}
// settings.json is read and written whole through app/settings-file.js (a save writes a temporary
// file, flushes it and renames it over the old one, so a crash mid-save can't leave a torn file).
function readSettings(file) {
  return settingsFile.readSettingsFile(file, { fs, validShape: validSettingsShape, err: settingsError });
}
function writeSettings(file, settings, existed) {
  settingsFile.writeSettingsFile(file, settings, existed, { fs, err: settingsError, log: (line) => tlog(line, 'error') });
}
// One shape check for what is read and what is written, so a save can never produce a file that
// the next read refuses.
function validSettingsShape(settings) {
  return !!settings && typeof settings === 'object' && !Array.isArray(settings)
    && typeof settings.projectsRoot === 'string' && !!settings.projectsRoot
    && (settings.selectedRepo === undefined || typeof settings.selectedRepo === 'string')
    && (settings.agentGroupsOpen === undefined || validAgentGroupsOpen(settings.agentGroupsOpen))
    && (settings.railFavourites === undefined || validRailFavourites(settings.railFavourites))
    && (settings.vaultDir === undefined || typeof settings.vaultDir === 'string');
}
function loadSettings() { return readSettings(settingsPath()) ?? defaultSettings(); }

// ---- encrypted secrets store (userData/secure.json) -------------------------
// Values are encrypted with the OS credential store (DPAPI on Windows) via Electron's
// safeStorage API — the file contains ciphertext only, never plaintext. The decrypted
// key lives in main-process memory and is injected only into the specific PTY that needs
// it; it never crosses the IPC boundary back to the renderer.
const securePath = () => path.join(app.getPath('userData'), 'secure.json');
function loadSecure() {
  const file = securePath();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
  const store = JSON.parse(text);
  if (!store || typeof store !== 'object' || Array.isArray(store)) {
    throw new TypeError('secure.json must contain a JSON object');
  }
  return store;
}

function saveSecure(s) {
  const file = securePath();
  const text = JSON.stringify(s);
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  // The original remains in place until the staged file has been written, flushed and closed.
  try {
    try { fs.writeFileSync(fd, text, { encoding: 'utf8', flush: true }); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (err) {
    try { fs.rmSync(temp, { force: true }); }
    catch (cleanupError) {
      tlog(`[secure] could not remove the temporary secure.json file [${secureStoreReason(cleanupError)}]`, 'error');
    }
    throw err;
  }
}

// Startup credential notices run before the window exists, so sendMainLog would drop them. They are
// logged at once and queued here; createWindow sends them on main-error once the page has loaded.
const credentialNotices = [];
function noteCredential(line) { tlog(line); credentialNotices.push(line); }
function flushCredentialNotices(send) {
  while (credentialNotices.length) send(credentialNotices.shift());
}
// A bounded reason for an unreadable store: a short error code or a fixed phrase, never the error's
// own message (a JSON parse message quotes the file's text).
function secureStoreReason(err) {
  if (err && typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(err.code)) return err.code;
  if (err && err.name === 'SyntaxError') return 'not valid JSON';
  if (err && err.name === 'TypeError') return 'not a JSON object';
  return 'unknown error';
}

let geminiKey = null; // decrypted GEMINI_API_KEY; null = not configured
// S06: decrypted ABlueAgent GitHub token (checklist step 14); null = not configured. Same store and
// rules as the Gemini key: ciphertext on disk, plaintext only in main memory and agent pane envs.
let agentGitToken = null;
// Why a stored token was refused at start-up ('invalid-shape' | 'unreadable'), or null.
// The credential notice queue delivers the recovery message to Logs once the window loads.
let agentGitTokenLoadIssue = null;
function loadAgentGitToken(s) {
  if (!s.agentGitTokenEnc) return;
  try {
    const t = safeStorage.decryptString(Buffer.from(s.agentGitTokenEnc, 'base64'));
    agentGitToken = isAgentToken(t) ? t : null;
    if (agentGitToken === null) {
      agentGitTokenLoadIssue = 'invalid-shape';
      noteCredential('[agent-git] stored ABlueAgent token refused: invalid shape; save it again in Mako');
    }
  } catch {
    agentGitTokenLoadIssue = 'unreadable';
    noteCredential('[agent-git] stored ABlueAgent token unreadable; save it again in Mako');
  }
}

function loadGeminiKey(s) {
  if (!s.geminiKeyEnc) return;
  try { geminiKey = safeStorage.decryptString(Buffer.from(s.geminiKeyEnc, 'base64')); }
  catch { noteCredential('[gemini] stored Gemini key could not be decrypted'); }
}

function loadStoredCredentials() {
  if (!safeStorage.isEncryptionAvailable()) return;
  let store;
  try { store = loadSecure(); }
  catch (err) {
    const reason = secureStoreReason(err);
    noteCredential(`[secure] could not read secure.json (${reason}); stored credentials were not loaded`);
    dialog.showErrorBox('Credential store unavailable',
      `Mako could not read secure.json (${reason}) in ${path.dirname(securePath())}. ` +
      'Stored credentials were not loaded, and saving or clearing a credential is refused until the store is readable. ' +
      'If the file is locked, close the program holding it and restart Mako. To start over, close Mako, ' +
      'rename secure.json (for example to secure.json.bad), restart Mako and enter the Gemini key and the ABlueAgent token again.');
    return;
  }
  loadGeminiKey(store);
  loadAgentGitToken(store);
}

let win = null;
// Inert until a validated pane-status view is published after app readiness.
const paneStatusNotifications = createPaneStatusNotifications({
  Notification, platform: process.platform, getWindow: () => win,
  log: (line) => tlog(line),
  // S19: quiet hours (S66's switch, saved as uiQuietSince) hold the toast; the badge still shows.
  // The same reading as the renderer's (quiet-hours.js), so main never holds toasts the UI shows as on.
  isQuiet: () => isQuietSince(loadSettings().uiQuietSince),
});
// S19: the taskbar badge (a red overlay dot while any pane needs you). Quiet hours never hold it.
const needsYouTaskbar = createNeedsYouTaskbar({
  platform: process.platform, getWindow: () => win, nativeImage, log: (line) => tlog(line),
});
// S80 part 2c (d): a Composer worker's question shows the same toast and badge (V7); it reads no question.
const workerQuestionAlert = createWorkerQuestionAlert({
  notifications: paneStatusNotifications, taskbar: needsYouTaskbar, log: (line) => tlog(line, 'error'),
});
// Canonical trusted entry document — the ONE definition shared by win.loadFile(), the
// navigation lockdown, and the media-permission policy, so the three trust anchors can
// never drift apart (independently reconstructed path/origin strings are how they would).
const ENTRY_PATH = path.join(__dirname, 'renderer', 'index.html');
const ENTRY_URL = pathToFileURL(ENTRY_PATH).toString();
const launcherGate = createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win });
const ptys = new Map(); // terminal id -> pty process (in-app terminals)
const pendingPaneIds = new Set();
const startedPaneIds = new Set(); // Includes exited PTYs whose panes can still open a report.
let nextPaneId = 0;
let ptyRendererUnavailable = false;
const MAX_PENDING_PANES = 128;
const pendingPaneKills = new Set(); // closed panes whose process-tree cleanup has yet to finish
// The only production PTY write primitive. Its admitted closure holds a module-private capability;
// generic IPC can never manufacture that capability from renderer-controlled data.
const admissionPtyBoundary = createAdmissionPtyBoundary({
  getPty: (paneId) => ptys.get(paneId),
  onAdmittedWrite: touchPaneSession,
  isDirectInputBlocked: (paneId) => admissionBudget.isDirectInputBlocked(paneId),
  onDirectRefusal: (paneId) => {
    if (admissionIpc) admissionIpc.refuseDirectWrite(paneId);
  },
});
// PRODUCTION pane-status controller handle. Assigned once the window exists; until then it is this
// inert stand-in, so every call site below is safe without a null check or a flag test. `enrollPane`
// returning { ok:false } simply means a pane carries no status environment — never an error, and
// never a reason not to spawn the pane.
let paneStatus = {
  enrollPane: () => ({ ok: false, reason: 'not-ready' }),
  releasePane: () => false,
  notePaneExit: () => false,
  shutdown: () => false,
};

// The pane-status installation's id (app/pane-status-install-id.js): a new one only when the file is
// missing or invalid; any other read error leaves the file alone and pane status stays off this run.
// It runs before the window exists, so an error line goes through noteCredential's queue to Logs.
const paneStatusInstallId = require('./pane-status-install-id');
function resolvePaneStatusId(userDataPath) {
  return paneStatusInstallId.resolveInstallId({
    fs, path, userDataPath,
    pattern: paneStatusDoc.INSTALL_ID_PATTERN,
    randomHex: () => crypto.randomBytes(16).toString('hex'),
    log: (line, kind) => (kind === 'error' ? noteCredential(line) : tlog(line, kind)),
  });
}
// V5b1: pane id -> main-issued video-scout run ID. Deliberately SEPARATE from `ptys`: it must
// SURVIVE the PTY's exit (so the finished pane can still open its report in V5b2) and is removed only
// when the pane is explicitly closed (pty-kill) or the window shuts down (window-all-closed).
const videoScoutRunIds = createRunIdRegistry();
// Mutex for ~/.claude.json read-modify-write. Concurrent sandbox launches are Blue Helm's
// normal mode; without serialization each call reads a stale snapshot and the last writer
// wins, silently dropping earlier trust entries. A Promise chain is the idiomatic Node.js
// mutex: each holder resolves the chain on exit (even on error), so it never deadlocks.
let claudeJsonLock = Promise.resolve();

// Keep a single recoverable error (e.g. a ConPTY hiccup in a worker thread) from killing the
// whole app with a fatal dialog. Log it, and surface it in the renderer's Logs tab if we can.
process.on('uncaughtException', (err) => {
  console.error('[main] uncaught exception:', err);
  if (win && !win.isDestroyed()) win.webContents.send('main-error', String((err && err.message) || err));
});

const claudeScout = createClaudeVideoScoutIpc({
  trustedSenderGate: createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win }),
  validateVideoUrl, baseEnv: process.env, killTree: processTree.killTree,
  verifyPolicy: () => roleDefinitionResolver.assertNoManagedScope(),
  saveRun: createClaudeVideoRunSaver({
    execFile: helpers.execFile, powershellPath: () => helpers.path('powershell'),
    scriptPath: CLAUDE_VIDEO_SAVE_SCRIPT, runRoot: VIDEO_SCOUT_RUN_ROOT,
  }),
  newRunId: () => generateRunId(),
  log: (reason) => {
    const contents = win && !win.isDestroyed() ? win.webContents : null;
    if (contents && !contents.isDestroyed()) contents.send('main-error', reason);
    else console.error(reason);
  },
});

// The window's page process died: Mako asks, in a native dialog, whether to restart (window-crash.js).
const windowCrash = createWindowCrash({
  showMessageBox: (options) => dialog.showMessageBox(win, options),
  showErrorBox: (title, text) => dialog.showErrorBox(title, text),
  windowOpen: () => !!win && !win.isDestroyed(),
  // The Composer pane is not in `ptys` (composerPaneHost below), and a quit stops it too.
  running: () => ({ panes: ptys.size, composer: composerPaneHost.pids().length > 0 }),
  relaunch: () => app.relaunch(),
  quit: () => app.quit(),
  log: (line) => tlog(line, 'error'),
});
app.on('before-quit', () => { windowCrash.quitting(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#0b0f14',
    title: 'Mako',
    icon: path.join(__dirname, 'assets', 'mako.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      // Forwards MAIN's already-made layout decision into the preload's process.argv.
      // additionalArguments is set at window construction by the main process, so renderer script
      // cannot add, remove, or forge it. Empty array = production Dockview; the token is present
      // ONLY when the operator launched recovery mode.
      //
      // PRODUCTION PANE STATUS adds NO token here. Its bridge is exposed unconditionally in the
      // trusted window, because whether pane status is SET UP is a runtime question its four invokes
      // answer honestly, rather than a question about whether an object exists.
      //
      // The TURN ADMISSION BUDGET adds a THIRD independent token, present only when a controlled run
      // is configured. It carries no run id, no allowance and no pane id — only the fact that a
      // controlled-run surface should exist, so the preload can expose the submit/state pair. Every
      // number still comes from main, over IPC, at read time.
      additionalArguments: [
        ...(classicLayoutEnabled ? [CLASSIC_LAYOUT_RENDERER_ARG] : []),
        ...(admissionEnabled ? [ADMISSION_RENDERER_ARG] : []),
      ],
    },
  });
  // A reload or a renderer crash leaves the main-process PTYs alive (#331). Only the departing
  // page's unused pane reservations are dropped; main's pane-ID sequence keeps counting.
  win.webContents.on('render-process-gone', (_event, details) => {
    ptyRendererUnavailable = true;
    pendingPaneIds.clear();
    const scoutStopped = claudeScout.shutdown(); // a promise only when a run was going
    windowCrash.gone(details, scoutStopped);
  });
  win.webContents.on('destroyed', () => { claudeScout.shutdown(); });
  // Issue #906: a minimize on Windows leaves the page's document.hidden false, so the page can't
  // tell it is out of sight. Main tells it on every minimize, restore, hide and show, and after each
  // load, as one boolean (window-away: minimized or not visible), and the shark stops drawing.
  // Measured on Blue's Windows laptop, 2026-12-24, in a real Electron window: restoring after a
  // minimize from full screen (F11) sends enter-full-screen and focus but no restore, and from
  // maximized it sends restore and maximize. So main also sends on the full-screen, maximize and
  // focus events, or the shark would stay frozen after F11.
  const WINDOW_AWAY_EVENTS = ['minimize', 'restore', 'hide', 'show', 'enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize', 'focus'];
  const sendWindowAway = () => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('window-away', win.isMinimized() || !win.isVisible());
  };
  for (const ev of WINDOW_AWAY_EVENTS) win.on(ev, sendWindowAway);
  win.webContents.on('did-finish-load', sendWindowAway);
  // S96: real input in Mako's own window (delivered by the operating system, never by a page
  // script) is the only thing that lets the apps pane open or its choice change (app/apps-pane.js).
  win.webContents.on('input-event', (_event, input) => { appsPaneController().noteInput(input); });
  // A main-document reload replaces the renderer. A scout run left going could send its estimate
  // or audio request to a page that no longer shows its pane, so cancel it.
  win.webContents.on('did-start-navigation', (details, url, isInPlace, isMainFrame) => {
    const mainFrame = details?.isMainFrame ?? isMainFrame;
    const sameDocument = details?.isSameDocument ?? isInPlace;
    if (mainFrame && !sameDocument) {
      claudeScout.shutdown();
      if ((details?.url ?? url) === ENTRY_URL) {
        ptyRendererUnavailable = true;
        pendingPaneIds.clear();
      }
    }
  });
  win.webContents.on('did-navigate', (_event, url) => {
    if (url === ENTRY_URL) ptyRendererUnavailable = false;
  });
  // Startup credential notices (loadStoredCredentials) wait for the page, then go to the Logs tab.
  win.webContents.once('did-finish-load', () => flushCredentialNotices((line) => {
    if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
  }));
  win.loadFile(ENTRY_PATH);

  // --- Navigation lockdown (AUDIT #3 / electronegativity LIMIT_NAVIGATION HIGH) -----------------
  // The renderer holds the preload bridge (window.cc), so a stray anchor, an injected navigation, a
  // middle-click, or a window.open must never repoint this window or spawn an uncontrolled child
  // window. Deny new windows (forwarding http(s) to the OS browser), and allow navigation ONLY back
  // to our own entry document (the module-level ENTRY_URL). Pure decisions live in nav-guard.js.
  // This is the app's only BrowserWindow.
  // Surface every denial through the same main-error -> renderer channel the launcher %-path refusal
  // uses (refuse-visibly rule): a blocked navigation/popup must never be a silent no-op. refusalLine
  // strips control chars + truncates the (attacker-influenced) URL so this can't become a log sink.
  const sendRefusal = (line) => { if (win && !win.isDestroyed()) win.webContents.send('main-error', line); };
  // Issue #163: the handlers come from nav-guard.js createNavGuards. A link reaches the OS browser
  // only as the decision's externalUrl (the Quick Links URL policy, then http(s) only, normalized:
  // the same rule as open-external), and a failed OS open is reported, never dropped.
  const navGuards = createNavGuards({
    entryUrl: ENTRY_URL,
    openExternal: (url) => shell.openExternal(url),
    send: sendRefusal,
  });
  win.webContents.setWindowOpenHandler(navGuards.onWindowOpen);
  win.webContents.on('will-navigate', navGuards.onNavigate('will-navigate'));
  win.webContents.on('will-redirect', navGuards.onNavigate('will-redirect'));
}

app.whenReady().then(() => {
  loadStoredCredentials(); // decrypt stored credentials before any PTY can launch
  // The profile lock comes first: a second Mako on the same profile must not clear the connected
  // apps' files of the Mako already running (queue item 9). Only the holder clears them.
  sessionMemoryLease = sessionMemoryMod.acquireProfileLease(app.getPath('userData'));
  // S96: nothing is remembered as on: files a crashed run left for an apps pane are removed.
  // Start-up runs before the window exists, so the line is queued for main-error (noteCredential).
  if (appsProfileHeld()) { const cleared = appsPaneController().clearLive(); if (!cleared.ok) noteCredential(`apps pane: ${cleared.error}`); }
  else noteCredential(`apps pane: ${appsProfileBusy()} The connected apps' files were left as they are.`);
  // S84: the morning brief and evening summary check (start-up, then every minute).
  stopDailyNotes = dailyNotes.start();
  // S79: the safe phrase reads its hash and checks it against the digest on record. A problem is
  // named in the log and refuses Tier 3; it never stops Mako.
  try { safePhrase = createAppSafePhrase(); }
  catch (err) {
    safePhraseOpenError = secureStoreReason(err);
    noteCredential(`[safe-phrase] the safe phrase could not be opened (${safePhraseOpenError}); Tier 3 is refused`);
  }
  // S08: a record still open now was never closed (a crash or a forced kill): close it as `unknown`.
  // Only the profile's session memory owner can recover records left open by an interrupted run.
  sessionMemoryCall(() => sessionMemory().closeOpen(sessionMemoryMod.STOP_REASON.UNKNOWN));
  // S46: finished sessions archive themselves.
  sessionMemoryCall(() => sessionMemory().archiveFinished());
  // S76: read the Composer's event log back (only the profile's lease holder writes it) and keep the
  // "this was running when Mako stopped" card's data. Problems go to the error log; none stops Mako.
  composerRecovery = composerStartup({
    userDataDir: app.getPath('userData'),
    leaseOk: sessionMemoryLease?.ok === true,
    leaseReason: sessionMemoryLease?.reason,
    fencedRoles: FENCED_ROLES,
    // Start-up runs before the window exists: noteCredential logs the line at once and queues it,
    // and createWindow sends the queue on main-error once the page has loaded.
    report: (line) => { console.error(line); noteCredential(line); },
  });
  // K8 media-permission hardening: grant ONLY a microphone-only request ('media' with
  // mediaTypes exactly ['audio']) coming from this window's main frame at the exact
  // entry document with the trusted file: origin — the in-app Whisper dictation path.
  // Camera, mixed audio/video, foreign documents, subframes, and every other permission
  // class are denied fail-closed with a bounded visible refusal. Handlers are installed
  // before the window exists, so the policy late-binds it via getTrustedWindow.
  // (console.error keeps refusals visible even before the renderer's Logs listener is
  // attached — the earliest automatic Chromium media checks fire during page load.)
  const mediaPermission = createMediaPermissionHandlers({
    entryUrl: ENTRY_URL,
    getTrustedWindow: () => win,
    logRefusal: (line) => {
      console.error(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    },
  });
  session.defaultSession.setPermissionRequestHandler(mediaPermission.handlePermissionRequest);
  session.defaultSession.setPermissionCheckHandler(mediaPermission.handlePermissionCheck);

  // V1a clipboard boundary: bind the same trust anchors K8 uses (canonical ENTRY_URL +
  // the late-bound trusted window) and register the two bounded IPC handlers. Refusals
  // are visible (console + Logs channel) and carry a reason constant only — never
  // clipboard content.
  const clipboardIpc = createClipboardIpcHandlers({
    entryUrl: ENTRY_URL,
    clipboard,
    getTrustedWindow: () => win,
    logRefusal: (line) => {
      console.error(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    },
  });
  ipcMain.handle('clipboard-read', (e) => clipboardIpc.handleClipboardRead(e));
  ipcMain.handle('clipboard-write', (e, payload) => clipboardIpc.handleClipboardWrite(e, payload));

  // Quick Links privileged operations all pass the canonical trusted sender/frame/document gate
  // inside quick-links-ipc.js. The renderer may request OS dispatch only by a stored opaque ID.
  // Blue approved both exact production seed destinations on 2026-08-16. The builder did not infer
  // either address: these are the two values supplied at the explicit URL checkpoint.
  const quickLinksDefaults = buildQuickLinksDefaultConfig({
    starboardUrl: 'https://jlautomationsystems.com/',
    outlookUrl: 'https://outlook.office365.com/',
  });
  if (!quickLinksDefaults.ok) throw new Error('quick-links: approved defaults failed closed policy');
  const quickLinksStore = createQuickLinksStore({
    userDataDir: app.getPath('userData'),
    defaultConfig: quickLinksDefaults.config,
  });
  const quickLinksIpc = createQuickLinksIpc({
    entryUrl: ENTRY_URL,
    getTrustedWindow: () => win,
    store: quickLinksStore,
    presets: createQuickLinksPresets({
      settingsDir: path.join(app.getPath('appData'), 'command-center'),
      appData: app.getPath('appData'),
    }),
    openExternal: (url) => shell.openExternal(url),
    log: (line) => {
      const refused = line.includes(' result=refused');
      (refused ? console.error : console.log)(line);
      if (refused && win && !win.isDestroyed()) win.webContents.send('main-error', line);
    },
  });
  ipcMain.handle('quick-links-list', (e) => quickLinksIpc.handleList(e));
  ipcMain.handle('quick-links-save', (e, text) => quickLinksIpc.handleSave(e, text));
  ipcMain.handle('quick-links-open', (e, id) => quickLinksIpc.handleOpen(e, id));
  ipcMain.handle('quick-links-presets-list', (e) => quickLinksIpc.handleListPresets(e));
  ipcMain.handle('quick-links-preset-open', (e, id) => quickLinksIpc.handleOpenPreset(e, id));

  // PRODUCTION PANE STATUS — docs/OSS-PROCUREMENT-pane-status.md,
  // "BLUE SUBSYSTEM VERDICT: BUILD FRESH". Advisory, pane-ID-bound Claude Code lifecycle status.
  //
  // NOTHING HAPPENS HERE WITHOUT A PRIOR EXPLICIT SETUP. `start()` reconciles the APP-OWNED
  // descriptor — it never writes Claude settings — and only opens the transport when it finds a
  // verified installation that a human installed from the Terminals toolbar. On a machine that never
  // ran setup this listens on nothing, mints nothing, and leaves every PTY environment untouched.
  //
  // TWO CHILD-PROCESS DEPENDENCIES, BOTH INJECTED HERE AND NOWHERE ELSE (§ 15):
  //   A. resolveVersion            — explicit setup, installed-startup discovery, ordered re-probe.
  //   B. resolveProcessStartTime   — natively-confirmed clearStaleLock only.
  // Neither is reachable from a provider event, the heartbeat, freshness, rendering, enrollment, or
  // revocation. That is asserted by pane-status-isolation.test.js, not merely intended here.
  const paneStatusPublishers = createPublishers(() => win);
  const paneStatusUserData = app.getPath('userData');
  // The REAL Claude settings location. Tests never reach this line: every suite injects a temp path.
  const paneStatusSettingsDir = path.join(app.getPath('home'), '.claude');
  const paneStatusSettingsPath = path.join(paneStatusSettingsDir, 'settings.json');

  // S07: the dev copy never installs, removes or changes Claude Code hooks, so it gets the inert
  // controller (instance-profile.js): no listener, no Claude settings write, no lock clearing.
  // An id file that couldn't be read gives the inert controller too (pane-status-install-id.js).
  const paneStatusId = instanceProfile.claudeHooks ? resolvePaneStatusId(paneStatusUserData) : null;
  paneStatus = !instanceProfile.claudeHooks ? createDevPaneStatusController()
    : paneStatusId.source === 'temporary' ? paneStatusInstallId.createIdUnreadableController()
    : createPaneStatusController({
    userDataPath: paneStatusUserData,
    settingsDir: paneStatusSettingsDir,
    settingsPath: paneStatusSettingsPath,
    installId: paneStatusId.id,
    cmdExe: paneStatusShim.resolveCmdExe(process.env),
    reporterPath: path.join(__dirname, 'pane-status', 'pane-status-reporter.js'),
    currentRuntimePath: process.execPath,
    net: nodeNet,
    crypto,
    randomToken: () => crypto.randomBytes(32).toString('hex'),
    // Dependency A. Probe the provider inside a system PowerShell with the pane's flags and
    // profile. The command resolved inside that profile determines the advisory badge.
    resolveVersion: () => paneStatusVersionMod.createClaudeVersionResolver({
      execFile: helpers.execFile,
      resolvePowerShell: () => helpers.path('powershell'),
      env: process.env,
      commandName: AGENT_CMD.claude,
      log: tlog,
    }).discover(),
    // Dependency B. PID plus process start time distinguishes a recycled PID from the lock owner.
    // An unsuccessful probe is reported as unknown so lock recovery refuses.
    resolveProcessStartTime: (pid) => new Promise((resolve) => {
      const failed = (reason) => {
        reportIpcRefusal('pane-status liveness', reason);
        resolve({ ok: false });
      };
      try {
        helpers.execFile(
          helpers.path('powershell'),
          ['-NoProfile', '-NonInteractive', '-Command',
            `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; ` +
            'if ($p) { "RUNNING " + [int64]($p.StartTime.ToUniversalTime() - [datetime]"1970-01-01").TotalMilliseconds } else { "GONE" }'],
          { windowsHide: true, timeout: 15000 },
          (err, stdout) => {
            if (err) return failed(helperError(err));
            const out = String(stdout || '').trim();
            if (out === 'GONE') return resolve({ ok: true, running: false });
            const m = /^RUNNING\s+(\d+)$/.exec(out);
            if (!m) return failed('unrecognized-output');
            resolve({ ok: true, running: true, startTimeMs: Number(m[1]) });
          },
        );
      } catch (error) { failed(helperError(error)); }
    }),
    publishView: (view) => {
      const delivered = paneStatusPublishers.publishView(view);
      paneStatusNotifications.observe(view);
      needsYouTaskbar.observe(view);
      // S80 part 2, step 4c: a Composer lane pane's new state goes to the dispatch core
      // (composer/lane-pane-calls.js stateChange; composerApp ignores it until it is built and logs
      // any failure itself). Every other pane answers null here.
      const laneChange = lanePaneCalls.stateChange(view);
      if (laneChange) composerApp.onPaneState(laneChange.paneId, laneChange.state);
      return delivered; // Keep renderer-delivery accounting independent of OS toast delivery.
    },
    publishSetupState: paneStatusPublishers.publishSetupState,
    log: tlog,
  });

  // The four zero-argument invokes. Each runs the canonical trusted-sender gate BEFORE any filesystem
  // access, lock inspection, or child process — the same gate clipboard, library and the launchers use.
  registerPaneStatusIpc({
    ipcMain,
    trustedSenderGate: createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win }),
    controller: paneStatus,
    clearStaleLockRefusal: instanceProfile.claudeHooks ? null : DEV_REFUSAL,
    // NATIVE main-process confirmation. A renderer-drawn dialog is content the renderer controls;
    // deleting another process's lock file is the one action here that reaches outside this app, so it
    // gets a real human at a real OS dialog.
    confirmNatively: async () => {
      const { dialog } = require('electron');
      const res = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Cancel', 'Clear the lock'],
        defaultId: 0,
        cancelId: 0,
        title: 'Clear stale pane-status lock',
        message: 'Clear the pane-status settings lock?',
        detail: 'Only do this if no other Mako window is setting up or removing pane status. '
          + 'Mako will still refuse unless it can prove the process that created the lock is gone.',
      });
      return res.response === 1;
    },
    log: (line) => tlog(line),
  });

  paneStatus.start().then((res) => {
    if (!instanceProfile.claudeHooks) {
      tlog('[pane-status] dev instance: Claude Code hooks are left to the stable copy; panes show no status.');
      return;
    }
    if (res && res.setupState === 'disabled') {
      // Status off is the out-of-the-box state, so it is a notice, not an error, but it is never
      // silent: without it a grey tank and "unknown" badges look like a fault (Blue's step 55 on H1).
      // A fixed line: reconcile's detail (such as descriptor-missing) would read as an error here.
      tlog(`[pane-status] Claude status is off: panes and the aquarium show "Status off". Turn it on with Set up beside "Claude status: off" in the control room's Terminals toolbar, then open fresh panes.`);
      return;
    }
    if (res && res.setupState && res.setupState !== 'ready') {
      // A non-ready installed state is a VISIBLE outcome, not a silent one. The detail is a bounded
      // constant: no path, no environment value, no command output, no token.
      const msg = `[pane-status] setup state: ${res.setupState}${res.detail ? ` (${res.detail})` : ''} — panes show "unknown".`;
      console.error(msg);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', msg);
    }
  }).catch(() => {
    // start() is built never to reject, but the handler above can still throw — e.g. webContents.send
    // racing window teardown. Without this that becomes an unhandled rejection: a silent failure, and
    // this repo requires the opposite. Fixed constant, deliberately not the caught error's own text.
    const msg = '[pane-status] startup reconciliation handler failed — panes stay "unknown".';
    console.error(msg);
    if (win && !win.isDestroyed()) win.webContents.send('main-error', msg);
  });

  // V5b2 Library/report read boundary — same trust anchors (canonical ENTRY_URL + the late-bound
  // trusted window). List/Read run the PowerShell library boundary shell-free; Open Report resolves a
  // Video Scout pane through V5b1's internal pane->runId registry (the renderer sends only the pane
  // ID). Refusals are visible (console + Logs) and carry a reason constant only — never a path or
  // manifest/report content.
  const libraryIpc = createLibraryIpc({
    entryUrl: ENTRY_URL,
    getTrustedWindow: () => win,
    runLibraryAction,
    runRoot: VIDEO_SCOUT_RUN_ROOT,
    getRunIdForPane: (paneId) => videoScoutRunIds.get(paneId),
    logRefusal: (line) => {
      console.error(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    },
  });
  ipcMain.handle('library-list', (e, generation) => libraryIpc.handleList(e, generation));
  ipcMain.on('library-accept-list', (e, generation) => {
    e.returnValue = libraryIpc.handleAcceptList(e, generation);
  });
  ipcMain.handle('library-read', (e, handle) => libraryIpc.handleRead(e, handle));
  ipcMain.handle('library-open-report', (e, paneId) => libraryIpc.handleOpenReport(e, paneId));

  ipcMain.handle('claude-video-scout-run', (e, req) => claudeScout.run(e, req));
  ipcMain.handle('claude-video-scout-transcript', (e, req) => claudeScout.transcript(e, req));
  ipcMain.handle('claude-video-scout-confirm', (e, req) => claudeScout.confirm(e, req));
  ipcMain.on('claude-video-scout-cancel', (e, id) => claudeScout.cancel(e, id));
  let waitingForClaudeScout = false;
  app.on('before-quit', (e) => {
    const pending = claudeScout.shutdown();
    if (!pending) return;
    e.preventDefault();
    if (!waitingForClaudeScout) {
      waitingForClaudeScout = true;
      pending.finally(() => {
        waitingForClaudeScout = false;
        app.quit();
      });
    }
  });

  // V3b stored-report follow-up boundary — same trust anchors, same identity routes (CURRENT
  // library handle via libraryIpc.resolveHandle — lifetime unchanged — or pane ID via the V5b1
  // registry), report re-read through the same PowerShell Read authority, and the bounded
  // text-only Gemini child. Logs carry bounded metadata/constants only.
  const followupChild = createFollowupChildRunner({
    scriptPath: path.join(SCRIPTS_DIR, 'gemini-followup.js'),
    getKey: () => geminiKey,             // decrypted in main memory (safeStorage); child env only
  });
  const followupIpc = createFollowupIpc({
    entryUrl: ENTRY_URL,
    getTrustedWindow: () => win,
    resolveLibraryHandle: (handle) => libraryIpc.resolveHandle(handle),
    getRunIdForPane: (paneId) => videoScoutRunIds.get(paneId),
    readReport: (runId) => runLibraryAction({ action: 'Read', runId }),
    runFollowupChild: (payload) => followupChild.run(payload),
    hasGeminiKey: () => geminiKey !== null,
    logUsage: (line) => {
      console.log(line);
      sendMainLog(line, 'routine');
    },
    logRefusal: (line) => {
      console.error(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    },
  });
  ipcMain.handle('library-followup', (e, req) => followupIpc.handleAsk(e, req));

  // ---- Turn admission budget boundary ----------------------------------------------------------
  // Registered ONLY when a controlled run is configured. With no run, these two channels do not exist
  // at all, so an invoke from anywhere rejects with "no handler registered" — the same strongest-form
  // absence the Dockview block below uses. Nothing about the ordinary application changes.
  //
  // Trust anchors are the canonical ones (ENTRY_URL + the late-bound trusted window), so this surface
  // is no weaker than the existing privileged boundaries. The renderer supplies no path, no run id, no
  // allowance and no terminator: it supplies a pane id and one bounded prompt, and main owns the rest.
  if (admissionEnabled) {
    const admissionGate = createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win });
    const admissionStore = createAdmissionLedgerStore({
      userDataDir: app.getPath('userData'),
      log: (line) => { tlog(line); sendMainLog(line, 'error'); },
    });
    admissionBudget = createAdmissionBudget({
      plan: admissionPlan,
      storage: admissionStore,
      now: () => Date.now(),
      // The admitted closure carries a module-private capability into the ONE final PTY-write
      // chokepoint. No renderer/IPC field can manufacture it. A missing pane rejects and the budget
      // reports `write-failed-after-admission` without refunding the durable admission.
      writer: admissionPtyBoundary.writeAdmitted,
      isPaneRunning: (paneId) => ptys.has(paneId),
      log: (line) => { tlog(line); sendMainLog(line, 'routine'); },
    });
    const init = admissionBudget.initialize();
    if (!init.ok) {
      // Fail closed and stay closed. A ledger that could not be read or created leaves the budget in
      // its refusing state; the run does not proceed on an assumed allowance.
      const line = `[admission] run NOT started: ${init.reason}. No prompt can be admitted; resolve this before any live run.`;
      tlog(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    }
    admissionIpc = createAdmissionIpc({
      budget: admissionBudget,
      assessSender: (e) => admissionGate.assess(e),
      logRefusal: (line) => { tlog(`[admission] ${line}`); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
      now: () => Date.now(),
    });
    admissionIpc.register(ipcMain);
    tlog(`[admission] controlled run active — direct terminal input will be blocked for the bound pane; only ${ADMISSION_CHANNEL_SUBMIT} may send a prompt`);
  }

  // ---- Dockview layout boundary --------------------------------------------------------------
  // Registered ONLY when Dockview is the active layout engine — i.e. always, EXCEPT in classic
  // recovery mode. Under `--classic-layout` these three channels do not exist at all, so an invoke
  // from anywhere rejects with "no handler registered": recovery mode cannot read, write, or delete
  // layout state even if renderer code tried, which is the strongest available form of the work
  // order's "classic must not register layout IPC".
  //
  // Trust anchors are the same ones the clipboard / library / follow-up boundaries use (canonical
  // ENTRY_URL + the late-bound trusted window), so this surface is no weaker than the existing ones.
  // The renderer supplies NO path, ever: the store derives one fixed file from Electron userData.
  // Refusals carry a bounded reason constant only — never layout contents.
  if (dockviewLayoutEnabled) {
    const dockviewGate = createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win });
    const dockviewStore = createLayoutStore({ userDataDir: app.getPath('userData') });
    const refuseDockview = (channel, reason) => {
      const line = `[dockview-layout] ${channel} REFUSED: ${reason}`;
      console.error(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
      return { ok: false, reason };
    };

    ipcMain.handle('dockview-layout-save', (e, layout) => {
      const gate = dockviewGate.assess(e);
      if (!gate.ok) return refuseDockview('dockview-layout-save', gate.reason);
      // The store validates BEFORE writing, so an invalid layout is never persisted.
      const result = dockviewStore.save(layout);
      if (!result.ok) return refuseDockview('dockview-layout-save', result.reason);
      return { ok: true, savedAt: result.savedAt };
    });

    ipcMain.handle('dockview-layout-load', (e) => {
      const gate = dockviewGate.assess(e);
      if (!gate.ok) return refuseDockview('dockview-layout-load', gate.reason);
      // Validated after reading and before returning over IPC. An invalid file is left on disk
      // untouched for diagnosis; the renderer gets a bounded reason code and changes nothing.
      const result = dockviewStore.load();
      if (!result.ok) return refuseDockview('dockview-layout-load', result.reason);
      // The WHOLE envelope crosses, not just its layout. Phase C validates again in the renderer
      // immediately before `fromJSON`, using the same shared policy, and validating the envelope
      // there checks the schema version, package identity and timestamp too — which unwrapping here
      // would silently discard.
      return { ok: true, envelope: result.envelope };
    });

    ipcMain.handle('dockview-layout-reset', (e) => {
      const gate = dockviewGate.assess(e);
      if (!gate.ok) return refuseDockview('dockview-layout-reset', gate.reason);
      // Clear Saved Arrangement. Deletes ONLY this store's own file; touches no live pane and no
      // other file. `existed` lets the renderer distinguish "deleted it" from the equally
      // successful "there was nothing to delete".
      const result = dockviewStore.reset();
      if (!result.ok) return refuseDockview('dockview-layout-reset', result.reason);
      return { ok: true, existed: result.existed === true };
    });

    console.log('[dockview-layout] layout IPC registered (production layout engine: dockview 7.0.4).');
  } else {
    // Recovery mode is a deliberate, visible operator choice, never a silent fallback. Saying so in
    // main's log means a support transcript shows which layout engine actually ran.
    console.log('[classic-layout] CLASSIC RECOVERY MODE — Dockview disabled, layout IPC NOT registered.');
  }

  createWindow();
  // S80 part 2c (a): the Composer pane starts with Mako when its setting is on (composerPane below).
  composerPane.start();
  // A crashed Claude Video Scout run's temp folder: swept once, after the first page loads (Logs).
  win.webContents.once('did-finish-load', () => {
    claudeVideoLeftovers.sweepClaudeVideoLeftovers({ inUse: claudeVideoScoutMod.activeRunDirs })
      .then((result) => { for (const { line, kind } of claudeVideoLeftovers.leftoverLogLines(result)) tlog(line, kind); })
      .catch((err) => tlog(`[claude-video-scout] the leftover folder sweep failed (${(err && err.code) || 'unexpected error'})`, 'error'));
  });
});
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
// TURN ADMISSION BUDGET — SHUTDOWN CLOSURE. node-pty's onExit is asynchronous, so a quit that kills the
// PTYs and exits synchronously never reaches it and the controlled run stayed OPEN with its remainder
// (controlled live run -c). Close it here, synchronously, before ptys.clear()/app.quit()/teardown can
// bypass it: kill the controlled pane, then ALWAYS note its exit (finally), even if kill() threw.
// notePaneExit persists synchronously, voids the unused remainder and keeps consumed admissions; a
// persistence failure goes through the budget's visible fail-closed path. Idempotent: once closed, the
// pane is no longer controlled, so a second call (before-quit, then window-all-closed) does nothing.
function closeControlledRunOnShutdown() {
  if (!(admissionEnabled && admissionBudget.enabled)) return;
  for (const [id, p] of ptys) {
    if (!admissionBudget.isControlledPane(id)) continue;
    try { p.kill(); } catch { refusePty('pty-kill', 'terminal-kill-failed'); } finally {
      admissionBudget.notePaneExit(id);
      if (admissionIpc) admissionIpc.forgetPane(id);
    }
  }
}
// S06: on quit, kill every pane's process tree synchronously, once, BEFORE any pty.kill() below:
// taskkill /T walks the tree through the live shell, and an asynchronous kill would never finish.
let paneTreesKilledOnShutdown = false;
function killPaneTreesOnShutdown() {
  if (paneTreesKilledOnShutdown) return;
  paneTreesKilledOnShutdown = true;
  // S80 part 2c (a): the Composer pane is not in `ptys` (composerPaneHost below), so it is added here.
  processTree.killTreesSync([...ptys.values(), ...pendingPaneKills].map((p) => p.pid).concat(composerPaneHost.pids()));
  for (const p of pendingPaneKills) finishPendingPaneKill(p);
  // S08: after the kill, so recording can never block it. The panes' exits arrive later, through the
  // event loop, so the open records still read `mako-closed` rather than `exited`.
  sessionMemoryCall(() => sessionMemory().closeOpen(sessionMemoryMod.STOP_REASON.MAKO_CLOSED));
  paneSessions.clear();
}
// A quit started by app.quit() (e.g. the default menu's Exit) never emits window-all-closed.
// Listeners run in registration order, so the tree kill runs before the controlled-run closure.
app.on('before-quit', () => { killPaneTreesOnShutdown(); });
// S96: nothing is remembered as on. An apps pane's list, guard copy and folder go with Mako.
app.on('before-quit', () => {
  if (!appsProfileHeld()) return; // another Mako holds the profile: its apps' files are its own
  const cleared = appsPaneController().clearLive();
  if (!cleared.ok) tlog(`apps pane: ${cleared.error}`, 'error');
});
app.on('before-quit', () => { closeControlledRunOnShutdown(); });
app.on('will-quit', () => {
  paneStatusNotifications.dispose();
  needsYouTaskbar.dispose();
  if (stopDailyNotes) stopDailyNotes(); // S84
  if (sessionMemoryLease?.ok) {
    sessionMemoryLease.release();
    sessionMemoryLease = null;
  }
  webScoutFenceLog?.close();
});
app.on('window-all-closed', () => {
  paneStatusNotifications.dispose();
  killPaneTreesOnShutdown();
  closeControlledRunOnShutdown();
  for (const p of ptys.values()) { try { p.kill(); } catch { refusePty('pty-kill', 'terminal-kill-failed'); } }
  ptys.clear();
  pendingPaneIds.clear();
  startedPaneIds.clear();
  videoScoutRunIds.clear(); // window shutdown: the run-ID mapping is process-lifetime only
  // PANE STATUS teardown (finding 6). Clears the heartbeat, stops the named pipe, revokes every
  // token. Idempotent, and it initiates no process control of its own — the pane kills above are the
  // launcher's, not pane status's.
  try { paneStatus.shutdown(); } catch (e) { tlog('[pane-status] shutdown failed: ' + ((e && e.message) || e)); }
  if (process.platform !== 'darwin') app.quit();
});

// ---- helpers ----------------------------------------------------------------
function helperError(error) {
  if (Number.isInteger(error?.code)) return `exit-${error.code}`;
  const code = String(error?.code ?? 'unknown-error');
  return /^[a-z0-9-]{1,48}$/i.test(code) ? code : 'unknown-error';
}

// The helper's own words for a failure (Git's "fatal: ...", a script's throw), as one bounded line
// with control characters removed, so a refusal says why and cannot forge a second log line.
const HELPER_DETAIL_MAX = 300;
function cleanLogLine(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
// Text cut to HELPER_DETAIL_MAX ends in "…" when it was cut, so a long folder doesn't read as whole.
function boundedLogText(value) {
  const text = cleanLogLine(value);
  return text.length > HELPER_DETAIL_MAX ? `${sliceWhole(text, HELPER_DETAIL_MAX - 1)}…` : text;
}
function cleanHelperText(error) {
  return cleanLogLine(error?.stderrExcerpt);
}
function helperDetail(error) {
  const text = cleanHelperText(error);
  return text ? `: ${sliceWhole(text, HELPER_DETAIL_MAX)}` : '';
}

// remove-agent.ps1 exits 3 when the worktree holds work that removal would lose; its stderr is
// then one plain-words reason (the counts of files and commits), shown without the exit code.
// Any other failure keeps the usual code-plus-detail form.
const REMOVE_AGENT_WORK_AT_RISK_EXIT = 3;
const REMOVE_AGENT_REASON_MAX = 400;   // the reason ends with the worktree path, which can be long
// A remove by id (issue #405) can give steps to finish by hand, each naming a long path: room for
// them, so the alert and Logs keep the folder, the prune and the links (PR #764 review run 7).
const REMOVE_RECORDED_REASON_MAX = 1200;
function removeAgentRefusalReason(error) {
  if (error?.code === REMOVE_AGENT_WORK_AT_RISK_EXIT) {
    // A Git warning printed before the reason is skipped.
    const text = cleanHelperText(error);
    const at = text.indexOf('Not removed: ');
    if (at >= 0) return sliceWhole(text.slice(at), REMOVE_AGENT_REASON_MAX);
  }
  return helperError(error) + helperDetail(error);
}

function runHelper(name, args, options) {
  return new Promise((resolve, reject) => {
    helpers.execFile(helpers.path(name), args, options, (error, stdout, stderr) => {
      if (error) {
        if (typeof stderr === 'string') error.stderrExcerpt = stderr.slice(0, 2000);
        reject(error);
      } else resolve(stdout);
    });
  });
}

async function git(args, cwd) {
  return (await runHelper('git', args, { cwd, windowsHide: true })).trim();
}
// Launch a detached external process (Windows Terminal, VS Code) and don't block. shell:false is
// EXPLICIT and load-bearing (P12): callers resolve a real executable (Code.exe / wt.exe) and pass the
// directory as a discrete argv element, so no shell — cmd.exe or sh — ever parses the path. An `error`
// event (e.g. the executable could not be spawned / ENOENT) is surfaced to the caller's onError so a
// missing VS Code or Windows Terminal becomes a visible refusal instead of an unhandled rejection.
function launch(cmd, args, onError) {
  let child;
  try {
    child = helpers.spawn(cmd, args, { detached: true, shell: false, windowsHide: false });
  } catch (e) {
    if (typeof onError === 'function') onError(e);
    return;
  }
  child.on('error', (err) => { if (typeof onError === 'function') onError(err); });
  child.unref();
}

// ---- launch-pipeline timing diagnostics (remove once root cause confirmed) --
let _t0 = null;
// S31 item 5: a routine line goes on `main-info` (shown as "[main]"), a refusal or failure on
// `main-error` ("[main error]"); main-log-level.js decides, and defaults to error.
function sendMainLog(line, kind) {
  if (win && !win.isDestroyed()) win.webContents.send(channelFor(line, kind), line);
}

function tlog(msg, kind = 'routine') {
  if (_t0 === null) _t0 = Date.now();
  const elapsed = Date.now() - _t0;
  const line = `[TIMING +${elapsed}ms] ${msg}`;
  console.log(line);
  sendMainLog(line, kind);
}
// Call at the start of each createAgent attempt to reset the clock.
function tlogReset() { _t0 = Date.now(); tlog('--- new createAgent sequence ---'); }

// Turn a git remote into a browsable https URL.
function remoteToHttps(remote) {
  if (!remote) return '';
  return remote
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/\.git$/, '')
    .trim();
}

// ---- IPC: repos & settings --------------------------------------------------
function reportIpcRefusal(channel, reason) {
  const message = `${channel} refused: ${reason}`;
  tlog(message);
  if (win && !win.isDestroyed()) win.webContents.send('main-error', message);
  return message;
}

function ipcSenderRefusal(channel, event) {
  const sender = launcherGate.assess(event);
  return sender.ok ? null : reportIpcRefusal(channel, sender.reason);
}

// These invokes have different success shapes. A refused sender receives a rejected invoke.
function handleTrustedIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    const refusal = ipcSenderRefusal(channel, event);
    if (refusal) throw new Error(refusal);
    return handler(...args);
  });
}

handleTrustedIpc('get-settings', async () => loadSettings());
// S47 piece 1: the launch-crew presets Blue saves in crew-presets.json beside settings.json
// (docs/CREW-PRESETS.md). Read-only: main only reads and checks the file; each pane of a crew is
// launched through new-agent and pty-start like a hand-made one, so it gets all their checks.
let crewPresets = null;
handleTrustedIpc('crew-presets-list', () => {
  if (!crewPresets) crewPresets = createCrewPresets({ settingsDir: app.getPath('userData') });
  return crewPresets.list();
});
// Build identity for the Terminals bar and window title (build-info.js): this checkout's version,
// branch and commit, read once on first request. Non-sensitive by construction.
let buildInfoPromise = null;
handleTrustedIpc('build-info', () => {
  if (!buildInfoPromise) {
    buildInfoPromise = readBuildInfo({
      version: require('./package.json').version,
      instanceTag: instanceProfile.buildLabelTag,
      runGit: (args) => git(args, __dirname).catch((error) => {
        reportIpcRefusal('build-info', helperError(error));
        throw error;
      }),
    });
  }
  return buildInfoPromise;
});
handleTrustedIpc('save-settings', async (partial) => {
  if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
    throw new Error(reportIpcRefusal('save-settings', 'invalid-settings-patch'));
  }
  const unknownKey = Object.keys(partial).find((key) => !SETTING_KEYS.has(key));
  if (unknownKey !== undefined) {
    const name = JSON.stringify(unknownKey.slice(0, 80)).replace(/[^\x20-\x7e]/g,
      (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    const suffix = unknownKey.length > 80 ? ' (truncated)' : '';
    throw new Error(reportIpcRefusal('save-settings', `unknown-setting ${name}${suffix}`));
  }
  if (Object.hasOwn(partial, 'uiSharkGlow') && !validSharkGlow(partial.uiSharkGlow)) {
    throw new Error(reportIpcRefusal('save-settings', 'invalid-setting-value'));
  }
  if (Object.hasOwn(partial, 'uiSharkLook') && !SHARK_LOOK_IDS.includes(partial.uiSharkLook)) {
    throw new Error(reportIpcRefusal('save-settings', 'invalid-setting-value'));
  }
  const file = settingsPath();
  const current = readSettings(file);
  const before = current ?? defaultSettings();
  const settings = { ...before, ...partial };
  if (!validSettingsShape(settings)) throw new Error(reportIpcRefusal('save-settings', 'invalid-setting-value'));
  // A concurrent first save must not replace a file that appeared after our missing-file check.
  writeSettings(file, settings, !!current);
  // S19: quiet hours just ended, so show the toasts they held (each only if its pane still waits).
  if (Object.hasOwn(partial, 'uiQuietSince') && !isQuietSince(partial.uiQuietSince) && isQuietSince(before.uiQuietSince)) {
    paneStatusNotifications.releaseHeld();
  }
  return settings;
});

// ---- IPC: Gemini key management (safeStorage) --------------------------------
// The renderer can check whether a key is stored and save a new value, but the
// plaintext never travels back across the IPC boundary — it stays in main memory.
handleTrustedIpc('tlog-reset', () => { tlogReset(); });

// Issue #161: trusted sender first (the same gate as the ABlueAgent token channels), then the
// store; every refusal shows on the main-error channel (gemini-key-ipc.js).
const geminiKeyIpc = createGeminiKeyIpc({
  assessSender: (e) => launcherGate.assess(e),
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
  encryptString: (plain) => safeStorage.encryptString(plain),
  loadSecure,
  saveSecure,
  getKey: () => geminiKey,
  setKey: (k) => { geminiKey = k; },
  logRefusal: (line) => tlog(line, 'error'),
});
// ---- S79: the safe phrase ------------------------------------------------------------------------
// Tier 3 waits for it (composer/safe-phrase.js). The hash file sits in userData under its own name,
// which every Claude pane's deny list names (safePhraseMod.PHRASE_DENY_RULES, buildAgentCommand);
// the digest of what Mako last wrote is kept in secure.json, so a file changed outside Mako is
// noticed and warned about. Created after app ready (safeStorage and userData need it).
let safePhrase = null;
let safePhraseOpenError = null; // why it could not be opened at start-up (a bounded reason), or null
// The safe phrase's lines go to Logs. Its first check runs at start-up, before the window exists,
// when sendMainLog would drop them (a hash file changed while Mako was closed is found then):
// noteCredential logs such a line at once and queues it for main-error once the page has loaded.
function safePhraseLine(line) {
  if (win && !win.isDestroyed()) tlog(line, safePhraseKind(line));
  else noteCredential(line);
}
function safePhraseFile() { return path.join(app.getPath('userData'), safePhraseMod.PHRASE_FILE_NAME); }
function createAppSafePhrase() {
  return safePhraseMod.createSafePhrase({
    store: {
      read: () => {
        try { return fs.readFileSync(safePhraseFile(), 'utf8'); }
        catch (err) { if (err?.code === 'ENOENT') return null; throw err; }
      },
      // Written as secure.json is: a staged file, flushed, then renamed over the old one.
      write: (text) => {
        const file = safePhraseFile();
        const temp = `${file}.${crypto.randomUUID()}.tmp`;
        const fd = fs.openSync(temp, 'wx', 0o600);
        try {
          try { fs.writeFileSync(fd, text, { encoding: 'utf8', flush: true }); }
          finally { fs.closeSync(fd); }
          fs.renameSync(temp, file);
        } catch (err) {
          try { fs.rmSync(temp, { force: true }); } catch { tlog('[safe-phrase] could not remove a temporary file', 'error'); }
          throw err;
        }
      },
    },
    marker: {
      get: () => { const v = loadSecure().safePhraseDigest; return typeof v === 'string' ? v : null; },
      set: (digest) => { const s = loadSecure(); s.safePhraseDigest = digest; saveSecure(s); },
    },
    encryption: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (buf) => safeStorage.decryptString(buf),
    },
    verifyHello: createHelloVerifier({ spawn: helpers.spawn, exe: () => helpers.path('powershell'), platform: process.platform, env: process.env }),
    now: () => Date.now(),
    log: safePhraseLine,
    warn: safePhraseLine,
  });
}
// S80 wires the dispatch core and adapters with safePhraseMod.dispatchHooks(safePhrase) (Tier 3's
// gate, a start's and a restart's approval), and its write path to the Composer pane calls
// safePhrase.checkOutgoingText() on every talk-box message (refused: phrase_in_talk_box).
// A safe phrase that could not be opened at start-up is named as that, never as "still starting".
function getSafePhrase() {
  if (!safePhrase && safePhraseOpenError) {
    throw Object.assign(new Error('the safe phrase could not be opened'), { code: 'SAFE_PHRASE_NOT_OPENED', reason: safePhraseOpenError });
  }
  return safePhrase;
}
const safePhraseIpc = createSafePhraseIpc({
  assessSender: (e) => launcherGate.assess(e),
  getSafePhrase,
  logRefusal: (line) => tlog(line, 'error'),
  briefWaits: (scope) => composerApp.briefWaits(scope),
});
ipcMain.handle('safe-phrase-status', (e) => safePhraseIpc.handleStatus(e));
ipcMain.handle('safe-phrase-set', (e, phrase, confirm) => safePhraseIpc.handleSet(e, phrase, confirm));
ipcMain.handle('safe-phrase-reset', (e, phrase, confirm) => safePhraseIpc.handleReset(e, phrase, confirm));
ipcMain.handle('safe-phrase-approve', (e, scope, phrase) => safePhraseIpc.handleApprove(e, scope, phrase));

// ---- S95: the build mode switch -----------------------------------------------------------------
// Each repository's mode (off, steady, full tilt) lives in userData/build-modes.json, its own file so
// a damaged one never blocks settings.json (build-mode-store.js). The store opens on first use,
// after app ready. The top bar reads and sets it through two trusted-window channels
// (build-mode-ipc.js); a repository must be on the rail (a git folder under projectsRoot).
// S80 builds the dispatch core with buildMode: (repo) => getBuildModeStore().effective(repo), so
// every lane start checks the mode in force (composer/dispatch-server.js).
let buildModeStore = null;
function getBuildModeStore() {
  if (!buildModeStore) {
    buildModeStore = createBuildModeStore({
      file: path.join(app.getPath('userData'), 'build-modes.json'),
    });
  }
  return buildModeStore;
}
function railRepoNames() {
  const root = loadSettings().projectsRoot;
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter(d => d.isDirectory() && fs.existsSync(path.join(root, d.name, '.git')))
      .map(d => d.name);
  } catch (error) {
    tlog(`[build-mode] the projects folder could not be read (${helperError(error)}: ${boundedLogText(root)}), so no repository is on the rail`, 'error');
    throw error;
  }
}
const buildModeIpc = createBuildModeIpcHandlers({
  store: { effective: (repo) => getBuildModeStore().effective(repo), set: (repo, req) => getBuildModeStore().set(repo, req) },
  repos: railRepoNames,
  entryUrl: ENTRY_URL,
  getTrustedWindow: () => win,
  log: (line) => tlog(line, line.startsWith('[build-mode] refused') ? 'error' : 'routine'),
});
ipcMain.handle('build-mode-get', (e, repo) => buildModeIpc.handleGet(e, repo));
ipcMain.handle('build-mode-set', (e, payload) => buildModeIpc.handleSet(e, payload));

ipcMain.handle('get-gemini-key-status', (e) => geminiKeyIpc.handleStatus(e));
ipcMain.handle('set-gemini-key', (e, key) => geminiKeyIpc.handleSet(e, key));
ipcMain.handle('clear-gemini-key', (e) => geminiKeyIpc.handleClear(e));

handleTrustedIpc('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// Immediate sub-folders of `root` that are real repositories: their `.git` is a FOLDER. A linked
// worktree (an agent's `<repo>-<task>` sibling) has a `.git` FILE, so it is not listed as a repo and
// leaves the repo rail (S73) without being moved; it still shows as a worktree of its repository.
// A gitfile repository (a submodule checkout, or one made with --separate-git-dir) also has a `.git`
// FILE and is excluded the same way. A folder with no `.git` is simply not a repo; any other stat
// error (EACCES, EPERM, ...) skips the folder and says so once in Logs.
// Throws when `root` can't be read; callers decide what an unreadable root means.
const repoStatSkipsSaid = new Set();
function listRealRepos(root) {
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => {
      if (!d.isDirectory()) return false;
      try { return fs.statSync(path.join(root, d.name, '.git')).isDirectory(); }
      catch (error) {
        const code = (error && error.code) || 'error';
        if (code !== 'ENOENT') {
          const key = `${path.join(root, d.name)}|${code}`;
          if (!repoStatSkipsSaid.has(key)) {
            repoStatSkipsSaid.add(key);
            tlog(`list-repos: skipped folder ${d.name} (its .git could not be read: ${code})`, 'error');
          }
        }
        return false;
      }
    })
    .map((d) => path.join(root, d.name));
}

// List immediate sub-folders of projectsRoot that are git repos.
handleTrustedIpc('list-repos', async () => {
  const s = loadSettings();
  let repos = [];
  let listError = null;
  try {
    repos = listRealRepos(s.projectsRoot);
  } catch (error) {
    // Issue #520: the list stays empty so the window still opens, but the reason reaches Logs
    // (a missing folder, no permission, a disconnected drive), never a silent empty dropdown.
    // Issue #568: the folder and an uncoded error's own words go in as one bounded line each, so a
    // folder name cannot forge a second log line, and the window is told why the list is empty.
    const code = helperError(error);
    const root = boundedLogText(s.projectsRoot);
    const said = code === 'unknown-error' ? boundedLogText(error?.message ?? error) : '';
    listError = code === 'ENOENT' ? 'missing' : 'unreadable';
    reportIpcRefusal('list-repos', code === 'ENOENT'
      ? `the projects folder does not exist (${root}); choose it with the folder button, so no repos are listed`
      : `the projects folder could not be read (${code}${said ? ` "${said}"` : ''}: ${root}), so no repos are listed`);
  }
  return listError
    ? { root: s.projectsRoot, repos, selectedRepo: s.selectedRepo, error: listError }
    : { root: s.projectsRoot, repos, selectedRepo: s.selectedRepo };
});

// S73: a renderer-supplied repo is used only if it is one of the real repositories list-repos shows.
// Returns { ok: true, repo } with that repo's path as main listed it, or { ok: false, code, error }:
// settings unreadable, the projects folder unreadable (with the error code), or not a repository in
// the projects folder; each is a different problem for Blue to fix, so each says which.
const NOT_A_KNOWN_REPO = 'the repository is not one of the repositories in your projects folder.';
function knownRepo(repo) {
  if (typeof repo !== 'string' || !repo || repo.includes('\0') || !path.isAbsolute(repo)) {
    return { ok: false, code: 'unknown-repo', error: NOT_A_KNOWN_REPO };
  }
  let settings;
  try { settings = loadSettings(); }
  catch (e) { return { ok: false, code: 'settings-unreadable', error: `settings could not be read (${(e && e.message) || 'error'})` }; }
  let repos;
  try { repos = listRealRepos(settings.projectsRoot); }
  catch (e) { return { ok: false, code: 'projects-folder-unreadable', error: `the projects folder could not be read (${(e && e.code) || 'error'}).` }; }
  const found = repos.find((r) => sameResumeFolder(r, repo));
  return found ? { ok: true, repo: found } : { ok: false, code: 'unknown-repo', error: NOT_A_KNOWN_REPO };
}

// S73 agent records (app/agent-records.js), joined to `git worktree list` by folder. A store that
// refuses (malformed or unreadable file, kept as it is) is said once per reason in Logs, and the list
// works without names or stored badges.
let agentRecordStore = null;
function agentRecords() {
  if (!agentRecordStore) agentRecordStore = agentRecordsMod.createAgentRecordStore({ userDataDir: app.getPath('userData') });
  return agentRecordStore;
}
let agentRecordsRefusal = '';
function agentRecordsByFolder() {
  const byFolder = new Map();
  let res;
  try { res = agentRecords().list(); }
  catch (e) { res = { ok: false, reason: `agent-records-list-threw: ${String((e && e.message) || e).slice(0, 200)}` }; }
  if (!res.ok) {
    const reason = res.code ? `${res.reason} (${res.code})` : res.reason;
    if (agentRecordsRefusal !== reason) {
      agentRecordsRefusal = reason;
      reportIpcRefusal('agent records', `${reason}; agent names and stored badges are not shown (the file is kept as it is)`);
    }
    return byFolder;
  }
  agentRecordsRefusal = '';
  // Records store the worktree's real path (new-agent below), so no file-system call per record.
  for (const r of res.records) byFolder.set(agentStorage.folderKey(r.worktree), r);
  return byFolder;
}
// One key for every name of a folder: git prints C:/x and the long form of a path, main and the
// renderer may hold C:\x or an 8.3 short form (such as C:\PROGRA~1, or a short TEMP). The real path,
// case-folded on Windows; one file-system call per path (agent-storage.js folderKey).
function folderKey(p) {
  return agentStorage.folderKey(p, { realpath: (x) => fs.realpathSync.native(x) });
}

// Parse `git worktree list --porcelain` into [{path, branch}] — these are your live agents.
handleTrustedIpc('list-worktrees', async (repo) => {
  if (!repo) return [];
  tlog('list-worktrees: git worktree list START');
  // A Git failure is a refused invoke, never an empty list: [] would read as "No active agents"
  // and drop the agents already on screen. The renderer keeps the last list and names the failure.
  let out;
  try { out = await git(['worktree', 'list', '--porcelain'], repo); }
  catch (error) { throw new Error(reportIpcRefusal('list-worktrees', helperError(error) + helperDetail(error))); }
  tlog('list-worktrees: git worktree list END');
  const items = [];
  let cur = {};
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) { if (cur.path) items.push(cur); cur = { path: line.slice(9) }; }
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace('refs/heads/', '');
    else if (line === 'detached') cur.branch = '(detached)';
    // S73: the worktree's HEAD commit, which "Finished" matches against merged PR heads.
    else if (/^HEAD [0-9a-f]{40}$/.test(line)) cur.head = line.slice(5);
  }
  if (cur.path) items.push(cur);
  // S73: Mako's own record of each agent it created (name, task text, CLI, date). One file read,
  // no git: a refresh still runs exactly one git command.
  if (items.length > 1) {
    const records = agentRecordsByFolder();
    for (const it of items) {
      const r = records.get(folderKey(it.path));
      if (r) it.record = { id: r.id, name: r.name, taskText: r.taskText, provider: r.provider, createdAt: r.createdAt, automatic: r.automatic };
    }
  }
  tlog(`list-worktrees: returning ${items.length} items`);
  return items;
});

// ---- S73: pull-request data for the agent list ---------------------------------------------------
// At most one `gh pr list` per repo every AGENT_PR_TTL_MS, shared by every caller while it runs. The
// renderer never awaits it in a refresh: it re-renders when this lands. With no gh or no sign-in
// (Blue's PC, for good), fetchAgentPrsWithoutGh reads merged work from git and titles from GitHub's
// public API instead; what it can't read is one line in Logs and one `note` the list shows. A result
// is cached for the same time, so it is not retried (or logged) on every refresh.
const AGENT_PR_TTL_MS = 5 * 60 * 1000;
// The newest 1000 PRs (this repository is past #400); at that limit one line says older merged work
// is not marked Finished. 16 MiB holds 1000 entries with titles at GitHub's 256-character maximum
// many times over.
const AGENT_PR_LIMIT = 1000;
const AGENT_PR_MAX_BUFFER = 16 * 1024 * 1024;
const agentPrCache = new Map(); // folderKey(repo) -> { at, promise }
const AGENT_PR_FIELDS = 'number,title,state,isDraft,headRefName,headRefOid,isCrossRepository';
// github.com/OWNER/NAME from the repo's origin, read with hardened git. A git failure keeps its own
// code and words; an origin that is not a github.com repository is refused as origin-not-github (the
// URL itself is never logged: it can hold a credential).
async function agentPrsRepo(repo) {
  const origin = await runHelper('git', ['remote', 'get-url', 'origin'],
    { cwd: repo, env: gitHardening.gitEnv(process.env), windowsHide: true, timeout: 30000 });
  const pinned = ghHardening.pinnedRepo(origin);
  if (!pinned) {
    throw Object.assign(new Error('origin-not-github'),
      { code: 'origin-not-github', stderrExcerpt: 'the origin remote is not a github.com repository, so gh is not run' });
  }
  return pinned;
}
// The first field of a gh entry that is not as expected, or null when the entry is well formed.
function prEntryProblem(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'entry';
  if (!Number.isInteger(p.number) || p.number <= 0) return 'number';
  if (typeof p.title !== 'string' || p.title.length > 1024) return 'title';
  if (!['OPEN', 'CLOSED', 'MERGED'].includes(p.state)) return 'state';
  if (typeof p.isDraft !== 'boolean') return 'isDraft';
  if (typeof p.headRefName !== 'string' || p.headRefName.length === 0 || p.headRefName.length > 255) return 'headRefName';
  if (typeof p.headRefOid !== 'string' || !/^[0-9a-f]{40}$/.test(p.headRefOid)) return 'headRefOid';
  if (typeof p.isCrossRepository !== 'boolean') return 'isCrossRepository';
  return null;
}
// Fix four, item 3: gh only when it works (on Blue's PC it is signed out for good, BLUE-CHECKLIST.md
// step 49); otherwise git's merge commits and GitHub's public API (app/agent-prs-fallback.js).
const agentPrsFallback = require('./agent-prs-fallback');
const agentPrsPublic = agentPrsFallback.createPublicPrReader({ fetch: globalThis.fetch, now: () => Date.now() });
const agentPrsGhSaid = new Map(); // folderKey(repo) -> the gh failure last logged, so it is logged once
const agentPrsGapSaid = new Map(); // folderKey(repo) -> the fallback's gap last logged
async function fetchAgentPrs(repo) {
  let out;
  try {
    // Issue #731: gh is pinned to the origin's github.com repository and runs hardened, outside the repo.
    out = await runHelper('gh', ghHardening.prListArgs(await agentPrsRepo(repo), AGENT_PR_LIMIT, AGENT_PR_FIELDS),
      { cwd: ghHardening.prListCwd(), env: ghHardening.ghEnv(process.env), windowsHide: true, timeout: 30000, maxBuffer: AGENT_PR_MAX_BUFFER });
  } catch (error) {
    const why = `${helperError(error)}${helperDetail(error)}`;
    if (agentPrsGhSaid.get(folderKey(repo)) !== why) {
      agentPrsGhSaid.set(folderKey(repo), why);
      tlog(`agent-prs: gh gave no PR data for ${path.basename(repo)} (${why}); reading merged work from git and titles from GitHub's public API instead`);
    }
    return fetchAgentPrsWithoutGh(repo);
  }
  agentPrsGhSaid.delete(folderKey(repo));
  const refuseShape = (what) => {
    tlog(`agent-prs: GitHub PR data for ${path.basename(repo)} was refused (${what}); the agent list works without it`, 'error');
    return { ok: false, error: 'gh-invalid-output' };
  };
  let list;
  try { list = JSON.parse(out); } catch { return refuseShape('the output is not JSON'); }
  if (!Array.isArray(list)) return refuseShape('the output is not a list');
  if (list.length > AGENT_PR_LIMIT) return refuseShape(`more than ${AGENT_PR_LIMIT} entries`);
  for (let i = 0; i < list.length; i++) {
    const problem = prEntryProblem(list[i]);
    if (problem) return refuseShape(`entry ${i}: field ${problem} is not as expected`);
  }
  if (list.length === AGENT_PR_LIMIT) {
    tlog(`agent-prs: only the newest ${AGENT_PR_LIMIT} PRs of ${path.basename(repo)} were read; older merged work is not marked Finished`, 'error');
  }
  return Object.assign(agentPrsKept(repo, list), { source: 'gh' });
}
// gh-shaped entries, already checked -> the list the renderer gets.
function agentPrsKept(repo, list) {
  // A PR from a fork is never used: its branch name is the fork owner's choice and must not label or
  // move one of Blue's rows. A title with control or direction characters is kept without its title,
  // so one hostile title can't take down all PR data.
  let hiddenTitles = 0;
  const prs = list.filter((p) => !p.isCrossRepository).map((p) => {
    const bad = hasControlOrBidi(p.title);
    if (bad) hiddenTitles += 1;
    return { number: p.number, title: bad ? null : p.title, state: p.state, isDraft: p.isDraft, headRefName: p.headRefName, headRefOid: p.headRefOid };
  });
  if (hiddenTitles) {
    tlog(`agent-prs: ${hiddenTitles} PR title(s) of ${path.basename(repo)} hold control or text-direction characters and are not shown`, 'error');
  }
  return { ok: true, prs, fetchedAt: new Date().toISOString() };
}
// No gh: merged work from git (each "Merge pull request #N" commit's second parent is PR #N's head)
// and titles and "ready for review" from GitHub's public API, at most 4 requests per repository per
// 15 minutes. What can't be read is one plain line, `note`, which the agent list shows.
async function fetchAgentPrsWithoutGh(repo) {
  const gitEnv = gitHardening.gitEnv(process.env);
  const run = async (args, cwd) => (await runHelper('git', args, { cwd, env: gitEnv, windowsHide: true, timeout: 30000, maxBuffer: AGENT_PR_MAX_BUFFER })).trim();
  // The origin names the repository on GitHub. A git failure here is named (origin-unreadable, with
  // its reason in Logs), never taken for "not on github.com".
  let gh = null;
  let originError = '';
  try { gh = agentPrsFallback.githubRepoOf(remoteToHttps(await run(['remote', 'get-url', 'origin'], repo))); }
  catch (error) { originError = `${helperError(error)}${helperDetail(error)}`; }
  const fromGit = await agentPrsFallback.readMergedFromGit(run, repo, gh ? gh.owner : '');
  const fromApi = gh ? await agentPrsPublic.read(gh.owner, gh.name)
    : (originError ? { ok: false, error: 'origin-unreadable', detail: originError } : { ok: false, error: 'not-github' });
  const name = path.basename(repo);
  const note = agentPrsFallback.noteFor(fromGit, fromApi, !!gh);
  // One line in Logs when what can be read changes (not on every 5-minute ask); the list shows `note`.
  const said = note ? `${note} (git: ${fromGit.ok ? 'ok' : `${fromGit.error}, ${fromGit.detail}`}; GitHub: ${fromApi.ok ? 'ok' : `${fromApi.error}${fromApi.status ? ` ${fromApi.status}` : ''}${fromApi.detail ? `, ${fromApi.detail}` : ''}`})` : '';
  if (agentPrsGapSaid.get(folderKey(repo)) !== said) {
    agentPrsGapSaid.set(folderKey(repo), said);
    if (said) tlog(`agent-prs: PR data for ${name} is incomplete: ${said}`, 'error');
  }
  // The API's entries get the same check as gh's; a malformed one is left out and counted.
  const apiList = fromApi.ok ? fromApi.list.filter((p) => !prEntryProblem(p)) : [];
  const dropped = fromApi.ok ? fromApi.list.length - apiList.length : 0;
  if (dropped) tlog(`agent-prs: ${dropped} PR(s) from GitHub's public API for ${name} were not as expected and are left out`, 'error');
  if (!fromGit.ok && !fromApi.ok) return { ok: false, error: 'pr-data-unreadable', note };
  const list = agentPrsFallback.combine(fromGit.ok ? fromGit.prs : [], apiList).filter((p) => !prEntryProblem(p));
  return Object.assign(agentPrsKept(repo, list), { source: 'git', note });
}
handleTrustedIpc('agent-prs', async (repo) => {
  const known = knownRepo(repo);
  if (!known.ok) return { ok: false, error: reportIpcRefusal('agent-prs', `${known.code}: ${known.error}`) };
  const key = folderKey(known.repo);
  const hit = agentPrCache.get(key);
  if (hit && Date.now() - hit.at < AGENT_PR_TTL_MS) return hit.promise;
  const entry = { at: Date.now(), promise: fetchAgentPrs(known.repo) };
  agentPrCache.set(key, entry);
  return entry.promise;
});

handleTrustedIpc('repo-github-url', async (repo) => {
  try { return remoteToHttps(await git(['remote', 'get-url', 'origin'], repo)); }
  catch (error) {
    reportIpcRefusal('repo-github-url', helperError(error));
    return '';
  }
});

// ---- IPC: agents ------------------------------------------------------------
// `detail` is a bounded diagnostic for the Logs tab only (an error code or one cleaned line of a
// script's error output); the renderer still receives only the reason constant.
function refuseLaunch(launcher, reason, detail) {
  const line = `${launcher} refused: ${reason}${detail ? ` (${detail})` : ''}`;
  tlog(line);
  sendMainLog(line, 'error');
  return { ok: false, error: reason };
}

// One line of external error text, safe for the Logs tab: first non-empty line, terminal colour
// sequences and control characters removed, at most 200 characters.
function boundedDetail(text) {
  const line = String(text || '').split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()).find(Boolean);
  return line ? sliceWhole(line, 200) : '';
}

function isLaunchRequest(req, fields) {
  return req !== null && typeof req === 'object' && !Array.isArray(req)
    && Object.keys(req).every((key) => fields.includes(key));
}

// Mako's own folder for agent worktrees (agent-storage.js); new-agent puts them there, and
// remove-agent (issue #405) removes only folders inside it.
function agentWorktreeRoot(settings) {
  return agentStorage.resolveWorktreeRoot({
    platform: process.platform,
    env: process.env,
    userDataDir: app.getPath('userData'),
    tmpDir: os.tmpdir(),
    extraTempDirs: [process.env.TEMP, process.env.TMP].filter((t) => typeof t === 'string' && t),
    projectsRoot: settings.projectsRoot,
    appDirName: instanceProfile.kind === 'dev' ? 'Mako-dev' : 'Mako',
  });
}

// Create a worktree with the app's own script and verify the result against git (#330).
// S73: the request is { repo, name?, taskText?, provider? }. The folder and branch use a short id
// main generates (agent-storage.js), never the display name, and go in Mako's own worktree folder
// outside the workspace. The name and task text are only stored and shown, as text.
const NEW_AGENT_KEYS = ['repo', 'name', 'taskText', 'provider'];
ipcMain.handle('new-agent', async (e, req) => {
  const refuse = (reason, detail) => refuseLaunch('New agent', reason, detail);
  const sender = launcherGate.assess(e);
  if (!sender.ok) return refuse(sender.reason);
  // Refuse a malformed request BEFORE building any path or spawning powershell (finding #4). A
  // bypassed renderer can send anything; never silently sanitize: surface the reason and stop.
  if (!isLaunchRequest(req, NEW_AGENT_KEYS)) return refuse('invalid-request');
  let name = null;
  if (req.name !== undefined) {
    const check = validateDisplayName(req.name);
    if (!check.ok) return refuse(check.error);
    name = check.name;
  }
  let taskText = null;
  if (req.taskText !== undefined) {
    const check = validateTaskText(req.taskText);
    if (!check.ok) return refuse(check.error);
    taskText = check.taskText;
  }
  let provider = null;
  if (req.provider !== undefined) {
    if (!agentRecordsMod.PROVIDERS.includes(req.provider)) return refuse('unknown agent CLI.');
    provider = req.provider;
  }
  const id = agentStorage.makeAgentId();
  const taskCheck = validateTask(id);
  if (!taskCheck.ok || !agentStorage.isAgentId(id)) return refuse(`internal error: generated id refused (${taskCheck.error || 'bad id'}).`);
  // S73's own message for each reason a repository is not known (settings, projects folder, not a
  // repository), then #330's canonical repository-root authorization, whose real path is used.
  const known = knownRepo(req.repo);
  if (!known.ok) return refuse(known.error);
  const repo = launcherAuthorizer.authorize(known.repo, { repoRootsOnly: true });
  if (!repo.ok) return refuse(repo.reason);
  let settings;
  try { settings = loadSettings(); } catch (error) { return refuse((error && error.message) || 'settings unreadable.'); }
  const rootRes = agentWorktreeRoot(settings);
  if (!rootRes.ok) return refuse(agentStorage.REASON_TEXT[rootRes.reason] || rootRes.reason);
  const target = agentStorage.worktreePathFor(rootRes.root, repo.dir, id);
  if (!target.ok) return refuse(agentStorage.REASON_TEXT[target.reason] || target.reason);
  const worktree = target.dir;
  const branch = target.branch;
  tlog(`new-agent: START id=${id}`);
  try { fs.mkdirSync(path.dirname(worktree), { recursive: true }); }
  catch (error) { return refuse('worktree-folder-creation-failed', helperError(error)); }
  const script = path.join(SCRIPTS_DIR, 'new-agent.ps1');
  // The script's own error line (for example a branch that already exists) goes to the Logs tab.
  // #323: PowerShell and Git are started by their resolved full paths, without a shell.
  try {
    await runHelper('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Task', id, '-WorktreePath', worktree, '-GitExe', helpers.path('git'),
    ], { cwd: repo.dir, windowsHide: true });
  } catch (error) {
    return refuse('worktree-creation-failed',
      boundedDetail(error && error.stderrExcerpt) || boundedDetail(error && error.message) || helperError(error));
  }
  let tree;
  try { tree = fs.realpathSync.native(worktree); }
  catch (error) {
    return error && error.code === 'ENOENT'
      ? refuse('worktree-folder-missing')
      : refuse('worktree-verification-failed', (error && error.code) || 'error');
  }
  // The worktree must be registered with git, on its new branch, at that real path (#330).
  let entries;
  try { entries = listGitWorktrees(repo.dir); }
  catch (error) { return refuse('worktree-enumeration-failed', helperError(error)); }
  const registered = entries.find((entry) =>
    entry.branch === `refs/heads/${branch}` && equalLaunchPaths(entry.path, tree));
  try {
    if (!registered || !fs.statSync(tree).isDirectory()) return refuse('worktree-not-registered');
  } catch (error) {
    return refuse('worktree-verification-failed', (error && error.code) || 'error');
  }
  // The worktree exists: a record that can't be written costs the name and badge, not the agent. The
  // record stores the real path, so it, the pane's folder and `git worktree list` name it the same way.
  const made = agentRecordsMod.makeRecord({ id, repo: repo.dir, worktree: tree, name, taskText, provider, createdAt: new Date().toISOString() });
  let saved;
  try { saved = made.ok ? agentRecords().add(made.record) : made; }
  catch (error) { saved = { ok: false, reason: `agent-records-add-threw: ${String((error && error.message) || error).slice(0, 200)}` }; }
  let warning;
  if (!saved.ok) {
    const reason = saved.code ? `${saved.reason} (${saved.code})` : saved.reason;
    warning = `The agent was created, but its record could not be saved (${reason}), so its name and badge are not shown, and Remove won't be offered for this agent in the agent list.`;
    reportIpcRefusal('new-agent record', `${reason}; the agent was created but its name and badge are not stored and Remove won't be offered for it`);
  }
  tlog('new-agent: END ok');
  return warning ? { ok: true, worktree: tree, branch, id, warning } : { ok: true, worktree: tree, branch, id };
});

// Tear down an agent's worktree (branch is preserved by the script).
handleTrustedIpc('remove-agent', async (req) => {
  // Issue #405: an agent Mako created in its own worktrees folder is named by its id alone, and
  // every path comes from main (removeRecordedAgentIpc below).
  if (req && typeof req === 'object' && !Array.isArray(req) && Object.prototype.hasOwnProperty.call(req, 'id')) {
    return removeRecordedAgentIpc(req);
  }
  const { repo, task } = req || {};
  // Re-validate here INDEPENDENTLY of new-agent — not redundant paranoia. new-agent validates a
  // name the user is typing right now; this path validates a name read back out of PERSISTENT,
  // possibly-hostile state: `task` is taskOf(wt), derived from a worktree folder/branch that may
  // have been planted BEFORE this validation existed (an older build, manual git, or a pre-fix
  // bypassed renderer). A create-time gate cannot retroactively sanitize what is already on disk,
  // and the name then flows into a filesystem path + `git worktree remove` (remove-agent.ps1), so
  // it must be re-checked here, at the layer that actually runs git.
  // (finding #4). Do NOT "simplify" this by trusting the create gate — they guard different inputs.
  const taskCheck = validateTask(task);
  if (!taskCheck.ok) {
    // Actionable refusal: a refusal that only says "failed" strands the user with a worktree the
    // app now won't remove. Name the offending worktree via JSON.stringify so control chars /
    // newlines in an attacker-influenced name are escaped to a single inert line (no spoofing of
    // the Logs tab). Deliberately do NOT echo a reconstructed `<repo>-<task>` path: it is built
    // from the bad name, so it would be both misleading (likely not the real path) and itself
    // attacker-influenced — point at the trusted manual recovery instead.
    const safeName = JSON.stringify(String(task));
    const msg = `Cannot remove worktree ${safeName}: its name has characters this app won't run git on. ` +
      `Remove it manually from a terminal in the repo — "git worktree list" to find its path, then ` +
      `"git worktree remove <path>".`;
    tlog(`remove-agent: REFUSED invalid task: ${taskCheck.error}`);
    if (win && !win.isDestroyed()) win.webContents.send('main-error', msg);
    return { ok: false, error: msg };
  }
  // The repository must be a known one, as for a remove by id; the script then runs in it.
  const known = knownRepo(repo);
  if (!known.ok) return { ok: false, error: reportIpcRefusal('remove-agent', known.error) };
  const authorized = launcherAuthorizer.authorize(known.repo, { repoRootsOnly: true });
  if (!authorized.ok) return { ok: false, error: reportIpcRefusal('remove-agent', authorized.reason) };
  // The new path's refusals first (app/agent-remove.js): a file Git ignores other than packages,
  // caches and logs, a hidden local edit, a lock, an open Mako pane, a folder that is a link or not
  // this repository's worktree. Before this, the script deleted ignored files (an .env, out/,
  // media/) without a word and never asked whether a pane was open in the folder.
  const pre = await agentRemove.checkOldAgentFolder({
    repoDir: authorized.dir,
    task,
    git: (args, cwd, env) => runHelper('git', args, { cwd, env, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }),
    listWorktrees: listGitWorktrees,
    folderKey,
    realpath: (p) => fs.realpathSync.native(p),
    paneInFolder,
    onKept: (text) => tlog(`remove-agent: ${text}`),
  });
  if (!pre.ok) return { ok: false, error: reportIpcRefusal('remove-agent', sliceWhole(cleanLogLine(pre.error), REMOVE_RECORDED_REASON_MAX)) };
  // Never forced. remove-agent.ps1 removes a worktree only when that loses nothing (no uncommitted
  // or untracked file, no commit missing from every remote branch); otherwise it removes nothing and
  // exits 3 with a plain-words reason naming the counts, which is shown to the user as is. It is
  // given the digest of Git's ignored paths seen above, and refuses if they changed before it cuts a
  // link (a file saved during its own checks). The branch is never deleted. There is deliberately no
  // "remove anyway" path (see the PR's TLDR).
  const script = path.join(SCRIPTS_DIR, 'remove-agent.ps1');
  try {
    await runHelper('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Task', task, '-GitExe', helpers.path('git'),
      '-IgnoredDigest', pre.ignoredDigest, '-IgnoredCount', String(pre.ignoredCount),
    ], { cwd: authorized.dir, windowsHide: true });
  } catch (error) {
    return { ok: false, error: reportIpcRefusal('remove-agent', removeAgentRefusalReason(error)) };
  }
  return { ok: true };
});

// Issue #405: remove an agent from Mako's own worktrees folder, by its record (app/agent-remove.js).
// The request is { repo, id }; the repository must be a known one, the id an agent id with a record
// for that repository, and the folder inside the worktrees root and in that repository's
// `git worktree list`. Refused, with nothing removed, when it holds uncommitted work or a commit no
// merged PR holds. Never forced; the branch is kept.
// The ids whose Remove is running now: a second request for the same id is refused, not queued.
const removingAgentIds = new Set();
// The folders (folderKey of the real path) being removed now: the 20-second branch-status read
// leaves them out, so its own `git status` never holds a folder Remove is renaming (PR #764, item d).
const removingWorktreeKeys = new Set();
// The removes running now: quitting waits for them, so a remove is never cut off half way (item c).
const runningRemoves = new Set();
// Removes in progress, kept in main's own file in userData (never beside the agent's folder, where
// an agent could plant one): a note found on a later click means that remove was interrupted.
// Read and written whole and synchronously; a read or write failure refuses the remove, visibly,
// naming the file's full path.
const REMOVES_IN_PROGRESS_FILE = 'agent-removes-in-progress.json';
function removesInProgressStore() {
  // The store itself is in agent-remove.js, with its own tests (#817, item 8); its errors name this file.
  return agentRemove.makeRemovesInProgressStore({ file: path.join(app.getPath('userData'), REMOVES_IN_PROGRESS_FILE) });
}
const PANE_FOLDER_BEING_REMOVED = 'Not started: Mako is removing the agent in this folder. Wait for Remove to finish, then open the pane in another folder.';
function folderBeingRemoved(p) {
  if (!removingWorktreeKeys.size || typeof p !== 'string') return false;
  let key;
  try { key = folderKey(fs.realpathSync.native(p)); } catch { key = folderKey(p); }
  for (const k of removingWorktreeKeys) if (k === key || agentRemove.isStrictlyInside(k, key, path)) return true;
  return false;
}

// True when a live Mako pane started in `worktree` or a folder inside it (issue #405, item a).
function paneInFolder(worktree) {
  let want;
  try { want = folderKey(fs.realpathSync.native(worktree)); } catch { want = folderKey(worktree); }
  for (const p of ptys.values()) {
    const cwd = ptyCwds.get(p);
    if (typeof cwd !== 'string' || !cwd) continue;
    let key;
    try { key = folderKey(fs.realpathSync.native(cwd)); } catch { key = folderKey(cwd); }
    if (key === want || agentRemove.isStrictlyInside(want, key, path)) return true;
  }
  return false;
}

async function removeRecordedAgentIpc(req) {
  const refuse = (reason) => {
    const error = reportIpcRefusal('remove-agent', reason);
    return { ok: false, error };
  };
  if (!isLaunchRequest(req, ['repo', 'id']) || !agentStorage.isAgentId(req.id)) return refuse('invalid-request');
  if (removingAgentIds.has(req.id)) return refuse(`Not removed: Mako is already removing agent ${req.id}.`);
  removingAgentIds.add(req.id);
  const keys = [];
  const running = removeRecordedAgentChecked(req, refuse, (worktree) => {
    const k = folderKey(worktree);
    keys.push(k);
    removingWorktreeKeys.add(k);
  });
  runningRemoves.add(running);
  try { return await running; }
  finally {
    runningRemoves.delete(running);
    for (const k of keys) removingWorktreeKeys.delete(k);
    removingAgentIds.delete(req.id);
  }
}

// Quitting waits for a running remove (item c): a remove cut off part way leaves a folder half
// deleted. If one is still cut off (the PC restarts), its marker makes the next click say so.
let waitingForRemoves = false;
app.on('before-quit', (e) => {
  if (!runningRemoves.size) return;
  e.preventDefault();
  if (waitingForRemoves) return;
  waitingForRemoves = true;
  tlog(`quit waits for ${runningRemoves.size} agent remove(s) to finish`);
  Promise.allSettled([...runningRemoves]).finally(() => { waitingForRemoves = false; app.quit(); });
});

// Remove asks GitHub about one commit when only the cached list of merged PRs refuses it (issue #817,
// item 2; app/agent-remove-fresh.js): the public API, with no token.
const mergedCommitAsker = agentRemoveFresh.createMergedCommitAsker({ fetch: globalThis.fetch, now: () => Date.now() });
function askMergedCommit(repo, sha) {
  return agentRemoveFresh.askAboutCommit({
    readOrigin: () => runHelper('git', ['remote', 'get-url', 'origin'],
      { cwd: repo, env: gitHardening.gitEnv(process.env), windowsHide: true, timeout: 30000 }),
    toHttps: remoteToHttps,
    asker: mergedCommitAsker,
    log: (line, kind) => tlog(cleanLogLine(line), kind),
    describe: (error) => `${helperError(error)}${helperDetail(error)}`,
  }, sha);
}

async function removeRecordedAgentChecked(req, refuse, onWorktree) {
  const known = knownRepo(req.repo);
  if (!known.ok) return refuse(known.error);
  const repo = launcherAuthorizer.authorize(known.repo, { repoRootsOnly: true });
  if (!repo.ok) return refuse(repo.reason);
  let settings;
  try { settings = loadSettings(); } catch (error) { return refuse((error && error.message) || 'settings unreadable.'); }
  const rootRes = agentWorktreeRoot(settings);
  if (!rootRes.ok) return refuse(agentStorage.REASON_TEXT[rootRes.reason] || rootRes.reason);
  let listed;
  try { listed = agentRecords().list(); }
  catch (error) { listed = { ok: false, reason: `agent-records-list-threw: ${String((error && error.message) || error).slice(0, 200)}` }; }
  if (!listed.ok) return refuse(`Not removed: Mako's agent records could not be read (${listed.code ? `${listed.reason} (${listed.code})` : listed.reason}).`);
  // Merged PRs' head commits, from the same cached `gh pr list` the agent list uses.
  const key = folderKey(repo.dir);
  let hit = agentPrCache.get(key);
  if (!hit || Date.now() - hit.at >= AGENT_PR_TTL_MS) {
    hit = { at: Date.now(), promise: fetchAgentPrs(repo.dir) };
    agentPrCache.set(key, hit);
  }
  let prs;
  try { prs = await hit.promise; }
  catch (error) { tlog(`remove-agent: GitHub PR data failed (${helperError(error)})`, 'error'); prs = { ok: false }; }
  const mergedHeads = prs && prs.ok ? prs.prs.filter((p) => p.state === 'MERGED').map((p) => p.headRefOid) : null;
  const res = await agentRemove.removeRecordedAgent({
    id: req.id,
    repoDir: repo.dir,
    records: listed.records,
    root: rootRes.root,
    // agent-remove.js passes app/git-hardening.js's environment on every call (issue #366).
    git: (args, cwd, env) => runHelper('git', args, { cwd, env, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }),
    listWorktrees: listGitWorktrees,
    mergedHeads,
    askMerged: (sha) => askMergedCommit(repo.dir, sha),
    folderKey,
    realpath: (p) => fs.realpathSync.native(p),
    paneInFolder,
    onKept: (text) => tlog(`remove-agent: ${text}`),
    onWorktree,
    inProgress: removesInProgressStore(),
  });
  if (!res.ok) return refuse(sliceWhole(cleanLogLine(res.error), REMOVE_RECORDED_REASON_MAX));
  tlog(`remove-agent: removed ${req.id}${res.note ? ` (${cleanLogLine(res.note)})` : ''}`, res.note ? 'error' : undefined);
  return { ok: true };
}

// Create a dedicated, fenced outputs sandbox for a research role (web-scout/operator) so it
// runs OUTSIDE any repo. The role launches with cwd = this dir, and its PreToolUse write-fence
// confines writes to here — it cannot touch a repo even though it has the Write tool.
ipcMain.handle('ensure-output-dir', async (e, req) => {
  const sender = launcherGate.assess(e);
  if (!sender.ok) return refuseLaunch('Output sandbox', sender.reason);
  if (!isLaunchRequest(req, ['role']) || !FENCED_ROLES.has(req.role) || req.role === pageReaderMod.ROLE) {
    return refuseLaunch('Output sandbox', 'invalid-sandbox-role');
  }
  const sandbox = await createOutputSandbox(req.role);
  if (sandbox.ok) preparedSandboxes.prepare(sandbox.dir, req.role);
  return sandbox;
});

async function createOutputSandbox(role) {
  tlog(`ensure-output-dir: START role="${role}"`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // WO-7 UNIQUENESS. The stamp has SECOND precision, so concurrent launches of the SAME role in the
  // same second previously produced the SAME directory: `mkdirSync(..., {recursive:true})` succeeds
  // on an existing directory, so N callers all "succeeded" into ONE sandbox with ONE trust entry.
  // Two fenced agents sharing a sandbox is a fence-isolation defect, not a naming nuisance.
  // `mkdtempSync` creates the directory ATOMICALLY AND EXCLUSIVELY — a random suffix followed by a
  // recursive mkdir would leave the same hole open under a different name.
  let dir;
  try {
    const outputs = outputSandboxRoot(loadSettings().projectsRoot, true);
    // The hook requires a native drive-absolute root on Windows. A mapped share can resolve to UNC.
    if (process.platform === 'win32' && !/^[a-z]:\\/i.test(fs.realpathSync.native(outputs))) {
      return refuseLaunch('Output sandbox', 'sandbox-unsupported-drive');
    }
    dir = fs.mkdtempSync(path.join(outputs, `${role}-${stamp}-`));
  }
  catch (error) {
    // A control or outputs folder that is not a plain directory has its own reason; any other
    // failure carries its error code (EACCES, ENOSPC, ...) to the Logs tab.
    if (error && error.message === 'invalid-outputs-root') return refuseLaunch('Output sandbox', 'invalid-outputs-root');
    return refuseLaunch('Output sandbox', 'sandbox-create-failed', (error && error.code) || 'error');
  }
  tlog('ensure-output-dir: mkdirSync done');

  // Pre-trust this sandbox in ~/.claude.json so Claude Code's workspace-trust prompt never
  // fires. Trust state is keyed by exact path — there is no wildcard config — so we must
  // write the entry before the PTY spawns (Claude Code reads it at session start).
  //
  // CONCURRENCY: Blue Helm's normal mode is parallel sandbox launches. Without serialization,
  // concurrent calls each read a stale snapshot and the last writer silently wins, dropping
  // earlier trust entries. The claudeJsonLock Promise chain serializes all read-modify-write
  // cycles. Acquiring the lock is synchronous (no await before the assignment), so two calls
  // that arrive in the same event-loop turn correctly queue rather than race.
  //
  // ATOMICITY on disk: each cycle writes to a unique temp file (pid + random), then renames.
  // On Windows, rename onto an existing file fails instead of replacing; unique names prevent
  // two concurrent renames from colliding even if the lock is somehow bypassed.
  const claudeJsonPath = path.join(process.env.USERPROFILE || app.getPath('home'), '.claude.json');
  let release;
  const prev = claudeJsonLock;
  claudeJsonLock = new Promise(res => { release = res; }); // synchronous — no interleaving
  let tmp;
  try {
    await prev; // wait for any concurrent cycle to finish
    tlog(`ensure-output-dir: acquired .claude.json lock, reading (${fs.existsSync(claudeJsonPath) ? fs.statSync(claudeJsonPath).size + 'B' : 'missing'})`);
    // Read inside the lock, flush the copy, read again just before the rename and start again if
    // Claude Code changed the file meanwhile (app/claude-json-write.js); refuse after a few tries.
    const wrote = claudeJsonWrite.writeClaudeJson({
      fs,
      filePath: claudeJsonPath,
      transform: (raw) => claudeTrust.withTrust(raw, [dir]),
      tmpPath: () => (tmp = `${claudeJsonPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`),
    });
    tmp = null;
    if (wrote.attempts > 1) tlog(`ensure-output-dir: .claude.json changed while Mako wrote it; written on try ${wrote.attempts}`);
    tlog('ensure-output-dir: .claude.json write+rename done');
  } catch (error) {
    try {
      if (tmp) fs.rmSync(tmp, { force: true });
      fs.rmdirSync(dir);
    } catch {
      sendMainLog(`Output sandbox: could not remove incomplete launch files in ${path.basename(dir)}`, 'error');
      tlog('Output sandbox: could not remove incomplete launch files');
    }
    // ~/.claude.json that is not valid JSON (Claude Code rewrites it often) is told apart from a
    // failed read, write or rename, which carries its error code.
    if (error && error.code === 'UNPARSEABLE') return refuseLaunch('Output sandbox', 'sandbox-trust-file-unparseable');
    if (error && error.code === 'CHANGED_DURING_WRITE') return refuseLaunch('Output sandbox', 'sandbox-trust-file-kept-changing', `${error.attempts} tries`);
    return refuseLaunch('Output sandbox', 'sandbox-trust-write-failed', (error && error.code) || 'error');
  } finally {
    release(); // always release — a throw must never deadlock the chain
  }
  tlog('ensure-output-dir: END ok');
  return { ok: true, dir };
}

// S15 PAGE READER: main-owned paths. Each prepared launch gets its own MCP config and browser config (the
// pin of the page's host to its checked address, page-reader.js browserLaunchArgs) in a fresh folder in
// Mako's own app-data folder, never in the pane's writable outputs folder, written from page-reader.js
// constants. A later prepare therefore never changes the files an earlier pane starts with (Codex review
// of #687). One persistent browser profile, so cookies carry over (Playwright serves it to one browser at
// a time).
function pageReaderLaunchesDir() { return path.join(app.getPath('userData'), 'page-reader', 'launches'); }
function pageReaderProfileDir() { return path.join(app.getPath('userData'), 'page-reader', 'browser-profile'); }
// Launch folders older than this are removed at the next prepare (each holds two small JSON files).
const PAGE_READER_LAUNCH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// Prepared page-reader sandbox folder -> the MCP config written for it. MAIN-OWNED; pty-start takes each
// entry once, for the pane that starts in that folder. `realDir` is the authorizer's resolved folder, so
// each key is resolved the same way first, as preparedSandboxes.consume does (a projects root under a
// short name, junction or link is stored as given but launched by its real path).
const pageReaderLaunchConfigs = new Map();
function takePageReaderLaunchConfig(realDir) {
  for (const [key, cfgPath] of pageReaderLaunchConfigs) {
    let real;
    // A key that no longer resolves (deleted, unreadable) can't match; the launch then refuses.
    try { real = fs.realpathSync.native(key); } catch { continue; }
    if (equalLaunchPaths(real, realDir)) { pageReaderLaunchConfigs.delete(key); return cfgPath; }
  }
  return null;
}
function removeOldPageReaderLaunches(now) {
  let names;
  try { names = fs.readdirSync(pageReaderLaunchesDir()); } catch (err) {
    if (err.code !== 'ENOENT') tlog(`page-reader-prepare: old launch folders not listed [${err.code || 'ERROR'}]`, 'error');
    return;
  }
  for (const name of names) {
    const dir = path.join(pageReaderLaunchesDir(), name);
    try {
      if (now - fs.lstatSync(dir).mtimeMs > PAGE_READER_LAUNCH_MAX_AGE_MS) fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      tlog(`page-reader-prepare: old launch folder not removed [${err.code || 'ERROR'}]`, 'error');
    }
  }
}
const PAGE_READER_MCP_CLI = path.join(__dirname, 'node_modules', '@playwright', 'mcp', 'cli.js');


// S15: "Send a page to Reviewer". Checks the URL Blue gave, writes the MCP config, creates a fresh
// fenced outputs folder and writes the URL into it as page-request.json. The renderer then launches
// the page-reader role in that folder through pty-start, which applies the normal fence checks.
// Refusals are visible and name a bounded reason; the URL itself is never logged.
const pageReaderGate = createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win });
// The folder of the last page-reader this main process prepared. MAIN-OWNED: the renderer never names a
// folder for the report hand-off below.
let lastPageReaderDir = null;
// #330, #341, #528: the fenced sandboxes this session prepared, each usable once (prepared-sandboxes.js).
const preparedSandboxes = createPreparedSandboxes({ realpath: (p) => fs.realpathSync.native(p), samePath: equalLaunchPaths });
const preparedReviewerDirs = new Set();
ipcMain.handle('page-reader-prepare', async (e, req) => {
  const sender = pageReaderGate.assess(e);
  if (!sender.ok) return { ok: false, error: sender.reason };
  if (!isLaunchRequest(req, ['url'])) return refuseLaunch('Page Reader', 'invalid-request');
  // Guard hardening: the host's name is looked up and every address it gives is checked; the browser is
  // then pinned to that address (below), so a redirect elsewhere can't resolve.
  const checked = await pageReaderMod.resolvePageUrl(req.url);
  if (!checked.ok) {
    // Issue #162: say plainly why a local or private address is refused.
    const local = checked.reason === pageReaderMod.REASON.NOT_PUBLIC_ADDRESS || checked.reason === pageReaderMod.REASON.LOCAL_NAME
      || checked.reason === pageReaderMod.REASON.RESOLVES_LOCAL;
    if (checked.reason === pageReaderMod.REASON.UNRESOLVED) {
      tlog(`page-reader-prepare: name lookup failed [${checked.cause || 'ERROR'}]`, 'error');
      return { ok: false, error: checked.reason, hint: 'The Page Reader could not look up that site\'s address. Check the address and your connection, then try again.' };
    }
    if (checked.reason === pageReaderMod.REASON.HOST_FORM) {
      return { ok: false, error: checked.reason, hint: 'The Page Reader takes a plain site name (letters, digits, dots and hyphens) or IPv4 address: no IPv6 address and no dot at the end of the name.' };
    }
    if (local) return { ok: false, error: checked.reason, hint: 'The Page Reader reads public web pages only, never this PC or your local network.' };
    if (checked.reason === pageReaderMod.REASON.CHECK_UNAVAILABLE) {
      return { ok: false, error: checked.reason, hint: 'The Page Reader\'s address check is not installed: run npm ci in the app folder, then restart Mako.' };
    }
    return { ok: false, error: checked.reason };
  }
  if (!fs.existsSync(PAGE_READER_MCP_CLI)) {
    return { ok: false, error: 'page-reader-mcp-missing', hint: 'Playwright MCP is not installed: run npm ci in the app folder, then restart Mako.' };
  }
  // Issue #364: the exact Chromium build the MCP server's Playwright launches, not any chromium-* folder.
  const browser = pageReaderBrowser.checkPageReaderBrowser({ mcpCliPath: PAGE_READER_MCP_CLI });
  if (!browser.ok) return { ok: false, error: browser.error, hint: browser.hint };
  // Issue #584: the MCP server starts from Node's full path (helper-programs' fixed install folders,
  // never PATH), not a bare command name.
  const node = pageReaderMod.mcpNodeCommand(helpers.resolve('node'));
  if (!node.ok) return { ok: false, error: node.error, hint: node.hint };
  // The browser pin for this page: built (and checked) before anything is written.
  let browserCfg;
  try {
    browserCfg = pageReaderMod.buildBrowserConfig({ host: checked.host, address: checked.address });
  } catch (err) {
    tlog('page-reader-prepare: browser pin refused', 'error');
    return { ok: false, error: 'page-reader-pin-invalid' };
  }
  removeOldPageReaderLaunches(Date.now());
  let cfgPath;
  try {
    const launchDir = path.join(pageReaderLaunchesDir(), crypto.randomBytes(8).toString('hex'));
    fs.mkdirSync(pageReaderLaunchesDir(), { recursive: true });
    fs.mkdirSync(launchDir);
    fs.mkdirSync(pageReaderProfileDir(), { recursive: true });
    cfgPath = path.join(launchDir, 'mcp.json');
    const browserCfgPath = path.join(launchDir, 'browser.json');
    const cfg = pageReaderMod.buildMcpConfig({ nodePath: node.nodePath, cliPath: PAGE_READER_MCP_CLI, profileDir: pageReaderProfileDir(), browserConfigPath: browserCfgPath });
    for (const [target, value] of [[browserCfgPath, browserCfg], [cfgPath, cfg]]) {
      const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
      fs.renameSync(tmp, target);
    }
  } catch (err) {
    tlog('page-reader-prepare: MCP config write FAILED', 'error');
    return { ok: false, error: 'page-reader-config-write-failed' };
  }
  const sandbox = await createOutputSandbox(pageReaderMod.ROLE);
  if (!sandbox || !sandbox.ok) return { ok: false, error: 'page-reader-sandbox-failed' };
  try {
    fs.writeFileSync(path.join(sandbox.dir, pageReaderMod.REQUEST_FILE), pageReaderMod.buildPageRequest(checked.url), { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    tlog('page-reader-prepare: request file write FAILED');
    return { ok: false, error: 'page-reader-request-write-failed' };
  }
  preparedSandboxes.prepare(sandbox.dir, pageReaderMod.ROLE);
  pageReaderLaunchConfigs.set(sandbox.dir, cfgPath);
  lastPageReaderDir = sandbox.dir;
  const savedLast = pageReaderLast.recordPrepared(app.getPath('userData'), sandbox.dir);
  if (!savedLast.ok) tlog(`page-reader-prepare: the folder could not be saved for after a restart (${savedLast.error}); its report can be sent to the Reviewer only until Mako closes`, 'error');
  tlog('page-reader-prepare: ready');
  return { ok: true, dir: sandbox.dir };
});

// S15: hand the last page report to the Reviewer. The Reviewer is unfenced, so it NEVER starts in the
// page-reader's folder, which a page-reading agent can write (a project .claude/, .mcp.json or CLAUDE.md
// there would change what the Reviewer runs). Main copies only report.md, a regular file of at most
// MAX_REPORT_BYTES, into a fresh folder of its own, and returns that folder for the Reviewer's cwd.
ipcMain.handle('page-report-to-reviewer', async (e) => {
  const sender = pageReaderGate.assess(e);
  if (!sender.ok) return { ok: false, error: sender.reason };
  // Worker B item 8 (1): after a restart no folder was prepared in this run, so the newest saved one
  // that really holds a report is used, checked to be inside the outputs folder (page-reader-last.js).
  let reportDir = lastPageReaderDir;
  if (!reportDir) {
    let saved;
    try {
      saved = pageReaderLast.savedReportDir({
        userDataDir: app.getPath('userData'),
        outputsRoot: outputSandboxRoot(loadSettings().projectsRoot, false),
        reportFile: pageReaderMod.REPORT_FILE,
        role: pageReaderMod.ROLE,
      });
    } catch (err) {
      tlog(`page-report-to-reviewer: the outputs folder could not be read (${(err && err.code) || (err && err.message) || 'error'})`, 'error');
      return { ok: false, error: 'page-report-no-page-reader', hint: 'Mako could not read its outputs folder, so no earlier Page Reader report can be found.' };
    }
    for (const line of saved.notices) tlog(line, 'error');
    if (!saved.ok) {
      return { ok: false, error: saved.error, hint: saved.notices.length
        ? 'A saved Page Reader folder was refused or could not be checked; Logs says why.'
        : 'There is no Page Reader report yet: start the Page Reader on a page first.' };
    }
    reportDir = saved.dir;
  }
  const src = path.join(reportDir, pageReaderMod.REPORT_FILE);
  let text;
  try {
    const st = fs.lstatSync(src);
    if (!st.isFile() || st.isSymbolicLink()) return { ok: false, error: 'page-report-not-a-file' };
    if (st.size > pageReaderMod.MAX_REPORT_BYTES) return { ok: false, error: 'page-report-too-large' };
    const fd = fs.openSync(src, 'r');
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile() || fst.size > pageReaderMod.MAX_REPORT_BYTES) return { ok: false, error: 'page-report-not-a-file' };
      text = fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
  } catch (err) {
    if (err.code === 'ENOENT') {
      return { ok: false, error: 'page-report-missing', hint: 'The Page Reader has not written report.md yet.' };
    }
    const reason = helperError(err);
    reportIpcRefusal('page-report-to-reviewer read', reason);
    return { ok: false, error: 'page-report-read-failed', hint: `Could not read the Page Reader report (${reason}).` };
  }
  // S94: the Reviewer reads a Spotlighting-marked copy (page-reader.js markReportForReviewer), never
  // the page's text as it came; a hidden-character notice is shown in Logs.
  let handoff;
  try {
    handoff = pageReaderMod.markReportForReviewer(text);
  } catch (err) {
    // The marker's own refusals are fixed sentences (no page text); anything else is a bounded code.
    const reason = err instanceof spotlight.SpotlightError ? err.message : helperError(err);
    reportIpcRefusal('page-report-to-reviewer spotlight', reason);
    return { ok: false, error: 'page-report-mark-failed', hint: `Could not mark the Page Reader report as untrusted (${reason}).` };
  }
  const sandbox = await createOutputSandbox('page-report');
  if (!sandbox || !sandbox.ok) return { ok: false, error: 'page-report-sandbox-failed' };
  let dir;
  try {
    dir = fs.realpathSync.native(sandbox.dir);
    fs.writeFileSync(path.join(dir, pageReaderMod.REPORT_FILE), handoff.fileText, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    return { ok: false, error: 'page-report-copy-failed' };
  }
  preparedReviewerDirs.add(dir);
  for (const notice of handoff.notices) tlog(`page-report-to-reviewer: spotlighting: ${notice}`);
  tlog('page-report-to-reviewer: report copied');
  return { ok: true, dir: sandbox.dir, initialPrompt: handoff.initialPrompt };
});

// FAIL-CLOSED fence check. The path-fence that confines web-scout/operator lives in the
// *deployed* role file (~/.claude/agents/<role>.md) and points at a hook script that must
// exist. If sync-roles.ps1 was never run, the fence silently doesn't apply — and a false
// sense of containment is worse than none. So before launching a fenced role we verify the
// fence is really installed AND actually gates Read (not just Write/Edit — Blue Helm
// checklist P1), and refuse to launch if either is missing (renderer shows the reason).
ipcMain.handle('verify-fence', async (e, req) => {
  const sender = launcherGate.assess(e);
  if (!sender.ok) return refuseLaunch('Fence check', sender.reason);
  if (!isLaunchRequest(req, ['role']) || !VALID_ROLES.has(req.role)) {
    return refuseLaunch('Fence check', 'unknown-role');
  }
  const { role } = req;
  // NOT AN ENFORCEMENT POINT — EARLY RENDERER FEEDBACK ONLY. `pty-start` never calls this handler,
  // so a bypassed renderer can skip it entirely and still reach a spawn. Enforcement lives in the
  // main-owned authority inside `pty-start`. This exists so the operator sees a clear reason in the
  // UI before a launch attempt, and it delegates to THE SAME resolver and policy modules so early
  // feedback can never disagree with what the spawn boundary will decide.
  //
  // The regexes this replaced bound nothing structurally: an independent probe drove this handler
  // against synthetic content and got ok:true for a role whose matcher covered only `Read` while it
  // still declared `Write`, and for a role with an EMPTY PreToolUse list whose fence command sat
  // under `PostToolUse`.
  if (!FENCED_ROLES.has(role)) return { ok: false, error: 'role-not-fenced' };
  const check = ptyStartAuthority.authorizeRole({ role }, true);
  if (!check.ok) return { ok: false, error: check.reason };
  tlog('verify-fence: END ok');
  return { ok: true, hookPath: check.hookPath };
});

// S47 piece 3: the branch status (branch, upstream, ahead/behind, changed files) of every agent the
// renderer shows, in one call. Each path is membership-checked against the repo roots and live
// worktrees under projectsRoot, the rule the one-click launchers use (launcher-authz.js), so the
// renderer can't point git at an arbitrary folder. The set is listed asynchronously, once per call
// (this runs on a 20-second poll, so it never blocks main), and each folder's real path is resolved
// once per call. git runs the hardened way of issue #366 (git-hardening.js: a minimal environment,
// and every program the folder's config names emptied; branch-status.js). Every
// refusal and failure comes back as { ok: false, error, detail? } in that path's slot and the card
// says "status unavailable"; none is reported as clean.
// branch-status.js names the program 'git', as child_process.execFile would; main starts every helper
// by its resolved path through helper-programs (PR #323), so only git is passed on, by that path. A
// git that can't be found throws here, and branch-status.js turns the throw into a visible refusal.
// (S19, 2026-12-23: this handler named an `execFile` main.js never defined, so every request failed
// with "execFile is not defined" before git started, and every agent card said "status unavailable".)
function branchStatusExecFile(file, args, options, callback) {
  if (file !== 'git') throw new Error(`branch status runs only git, not ${String(file)}`);
  return helpers.execFile(helpers.path('git'), args, options, callback);
}
handleTrustedIpc('worktree-branch-status', async (worktrees) => {
  if (!Array.isArray(worktrees) || worktrees.length > BRANCH_STATUS_MAX_PATHS) {
    throw new Error(reportIpcRefusal('worktree-branch-status', `invalid-worktree-list (an array of at most ${BRANCH_STATUS_MAX_PATHS} paths)`));
  }
  const env = branchStatusGitEnv(process.env);
  return answerBranchStatus({
    listAuthorizedDirs: () => {
      let projectsRoot = null;
      try { projectsRoot = loadSettings().projectsRoot; }
      catch (e) { return { dirs: [], failures: [{ step: 'settings', detail: sliceWhole(String((e && e.message) || e), 300) }] }; }
      return listBranchStatusDirs({ projectsRoot, readdir: fs.promises.readdir, exists: fs.existsSync, execFile: branchStatusExecFile, env });
    },
    createAuthorizer: (listFn) => {
      const real = new Map();
      const inner = createLauncherAuthorizer({
        realpath: (p) => { if (!real.has(p)) { try { real.set(p, fs.realpathSync.native(p)); } catch (e) { real.set(p, e); } } const r = real.get(p); if (r instanceof Error) throw r; return r; },
        isDirectory: (p) => fs.statSync(p).isDirectory(),
        listAuthorizedDirs: listFn,
      });
      // A folder Remove is working on gets no Git call (PR #764, item d); its card says why.
      return { authorize: (p) => (folderBeingRemoved(p) ? { ok: false, reason: 'agent-being-removed' } : inner.authorize(p)) };
    },
    execFile: branchStatusExecFile,
    env,
  }, worktrees);
});

// Build a review diff for a worktree (this branch vs main, including uncommitted work) and
// write it to .agent-review.diff in that worktree so the read-only Reviewer can Read it —
// the Reviewer has no shell, so the launcher produces the diff for it (Blue Helm spec §2).
ipcMain.handle('review-diff', async (e, req) => {
  const refuse = (reason, detail) => refuseLaunch('Reviewer diff', reason, detail);
  const sender = launcherGate.assess(e);
  if (!sender.ok) return refuse(sender.reason);
  if (!isLaunchRequest(req, ['worktree', 'base'])) return refuse('invalid-request');
  const base = req.base === undefined ? 'main' : req.base;
  if (!validBranchName(base)) return refuse('invalid-branch-name');
  // Every git run here gets a minimal environment and config that stops git starting programs the
  // worktree's own config or attributes name (issue #366; app/git-hardening.js).
  const baseGitEnv = gitHardening.gitEnv(process.env);
  // Git checks the complete ref grammar too (main's #316 guard), on top of the branch-name rule.
  try { await runHelper('git', ['check-ref-format', '--allow-onelevel', base], { env: baseGitEnv, windowsHide: true }); }
  catch (error) {
    if (error && error.code === 1) return refuse('invalid-branch-name');
    return refuse('git-ref-check-failed', helperError(error));
  }
  const dir = launcherAuthorizer.authorize(req.worktree);
  if (!dir.ok) return refuse(dir.reason);
  // The worktree's filter and diff drivers, so each one's command can be emptied for the runs below.
  let gitEnv, names;
  try {
    names = await runHelper('git', ['-C', dir.dir, ...gitHardening.CONFIG_LIST_ARGS],
      { env: baseGitEnv, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    // A git older than 2.31 ignores the command-scope config without a word: refuse instead.
    if (!gitHardening.commandScopeApplied(names)) {
      return refuse('git-config-check-failed', 'git ignored its command-line config; git 2.31 or later is needed');
    }
    gitEnv = gitHardening.worktreeGitEnv(process.env, names);
  } catch (error) {
    return refuse('git-config-check-failed', helperError(error) + helperDetail(error));
  }
  // A review diff covers tracked files only, so untracked additions would be left out silently:
  // refuse and name them (up to five) so the operator can stage them and retry.
  const fileName = '.agent-review.diff';
  let untracked;
  try {
    const listing = await runHelper('git', ['-C', dir.dir, 'ls-files', '--others', '--exclude-standard', '-z'],
      { env: gitEnv, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    untracked = listing.split('\0').filter((name) => name && name !== fileName);
  } catch (error) {
    return refuse('git-untracked-check-failed', helperError(error));
  }
  if (untracked.length) {
    const names = untracked.slice(0, 5).map((name) =>
      JSON.stringify(name.length > 120 ? sliceWhole(name, 120) + '…' : name)).join(', ');
    return { ok: false, error: `Untracked files outside the review diff (${untracked.length}): ${names}. Stage them to include them, then retry.` };
  }
  let diff;
  try {
    diff = await runHelper('git', ['-C', dir.dir, 'diff', ...gitHardening.DIFF_SAFETY_ARGS, '--end-of-options',
      `refs/heads/${base}`, '--'], { env: gitEnv, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } catch (error) {
    return refuse('git-diff-failed', helperError(error));
  }
  // Issue #809: list the config again; a program setting added while the diff ran refuses it.
  try {
    const again = await runHelper('git', ['-C', dir.dir, ...gitHardening.CONFIG_LIST_ARGS],
      { env: baseGitEnv, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const changed = gitHardening.configAddedSince(names, again);
    if (changed) return refuse('git-config-changed', changed);
  } catch (error) {
    // A git failure has a code and stderr; a listing configAddedSince can't read has only a message.
    const detail = helperDetail(error) || (error && error.code === undefined && error.message ? `: ${boundedDetail(error.message)}` : '');
    return refuse('git-config-check-failed', helperError(error) + detail);
  }
  const file = path.join(dir.dir, fileName);
  if (!diff.trim()) return { ok: true, empty: true, fileName };
  // S94: the diff is a worker's output, so the Reviewer reads it through the Spotlighting marker:
  // delimited (never datamarked: it is code) by a tag the opening prompt names, each hidden character
  // shown as <U+XXXX> (not deleted: the committed code still holds it, so the Reviewer must see it),
  // with a trusted line before the block that tells the Reviewer to report each one. The notices go
  // back for the renderer to show in Logs.
  let marked;
  try { marked = spotlight.buildPrompt([spotlight.codeHiddenLine(diff), { untrusted: diff, source: 'code' }]); }
  catch (e) { return { ok: false, error: `Could not mark the review diff as untrusted: ${String((e && e.message) || e)}` }; }
  const saved = marked.text + '\n';
  try { fs.writeFileSync(file, saved, 'utf8'); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  const files = (diff.match(/^diff --git /gm) || []).length;
  // #477: the size of the file as written (UTF-8 bytes), not its length in UTF-16 code units.
  return { ok: true, fileName, files, bytes: Buffer.byteLength(saved, 'utf8'), tag: marked.tag, notices: marked.notices };
});

// ---- IPC: one-click launchers ----------------------------------------------
function equalLaunchPaths(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function listGitWorktrees(repo) {
  // #323: Git by its resolved full path, without a shell.
  const text = helpers.execFileSync(helpers.path('git'), ['worktree', 'list', '--porcelain', '-z'], {
    cwd: repo, encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  return text.split('\0\0').flatMap((record) => {
    const fields = record.split('\0');
    if (!fields[0].startsWith('worktree ') || fields.some((field) => field.startsWith('prunable'))) return [];
    return [{ path: path.normalize(fields[0].slice(9)), branch: fields.find((field) => field.startsWith('branch '))?.slice(7) }];
  });
}

function outputSandboxRoot(root, create) {
  const outputs = path.join(root, '.command-center', 'outputs');
  const controlDir = path.dirname(outputs);
  if (create) fs.mkdirSync(root, { recursive: true });
  for (const dir of [controlDir, outputs]) {
    if (create) {
      try { fs.mkdirSync(dir); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('invalid-outputs-root');
  }
  return outputs;
}

function listOutputSandboxes(root, role) {
  try {
    const outputs = outputSandboxRoot(root, false);
    return fs.readdirSync(outputs, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(outputs, entry.name))
      .filter((dir) => preparedSandboxes.roleOf(dir) === role);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// The scope is chosen in main. Directory membership is re-derived for each launch.
// `candidate` is the launch folder's canonical path (launcher-authz.js). `git worktree list` runs
// synchronously, so it is spared where it can't matter: a repository root needs no git call, and the
// repository whose name the folder or its parent carries (an old `<repo>-<task>` sibling, or an S73
// worktree under `<repo>-<hash>`) is listed first;
// the other repositories are listed only if that finds nothing, so a hand-made worktree elsewhere
// still launches.
// A Reviewer's page-report folder is checked in pty-start (resolvePtyWorkingDirectory, #325), not here.
function listLauncherAuthorizedDirs({ repoRootsOnly = false, sandboxRole = null } = {}, candidate = null) {
  const root = loadSettings().projectsRoot;
  if (sandboxRole) return listOutputSandboxes(root, sandboxRole);
  const dirs = [];
  // S73: real repositories only (their `.git` is a folder), the same rule as list-repos, so a linked
  // worktree sibling is never a repository root here; it is still authorized as its repo's worktree.
  const repos = listRealRepos(root);
  dirs.push(...repos);
  if (repoRootsOnly) return dirs;
  const isCandidate = (dir) => {
    if (typeof candidate !== 'string') return false;
    try { return equalLaunchPaths(fs.realpathSync.native(dir), candidate); } catch { return false; }
  };
  if (repos.some(isCandidate)) return dirs;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  // An old sibling `<repo>-<task>` carries the repo's name in its own folder name; an S73 worktree
  // (`<worktrees>/<repoKey>/<id>`, agent-storage.js) carries the repo's key as its parent's name.
  // Either only orders the git calls; membership is still decided by `git worktree list`.
  const folder = typeof candidate === 'string' ? fold(path.basename(candidate)) : '';
  const parent = typeof candidate === 'string' ? fold(path.basename(path.dirname(candidate))) : '';
  const likely = repos.filter((repo) => folder.startsWith(fold(path.basename(repo)) + '-')
    || parent === fold(agentStorage.repoKey(repo) || ''));
  for (const repo of [...likely, ...repos.filter((r) => !likely.includes(r))]) {
    let trees;
    try { trees = listGitWorktrees(repo).map((entry) => entry.path); }
    catch (error) {
      // Only the independently enumerated repository root is authorized; say why its worktrees refuse.
      sendMainLog(`Launcher: git worktree list failed for one repository (${helperError(error)}); its worktrees cannot launch`, 'error');
      continue;
    }
    dirs.push(...trees);
    if (trees.some(isCandidate)) return dirs;
  }
  return dirs;
}

// ---- FENCE COMPLETION: main-owned `pty-start` launch authority -------------------------------
// Same trust anchors as every other privileged surface (canonical ENTRY_URL + the late-bound
// trusted window), so this boundary is no weaker than the existing ones.
const CANONICAL_FENCE_HOOK = path.join(process.env.USERPROFILE || app.getPath('home'), '.claude', 'hooks', 'fence-write.js');
const TRACKED_FENCE_HOOK = path.join(SCRIPTS_DIR, 'hooks', 'fence-write.js');
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
// The deployed hook must be byte-identical to the hook THIS build ships. Computed once at startup
// from the tracked file; a missing tracked hook yields null, which makes every content comparison
// fail closed rather than silently accepting an arbitrary file named fence-write.js.
let trackedFenceHookSha = null;
try { trackedFenceHookSha = sha256File(TRACKED_FENCE_HOOK); }
catch (e) { tlog(`fence-policy: tracked hook unreadable — every fenced launch will refuse: ${(e && e.code) || 'error'}`); }

// MANAGED-POLICY REGISTRY PROBE. Presence of an organization policy key refuses; so does any answer
// this probe cannot establish positively.
//
// `reg query <key>` exits 1 for EVERY failure — absent key, access denied, anything else — and its
// stderr is localized, so neither the exit status nor the message distinguishes "absent" from
// "unreadable". (The previous probe treated every exit 1 as absent, so an access-denied key read as
// no policy at all.) Absence is therefore established POSITIVELY: list the key's PARENT, and a
// successful (exit 0) listing whose subkey lines do not name the child proves the child does not
// exist. Subkey lines are full registry paths, which are not localized, and value lines are indented.
// A child that exists but denies read still appears in its parent's listing, so it classifies as
// PRESENT. Any non-zero exit, spawn error or timeout on the parent throws: the resolver maps that to
// the visible refusal `resolve-managed-scope-unreadable`.
//
// "NO MATCHING LINE" IS NOT ENOUGH (re-review N2). A successful exit with empty, garbled or
// unexpectedly shaped output must not read as absence, so absence is accepted only from a listing
// RECOGNIZED as the exact parent's. Accepted structural forms (case-insensitive; trailing whitespace
// ignored):
//   * blank / whitespace-only line                          — ignored;
//   * header: the exact expanded parent path                — at most once, before any subkey line;
//   * value line: 4-space indent, name, 4 spaces, REG_<TYPE>, optional data
//                                                           — only after the header, before subkeys;
//   * direct subkey: `<exact parent>\<one segment, no further backslash>`.
// Any other non-blank line (grandchild, wrong parent, error text, a misplaced value line) makes the
// listing UNRECOGNIZED, and so does a listing with neither a header nor a subkey line. Unrecognized
// throws, which refuses upstream. The header is optional because whether reg.exe prints the key's own
// path when it has no values is not assumed; pty-start-authority-main.test.js records the real
// listing's shape.
const REGISTRY_HIVES = Object.freeze({ HKLM: 'HKEY_LOCAL_MACHINE', HKCU: 'HKEY_CURRENT_USER' });
const REG_VALUE_LINE = /^ {4}\S.*? {4}REG_[A-Z0-9_]+(?: {4}.*)?$/;
function probeManagedRegistryKey(key) {
  if (process.platform !== 'win32') return { present: false };
  const parts = String(key).split('\\');
  const hive = REGISTRY_HIVES[parts[0]];
  if (!hive || parts.length < 3 || parts.some((seg) => seg === '')) throw new Error('registry-probe-unsupported-key');
  const parentKey = parts.slice(0, -1).join('\\');
  const parentLine = [hive].concat(parts.slice(1, -1)).join('\\').toLowerCase();
  const childLine = [hive].concat(parts.slice(1)).join('\\').toLowerCase();
  const listing = helpers.execFileSync(helpers.path('reg'), ['query', parentKey], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024,
  });
  const unrecognized = () => new Error('registry-probe-unrecognized-listing');
  let headerSeen = false;
  let subkeys = 0;
  let present = false;
  for (const raw of String(listing).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (line === '') continue;
    const lower = line.toLowerCase();
    if (lower === parentLine) {
      if (headerSeen || subkeys > 0) throw unrecognized();
      headerSeen = true;
      continue;
    }
    if (REG_VALUE_LINE.test(line)) {
      if (!headerSeen || subkeys > 0) throw unrecognized();
      continue;
    }
    if (lower.startsWith(parentLine + '\\')) {
      const segment = lower.slice(parentLine.length + 1);
      if (segment === '' || segment.indexOf('\\') !== -1) throw unrecognized();
      subkeys += 1;
      if (lower === childLine) present = true;
      continue;
    }
    throw unrecognized();
  }
  if (!headerSeen && subkeys === 0) throw unrecognized();
  return { present: present };
}

const roleDefinitionResolver = createRoleDefinitionResolver({
  fsx: fs,
  homeDir: process.env.USERPROFILE || app.getPath('home'),
  probeRegistryKey: probeManagedRegistryKey,
});

const ptyStartAuthority = createPtyStartAuthority({
  assessSender: (e) => launcherGate.assess(e),
  // S10: the authority level is resolved right after classification, so a refused level (unknown, or
  // Maximum for a Claude pane) refuses before anything else runs, and the command reads the result.
  // Its one log line runs after the sender gate and carries only the validated level name and the
  // main-owned mode, never a renderer string.
  classify: (opts) => {
    const launch = classifyPtyLaunch(opts, {
      validRoles: VALID_ROLES, fencedRoles: FENCED_ROLES, validClis: new Set(Object.keys(AGENT_CMD)),
    });
    if (!launch || launch.ok !== true) return launch;
    const inputRefusal = ptyLaunchInputRefusal(opts, launch);
    if (inputRefusal) return { ok: false, reason: inputRefusal };
    const withAuthority = applyAuthority(launch, opts.authority);
    if (withAuthority.ok === true && withAuthority.authority !== null) {
      tlog(`pty-start: authority=${withAuthority.authority} permission-mode=${withAuthority.permissionMode || 'not-applied'}`);
    }
    return withAuthority;
  },
  resolveDefinition: (req) => roleDefinitionResolver.resolve(req),
  checkRoleTools: (role, tools) => readOnlyToolsDrift(role, tools),
  assertPolicy: (req) => assertFencedRoleDefinition({
    role: req.role,
    text: req.text,
    canonicalHookPath: CANONICAL_FENCE_HOOK,
    // #587: the interpreter the deployed role must name is the one helper-programs finds in its fixed
    // install folders, never PATH; null (not found) makes every fenced role refuse visibly.
    canonicalNodePath: (() => { const n = helpers.resolve('node'); return n && n.ok === true ? n.exe : null; })(),
    trackedHookSha256: trackedFenceHookSha,
    fsx: { existsSync: (p) => fs.existsSync(p), realpathSync: (p) => fs.realpathSync.native(p) },
    hashFile: sha256File,
    platform: process.platform,
  }),
  // Bounded visible refusal on the same main-error channel the launcher/nav refusals use — reason
  // CONSTANT only, never a path, prompt, environment value, or other renderer payload. It also
  // carries #524's role-tools line: main's role name and only plain tool names from the deployed
  // file (read-only-roles.js), never other file text.
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
// Both launchers check the sender and authorize the directory before resolving or spawning an
// executable. Review diff uses the same directory policy and its canonical directory result.
const launcherAuthorizer = createLauncherAuthorizer({
  realpath: (p) => fs.realpathSync.native(p),
  isDirectory: (p) => fs.statSync(p).isDirectory(),
  listAuthorizedDirs: listLauncherAuthorizedDirs,
});
// Pane start-up is the hot path: a match within 30 s of the last enumeration skips the per-repo
// `git worktree list`; a miss enumerates afresh (launcher-authz.js cacheMs).
const PTY_CWD_AUTH_CACHE_MS = 30 * 1000;
const ptyCwdAuthorizer = createLauncherAuthorizer({
  realpath: (p) => fs.realpathSync.native(p),
  isDirectory: (p) => fs.statSync(p).isDirectory(),
  listAuthorizedDirs: listLauncherAuthorizedDirs,
  cacheMs: PTY_CWD_AUTH_CACHE_MS,
});
const launcherIpc = createLauncherIpc({
  assessSender: (e) => launcherGate.assess(e),
  authorize: (p) => launcherAuthorizer.authorize(p),
  resolveVscode: () => helpers.resolve('code'),
  resolveTerminal: () => helpers.resolve('wt'),
  launch,
  // Bounded visible refusal on the same main-error channel the nav/%-path refusals use — reason
  // CONSTANT only, never the offending path.
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
ipcMain.handle('open-vscode', async (e, p) => launcherIpc.handleOpenVscode(e, p));
ipcMain.handle('open-terminal', async (e, p) => launcherIpc.handleOpenTerminal(e, p));
// Only ever hand http(s) URLs to the OS — never file:, vbscript:, etc. from terminal output.
// S06: trusted sender, then the Quick Links URL policy, then http(s) only (open-external-ipc.js).
const openExternalIpc = createOpenExternalIpc({
  assessSender: (e) => launcherGate.assess(e),
  validateUrl: validateQuickLinkUrl,
  openExternal: (url) => shell.openExternal(url),
  confirmTerminalLink: async (url) => {
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Open terminal link',
      message: 'Open this terminal link in your browser?',
      detail: url,
      buttons: ['Cancel', 'Open Link'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return result.response === 1;
  },
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
ipcMain.handle('open-external', async (e, url) => openExternalIpc.handleOpenExternal(e, url));
ipcMain.handle('open-terminal-link', (e, url) => openExternalIpc.handleOpenTerminalLink(e, url));

// S11 usage panel: plan usage saved by Claude Code's status line (usage/usage-statusline.js), read
// back as validated numbers only. One file per Windows user, shared by stable and dev copies.
// #593: the setup line names node by the absolute path helper-programs finds in its fixed install
// folders, never PATH; none found offers no line, and the panel and Logs say why (its reason).
const usageNode = helpers.resolve('node');
const usageIpc = createUsageIpc({
  assessSender: (e) => launcherGate.assess(e),
  statFile: (p) => fs.statSync(p),
  readFile: (p) => fs.readFileSync(p, 'utf8'),
  filePath: defaultUsageFilePath({ env: process.env, homedir: app.getPath('home'), platform: process.platform }),
  scriptPath: path.join(__dirname, 'usage', 'usage-statusline.js'),
  nodePath: usageNode && usageNode.ok === true ? usageNode.exe : null,
  nodeProblem: usageNode && usageNode.ok === true ? null : (usageNode && usageNode.reason) || null,
  // The dev copy never offers the statusLine setting (instance-profile.js: no Claude hooks).
  offerSetup: instanceProfile.claudeHooks === true,
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
ipcMain.handle('usage-read', (e) => usageIpc.handleRead(e));

// ---- IPC: S81, the brain tab's conversation from the Composer's event log (read-only) ----------
// Trusted sender only; the renderer sends nothing. Reads the newest part of the log S76 opened
// (composerRecovery.log), never writes it. app/composer/log-ipc.js.
const composerLogIpc = createComposerLogIpc({
  runStartedAt: MAKO_RUN_STARTED_AT,
  assessSender: (e) => launcherGate.assess(e),
  getLogFile: () => {
    const log = composerRecovery && composerRecovery.log;
    if (log && log.isReady()) return { file: log.file };
    return { reason: (composerRecovery && composerRecovery.readBack && composerRecovery.readBack.reason) || 'the event log is not open' };
  },
  statFile: (p) => fs.statSync(p),
  readBytes: (p, start, length) => {
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(length);
      const got = fs.readSync(fd, buf, 0, length, start);
      return buf.subarray(0, got);
    } finally {
      fs.closeSync(fd);
    }
  },
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
ipcMain.handle('composer-log-read', (e) => composerLogIpc.handleRead(e));

// ---- IPC: S82, "What Mako knows" (V9) and Topics (V13) ----------------------------------------
// Trusted sender only. Reads Blue's vault folder (the `vaultDir` setting, chosen only through the
// folder picker below: it is not in SETTING_KEYS, so save-settings can't set it) and writes only
// Mako/Topics/ and Mako/Topics.md in it. Links open only if vault-knows.js served them.
// app/composer/vault-knows.js, topics.js and knows-ipc.js.
const vaultKnows = createVaultKnows({
  fs,
  now: () => new Date(),
  getVaultDir: () => loadSettings().vaultDir || '',
  getRepoDecisionsFile: () => path.join(__dirname, '..', 'docs', 'DECISIONS.md'),
  // S48's project folder for this app's notes (issue #743): the `projects` map in vault-memory.json,
  // else AgentCommandCenter. Read on every panel load, so a config change shows without a restart.
  getProject: () => vaultProjectFromDefaultConfig(fs),
});
const vaultTopics = createTopics({
  fs,
  now: () => new Date(),
  openVault: () => vaultKnows.openVault(),
});
function saveVaultDir(dir) {
  const file = settingsPath();
  const current = readSettings(file);
  const settings = { ...(current ?? defaultSettings()), vaultDir: dir };
  if (!validSettingsShape(settings)) throw settingsError(settingsFile.MESSAGES.invalid(file));
  writeSettings(file, settings, !!current);
}
// ---- S84: the morning brief (7:30) and the evening summary (22:00) -----------------------------
// Fixed timed jobs, never a model (app/composer/daily-notes.js, docs/COMPOSER-BRIEFS.md). They read
// GitHub's public API with no token and S11's usage file, and write only Mako/Briefs/<date>.md and
// Mako/Summaries/<date>.md in the vault. A check runs at start-up and every minute, so a run missed
// while Mako was closed or the PC asleep runs late and says so.
const dailyUsageFile = defaultUsageFilePath({ env: process.env, homedir: app.getPath('home'), platform: process.platform });
// S91, issue #666: last week's 20 claims, drawn from the Composer's event log, for the summary's line.
const claimSample = createClaimSample({
  fs,
  logDir: () => path.join(app.getPath('userData'), 'composer'),
  sampleDir: () => path.join(app.getPath('userData'), 'composer', 'claim-samples'),
  log: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
const dailyNotes = createDailyNotes({
  fs,
  now: () => Date.now(),
  openVault: () => vaultKnows.openVault(),
  fetch: globalThis.fetch,
  readUsage: () => readUsageFile(fs, dailyUsageFile),
  claimSample: (now) => claimSample.line(now),
  // GitHub's waiting retry times, kept across a restart; in Mako's own data folder, never the vault.
  // Read at the first check, after the app is ready, when userData is final.
  retryFile: () => path.join(app.getPath('userData'), 'daily-notes-retries.json'),
  log: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
// Started in the one app.whenReady() handler and stopped in the one will-quit handler, above.
const knowsIpc = createKnowsIpc({
  assessSender: (e) => launcherGate.assess(e),
  knows: vaultKnows,
  topics: vaultTopics,
  daily: dailyNotes,
  // S82: each topic's sessions with their state as Mako's start-up read it from S76's recovery card
  // (no live panes yet then, so "pane gone" or "not started"; S80's pane wiring brings live states).
  // A card built from an unreadable log is named; a readable one with torn or corrupt records passes
  // their count, so a session missing from it isn't stated as "was not running".
  ledger: () => {
    const card = composerRecovery && composerRecovery.card;
    if (!card || !card.log || card.log.state !== 'ok') {
      return { ok: false, reason: (composerRecovery && composerRecovery.readBack && composerRecovery.readBack.reason) || 'the event log is not open' };
    }
    return { ok: true, tasks: card.tasks, problems: Array.isArray(card.log.problems) ? card.log.problems.length : 0 };
  },
  // Policy-checked in knows-ipc.js (isKnowsUrl): an obsidian://open?path= link to a served note, or
  // the fixed docs/DECISIONS.md URL; nothing else reaches the OS.
  openExternal: (url) => shell.openExternal(url),
  saveVaultDir,
  chooseFolder: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose your Mako vault folder', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  logRefusal: (line) => { tlog(line); if (win && !win.isDestroyed()) win.webContents.send('main-error', line); },
});
ipcMain.handle('knows-read', (e, what) => knowsIpc.handleRead(e, what));
ipcMain.handle('knows-search', (e, query) => knowsIpc.handleSearch(e, query));
ipcMain.handle('knows-open', (e, link) => knowsIpc.handleOpen(e, link));
ipcMain.handle('knows-choose-vault', (e) => knowsIpc.handleChooseVault(e));
ipcMain.handle('topics-phrase', (e, text) => knowsIpc.handlePhrase(e, text));
// ---- S18: the brain tab's right panel: the brief's own words and this week's merges -----------
// app/brain-right.js. Read-only, no arguments, trusted sender only. It reads the vault's
// Mako/Briefs note, this checkout's origin/main merges with git (no fetch) and, at most every 30
// minutes, GitHub's public API with no token; the merges are kept in S62's store (merge-history.js)
// beneath userData, so the list works with gh signed out and survives a restart.
let brainRight = null;
let brainReady = null;
handleTrustedIpc('brain-right-read', async () => {
  if (!brainRight) {
    brainRight = createBrainRight({
      fs,
      openVault: () => vaultKnows.openVault(),
      // execFile's own timeout ends a git that hangs (brain-right.js also stops waiting at 30 s).
      // The first read after a start lists every merge on main (brain-right.js fromGit, issue #877):
      // about 150 bytes each, so 32 MiB is far past the store's 5,000-merge cap.
      runGit: async (args) => (await runHelper('git', args, { cwd: __dirname, windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 })).trim(),
      fetch: globalThis.fetch,
      store: createMergeHistoryStore({ userDataDir: app.getPath('userData') }),
      // A source that can't be read is shown in the panel itself, by name and reason, and on
      // stdout. It is not sent to the Logs tab: a "REFUSED" line there is a main-error, and a
      // checkout with no origin/main (CI's, for one) is a state the panel already names.
      log: (line) => console.log(line),
    });
  }
  // S18: the PRs marked ready (brain-ready.js), from GitHub's public API with no token, at most
  // every 10 minutes; PR state and labels only, never a PR's body. The reply never waits for that
  // read: peek() answers with the list as it stands and reads in the background, so a slow or failed
  // GitHub read never holds back the brief and the merges (the list shows at the next refresh).
  if (!brainReady) brainReady = createBrainReady({ fetch: globalThis.fetch, log: (line) => console.log(line) });
  const ready = brainReady.peek();
  const right = await brainRight.read();
  return Object.assign({}, right, { ready });
});

// ---- S98: the brain map: your projects' files as stars, read only -----------------------------
// app/brain-map.js. Trusted sender only. It lists git-tracked files, vault notes and plain folders' names of the folders
// Blue picked in main's own folder window, returns the text of a file on that list, and writes only
// brain-map.json beside settings.json.
let brainMap = null;
function theBrainMap() {
  if (!brainMap) {
    brainMap = createBrainMap({
      fs,
      stateFile: path.join(app.getPath('userData'), 'brain-map.json'),
      execFile: (file, args, options, callback) => {
        if (file !== 'git') throw new Error(`the brain map runs only git, not ${String(file)}`);
        return helpers.execFile(helpers.path('git'), args, options, callback);
      },
      getVaultDir: () => loadSettings().vaultDir || '',
      chooseFolder: async () => {
        const r = await dialog.showOpenDialog(win, { title: 'Choose a project folder for the map', properties: ['openDirectory'] });
        return r.canceled ? null : r.filePaths[0];
      },
    });
  }
  return brainMap;
}
handleTrustedIpc('brain-map-data', () => theBrainMap().data());
handleTrustedIpc('brain-map-save', (state) => theBrainMap().save(state));
handleTrustedIpc('brain-map-file', (id) => theBrainMap().file(id));
handleTrustedIpc('brain-map-add-folder', () => theBrainMap().addFolder());
handleTrustedIpc('brain-map-relink', (id) => theBrainMap().relink(id));

// ---- IPC: ABlueAgent GitHub token (S06; safeStorage, same rules as the Gemini key) ---------------
// Trusted sender only. The renderer can learn whether a token is stored and save or clear one; the
// plaintext never travels back. Only a ghp_/github_pat_ shaped value is accepted, and no value is
// ever logged or echoed in an error.
ipcMain.handle('get-agent-token-status', (e) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  return { ok: true, hasToken: agentGitToken !== null, available: safeStorage.isEncryptionAvailable(), loadIssue: agentGitTokenLoadIssue };
});
ipcMain.handle('set-agent-token', (e, token) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  // S31: invisible characters are removed first, and a refusal says why without echoing the token.
  const norm = normalizeAgentToken(token);
  if (!norm.ok) return { ok: false, error: `not a GitHub token: ${norm.reason}` };
  const t = norm.token;
  if (!isAgentToken(t)) return { ok: false, error: 'not a GitHub token' };
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'safeStorage encryption not available on this system' };
  // The renderer shows and logs the returned refusal once.
  const refuse = (action, category) => ({ ok: false, error: `could not ${action} (${category})` });
  let s;
  try { s = loadSecure(); }
  catch (err) { return refuse('read secure.json', secureStoreReason(err)); }
  try { s.agentGitTokenEnc = safeStorage.encryptString(t).toString('base64'); }
  catch (err) {
    const code = secureStoreReason({ code: err?.code });
    const fallback = err?.name === 'TypeError' ? 'invalid encryption input' : 'safeStorage error';
    return refuse('encrypt the token', code === 'unknown error' ? fallback : code);
  }
  try { saveSecure(s); }
  catch (err) {
    const category = secureStoreReason(err);
    return refuse('save secure.json', category === 'not a JSON object' ? 'invalid write input' : category);
  }
  agentGitToken = t;
  agentGitTokenLoadIssue = null;
  tlog(`[agent-git] ABlueAgent token stored; new agent panes push as ABlueAgent${norm.removed ? ` (${norm.removed} invisible or space character(s) removed)` : ''}`);
  return { ok: true };
});
ipcMain.handle('clear-agent-token', (e) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  const refuse = (action, category) => {
    const error = `could not ${action} (${category})`;
    tlog(`[agent-git] token clear refused: ${error}`, 'error');
    return { ok: false, error };
  };
  let s;
  try { s = loadSecure(); }
  catch (err) { return refuse('read secure.json', secureStoreReason(err)); }
  delete s.agentGitTokenEnc;
  try { saveSecure(s); }
  catch (err) {
    const category = secureStoreReason(err);
    return refuse('save secure.json', category === 'not a JSON object' ? 'invalid write input' : category);
  }
  agentGitToken = null;
  agentGitTokenLoadIssue = null;
  tlog('[agent-git] ABlueAgent token cleared; new agent panes use your own git login');
  return { ok: true };
});
let agentTokenMissingNoticeSent = false;

// ---- S08: session memory ---------------------------------------------------------------------
// Main-owned record of each Claude pane's session ID, role and worktree (app/session-memory.js).
// It never gates a launch: a refused read or write is logged and shown once per reason on the
// visible error channel, and the pane still starts.
let sessionMemoryStore = null;
let sessionMemoryLease = null;
// S76: { log, readBack, card } from composerStartup; S77 builds its adapters on `log`, S81 draws `card`.
let composerRecovery = null;
function sessionMemory() {
  if (!sessionMemoryStore) sessionMemoryStore = sessionMemoryMod.createSessionMemoryStore({ userDataDir: app.getPath('userData') });
  return sessionMemoryStore;
}
const sessionMemoryNoticesSent = new Set();
function noteSessionMemory(res) {
  if (res && res.ok) return;
  const reason = (res && res.reason) || 'session-memory-failed';
  const cause = res && res.cause ? ` (cause: ${res.cause})` : '';
  tlog(`[session-memory] refused [${reason}]${cause}`);
  // Counted as sent only once it reaches a window, so a refusal at startup shows on the next one.
  if (sessionMemoryNoticesSent.has(reason) || !win || win.isDestroyed()) return;
  sessionMemoryNoticesSent.add(reason);
  const R = sessionMemoryMod.REASON;
  const detail = reason === R.PROFILE_BUSY
    ? 'Another Mako process owns this profile’s session records. Close it, then reopen this window to use session history and Resume.'
    : reason === R.PROFILE_LOCK_FAILED
      ? 'Mako could not lock session-memory-lock.sqlite in its settings folder, so session history and Resume are off for this run. Check that the folder is writable, then restart Mako.'
      : reason === R.FULL
        ? `The session store holds ${sessionMemoryMod.MAX_RECORDS} open sessions. Close finished panes so recording can resume.`
        : `Claude session IDs are not being recorded (${sessionMemoryMod.FILENAME} in Mako's settings folder).`;
  win.webContents.send('main-error', `Session memory refused [${reason}]${cause}: ${detail}`);
}
function sessionMemoryResult(fn) {
  return sessionMemoryLease?.ok
    ? fn()
    : { ok: false, reason: sessionMemoryLease?.reason ?? sessionMemoryMod.REASON.PROFILE_LOCK_FAILED,
      ...(sessionMemoryLease?.cause ? { cause: sessionMemoryLease.cause } : {}) };
}
// Refusals are visible while PTY launch and cleanup can still finish.
function sessionMemoryCall(fn) {
  try {
    const res = sessionMemoryResult(fn);
    noteSessionMemory(res);
    return res;
  } catch (e) {
    // An unexpected throw is a refusal like any other: logged with a bounded cause and shown once.
    const res = { ok: false, reason: 'session-memory-failed', cause: sessionMemoryMod.errorCause(e) };
    noteSessionMemory(res);
    return res;
  }
}
// paneId -> the main-minted session ID of the Claude pane running in it.
const paneSessions = new Map();
// `expected`, when given, is the session owned by the exiting process.
function stopPaneSession(id, reason, expected) {
  const sid = paneSessions.get(id);
  if (!sid || (expected !== undefined && sid !== expected)) return;
  paneSessions.delete(id);
  sessionTouchedAt.delete(sid);
  sessionMemoryCall(() => sessionMemory().recordStop(sid, reason));
}

// ---- S09: Resume or Start fresh ----------------------------------------------------------------
// The renderer asks once at startup what to offer, and says when Blue chose Start fresh or dismissed
// a row. Trusted sender only. Resume itself goes through pty-start (`resumeSessionId`), where
// session-resume.js checks it against this same offer.
// Windows paths compare case-insensitively, after resolving `.`/`..` (no symlinks are followed here;
// the spawn folder and the recorded folder are both the folder pty-start used).
function sameResumeFolder(a, b) {
  const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return fold(a) === fold(b);
}
ipcMain.handle('session-resume-offer', (e) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  const offer = sessionMemoryCall(() => sessionMemory().resumeOffer());
  if (!offer || offer.ok !== true) return { ok: false, error: sessionResume.REASON.OFFER_UNREADABLE };
  const running = new Set(paneSessions.values());
  const rows = sessionResume.offerView(offer.records.filter((r) => !running.has(r.sessionId)), {
    fencedRoles: FENCED_ROLES,
    exists: (p) => fs.existsSync(p),
  });
  tlog(`[session-memory] resume offer: ${rows.length} pane(s)`);
  return { ok: true, rows, retentionDays: sessionResume.DEFAULT_RETENTION_DAYS };
});
ipcMain.handle('session-resume-dismiss', (e, sessionId) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  const res = sessionMemoryCall(() => sessionMemory().markOffered(sessionId));
  return res && res.ok ? { ok: true } : { ok: false, error: (res && res.reason) || 'session-memory-failed' };
});

// ---- S46: session hygiene ----------------------------------------------------------------------
// Each recorded Claude session's owner, state, done-when and idle time (app/session-hygiene.js).
// Finished sessions archive themselves here too, so a Mako left running for days still archives
// them. Trusted sender only. `day` is the local calendar day, so the renderer shows the idle list
// once a day.
ipcMain.handle('session-hygiene-list', (e) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  const archived = sessionMemoryCall(() => sessionMemory().archiveFinished());
  if (!archived || archived.ok !== true) return { ok: false, error: (archived && archived.reason) || 'session-memory-failed' };
  if (archived.archived) tlog(`[session-hygiene] archived ${archived.archived} finished session(s)`);
  const rows = sessionHygiene.view(archived.records);
  const idle = sessionHygiene.idleRows(rows);
  return { ok: true, rows, idle, idleDays: sessionHygiene.IDLE_DAYS, day: sessionHygiene.dayKey(new Date()) };
});
ipcMain.handle('session-hygiene-done-when', (e, sessionId, text) => {
  const g = launcherGate.assess(e);
  if (!g.ok) return { ok: false, error: g.reason };
  // Input refusals are shown on the row. Only a store failure needs the shared warning.
  const INPUT_REFUSALS = [sessionMemoryMod.REASON.BAD_DONE_WHEN, sessionMemoryMod.REASON.UNKNOWN_SESSION, sessionMemoryMod.REASON.BAD_SESSION_ID];
  let res;
  try { res = sessionMemoryResult(() => sessionMemory().setDoneWhen(sessionId, text)); }
  catch (err) { res = { ok: false, reason: 'session-memory-failed', cause: sessionMemoryMod.errorCause(err) }; }
  if (res.ok) return { ok: true };
  if (INPUT_REFUSALS.includes(res.reason)) tlog(`[session-hygiene] done-when refused [${res.reason}]`);
  else noteSessionMemory(res);
  return { ok: false, error: res.reason };
});
// S46: a session's last activity: the last input that reached its pane (typing, a pasted or spoken
// prompt; every ordinary input route converges on pty-write). Recorded here rather than from the
// pane's output so the pinned pty-start handler (launcher-fence-invariant.test.js) stays unchanged.
// Written at most once an hour per session.
const SESSION_TOUCH_MS = 60 * 60 * 1000;
const SESSION_TOUCH_RETRY_MS = 5 * 60 * 1000;
const sessionTouchedAt = new Map();
function touchPaneSession(id) {
  const sid = paneSessions.get(id);
  if (!sid) return;
  const t = Date.now();
  const last = sessionTouchedAt.get(sid);
  if (last !== undefined && t - last < SESSION_TOUCH_MS) return;
  const res = sessionMemoryCall(() => sessionMemory().touch(sid));
  // A failed write is tried again after 5 minutes, not an hour, and not on every keystroke.
  sessionTouchedAt.set(sid, res && res.ok ? t : t - SESSION_TOUCH_MS + SESSION_TOUCH_RETRY_MS);
}

// ---- IPC: in-app terminals (node-pty + xterm.js) ---------------------------
// Each renderer terminal pane gets a real ConPTY here: PowerShell spawned in the
// worktree, optionally running the chosen agent CLI, with bytes streamed both ways.
// This is what makes agents run *inside* the Command Center window.
const PTY_LAUNCH_FIELDS = new Set([
  'cwd', 'cli', 'agent', 'role', 'authority', 'resumeSessionId', 'model', 'effort', 'initialPrompt',
  'videoScout', 'videoUrl', 'videoModel', 'mediaResolution', 'analysisMode', 'startOffset',
  'endOffset', 'sliceRanges', 'analysisFocus', 'cols', 'rows',
]);
const MAX_PTY_WRITE_BYTES = 64 * 1024;
function validPtySize(cols, rows) {
  return Number.isInteger(cols) && cols >= 1 && cols <= 500
    && Number.isInteger(rows) && rows >= 1 && rows <= 300;
}

function ptyLaunchInputRefusal(opts, launch) {
  if (Object.keys(opts).some((key) => !PTY_LAUNCH_FIELDS.has(key))) return 'unknown-launch-field';
  const { cwd, cols = 80, rows = 24, model, effort, initialPrompt } = opts;
  if (!validPtySize(cols, rows)) return 'invalid-terminal-size';
  if (cwd !== undefined && (typeof cwd !== 'string' || cwd.length > 4096
    || !path.isAbsolute(cwd) || /[\x00-\x1f\x7f]/.test(cwd))) return 'invalid-working-directory';
  // Issue #394: refused at classification, so no pty-start route (the fenced-role check included)
  // resolves a network or device path.
  if (cwd !== undefined && isNetworkOrDevicePath(cwd)) return 'network-path';
  if (model !== undefined && !VALID_MODELS.has(model)) return 'invalid-launch-model';
  if (effort !== undefined && !VALID_EFFORTS.has(effort)) return 'invalid-launch-effort';
  if (initialPrompt !== undefined && (typeof initialPrompt !== 'string' || initialPrompt.length > 4096
    || initialPrompt.includes('\0') || (initialPrompt && launch.kind !== LAUNCH_KIND.ROLE))) {
    return 'invalid-initial-prompt';
  }
  return null;
}

// Each failure has its own bounded reason (the caller prefixes `cwd-`), so a settings, home-folder or
// authorizer fault is not reported as a bad folder.
function resolvePtyWorkingDirectory(cwd, launch) {
  if (cwd === undefined) {
    let home;
    try { home = fs.realpathSync.native(process.env.USERPROFILE || app.getPath('home')); }
    catch { return { ok: false, reason: 'home-unresolved' }; }
    let isDir = false;
    try { isDir = fs.statSync(home).isDirectory(); } catch { isDir = false; }
    return isDir ? { ok: true, dir: home } : { ok: false, reason: 'home-not-a-directory' };
  }
  let permitted;
  try { permitted = ptyCwdAuthorizer.authorize(cwd); }
  catch { return { ok: false, reason: 'authorization-failed' }; }
  if (permitted.ok || launch.role !== 'reviewer' || permitted.reason !== 'not-authorized') return permitted;
  // Page-report handoff creates a separate main-owned sandbox for Reviewer. With no outputs folder
  // (or no readable settings) there is no such sandbox, so the authorizer's refusal stands.
  let outputs;
  try { outputs = fs.realpathSync.native(path.join(loadSettings().projectsRoot, '.command-center', 'outputs')); }
  catch { return permitted; }
  let report;
  try { report = fs.realpathSync.native(cwd); } catch { return { ok: false, reason: 'unresolved-path' }; }
  try {
    if (!sameResumeFolder(path.dirname(report), outputs) || !path.basename(report).startsWith('page-report-')) return permitted;
    if (preparedReviewerDirs.has(report)) return { ok: true, dir: report };
    const history = sessionMemoryCall(() => sessionMemory().list());
    if (history.ok && history.records.some((r) => r.role === 'reviewer' && sameResumeFolder(r.worktree, report))) {
      return { ok: true, dir: report };
    }
    return permitted;
  } catch {
    return { ok: false, reason: 'reviewer-check-failed' };
  }
}

function refusePty(channel, reason) {
  reportIpcRefusal(channel, reason);
  return { ok: false, error: reason };
}

// S80 part 2, step 3b: a Composer lane's pane. The dispatch core's Claude adapter asks `lanes` for a
// pane; main sends the window only the request's id (`composer-lane-open`), and the renderer calls
// pty-start naming it, with nothing but the terminal size. lane-pty-start.js checks the sender,
// claims the request once, builds the opts in main (lane-pty-opts.js) and starts the pane through
// startPtyPane below, so every check an ordinary pane passes runs on those opts too. The core that
// calls lanes.launch is composerApp below, started by the Composer pane (composerPane below, S80 part
// 2c; #733 merged without a launch line), which is off unless settings.json says "composerPaneOn": true.
const lanes = createLaneLauncher({
  requestPane: (msg) => {
    if (!win || win.isDestroyed()) return { ok: false, reason: 'no window to open it in' };
    // S10: Maximum never runs a Claude agent on this PC (authority-level.js), so a lane is refused
    // here at once by name, never sent to the window, which would route it to a cloud session.
    let level = null;
    try { level = loadSettings().authority; } catch { return { ok: false, reason: 'the authority level could not be read' }; }
    if (level === 'maximum') return { ok: false, reason: 'Maximum: no local Claude pane for a Composer lane' };
    win.webContents.send('composer-lane-open', msg);
    return { ok: true };
  },
});
// S80 part 2, step 4a: the adapter's write and status on a lane's pane, and only on panes
// lane-pty-start.js started for a lane (composer/lane-pane-calls.js). The write goes through the
// one production PTY write primitive, so the admission budget's direct-input block holds; the status
// is pane-status's own view, mapped onto the dispatch contract's states.
const lanePaneCalls = createLanePaneCalls({
  readStore: (paneId, since) => laneReceiptStore().read(paneId, since),
  writeDirect: (paneId, data) => {
    const res = admissionPtyBoundary.writeDirect(paneId, data);
    if (res && res.ok) touchPaneSession(paneId);
    return res;
  },
  viewFor: (paneId) => (paneStatus.registry ? paneStatus.registry.viewFor(paneId) : null),
  eventAt: (paneId) => { const s = paneStatus.registry && paneStatus.registry.stats().panes.find((x) => x.paneId === paneId); return s ? s.lastEventAt : null; },
  log: tlog,
});
const lanePtyStart = createLanePtyStart({
  lanes,
  onStarted: (paneId, fields) => lanePaneCalls.noteLanePane(paneId, fields),
  senderRefusal: (e) => ipcSenderRefusal('pty-start', e),
  repoDir: (name) => (railRepoNames().includes(name) ? path.join(loadSettings().projectsRoot, name) : null),
  validRoles: VALID_ROLES,
  fencedRoles: FENCED_ROLES,
  start: startPtyPane,
  // Per-lane worktrees come with S80 part 2b; until then every lane is refused by name.
  worktrees: false,
  log: (line) => tlog(line, 'error'),
});
// S80 part 2, step 3c: the one Composer, built from the launcher above (composer/composer-app.js):
// LLM Guard on the injection detector and the masker, the dispatch core with `launch: lanes.launch`,
// and the dispatch pipe serving only that core. Nothing builds or starts it at Mako's start-up:
// composerApp.start() is called only when the Composer pane is about to start (composer/composer-pane.js,
// S80 part 2c; #733 merged without a launch line; composerPane below starts it, off by default). Step 4a wires the write path and the pane's state (lanePaneCalls above), and
// step 4b the receipt read (laneReceiptStore below; each lane pane's MAKO_RECEIPT_FILE and Stop hook
// come from laneReceiptPart in startPtyPane).
function composerEventKind(event) {
  const k = event && (event.kind || event.type);
  return typeof k === 'string' && /^[a-z][a-z0-9_.-]{0,39}$/.test(k) ? k : 'unnamed';
}
// S80 part 2, step 4b: a lane pane's receipt (composer/lane-receipt.js, receipt-hook.js). The hook is
// read once at start-up and runs from a copy in user data, as the connected-apps guard does: Claude
// Code's node can't read a file inside the packaged app, and an edit to the tracked file while Mako
// runs can't change the hook a worker uses. Missing or unreadable: every lane's launch refuses
// visibly (lane-receipt-failed, with the reason in Logs), never a worker whose receipt can't arrive.
const RECEIPT_HOOK = path.join(__dirname, 'composer', 'receipt-hook.js');
let receiptHookSource = null;
let receiptHookSourceError = null;
try { receiptHookSource = fs.readFileSync(RECEIPT_HOOK); }
catch (error) { receiptHookSourceError = (error && error.code) || 'error'; }
let receiptHookCopy = null;
function laneReceiptsDir() { return path.join(app.getPath('userData'), RECEIPTS_FOLDER); }
function receiptHookPath() {
  if (receiptHookCopy && fs.existsSync(receiptHookCopy)) return receiptHookCopy;
  if (!receiptHookSource || !receiptHookSource.length) throw new Error(`receipt-hook.js could not be read at start-up (${receiptHookSourceError || 'empty'})`);
  const dir = path.join(app.getPath('userData'), 'mako-receipt-hook');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `receipt-hook-${crypto.randomBytes(8).toString('hex')}.js`);
  fs.writeFileSync(file, receiptHookSource, { flag: 'wx' });
  receiptHookCopy = file;
  return file;
}
// startPtyPane's receipt part: for a lane's pane only (an unfenced role pane with a tier), the role
// definition with the receipt Stop hook and the tier's worker deny rules added to its one --settings
// (every hook and rule already there kept) and the
// pane's MAKO_RECEIPT_FILE for buildPtyEnv. A record left from an earlier run under the same pane id
// is removed first. Any other pane gets its definition back unchanged and no receipt file.
function laneReceiptPart(lane, launch, id, definition) {
  if (!lane) return { ok: true, definition, env: undefined };
  if (launch.kind !== LAUNCH_KIND.ROLE || launch.fenced === true || launch.videoScout === true) return { ok: false, reason: 'lane-receipt-not-a-worker' };
  if (lane.tier !== 1 && lane.tier !== 2 && lane.tier !== 3) return { ok: false, reason: 'lane-tier-missing' };
  try {
    const node = helpers.resolve('node');
    if (!node || node.ok !== true) throw new Error(`node was not found (${(node && node.reason) || 'no reason'})`);
    const dir = laneReceiptsDir();
    fs.mkdirSync(dir, { recursive: true });
    const r = laneReceiptLaunch({ receiptsDir: dir, paneId: id, nodePath: node.exe, hookPath: receiptHookPath() });
    for (const old of [r.file, brainFileFor(r.file)]) { try { fs.unlinkSync(old); } catch (error) { if (!error || error.code !== 'ENOENT') throw error; } }
    // The lane's tier picks its worker's deny rules (dispatch-policy.js workerDenyRules): the
    // safe-phrase file for every tier, and the sensitive paths for Tier 1 and 2.
    const settings = withDenyRules(
      withStopHook(definition && definition.settings ? definition.settings : undefined, r.settings),
      workerDenyRules(lane.tier));
    return { ok: true, definition: { ...(definition || { ok: true, roleArg: null }), settings }, env: r.env };
  } catch (error) {
    tlog(`[composer] lane receipt refused: ${boundedDetail(`${(error && error.name) || 'Error'}: ${(error && error.message) || 'no message'}`)}`, 'error');
    return { ok: false, reason: 'lane-receipt-failed' };
  }
}
// S80, V14 "Metrics": a lane's tokens so far, from Claude Code's own session record. Only the number
// leaves lane-tokens.js; when there is none, Logs say why by a fixed code.
const laneTokens = laneTokenCounter({ env: process.env, home: () => app.getPath('home'), log: (line) => tlog(line, 'error') });
// The receipt store reads only a lane pane's own file (receipt-store.js), made on first use, since
// userData is set only after app ready.
let laneReceiptStoreInstance = null;
function laneReceiptStore() {
  if (!laneReceiptStoreInstance) {
    laneReceiptStoreInstance = createReceiptStore({
      fs,
      fileFor: (paneId) => (lanePaneCalls.isLanePane(paneId) ? receiptFileFor(laneReceiptsDir(), paneId) : null),
    });
  }
  return laneReceiptStoreInstance;
}
// S80 part 3: Pause all and the Composer's own pause are one (composer/pause-link.js).
const pauseLink = createPauseLink({
  composerOn: () => composerPaneIsOn(loadSettings()),
  core: () => composerApp.core(),
  readBack: () => composerRecovery && composerRecovery.readBack,
  append: (event) => (composerRecovery && composerRecovery.log ? composerRecovery.log.append(event) : { ok: false, reason: 'the event log is not open' }),
  savedPause: () => loadSettings().uiPausedSince,
  resumed: () => { composerPane.resumed(); },
  send: (state) => { if (win && !win.isDestroyed()) win.webContents.send('composer-paused', state); },
  log: (line) => tlog(line, 'error'),
});
// S80 part 3: Blue's Pause all and Resume all clicks reach the Composer, and the window reads its real
// state as it opens. Sender checked first; pauseLink.set takes only true or false.
handleTrustedIpc('composer-pause-set', (on) => pauseLink.set(on));
handleTrustedIpc('composer-pause-state', () => pauseLink.state());
const composerApp = createComposerApp({
  net: nodeNet,
  platform: process.platform,
  log: (line) => tlog(line, 'error'),
  makeGuard: () => createLlmGuard({
    detector: createInjectionDetector({ spawnImpl: helpers.spawn, scriptPath: path.join(__dirname, 'composer', 'llm-guard', 'detector-child.js') }),
    masker: createSecretMasker(),
  }),
  getEventLog: () => (composerRecovery && composerRecovery.log
    ? { log: composerRecovery.log, records: (composerRecovery.readBack && composerRecovery.readBack.records) || [] }
    : null),
  getSafePhrase,
  paneCalls: { write: lanePaneCalls.write, status: lanePaneCalls.status, readReceipt: lanePaneCalls.readReceipt },
  launch: (req) => lanes.launch(req),
  mintSessionId: () => crypto.randomUUID(),
  laneTokens,
  fencedRoles: FENCED_ROLES,
  repos: railRepoNames,
  buildMode: (repo) => getBuildModeStore().effective(repo),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // Until S81 draws them in the brain tab, Logs name each warning and event by its kind only: their
  // text can quote a worker, so it stays in the Composer's event log, never in Logs.
  notify: (event) => tlog(`[composer] LLM Guard: ${composerEventKind(event)}`, 'error'),
  onEvent: (event) => { tlog(`[composer] event: ${composerEventKind(event)}`); pauseLink.onCoreEvent(event); },
  startPaused: () => pauseLink.startPaused(), lastState: lanePaneCalls.lastState,
  onNotDelivered: () => tlog('[composer] a brief was not delivered (the event log has the details)', 'error'),
  // S80 part 2, step 4: the lane watch's tick (composer-app.js WATCH_TICK_MS), only while the Composer
  // runs; unref'd, so it never keeps Mako open.
  watchTimer: {
    set: (fn, ms) => { const h = setInterval(fn, ms); if (h && typeof h.unref === 'function') h.unref(); return h; },
    clear: (h) => clearInterval(h),
  },
  onWorkerQuestion: (event) => workerQuestionAlert.observe(event),
});
// S80 part 2, step 5: LLM Guard's "Try again" button and the warning's state, each on its own fixed
// IPC call (never the name a warning's action carries: guard.js DETECTOR_DOWN_ACTION's `call` is a
// label, not a channel). Neither takes an argument from the renderer.
handleTrustedIpc('composer-detector-retry', () => composerApp.retryDetector());
handleTrustedIpc('composer-detector-status', () => composerApp.detectorStatus());
// S97: Blue opens a worker's held words on the card, its own fixed IPC call (sender checked first).
// composerApp.openHeld checks both fields; the words go to this window only, never to the Composer.
handleTrustedIpc('composer-open-held', (input) => composerApp.openHeld(input));
// S80 part 2: Blue's approval from the plan card, its own fixed IPC call (sender checked first).
// composerApp.approve checks every field and answers a refusal; nothing draws the card yet (S81).
handleTrustedIpc('composer-approve', (input) => composerApp.approve(input));
// S80 part 2c (d): a worker's questions (composer/worker-wiring.js) and Blue's answer, each its own
// fixed IPC call (sender checked first). The question is the worker's text: data for the card, never
// logged. composerApp checks the answer's fields; brain-conversation.js draws the card.
handleTrustedIpc('composer-questions-read', () => composerApp.workers.questions());
handleTrustedIpc('composer-question-answer', (input) => composerApp.workers.answer(input));
// S80 part 2c (a): the one Composer pane (composer/composer-pane.js decides and restarts,
// composer/composer-pane-host.js prepares and spawns). Off unless settings.json holds
// "composerPaneOn": true. Its pane is not in `ptys`, so no pty-write from the window reaches it:
// Send is part (b). Its output goes to the window as pty-data, which nothing draws yet.
let composerRoleSource = null;
let composerRoleError = null;
try { composerRoleSource = fs.readFileSync(path.join(__dirname, 'composer', 'composer.md')); }
catch (error) { composerRoleError = (error && error.code) || 'error'; }
const composerPaneHost = createComposerPaneHost({
  fs, composerDir: path.join(__dirname, 'composer'), roleSource: composerRoleSource, roleSourceError: composerRoleError,
  userDataDir: () => app.getPath('userData'), makoDir: () => path.join(__dirname, '..'),
  vaultDir: () => loadSettings().vaultDir || '',
  resolveNode: () => helpers.resolve('node'), resolveClaude: () => helpers.resolve('claude'),
  randomHex: () => crypto.randomBytes(8).toString('hex'), reserveId: () => 'pty' + (++nextPaneId),
  buildEnv: (dispatchEnv) => buildPtyEnv({ baseEnv: process.env, fencedRole: false, videoScout: false, paneStatusEnv: {}, composerDispatch: dispatchEnv }),
  spawn: (exe, args, opts) => pty.spawn(exe, args, opts),
  track: (id, child) => child.onData((data) => { if (win && !win.isDestroyed()) win.webContents.send('pty-data', { id, data }); }),
  // As finishPendingPaneKill: the tree kill first, then the pane's own kill, a failure logged,
  // and skipped when the pane's exit arrived first (isAlive false).
  killTree: (child, isAlive) => processTree.killTree(child.pid, () => {
    if (!isAlive()) return;
    try { child.kill(); } catch (error) { tlog(`[composer] the Composer pane could not be ended (${(error && error.code) || 'error'})`, 'error'); }
  }),
  exited: (id, code) => composerPane.onExit(id, code),
  replyEnded: (id, file) => { composerReplies.ended(file); },
  log: (line) => tlog(line, 'error'),
});
// S80 part 2c (f): the Composer's replies, from its own Stop hook (composer/reply-hook.js), into its
// event log as `message` records from `composer`, which the brain tab draws (brain-conversation.js).
// Reads nothing while no Composer pane runs (replyFile() is null).
const composerReplies = createReplyWatch({
  fs, file: () => composerPaneHost.replyFile(),
  append: (event) => (composerRecovery && composerRecovery.log ? composerRecovery.log.append(event) : { ok: false, reason: 'the event log is not open' }),
  log: (line) => tlog(line, 'error'),
});
const COMPOSER_REPLY_TICK_MS = 1000;
setInterval(() => { composerReplies.check(); }, COMPOSER_REPLY_TICK_MS).unref();
const composerPane = createComposerPane({
  readSettings: () => loadSettings(), composerApp, platform: process.platform,
  reservePaneId: () => composerPaneHost.reservePaneId(), mintSessionId: () => crypto.randomUUID(),
  prepare: () => composerPaneHost.prepare(), startPane: (req) => composerPaneHost.startPane(req),
  endPane: (id) => composerPaneHost.endPane(id), isPaused: () => pauseLink.isPaused(),
  log: (line) => tlog(line, 'error'), info: (line) => tlog(line),
});
// The tree kill on quit (killPaneTreesOnShutdown) ends its process; this runs before that exit
// arrives, so a closing Mako never restarts it.
app.on('before-quit', () => { composerPane.stop(); });

// ---- S96: THE APPS PANE ----------------------------------------------------------------------
// Claude Code in a Mako-owned folder with only the apps ticked for the selected project, their read
// and draft tools, and S99's guard on every `mcp__` call (app/apps-pane.js, app/connector-launch.js,
// docs/CONNECTED-APPS.md). Only Blue's own click opens it; the window sends the repository alone and
// main reads the saved choice itself. It runs Claude Code directly (no PowerShell): it has no shell.
const { createAppsPane } = require('./apps-pane');
const connectorProfiles = require('./connector-profiles');
const connectorPolicy = require('./connector-policy');
const CONNECTOR_GUARD = path.join(SCRIPTS_DIR, 'hooks', 'connector-guard.js');
// Read once at startup and run from a per-pane copy in user data, so an edit to the tracked file
// while Mako runs can't change the guard a pane uses. Missing: every apps pane refuses visibly.
let connectorGuardSource = null;
try { connectorGuardSource = fs.readFileSync(CONNECTOR_GUARD); }
catch { noteCredential('apps pane: the connected-apps guard (scripts/hooks/connector-guard.js) is missing'); }
// Claude Code's folder trust for the apps pane's `rooms` folder (app/claude-trust.js): the same
// lock, read inside it, and unique temp file then rename as ensure-output-dir's sandbox entry, so
// parallel launches never drop each other's entries. Unreadable JSON refuses (code UNPARSEABLE).
const claudeTrust = require('./claude-trust');
const claudeJsonWrite = require('./claude-json-write');
async function pretrustFolder(dir) {
  const claudeJsonPath = path.join(process.env.USERPROFILE || app.getPath('home'), '.claude.json');
  let release;
  const prev = claudeJsonLock;
  claudeJsonLock = new Promise((res) => { release = res; });
  let tmp;
  try {
    await prev;
    let real = dir;
    try { real = fs.realpathSync.native(dir); } catch { real = dir; }
    // Flushed, read again before the rename, started again if Claude Code changed it (app/claude-json-write.js).
    claudeJsonWrite.writeClaudeJson({
      fs,
      filePath: claudeJsonPath,
      transform: (raw) => claudeTrust.withTrust(raw, [dir, real]),
      tmpPath: () => (tmp = `${claudeJsonPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`),
    });
    tmp = null;
  } catch (error) {
    if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch { tlog('apps pane: could not remove a temporary trust file', 'error'); } }
    throw error;
  } finally {
    release();
  }
}
let appsPaneInstance = null;
function appsPaneController() {
  appsPaneInstance ??= createAppsPane({
    userDataDir: app.getPath('userData'),
    profiles: connectorProfiles,
    policy: connectorPolicy,
    connectorLaunch,
    fsx: fs,
    sha256: (bytes) => crypto.createHash('sha256').update(bytes).digest('hex'),
    randomHex: () => crypto.randomBytes(8).toString('hex'),
    guardSource: connectorGuardSource,
    resolveNode: () => helpers.resolve('node'),
    resolveClaude: () => helpers.resolve('claude'),
    readClaudeVersion: (exe) => new Promise((resolve, reject) => {
      helpers.execFile(exe, ['--version'], {
        timeout: 15000, windowsHide: true, maxBuffer: 4096,
        env: { ...buildPtyEnv({ baseEnv: process.env, fencedRole: true, videoScout: false, paneStatusEnv: {} }) },
      }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
    }),
    trustFolder: (dir) => pretrustFolder(dir),
    selectedRepo: () => loadSettings().selectedRepo || '',
    projectsRoot: () => loadSettings().projectsRoot || '',
  });
  return appsPaneInstance;
}
// Apps panes by Mako pane id, for the close path.
const appsPaneIds = new Map();
// Queue item 9: only the Mako holding the profile lock (session memory's lease) touches the
// connected apps' files. A second Mako on the same profile clears nothing, saves no app choice and
// opens no apps pane, and says so in plain words.
// The message comes from the lease's own reason: only a busy lock means another Mako is open.
function appsProfileBusy() {
  if (sessionMemoryLease?.reason === 'session-memory-profile-in-use') {
    return 'Another Mako is already open on this profile, so this one leaves connected apps alone. Close the other Mako, then start this one again.';
  }
  const cause = sessionMemoryLease?.cause ? ` (${sessionMemoryLease.cause})` : '';
  return `Mako couldn't take this profile's lock${cause}, so it leaves connected apps alone. Close Mako and start it again.`;
}
function appsProfileHeld() { return sessionMemoryLease?.ok === true; }
function refuseAppsPane(id, message) {
  pendingPaneIds.delete(id);
  const line = `Apps pane refused: ${message}`;
  tlog(line);
  if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
  return { ok: false, error: message };
}
// `final` is the process exit: Windows keeps the pane's folder busy until its process is gone, so
// the close (before the kill) removes the list and guard copy at once, and the exit finishes the rest.
function releaseAppsPane(id, final = false) {
  const key = appsPaneIds.get(id);
  if (!key) return;
  const released = appsPaneController().release(key, { retry: final });
  if (released.ok || final) appsPaneIds.delete(id);
  if (!released.ok && final) {
    tlog(`apps pane: ${released.error}`, 'error');
    if (win && !win.isDestroyed()) win.webContents.send('main-error', `Apps pane: ${released.error}`);
  }
}
// The two late refusals release a pane that never started; a removal that fails is said, not dropped.
function releaseUnstarted(key) {
  const released = appsPaneController().release(key);
  if (released.ok) return;
  tlog(`apps pane: ${released.error}`, 'error');
  if (win && !win.isDestroyed()) win.webContents.send('main-error', `Apps pane: ${released.error}`);
}
// Closing ends its apps: the list and folder go whichever way the process ended.
function onAppsPaneExit(id, p) {
  pendingPaneKills.delete(p);
  releaseAppsPane(id, true);
  if (ptys.get(id) !== p) return;
  ptys.delete(id);
  if (win && !win.isDestroyed()) win.webContents.send('pty-exit', { id });
}
handleTrustedIpc('apps-choice-get', (repo) => appsPaneController().getChoice(repo));
// Off means off: a save that leaves out an app an open apps pane of that project has closes that
// pane here, in main, whatever the window does next. Its list goes first (releaseAppsPane), so the
// guard refuses every call at once; then its process tree is killed. The window gets the pane ids
// and closes their tiles through the usual close path (pty-kill finds the pane still known).
function closeAppsPanesFromMain(keys) {
  const closed = [];
  for (const [id, key] of [...appsPaneIds]) {
    if (!keys.includes(key)) continue;
    const p = ptys.get(id);
    releaseAppsPane(id);
    if (p && !pendingPaneKills.has(p)) {
      pendingPaneKills.add(p);
      processTree.killTree(p.pid, () => finishPendingPaneKill(p));
    }
    tlog(`apps pane: ${id} closed, because an app it had was unticked`);
    closed.push(id);
  }
  return closed;
}
handleTrustedIpc('apps-choice-save', async (req) => {
  if (!appsProfileHeld()) return { ok: false, error: `${appsProfileBusy()} Your app choice was not saved.` };
  const res = await appsPaneController().saveChoice(req);
  if (!res || res.ok !== true) return res;
  const { closePanes, ...rest } = res;
  return { ...rest, closedPanes: closeAppsPanesFromMain(Array.isArray(closePanes) ? closePanes : []) };
});
handleTrustedIpc('apps-pane-open', async (id, req) => {
  // The gesture is taken first, before any wait, so it belongs to this request alone.
  if (!appsPaneController().takeGesture('open')) {
    return refuseAppsPane(id, 'Only your own click on "Open apps pane" in Mako opens the apps pane.');
  }
  if (!appsProfileHeld()) return refuseAppsPane(id, appsProfileBusy());
  if (!pendingPaneIds.has(id)) return refuseAppsPane(id, 'Mako has no reserved pane for it.');
  if (ptys.has(id) || appsPaneIds.has(id)) return refuseAppsPane(id, 'That pane is already running.');
  const key = `apps-${id}`;
  const prepared = await appsPaneController().prepare(req, key);
  if (!prepared.ok) return refuseAppsPane(id, prepared.error);
  if (!pendingPaneIds.delete(id)) {
    releaseUnstarted(key);
    return refuseAppsPane(id, 'The pane was closed before it started.');
  }
  // No pane-status enrolment, no agent git identity, no token: Tier 1, the scrub and the apps
  // pane's own entries only (pty-env.js, appsPane).
  const env = buildPtyEnv({ baseEnv: process.env, fencedRole: false, videoScout: false, paneStatusEnv: {}, appsPane: true });
  let child;
  try {
    child = pty.spawn(prepared.exe, prepared.args, { name: 'xterm-256color', cols: req.cols, rows: req.rows, cwd: prepared.cwd, env });
  } catch (error) {
    releaseUnstarted(key);
    const detail = boundedDetail(error && (error.code || error.message));
    return refuseAppsPane(id, detail ? `Claude Code didn't start (${detail}).` : "Claude Code didn't start.");
  }
  ptys.set(id, child);
  startedPaneIds.add(id);
  appsPaneIds.set(id, key);
  tlog(`apps pane: started with ${prepared.labels.length} app(s), Claude Code ${prepared.version}`);
  child.onData((data) => {
    if (ptys.get(id) === child && win && !win.isDestroyed()) win.webContents.send('pty-data', { id, data });
  });
  child.onExit(() => onAppsPaneExit(id, child));
  return { ok: true, id, apps: prepared.labels.slice() };
});

ipcMain.handle('pty-reserve', (e) => {
  if (ipcSenderRefusal('pty-reserve', e)) return { ok: false, error: 'untrusted-sender' };
  if (ptyRendererUnavailable) return refusePty('pty-reserve', 'renderer-navigating');
  if (pendingPaneIds.size >= MAX_PENDING_PANES || nextPaneId >= 999999) {
    return refusePty('pty-reserve', 'pane-id-limit');
  }
  const id = 'pty' + (++nextPaneId);
  pendingPaneIds.add(id);
  return { ok: true, id };
});

ipcMain.on('pty-release', (e, id) => {
  if (ipcSenderRefusal('pty-release', e)) return;
  if (!pendingPaneIds.delete(id)) refusePty('pty-release', 'unknown-reservation');
});

ipcMain.handle('pty-start', (e, opts, id, laneRequestId) => {
  // The sender is checked here first, for both paths, with the reason the launch authority gives;
  // startPtyPane's own launch authority and lane-pty-start.js still check it again.
  const sender = launcherGate.assess(e);
  if (!sender.ok) return refusePty('pty-start', sender.reason);
  return laneRequestId === undefined
    ? startPtyPane(e, opts, id, null) : lanePtyStart.handle(e, opts, id, laneRequestId);
});
// `lane` is null for every pane the renderer starts; only lane-pty-start.js passes one, after its
// own claim, and it carries only the lane's session id (a UUID lane-pty-opts.js checked).
function startPtyPane(e, opts, id, lane) {
  // Sender trust and classification precede filesystem reads, claims, and process startup.
  const authorized = ptyStartAuthority.assess(e, opts);
  if (!authorized.ok) {
    if (authorized.stage === 'classify') pendingPaneIds.delete(id);
    return { ok: false, error: authorized.reason };
  }
  if (!pendingPaneIds.delete(id)) return refusePty('pty-start', 'unknown-reservation');
  const launch = authorized.launch;
  // Bounded: kind and the fence verdict only. No cwd, no role-supplied string, no prompt.
  tlog(`pty-start: START kind=${launch.kind} fenced=${launch.fenced}`);
  const { cols = 80, rows = 24 } = opts;
  let admissionPaneClaimed = false;
  const refuseAdmissionStart = (reason) => {
    const line = `[admission] eligible Claude pane startup REFUSED [${reason}]`;
    tlog(line);
    if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    return { ok: false, error: reason };
  };

  // V5b1: the main-issued run ID for this pane, if it is a video-scout launch. Registered only after
  // a successful spawn (below), so a refused/failed launch leaves no mapping.
  let acceptedRunId = null;

  // #330's checks on top of #325's: classify (ptyLaunchInputRefusal) has already checked the payload's
  // fields, size, model, effort and the opening prompt's type and length. The opening prompt is put
  // into the -Command string as one quoted argument (buildAgentCommand), so only plain characters pass.
  const refuse = (reason) => refuseLaunch('Pane launch', reason);
  if (ptys.has(id)) return refuse('pane-already-running');
  if (!isSafeOpeningPrompt(opts.initialPrompt)) return refuse(INVALID_OPENING_PROMPT);

  // The main process requires fenced roles to launch inside the ensure-output-dir sandbox.
  // That working directory is the sandbox root for the tool hook's separate file checks.
  let fencedCwd = null;
  let definition;
  let pageReaderConfig = null;
  if (launch.fenced) {
    const fenceRefuse = (reason) => {
      const line = `Fenced launch refused [${reason}]`;
      tlog(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
      return { ok: false, error: reason };
    };
    const declaredCwd = opts.cwd;
    let resolvedRoot, resolvedCwd;
    try {
      const outputsRoot = path.join(loadSettings().projectsRoot, '.command-center', 'outputs');
      resolvedRoot = fs.realpathSync.native(outputsRoot);
      resolvedCwd = fs.realpathSync.native(declaredCwd);
      if (!fs.statSync(resolvedCwd).isDirectory()) return fenceRefuse('fenced-cwd-not-a-directory');
    } catch {
      return fenceRefuse('fenced-cwd-missing');
    }
    const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const within = fold(resolvedCwd) === fold(resolvedRoot) ||
                   fold(resolvedCwd).startsWith(fold(resolvedRoot) + path.sep);
    if (!within) {
      return fenceRefuse('fenced-cwd-outside-outputs-sandbox');
    }
    // #330: inside the outputs root is not enough. The folder must be a sandbox this Mako session
    // prepared for this role (ensure-output-dir or page-reader-prepare).
    const sandbox = launcherAuthorizer.authorize(declaredCwd, { sandboxRole: launch.role });
    // #528: a sandbox this role's launch has already spent (it passed the folder check, whether or not
    // its pane then started) is refused with its own reason, so the Logs line says what happened. Any
    // other role gets the ordinary `not-authorized`.
    if (!sandbox.ok) {
      const spent = sandbox.reason === 'not-authorized' && preparedSandboxes.wasSpent(resolvedCwd, launch.role);
      return refuse(spent ? 'sandbox-already-used' : sandbox.reason);
    }
    if (!equalLaunchPaths(sandbox.dir, resolvedCwd)) return refuse('not-authorized');
    // #341: a prepared sandbox is single-use. Its authorization is spent here, before anything else
    // can run (pty-start is synchronous), so a second pane can never start in a folder an earlier
    // fenced agent has already written to, for the rest of the session. A launch refused after this
    // point prepares a fresh sandbox, as every new launch from the renderer already does.
    if (!preparedSandboxes.consume(sandbox.dir, launch.role)) return refuse('not-authorized');
    tlog('pty-start: fenced-role cwd check PASSED');
    // Codex review of #687: a Page Reader pane starts with the config written for this sandbox alone.
    if (launch.role === pageReaderMod.ROLE) {
      pageReaderConfig = takePageReaderLaunchConfig(sandbox.dir);
      if (!pageReaderConfig) return refuse('page-reader-config-missing');
    }

    // PHASE 2, AND ONLY NOW. Containment is established. The role's deployed definition is read and
    // its fence policy checked; the pane is then given that exact definition (`--agents`/`--settings`).
    definition = ptyStartAuthority.authorizeRole({ role: launch.role }, true);
    if (!definition.ok) return { ok: false, error: definition.reason };
    tlog('pty-start: fenced-role declaration ACCEPTED');
    fencedCwd = resolvedCwd;
  }

  // Never spawn into a missing directory or substitute home for an explicit working directory.
  // #330: a role pane always names its folder; only a plain shell or CLI pane may start in home.
  if (fencedCwd === null && opts.cwd === undefined && launch.kind === LAUNCH_KIND.ROLE) {
    return refuse('role-folder-missing');
  }
  const workingDir = fencedCwd !== null ? { ok: true, dir: fencedCwd }
    : resolvePtyWorkingDirectory(opts.cwd, launch);
  if (!workingDir.ok) return refusePty('pty-start', 'cwd-' + workingDir.reason);
  const cwd = workingDir.dir;
  if (launch.kind === LAUNCH_KIND.ROLE && !launch.fenced) {
    definition = ptyStartAuthority.authorizeRole({ role: launch.role }, false);
    if (!definition.ok) return { ok: false, error: definition.reason };
  }

  // S09: a resume request is checked here, before the admission claim and the spawn, against main's
  // own offer (session-resume.js). A refusal is visible and starts nothing; no silent fresh start.
  const resumeCheck = sessionResume.checkResume({
    requested: opts.resumeSessionId,
    launch,
    cwd,
    initialPrompt: opts.initialPrompt,
    offer: opts.resumeSessionId === undefined || opts.resumeSessionId === null
      ? null : sessionMemoryCall(() => sessionMemory().resumeOffer()),
    running: new Set(paneSessions.values()),
    sameFolder: sameResumeFolder,
  });
  if (!resumeCheck.ok) {
    const line = `Resume refused [${resumeCheck.reason}]`;
    tlog(line);
    if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    return { ok: false, error: resumeCheck.reason };
  }
  const resumeSessionId = resumeCheck.sessionId;
  // Worker B item 9 (1): never a new pane in a folder Remove is working on. This refuses one from
  // the moment Remove records the folder (onWorktree); Remove's second pane check is a backup.
  if (folderBeingRemoved(cwd)) return refuse(PANE_FOLDER_BEING_REMOVED);
  // S80 part 2: a Composer lane's pane runs under the session id its adapter minted, never one from
  // the renderer, and only for a role pane; one already running here is refused, not reused.
  const laneSessionId = lane && launch.kind === LAUNCH_KIND.ROLE ? lane.sessionId : null;
  if (laneSessionId && new Set(paneSessions.values()).has(laneSessionId)) return refuse('lane-session-running');
  // Main-owned CLI/script launches keep the flags required by the tool shims.
  const args = ['-NoLogo', '-ExecutionPolicy', 'Bypass', '-NoExit'];
  if (launch.videoScout) {
    if (!geminiKey) {
      if (win && !win.isDestroyed()) win.webContents.send('main-error',
        'GEMINI_API_KEY not configured — enter it in the key setup banner and save before launching Video Scout.');
      return { ok: false, error: 'GEMINI_API_KEY not configured' };
    }
    const url = validateVideoUrl(opts.videoUrl);
    if (!url) {
      if (win && !win.isDestroyed()) win.webContents.send('main-error',
        'Invalid or disallowed video URL — must be an http(s) link on an allowed video host (YouTube, Vimeo or X).');
      return { ok: false, error: 'invalid video URL' };
    }
    // Pass the URL via `-File` as a discrete argv element: PowerShell binds it to the script's
    // [string]$Url parameter literally. Nothing user-controlled is ever parsed by a shell.
    const script = path.join(SCRIPTS_DIR, 'feed-gemini.ps1');
    // V5b1: MAIN issues the run ID here (from the clock, this process's PID, and crypto randomness)
    // and passes it as a discrete -RunId argument. The renderer never generates, supplies, or
    // derives it, and it is never parsed from terminal output. PowerShell re-validates it before any
    // filesystem use. It is stored in the pane->runId registry below but is NOT returned to the
    // renderer.
    const runId = generateRunId();
    acceptedRunId = runId;
    // -OutDir is the fixed main-owned run root (V5b2). It equals feed-gemini.ps1's own default, so the
    // launch behavior is unchanged — but passing it explicitly makes main the single owner of the
    // directory the Library later lists and reads from, so launch and read can never diverge.
    args.push('-File', script, '-Url', url, '-VideoScout', '-RunId', runId, '-OutDir', VIDEO_SCOUT_RUN_ROOT);
    // Validate explicit provider settings before passing arguments to PowerShell.
    const { args: geminiArgs, notes: geminiNotes, error: geminiError } = buildVideoScoutArgs(opts);
    for (const note of geminiNotes) tlog(`pty-start: video-scout ${note}`);
    if (geminiError) {
      if (win && !win.isDestroyed()) win.webContents.send('main-error', `Video Scout launch refused: ${geminiError}`);
      return { ok: false, error: geminiError };
    }
    args.push(...geminiArgs);
  }
  // S80 part 2, step 4b: a lane's pane gets its receipt file and Stop hook (laneReceiptPart).
  const laneReceipt = laneReceiptPart(lane, launch, id, definition);
  if (!laneReceipt.ok) return refuse(laneReceipt.reason);
  definition = laneReceipt.definition;
  // S96: connected apps off for every Claude Code this pane starts (app/connector-launch.js).
  definition = appsOffDefinition(launch, definition);
  if (!definition.ok) return refuse(definition.reason);
  const admissionLaunch = prepareAdmissionPaneLaunch({
    plan: admissionPlan,
    budget: admissionBudget,
    opts: { ...opts, id },
    validRoles: VALID_ROLES,
  });
  if (!admissionLaunch.ok) return refuseAdmissionStart(admissionLaunch.reason);
  admissionPaneClaimed = admissionLaunch.controlled === true;
  // CONTROLLED WEBFETCH. Decided only AFTER the claim, because the grant depends on whether THIS pane
  // is the admission-controlled one; the non-video command is therefore built here rather than before
  // the claim (that branch contains no refusal, so no refusal changes order). Every input is
  // main-owned: the classified fence verdict and role, and the claim's own result.
  const webFetch = controlledWebFetchLaunch({
    fenced: launch.fenced === true,
    role: launch.kind === LAUNCH_KIND.ROLE ? launch.role : null,
    controlled: admissionLaunch.controlled === true,
  });
  // S08: every Claude pane (a role pane, or a bare `claude` CLI pane) gets a main-minted session ID.
  // S09: a checked resume keeps the record's own ID instead.
  const claudeSessionId = resumeSessionId || laneSessionId
    || ((launch.kind === LAUNCH_KIND.ROLE || (launch.kind === LAUNCH_KIND.CLI && launch.cli === 'claude'))
      ? crypto.randomUUID() : null);
  if (!launch.videoScout) {
    let run;
    try {
      run = buildAgentCommand(opts, launch, webFetch, claudeSessionId, resumeSessionId !== null, definition, pageReaderConfig); // role / bare CLI / undefined => plain shell
    } catch (error) {
      // #341: the builder refused its own input. The pre-claim check makes this unreachable today; if
      // it ever fires, hand back the admission claim taken above and refuse visibly, never a plain shell.
      closeAfterFailedSpawn(admissionBudget, id, admissionLaunch);
      if (error && error.message === INVALID_OPENING_PROMPT) return refuse(INVALID_OPENING_PROMPT);
      // Any other throw is a builder bug: keep its name and message (one bounded line, no prompt text)
      // so the Logs tab says what broke.
      return refuseLaunch('Pane launch', 'command-build-failed',
        boundedDetail(`${(error && error.name) || 'Error'}: ${(error && error.message) || 'no message'}`));
    }
    if (run) args.push('-Command', run);
  }

  // PRODUCTION PANE STATUS — enroll this pane and carry its per-pane token into the PTY environment.
  // This is the ONLY place a token leaves main: Claude Code inherits it, and hands it to the reporter,
  // which is what binds a status message to THIS pane and no other. A refusal (pane status not set up,
  // version unverified, reconciliation required) returns {} and the pane simply launches without a
  // status environment — never an error, and never a reason to block the spawn.
  const paneStatusEnrollment = paneStatus.enrollPane(id);
  const paneStatusEnv = paneStatusEnrollment.ok ? paneStatusEnrollment.env : {};
  // P1 FENCED-ROLE ENVIRONMENT CONTAINMENT. This is defense-in-depth against a latent credential
  // boundary, not a claim that today's fenced role tool declarations expose a direct native-Windows
  // environment-reading path. Fenced roles start from an EMPTY object in buildPtyEnv and receive only
  // Blue's Tier 1 Windows allowlist. Unfenced panes retain an admission-scrubbed copy of process.env
  // after rejecting every inherited name that is not printable ASCII. Video Scout remains
  // deliberately unfenced and uses that same inherited-name boundary.
  //
  // buildPtyEnv constructs CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1, Video Scout's safeStorage
  // GEMINI_API_KEY when applicable, at most the two exact string-valued pane-status transport
  // entries, the web-scout's controlled-WebFetch mode and the page reader's validator path, before
  // spreading the filtered ambient base. The reserved set includes the emitted main-issued map and
  // absent-but-owned names for pane status, Gemini, WebFetch mode and the page-reader policy. Every
  // ASCII-case ambient variant is removed first, so correctness does not depend on key ordering. Neither
  // pane-status entry is recovered from process.env, and no environment value is logged. For
  // unfenced panes, stripAdmissionEnv removes admission keys from the inherited PTY
  // environment; for fenced panes those keys are absent because they are outside Tier 1. This filters
  // inheritance only; it creates no same-user filesystem isolation. APPDATA and USERPROFILE remain
  // available, and a same-user process can still locate the ledger. The ledger remains an
  // ACCIDENTAL-SPEND control, not a security boundary against a malicious or compromised pane.
  const fencedRole = launch.fenced;
  const agentPane = isAgentPane(launch);
  const ptyEnv = buildPtyEnv({
    baseEnv: process.env,
    fencedRole,
    videoScout: launch.videoScout,
    geminiKey,
    paneStatusEnv,
    webFetchMode: webFetch.mode,
    pageReaderPolicy: fencedRole && launch.role === pageReaderMod.ROLE ? require.resolve('./page-reader') : undefined,
    agentGit: agentPane,
    agentGitToken,
    roleDefinition: definition,
    laneReceipt: laneReceipt.env,
  });
  let p;
  const envMode = fencedRole ? 'fenced-tier-1' : 'unfenced-current';
  tlog(`pty-start: env built — mode=${envMode}; scrub=forced; video-scout-key=${launch.videoScout ? 'explicit' : 'not-explicit'}; pane-status=${paneStatusEnrollment.ok ? 'enrolled' : 'not-enrolled'}; agent-git=${agentPane ? (agentGitToken ? 'ABlueAgent' : 'no-token') : 'n/a'}`);
  // S06: no silent fallback. Without the token an agent pane still pushes with Blue's own git login;
  // say so once per run on the visible error channel.
  if (agentPane && !agentGitToken && !agentTokenMissingNoticeSent) {
    agentTokenMissingNoticeSent = true;
    if (win && !win.isDestroyed()) win.webContents.send('main-error', 'Agent pane started WITHOUT the ABlueAgent token: it pushes with your own git login. Save the token in the key setup (🐙) to fix.');
  }
  tlog('pty-start: pty.spawn START');
  try {
    const startupArgs = launch.kind === LAUNCH_KIND.SHELL ? ['-NoLogo', '-NoProfile'] : args;
    p = pty.spawn('powershell.exe', startupArgs, {
      name: 'xterm-256color',
      cols, rows,
      cwd,
      env: ptyEnv,
    });
  } catch {
    tlog('pty-start: pty.spawn FAILED');
    // EXPERIMENT A: `envForPane` above ENROLLED this pane and minted its token before the spawn was
    // attempted. No process exists to report status, so main must hand the single Experiment A slot
    // back here — where it was taken — rather than relying on renderer cleanup. Revision 1 leaked the
    // slot on this path: under Dockview the renderer's close path happened to release it, but in
    // CLASSIC layout a failed start only logs, so the slot stayed bound to a pane with no process and
    // every later Claude pane silently got no status until the app restarted.
    paneStatus.releasePane(id);
    // A durable pre-spawn claim exists but no process does. Close the run and void its remainder; the
    // already-persisted claim is never transferred to another pane.
    closeAfterFailedSpawn(admissionBudget, id, admissionLaunch);
    return refusePty('pty-start', 'spawn-failed');
  }
  tlog('pty-start: pty.spawn END ok');
  ptys.set(id, p);
  startedPaneIds.add(id);
  if (claudeSessionId) {
    // Recorded only after a successful spawn, so a refused or failed launch leaves no record.
    // S09: a resumed session opens its existing record again in this pane.
    const rec = resumeSessionId
      ? sessionMemoryCall(() => sessionMemory().recordResume({ sessionId: claudeSessionId, paneId: id }))
      : sessionMemoryCall(() => sessionMemory().recordStart({
        sessionId: claudeSessionId, paneId: id, role: launch.role, cli: 'claude', worktree: cwd,
        // The "Hard task" model and effort (already checked by ptyLaunchInputRefusal), so Resume and
        // Start fresh start this pane the same way.
        model: opts.model, effort: opts.effort,
      }));
    if (resumeSessionId) tlog(`pty-start: resumed a recorded Claude session (record ${rec.ok ? 'reopened' : 'not reopened'})`);
    if (rec.ok) preparedReviewerDirs.delete(cwd);
    // A resumed session is running even if its record couldn't be reopened, so it stays in
    // paneSessions and a second Resume of it is refused as already running.
    if (rec.ok || resumeSessionId) paneSessions.set(id, claudeSessionId);
  }
  // V5b1: record pane->runId for a video-scout launch. This is stored internally ONLY (never
  // returned to the renderer). It intentionally OUTLIVES p.onExit below -- a finished run's report
  // stays openable until the pane is explicitly closed (pty-kill) or the window shuts down.
  if (acceptedRunId) { videoScoutRunIds.set(id, acceptedRunId); tlog(`pty-start: registered video-scout runId for pane ${id}`); }
  let paneHasPrinted = false;
  p.onData((data) => {
    paneHasPrinted = true;
    if (ptys.get(id) === p && win && !win.isDestroyed()) win.webContents.send('pty-data', { id, data });
  });
  // NOTE: onExit removes the PTY handle but deliberately does NOT remove the run-ID mapping (V5b1).
  //
  // TWO REGISTRIES, TWO DELIBERATELY DIFFERENT LIFETIMES — and the difference is the point.
  //
  //   videoScoutRunIds  OUTLIVES the process. A finished run's report must stay openable from the pane
  //                     until Blue explicitly closes it (pty-kill) or the window shuts down. That is
  //                     V5b1's rule and it is unchanged here.
  //   pane status       DIES WITH the process. It is not a stored artifact; it is a live claim about a
  //                     running program, backed by a bearer token. Keeping either alive past exit would
  //                     display `working` for a process that no longer exists and leave a valid token
  //                     with no legitimate holder for the whole 120-second staleness window.
  //
  // So pane status is notified HERE (finding 6 / Work Order 1 § F.7: PTY exit is authoritative and does
  // not wait for a SessionEnd hook that may never fire), while the run-ID mapping is deliberately not.
  p.onExit((exit) => {
    // The process is gone, so a pending tree cleanup must never close it or target its PID.
    pendingPaneKills.delete(p);
    if (ptys.get(id) !== p) return; // an explicit close already handled it
    ptys.delete(id);
    // node-pty 1.2.0-beta.19 ends a pane whose ConPTY start failed (connect refused, or its output
    // worker never ready within 5 s) as an exit, where beta.12 threw to uncaughtException. A pane
    // that ends before printing anything is that case, or a shell that died at once: say so, with
    // its exit code, rather than only "[process exited]".
    if (!paneHasPrinted) {
      const line = paneExitBeforeOutputLine(id, launch.role, exit);
      tlog(line);
      if (win && !win.isDestroyed()) win.webContents.send('main-error', line);
    }
    if (claudeSessionId) stopPaneSession(id, sessionMemoryMod.STOP_REASON.EXITED, claudeSessionId);
    // PANE STATUS: publish `exited` first, while the pane is still addressable, then revoke its token.
    paneStatus.notePaneExit(id);
    // The controlled pane's process is gone: close the run. Any unused allowance is VOIDED here and is
    // never transferred to another pane. Consumed admissions stay consumed.
    if (admissionEnabled && admissionBudget.enabled) admissionBudget.notePaneExit(id);
    if (admissionIpc) admissionIpc.forgetPane(id);
    if (win && !win.isDestroyed()) win.webContents.send('pty-exit', { id });
  });
  // #510: the mode main chose for this pane, which the renderer switches it to once Claude Code is up
  // (the env scrub makes Claude Code ignore --permission-mode). Main's own table only: 'auto' for an
  // unfenced Claude pane at High that is neither a read-only role (READ_ONLY_ROLES) nor Video Scout,
  // otherwise null (app/authority-level.js modeToSwitchTo).
  const switchMode = modeToSwitchTo(launch);
  if (switchMode) tlog(`pty-start: renderer switches the pane to ${switchMode} after start (#510)`);
  return { ok: true, id, switchMode };
}
// TURN ADMISSION BUDGET — THE DIRECT-INPUT CHOKEPOINT.
//
// Every ordinary route into a PTY converges here: `term.onData` (typing), the clipboard consumer's
// paste, the speech-to-text delivery, and any shell-input helper all call `cc.ptyWrite`, which is this
// channel. Blocking in MAIN rather than in each renderer call site is what makes the block complete:
// a control character, an Enter, a bracketed paste, or a future call site added by someone who never
// read this comment all arrive at the same line and are refused by the same check.
//
// The refusal is visible (bounded reason on the Logs channel, throttled so a held key cannot flood it)
// and it never echoes the bytes. Uncontrolled panes take the original path, byte-for-byte.
ipcMain.on('pty-write', (e, payload) => {
  if (ipcSenderRefusal('pty-write', e)) return;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some((key) => key !== 'id' && key !== 'data')
    || typeof payload.data !== 'string') {
    return refusePty('pty-write', 'invalid-terminal-input');
  }
  // Its own reason, so an oversized write is not mistaken for a malformed one. The renderer splits
  // large input (pastes) into chunks under this bound (ptyWriteChunked in renderer/app.js).
  if (payload.data.length > MAX_PTY_WRITE_BYTES
    || Buffer.byteLength(payload.data, 'utf8') > MAX_PTY_WRITE_BYTES) {
    return refusePty('pty-write', 'terminal-input-too-large-64kb');
  }
  const { id, data } = payload;
  try {
    const result = admissionPtyBoundary.writeDirect(id, data);
    if (result.ok) touchPaneSession(id);
    else if (result.reason === 'pty-missing') refusePty('pty-write', 'unknown-live-pane');
    // The admission boundary reports blocked input itself with throttling.
  } catch {
    refusePty('pty-write', 'terminal-write-failed');
  }
});
ipcMain.on('pty-resize', (e, payload) => {
  if (ipcSenderRefusal('pty-resize', e)) return;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some((key) => key !== 'id' && key !== 'cols' && key !== 'rows')
    || !validPtySize(payload.cols, payload.rows)) {
    return refusePty('pty-resize', 'invalid-terminal-size');
  }
  const { id, cols, rows } = payload;
  const p = ptys.get(id);
  if (!p) return refusePty('pty-resize', 'unknown-live-pane');
  try { p.resize(cols, rows); }
  catch { refusePty('pty-resize', 'terminal-resize-failed'); }
});
function finishPendingPaneKill(pane) {
  // Windows node-pty removes the native PTY entry before emitting exit. If exit already removed
  // this pane from the set, kill() cannot close that entry and can still look up the old PID.
  if (!pendingPaneKills.delete(pane)) return;
  try { pane.kill(); }
  catch { refusePty('pty-kill', 'terminal-kill-failed'); }
}

// An explicit pane close. A reload or a renderer crash never comes here: the main-process PTYs
// stay alive across both (#331), and main's pane-ID sequence keeps counting, so no ID is reused.
function retirePtyPane(id, stopReason) {
  startedPaneIds.delete(id);
  // S96: an apps pane's list goes at once, so the guard refuses any call still in flight.
  releaseAppsPane(id);
  const p = ptys.get(id);
  // S06: kill the pane's process tree first (taskkill /T needs the live shell), then pty.kill().
  if (p) {
    ptys.delete(id);
    pendingPaneKills.add(p);
    processTree.killTree(p.pid, () => finishPendingPaneKill(p));
  }
  // Explicit pane close: the run's report is no longer reachable from the UI, so drop the mapping.
  videoScoutRunIds.remove(id);
  // EXPERIMENT A: the pane is gone, so its token must die with it. Releasing here (not on pty-exit)
  // matches the run-ID registry's rule — a finished agent's pane still exists until Blue closes it.
  paneStatus.releasePane(id);
  // TURN ADMISSION BUDGET: an explicitly closed pane closes its run too. Same rule as pty-exit — the
  // remainder is voided, never transferred, and the consumed count is untouched.
  if (admissionEnabled && admissionBudget.enabled) admissionBudget.notePaneExit(id);
  if (admissionIpc) admissionIpc.forgetPane(id);
  // A close may never get a process-exit event. Notify admission after updating main's run state.
  if (admissionEnabled && win && !win.isDestroyed()) win.webContents.send('pty-exit', { id, closed: true });
  // S08: last, after the kill is started, so recording can never block it.
  stopPaneSession(id, stopReason);
}

ipcMain.on('pty-kill', (e, id) => {
  if (ipcSenderRefusal('pty-kill', e)) return;
  if (pendingPaneIds.delete(id)) return;
  if (!startedPaneIds.has(id)) return refusePty('pty-kill', 'unknown-pane');
  retirePtyPane(id, sessionMemoryMod.STOP_REASON.CLOSED);
});

