'use strict';
// Run: node app/plan-weekend-2026-12-11.test.js
//
// Pins what R1 records (docs/DECISIONS.md, 2026-12-11, D-128 to D-137), so a later edit can't
// silently drop it: Blue's quotes word for word, the weekend pause, the R1 to R7 table outside
// the session table (so the plan sync makes no issues from it), what the scheduled workers replace
// (S04's hourly build role, S67 dropped), the corrected end of full tilt, and checklist step 115.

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

const decisions = read('docs', 'DECISIONS.md');
const planText = read('docs', 'PLAN-1.1.md');
const checklist = read('BLUE-CHECKLIST.md');

process.stdout.write('\nR1: Blue\'s 2026-12-11 decisions (D-128 to D-137)\n');
const heading = '## 2026-12-11: the weekend top priority, scheduled workers and the context diet (D-128 to D-137)';
const start = decisions.indexOf(heading);
assert(start > 0, 'docs/DECISIONS.md has the 2026-12-11 entry');
assert(start < decisions.indexOf('## 2026-12-09:'), 'it sits above the older entries (newest first)');
const entry = start > 0 ? decisions.slice(start, decisions.indexOf('\n## ', start + 1)) : '';
for (const quote of [
  '"yes to this to build the temporary solution in order to permanently fix this all together. but switch onto this for the weekend being the top priority and updating current or past items to align in the correct direction. we can resume the 1.1 build once this is settled"',
  '"Three worker routines on staggered hourly clocks (:07, :27, :47). Each checks GitHub for work first and exits before reading anything if there\'s none."',
  '"i agree An inventory now, then a scoped audit from 12-16 to 12-19."',
  '"12-12 is correct. but we need to tilt towards the top priority and start building permanent solutions not bandaids."',
  '"these files still need to exist as master files, but them being read every single time is just a waste."',
  '"I\'ll take 17K over 173K."',
  '"I don\'t want to lose context right away"',
  '"I think keeping the sweeper running is fine, and then we can retire it once we have everything moving as planned."',
  '"If I have a top priority, I don\'t care what it costs."',
  'Its depth: "exhaustive".',
  'On Codex reviewing its report: "yes, absolutely".',
  '"Yes, fix in 1.1"',
  '"true, we need to audit and cut out slop. thats part of the reason we need to be exhaustive about it."',
  '"isnt the solution creating a new file more often and holding a master that contains everything."',
  '"that structure you posted looks correct. this all needs to be a top priority and the implemented system we will follow going forward here and in mako 1.1 and beyond."',
  '"yes like this but targeted. not optional. direct acknowledgement, keeping usage low to keep the agent receptive to rules and reacting properly."',
  '"A guard for every hard rule - yes"',
  '"i really dont like that answer"',
  '"read my mind. would this really be considered a limit or just a more efficient process."',
]) assert(entry.includes(quote), `Blue's words kept word for word: ${quote.slice(0, 50)}...`);
for (const id of ['D-128', 'D-129', 'D-130', 'D-131', 'D-132', 'D-133', 'D-134', 'D-135', 'D-136', 'D-137']) {
  assert(new RegExp(`\\*\\*${id}: `).test(entry), `${id} is logged`);
}
assert(flat(entry).includes('ends on 2026-12-12 at 23:59 Eastern, not 2026-12-16'), 'D-131 moves full tilt\'s end to 2026-12-12 23:59 Eastern');
assert(flat(entry).includes('not verified here'), 'the relayed quotes are labelled as not verified here');
assert(flat(entry).includes('Runner override 8 is written into docs/RUNNER.md and the runner\'s stored prompt with "after 2026-12-16"; this docs PR leaves both as they are, and R4 updates them'),
  'the entry says override 8 keeps its 2026-12-16 date in docs/RUNNER.md until R4');
assert(flat(read('docs', 'RUNNER.md')).includes('Override 8 ends after 2026-12-16 Eastern'), 'docs/RUNNER.md still has the date the entry says it keeps');

process.stdout.write('\nR1: the plan change\n');
const sessions = parsePlan(planText);
// The R rows sit outside the session table: parsePlan would refuse an R id inside it.
const withR = planText.replace(/^(\| S01 \|.*)$/m, '$1\n| R9 | **x** | y | High | cloud | none | READY |');
let refused = '';
try { parsePlan(withR); } catch (e) { refused = e.message; }
assert(refused.includes('bad session id "R9"'), 'the plan sync refuses an R row inside the session table, so the R table must stay outside it');
const s67 = sessions.find((s) => s.id === 'S67') || {};
assert(s67.status && s67.status.kind === 'dropped' && s67.statusText === 'DROPPED (replaced by the scheduled workers, D-129)',
  'S67, the H1 commander, is DROPPED as replaced by the scheduled workers');
const s04 = sessions.find((s) => s.id === 'S04') || {};
assert(flat(s04.session || '').includes('Its hourly build role is replaced by the scheduled workers (D-129, 2026-12-11; "Weekend priority (R1 to R7)"); its evening digest stays.'),
  'S04 says its hourly build role is replaced and its evening digest stays');
assert(flat(planText).includes('- **Weekend pause** (D-128; Blue, 2026-12-11: "we can resume the 1.1 build once this is settled").'),
  '"How this plan runs" has the weekend pause');
const sectionStart = planText.indexOf('### Weekend priority (R1 to R7)');
assert(sectionStart > 0 && sectionStart < planText.indexOf('## Month one'), 'the "Weekend priority (R1 to R7)" section comes before the session table');
const section = planText.slice(sectionStart, planText.indexOf('## Month one'));
assert(section.includes('| ID | Item | Done when | Sensitive | Needs | Status |'), 'the R table has its own header');
for (const id of ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'A1']) {
  assert(section.split('\n').filter((l) => l.startsWith(`| ${id} | **`)).length === 1, `the R table has one ${id} row`);
}
assert(/^\| R1 \|.*\| (IN PROGRESS|DONE) \(#671\) \|$/m.test(section), 'R1 is built in PR #671');
assert(/^\| R6 \| \*\*Rule guards\.\*\*/m.test(section), 'R6 is the rule guards row');
// A1-3 (docs/audits/A1-scoped-audit-2026-12.md): R7's status moves in normal work (held with R6,
// claimed, built), so a live status passes (READY, HOLD (Blue), IN PROGRESS or DONE) and dropping
// it still fails; its Needs stay pinned.
assert(/^\| R7 \| \*\*Files that trim themselves\*\* \(D-135\)\..*\| R2, R6 \| (READY|HOLD \(Blue\)|IN PROGRESS \(#\d+\)|DONE \(#\d+\)) \|$/m.test(section), 'R7 is the files row and waits for R2 and R6 (any live status, A1-3)');
assert(/^\| A1 \| \*\*Scoped audit, 2026-12-16 to 2026-12-19\*\* \(D-130\)\./m.test(section), 'A1 is the scoped audit from 2026-12-16 to 2026-12-19');
assert(!/audit,? \(?R6\b|plan row R6\b/.test(flat(entry + planText)), 'no text still calls the audit R6');
assert(flat(planText).includes('fixes the scoped audit (A1) finds go into 1.1 (Blue: "Yes, fix in 1.1"; D-130)'), '"Mako 1.1 scope" records the audit\'s scope-freeze exception');
const replaced = flat(section.slice(section.indexOf('**Replaced by the scheduled workers**')));
for (const item of ["the all-day runner's hourly build role (S04; its evening digest stays)", 'the H1 commander (S67,', 'the H1 supervisor ticks',
  'the 4:07 lane changeover', "the lanes' self-reminder routines", 'The PR sweeper and the evening digest stay as they are until the dispatcher (R4) has run for a week']) {
  assert(replaced.includes(item), `"Replaced by the scheduled workers" names: ${item}`);
}
assert(flat(planText).includes('Full tilt ends on 2026-12-12 at 23:59 Eastern (D-131,'), '"S95 details" carries the corrected end of full tilt');
const follow = flat(section.slice(section.indexOf('**Rule files still to follow**')));
assert(section.includes('**Rule files still to follow**') && follow.includes('goes with R2') && follow.includes('docs/COMMANDER.md') && follow.includes('go with R4'),
  'the rule files R1 leaves alone are named, with the row that updates each');
assert(!flat(planText).includes('Once the commander runs on H1 (S67)'), '"Blue\'s day" no longer waits on the commander');
assert(/^- 2026-12-11 \(PR #671; proposed, pending Blue\): /m.test(planText), 'the change log has the 2026-12-11 line');

process.stdout.write('\nR1: checklist step 115\n');
const step115 = checklist.split(/\n(?=\S)/).filter((b) => /^- (\[[ x]\] )?\*\*115\. /.test(b)).map(flat);
assert(step115.length === 1, 'checklist step 115 exists once');
assert((step115[0] || '').includes('Keep the PR sweeper and "Mako evening digest" on (D-133).'), 'step 115 keeps the sweeper and the evening digest on');
const step80 = /- \[[ x]\] \*\*80\. [^\n]*\n[^\n]*/.exec(checklist);
assert(step80 && flat(step80[0]).includes("**Replaced: don't do this step** (your decision of 2026-12-11, D-129, PR #671"), 'checklist step 80 says it is replaced');
assert(!checklist.includes("\n- [Step 80](#from-the-h1-commander-pr-282)"), 'the "Open for Blue" list no longer lists step 80 as open');
assert(!checklist.includes('- **Once the commander runs on H1 (step 80):**'), 'the evening sitting no longer waits on step 80');
assert(checklist.includes('[Step 115](#from-your-decisions-of-2026-12-11-the-weekend-priority)') &&
  checklist.includes('\n## From your decisions of 2026-12-11 (the weekend priority)\n'), 'the "Open for Blue" list links step 115 to its section');

process.stdout.write(`\nplan-weekend-2026-12-11: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
