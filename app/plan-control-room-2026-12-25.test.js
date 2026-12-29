'use strict';
// Run: node app/plan-control-room-2026-12-25.test.js
//
// Pins what PR #944's plan change records (D-184, docs/DECISIONS.md 2026-12-25), so a later
// rebase, conflict fix or audit can't silently drop or change it: row S100, "The control room
// cleaned up, look A", is READY, needs S19 and S66, is High on windows, and names its nine parts;
// DECISIONS.md keeps D-184 above D-182 with Blue's relayed words and both builder lines; and
// "Mako 1.1 scope" lists S100 under "Added after the freeze". Modelled on
// app/plan-aquarium-2026-12-22.test.js.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching on "\n".
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const { parsePlan } = require(path.join(repoRoot, '.github', 'scripts', 'plan-sync.js'));
const flat = (t) => t.replace(/\s+/g, ' ');

const planText = read('docs', 'PLAN-1.1.md');
const sessions = parsePlan(planText);
const s100 = sessions.find((s) => s.id === 'S100') || {};
const needs = String(s100.needs || '').split(',').map((s) => s.trim()).filter(Boolean);

process.stdout.write('\nS100: the control room cleaned up, look A (D-184)\n');
assert(s100.id === 'S100', 'S100 is a plan row');
assert(s100.title === 'The control room cleaned up, look A', 'S100 is "The control room cleaned up, look A"');
const kind = (s100.status || {}).kind;
assert(kind === 'ready' || kind === 'running' || kind === 'done',
  `S100 is READY (or later IN PROGRESS or DONE), never held (got ${kind || 'no status'})`);
assert(needs.length === 2 && needs.includes('S19') && needs.includes('S66'), 'S100 needs exactly S19 and S66');
const allText = flat(Object.values(s100).filter((v) => typeof v === 'string').join(' '));
assert(/\| S100 \|[^\n]*\| High \| windows \| S19, S66 \|/.test(planText), 'S100 is High authority on windows');
for (const part of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) {
  assert(allText.includes(`(${part}) `), `S100 names part (${part})`);
}
assert(allText.includes('Changed from earlier decisions, shown to Blue with look A'), 'S100 lists what changes from earlier decisions');
assert(allText.includes('nothing Blue uses today vanishes'), 'S100\'s Done when keeps "nothing Blue uses today vanishes"');
assert(allText.includes('My answers to your questions is option A'), 'S100 quotes Blue\'s relayed words');

process.stdout.write('\ndocs/DECISIONS.md: D-184 with Blue\'s words\n');
const dec = read('docs', 'DECISIONS.md');
const heading = '## 2026-12-25: the control room cleaned up, look A (D-184)';
const at184 = dec.indexOf(heading + '\n');
const at182 = dec.indexOf('(D-182)\n');
assert(at184 >= 0, 'DECISIONS.md has the D-184 heading');
assert(at182 >= 0 && at184 < at182, 'D-184 sits above D-182 (newest first)');
const entry = flat((dec.slice(at184 + heading.length).split('\n## ')[0]) || '');
assert(entry.includes('**D-184: the control room is cleaned up to look A, as a new 1.1 row, S100.**'), 'the entry records D-184');
assert(entry.includes('"My answers to your questions is option A"'), 'D-184 quotes "My answers to your questions is option A"');
assert(entry.includes('**🤖 Claude decided: the row\'s ID is S100.**'), 'the entry keeps the row-ID builder line');
assert(entry.includes('**🤖 Claude decided: S100 needs S19 and S66, and is `READY`.**'), 'the entry keeps the Needs and status builder line');

process.stdout.write('\nMako 1.1 scope: added after the freeze\n');
assert(flat(planText).includes('From 2026-12-25 (PR #944; proposed, pending Blue): S100, the control room cleaned up to look A'),
  '"Mako 1.1 scope" lists S100 under "Added after the freeze"');

process.stdout.write(`\nplan-control-room-2026-12-25: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
