'use strict';
// Run: node app/routine-cleanup-rule.test.js
//
// Pins the exception in AGENTS.md "Deciding without asking" (issue #422; Blue's 2026-12-08 answer, as
// relayed): a cloud session deletes only the one-off routines it made itself, by the trigger ID its own
// create call returned, once they have fired and their work is done, and never a recurring routine,
// another session's or Blue's, or one that starts a new session. The passage is pinned word for word,
// so an edit that widens it, or drops a limit, fails here.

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

process.stdout.write('\nA session deletes its own fired one-off routines (#422)\n');
// The whole passage, word for word (whitespace and line breaks flattened). Any edit to it, a widening
// as much as a dropped limit, fails here and has to change this pin in the same PR, where review sees it.
const EXPECTED = "**a session's own one-off routines** (issue #422; Blue, 2026-12-08, as relayed: \"Sessions delete their own one-off routines once those have run? Only routines the same session made. Yes.\"): a cloud session deletes a one-off routine it made itself (a `send_later` reminder, or a one-shot scheduled task that fires into that same session) once it has fired and its work is done, and makes none when a PR subscription already wakes it for the same thing. It deletes only by the trigger ID its own create call returned, written in its session or PR when it made the routine; never by name or by picking from a list, and never a trigger ID that docs/COMMANDER.md or docs/RUNNER.md names. It never deletes a recurring routine, one that another session or Blue made, or one that starts a new session when it fires (deleting that one also deletes the sessions it started); those stay for Blue on the routines page. If it no longer has the ID, can't tell which kind of routine it is, or the delete fails, it leaves the routine and names it in its session-end message; ";
const start = agents.indexOf(EXPECTED.slice(0, 40));
assert(start !== -1, 'AGENTS.md names the exception');
const deciding = agents.indexOf('## Deciding without asking');
const authority = agents.indexOf('## Authority levels');
assert(deciding !== -1 && start > deciding && start < authority,
  'the exception sits in "Deciding without asking", next to the deletion stop it narrows');
const rule = start === -1 ? '' : agents.slice(start, agents.indexOf('- a step on Blue\'s PCs', start));
assert(rule === EXPECTED, 'the passage is exactly the pinned text (no limit dropped, nothing added)');
// Readable failures for the limits that matter most, if the pin above ever fails.
for (const limit of [
  'a cloud session deletes a one-off routine it made itself',
  'a one-shot scheduled task that fires into that same session',
  'once it has fired and its work is done',
  'It deletes only by the trigger ID its own create call returned',
  'never by name or by picking from a list',
  'never a trigger ID that docs/COMMANDER.md or docs/RUNNER.md names',
  'it leaves the routine and names it in its session-end message',
]) {
  assert(rule.includes(limit), 'limit present: ' + limit);
}
const never = rule.slice(rule.indexOf('It never deletes'), rule.indexOf('those stay for Blue'));
for (const kept of ['a recurring routine', 'one that another session or Blue made', 'one that starts a new session when it fires']) {
  assert(never.includes(kept), 'it never deletes ' + kept);
}
// The general stop is still there for everything else.
assert(agents.includes('- deleting something outside the PR\'s own diff, or that git can\'t bring back'),
  'the deletion stop itself is unchanged for everything else');

process.stdout.write(`\nroutine-cleanup-rule: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
