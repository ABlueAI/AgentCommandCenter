'use strict';
// S74: a stand-in for `claude` in the terminal paste check (app/e2e/terminal-paste.js). Like Claude
// Code it reads the pane's keys raw and turns bracketed paste on. It clears the pane and draws one
// word at the top left for the scenario to select, and writes what it gets to files, never to the
// network:
//   <log>              one line at start: { argv, cwd, tty, cols, rows }
//   <log>.input.jsonl  one line per read: { text }, exactly the characters the pane gave it
// When <log>.osc52 appears (the text to plant), it asks the terminal once to set the clipboard to that
// text (OSC 52, as Claude Code's "Copied!" does), then to tell it the clipboard, and writes
// <log>.osc52.sent. Set comes first: Mako logs only the first refusal in full.

const fs = require('fs');

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') { process.stdout.write('2.1.330 (Claude Code)\n'); process.exit(0); }
const log = process.env.MAKO_E2E_CLAUDE_LOG;
if (!log) { process.stderr.write('mako-e2e paste stub: MAKO_E2E_CLAUDE_LOG is not set\n'); process.exit(3); }

const tty = !!(process.stdin.isTTY && typeof process.stdin.setRawMode === 'function');
if (tty) process.stdin.setRawMode(true);
process.stdin.on('data', (b) => fs.appendFileSync(`${log}.input.jsonl`, JSON.stringify({ text: b.toString('utf8') }) + '\n'));
process.stdin.resume();
process.stdout.write('\x1b[?2004h\x1b[2J\x1b[Hmakocopyword\r\nmako-e2e paste stub ready\r\n', () => {
  fs.appendFileSync(log, JSON.stringify({ argv: args, cwd: process.cwd(), tty, cols: process.stdout.columns, rows: process.stdout.rows }) + '\n');
});

const timer = setInterval(() => {
  if (!fs.existsSync(`${log}.osc52`)) return;
  clearInterval(timer);
  const text = fs.readFileSync(`${log}.osc52`, 'utf8');
  process.stdout.write(`\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07\x1b]52;c;?\x07osc52 sent\r\n`, () => fs.writeFileSync(`${log}.osc52.sent`, '1'));
}, 200);
setInterval(() => {}, 60000);
