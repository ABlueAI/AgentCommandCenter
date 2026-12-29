'use strict';
// S74: the stand-in `claude` of app/e2e/long-output.js. It behaves as claude-stub.js does, and each
// time the scenario raises the number in $MAKO_E2E_CLAUDE_LOG.turns it plays that many turns of made-up
// agent work into its pane, as fast as the pane takes them: a spinner line drawn over itself with
// carriage returns, a status block redrawn in place with cursor moves, prose, a coloured diff, and a
// line with emoji and wide characters. After each batch it prints "batch <n> done" on a line of its own.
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
  }
  batches += 1;
  await flush(`batch ${batches} done\r\n`);
  busy = false;
}
setInterval(() => {
  if (busy) return;
  let want = 0;
  try { want = Number(fs.readFileSync(file, 'utf8')) || 0; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (want > played) play(want);
}, 200);

module.exports = { turn };
