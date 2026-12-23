'use strict';
// S47 piece 2, part 2: the script a Mako goal pane's Stop hook runs (through the shim that
// goal-launch.js writes). It adds one Mako check in front of the ported hook (stop-hook.js, left
// unchanged as the FORK): a state file with no session id never drives a Mako pane. Mako always
// writes the pane's own session id (goal-launch.js startGoalState), so a file without one came from
// somewhere else (a checkout, upstream's own /ralph-loop) or was damaged. The stop then goes through,
// the file is left alone, and the hook exits 1, which Claude Code shows as a hook error (it shows a
// Stop hook's stderr only on a non-zero exit other than 2) and which never blocks the stop.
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

function runGoalHook({ hookInput, cwd, fsImpl = fs, pid = process.pid }) {
  if (stateHasSession(cwd, { fsImpl }) === false) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'Mako goal loop: ' + STATE_FILE.split(path.sep).join('/') +
        ' has no session id, so Mako\'s goal loop does not run it; the stop goes through and the file is left as it is.\n',
    };
  }
  return runStopHook({ hookInput, cwd, fsImpl, pid });
}

module.exports = { stateHasSession, runGoalHook };

if (require.main === module) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    let result;
    try {
      result = runGoalHook({ hookInput: Buffer.concat(chunks).toString('utf8'), cwd: process.cwd() });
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
