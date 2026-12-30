'use strict';
// Run: node app/plan-star-map-2026-12-24.test.js
//
// Pins what PR #842's plan change records (D-181, docs/DECISIONS.md 2026-12-24), so a later edit
// can't silently drop it: row S98, the star map, is one nebula (no separate project clouds, no 8 to
// 16 regions), its brightest stars Blue's main repos with their agents and subfolders around them,
// all inside the shark, in the look Blue picked ("A Rich"); a project is dropped by right-click or
// the three dots, never a standing button; it splits into part 1 (the approved code in new files,
// needing no other row) and part 2 (the brain
// tab, after S80's three PRs and S82); its stars come from git-tracked files, vault notes and plain folders' names;
// part 1 carries the reader's and viewer's safety tests;
// and Blue's finish line holds (every review stays, the approved code moves unchanged, finished
// only when he says the built map matches the approved one beside it, one worker until he merges).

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

const sessions = parsePlan(read('docs', 'PLAN-1.1.md'));
const s98 = sessions.find((s) => s.id === 'S98') || {};
const all = flat(Object.values(s98).filter((v) => typeof v === 'string').join(' '));

process.stdout.write('\nS98: two parts (D-181)\n');
assert(!!s98.id, 'S98 is a plan row');
assert(all.includes('Sensitive'), 'S98 is still marked sensitive');
const needs = flat(String(s98.needs || ''));
assert(needs.startsWith('Part 1: none'), 'S98\'s Needs start "Part 1: none" (part 1 is new files outside the app)');
const part2 = needs.split('Part 2:')[1] || '';
assert(part2.includes('S18') && part2.includes('S80\'s three PRs') && part2.includes('#733') && part2.includes('S82'), 'part 2 needs S80\'s three PRs (#733 and its parts 2 and 3) and S82');
assert(all.includes('**part 1** needs nothing from S80') && all.includes('**part 2**, after S80\'s three PRs and S82'), 'the row describes part 1 and part 2');
assert(all.includes('In a git repository its stars come from git-tracked files only, and in a vault from its notes'), 'part 1\'s stars come from git-tracked files in a repository and notes in a vault');
// Blue, 2026-12-23, Q40 ("yes to Q38, Q39, Q40"): any folder or topic is a project, so a plain folder is
// drawn (names only, under the vault's limits), never refused.
assert(all.includes('**A plain folder shows too**') && all.includes('drawn from names only, under the same limits as the vault\'s notes'), 'a plain folder shows on the map from names only (Q40)');
assert(!all.includes('whose folder is not a git repository'), 'no test line expects a plain folder to be refused');
// Blue, 2026-12-25, to Mako main: "yes clicking should open the nebula".
assert(all.includes('yes clicking should open the nebula') && all.includes('keeps its own button, the Mako button on the brain tab\'s stage'), 'clicking the shark opens the nebula; "What Mako knows" keeps the Mako button');
assert(all.includes('the approved trial page in colour "A Rich" is the look') && all.includes('Galaxy Nodes and 3d-force-graph are out'), 'the look is the approved page in "A Rich"; Galaxy Nodes and 3d-force-graph are out');
assert(all.includes('its credit stays visible on the map'), 'the ESO photo\'s credit stays visible');
assert(all.includes('right-click or the three dots on its row in the project list, never by a standing button'), 'a project is dropped by right-click or the three dots, never a standing button');
assert(all.includes('a project with nothing in it stays white') && all.includes('Blue can add and drop projects'), 'empty projects stay white and Blue adds and drops projects (Q40)');

process.stdout.write('\nS98: one nebula inside the shark (D-181, Blue 2026-12-24)\n');
assert(all.includes('should be one nebula with stars within and the brightest stars are main repos where the smaller ones are agents or subfolders'), 'the row quotes Blue\'s one-nebula words');
assert(all.includes('not a separate cloud for each project') && all.includes('the brightest stars are Blue\'s main repos, and the smaller stars around each are that repo\'s agents and subfolders'), 'one nebula; main repos brightest, agents and subfolders smaller around them');
assert(all.includes('that should be the nebula colors within the shark'), 'the row quotes Blue\'s "within the shark" words');
assert(all.includes('the nebula and every star sit inside the shark\'s body') && all.includes('zooming in, or clicking the shark\'s body, opens the full nebula'), 'the nebula sits inside the shark; zoom or a body click opens it');
assert(all.includes('one on the head being AgentCommandCenter, one on the tail being business, one on the fin being health and fitness'), 'the row quotes where the stars sit (2026-12-21)');
assert(all.includes('no separate project clouds and no fixed number of regions'), 'the row says what it replaces');
for (const gone of ['inside each project\'s cloud on the shark', 'fewer than 8 or more than 16', 'one per body part, which Blue assigns', 'clicking a region zooms', 'Galaxy Nodes and 3d-force-graph are the', 'part 1\'s builder finds it']) {
  assert(!all.replace(/D-166's "[^"]*"/g, '').replace(/earlier drafts:\*\* [^*]*\*\*/, '').includes(gone), `the row no longer describes "${gone}" (outside the quoted replaced lines)`);
}

process.stdout.write('\nS98: part 1 carries the reader\'s and viewer\'s safety tests\n');
const p1 = (all.split('**Part 1 tests:**')[1] || '').split('**Part 2 tests**')[0];
assert(p1.length > 0, 'the row has a "Part 1 tests" list before "Part 2 tests"');
for (const t of ['inside the shark, and the shark hidden', 'the ESO photo\'s credit is visible', 'clicking the shark\'s body each open the full nebula', 'no standing button drops a project', 'a test proves no process starts', '`node_modules` folder', 'shows exactly the cap and a visible note', 'never opened through the shell', 'never a white empty one', 'a fixture plain folder that is neither a git repository nor a vault is not refused']) {
  assert(p1.includes(t), `part 1's tests include "${t}"`);
}
// Part 2 moves the shark's click (the row says so), so part 1 can't be held to it (issue #948).
const p2 = all.split('**Part 2 tests**')[1] || '';
const clickMoved = 'a click on the shark\'s body no longer opens "What Mako knows", and the Mako button still does';
assert(p2.includes(clickMoved) && !p1.includes(clickMoved), 'the moved shark click is tested in part 2, not in part 1');

process.stdout.write('\nS98: Blue\'s finish line (Q41)\n');
assert(all.includes('every review stays'), 'every review stays');
assert(all.includes('one nebula inside the shark, with no separate cloud for any project') && all.includes('hiding the shark leaves the nebula and its stars whole'), 'part 2 tests one nebula and the hidden shark');
assert(all.includes('is the code that moves into Mako, never a redrawn version'), 'the approved code moves into Mako, never redrawn');
assert(all.includes('shown beside the approved trial page in the same view and Blue says it matches'), 'finished only when Blue says the built map matches the approved one beside it');
assert(all.includes('one worker stays on S98 until Blue merges its last PR'), 'one worker stays on S98 until Blue merges');

process.stdout.write('\ndocs/DECISIONS.md: D-181 with Blue\'s words\n');
const dec = read('docs', 'DECISIONS.md');
const heading = '## 2026-12-24: the star map is one nebula inside the shark, in the look Blue picked ("A Rich"), and Blue\'s finish line (D-181)';
assert(dec.includes(heading + '\n'), 'DECISIONS.md has the D-181 heading');
const entry = flat((dec.split(heading)[1] || '').split('\n## ')[0]);
assert(entry.includes('Yes, all three'), 'D-181 quotes "Yes, all three"');
assert(entry.includes('light reviews is how we got ourselves twisted around in the first place'), 'D-181 quotes Blue\'s refusal of lighter reviews');
assert(entry.includes('Q40: leave empty projects white. ability to add and drop projects., but yes to Q38, Q39, Q40'), 'D-181 quotes Blue\'s Q40 answer');
assert(entry.includes('honestly those look horrible. is that OSS. are those projects any good. start over. should be one nebula'), 'D-181 quotes Blue\'s refusal of the first trial and his one-nebula words');
assert(entry.includes('**D-181: the star map is one nebula.**') && entry.includes('This replaces D-166\'s'), 'D-181 says which D-166 lines it replaces');
assert(entry.includes('**D-181, the look: the approved page in "A Rich".**') && entry.includes('Yes! thats it! but more vibrant i think. can i get a couple options?'), 'D-181 records the approved look "A Rich" with Blue\'s words');
assert(entry.includes('the giant drop symbol is really unnecessary. it should be like a rightclick drop or in a project settings'), 'D-181 quotes Blue on dropping a project');
assert(entry.includes('that should be the nebula colors within the shark'), 'D-181 quotes Blue on the nebula inside the shark');
assert(entry.includes('**D-181, clicking the shark opens the nebula.**') && entry.includes('"yes clicking should open the nebula" (2026-12-25'), 'D-181 quotes Blue, 2026-12-25, on clicking the shark');

process.stdout.write(`\nplan-star-map-2026-12-24: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
