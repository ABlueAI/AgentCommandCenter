'use strict';
// S74: the stand-in `claude` of app/e2e/long-output.js. It behaves as claude-stub.js does, and each
// time the scenario adds a higher number to $MAKO_E2E_CLAUDE_LOG.turns it plays up to that many turns of made-up
// agent work into its pane, several megabytes a second: a spinner line drawn over itself with
// carriage returns, a status block redrawn in place with cursor moves, prose, a coloured diff, and a
// line with emoji and wide characters. After each batch it prints "batch <n> done" on a line of its
// own and adds the number to $MAKO_E2E_CLAUDE_LOG.batches. What is typed meanwhile is read meanwhile.
const fs = require('fs');

require('./claude-stub.js');

const file = `${process.env.MAKO_E2E_CLAUDE_LOG}.turns`;
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴'];

/** One turn, about 4 KB: the bytes a terminal gets, not what is left on the screen. */
function turn(n) {
  let s = '';
  for (let i = 0; i < 24; i += 1) s += `\r\x1b[2K\x1b[38;5;208m${SPIN[i % SPIN.length]}\x1b[0m Working on step ${n} (${i}s · esc to interrupt)`;
  s += '\r\x1b[2K';
  for (let i = 0; i < 6; i += 1) s += `${i ? '\x1b[3A' : ''}\x1b[2K╭─ step ${n} ─╮\r\n\x1b[2K│ reading file ${i} of 6 │\r\n\x1b[2K╰────────────╯\r\n`;
  for (let i = 0; i < 6; i += 1) s += `  ${n}.${i} The function reads the settings once, checks each value and keeps the last good one.\r\n`;
  for (let i = 0; i < 8; i += 1) s += `\x1b[32m  + ${n}${i}  const value = read(name);\x1b[0m\r\n\x1b[31m  - ${n}${i}  var value = name;\x1b[0m\r\n`;
  return `${s}  🦈 日本語 ✓ step ${n} finished\r\n`;
}

let unread = 0;
let lastProblem = null;
/** Said once, for the scenario to print: a pane that stays silent must have a reason. */
function problem(what) {
  lastProblem = what;
  fs.appendFileSync(`${process.env.MAKO_E2E_CLAUDE_LOG}.problems`, `agent ${process.pid} could not read or play its turns: ${JSON.stringify(what)}\n`);
}

let played = 0;
let batches = 0;
let busy = false;
const flush = (s) => new Promise((resolve) => { if (process.stdout.write(s)) resolve(); else process.stdout.once('drain', resolve); });
async function play(target) {
  busy = true;
  while (played < target) {
    let s = '';
    for (let i = 0; i < 8 && played < target; i += 1) s += turn(played += 1);
    await flush(s);
    // A short breath. A terminal write is done at once, so without one the loop would never let the
    // typing in, and the agent would be done long before its pane has shown it all.
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
  batches += 1;
  await flush(`batch ${batches} done\r\n`);
  fs.appendFileSync(`${process.env.MAKO_E2E_CLAUDE_LOG}.batches`, `${batches}\n`);
  busy = false;
}
setInterval(() => {
  if (busy) return;
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    // Not there yet, or Windows holds it for a moment: read again on the next tick. Said only after
    // two seconds of it.
    unread = e.code === 'ENOENT' ? 0 : unread + 1;
    if (unread === 10) problem(e.code);
    return;
  }
  unread = 0;
  const end = text.lastIndexOf('\n');
  if (end < 0) return; // no whole line yet
  text = text.slice(0, end).split('\n').pop();
  const want = Number(text);
  if (!Number.isSafeInteger(want)) { if (lastProblem !== text) problem(text); return; }
  if (want > played) play(want).catch((e) => problem(e.message));
}, 200);

module.exports = { turn };
