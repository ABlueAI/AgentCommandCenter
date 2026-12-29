'use strict';
// Run: node app/renderer/recorded-prompt.test.js
// S74 (checklist step 86): the brain tab's permission card and a REAL Claude Code permission prompt for
// a long, several-line command (app/e2e/fixtures/claude-permission-prompt.json, recorded with
// scripts/record-claude-prompt.js). The card must show the whole command, or say that it doesn't.
// Here the recorded screen goes through the brain tab's own reader; app/e2e/brain-card-answer.js
// plays the same bytes in a real pane and reads the card itself.

const fs = require('fs');
const path = require('path');
const { screenLines, readPrompt, keysForAction, promptSignature } = require('./brain-stage.js');
const { isChrome } = require('./pty-parser.js');
const { cardVerdict } = require('../e2e/brain-card-answer.js');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; } else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// The screen a recording draws. It knows only the codes the recordings use and refuses any other, so
// a new recording can't be half read.
function rowsOf({ cols, rows, bytes }) {
  const grid = Array.from({ length: rows }, () => Array(cols).fill(' '));
  let x = 0, y = 0;
  for (const [, esc, args, code, char] of bytes.matchAll(/(\x1b\[([0-9;?]*)([A-Za-z]))|([\s\S])/gu)) {
    if (!esc) {
      if (char === '\r') x = 0;
      else if (char === '\n') y += 1;
      else if (char < ' ' || x >= cols || y >= rows) throw new Error(`unexpected character ${JSON.stringify(char)} at ${y},${x}`);
      else { grid[y][x] = char; x += 1; }
    } else if (code === 'H') { const [r, c] = args.split(';'); y = (Number(r) || 1) - 1; x = (Number(c) || 1) - 1; }
    else if (code === 'G') x = (Number(args) || 1) - 1;
    else if (code === 'B') y += Number(args) || 1;
    else if (code === 'C') x += Number(args) || 1;
    else if (code === 'K' && (args === '' || args === '0')) grid[y].fill(' ', x);
    else if (code === 'J' && args === '2') grid.forEach((r) => r.fill(' '));
    else if (code !== 'm' && !(args.startsWith('?') && /[hl]/.test(code))) throw new Error(`unknown code ${JSON.stringify(esc)}`);
  }
  return grid.map((r) => ({ text: r.join('').trimEnd(), wrapped: false }));
}
const read = (rows) => { const s = screenLines(rows, { isChrome }); return readPrompt(s.lines, { truncated: s.truncated }); };
const verdict = (p, command) => cardVerdict({ detail: p.detail, incomplete: p.complete !== true }, command);

const { claudeCode, command, screens } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'e2e', 'fixtures', 'claude-permission-prompt.json'), 'utf8'));

process.stdout.write(`\nrecorded on ${claudeCode}\n`);
const whole = read(rowsOf(screens.whole));
assert(whole && whole.kind === 'permission' && whole.question === 'Do you want to proceed?', 'the prompt is read as a permission request');
assert(command.split('\n').length === 3 && verdict(whole, command) === 'whole' && whole.complete === true, 'every word of the three-line command is on the card, and it does not say it is cut');
assert(JSON.stringify(whole.options.map((o) => o.n)) === '[1,2,3,4]', 'the four choices are read');
const task = { state: 'needs', status: 'attention', prompt: whole };
const press = (action, answer) => keysForAction(action, task, promptSignature(whole), answer);
assert(press('deny').ok === true && press('deny').keys === '\x1b', 'Deny is one key, Esc');
assert(['allowOnce', 'answer'].every((action) => press(action, 'opt-1').ok === false), 'no button approves it');

process.stdout.write('\na pane too low for the whole prompt\n');
const cut = read(rowsOf(screens.cut));
assert(verdict(cut, command) === 'says it is cut', 'the card says it can\'t show the whole request');
// The command's own words can look like the prompt's header once the real one is off the screen.
const lookalike = (row) => read(rowsOf(screens.cut).map((r) => (r.text.includes("'two'") ? { ...r, text: ` │ ${row}` } : r)));
assert(['Fetch', 'Bash command', 'Read file'].every((row) => lookalike(row).detail.includes(row) && verdict(lookalike(row), command) === 'says it is cut'), 'also when a line of the command reads like the prompt\'s own header');

process.stdout.write('\na very wide pane\n');
// Claude Code draws a line up to the pane's width; a pane across a wide monitor has more than 200 columns.
const wide = (length, question = 'Do you want to proceed?') => {
  const line = `echo ${'made-up '.repeat(400)}`.slice(0, length - 4) + 'LAST';
  const p = read([' Bash command', ' Run shell command', ` │ ${line}`, '', ` ${question}`, ' ❯ 1. Yes', '   2. No', ' esc to cancel'].map((text) => ({ text })));
  return [verdict(p, line), p.complete, p.question === question];
};
const is = (got, ...want) => JSON.stringify(got) === JSON.stringify(want);
assert(is(wide(230), 'whole', true, true) && is(wide(2000), 'whole', true, true), 'a command line of 230 characters is shown whole, and one of 2,000 too');
assert(is(wide(2001), 'says it is cut', false, true), 'one of 2,001 is cut, and the card says so');
const asks = (length) => `Do you want to edit ${'a'.repeat(length)}?`;
assert(is(wide(50, asks(300)), 'whole', true, true) && is(wide(50, asks(2100)), 'says it is cut', false, false), 'the same holds for a long question');

process.stdout.write('\nplanted break\n');
const dropped = read(rowsOf(screens.whole).filter((r) => !r.text.includes("'two'")));
assert(verdict(dropped, command) === 'CUT WITHOUT SAYING SO', 'a line of the command missing without a word is caught');

process.stdout.write(`\nrecorded-prompt: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
