'use strict';
// S74: a stand-in for the `claude` command in the cut-check scenarios (app/e2e/cut-checks.js), so a
// scenario can open Claude panes on a runner with no Claude sign-in and see exactly what Mako asked
// for. It appends one JSON line (its arguments and folder) to $MAKO_E2E_CLAUDE_LOG, prints a marker
// line into the pane, and stays running like an interactive session until the pane closes it.
// It reads nothing else and talks to no network. Only the scenarios put it on PATH.

const fs = require('fs');

const log = process.env.MAKO_E2E_CLAUDE_LOG;
if (!log) {
  process.stderr.write('mako-e2e claude stub: MAKO_E2E_CLAUDE_LOG is not set\n');
  process.exit(3);
}
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), at: new Date().toISOString() }) + '\n');
process.stdout.write('mako-e2e claude stub ready\r\n');
setInterval(() => {}, 60000);
