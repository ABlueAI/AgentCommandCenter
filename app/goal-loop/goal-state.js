'use strict';
// S47 piece 2, goal-stopping loops: the loop's state file, written and read by Mako.
//
// The file is the one ralph-loop's setup script writes (`plugins/ralph-loop/scripts/setup-ralph-loop.sh`,
// anthropics/claude-plugins-official at 30202c767cfaf325212b3921ab484f83adaec850, Apache-2.0), in the
// same layout, so stop-hook.js (its one-for-one port) reads it unchanged:
//
//     ---
//     active: true
//     iteration: 1
//     session_id: <the pane's Claude session id, or empty>
//     max_iterations: <the cap>
//     completion_promise: "<the done-condition>"   (or null)
//     started_at: "<UTC time>"
//     ---
//
//     <the prompt>
//
// Mako's own code, not ported: the setup script takes shell arguments, and Mako writes the file from
// the dialog's fields instead. So it checks them strictly first, and refuses rather than repairs:
//   - the cap is required, a whole number from 1 to MAX_CAP (upstream's 0, "unlimited", is refused);
//   - the done-condition is one line of printable text with no `"`, `<` or `>` (upstream wraps it
//     in quotes unescaped, so a `"` or a newline would change what the hook reads back, and the hook
//     finds it between `<promise>` tags);
//   - the prompt is not empty, and no line of it is exactly `---` (the hook drops such lines, so
//     the prompt fed back would not be the one written) or starts with `iteration: ` (the hook's
//     `sed` rewrites every such line, the prompt's included);
//   - the session id, when given, is a plain token (letters, digits, `-` and `_`).
// The write is atomic (a temp file hard-linked into place, never over an existing file), so an
// existing loop is never overwritten: one pane, one loop at a time.

const fs = require('fs');
const path = require('path');
const { STATE_FILE, MAX_CAP } = require('./stop-hook');

const MAX_PROMISE_LENGTH = 200;
const MAX_PROMPT_LENGTH = 20000;

class GoalStateError extends Error {
  constructor(code, message) { super(message); this.name = 'GoalStateError'; this.code = code; }
}

function refuse(code, message) { throw new GoalStateError(code, message); }

function checkGoal({ prompt, completionPromise, maxIterations, sessionId }) {
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > MAX_CAP) {
    refuse('cap-invalid', 'The iteration cap must be a whole number from 1 to ' + MAX_CAP + '.');
  }
  if (completionPromise !== null) {
    if (typeof completionPromise !== 'string' || completionPromise.trim() === '') {
      refuse('promise-invalid', 'The done-condition must be text, or null for none.');
    }
    if (completionPromise.length > MAX_PROMISE_LENGTH) refuse('promise-too-long', 'The done-condition is too long.');
    // Printable, one line, no quote; and already in the form the hook compares (trimmed, single spaces).
    if (/["<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(completionPromise)) {
      refuse('promise-invalid', 'The done-condition must be one line with no double quote, "<" or ">".');
    }
    if (completionPromise !== completionPromise.trim().replace(/ +/g, ' ') || completionPromise === 'null') {
      refuse('promise-invalid', 'The done-condition must have no leading, trailing or repeated spaces, and not be "null".');
    }
  }
  if (typeof prompt !== 'string' || prompt.trim() === '') refuse('prompt-empty', 'The prompt is empty.');
  if (prompt.length > MAX_PROMPT_LENGTH) refuse('prompt-too-long', 'The prompt is too long.');
  if (prompt.includes('\r')) refuse('prompt-invalid', 'The prompt must use plain line ends.');
  for (const line of prompt.split('\n')) {
    if (line === '---') refuse('prompt-invalid', 'No line of the prompt may be exactly "---".');
    if (/^iteration: /.test(line)) refuse('prompt-invalid', 'No line of the prompt may start with "iteration: ".');
  }
  if (sessionId !== undefined && (typeof sessionId !== 'string' || (sessionId !== '' && !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)))) {
    refuse('session-invalid', 'The session id must be letters, digits, "-" or "_".');
  }
}

function renderState({ prompt, completionPromise, maxIterations, sessionId = '', startedAt }) {
  return [
    '---',
    'active: true',
    'iteration: 1',
    'session_id: ' + sessionId,
    'max_iterations: ' + maxIterations,
    'completion_promise: ' + (completionPromise === null ? 'null' : '"' + completionPromise + '"'),
    'started_at: "' + startedAt + '"',
    '---',
    '',
    prompt.replace(/\n+$/, ''),
    '',
  ].join('\n');
}

/**
 * Start a goal loop in `cwd` (the pane's worktree): writes `.claude/ralph-loop.local.md`.
 * Throws a GoalStateError (with a `code`) and writes nothing if a field fails its check or a loop
 * is already running there.
 */
function writeGoalState(cwd, goal, { fsImpl = fs, now = () => new Date(), pid = process.pid } = {}) {
  checkGoal(goal);
  const file = path.join(cwd, STATE_FILE);
  if (fsImpl.existsSync(file)) refuse('loop-running', 'A goal loop is already running in this folder.');
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const startedAt = now().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const temp = file + '.tmp.' + pid;
  try { fsImpl.writeFileSync(temp, renderState({ ...goal, startedAt }), { flag: 'wx' }); } catch (e) {
    if (e && e.code === 'EEXIST') refuse('temp-exists', 'A leftover file is in the way: ' + temp + '. Delete it and try again.');
    try { fsImpl.rmSync(temp, { force: true }); } catch { /* the write error below is the one to report */ }
    throw e;
  }
  try {
    // A plain rename would replace a loop that appeared since the check; link refuses instead.
    fsImpl.linkSync(temp, file);
  } catch (e) {
    try { fsImpl.rmSync(temp, { force: true }); } catch { /* the link error below is the one to report */ }
    if (e && e.code === 'EEXIST') refuse('loop-running', 'A goal loop is already running in this folder.');
    throw e;
  }
  fsImpl.rmSync(temp, { force: true });
  return file;
}

/**
 * Read a loop's progress for the pane header: `{ iteration, maxIterations, completionPromise }`,
 * or null when no loop runs in `cwd`. A file the hook would call corrupted comes back as
 * `{ corrupted: true }`, never guessed at.
 */
function readGoalState(cwd, { fsImpl = fs } = {}) {
  const file = path.join(cwd, STATE_FILE);
  let text;
  try { text = fsImpl.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw e;
  }
  const { frontmatterLines, fieldValue, stripQuotes } = require('./stop-hook')._internal;
  const front = frontmatterLines(text);
  const iteration = fieldValue(front, 'iteration');
  const max = fieldValue(front, 'max_iterations');
  const promise = fieldValue(front, 'completion_promise');
  if (!/^[0-9]+$/.test(iteration || '') || !/^[0-9]+$/.test(max || '') || Number(max) === 0 || Number(max) > MAX_CAP || promise === null) {
    return { corrupted: true };
  }
  const p = stripQuotes(promise);
  return { iteration: Number(iteration), maxIterations: Number(max), completionPromise: p === 'null' || p === '' ? null : p };
}

/** Stop a loop by hand (upstream's /cancel-ralph): removes the state file. True if one was there. */
function clearGoalState(cwd, { fsImpl = fs } = {}) {
  const file = path.join(cwd, STATE_FILE);
  try { fsImpl.rmSync(file); return true; } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    throw e;
  }
}

module.exports = { MAX_CAP, GoalStateError, checkGoal, renderState, writeGoalState, readGoalState, clearGoalState };
