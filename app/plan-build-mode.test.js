'use strict';
// Run: node app/plan-build-mode.test.js
//
// Pins what the D-117 plan change adds (docs/DECISIONS.md, 2026-12-08, D-117), so a later edit can't
// silently drop what the plan relies on: S95 "Build mode switch" is a sensitive live row (READY, IN PROGRESS or DONE; A1-3) that waits
// for S77, S78 and S94 (last in lane A); its row and "S95 details" keep the three modes' settings,
// the end-date rule and the safe fallback; D-117 is logged with Blue's words and marks the hand-off's numbers as not his; and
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
// A1-3 (docs/audits/A1-scoped-audit-2026-12.md): the row moves on in normal work (claimed, then
// built), so this pins only that it stays a live row: READY, IN PROGRESS or DONE, never dropped,
// held or waiting on Blue without a PR that changes this line.
assert(row.status && ['ready', 'running', 'done'].includes(row.status.kind), 'S95 is READY, IN PROGRESS or DONE (A1-3)');
assert(row.needs === 'S77, S78, S94 (lane A order)', 'S95 needs S77 and S78, and comes last in lane A, after S94 (one writer per file set)');
assert(/Lane A \(S76, S77, S78, S79, S80, S83, then S91 to S94 from\s+2026-12-06, then S95 from 2026-12-09,\s+with\s+S97\s+between\s+S92\s+and\s+S93\s+from\s+2026-12-18;/.test(planText), 'the lane A order lists S95 last (S97 sits between S92 and S93, D-161)');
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
  "the main chat or commander that can't read the mode starts no new lane and says so in the evening merge list",
  'a mismatch after an end date is a NOT READY line',
]) assert(done.includes(part), `the done-when tests: ${part}`);

const details = (planText.split('### S95 details')[1] || '').split('\n### ')[0];
assert(details !== '', 'the plan has "S95 details"');
assert(/\*\*Depth check\*\*/.test(details), '"S95 details" carries the depth check');
assert(/\| End date \| required; then steady \| none \(runs until changed\) \| required; then steady \|/.test(details),
  'the settings table says which modes need an end date');
assert(flat(details).includes('"No agent changes a scheduled task otherwise"'), 'the app writes the mode; only the main chat applies a schedule change (D-114)');
for (const place of ['"Build lanes" pacing', 'its "The sweeper" ("and hourly")', 'docs/SWEEPER.md "Schedule"']) assert(flat(details).includes(place), `S95 names ${place} as following the mode`);
assert(flat(details).includes('if it can\'t read the mode, it starts no new lane and says so in the evening merge list, never carrying on in the last mode it read'),
  'the reader outside the app refuses visibly');
assert(/\| Lanes running \| 0 \| up to 2 \| up to 6 \|/.test(details), 'the settings table keeps the lane counts');
// Issue #622 (follow-up from PR #541, pr-test-analyzer run 1): the table's other rows are pinned too.
for (const [line, why] of [
  ['| New work a lane takes | none (open PRs wait) | its own PRs, then `READY` rows whose Needs are met | the full lane queue (AGENTS.md "Build lanes") |', 'what a lane takes in each mode'],
  ['| Build-ahead depth | 0 | 1 level | 2 levels |', 'the build-ahead depth (D-115, D-116)'],
  ['| Bundling | no | no | up to 5 issues |', 'bundling only at full tilt (D-116)'],
  ['| PR sweeper | every 6 hours | every 6 hours | hourly |', 'the sweeper\'s cadence'],
  ['| Usage target per 5-hour window | none | under about 50% | about 95% |', 'the usage target'],
]) assert(details.split('\n').includes(line), `the settings table keeps ${why}`);
assert(flat(details).includes('from 2026-12-13 the main chat runs steady by hand (at most 2 lanes, under about 50% of each window)'),
  'until S95, steady is run by hand from 2026-12-13 (D-131)');
assert(flat(details).includes('"steady by hand since 2026-12-13"'), 'and the evening merge list says so');
assert(flat(details).includes('Auto-yes from Claude Squad is not a mode setting') && flat(details).includes('no mode widens them'),
  'no mode widens what a pane may do on its own (S10, S79)');
assert(flat(planText).includes('From 2026-12-09 (PR #541; proposed, pending Blue): the build mode switch (S95; D-117). The freeze\'s default for it is the 1.2 queue'), '"Mako 1.1 scope" lists S95, pending Blue, and says the default is 1.2');

const title = planText.match(/^# Mako 1\.1: plan \((\d+) sessions, (\d+) active\)$/m);
const sessions = parsePlan(planText);
assert(title && Number(title[1]) === sessions.length, 'the title counts S95');

process.stdout.write('\nD-117 in the decisions log\n');
const decisions = read('docs', 'DECISIONS.md');
const entry = (decisions.split('## 2026-12-08: build modes with a guaranteed end (D-117)')[1] || '').split('\n## ')[0];
assert(entry !== '', 'docs/DECISIONS.md has the D-117 entry');
assert(entry.includes('"make it a mode with a guaranteed end'), "it quotes Blue's words");
assert(entry.includes('"adopt the pattern ... from Claude Squad"'), 'it quotes the Claude Squad verdict');
assert(entry.includes('its auto-yes is not taken as a mode setting') && entry.includes('🤖 Claude decided: auto-yes is not a mode setting.'), 'D-117 does not take auto-yes, and says so in a 🤖 line');
assert(/Not Blue's quoted words: the main chat's hand-off gives these numbers/.test(entry), "it marks the settings' numbers as the hand-off's, not Blue's");
const h117 = decisions.indexOf('\n## 2026-12-08: build modes with a guaranteed end (D-117)');
const h116 = decisions.indexOf('\n## 2026-12-08: self-running lanes (D-116)');
assert(h117 >= 0 && h116 >= 0 && h117 < h116, 'D-117 is the newest entry, above D-116 (both headings found)');

process.stdout.write('\nThe OSS record\n');
const oss = read('docs', 'decisions', 'OSS-build-mode.md');
assert(/PATTERN-MINE: "adopt the pattern \.\.\. from Claude Squad"/.test(oss), "the record quotes Blue's PATTERN-MINE verdict");
assert(/AGPL-3\.0/.test(oss) && /no code is taken/.test(oss), 'Claude Squad is AGPL-3.0, so no code is taken');
for (const other of ['Vibe Kanban', 'Crystal']) assert(oss.includes(`**${other}**`), `the record weighs ${other}`);

process.stdout.write('\nThe OSS record: D-125 sources note (issue #561)\n');
const sourcesAt = oss.indexOf('## Sources (D-125, 2026-12-09)');
const sources = flat(oss.slice(sourcesAt).split('\n## ')[0]);
assert(sourcesAt >= 0 && sources.startsWith('## Sources (D-125'), 'the record has a "Sources (D-125" section');
assert(/Main source:\*\* Claude Squad/.test(sources) && /v1\.0\.20/.test(sources), 'it names Claude Squad as the one main source and the release read');
assert(/Design taken, not code/.test(sources) && /not verified/.test(sources), 'it says the design is taken, not code');
// S95's depth check pinned the commit (PR #667): the tag and its full commit SHA, and how it was checked.
assert(/Pin \(S95, PR #667/.test(sources) && /`v1\.0\.20`, commit `[0-9a-f]{40}`/.test(sources) && /\*\*verified\*\*: `git ls-remote/.test(sources), 'S95 pinned Claude Squad to a full commit SHA and says how it checked it');
assert(/Measured test \(D-125 item 3\)/.test(sources) && /D-114, D-115 and D-116/.test(sources) && /steady by hand/.test(sources), "it gives S95's measured test, with today's by-hand pacing as the baseline");
assert(/at least as good as that baseline/.test(sources) && !/beat that baseline/.test(sources), "it uses D-125's \"at least as good\" bar, not a stricter one");
assert(!/its auto-yes\)/.test(sources) && /auto-yes is not taken as a mode setting \(D-117\)/.test(sources) && /builder's reading beyond D-117's two listed parts/.test(sources), 'part 3 does not name auto-yes as its source (issue #603)');

process.stdout.write(`\nplan-build-mode: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
