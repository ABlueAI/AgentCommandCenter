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
function authorityArgs(launch) {
  const modeArg = permissionModeArg(launch);
  if (!modeArg) return '';
  const level = MODE_LEVEL[launch.permissionMode];
  let out = ' --allowedTools ' + psList(ALLOWED_TOOLS[level]);
  if (DISALLOWED_TOOLS[level]) out += ' --disallowedTools ' + psList(DISALLOWED_TOOLS[level]);
  return out + modeArg;
}

// #510: the mode the renderer switches a pane to after launch, or null for none. With the env scrub
// on, Claude Code ignores `--permission-mode` and starts every pane in its default ("manual") mode
// (verified on 2.1.339, docs/AUTHORITY-LEVELS.md), so the renderer presses Shift+Tab until the
// status line shows this mode (renderer/auto-mode-switch.js). Main decides who gets it, from the same
// re-checked mode the command carries: an unfenced Claude pane at High (auto) or Medium (accept
// edits). Minimum keeps its denied edit tools and no switch (issue #510); fenced roles, shells and
// other CLIs never get one, because they get no permission mode at all.
const SWITCHED_MODES = Object.freeze(new Set([PERMISSION_MODE[LEVEL.HIGH], PERMISSION_MODE[LEVEL.MEDIUM]]));
function postLaunchModeSwitch(launch) {
  if (!launch || launch.fenced === true || launch.authorityApplied !== true) return null;
  if (!permissionModeArg(launch)) return null;
  return SWITCHED_MODES.has(launch.permissionMode) ? launch.permissionMode : null;
}

module.exports = {
  LEVEL, LEVELS, PERMISSION_MODE, ALLOWED_TOOLS, DISALLOWED_TOOLS, CLOUD_SESSION_URL, REASON,
  applyAuthority, permissionModeArg, authorityArgs, postLaunchModeSwitch,
};
