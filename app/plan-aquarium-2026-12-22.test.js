'use strict';
// Run: node app/plan-aquarium-2026-12-22.test.js
//
// Pins what PR #729's plan change records (D-163 to D-165, docs/DECISIONS.md 2026-12-22), so a
// later edit can't silently drop it (issue #730): the aquarium leaves 1.1 and row S20 keeps only
// the old layout's removal, which waits for S18, S19 and Blue's working days and is never READY;
// the Composer pane (S80) does not wait for the week of 2026-12-28 (D-164 replaced that first
// draft); DECISIONS.md keeps the entry with Blue's words; and the 1.2 queue keeps the aquarium,
// with a purpose of its own, and the question whether the Composer takes over the main chat's role.
//
// Issue #730 asked for "S80's status text includes 'not before the week of 2026-12-28'". That was
// PR #729's first draft; the merged D-164 says the opposite ("The Composer does not wait"), so this
// test pins the merged text instead: S80 is in progress or done, and nothing in its row holds it to
// that week.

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
const byId = new Map(sessions.map((s) => [s.id, s]));
const row = (id) => byId.get(id) || {};
const needsItems = (id) => String(row(id).needs || '').split(',').map((s) => s.trim());

process.stdout.write('\nS20: the aquarium leaves 1.1 (D-163)\n');
assert(byId.has('S20'), 'S20 is a plan row');
assert(row('S20').title === 'Removing the old layout', 'S20 is "Removing the old layout", the aquarium half gone');
const s20Kind = (row('S20').status || {}).kind;
assert(s20Kind === 'needs-blue' || s20Kind === 'done',
  `S20 waits for Blue (NEEDS BLUE) or is done, never READY: its removal waits for Blue's 2 working days (got ${s20Kind || 'no status'})`);
assert(needsItems('S20').includes('S18') && needsItems('S20').includes('S19'), 'S20\'s Needs list S18 and S19 as items');
assert(needsItems('S20').some((n) => n.startsWith("Blue's 2 working days on the new layout")),
  'S20\'s Needs name Blue\'s 2 working days on the new layout');

process.stdout.write('\nS80: the Composer pane does not wait (D-164)\n');
assert(byId.has('S80'), 'S80 is a plan row');
const s80Kind = (row('S80').status || {}).kind;
assert(s80Kind === 'running' || s80Kind === 'done', `S80 is IN PROGRESS or DONE (got ${s80Kind || 'no status'})`);
// Every text cell of the row (session, done when, authority, lane, needs, status), so the old date can't come back in any of them.
const s80All = flat(Object.values(row('S80')).filter((v) => typeof v === 'string').join(' '));
assert(!/week of 2026-12-28/.test(s80All), 'S80\'s row no longer holds it to the week of 2026-12-28 (D-164 replaced that draft)');

process.stdout.write('\ndocs/DECISIONS.md: D-163 to D-165 with Blue\'s words\n');
const dec = read('docs', 'DECISIONS.md');
const heading = '## 2026-12-22: the aquarium leaves 1.1; the Composer pane has started; the Composer and the main chat; the star map (D-163 to D-166)';
assert(dec.includes(heading + '\n'), 'DECISIONS.md has the 2026-12-22 aquarium heading');
const entry = flat((dec.split(heading)[1] || '').split('\n## ')[0]);
assert(entry.includes('| **D-163: the aquarium leaves 1.1.**'), 'the entry records D-163');
assert(entry.includes('| **D-164: the Composer pane does not wait, and Fable is not used this week.**'), 'the entry records D-164');
assert(entry.includes('| **D-165: the Composer does not take over the main chat\'s role for now; the question goes to 1.2.**'), 'the entry records D-165');
assert(entry.includes("for now, I don't see any reason we need to have it"), 'D-163 quotes "for now, I don\'t see any reason we need to have it"');
assert(entry.includes('The Composer does not wait'), 'D-164 quotes "The Composer does not wait"');
assert(entry.includes('no fable this week'), 'D-164 quotes "no fable this week"');
assert(entry.includes('we need the main chat to reset pretty much daily'), 'D-165 quotes "we need the main chat to reset pretty much daily"');

process.stdout.write('\nThe 1.2 queue ("Month two and later")\n');
const queue = flat((planText.split('\n## Month two and later')[1] || '').split('\n## ')[0]);
assert(queue.length > 0, 'the plan has a "Month two and later" section');
assert(queue.includes('the whole aquarium, with a purpose of its own'), 'the 1.2 queue has "the whole aquarium, with a purpose of its own" (D-163)');
assert(queue.includes("should the Composer take over the main chat's role?"), 'the 1.2 queue asks "should the Composer take over the main chat\'s role?" (D-165)');

process.stdout.write(`\nplan-aquarium-2026-12-22: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
