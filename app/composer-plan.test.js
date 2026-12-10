'use strict';
// Run: node app/composer-plan.test.js
//
// Pins the Composer v1 build rows that PR #424 adds to docs/PLAN-1.1.md (D-104, Blue's 2026-12-06
// sign-off of docs/COMPOSER-V1.md), so a later edit can't silently drop a guard the plan relies on:
// S75 to S85 carry "Sensitive" (the plan sync labels the board from that word), S86 is Blue's
// acceptance, S80 and S86 are never READY (no runner or commander starts them before Blue hands over
// his vault material or does his working day (D-105); a claim or DONE is fine), S50 and S51 stay DROPPED into
// the new rows, each lane's order stays in the Needs cells,
// the title's session counts match the table, every build row points at the failure paths and guards
// in "S51 details", and checklist step 60 stays closed as replaced, never ticked as passed.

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

const planText = read('docs', 'PLAN-1.1.md');
const sessions = parsePlan(planText);
const byId = new Map(sessions.map((s) => [s.id, s]));
// Fields as the plan sync itself reads them (parsePlan: id, session, doneWhen, needs, statusText...).
const field = (id, name) => (byId.get(id) || {})[name] || '';
const BUILD_ROWS = ['S75', 'S76', 'S77', 'S78', 'S79', 'S80', 'S81', 'S82', 'S83', 'S84', 'S85'];

process.stdout.write('\nComposer v1 plan rows (D-104, PR #424)\n');
for (const id of BUILD_ROWS) {
  assert(byId.has(id) && byId.get(id).sensitive, `${id} is a plan row marked sensitive`);
}
assert(byId.has('S86') && !byId.get('S86').sensitive, 'S86 (Blue\'s acceptance) is a plan row and not sensitive');
for (const [id, why] of [['S80', 'the role prompt and test set from his private folder (D-124 rec 1)'], ['S86', 'his working day (D-105)']]) {
  assert(byId.has(id) && byId.get(id).status.kind !== 'ready', `${id} is never READY, so nothing starts it before Blue (${why})`);
}
for (const id of ['S50', 'S51']) {
  assert(byId.get(id) && byId.get(id).status.kind === 'dropped', `${id} is DROPPED`);
}
assert(field('S51', 'statusText') === 'DROPPED (split into S75 to S86 by PR #424)', 'S51 says it was split into S75 to S86');
assert(field('S50', 'statusText') === 'DROPPED (folded into S86 by PR #424)', 'S50 says it was folded into S86');

// Each lane's order is carried in the Needs cells (one writer per file set at a time). The row it
// needs must be a list item ("S75, S76"), not just mentioned ("S75 (not S76; ...)").
for (const [id, before] of [['S76', 'S75'], ['S77', 'S76'], ['S78', 'S77'], ['S79', 'S78'], ['S80', 'S79'],
  ['S80', 'S85'], ['S83', 'S80'], ['S82', 'S81'], ['S84', 'S85'], ['S85', 'S75']]) {
  assert(new RegExp(`(^|, )${before}\\b`).test(field(id, 'needs')), `${id} needs ${before} (lane order)`);
}
assert(field('S86', 'needs') === 'S75 to S85, S91, S92, S93, S94, checklist step 104 (Brain day)',
  'S86 needs every build row, S75 to S85 and S91 to S94, and the Brain day before it (D-105)');

// Every build row but S75 points at the failure paths and guards in "S51 details", and each named
// row has an entry there.
const details = (planText.split('### S51 details')[1] || '').split('\n### ')[0];
assert(details.includes('**Failures refuse visibly**') && details.includes('**Guards are tested, not just declared**'),
  '"S51 details" lists the failure paths and the guards');
for (const id of BUILD_ROWS.slice(1)) {
  assert(field(id, 'doneWhen').includes('The failure paths and guards "S51 details" lists for this row are tested.'),
    `${id}'s done-when points at "S51 details"`);
  assert(new RegExp(`\\n  - ${id}: `).test(details), `"S51 details" has an entry for ${id}`);
}

// The title's counts match the table.
const title = planText.match(/^# Mako 1\.1: plan \((\d+) sessions, (\d+) active\)$/m);
const active = sessions.filter((s) => s.status.kind !== 'dropped').length;
assert(title && Number(title[1]) === sessions.length && Number(title[2]) === active,
  `the title's counts match the table (${title && title[1]}/${title && title[2]} vs ${sessions.length}/${active})`);

// The spec names the rows it is built by (whitespace joined, so a rewrap can't break the match).
const spec = read('docs', 'COMPOSER-V1.md').replace(/\s+/g, ' ');
assert(/\bBuild rows: S75 to S86 in docs\/PLAN-1\.1\.md/.test(spec), 'docs/COMPOSER-V1.md names its build rows S75 to S86');

// Issue #597 item 2: S81's row says its plan card calls S79's phrase window, and the name it gives is
// the one the shipped view exports, so a rename can't leave the row pointing at nothing.
assert(/`window\.ccSafePhraseView\.askForLane`/.test(planText.split('\n').find((l) => l.startsWith('| S81 |')) || ''),
  'S81 row names window.ccSafePhraseView.askForLane (issue #597)');
const phraseView = require(path.join(repoRoot, 'app', 'renderer', 'safe-phrase-view.js'));
assert(typeof phraseView.askForLane === 'function' && globalThis.ccSafePhraseView === phraseView,
  'safe-phrase-view.js sets global ccSafePhraseView with an askForLane function, the call S81\'s row names');

// Checklist step 60 (the prototype day) is closed as replaced by S86, never ticked as passed.
const checklist = read('BLUE-CHECKLIST.md');
// A step is its first line plus its indented continuation lines, joined so a wrap can't break a match.
const step60 = checklist.split(/\n(?=\S)/).filter((b) => /^- (\[[ x]\] )?\*\*60\. /.test(b)).map((b) => b.replace(/\n\s+/g, ' '));
assert(step60.length === 1 && /^- \*\*60\. ~~[^\n]+~~ Replaced\.\*\* \*Replaced by S86 \(Composer v1 acceptance\), Blue 2026-12-06/.test(step60[0]),
  'checklist step 60 is closed as replaced by S86, not passed');
assert(!/\[x\]/i.test(step60[0] || ''), 'checklist step 60 is not ticked');
for (const n of [102, 103]) {
  assert(checklist.split('\n').filter((l) => new RegExp(`^- (\\[[ x]\\] )?\\*\\*${n}\\. `).test(l)).length === 1,
    `checklist step ${n} exists once`);
}

process.stdout.write(`\ncomposer-plan: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
