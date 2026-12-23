'use strict';
// S10 ONE-CLICK AUTHORITY (pure). Maps the authority level Blue picks in Mako to the Claude Code
// permission mode a pane launches with (AGENTS.md "Authority levels"):
//   minimum -> plan         read, research, plan; no edits
//   medium  -> acceptEdits  edits accepted; commands with side effects still ask
//   high    -> auto         multi-step work with few interruptions
//   maximum -> never local  the task goes to a cloud session (claude.ai/code), so a Claude pane at
//                           Maximum is REFUSED here; Mako never launches bypassPermissions or dontAsk.
//
// The renderer sends only a level NAME. The permission mode is a main-owned constant from the table
// below, so no renderer text reaches the command line. Pure: no Electron, filesystem or logging.
//
// Which panes a level applies to: unfenced Claude panes (a role pane such as builder or reviewer, or
// a bare `claude` pane). Fenced roles (web-scout, operator, source-scout) keep the launch they have
// today, because their fence (tool denials, the write-fence hook and the sandbox cwd) is their
// authority, and plan mode would stop them writing their reports. Codex, Gemini, Video Scout and
// shell panes have no Claude permission mode. For those, a level other than Maximum is recorded as
// not applied (`applied: false`, shown in the Logs tab by the caller), never silently changed.
// S96's apps pane has no authority level either and starts locally at every level, Maximum
// included: its fence (only ToolSearch and the ticked apps' read and draft tools, S99's guard, an
// empty Mako-owned folder) is its authority, it needs Blue's own Claude sign-in on this PC, and only
// his click in Mako opens it (PR #750; review run 1).

// #510 / #517: the read-only roles (pure, no I/O), never switched to auto mode.
const { READ_ONLY_ROLES } = require('./read-only-roles');

const LEVEL = Object.freeze({
  MINIMUM: 'minimum',
  MEDIUM: 'medium',
  HIGH: 'high',
  MAXIMUM: 'maximum',
});
const LEVELS = Object.freeze([LEVEL.MINIMUM, LEVEL.MEDIUM, LEVEL.HIGH, LEVEL.MAXIMUM]);

const PERMISSION_MODE = Object.freeze({
  [LEVEL.MINIMUM]: 'plan',
  [LEVEL.MEDIUM]: 'acceptEdits',
  [LEVEL.HIGH]: 'auto',
});
const LOCAL_PERMISSION_MODES = Object.freeze(new Set(Object.values(PERMISSION_MODE)));

// S31 item 1. With CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1, Claude Code 2.1.316 reported that it
// forced default mode and requested explicit allowed tools (checklist step 40). Each local level
// passes an explicit set. Claude Code's handling of --allowedTools under the scrub is unverified.
// In CLI rules, the leading slash anchors paths to the primary working directory. Edit(path)
// covers Write and NotebookEdit as well. Searches use Claude Code's normal permission checks.
const READ_TOOLS = Object.freeze(['Read(/**)', 'TodoWrite']);
const EDIT_TOOLS = Object.freeze(['Edit', 'Write', 'NotebookEdit']);
const READ_AND_EDIT_TOOLS = Object.freeze([...READ_TOOLS, 'Edit(/**)']);
// Bash commands use Claude Code's normal permission flow at every level. In particular, commit
// and switch can run hooks regardless of which directory the repository uses for them.
const ALLOWED_TOOLS = Object.freeze({
  [LEVEL.MINIMUM]: READ_TOOLS,
  [LEVEL.MEDIUM]: READ_AND_EDIT_TOOLS,
  [LEVEL.HIGH]: READ_AND_EDIT_TOOLS,
});
// Minimum means "no edits" (AGENTS.md). Under the forced default mode the edit tools are denied
// outright, so they can't be approved by a stray click. Shell commands still ask, and an approved one
// can change files, as in plan mode (Claude Code's docs: in plan mode other shell commands go through
// the regular permission flow); docs/AUTHORITY-LEVELS.md says so.
const DISALLOWED_TOOLS = Object.freeze({
  [LEVEL.MINIMUM]: EDIT_TOOLS,
});
const MODE_LEVEL = Object.freeze(Object.fromEntries(Object.entries(PERMISSION_MODE).map(([l, m]) => [m, l])));

// Where a Maximum task goes instead of a local pane. A constant: the renderer never supplies it.
const CLOUD_SESSION_URL = 'https://claude.ai/code';

// Bounded reason CONSTANTS. A refusal never echoes the renderer's value.
const REASON = Object.freeze({
  UNKNOWN_LEVEL: 'authority-unknown-level',
  MAXIMUM_RUNS_IN_CLOUD: 'authority-maximum-runs-in-cloud',
});

/**
 * applyAuthority(launch, rawLevel)
 *
 * `launch` is an accepted result of classifyPtyLaunch ({ ok:true, kind, role, cli, fenced, ... }).
 * Returns the same launch plus { authority, permissionMode, authorityApplied }, or { ok:false, reason }.
 *   authority         the validated level name, or null when none was sent (pre-S10 callers)
 *   permissionMode    'plan' | 'acceptEdits' | 'auto' for an unfenced Claude pane, otherwise null
 *   authorityApplied  true only when permissionMode is set
 */
function applyAuthority(launch, rawLevel) {
  if (rawLevel === undefined || rawLevel === null) {
    return Object.assign({}, launch, { authority: null, permissionMode: null, authorityApplied: false });
  }
  if (typeof rawLevel !== 'string' || !LEVELS.includes(rawLevel)) {
    return { ok: false, reason: REASON.UNKNOWN_LEVEL };
  }
  const level = rawLevel;
  const claudePane = launch.kind === 'role' || (launch.kind === 'cli' && launch.cli === 'claude');
  // Maximum never runs a Claude agent locally, fenced or not: the renderer opens a cloud session
  // instead, and this refusal is the main-side guarantee if anything sends it here anyway.
  if (level === LEVEL.MAXIMUM && claudePane) return { ok: false, reason: REASON.MAXIMUM_RUNS_IN_CLOUD };
  const applies = claudePane && launch.fenced !== true && level !== LEVEL.MAXIMUM;
  const permissionMode = applies ? PERMISSION_MODE[level] : null;
  return Object.assign({}, launch, { authority: level, permissionMode, authorityApplied: applies });
}

// For the command builder: the flag text for a launch, or '' when none applies. Re-checks the mode
// against the main-owned set and the fence verdict, so a launch object built any other way still
// can't put anything else on the command line.
function permissionModeArg(launch) {
  if (!launch || launch.fenced === true) return '';
  const mode = launch.permissionMode;
  if (typeof mode !== 'string' || !LOCAL_PERMISSION_MODES.has(mode)) return '';
  return ' --permission-mode ' + mode;
}

// Single-quoted PowerShell literal: the command runs inside a powershell -Command string, and the
// rules' parentheses, colons and asterisks must stay literal. The rules are constants without quotes.
function psList(tools) {
  return "'" + tools.join(',') + "'";
}

// S31: the full authority text for the command builder: the tool lists, then the mode, or '' when
// none applies. The lists go BEFORE `--permission-mode`, because `--allowedTools` and
// `--disallowedTools` take several values and would otherwise swallow a following opening prompt.
// The level is derived from the re-checked mode, so nothing outside the tables reaches the line.
// S79: `extraDeny` (main-owned constants, the safe-phrase file's rules) joins the level's one
// `--disallowedTools` list, so a launch never carries two.
function authorityArgs(launch, extraDeny) {
  // They go inside a single-quoted PowerShell literal: only plain constant rules, never a quote.
  if (extraDeny !== undefined && (!Array.isArray(extraDeny) || !extraDeny.every((r) => typeof r === 'string' && /^[A-Za-z]+\([A-Za-z0-9/*._-]+\)$/.test(r)))) {
    throw new Error('authorityArgs: an extra deny rule must be a plain constant');
  }
  const modeArg = permissionModeArg(launch);
  if (!modeArg) return '';
  const level = MODE_LEVEL[launch.permissionMode];
  let out = ' --allowedTools ' + psList(ALLOWED_TOOLS[level]);
  const deny = (DISALLOWED_TOOLS[level] || []).concat(Array.isArray(extraDeny) ? extraDeny : []);
  if (deny.length) out += ' --disallowedTools ' + psList(deny);
  return out + modeArg;
}

// #510: the mode the renderer switches this pane to after it starts, or null. With Mako's env scrub
// on (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1), Claude Code ignores --permission-mode and starts in
// default mode, so a High pane has to be moved to auto with Shift+Tab once it is up
// (renderer/permission-mode-switch.js). Only High's auto: Minimum and Medium already hold through
// their tool lists (#503), and plan mode would change how a Minimum pane works. Never a fenced role
// (no mode at all), never a Video Scout pane, which runs no Claude Code, and never a read-only role
// (Reviewer, Codebase Scout): main has checked that its deployed file grants only Read, Grep and
// Glob (read-only-roles.js), so auto mode lets nothing more through and the keystrokes would gain
// nothing (#517; the #515 merge with #518, decided under D-090).
function modeToSwitchTo(launch) {
  if (!launch || launch.videoScout === true) return null;
  if (READ_ONLY_ROLES.includes(launch.role)) return null;
  if (!permissionModeArg(launch)) return null;
  return launch.permissionMode === PERMISSION_MODE[LEVEL.HIGH] ? launch.permissionMode : null;
}

module.exports = {
  LEVEL, LEVELS, PERMISSION_MODE, ALLOWED_TOOLS, DISALLOWED_TOOLS, CLOUD_SESSION_URL, REASON,
  applyAuthority, permissionModeArg, authorityArgs, modeToSwitchTo,
};
