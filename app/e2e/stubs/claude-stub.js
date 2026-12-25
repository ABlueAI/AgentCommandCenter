'use strict';
// S74: a stand-in for the `claude` command in the cut-check scenarios (app/e2e/cut-checks.js), so a
// scenario can open Claude panes on a runner with no Claude sign-in and see exactly what Mako asked
// for. It appends one JSON line (its arguments and folder) to $MAKO_E2E_CLAUDE_LOG, prints a marker
// line into the pane, and stays running like an interactive session until the pane closes it.
// Each line typed into its pane is appended, as one JSON line, to $MAKO_E2E_CLAUDE_LOG.typed and
// echoed back into the pane, so a scenario can see that typing reached the agent. It reads nothing
// else and talks to no network. Only the scenarios put it on PATH.

const fs = require('fs');

const log = process.env.MAKO_E2E_CLAUDE_LOG;
if (!log) {
  process.stderr.write('mako-e2e claude stub: MAKO_E2E_CLAUDE_LOG is not set\n');
  process.exit(3);
}
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), at: new Date().toISOString() }) + '\n');
process.stdout.write('mako-e2e claude stub ready\r\n');
// The opening message, when Mako sends one (a crew's Builder pane): the first argument that is
// neither a flag nor a flag's value. Printed so a picture of the pane shows what it was briefed with.
const args = process.argv.slice(2);
const opening = args.find((a, i) => !a.startsWith('-') && (i === 0 || !args[i - 1].startsWith('-')));
if (opening) process.stdout.write(`mako-e2e claude stub: opening message "${opening.slice(0, 200)}"\r\n`);
// What is typed into the pane: one JSON line per line typed, kept apart from the start log so a
// scenario counting starts never counts a typed line.
let typed = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  typed += chunk;
  let i;
  while ((i = typed.search(/\r?\n|\r/)) >= 0) {
    const text = typed.slice(0, i);
    typed = typed.slice(typed[i] === '\r' && typed[i + 1] === '\n' ? i + 2 : i + 1);
    fs.appendFileSync(`${log}.typed`, JSON.stringify({ text, at: new Date().toISOString() }) + '\n');
    // PLANTED BREAK (review of #899, reverted in the next commit): a typed line recorded twice.
    fs.appendFileSync(`${log}.typed`, JSON.stringify({ text, at: new Date().toISOString() }) + '\n');
    process.stdout.write(`mako-e2e claude stub got "${text.slice(0, 200)}"\r\n`);
  }
});
// Stays running like an interactive session, also once its input closes.
setInterval(() => {}, 60000);
