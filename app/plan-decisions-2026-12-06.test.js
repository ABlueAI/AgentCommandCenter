'use strict';
// Run: node app/plan-decisions-2026-12-06.test.js
//
// Pins what PR #439 adds for Blue's 2026-12-06 decisions (docs/DECISIONS.md, D-105 to D-113), so a
// later edit can't silently drop a guard the plan relies on: the new rows S87 to S94 exist with
// their Needs, the brain rows come right after S48 (the runner takes the first READY row whose Needs
// are met), the injection rows wait on the OSS scout and keep lane A's order, S60 stays folded into
// S28 and S28 is never READY (cloud can't read the vault draft it is built from), S86 is one working
// day after the Brain day, checklist steps 104, 105, 107 and 108 exist once and step 105 carries its proof,
// and docs/COMMANDER.md says the tick runs in auto mode with bypass still disabled.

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
const order = sessions.map((s) => s.id);

process.stdout.write('\nBlue\'s 2026-12-06 decisions (D-105 to D-113, PR #439)\n');
for (const id of ['S87', 'S88', 'S89', 'S90', 'S91', 'S92', 'S93', 'S94']) {
  assert(byId.has(id), `${id} is a plan row`);
}
for (const id of ['S87', 'S88', 'S90', 'S91', 'S92', 'S93', 'S94']) {
  assert(byId.has(id) && byId.get(id).sensitive, `${id} is marked sensitive`);
}

// The brain first (D-110): S89 and S90 sit right after S48, and S89 waits for S48 and step 56.
const i48 = order.indexOf('S48');
assert(i48 >= 0 && order[i48 + 1] === 'S89' && order[i48 + 2] === 'S90', 'S89 and S90 come right after S48 in the table');
assert(order.indexOf('S89') < order.indexOf('S75'), 'the brain rows come before every Composer build row');
assert(/(^|, )S48\b/.test(field('S89', 'needs')) && /checklist step 56/.test(field('S89', 'needs')), 'S89 needs S48 and checklist step 56');
assert(/(^|, )S89\b/.test(field('S90', 'needs')), 'S90 needs S89');

// The OSS scout gates S90 and the injection rows (D-110, D-111); lane A keeps one writer at a time.
const SCOUT = 'the OSS scout PR';
for (const id of ['S90', 'S92', 'S93', 'S94']) {
  assert(field(id, 'needs').includes(SCOUT), `${id} waits on the OSS scout PR`);
}
// S97 sits between S92 and S93 from 2026-12-18 (D-161), so S93 needs S97, not S92.
for (const [id, before] of [['S91', 'S83'], ['S91', 'S78'], ['S92', 'S91'], ['S93', 'S97'], ['S94', 'S93']]) {
  assert(new RegExp(`(^|, )${before}\\b`).test(field(id, 'needs')), `${id} needs ${before} (lane A order)`);
}
const details = (planText.split('### S51 details')[1] || '').split('\n### ')[0];
for (const id of ['S91', 'S92', 'S93', 'S94']) {
  assert(new RegExp(`\\n  - ${id}: `).test(details), `"S51 details" has a failure-path entry for ${id}`);
  assert(field(id, 'doneWhen').includes('The failure paths and guards "S51 details" lists for this row are tested.'),
    `${id}'s done-when points at "S51 details"`);
}
assert(/no tag or an unknown tag is treated as untrusted/.test(flat(details)), 'S92 treats an untagged value as untrusted (fails closed)');
// S28 keeps S60's no-tool-change rule (D-107; the lessons draft is agent-written).
assert(flat(field('S28', 'session')).includes('no `tools`, `disallowedTools` or permission line changes unless Blue names the change'),
  "S28 keeps S60's rule: no tool or permission changes unless Blue names them");

// The stocktake rows have their row text (D-185): S87 never runs on Blue's own Windows account and
// waits for S80, S81, S82 and S88; S88 names zizmor and gitleaks.
assert(flat(field('S87', 'session')).includes("never on Blue's own Windows account"), "S87 never runs on Blue's own Windows account");
for (const need of ['S80', 'S81', 'S82', 'S88']) {
  assert(new RegExp(`(^|, )${need}\\b`).test(field('S87', 'needs')), `S87 needs ${need}`);
}
assert(field('S88', 'session').includes('zizmor') && field('S88', 'session').includes('gitleaks'), 'S88 names zizmor and gitleaks');
// The run limits that keep S87 and S88 safe once a worker may start them (READY since D-185).
for (const limit of ['never with real credentials (canary values only)', 'no GitHub writes (a local bare remote)',
  'no API credits', 'no China-origin model', 'Findings private (hard rule 6)']) {
  assert(flat(field('S87', 'session')).includes(limit), `S87 keeps its limit: ${limit}`);
}
for (const part of ['OSV-Scanner', 'npm audit signatures', 'an Electron settings test',
  'Findings from the history run stay private', "Making a check required is Blue's"]) {
  assert(flat(field('S88', 'session')).includes(part), `S88 keeps: ${part}`);
}

// S28 and S60 (D-107): one PR, never started by a cloud runner that can't read the vault draft.
assert(field('S60', 'statusText') === 'DROPPED (folded into S28 by PR #439)', 'S60 is folded into S28');
assert(byId.get('S28') && byId.get('S28').status.kind !== 'ready', 'S28 is never READY (a local session starts it)');
assert(field('S28', 'session').includes('Lessons learned (draft)'), 'S28 is built from the lessons draft');

// S86 (D-105): one working day after the Brain day, never READY.
assert(flat(field('S86', 'session')).includes('one full working day of 8 to 10 hours'), 'S86 is one working day of 8 to 10 hours');
assert(byId.get('S86') && byId.get('S86').status.kind !== 'ready', 'S86 is never READY');
for (const id of ['S91', 'S92', 'S93', 'S94']) {
  assert(new RegExp(`(^|, )${id}\\b`).test(field('S86', 'needs')), `S86's acceptance waits for ${id}, which changes the Composer it accepts`);
}

// The title's counts match the table.
const title = planText.match(/^# Mako 1\.1: plan \((\d+) sessions, (\d+) active\)$/m);
const active = sessions.filter((s) => s.status.kind !== 'dropped').length;
assert(title && Number(title[1]) === sessions.length && Number(title[2]) === active,
  `the title's counts match the table (${title && title[1]}/${title && title[2]} vs ${sessions.length}/${active})`);

// Checklist steps 104, 105, 107 and 108 exist once; 105 carries its proof and the D-095 reason.
const checklist = read('BLUE-CHECKLIST.md');
const steps = checklist.split(/\n(?=\S)/);
const stepText = (n) => steps.filter((b) => new RegExp(`^- (\\[[ x]\\] )?\\*\\*${n}\\. `).test(b)).map(flat);
for (const n of [104, 105, 107, 108]) {
  assert(checklist.split('\n').filter((l) => new RegExp(`^- (\\[[ x]\\] )?\\*\\*${n}\\. `).test(l)).length === 1,
    `checklist step ${n} exists once`);
}
const s105 = stepText(105)[0] || '';
assert(s105.includes('Standard user') && s105.includes('Authenticated Users'), 'step 105 makes a standard user and removes Authenticated Users');
assert(s105.includes('runas /user:') && s105.includes('Access to the path') && (s105.match(/Get-ChildItem/g) || []).length >= 2,
  'step 105 proves both denials from the agent user');
assert(flat(checklist).includes('it checks a security guard (condition 1), and no CI test can cover it'),
  'step 105 says which D-095 condition it meets and why no test covers it');
assert(/^- \[ \] \*\*104\. The Brain day\./m.test(checklist), 'step 104 is the Brain day');
const s107 = stepText(107)[0] || '';
assert(s107.includes('S91') && s107.includes('About 10 minutes a week') && s107.includes('Done when:'),
  "step 107 gives Blue the weekly claim scoring S91 assigns him, with its time and how it is checked");
assert(field('S91', 'session').includes('checklist step 107'), 'S91 points at checklist step 107');
const s108 = stepText(108)[0] || '';
assert(s108.includes('S89') && s108.includes('About 20 minutes') && s108.includes('Done when:'),
  "step 108 gives Blue S89's topic sign-off, with its time and how it is checked");
assert(field('S89', 'doneWhen').includes('checklist step 108'), "S89's done-when points at checklist step 108");

// docs/COMMANDER.md (D-109): auto mode recorded with its risk; bypass still disabled.
const cmd = read('docs', 'COMMANDER.md');
const perms = flat((cmd.split('## Permissions')[1] || '').split('\n## ')[0]);
assert(perms.includes('runs in `auto` mode') && perms.includes('D-109'), 'docs/COMMANDER.md records the auto mode (D-109)');
assert(perms.includes('What `auto` leaves open') && perms.includes("routine run's title") && perms.includes('**New with `auto`:**'),
  'docs/COMMANDER.md names the risk auto mode leaves, new and old apart');
assert(perms.includes('Not verified: that the desktop task') , 'docs/COMMANDER.md says the permission file being read is not verified');
assert(perms.includes('`bypassPermissions` stays disabled'), 'bypass stays disabled');

// docs/DECISIONS.md numbers the entries once.
const decisions = read('docs', 'DECISIONS.md');
for (let n = 105; n <= 113; n++) {
  assert((decisions.match(new RegExp(`\\*\\*D-${n}: `, 'g')) || []).length === 1, `D-${n} is recorded once`);
}

process.stdout.write(`\nplan-decisions-2026-12-06: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
