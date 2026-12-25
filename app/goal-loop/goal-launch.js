'use strict';
// S47 piece 2, goal-stopping loops, part 2: starting a Claude pane as a goal loop.
//
// Part 1 (PR #751) added the Stop hook (stop-hook.js, the ralph-loop FORK port) and its state file
// (goal-state.js). This module is the launch side, used only by pty-start in main.js:
//
//   1. goalLaunchRefusal checks the renderer's `goal` field, before the admission claim. A goal is
//      allowed only on a bare Claude pane (the New Agent dialog's Plain choice with Claude): never a
//      role, a fenced role, Video Scout, Codex, Gemini or a plain shell, never with a resume, and never
//      with a separate opening prompt. Its prompt goes into the -Command string, so it must also pass
//      the opening-prompt allowlist (opening-prompt.js); its done-condition and cap get goal-state.js's
//      own checks. Every refusal is a bounded constant, never the value.
//   2. prepareGoalShim writes, in Mako's user-data folder, the `.cmd` file the hook runs through. The
//      chain is pane status's (pane-status-runtime-shim.js, measured on Windows): Claude Code spawns
//      the exec-form hook `cmd.exe /d /c <shim>` with no shell; the shim sets ELECTRON_RUN_AS_NODE=1
//      for its own child only (setlocal) and runs goal-hook-entry.js on Mako's own Electron. Unlike
//      pane status, the hook's stdout is the loop's answer to Claude Code (`{"decision":"block"...}`),
//      so the shim passes stdout, stderr and the exit code through instead of discarding them.
//   3. goalSettings is the goal's one Stop hook, that exec-form entry. pty-start merges it into the
//      launch's single `--settings` (lane-receipt.js withStopHook, before S96's appsOffDefinition),
//      which reaches the command only through main's own MAKO_LAUNCH_ROLE_SETTINGS, so no renderer
//      text is spliced into -Command. GOAL_SETTINGS_ENV and goalSettingsArg, the earlier second
//      `--settings`, are no longer used by the launch (only goal-launch.test.js); removing them is a
//      follow-up.
//   4. startGoalState writes the loop's state file in the pane's folder with the pane's main-minted
//      Claude session id, so the hook drives this session only (stop-hook.js's session check), and a
//      second loop in the same folder is refused (goal-state.js).

const fs = require('fs');
const path = require('path');
const { isSafeOpeningPrompt } = require('../opening-prompt');
const { checkGoal, writeGoalState, clearGoalState, GoalStateError } = require('./goal-state');
const { STATE_FILE, _internal: hookInternal } = require('./stop-hook');
const shimMod = require('../pane-status/pane-status-runtime-shim');

const GOAL_SETTINGS_ENV = 'MAKO_GOAL_SETTINGS';
const GOAL_FIELDS = new Set(['prompt', 'doneCondition', 'maxIterations']);
const SHIM_DIR = 'goal-loop';
const SHIM_BASENAME = 'goal-stop-hook.cmd';
// Claude Code's hook timeout, in seconds. The hook reads one state file and the transcript's tail.
const HOOK_TIMEOUT_SECONDS = 30;

const REASON = Object.freeze({
  NOT_OBJECT: 'goal-malformed',
  UNKNOWN_FIELD: 'goal-unknown-field',
  NOT_CLAUDE_PANE: 'goal-needs-plain-claude-pane',
  WITH_RESUME: 'goal-with-resume',
  WITH_OPENING_PROMPT: 'goal-with-opening-prompt',
  NO_FOLDER: 'goal-needs-folder',
  PROMPT_INVALID: 'goal-prompt-invalid',
  NOT_WINDOWS: 'goal-windows-only',
  SHIM_PATH: 'goal-shim-path-refused',
  SHIM_WRITE: 'goal-shim-write-failed',
  SESSION_MISSING: 'goal-session-missing',
  STATE_WRITE: 'goal-state-write-failed',
});

// The goal's checks, as one bounded reason or null. `launch` is pty-launch-classify's result; `opts`
// is the whole pty-start payload (for the resume and opening-prompt checks).
function goalLaunchRefusal(goal, launch, opts) {
  if (goal === undefined || goal === null) return null;
  if (typeof goal !== 'object' || Array.isArray(goal)) return REASON.NOT_OBJECT;
  if (Object.keys(goal).some((key) => !GOAL_FIELDS.has(key))) return REASON.UNKNOWN_FIELD;
  if (!launch || launch.kind !== 'cli' || launch.cli !== 'claude' || launch.fenced === true || launch.videoScout === true) {
    return REASON.NOT_CLAUDE_PANE;
  }
  const o = opts || {};
  if (o.resumeSessionId !== undefined && o.resumeSessionId !== null) return REASON.WITH_RESUME;
  if (o.initialPrompt !== undefined && o.initialPrompt !== '') return REASON.WITH_OPENING_PROMPT;
  // A goal runs in a worktree the dialog names, never in the home-folder fallback, where its state
  // file would land in the user's own .claude folder.
  if (o.cwd === undefined) return REASON.NO_FOLDER;
  // The prompt becomes the pane's opening prompt, so it must pass that allowlist (no quote, `$`,
  // backtick or newline) as well as the state file's own rules.
  if (typeof goal.prompt !== 'string' || goal.prompt === '' || !isSafeOpeningPrompt(goal.prompt)) return REASON.PROMPT_INVALID;
  try {
    checkGoal(toStateGoal(goal));
  } catch (e) {
    if (e instanceof GoalStateError) return 'goal-' + e.code;
    throw e;
  }
  return null;
}

function toStateGoal(goal, sessionId) {
  const done = goal.doneCondition;
  const out = {
    prompt: goal.prompt,
    // An empty done-condition means none: the loop then runs to its cap.
    completionPromise: done === undefined || done === null || done === '' ? null : done,
    maxIterations: goal.maxIterations,
  };
  if (sessionId !== undefined) out.sessionId = sessionId;
  return out;
}

function shimPathFor(userDataPath) {
  return path.join(userDataPath, SHIM_DIR, SHIM_BASENAME);
}

// The shim's text. CRLF throughout, `%` doubled inside the quoted paths, as pane status's shim.
// `exit /b %ERRORLEVEL%` hands the hook's own exit code back to Claude Code.
function buildGoalShimContent(runtimePath, entryPath) {
  for (const p of [runtimePath, entryPath]) {
    const verdict = shimMod.validateShimPath(p);
    if (!verdict.ok) throw new Error('buildGoalShimContent: ' + verdict.reason);
  }
  const q = (p) => '"' + String(p).replace(/%/g, '%%') + '"';
  return [
    '@echo off',
    'setlocal',
    'set "ELECTRON_RUN_AS_NODE=1"',
    q(runtimePath) + ' ' + q(entryPath),
    'exit /b %ERRORLEVEL%',
  ].join('\r\n') + '\r\n';
}

// Write the shim if it is missing or differs (a new Electron path after an update). Atomic: a temp
// file written with `wx`, then renamed over the old shim. Returns { ok, shimPath } or { ok:false, reason }.
function prepareGoalShim({ userDataPath, runtimePath, entryPath, fsImpl = fs, pid = process.pid }) {
  const shimPath = shimPathFor(userDataPath);
  if (!shimMod.validateShimPath(shimPath).ok) return { ok: false, reason: REASON.SHIM_PATH };
  let content;
  try { content = buildGoalShimContent(runtimePath, entryPath); } catch { return { ok: false, reason: REASON.SHIM_PATH }; }
  try {
    let current = null;
    try { current = fsImpl.readFileSync(shimPath, 'utf8'); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
    if (current === content) return { ok: true, shimPath };
    fsImpl.mkdirSync(path.dirname(shimPath), { recursive: true });
    const temp = shimPath + '.tmp.' + pid;
    fsImpl.rmSync(temp, { force: true });
    fsImpl.writeFileSync(temp, content, { flag: 'wx' });
    try { fsImpl.renameSync(temp, shimPath); } catch (e) {
      try { fsImpl.rmSync(temp, { force: true }); } catch { /* the rename error is the one reported */ }
      throw e;
    }
  } catch (e) {
    return { ok: false, reason: REASON.SHIM_WRITE, code: e && typeof e.code === 'string' ? e.code : undefined };
  }
  return { ok: true, shimPath };
}

// The Stop hook entry: exec form, so Claude Code spawns cmd.exe directly with these argv elements.
function goalHookEntry({ cmdExe, shimPath }) {
  if (typeof cmdExe !== 'string' || !path.isAbsolute(cmdExe)) throw new Error('goalHookEntry: cmdExe must be an absolute path');
  const verdict = shimMod.validateShimPath(shimPath);
  if (!verdict.ok) throw new Error('goalHookEntry: ' + verdict.reason);
  return { type: 'command', command: cmdExe, args: ['/d', '/c', shimMod.escapeForCmd(shimPath)], timeout: HOOK_TIMEOUT_SECONDS };
}

function goalSettings(options) {
  return { hooks: { Stop: [{ matcher: '', hooks: [goalHookEntry(options)] }] } };
}

// `encode` is role-definition-resolver's encodeRoleArg, passed in so both settings arguments share it.
function goalSettingsArg(options, encode) {
  if (typeof encode !== 'function') throw new Error('goalSettingsArg: an encoder is required');
  return encode(goalSettings(options));
}

// Write the state file for a checked goal in the pane's folder, bound to its Claude session.
// Returns { ok:true, file } or { ok:false, reason } (bounded; a GoalStateError's code, never a path).
function startGoalState(cwd, goal, sessionId, deps = {}) {
  if (typeof sessionId !== 'string' || sessionId === '') return { ok: false, reason: REASON.SESSION_MISSING };
  try {
    return { ok: true, file: writeGoalState(cwd, toStateGoal(goal, sessionId), deps) };
  } catch (e) {
    if (e instanceof GoalStateError) return { ok: false, reason: 'goal-' + e.code };
    return { ok: false, reason: REASON.STATE_WRITE, code: e && typeof e.code === 'string' ? e.code : undefined };
  }
}

// After a failed spawn: remove the state file this launch wrote, so a later launch isn't refused as
// "a loop is already running". Returns { ok:true }, or { ok:false, code } when it could not (the
// caller says so in Logs, with the error's code).
function undoGoalState(cwd, deps = {}) {
  try { clearGoalState(cwd, deps); return { ok: true }; } catch (e) {
    return { ok: false, code: e && typeof e.code === 'string' ? e.code : 'unknown' };
  }
}

// When a goal pane's process ends or the pane is closed: remove its state file, but only when the
// file still names this pane's own session (a file from another session is left alone). Returns
// { ok:true, removed } or { ok:false, code } (the caller says so in Logs).
function endGoalState(cwd, sessionId, { fsImpl = fs } = {}) {
  const file = path.join(cwd, STATE_FILE);
  let text;
  try { text = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, removed: false };
    return { ok: false, code: e && typeof e.code === 'string' ? e.code : 'unknown' };
  }
  const session = hookInternal.fieldValue(hookInternal.frontmatterLines(text), 'session_id');
  if (typeof sessionId !== 'string' || sessionId === '' || session !== sessionId) return { ok: true, removed: false };
  try { fsImpl.rmSync(file); } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, removed: false };
    return { ok: false, code: e && typeof e.code === 'string' ? e.code : 'unknown' };
  }
  return { ok: true, removed: true };
}

// Blue's "clear the stopped loop's file" from the dialog: refused while any live Mako goal pane runs
// in that folder (`liveDirs`, compared with `sameFolder`), so it can never stop a running loop.
// Returns { ok:true, removed } or { ok:false, reason } (bounded).
function clearStoppedGoalState(cwd, liveDirs, sameFolder, deps = {}) {
  if (typeof sameFolder !== 'function') throw new Error('clearStoppedGoalState: sameFolder is required');
  let live;
  try { live = (liveDirs || []).some((d) => sameFolder(d, cwd)); } catch { return { ok: false, reason: 'goal-clear-check-failed' }; }
  if (live) return { ok: false, reason: 'goal-loop-live' };
  try { return { ok: true, removed: clearGoalState(cwd, deps) }; } catch (e) {
    return { ok: false, reason: 'goal-clear-failed', code: e && typeof e.code === 'string' ? e.code : undefined };
  }
}

module.exports = {
  endGoalState, clearStoppedGoalState,
  GOAL_SETTINGS_ENV, GOAL_FIELDS, REASON, SHIM_BASENAME, HOOK_TIMEOUT_SECONDS,
  goalLaunchRefusal, toStateGoal, shimPathFor, buildGoalShimContent, prepareGoalShim,
  goalHookEntry, goalSettings, goalSettingsArg, startGoalState, undoGoalState,
};
