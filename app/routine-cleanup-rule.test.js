'use strict';
// Run: node app/routine-cleanup-rule.test.js
//
// Pins the D-118 E exception in AGENTS.md "Deciding without asking" (issue #422): a cloud session
// deletes only the one-off routines it made itself, once they have fired and their work is done, and
// never a recurring routine, another session's or Blue's, or one that starts a new session. A later
// edit that widens it, or drops a limit, fails here.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching.
const flat = (t) => t.replace(/\r\n/g, '\n').replace(/\s+/g, ' ');
const agents = flat(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));

process.stdout.write('\nD-118 E: a session deletes its own fired one-off routines (#422)\n');
const start = agents.indexOf('**a session\'s own one-off routines**');
assert(start !== -1, 'AGENTS.md names the exception');
const deciding = agents.indexOf('## Deciding without asking');
const authority = agents.indexOf('## Authority levels');
assert(deciding !== -1 && start > deciding && start < authority,
  'the exception sits in "Deciding without asking", next to the deletion stop it narrows');
const rule = start === -1 ? '' : agents.slice(start, agents.indexOf('- a step on Blue\'s PCs', start));
assert(rule.length > 0 && rule.length < 1200, 'the exception is one bounded passage, ending before the next stop');
assert(rule.includes('D-118 E') && rule.includes('#422'), 'it cites D-118 E and issue #422');
assert(rule.includes('"Sessions delete their own one-off routines once those have run? Only routines the same session made. Yes."'),
  'it quotes Blue\'s answer');
assert(rule.includes('it made itself'), 'only routines the same session made');
assert(rule.includes('once it has fired and its work is done'), 'only once the routine has fired and its work is done');
assert(rule.includes('makes none when a PR subscription already wakes it'), 'no routine where a PR subscription already wakes the session');
for (const never of ['a recurring routine', 'one that another session or Blue made', 'one that starts a new session when it fires']) {
  assert(rule.includes('never deletes') && rule.includes(never), 'it never deletes ' + never);
}
assert(rule.includes('deleting that one also deletes the sessions it started'), 'it says why a new-session routine is kept');
// The general stop is still there for everything else.
assert(agents.includes('- deleting something outside the PR\'s own diff, or that git can\'t bring back'),
  'the deletion stop itself is unchanged for everything else');

process.stdout.write(`\nroutine-cleanup-rule: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
