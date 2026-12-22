'use strict';
// Run: node app/pr-template.test.js
//
// Pins the PR template's TLDR (.github/pull_request_template.md) to AGENTS.md "The TLDR": AGENTS.md
// lists exactly the nine items below, in this order, and the template has one line for each, in the
// same order, ending with "Follow-ups", then the "Where I stopped / what's next" line the runner
// prompt keeps current (docs/RUNNER.md, step 6).
// Gap audit A6 (docs/1.1-GAP-AUDIT.md): the template had no "Follow-ups" line.
// D-086 (docs/DECISIONS.md, 2026-11-24): both start with the short top block for Blue, with colour
// markers and Claude's own decisions marked, and the nine lines follow under "Full TLDR (for the
// reviewers)". D-123 (2026-12-09) orders that block by colour, the builder's 🔴 decisions first.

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
const template = read('.github', 'pull_request_template.md');
const agents = read('AGENTS.md');

// AGENTS.md's order, and the template label that carries each item.
const order = [
  ['what and why', 'What and why'],
  ['ready to merge or not', 'Ready to merge'],
  ['decisions Blue must make', 'Needs your decision'],
  ['uncertainty and how to check it', 'Uncertainty to check'],
  ['plan changes', 'Plan change'],
  ['sensitive areas touched', 'Sensitive'],
  ['test results', 'Tests'],
  ['review verdict and open findings', 'Review'],
  ['follow-ups', 'Follow-ups'],
];

// The rule wraps across lines, so collapse whitespace, then take the list after "in this order:" up
// to the first sentence end. The section runs from its heading to the next heading. Every item must be one of ours, in order, and none may be missing or
// extra, so a new TLDR item in AGENTS.md fails here until the template gets it too.
const tldrRule = ((/### The TLDR[^\n]*\n([\s\S]*?)\n##/.exec(agents) || [])[1] || '').replace(/\s+/g, ' ');
assert(tldrRule.length > 0, 'AGENTS.md has a "The TLDR" section');
const listStart = tldrRule.indexOf('in this order:');
const list = listStart < 0 ? '' : tldrRule.slice(listStart + 'in this order:'.length).split('. ')[0];
const items = list.split(' · ').map((x) => x.trim()).filter(Boolean);
assert(items.length === order.length,
  `AGENTS.md's TLDR list has ${order.length} items (got ${items.length}: ${items.join(' | ')})`);
order.forEach(([rule], i) => {
  assert(Boolean(items[i]) && items[i].startsWith(rule), `AGENTS.md's TLDR item ${i + 1} is "${rule}" (got "${items[i] || ''}")`);
});

const tldr = (/## TLDR\n([\s\S]*?)\n## /.exec(template) || [])[1] || '';
assert(tldr.length > 0, 'the template has a TLDR section');
const labels = [...tldr.matchAll(/^- \*\*(.+?):\*\*/gm)].map((m) => m[1]);
const expected = order.map(([, label]) => label).concat(["Where I stopped / what's next"]);
assert(JSON.stringify(labels) === JSON.stringify(expected),
  `template TLDR lines are AGENTS.md's, in order, then "Where I stopped" (got: ${labels.join(' | ')})`);

// The top block (D-086, reordered by D-123, docs/DECISIONS.md 2026-12-09): AGENTS.md names its five
// parts in order (the builder's 🔴 decisions first, then the summary, the other 🔴 items, the 🟡
// items and the 🟢 items), the three colour markers and the "Claude decided" mark, and puts the full
// lines under "Full TLDR (for the reviewers)".
const topParts = ['🔴 Decided for you (read first):', 'Summary:', 'Before you merge:', 'Worth a look:', 'Routine:'];
const partAt = topParts.map((part) => tldrRule.indexOf(`**${part}**`));
assert(partAt.every((at) => at >= 0), `AGENTS.md's TLDR names the top block's parts (${topParts.join(' | ')})`);
assert(partAt.every((at, i) => i === 0 || at > partAt[i - 1]), "AGENTS.md's top block parts are in order");
assert(partAt[partAt.length - 1] < listStart, "AGENTS.md's top block comes before the full TLDR lines");
['🔴', '🟡', '🟢', '🤖 Claude decided:', '🤖 Codex decided:', 'Full TLDR (for the reviewers)'].forEach((mark) => {
  assert(tldrRule.includes(mark), `AGENTS.md's TLDR says "${mark}"`);
});
// Each part says which colour it holds: the builder's 🔴 decisions before any other line, 🟡 🤖
// items before other 🟡 ones, 🟢 one line each.
assert(tldrRule.includes('every 🔴 `🤖 Claude decided:` item (on a Codex PR, `🤖 Codex decided:`), before any other line'),
  "AGENTS.md puts every 🔴 🤖 item before any other line");
assert(tldrRule.includes('**Before you merge:** every other 🔴 item.'), 'AGENTS.md puts the other 🔴 items next');
assert(tldrRule.includes('**Worth a look:** every 🟡 `🤖 Claude decided:` item, then every other 🟡 item.'),
  "AGENTS.md puts 🟡 🤖 items before other 🟡 items");
assert(tldrRule.includes('**Routine:** every 🟢 item, one line each.'), 'AGENTS.md puts 🟢 items last, one line each');

// The 🔴 🤖 form: five labelled parts, in this order, in whole sentences; a 🟡 🤖 item has at least
// the first two and "Why". A builder's scope move or sensitive-area change is always 🔴 🤖, and the
// line limit never cuts a 🔴 🤖 item short.
const redLabels = ['What I decided:', 'What it changes for you:', 'Did you agree before:', 'Why:', "If you don't agree:"];
const redRule = tldrRule.slice(tldrRule.indexOf('**A 🔴 🤖 item**'), tldrRule.indexOf('**A 🟡 🤖 item**'));
const redAt = redLabels.map((label) => redRule.indexOf(`**${label}**`));
assert(redRule.length > 0 && redAt.every((at) => at >= 0), `AGENTS.md's 🔴 🤖 item has the five labels (${redLabels.join(' | ')})`);
assert(redAt.every((at, i) => i === 0 || at > redAt[i - 1]), "AGENTS.md's 🔴 🤖 labels are in order");
assert(redRule.includes('plain, whole English sentences'), 'AGENTS.md asks for plain, whole English sentences');
assert(redRule.includes('"New: we never discussed this."'), 'AGENTS.md gives the "never discussed" answer');
assert(redRule.includes('Every scope move the builder decided (into or out of 1.1, or into the 1.2 queue)')
  && redRule.includes('every change in a sensitive area ("Sensitive areas") the builder decided is a 🔴 🤖 item, never 🟡 or 🟢'),
  "AGENTS.md makes a builder's scope move or sensitive-area change a 🔴 🤖 item");
assert(tldrRule.includes('**A 🟡 🤖 item** has at least **What I decided**, **What it changes for you** and **Why**, each in whole sentences'),
  "AGENTS.md's 🟡 🤖 item has What I decided, What it changes for you and Why");
assert(tldrRule.includes('never cut a 🔴 🤖 item short to fit: trim the 🟢 lines instead'),
  'AGENTS.md trims 🟢 lines, never a 🔴 🤖 item, to keep the block short');
assert(tldrRule.includes('**Plain words.**') && tldrRule.includes('says what it is in a few words the first time it appears'),
  'AGENTS.md asks for every ID and shorthand to be explained in 🔴 and 🟡 items');

// The content the old "Most impactful changes" and "Decisions made" parts required is still
// required, now under each item's colour; every part says "none" rather than being left out; and the
// security-finding and Blue-only-answer guards hold inside a 🔴 🤖 item.
[
  'Each part says "none" when it has nothing.',
  'the items name the most impactful changes',
  "every decision in the PR, Blue's and the builder's",
  'what Blue should know before merging',
  'if the PR has no decisions, a 🟢 line says "Decisions: none"',
  "the exact words for Blue to write on the PR, and what happens then (only his comment counts: one by `ABlueAI` that no one else has edited)",
  'For a security finding, the item gives only its title and severity ("Hard rules" item 6)',
  'this covers only what the task already authorized in that area (anything else still stops for Blue, "Deciding without asking")',
].forEach((phrase) => assert(tldrRule.includes(phrase), `AGENTS.md's TLDR says "${phrase}"`));
// docs/SWEEPER.md puts its 🔴 "Sweeper schedule:" line in "Before you merge", so that part keeps
// its name (renaming it fails here until docs/SWEEPER.md follows).
assert(topParts.includes('Before you merge:') && read('docs', 'SWEEPER.md').includes('as its first "Before you merge" bullet, marked 🔴'),
  'AGENTS.md keeps the "Before you merge" part that docs/SWEEPER.md\'s 🔴 sweeper line goes in');
// Where a plan change sits ("Deciding without asking"), and D-123's entry, newest, in the log.
const flatAgents = agents.replace(/\s+/g, ' ');
assert(flatAgents.includes('put the change first in the TLDR: at the very top as a 🔴 🤖 item when the builder decided it, otherwise as the first "Before you merge" item ("The TLDR")'),
  'AGENTS.md puts a plan change at the top as a 🔴 🤖 item, or first under "Before you merge"');
const decisions = read('docs', 'DECISIONS.md');
const d123 = decisions.indexOf("## 2026-12-09: the TLDR puts the builder's red decisions first, in plain sentences (D-123)");
assert(d123 >= 0 && d123 < decisions.indexOf('(D-117)\n'), 'docs/DECISIONS.md records D-123 above D-117');

// The template: the same five parts, in order, before the "### Full TLDR (for the reviewers)"
// heading, which comes before the nine lines; the 🔴 🤖 example carries the five labels in order and
// the 🟡 🤖 example the three; each colour marker and the "Claude decided" mark appear.
const templateParts = ['**🔴 Decided for you (read first)**', '**Summary:**', '**Before you merge**', '**Worth a look**', '**Routine**'];
const fullAt = tldr.indexOf('### Full TLDR (for the reviewers)');
const firstLineAt = tldr.indexOf('- **What and why:**');
const tPartAt = templateParts.map((part) => tldr.indexOf(part));
assert(tPartAt.every((at) => at >= 0), `the template has the top block's parts (${templateParts.join(' | ')})`);
assert(tPartAt.every((at, i) => i === 0 || at > tPartAt[i - 1]), "the template's top block parts are in order");
assert(fullAt > tPartAt[tPartAt.length - 1] && firstLineAt > fullAt,
  'the template puts the full TLDR lines under "### Full TLDR (for the reviewers)", after the top block');
const firstBullet = tldr.slice(tPartAt[0]).split('\n').find((line) => line.startsWith('- '));
assert(Boolean(firstBullet) && firstBullet.startsWith('- 🔴 🤖 Claude decided:'), "the template's first bullet is a 🔴 🤖 item");
const tRed = tldr.slice(tPartAt[0], tPartAt[1]);
const tRedAt = redLabels.map((label) => tRed.indexOf(`**${label}**`));
assert(tRedAt.every((at) => at >= 0) && tRedAt.every((at, i) => i === 0 || at > tRedAt[i - 1]),
  "the template's 🔴 🤖 example has the five labels, in order");
const tYellow = tldr.slice(tPartAt[3], tPartAt[4]);
assert(tYellow.includes('- 🟡 🤖 Claude decided:')
  && ['What I decided:', 'What it changes for you:', 'Why:'].every((label) => tYellow.includes(`**${label}**`))
  && tYellow.indexOf('- 🟡 🤖') < tYellow.indexOf('- 🟡 ('),
  "the template's 🟡 🤖 example comes first in its part and has What I decided, What it changes for you and Why");
// Every bullet in a part carries that part's colour, and Routine shows the "Decisions: none" line.
const partColours = ['🔴', null, '🔴', '🟡', '🟢'];
partColours.forEach((colour, i) => {
  if (!colour) return;
  const part = tldr.slice(tPartAt[i], i + 1 < tPartAt.length ? tPartAt[i + 1] : fullAt);
  const bullets = part.split('\n').filter((line) => line.startsWith('- '));
  assert(bullets.length > 0 && bullets.every((line) => line.startsWith(`- ${colour}`)),
    `every bullet in the template's "${templateParts[i]}" part starts with ${colour}`);
});
assert(tldr.slice(tPartAt[4], fullAt).includes('"Decisions: none"'), 'the template\'s Routine part shows the "Decisions: none" line');
['never cut a 🔴 🤖 item short: trim 🟢 lines instead', 'On a Codex PR, write "Codex decided"', 'only a comment by ABlueAI counts'].forEach((phrase) => {
  assert(tldr.replace(/\s+/g, ' ').includes(phrase), `the template says "${phrase}"`);
});
['🔴', '🟡', '🟢', '🤖 Claude decided:'].forEach((mark) => {
  assert(tldr.includes(mark), `the template says "${mark}"`);
});

// D-171 (docs/DECISIONS.md, 2026-12-22): every PR's TLDR ends with a "Depth check" part, with the
// four answers or the one-line "not needed", and pr-reviewer and Codex check it against the diff.
const depthAt = tldr.indexOf('\n### Depth check\n');
const depth = depthAt < 0 ? '' : tldr.slice(depthAt);
assert(depthAt > tldr.indexOf("- **Where I stopped / what's next:**") && !/\n#{2,3} /.test(depth.slice(1)),
  'the template\'s TLDR ends with the "Depth check" part, after its last line');
['- What a top professional would add:', '- Raw material:', '- Methods and tools:', '- Outside evidence that proves it right:',
  '- Questions for Blue:', 'Depth check: not needed (fix / record / review / research / small edit)'].forEach((line) => {
  assert(depth.includes(line), `the template's depth check has "${line}"`);
});
['Every PR\'s TLDR ends with a "Depth check" part (D-171)',
  '"Depth check: not needed (<fix, record, review, research or small edit>)"; a record that adds or changes a rule still needs the answers',
  'the TLDR (its "Depth check" part included) and the diff',
  '**`pr-reviewer` and Codex check the depth check** (D-171)',
  'A promise missing without a word, a missing "Depth check" part, or "not needed" on a PR that needs one, is a MEDIUM.',
  'The TLDR ends with its "Depth check" part'].forEach((phrase) => {
  assert(flatAgents.includes(phrase), `AGENTS.md says "${phrase}"`);
});
assert(/## 2026-12-22: [^\n]*\(D-171\)/.test(decisions), 'docs/DECISIONS.md records D-171');

process.stdout.write(`\npr-template: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
