'use strict';
// S47 piece 3: what an agent's branch status line says, from main's `worktree-branch-status`
// answer (app/branch-status.js). Pure: no DOM, no IPC, so it is unit-tested in plain node.
//
// The line is short ("↑2 ↓1 · 3 changed") and the tooltip spells it out. A failed read shows
// "status unavailable" with the reason, never "clean" (AGENTS.md: failures refuse visibly).
// Branch and upstream names come from git and may hold any character git allows, so callers place
// the text and title with textContent / setAttribute only (agent-dom.js), never innerHTML.
//
// Wrapped in a function so its names stay out of the page's shared script scope (classic scripts
// share one; agent-dom.js already declares `api` there).

(function (global) {
const STATE = Object.freeze({
  CLEAN: 'clean', CHANGED: 'changed', CONFLICT: 'conflict', ERROR: 'error', LOADING: 'loading',
});

const ERROR_WORDS = Object.freeze({
  'git-status-failed': 'git status failed',
  'git-status-too-large': 'too many changed files to count',
  'git-status-timed-out': 'git status took too long',
  'git-status-unparseable': 'git status gave output Mako could not read',
  'git-config-check-failed': 'Mako could not check the folder’s git settings, so it did not show the result',
  'git-config-changed': 'the folder’s git settings changed while Mako read it, so it did not show the result; it reads it again on the next refresh',
  'branch-status-invalid-input': 'bad request',
  'not-authorized': 'not in Mako’s list of repos and worktrees under your projects folder',
  'unresolved-path': 'the worktree folder is missing',
  'not-a-directory': 'the worktree folder is missing',
  'enumeration-failed': 'could not list the repos and worktrees under your projects folder',
  'not-a-string': 'bad worktree path',
  'blank': 'empty worktree path',
  'too-long': 'the worktree path is too long',
  'control-char': 'the worktree path has a control character',
  'forbidden-char': 'the worktree path has a character Mako refuses ( % & | ^ < > ( ) " \' ` [ ] )',
  'not-absolute': 'the worktree path is not absolute',
  'traversal': 'the worktree path has a .. part',
  'ipc-failed': 'Mako could not ask its main process',
  'agent-being-removed': 'Mako is removing this agent',
});

// The first `max` code units of text, one fewer if the cut would split a surrogate pair, so a cut
// emoji never leaves a lone half that shows as U+FFFD in Logs (issue #639). The renderer runs with
// `nodeIntegration: false` and can't load app/slice-whole.js, so this is its copy; the view's test
// checks the two agree.
function sliceWhole(text, max) {
  const cut = String(text).slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

// What to say on screen when main refuses to work in a folder. `reason` is main's code: most pane
// starts prefix it with "cwd-", new-agent and the first launch check don't. null for a refusal that has
// nothing to do with a folder, so the caller keeps its own words.
const REFUSED_FOLDER = Object.freeze({
  'forbidden-char': ERROR_WORDS['forbidden-char'],
  'network-path': 'the worktree path is on a network or a device, not on one of this PC’s own drives',
  'invalid-working-directory': 'the worktree path is too long, not a full path, or has a control character',
});
// Faults of Mako's own, which main names apart so that they are not taken for a bad folder.
const HOME_FAULT = 'Mako could not find your Windows home folder';
const CHECK_FAULT = 'Mako could not check whether it may work in this folder';
const OWN_FAULT = Object.freeze({
  'cwd-home-unresolved': HOME_FAULT, 'cwd-home-not-a-directory': HOME_FAULT,
  'cwd-authorization-failed': CHECK_FAULT, 'cwd-reviewer-check-failed': CHECK_FAULT, 'cwd-enumeration-failed': CHECK_FAULT,
});
function folderRefusal(reason, folder) {
  const code = String(reason || '');
  const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null);
  const where = typeof folder === 'string' && folder ? `\n\n${folder}` : '';
  const fault = own(OWN_FAULT, code);
  if (fault) return `${fault}, so it did nothing (${code.slice(4)}). See Logs.${fault === CHECK_FAULT ? where : ''}`;
  if (/^fenced-cwd-/.test(code)) return `Mako could not use its own work folder for this pane, so nothing was opened (${code}). See Logs.${where}`;
  const about = code.replace(/^cwd-/, '');
  if (about === code && !own(REFUSED_FOLDER, code)) return null;
  const words = own(REFUSED_FOLDER, about) || own(ERROR_WORDS, about) || `it was refused (${about})`;
  // The check reads the whole path. An agent's own folder must keep its name: Git knows it by its path.
  // Each agent folder also holds the project's old path, so without `git worktree repair` every Git
  // command in it fails after the rename (tried with real Git, 2026-12-30).
  const fix = about === 'forbidden-char'
    ? '\n\nThe character can be in any folder of this path. Rename the project’s folder or the one above it, not an agent’s own folder.'
      + '\n\nIf the project has agents, then open a terminal in the renamed project and run: git worktree repair\nUntil then Git does not work in their folders.'
      + '\n\nLast, press ⟳ beside the repository list and pick the project again.' : '';
  return `Mako can't work in this folder: ${words.replace(/^the worktree /, 'the ')}.${where}${fix}`;
}

// What to say when Open in VS Code or Open Terminal refuses (launcher-ipc.js's answer).
function openerRefusal(name, res, folder) {
  const reason = String((res && res.reason) || 'unknown error');
  const words = res && res.folder === true ? folderRefusal(`cwd-${reason}`, folder) : null;
  if (words) return `${name} did not open.\n\n${words}`;
  const sign = /^terminal-forbidden-char U\+([0-9A-F]{4})$/.exec(reason);
  if (sign) {
    return `${name} did not open: the path has the character ${String.fromCodePoint(parseInt(sign[1], 16))}, which a terminal could read as a command.`
      + `${folder ? `\n\n${folder}` : ''}\n\nA terminal pane inside Mako works in this folder.`;
  }
  if (/-not-found$/.test(reason)) return `${name} did not open: Mako could not find the program on this PC (${reason}). See Logs.`;
  return `${name} did not open (${reason}). See Logs.`;
}

function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
function isCount(n) { return Number.isInteger(n) && n >= 0; }

function loadingView() {
  return { state: STATE.LOADING, text: 'branch status…', title: 'Reading git status for this worktree' };
}

function errorView(res, fallback) {
  const reason = (res && typeof res.error === 'string' && res.error) || fallback || 'unknown';
  const words = ERROR_WORDS[reason] || reason;
  const detail = res && typeof res.detail === 'string' && res.detail ? `\n${res.detail}` : '';
  return { state: STATE.ERROR, text: 'status unavailable', title: `Branch status unavailable: ${words}${detail}` };
}

// res: { ok: true, head, detached, upstream, ahead, behind, staged, unstaged, untracked, conflicted,
//        changed } or { ok: false, error, detail? }. Anything else is an error view.
function describeBranchStatus(res) {
  if (!res || typeof res !== 'object') return errorView(null, 'no answer');
  if (res.ok !== true) return errorView(res);
  const counts = ['staged', 'unstaged', 'untracked', 'conflicted', 'changed'];
  if (!counts.every((k) => isCount(res[k]))) return errorView(null, 'git-status-unparseable');

  const parts = [];
  const tips = [];
  const branch = res.detached ? 'detached HEAD' : (typeof res.head === 'string' && res.head ? res.head : 'unknown branch');
  tips.push(`Branch: ${branch}`);

  if (res.detached) parts.push('detached');
  else if (typeof res.upstream !== 'string' || !res.upstream) {
    parts.push('no upstream');
    tips.push('No upstream branch: not pushed yet, or pushed without -u');
  } else if (!isCount(res.ahead) || !isCount(res.behind)) {
    parts.push('upstream gone');
    tips.push(`Upstream ${res.upstream} no longer exists (deleted on the remote, or not fetched)`);
  } else {
    if (res.ahead === 0 && res.behind === 0) parts.push('in sync');
    else {
      const ab = [];
      if (res.ahead > 0) ab.push(`↑${res.ahead}`);
      if (res.behind > 0) ab.push(`↓${res.behind}`);
      parts.push(ab.join(' '));
    }
    tips.push(`Upstream ${res.upstream}: ${plural(res.ahead, 'commit', 'commits')} ahead, ${plural(res.behind, 'commit', 'commits')} behind`);
  }

  let state = STATE.CLEAN;
  if (res.conflicted > 0) {
    state = STATE.CONFLICT;
    parts.push(plural(res.conflicted, 'conflict', 'conflicts'));
  }
  if (res.changed === 0) {
    parts.push('clean');
    tips.push('No changed files');
  } else {
    if (state !== STATE.CONFLICT) state = STATE.CHANGED;
    parts.push(`${res.changed} changed`);
    tips.push(`Changed files: ${res.changed} (${res.staged} staged, ${res.unstaged} not staged, ${res.untracked} untracked, ${res.conflicted} in conflict)`);
  }
  return { state, text: parts.join(' · '), title: tips.join('\n') };
}

// The refresh loop app.js runs, kept here so it is tested without a DOM or IPC.
// deps: { ask(paths) -> Promise<answers[]> (cc.worktreeBranchStatus), apply(path, view) (fills that
// path's nodes, looked up when called), log(line), maxBatch }. refresh(paths) asks for every path in
// batches of at most maxBatch; one refresh runs at a time and a refresh asked for meanwhile runs
// once it ends, with the newest paths. A failure is logged once per path and reason.
function createBranchStatusPoller(deps) {
  const maxBatch = Number.isInteger(deps.maxBatch) && deps.maxBatch > 0 ? deps.maxBatch : 64;
  const lastError = new Map();
  let running = false;
  let pending = null;
  function note(path, reason, detail) {
    if (lastError.get(path) === reason) return;
    lastError.set(path, reason);
    deps.log(`[agent] branch status unavailable for ${JSON.stringify(path)}: ${reason}${detail ? ` (${detail})` : ''}`);
  }
  async function runBatch(batch) {
    let answers;
    let failure = null;
    try { answers = await deps.ask(batch); }
    catch (e) { failure = sliceWhole((e && e.message) || e, 300); }
    batch.forEach((path, i) => {
      let view;
      if (failure !== null) {
        view = errorView({ error: 'ipc-failed', detail: failure });
        note(path, 'ipc-failed', failure);
      } else {
        const res = Array.isArray(answers) ? answers[i] : undefined;
        view = describeBranchStatus(res);
        if (view.state === STATE.ERROR) note(path, (res && res.error) || 'no answer', res && res.detail);
        else lastError.delete(path);
      }
      deps.apply(path, view);
    });
  }
  async function refresh(paths) {
    if (running) { pending = paths; return; }
    running = true;
    try {
      const list = Array.isArray(paths) ? paths : [];
      for (let i = 0; i < list.length; i += maxBatch) await runBatch(list.slice(i, i + maxBatch));
    } finally {
      running = false;
    }
    if (pending) { const next = pending; pending = null; await refresh(next); }
  }
  return { refresh, isRunning: () => running };
}

const api = { describeBranchStatus, loadingView, errorView, createBranchStatusPoller, folderRefusal, openerRefusal, sliceWhole, STATE, ERROR_WORDS };
global.branchStatusView = api;
if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
