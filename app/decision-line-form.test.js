'use strict';
// Run: node app/decision-line-form.test.js
//
// Issue #562: D-123 gave a 🔴 or 🟡 `🤖 Claude decided` item labelled parts and a fixed place in
// the TLDR's top block (AGENTS.md "The TLDR"). The rules that tell builders and routines to add such
// a line (AGENTS.md's D-090 and "One small last fix" lines, the runner prompt in docs/RUNNER.md, and
// the sweeper's PROCEDURAL ASKS in docs/SWEEPER.md) point at that form, so a routine following its
// own prompt never writes a bare one-line red item. Pinned so a later edit can't drop a pointer.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

// Windows checkouts get CRLF line endings (git autocrlf); collapse all whitespace so wrapped lines match.
const flat = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8').replace(/\s+/g, ' ');
const agents = flat('AGENTS.md');
const runner = flat('docs', 'RUNNER.md');
const sweeper = flat('docs', 'SWEEPER.md');

// The one general rule, in "The TLDR" itself.
const tldrAt = agents.indexOf('### The TLDR (top of every PR)');
const certAt = agents.indexOf('**Certainty labels**');
const tldr = tldrAt >= 0 && certAt > tldrAt ? agents.slice(tldrAt, certAt) : '';
assert(tldr !== '', 'AGENTS.md has "The TLDR" section');
assert(tldr.includes('This form and place hold wherever another rule in this file, docs/RUNNER.md, docs/SWEEPER.md or a routine\'s prompt says to add a `🤖 Claude decided` line to the TLDR (issue #562): a 🔴 or 🟡 one is never a bare one-line item.'),
  '"The TLDR": its 🤖 form and place hold wherever another rule or prompt says to add the line');

// AGENTS.md's own instructions point at that form.
for (const [text, label] of [
  ['recorded as a `🤖 Claude decided:` item in the TLDR (D-090), in "The TLDR"\'s form;', 'step 4\'s failed-CI decision'],
  ['marks its choice `🤖 Claude decided:` in the TLDR, in "The TLDR"\'s form. (a)', '"One small last fix"'],
  ['records it in the TLDR as a `🤖 Claude decided (D-090):` item in "The TLDR"\'s form, edits', 'settling a needs-Blue question under D-090'],
  ['records it in the TLDR as a `🤖 Claude decided:` line, and goes on (an item in "The TLDR"\'s form);', '"Procedural asks"'],
]) assert(agents.includes(text), `AGENTS.md ${label} follows "The TLDR"'s form`);

// The routines' instructions point at it too (the stored prompts follow once the main chat re-applies them).
for (const [doc, name, text, label] of [
  [runner, 'docs/RUNNER.md', 'add a "🤖 Claude decided (D-090):" line to the TLDR in AGENTS.md "The TLDR"\'s form, edit', 'runner: settling a needs-Blue question'],
  [runner, 'docs/RUNNER.md', 'a "🤖 Claude decided:" line in the TLDR (D-090), in AGENTS.md "The TLDR"\'s form.', 'runner: finishing after the review cap'],
  [sweeper, 'docs/SWEEPER.md', 'add a "🤖 Claude decided (D-090):" line to the TLDR, in AGENTS.md "The TLDR"\'s form, and go on.', 'sweeper: a procedural ask it decides'],
  [sweeper, 'docs/SWEEPER.md', 'add the 🤖 line to the TLDR in AGENTS.md "The TLDR"\'s form,', 'sweeper: settling a needs-Blue question'],
  [sweeper, 'docs/SWEEPER.md', 'say so in a 🔴 🤖 item of the TLDR in AGENTS.md "The TLDR"\'s form,', 'sweeper: an unclear code conflict it resolves'],
]) assert(doc.includes(text), `${name} ${label} follows AGENTS.md "The TLDR"'s form`);

// No instruction to write a 🤖 decision line is left without the pointer: every "🤖 Claude decided"
// that an add, record or mark verb just before it makes an instruction names "The TLDR" just after it.
// "The TLDR" section itself defines the form, so it is left out.
for (const [doc, name, skip] of [[agents, 'AGENTS.md', tldr], [runner, 'docs/RUNNER.md', ''], [sweeper, 'docs/SWEEPER.md', '']]) {
  const skipAt = skip ? doc.indexOf(skip) : -1;
  const bare = [];
  for (const m of doc.matchAll(/🤖 Claude decided/g)) {
    if (skipAt >= 0 && m.index >= skipAt && m.index < skipAt + skip.length) continue;
    const before = doc.slice(Math.max(0, m.index - 70), m.index);
    if (!/\b(add|adds|record|records|recorded as|marks)\b[^.;:]*$/.test(before)) continue;
    const after = doc.slice(m.index, m.index + 130);
    if (!/"The TLDR"/.test(after)) bare.push(after.slice(0, 80));
  }
  assert(bare.length === 0, `${name}: every instruction to add a 🤖 decision line names "The TLDR"'s form${bare.length ? ' (missing: ' + bare.join(' | ') + ')' : ''}`);
}

process.stdout.write(`\ndecision-line-form: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
