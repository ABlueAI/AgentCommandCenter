'use strict';
// Run: node app/plan-s97-2026-12-18.test.js
//
// Pins what the D-161 plan change adds (docs/DECISIONS.md, 2026-12-18), so a later edit can't
// silently drop it: row S97 (worker words held back from the Composer) exists, is sensitive and
// keeps lane A's one-writer order between S92 and S93; S80 and S86 wait for it; its failure path is
// in "S51 details"; its done-when keeps the tests that make it a defense (no worker text in the
// Composer's context, a held value used as an instruction still stops for Blue, the stop count on
// ordinary Tier 1 work, and Mako's own planted-text attack run); and PR #500's follow-ups placed in
// S80 and the 1.2 queue stay there.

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
const field = (id, name) => (byId.get(id) || {})[name] || '';
const needs = (id, before) => new RegExp(`(^|, )${before}\\b`).test(field(id, 'needs'));

process.stdout.write('\nS97 and PR #500\'s follow-ups (D-161)\n');
assert(byId.has('S97'), 'S97 is a plan row');
assert(byId.has('S97') && byId.get('S97').sensitive, 'S97 is marked sensitive');
// Its builder's PR (#722) sets the row to IN PROGRESS, as "Status values" says; DONE comes from the status PR.
assert(byId.get('S97') && (byId.get('S97').status.kind === 'ready' || (byId.get('S97').status.kind === 'running' && byId.get('S97').status.pr === 722)), 'S97 is READY, or IN PROGRESS on its own PR #722');
assert(field('S97', 'lane') === 'windows', 'S97 is in the windows lane');
assert(needs('S97', 'S92'), 'S97 needs S92 (lane A order)');
assert(needs('S93', 'S97'), 'S93 needs S97 (lane A order)');
assert(needs('S80', 'S97'), 'S80 waits for S97, so the Composer pane is never wired to read worker words');
assert(needs('S86', 'S97'), "S86's acceptance waits for S97, which changes the Composer it accepts");

const session = flat(field('S97', 'session'));
assert(session.includes('The Composer never sees a worker\'s own words'), 'S97 keeps worker words out of the Composer');
assert(session.includes('Mako keeps hiding after the Composer\'s conversation is already tagged untrusted'),
  'S97 keeps hiding after the conversation is tainted (FIDES stops hiding then)');
assert(session.includes('only to that same worker, for its one retry'), "a failed worker's words go back only to its own retry");

const doneWhen = flat(field('S97', 'doneWhen'));
for (const part of [
  'no worker text reaches the Composer\'s context',
  'still stops for Blue',
  'a value outside its fixed facts is refused visibly, never passed on',
  'a store that fails on write holds the lane and passes no words on',
  'close the marker around a filled-in stored value early',
  'Blue can open the held words on the card',
  'no more stops for Blue on ordinary Tier 1 work',
  'Mako\'s own attack run',
  'The failure paths and guards "S51 details" lists for this row are tested.',
]) {
  assert(doneWhen.includes(part), `S97's done-when keeps: ${part}`);
}

const details = (planText.split('### S51 details')[1] || '').split('\n### ')[0];
const s97Entry = flat((details.split('\n  - S97: ')[1] || '').split('\n  - ')[0]);
assert(s97Entry.includes('facts unreadable (reason)') && s97Entry.includes('never passes the words on'),
  '"S51 details" S97: unreadable facts hold the lane and never pass the words on');
assert(s97Entry.includes('words not stored (reason)') && s97Entry.includes('never dropped silently'),
  '"S51 details" S97: a failed store write holds the lane, never drops the words silently');
const scope = flat((planText.split('### Mako 1.1 scope')[1] || '').split('\n### ')[0]);
assert(scope.includes('S97, worker words held back from the Composer (D-161)'), '"Mako 1.1 scope" lists S97 as added after the freeze');
assert(planText.includes('\n### S97 details:'), 'the plan has "S97 details" with its depth check');

// PR #500's follow-ups: two in S80, two in the 1.2 queue.
const s80 = flat(field('S80', 'session'));
assert(s80.includes('`renderPlanCard`') && s80.includes("the plan's assumptions"), 'S80 connects or deletes the plan card, which shows the plan\'s assumptions');
assert(s80.includes('plain "Failed" state'), 'S80 shows a failed task as "Failed"');
const queue = flat((planText.split('## Month two and later')[1] || '').split('\n## ')[0]);
assert(queue.includes('`PermissionRequest` hook') && queue.includes('issue #320'), 'the 1.2 queue has Allow once through the PermissionRequest hook (issue #320)');
assert(queue.includes('a shark that stays still while idle'), 'the 1.2 queue has the still shark');
// 2026-12-24 (PR "Brain tab: hide the shark"): its off switch moved into 1.1 as S18's stage view picker.
assert(queue.includes("its off switch moved into 1.1 as S18's stage view picker"), 'and says its off switch moved into 1.1 as S18\'s stage view picker');

process.stdout.write(`\nplan-s97-2026-12-18: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
