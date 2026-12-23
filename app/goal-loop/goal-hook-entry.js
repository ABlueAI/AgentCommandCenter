'use strict';
// S47 piece 2, part 2: the script a Mako goal pane's Stop hook runs (through the shim that
// goal-launch.js writes). It adds three Mako steps around the ported hook (stop-hook.js, left
// unchanged as the FORK):
//
// 1. THE PANE'S OWN FOLDER. Claude Code runs a hook in the session's current folder, which follows
//    the agent's `cd` (hooks docs, "Hook handler fields": "Handlers run in the current directory").
//    The state file lives in the folder the pane started in, so after `cd app` a lookup in
//    process.cwd() found no file and the loop ended without a word (Blue's main chat, 2026-12-22).
//    The folder comes from CLAUDE_PROJECT_DIR instead: "the directory the session started in", which
//    "remains the same" after a `cd` (hooks docs, "Reference scripts by path", read 2026-12-23). With
//    no usable CLAUDE_PROJECT_DIR the hook says so and exits 1 (a hook error, never a block).
// 2. NO SESSION ID, NO LOOP. A state file with no session id never drives a Mako pane. Mako always
//    writes the pane's own session id (goal-launch.js startGoalState), so a file without one came from
//    somewhere else (a checkout, upstream's own /ralph-loop) or was damaged. The stop then goes
//    through, the file is left alone, and the hook exits 1, which Claude Code shows as a hook error
//    (it shows a Stop hook's stderr only on a non-zero exit other than 2) and which never blocks.
// 3. THE AGENT IS TOLD HOW TO FINISH. Upstream's /ralph-loop command prints the completion promise
//    into the conversation when the loop starts; Mako starts the pane with the goal's prompt only
//    (the done-condition is never spliced into the launch command). The ported hook puts the promise
//    only in `systemMessage`, which Claude Code shows to the user, and feeds back the prompt alone as
//    `reason`, which "Tells Claude why it should continue" (hooks docs, "Stop decision control",
//    read 2026-12-23). So an agent that was done in round 1 never learned the tag and the loop ran
//    to its cap (Blue's main chat, 2026-12-22). Every block's `reason` here gets one more paragraph:
//    the round, the cap, what counts as done and the exact tag to write.
// Everything else is runStopHook's, unchanged.

const fs = require('fs');
const path = require('path');
const { STATE_FILE, runStopHook, _internal } = require('./stop-hook');

function stateHasSession(cwd, { fsImpl = fs } = {}) {
  let text;
  try { text = fsImpl.readFileSync(path.join(cwd, STATE_FILE), 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return null; // no loop: the hook itself lets the stop through
    throw e;
  }
  const session = _internal.fieldValue(_internal.frontmatterLines(text), 'session_id');
  return typeof session === 'string' && session !== '';
}

// The pane's folder from Claude Code's environment, or null when it is missing or not absolute.
function projectDirFrom(env) {
  const dir = env && env.CLAUDE_PROJECT_DIR;
  if (typeof dir !== 'string' || dir === '' || /[\0\r\n]/.test(dir) || !path.isAbsolute(dir)) return null;
  return dir;
}

// The paragraph added to every block's `reason`. `promise` is the state file's completion promise
// (already unquoted), or null/'null'/'' for none; `round` is the round about to start.
function doneInstruction(promise, round, max) {
  const head = 'Mako goal loop: round ' + round + ' of ' + max + '.';
  if (promise === null || promise === undefined || promise === '' || promise === 'null') {
    return head + ' This goal has no done-condition, so it runs until round ' + max + ' ends.';
  }
  return head + ' The goal is done when this is true: ' + promise + '. When it is true, and only then, end your' +
    ' reply with this line, exactly as written: <promise>' + promise + '</promise>. Never write that line' +
    ' while it is not true. The loop also stops after round ' + max + '.';
}

// The state's promise and counters as the ported hook reads them, or null when it can't read them
// (then runStopHook reports the problem itself).
function stateFacts(text) {
  const front = _internal.frontmatterLines(text);
  const iteration = _internal.fieldValue(front, 'iteration');
  const max = _internal.fieldValue(front, 'max_iterations');
  const promise = _internal.fieldValue(front, 'completion_promise');
  if (iteration === null || max === null || promise === null) return null;
  if (!/^[0-9]+$/.test(iteration) || !/^[0-9]+$/.test(max)) return null;
  return { iteration: Number(iteration), max: Number(max), promise: _internal.stripQuotes(promise) };
}

function runGoalHook({ hookInput, cwd, fsImpl = fs, pid = process.pid }) {
  if (typeof cwd !== 'string' || cwd === '') {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'Mako goal loop: Claude Code gave the hook no CLAUDE_PROJECT_DIR (the folder the pane started in), so the loop can\'t find its state file; the stop goes through.\n',
    };
  }
  if (stateHasSession(cwd, { fsImpl }) === false) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'Mako goal loop: ' + STATE_FILE.split(path.sep).join('/') +
        ' has no session id, so Mako\'s goal loop does not run it; the stop goes through and the file is left as it is.\n',
    };
  }
  let facts = null;
  try { facts = stateFacts(fsImpl.readFileSync(path.join(cwd, STATE_FILE), 'utf8')); } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  const result = runStopHook({ hookInput, cwd, fsImpl, pid });
  if (result.exitCode !== 0 || !result.stdout || !facts) return result;
  let out;
  try { out = JSON.parse(result.stdout); } catch { return result; } // a plain message: the loop ended
  if (!out || out.decision !== 'block' || typeof out.reason !== 'string') return result;
  out.reason = out.reason.replace(/\n+$/, '') + '\n\n' + doneInstruction(facts.promise, facts.iteration + 1, facts.max);
  return { exitCode: result.exitCode, stdout: JSON.stringify(out, null, 2) + '\n', stderr: result.stderr };
}

module.exports = { stateHasSession, runGoalHook, projectDirFrom, doneInstruction };

if (require.main === module) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    let result;
    try {
      result = runGoalHook({ hookInput: Buffer.concat(chunks).toString('utf8'), cwd: projectDirFrom(process.env) });
    } catch (e) {
      // As stop-hook.js: exit 1, which Claude Code shows as a hook error and which never blocks the stop.
      process.stderr.write('Mako goal loop: stop hook failed: ' + (e && e.message ? e.message : String(e)) + '\n');
      process.exitCode = 1;
      return;
    }
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  });
}
