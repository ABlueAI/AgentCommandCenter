'use strict';
// Run: node app/plan-build-mode.test.js
//
// Pins what the D-117 plan change adds (docs/DECISIONS.md, 2026-12-08, D-117), so a later edit can't
// silently drop what the plan relies on: S95 "Build mode switch" is a sensitive READY row that waits
// for S77 and S78; its row and "S95 details" keep the three modes' settings, the end-date rule and the
// safe fallback; D-117 is logged with Blue's words and marks the hand-off's numbers as not his; and
// docs/decisions/OSS-build-mode.md records Claude Squad as PATTERN-MINE, with its AGPL-3.0 licence as
// the reason no code is taken.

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
const row = parsePlan(planText).find((s) => s.id === 'S95') || {};

process.stdout.write('\nS95: the build mode switch (D-117)\n');
assert(row.title === 'Build mode switch', 'S95 is the "Build mode switch" row');
assert(row.sensitive === true, 'S95 is marked sensitive');
assert(row.status && row.status.kind === 'ready', 'S95 is READY');
assert(row.needs === 'S77, S78', 'S95 needs S77 and S78 (the dispatch server and its status)');
const session = flat(row.session || '');
for (const part of [
  'lanes (0 / up to 2 / up to 6)',
  'build-ahead depth (0 / 1 / 2 levels)',
  'bundling (no / no / up to 5 issues)',
  "the PR sweeper's schedule (every 6 hours / every 6 hours / hourly)",
  'the usage target per 5-hour window (none / under about 50% / about 95%)',
  "Off and full tilt can't be set without an end date and drop to steady at it.",
  "next to S19's Pause all",
]) assert(session.includes(part), `the row keeps: ${part}`);
const done = flat(row.doneWhen || '');
for (const part of [
  'off and full tilt refused without an end date or with one in the past',
  'the drop to steady at the end date, also when it passed while Mako was closed',
  'an unreadable or unknown stored mode shows steady with a visible notice, never full tilt',
  'each repository keeps its own mode',
]) assert(done.includes(part), `the done-when tests: ${part}`);

const details = (planText.split('### S95 details')[1] || '').split('\n### ')[0];
assert(details !== '', 'the plan has "S95 details"');
assert(/\*\*Depth check\*\*/.test(details), '"S95 details" carries the depth check');
assert(/\| End date \| required; then steady \| none \(runs until changed\) \| required; then steady \|/.test(details),
  'the settings table says which modes need an end date');
assert(flat(details).includes('no agent changes a scheduled task'), 'the app writes the mode; no agent changes a routine itself');

const title = planText.match(/^# Mako 1\.1: plan \((\d+) sessions, (\d+) active\)$/m);
const sessions = parsePlan(planText);
assert(title && Number(title[1]) === sessions.length, 'the title counts S95');

process.stdout.write('\nD-117 in the decisions log\n');
const decisions = read('docs', 'DECISIONS.md');
const entry = (decisions.split('## 2026-12-08: build modes with a guaranteed end (D-117)')[1] || '').split('\n## ')[0];
assert(entry !== '', 'docs/DECISIONS.md has the D-117 entry');
assert(entry.includes('"make it a mode with a guaranteed end'), "it quotes Blue's words");
assert(entry.includes('"adopt the pattern ... from Claude Squad"'), 'it quotes the Claude Squad verdict');
assert(/Not Blue's quoted words: the main chat's hand-off gives these numbers/.test(entry), "it marks the settings' numbers as the hand-off's, not Blue's");
assert(decisions.indexOf('(D-117)') < decisions.indexOf('(D-116)'), 'D-117 is the newest entry, above D-116');

process.stdout.write('\nThe OSS record\n');
const oss = read('docs', 'decisions', 'OSS-build-mode.md');
assert(/PATTERN-MINE: "adopt the pattern \.\.\. from Claude Squad"/.test(oss), "the record quotes Blue's PATTERN-MINE verdict");
assert(/AGPL-3\.0/.test(oss) && /no code is taken/.test(oss), 'Claude Squad is AGPL-3.0, so no code is taken');
for (const other of ['Vibe Kanban', 'Crystal']) assert(oss.includes(`**${other}**`), `the record weighs ${other}`);

process.stdout.write(`\nplan-build-mode: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
