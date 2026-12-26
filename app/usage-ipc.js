'use strict';
// S11 usage panel (pure; main.js injects the I/O). One invoke-only channel, `usage-read`:
//   trusted-sender gate -> read the usage file (usage/usage-file.js) with a size cap -> validated
//   numbers only.
// The renderer sends nothing and never receives a path except inside `setupLine`, the statusLine
// setting it offers to copy for Blue (a fixed, main-built string naming node.exe by its absolute path
// and this copy's usage-statusline.js). No claude.ai login, cookie or token is read or stored (docs/USAGE-PANEL.md).
//
// Only the stable copy offers that line (`offerSetup`). The dev copy is where agents change code, and
// like its pane-status controller (instance-profile.js) it must never get Claude Code to run its
// files for every session; it still reads and shows the shared figures.

const usageFile = require('./usage/usage-file');

// An absolute local path a command line can quote: a drive letter or a leading slash, and no
// character a shell still acts on inside double quotes: `"` ends the quoted path, `$` and a
// backtick expand in Git Bash, `%` and `!` in cmd.exe, and a control character breaks the line.
function isQuotableAbsolutePath(p) {
  return typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/')) && !/["$`%!\x00-\x1f]/.test(p);
}

// Why the stable copy offers no setup line, as a bounded reason (the renderer shows it) and the one
// line logged for Blue. Reasons from helper-programs' resolve('node') are kept, so an unreadable
// node.exe isn't reported as a missing one.
const SETUP_PROBLEMS = {
  'node-not-found': 'node.exe wasn\'t found in Program Files\\nodejs (64-bit or x86). Install Node.js there and restart Mako.',
  'node-executable-unreadable': 'node.exe is in Program Files\\nodejs but Mako can\'t read it (a permissions error). Fix that file\'s permissions and restart Mako.',
  'node-path-unquotable': 'node.exe\'s path isn\'t a drive-letter path, or has a character a command line can\'t quote safely (" $ ` % ! or a control character).',
  'script-path-unquotable': 'this copy\'s folder isn\'t a drive-letter path, or has a character a command line can\'t quote safely (" $ ` % ! or a control character). Run Mako from a plain folder such as D:\\Mako.',
};

function buildSetupLine(scriptPath, nodePath) {
  // #593: node is named by its absolute path, the node.exe main found in its fixed install folders
  // (helper-programs.js), never a bare `node` that the shell would look up through PATH, where a
  // program placed earlier could stand in for it (the same fix #587 made for the fenced roles' hook).
  if (!isQuotableAbsolutePath(nodePath)) throw new Error('usage-ipc: nodePath must be an absolute path with no quote.');
  if (!isQuotableAbsolutePath(scriptPath)) throw new Error('usage-ipc: scriptPath must be an absolute path with no quote.');
  // Forward slashes: on Windows Claude Code may run the command through Git Bash, which eats
  // backslashes (https://code.claude.com/docs/en/statusline, "Windows configuration").
  const slash = (x) => String(x).replace(/\\/g, '/');
  return '"statusLine": ' + JSON.stringify({ type: 'command', command: `"${slash(nodePath)}" "${slash(scriptPath)}"` });
}

function createUsageIpc(deps) {
  const assessSender = deps && deps.assessSender; // (event) => { ok, reason? }
  const statFile = deps && deps.statFile;         // (path) => { size }
  const readFile = deps && deps.readFile;         // (path) => string
  const filePath = deps && deps.filePath;
  const scriptPath = deps && deps.scriptPath;
  const offerSetup = deps && deps.offerSetup;
  const nodePath = deps && deps.nodePath;         // absolute node.exe main found, or null when none
  const nodeProblem = deps && deps.nodeProblem;   // helper-programs' reason when nodePath is null
  const logRefusal = (deps && deps.logRefusal) || (() => {});
  for (const [name, fn] of [['assessSender', assessSender], ['statFile', statFile], ['readFile', readFile]]) {
    if (typeof fn !== 'function') throw new Error(`usage-ipc: ${name} must be a function.`);
  }
  if (typeof filePath !== 'string' || !filePath) throw new Error('usage-ipc: filePath is required.');
  if (typeof scriptPath !== 'string' || !scriptPath) throw new Error('usage-ipc: scriptPath is required.');
  if (typeof offerSetup !== 'boolean') throw new Error('usage-ipc: offerSetup must be true or false.');
  if (nodePath !== null && typeof nodePath !== 'string') throw new Error('usage-ipc: nodePath must be a path or null.');
  if (nodeProblem !== undefined && nodeProblem !== null && typeof nodeProblem !== 'string') throw new Error('usage-ipc: nodeProblem must be a reason or null.');
  // The stable copy offers no line when it can't build a safe one: no node.exe in its install
  // folders (a line naming node through PATH is what #593 removed), or a path the command can't
  // quote. Startup never throws for it; the first trusted read logs why, once, and every result
  // carries the bounded reason so the panel doesn't mistake this for the dev copy.
  let setupProblem;
  if (offerSetup) {
    if (!nodePath) setupProblem = nodeProblem === 'node-executable-unreadable' ? nodeProblem : 'node-not-found';
    else if (!isQuotableAbsolutePath(nodePath)) setupProblem = 'node-path-unquotable';
    else if (!isQuotableAbsolutePath(scriptPath)) setupProblem = 'script-path-unquotable';
  }
  // Undefined in the dev copy, so it is left out of every result below and no Set up button shows.
  const setupLine = offerSetup && !setupProblem ? buildSetupLine(scriptPath, nodePath) : undefined;
  let setupProblemShown = !setupProblem;
  const withSetup = (result) => {
    if (setupLine !== undefined) return Object.assign(result, { setupLine });
    return setupProblem ? Object.assign(result, { setupUnavailable: setupProblem }) : result;
  };
  // A bad file is refused visibly, but once per reason, not on every 30-second poll.
  const logged = new Set();
  function refuseOnce(reason) {
    if (!logged.has(reason)) { logged.add(reason); logRefusal(`Usage panel: ${reason}`); }
    return withSetup({ ok: false, reason });
  }

  function handleRead(event) {
    const g = assessSender(event);
    if (!g.ok) { logRefusal(`Usage read refused: ${g.reason}`); return { ok: false, reason: g.reason }; }
    if (!setupProblemShown) {
      setupProblemShown = true;
      logRefusal(`Usage panel: no Set up line (${setupProblem}): ${SETUP_PROBLEMS[setupProblem]}`);
    }
    let text;
    try {
      const st = statFile(filePath);
      if (!st || typeof st.size !== 'number' || st.size > usageFile.MAX_FILE_BYTES) return refuseOnce('usage-file-too-large');
      text = readFile(filePath);
    } catch (err) {
      // Not there yet: the status line isn't set up, or no session has had a reply since.
      if (err && err.code === 'ENOENT') return withSetup({ ok: true, state: 'not-set-up' });
      return refuseOnce('usage-file-unreadable');
    }
    const parsed = usageFile.parseSnapshot(text);
    if (!parsed.ok) return refuseOnce(parsed.reason);
    logged.clear();
    return withSetup({
      ok: true,
      state: 'ok',
      capturedAt: parsed.capturedAt,
      fiveHour: parsed.fiveHour,
      sevenDay: parsed.sevenDay,
    });
  }

  return { handleRead, setupLine };
}

module.exports = { createUsageIpc, buildSetupLine, SETUP_PROBLEMS };
