'use strict';
// Run: node app/decided-item-form.test.js
//
// #562 (from #559's review): D-123 gives each `🤖 Claude decided` item in a TLDR a colour, a form
// and a place (AGENTS.md "The TLDR"). The rules that tell a builder, the runner or the sweeper to
// add such a line must point to that form, so a routine following only its own prompt doesn't write
// a one-line red item. This pins the pointer in each of those places.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const flat = (text) => text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ');

const POINTER = 'in the colour, form and place AGENTS.md "The TLDR" gives it (D-123)';

process.stdout.write('\nAGENTS.md "Deciding without asking"\n');
const agents = flat(read('AGENTS.md'));
const start = agents.indexOf('## Deciding without asking');
const end = agents.indexOf('## Authority levels');
const section = start >= 0 && end > start ? agents.slice(start, end) : '';
assert(section.length > 0, 'fixture: the section is found');
const general = 'records it in the TLDR as a `🤖 Claude decided:` line, and goes on; Blue\'s merge approves it, or he says otherwise on the PR. '
  + 'Every such line, the D-090 ones below and those docs/RUNNER.md and docs/SWEEPER.md ask for included, '
  + 'is a 🔴, 🟡 or 🟢 🤖 item in the form and place "The TLDR" gives its colour (D-123).';
assert(section.includes(general), 'the D-090 rule says every such line follows "The TLDR"\'s form and place');
assert(section.indexOf(general) < section.indexOf('records it in the TLDR as a `🤖 Claude decided (D-090):` line'),
  'it comes before the D-090 settle paragraph it covers');
const tldrStart = agents.indexOf('### The TLDR (top of every PR)');
const tldrEnd = agents.indexOf('**Certainty labels**', tldrStart);
const tldr = tldrStart >= 0 && tldrEnd > tldrStart ? agents.slice(tldrStart, tldrEnd) : '';
assert(tldr.includes('**A 🔴 🤖 item** has the most detail of all: five labelled parts')
  && tldr.includes('**A 🟡 🤖 item** has at least **What I decided**, **What it changes for you** and **Why**'),
  'fixture: "The TLDR" still gives the red and yellow forms it points to');

process.stdout.write('\ndocs/RUNNER.md, the runner prompt\n');
const runner = flat(read('docs/RUNNER.md'));
assert(runner.includes('add a "🤖 Claude decided (D-090):" line to the TLDR ' + POINTER + ', edit the comment\'s opening'),
  'step 5a\'s D-090 settle points to the form');
assert(runner.includes('and a "🤖 Claude decided:" line in the TLDR (D-090), ' + POINTER + '. After 3 failed rounds'),
  'step 6\'s finish after run 5 points to the form');

process.stdout.write('\ndocs/SWEEPER.md, PROCEDURAL ASKS (applies in every job)\n');
const sweeper = flat(read('docs/SWEEPER.md'));
const askStart = sweeper.indexOf('PROCEDURAL ASKS (Blue, 2026-11-25, D-090');
const askEnd = sweeper.indexOf('TELLING BLUE', askStart);
const asks = askStart >= 0 && askEnd > askStart ? sweeper.slice(askStart, askEnd) : '';
assert(asks.length > 0, 'fixture: the PROCEDURAL ASKS block is found');
assert(asks.includes('add a "🤖 Claude decided (D-090):" line to the TLDR, ' + POINTER + ', and go on.'),
  'a D-090 default points to the form');
assert(asks.includes('take the resolution you recommend, say so in a 🔴 🤖 item of the TLDR ' + POINTER + ', and run a delta review'),
  'a conflict resolution the sweeper chose is a red 🤖 item in that form');
assert(asks.includes('add the 🤖 line to the TLDR ' + POINTER + ', edit the comment\'s opening "@ABlueAI needs Blue:" to "Decided under D-090:"'),
  'settling an open needs-Blue ask points to the form');

process.stdout.write(`\ndecided-item-form: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
