'use strict';
// S74: the stand-in `claude` of app/e2e/quit-leaves-nothing.js. It behaves as claude-stub.js does, and
// starts programs of its own, as an agent does:
//   child    a command in its pane, sharing the pane's screen (a test run);
//   server   a program cut loose from the pane, as a dev server started in the background is;
//   orphan   the same, but started by a program that has already ended, so nothing links it to the pane.
// Every program writes its name and process ID to <log>.tree, so the check can find exactly these again.
// Each ends by itself after LIFE_MS, so a failed check leaves nothing on the machine for long.
//   node tree-stub.js --as <name> <pane>     is one of those programs (or the one typed into a + Shell).
const fs = require('fs');
const helpers = require('../../helper-programs.js');

const LIFE_MS = 240000;
const log = process.env.MAKO_E2E_CLAUDE_LOG;
const at = process.argv.indexOf('--as');
const kind = at > 0 ? process.argv[at + 1] : 'agent';
// A pane is named by its agent's own process ID.
const pane = at > 0 ? process.argv[at + 2] : String(process.pid);

function start(as, cutLoose) {
  helpers.spawn(process.execPath, [__filename, '--as', as, pane],
    cutLoose ? { detached: true, stdio: 'ignore', windowsHide: true } : { stdio: 'inherit' }).unref();
}

if (kind === 'starter') { // starts the orphan and ends at once
  start('orphan', true);
} else if (log && process.argv[2] !== '--version') {
  fs.appendFileSync(`${log}.tree`, `${JSON.stringify({ kind, pane, pid: process.pid })}\n`);
  if (kind === 'agent' || kind === 'typed') {
    start('child', false);
    start('server', true);
    if (kind === 'agent') start('starter', true);
  }
  setTimeout(() => process.exit(0), LIFE_MS);
}
if (kind === 'agent') require('./claude-stub.js');
