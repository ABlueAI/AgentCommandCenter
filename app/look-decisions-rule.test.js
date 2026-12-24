'use strict';
// Run: node app/look-decisions-rule.test.js
//
// Pins D-183 (docs/DECISIONS.md, 2026-12-24): a new screen, or a visible change to the brain tab,
// the shark or the star map, is a stop for Blue in AGENTS.md "Deciding without asking", shown as a
// picture beside the approved one; small wording, spacing and bug fixes stay with the agent. And
// no rule file still lets an agent settle a look ("taste call") under D-090.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const root = path.join(__dirname, '..');
// Windows checkouts get CRLF line endings, and the rules wrap lines, so join to one line.
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const flat = (s) => s.replace(/\s+/g, ' ');

const agents = read('AGENTS.md');
const start = agents.indexOf('## Deciding without asking');
const end = agents.indexOf('They stop only the item in question', start);
assert(start > 0 && end > start, 'AGENTS.md has "Deciding without asking" and its stop list');
const stops = flat(agents.slice(start, end));

assert(stops.includes('only these stop for Blue:'), 'the stop list is still introduced the same way');
assert(stops.includes('- a look decision (D-183): a new screen, or a visible change to the brain tab, the shark or the star map, is shown to Blue as a picture beside the approved one (for a new screen, the approved screen nearest it), and he picks before the PR is marked ready'),
  'the stop list names the look decision, with the picture beside the approved one, before ready');
assert(stops.includes('small wording, spacing and bug fixes stay with the agent'), 'small wording, spacing and bug fixes stay with the agent');
assert(stops.includes('an OSS verdict or a naming call it has a recommendation for'), 'D-090 keeps naming calls with the agents');
assert(stops.includes("A look he has already approved doesn't stop again: a build that copies an approved picture faithfully shows the two side by side and still waits as a draft with `needs-blue`, but he only confirms that they match."),
  'an approved look does not stop again; a faithful copy needs only his confirmation that it matches');
assert(stops.includes('A pick or confirmation he gives in the main chat reaches the PR as a comment by the main chat that quotes his words word for word with their date, marked as relayed, so the PR\'s builder builds the look he picked at once instead of waiting'),
  "a pick given in the main chat reaches the worker's PR, word for word with its date, so the build goes on");
assert(stops.includes('the relay is not his answer (an agent can write one), so the stop clears only with his own answer as below'),
  'a relayed pick never clears the stop: only his own answer does');
assert(!/relayed pick/.test(flat(read('docs/SWEEPER.md'))) && !/relayed pick/.test(flat(agents)),
  'no rule file lets a relayed pick count as his answer (the sweeper and "Codex PRs" read only his own reply)');

for (const f of ['AGENTS.md', 'docs/SWEEPER.md', 'docs/RUNNER.md', 'docs/CODEX-BUILDER-LANE.md']) {
  assert(!/taste call|look and feel/i.test(flat(read(f))), `${f} no longer lets an agent settle a taste call or look and feel`);
}

const sweeper = flat(read('docs/SWEEPER.md'));
assert(/Ask Blue on a PR only for what AGENTS\.md "Deciding without asking" keeps for him \([^)]*a look decision \(D-183\)\)\. For anything else/.test(sweeper),
  "docs/SWEEPER.md's list of what Blue keeps names the look decision");
for (const f of ['docs/SWEEPER.md', 'docs/RUNNER.md']) {
  assert(flat(read(f)).includes('an OSS verdict or naming call with a recommendation'), `${f} still lets agents settle a naming call under D-090`);
}

const decisions = flat(read('docs/DECISIONS.md'));
assert(decisions.includes('**D-183: look decisions go to Blue.**'), 'docs/DECISIONS.md records D-183');
assert(decisions.includes('"It looks like a lot of weird decisions were made without me. Without my input, which we\'ll need to fix that." (2026-12-19; relayed by Mako main)'),
  "D-183 quotes Blue's words of 2026-12-19");
assert(decisions.includes('It is an exception to D-159 (2026-12-17, "no new rules after #705 and this PR.') && decisions.includes('Blue\'s words there: "Yes, all three"'), 'D-183 says it is an exception to D-159, quoting the decision and Blue\'s words apart');
assert(decisions.includes('he only confirms that they match') && decisions.includes('the relay is not his answer (an agent can write one), so the stop clears only with his own comment'),
  'D-183 records the approved-look and main-chat parts');

console.log(`\nlook-decisions-rule: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
