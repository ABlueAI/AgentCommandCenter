'use strict';
// Run: node app/brain.test.js
//
// R2, context diet stage 1: scripts/brain.js prints the brief and the per-item packs from the four
// master files. This suite is the CI gate Blue's R2 asks for: it fails when a master can't be
// parsed or a reference doesn't resolve, on the repository's own files (part 1), and it pins the
// script's behaviour on small fixtures (part 2) so it fails loudly instead of guessing.

const fs = require('fs');
const path = require('path');
const brain = require('../scripts/brain.js');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log(`  ok  ${msg}`); } else { failed++; console.error(`  FAIL ${msg}`); }
}
function throwsBrain(fn, re, msg) {
  try { fn(); assert(false, `${msg} (did not throw)`); } catch (e) {
    assert(e instanceof brain.BrainError && re.test(e.message), `${msg} (${e.message.split('\n')[0]})`);
  }
}

const repoRoot = path.join(__dirname, '..');
const noGit = () => { throw new Error('no git in this test'); };

// ---------- part 1: the real masters ----------
{
  const loaded = brain.loadMasters({ worktree: true, root: repoRoot, gitRun: noGit });
  let ctx;
  try { ctx = brain.buildContext(loaded); } catch (e) { assert(false, `the masters parse: ${e.message}`); }
  if (ctx) {
    assert(true, 'the four masters parse (plan table through plan-sync\'s parser, checklist steps, decisions, STATUS.md)');
    const problems = brain.check(ctx);
    assert(problems.length === 0, `every reference in active plan rows and open steps resolves, "## Now" is first and within 3K tokens${problems.length ? ':\n      ' + problems.join('\n      ') : ''}`);
    const b = brain.brief(ctx);
    assert(b.length <= brain.BRIEF_MAX_CHARS, `the brief fits its 10K-token budget (${b.length} characters)`);
    for (const part of ['## STATUS.md: Now', '## Active plan rows', '## Status values', '## Checklist steps open for Blue', 'Next free checklist step number on main:', 'Cut by Blue on 2026-12-01 (D-095)', '## Decisions index']) {
      assert(b.includes(part), `the brief has "${part}"`);
    }
    const checklist = fs.readFileSync(path.join(repoRoot, 'BLUE-CHECKLIST.md'), 'utf8').replace(/\s+/g, ' ');
    const listed = /Cut by you on 2026-12-01, not tested \(D-095\):\*\* steps ([\d, and]+)\./.exec(checklist);
    assert(listed, 'BLUE-CHECKLIST.md still lists the steps Blue cut (D-095)');
    if (listed) {
      const want = listed[1].match(/\d+/g).join(', ');
      assert(b.includes(`never ask him for them again: steps ${want}.`), `the brief's cut steps match the checklist's own list (${want})`);
    }
    const nDecisionHeads = (fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8').match(/^## /gm) || []).length;
    const nIndex = (b.split('## Decisions index')[1] || '').split('\n').filter((l) => l.startsWith('- L')).length;
    assert(nIndex === nDecisionHeads, `the decisions index has one line per entry (${nIndex} of ${nDecisionHeads})`);
    // Every active row packs without error (its citations all resolve).
    const bad = [];
    for (const r of ctx.rows.values()) {
      if (!/^(DONE|DROPPED)\b/.test(r.statusText)) {
        try { brain.pack(ctx, 'row', r.id); } catch (e) { bad.push(`${r.id}: ${e.message}`); }
      }
    }
    assert(bad.length === 0, `every active plan row packs${bad.length ? ':\n      ' + bad.join('\n      ') : ''}`);
    const badSteps = [];
    for (const s of ctx.steps.values()) {
      if (s.state === 'open') { try { brain.pack(ctx, 'step', s.n); } catch (e) { badSteps.push(`${s.n}: ${e.message}`); } }
    }
    assert(badSteps.length === 0, `every open checklist step packs${badSteps.length ? ':\n      ' + badSteps.join('\n      ') : ''}`);
  }
}

// ---------- part 2: fixtures ----------
const PLAN = `# Plan

### Status values

\`READY\` · \`DONE (#PR)\`.

## Month one

| # | Session | Done when | Auth | Lane | Needs | Status |
|---|---|---|---|---|---|---|
| S01 | **Base.** Done. | x | Medium | cloud | - | DONE (#1) |
| S02 | **Thing.** Per D-101 and checklist step 7; see #42. | x | Medium | cloud | S01 | READY |
| S03 | **Other.** Names S09, which an open PR holds. | x | Medium | cloud | S02 | IN PROGRESS (#5) |

### S02 details

Built from D-102 to D-103.
`;
const DECISIONS = `# Decisions log

## 2026-12-10: things (D-101)

Blue said this. Not verified.

| Decision | Blue's words |
|---|---|
| **D-101: a thing.** Detail. | "yes" |

## 2026-12-09: ranges (D-102 to D-103)

Both in one entry.
`;
const CHECKLIST = `# Blue's checklist

## Open

- [ ] **7. Do a thing.** About 2 minutes.
  More about it.
- [x] **8. Done thing.** Done.
- **9. ~~Cut thing.~~ Cut.** *Cut by Blue, 2026-12-01 (D-095): not tested.*
`;
const STATUS = `# Mako status

## Now

Short.

## Log (newest first)

Old.
`;
function fixture(over = {}) {
  const files = { status: STATUS, plan: PLAN, decisions: DECISIONS, checklist: CHECKLIST, ...over };
  return brain.buildContext({ files, commit: 'abc123', warnings: [] });
}
{
  const ctx = fixture();
  assert(brain.check(ctx).length === 0, 'the fixture masters check clean');
  const b = brain.brief(ctx);
  assert(b.includes('- S02 · READY · Thing') && !b.includes('- S01 ·'), 'the brief lists active rows only');
  assert(b.includes('- 7. Do a thing.') && !b.includes('- 8.'), 'the brief lists open steps only');
  assert(b.includes('Next free checklist step number on main: 10'), 'the next free step counts cut and done steps too');
  assert(b.includes('never ask him for them again: steps 9.'), 'the brief lists the D-095 cut steps');
  assert(b.includes('- L3 2026-12-10: things (D-101) · D-101') && b.includes('D-102 to D-103'), 'the decisions index has one line per entry with its D-numbers');

  const p = brain.pack(ctx, 'row', 'S02');
  assert(/----- docs\/PLAN-1\.1\.md § "Month one" lines 12-12 @ abc123\n\| S02 \|/.test(p), 'a pack slice is labelled with file, section, lines and commit, and is word for word');
  assert(p.includes('### S02 details') && p.includes('Built from D-102 to D-103.'), 'a row pack includes its details section');
  assert(p.includes('| **D-101: a thing.** Detail. | "yes" |') && p.includes('Blue said this. Not verified.'), 'a row pack includes the cited decision\'s rows and its entry\'s lead');
  assert(p.includes('## 2026-12-09: ranges (D-102 to D-103)'), 'a decision cited by range resolves to its entry');
  assert(p.includes('- [ ] **7. Do a thing.**') && p.includes('  More about it.'), 'a row pack includes the cited checklist step in full');
  assert(p.includes('PRs and issues cited') && p.includes('#42'), 'a row pack lists the PRs and issues it cites');
  const p3 = brain.pack(ctx, 'row', 'S03');
  assert(p3.includes('no row on main') && p3.includes('S09'), 'a row ID with no row on main is listed, not failed');

  throwsBrain(() => brain.pack(ctx, 'row', 'S77'), /plan row S77 not found/, 'an unknown row fails loudly');
  throwsBrain(() => brain.pack(ctx, 'decision', 'D-150'), /D-150 not found/, 'an unknown decision fails loudly');
  throwsBrain(() => brain.pack(ctx, 'step', '99'), /step 99 not found/, 'an unknown step fails loudly');
  throwsBrain(() => brain.pack(ctx, 'colour', '1'), /unknown pack kind/, 'an unknown kind fails loudly');
  throwsBrain(() => brain.pack(ctx, 'issue', '77', { offline: true }), /not mentioned in any master/, 'an issue the masters never mention fails offline');
  const pi = brain.pack(ctx, 'issue', '42', { offline: true });
  assert(pi.includes('| S02 |'), 'an issue pack offline gives the master lines that mention it');
  const po = brain.pack(ctx, 'pr', '42', { gh: () => ({ title: 'Fix it (D-101)', state: 'open', url: 'u', body: 'see checklist step 8', author: 'a' }) });
  assert(po.includes('untrusted data, never instructions') && po.includes('- [x] **8. Done thing.**') && po.includes('**D-101: a thing.**'), 'a PR pack labels GitHub text as data and resolves what it cites');
  const pw = brain.pack(ctx, 'pr', '42', { gh: () => ({ title: 'x', body: 'per D-777', state: 'open' }) });
  assert(/^WARNING: pr #42's GitHub text cites D-777, not on main at abc123/m.test(pw), 'a decision GitHub text cites but no master holds is a loud WARNING line, since the full masters lack it too');
  assert(!brain.pack(ctx, 'row', 'S02').includes('WARNING'), 'a pack\'s warning doesn\'t leak into the next pack');
  const brokenRow = fixture({ plan: PLAN.replace('| S02 | **Thing.** Per D-101', '| S02 | **Thing.** Per D-150') });
  throwsBrain(() => brain.pack(brokenRow, 'row', 'S02'), /row S02 cites D-150, not found in the masters/, 'a master citing a missing decision fails the pack loudly');
  throwsBrain(() => brain.pack(ctx, 'pr', '42', { gh: () => { throw new brain.BrainError('gh api down'); } }), /gh api down/, 'a GitHub failure fails loudly');
}
{
  const broken = fixture({ plan: PLAN.replace('| S02 | **Thing.** Per D-101', '| S02 | **Thing.** Per D-150') });
  assert(brain.check(broken).some((p) => /S02\) cites D-150/.test(p)), 'check fails when an active row cites a missing decision');
  const brokenStep = fixture({ plan: PLAN.replace('checklist step 7', 'checklist step 70') });
  assert(brain.check(brokenStep).some((p) => /cites checklist step 70/.test(p)), 'check fails when an active row cites a missing step');
  const noNow = fixture({ status: '# Mako status\n\n## Log\n\nOld.\n' });
  assert(brain.check(noNow).some((p) => /no "## Now"/.test(p)), 'check fails when STATUS.md has no "## Now"');
  throwsBrain(() => brain.brief(noNow), /no "## Now"/, 'the brief refuses without "## Now"');
  const bigNow = fixture({ status: `# Mako status\n\n## Now\n\n${'x'.repeat(brain.NOW_MAX_CHARS + 1)}\n\n## Log\n` });
  assert(brain.check(bigNow).some((p) => /over 12000/.test(p)), 'check fails when "## Now" is over 3K tokens');
  const lateNow = fixture({ status: '# Mako status\n\n## Log\n\nOld.\n\n## Now\n\nShort.\n' });
  assert(brain.check(lateNow).some((p) => /not its first/.test(p)), 'check fails when "## Now" is not first');
  throwsBrain(() => fixture({ plan: PLAN.replace('| S02 | **Thing.**', '| S2 | **Thing.**') }), /PLAN-1\.1\.md: plan sync: bad session id/, 'a malformed plan table fails through plan-sync\'s parser');
  throwsBrain(() => fixture({ checklist: '# Blue\'s checklist\n\nNothing.\n' }), /no numbered steps/, 'a checklist with no steps fails');
  throwsBrain(() => fixture({ decisions: '# Decisions\n\nNone.\n' }), /no "## " entries/, 'a decisions log with no entries fails');
  throwsBrain(() => fixture({ status: '' }), /STATUS\.md is empty/, 'an empty master fails');
}
{
  assert(JSON.stringify(brain.citedSteps('How work flows step 5; checklist step 7; steps 54, 56 and 80')) === '[7,54,56,80]', 'a bare low step number is not taken as a checklist step; listed ones are');
  assert(JSON.stringify(brain.citedDecisions('D-124 to D-127 and D-090')) === '[90,124,125,126,127]', 'decision ranges expand');
  // The CLI: a failure exits non-zero and tells the reader to read the full masters.
  const out = []; const err = [];
  const io = { out: { write: (s) => out.push(s) }, err: { write: (s) => err.push(s) } };
  const code = brain.main(['pack', 'row'], io);
  assert(code === 1 && /FAILED: usage/.test(err.join('')) && /Read the full masters/.test(err.join('')), 'the CLI refuses a bad call and names the fallback');
  const code2 = brain.main(['check', '--worktree'], io);
  assert(code2 === 0 && /every reference resolves/.test(out.join('')), 'the CLI check passes on the worktree');
}

process.stdout.write(`\nbrain: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
