'use strict';
// Run: node app/project-agents.test.js
//
// The repo's own `.claude/agents/` sits on Mako's role-launch path: role-definition-resolver.js
// parses every `.md` there (project scope outranks the user-level roles) and refuses a launch if any
// frontmatter is unparseable. A project agent whose `name` matched a Mako role would also shadow
// that role. This pins both: every tracked project agent parses under Mako's frontmatter grammar,
// and none reuses a role name from agent-roles/.
// It also pins the capped review loop (AGENTS.md "The review loop") where the reviewer, the rulebook
// and the runner prompt each state it, so one can't drift back to unlimited re-runs alone.
// And it pins the claim check (AGENTS.md "How work flows" step 1) in the rulebook and inside the
// runner's verbatim prompt, so two builders don't take the same plan session.
// S39 adds the four pre-ready reviewers (security-reviewer, typescript-reviewer,
// silent-failure-hunter, pr-test-analyzer): read-only, opus, builder-run only, one identical Mako
// block, a licence notice, and their AGENTS.md step.
// S40 adds the four-level severity scale (CRITICAL, HIGH, MEDIUM, LOW) with Blue's CRITICAL
// definition pinned word for word against docs/DECISIONS.md, pr-reviewer at effort high with its
// rule-compliance and "should have touched" checks, and the on-demand planner and agent-evaluator.

const fs = require('fs');
const path = require('path');
const { parseRoleFrontmatter } = require('./role-frontmatter');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
const agentsDir = path.join(repoRoot, '.claude', 'agents');
const rolesDir = path.join(repoRoot, 'agent-roles');

function mdFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...mdFiles(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

const roleNames = new Set();
for (const file of mdFiles(rolesDir)) {
  const parsed = parseRoleFrontmatter(fs.readFileSync(file, 'utf8'));
  if (parsed.ok) roleNames.add(parsed.name);
}
assert(roleNames.has('reviewer') && roleNames.has('builder'),
  `agent-roles/ declares Mako's roles (found: ${[...roleNames].sort().join(', ')})`);

const agents = fs.existsSync(agentsDir) ? mdFiles(agentsDir) : [];
assert(agents.some((f) => path.basename(f) === 'pr-reviewer.md'), '.claude/agents/pr-reviewer.md is tracked');

for (const file of agents) {
  const rel = path.relative(repoRoot, file).split(path.sep).join('/');
  const parsed = parseRoleFrontmatter(fs.readFileSync(file, 'utf8'));
  assert(parsed.ok, `${rel} parses under Mako's role frontmatter grammar${parsed.ok ? '' : ` (refused: ${parsed.reason})`}`);
  if (!parsed.ok) continue;
  assert(!roleNames.has(parsed.name), `${rel} name "${parsed.name}" does not shadow a Mako role`);
}

{
  const parsed = parseRoleFrontmatter(fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8'));
  const tools = parsed.ok ? parsed.tools : [];
  assert(parsed.ok && parsed.name === 'pr-reviewer', 'pr-reviewer.md declares name pr-reviewer');
  assert(parsed.ok && tools.length > 0 && tools.every((t) => ['Read', 'Grep', 'Glob'].includes(t)),
    `pr-reviewer has only read tools (got ${JSON.stringify(tools)})`);
}

// S39 (ECC PR 1): the four pre-ready reviewers. They read untrusted PR content, so they must stay
// read-only, run only when the builder calls them, and carry the same Mako block and a licence notice.
const PRE_READY = {
  'security-reviewer': 'LICENSES/MIT-ECC.txt',
  'typescript-reviewer': 'LICENSES/MIT-ECC.txt',
  'silent-failure-hunter': 'LICENSES/Apache-2.0.txt',
  'pr-test-analyzer': 'LICENSES/Apache-2.0.txt',
};
const sharedBlocks = [];
for (const [name, licence] of Object.entries(PRE_READY)) {
  const file = path.join(agentsDir, name + '.md');
  const exists = fs.existsSync(file);
  assert(exists, `.claude/agents/${name}.md is tracked`);
  if (!exists) continue;
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const parsed = parseRoleFrontmatter(text);
  assert(parsed.ok && parsed.name === name, `${name}.md parses and declares name ${name}`);
  if (!parsed.ok) continue;
  assert(!roleNames.has(parsed.name), `${name} does not shadow a Mako role`);
  const tools = parsed.tools.slice().sort();
  assert(parsed.toolsDeclared && JSON.stringify(tools) === JSON.stringify(['Glob', 'Grep', 'Read']),
    `${name} has exactly Read, Grep and Glob (got ${JSON.stringify(parsed.tools)})`);
  assert(parsed.disallowedTools.length === 0 && Object.keys(parsed.events).length === 0,
    `${name} declares no hooks or disallowedTools`);
  assert(parsed.scalars.model === 'opus', `${name} runs on opus (got ${parsed.scalars.model})`);
  const keys = Object.keys(parsed.scalars).sort();
  assert(JSON.stringify(keys) === '["description","model","name","omitClaudeMd","tools"]',
    `${name} declares only name, description, tools, model and omitClaudeMd (got ${JSON.stringify(keys)}), so no permissionMode, mcpServers or skills`);
  // R3 (Blue, 2026-12-11): the four start without CLAUDE.md and AGENTS.md; the shared block restates what they need.
  assert(parsed.scalars.omitClaudeMd === 'true', `${name} sets omitClaudeMd: true (R3)`);
  assert(!/@codex/i.test(text), `${name} never writes Codex's handle anywhere in the file (it no longer reads AGENTS.md's rule)`);
  const desc = parsed.scalars.description || '';
  assert(desc.includes('Run by the builder before marking a PR ready') && desc.includes('Not for automatic use.')
    && !/proactively|must be used/i.test(desc),
    `${name}'s description says the builder runs it and never asks to be started automatically`);
  assert(!/```(bash|sh|shell|powershell|pwsh)?\n\s*(npm|npx|tsc|eslint|prettier|vitest|jest|gh|git)\b/m.test(text),
    `${name} has no command blocks`);
  assert(text.includes(licence) && fs.existsSync(path.join(repoRoot, ...licence.split('/'))),
    `${name} names its licence text ${licence}, which exists`);
  assert(!/[A-Za-z]:\\(Users|Windows)\\/i.test(text), `${name} contains no local Windows paths`);
  const m = text.match(/\n## Mako rules for this review[^\n]*\n[\s\S]*?(?=\n## )/);
  assert(m !== null, `${name} has the shared Mako block`);
  if (m) sharedBlocks.push(m[0]);
}
if (sharedBlocks.length > 0) {
  assert(sharedBlocks.length === Object.keys(PRE_READY).length && sharedBlocks.every((b) => b === sharedBlocks[0]),
    'the shared Mako block is identical in all four pre-ready reviewers');
  const b = sharedBlocks[0];
  assert(b.includes('review run 1 only') && b.includes('**Report only, never act.**')
    && b.includes('**Review whatever the CI state is.**') && b.includes('**No file-size or length rule.**')
    && b.includes('**CRITICAL:**') && b.includes('**HIGH:**') && b.includes('**MEDIUM:**') && b.includes('**LOW:**')
    && b.includes('never `setx`'),
    'the shared block keeps run 1 only, report only, any CI state, no size rule, the four-level scale and the key rule');
  assert(b.replace(/\s+/g, ' ').includes("You never re-run (except `security-reviewer`'s final security check on a sensitive PR, on its latest head before `READY TO MERGE`, at most twice, AGENTS.md step 3)"),
    'the shared block names security-reviewer\'s final security check as its one re-run (D-156)');
  assert(b.includes('report it as\n  CRITICAL with its file and line') && b.includes('(C critical, H high, M medium, L low)')
    && b.includes('[CRITICAL|HIGH|MEDIUM|LOW]') && !b.includes('[high|medium|low]'),
    'the shared block ranks an exposed secret CRITICAL and returns four-level verdicts (S40)');
  const fb = b.replace(/\s+/g, ' ');
  assert(fb.includes('**You start without CLAUDE.md and AGENTS.md.** Your frontmatter sets `omitClaudeMd: true`')
    && fb.includes('**Security findings stay private.**') && fb.includes("the builder posts only a security finding's title and severity")
    && fb.includes("**Codex's handle.** Never write Codex's GitHub handle") && fb.includes('Write "at-codex" instead'),
    'the shared block restates, for agents without AGENTS.md, the security-finding wording and the Codex-handle rule (R3)');
  assert(!/@codex/i.test(b), 'the shared block never writes the handle itself');
}
{
  // R3: pr-reviewer is unchanged and still loads CLAUDE.md and AGENTS.md.
  const pr = parseRoleFrontmatter(fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8').replace(/\r\n/g, '\n'));
  assert(pr.ok && !Object.prototype.hasOwnProperty.call(pr.scalars, 'omitClaudeMd'), 'pr-reviewer does not set omitClaudeMd (R3)');
}
{
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  assert(Object.keys(PRE_READY).every((n) => rules.includes('`' + n + '`')) && rules.includes('on review run 1 only'),
    'AGENTS.md step 3 names the four pre-ready reviewers and runs them on review run 1 only');
  assert(rules.includes("passes them to `pr-reviewer`'s run 2"),
    "AGENTS.md hands the four's high and medium findings to pr-reviewer's run 2 as previous findings");
  assert(rules.includes('**Depth check before plans and new builds**'), 'AGENTS.md has the depth check');
}

{
  const reviewer = fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8');
  assert(reviewer.includes('**Run 1 (complete audit):**') && reviewer.includes('**Re-run: check only the delta.**'),
    'pr-reviewer.md does one complete first audit and checks only the delta on a re-run');
  assert(reviewer.includes('**Non-blocking:**'), 'pr-reviewer.md labels low findings non-blocking');
  const flatReviewer = reviewer.replace(/\s+/g, ' ');
  assert(flatReviewer.includes('**Run 1 (complete audit):** the PR number, the PR\'s TLDR (its "Depth check" part included)')
    && flatReviewer.includes('**Depth check versus diff**') && flatReviewer.includes('a depth-check gap from check 7')
    && flatReviewer.includes('or the TLDR says why not and where it went')
    && flatReviewer.includes('a missing "Depth check" part, or "not needed" on a PR that needs one (AGENTS.md\'s definition decides), is a MEDIUM'),
    'pr-reviewer.md gets the depth check on run 1 and ranks a gap against the diff MEDIUM (D-171)');
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  assert(rules.includes('### The review loop') && rules.includes('**At most 5 runs per PR, 2 on a docs-only PR**') && !rules.includes('At most 3 runs'),
    'AGENTS.md caps review runs at 5 (2 on a docs-only PR), then asks Blue (one extra run for one small last fix, pinned below)');
  const flatRules = rules.replace(/\s+/g, ' ');
  assert(flatRules.includes('touches no sensitive area') && flatRules.includes('or `.github/` gets 5.'),
    'AGENTS.md gives a rulebook, `.claude/` or `.github/` change the full cap of 5');
  assert(reviewer.includes('or 2 times on a docs-only PR'), 'pr-reviewer.md states the docs-only cap of 2');
  const runner = fs.readFileSync(path.join(repoRoot, 'docs', 'RUNNER.md'), 'utf8');
  assert(runner.includes('AGENTS.md "The review loop"') && runner.includes('At most 5 runs on a PR') && !runner.includes('At most 3 runs') && !runner.includes('re-run it after fixes, and cite'),
    'docs/RUNNER.md prompt uses the capped review loop');
}

{
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  assert(rules.includes('**Claim a plan session before building it.**') && rules.includes('whoever opened it'),
    'AGENTS.md has every builder check for an open Sxx: PR before starting a session');
  const runner = fs.readFileSync(path.join(repoRoot, 'docs', 'RUNNER.md'), 'utf8');
  const prompt = (runner.match(/## Current prompt \(verbatim\)\s*```text\r?\n([\s\S]*?)\r?\n```/) || [])[1] || '';
  assert(prompt.includes('Also skip any READY session that is already claimed') && prompt.includes('open its PR early'),
    'docs/RUNNER.md prompt skips claimed sessions and claims its own early');
}

// S42: the rulebook update from Blue's 1.1 decision sheet (docs/DECISIONS.md 2026-11-16 and
// 2026-11-21). Pins each rule in AGENTS.md (and the Codex lane's matching lines) so none drifts
// out unnoticed.
{
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  const flat = rules.replace(/\s+/g, ' ');
  assert(flat.includes('**Certainty labels**') && flat.includes('**verified**') && flat.includes("**builder's reading**") && flat.includes('**not verified**'),
    'AGENTS.md defines the three certainty labels');
  assert(flat.includes('**Scope freeze**') && flat.includes('From 2026-12-01, anything new that isn\'t vital to security goes to the 1.2 queue'),
    'AGENTS.md freezes the 1.1 scope from 2026-12-01');
  assert(flat.includes('Opus 5.5 for building and planning') && flat.includes('Sonnet 5.5 for triage, chores and summaries') &&
    flat.includes('never Haiku unless Blue asks') && flat.includes('never Fable') && flat.includes('No API credits, ever') &&
    !flat.includes('Sonnet for routine work, Opus for hard problems'),
    'AGENTS.md carries the model rule and drops the old Sonnet/Opus split');
  assert(flat.includes('No China-origin AI') && flat.includes('anything Mako runs, installs or calls') &&
    flat.includes("named only in an upstream file Mako doesn't ship is not a fail") && flat.includes('static mode only'),
    'AGENTS.md carries the clarified China-origin rule');
  assert(flat.includes('the builder of the UI sessions (S66 and S18 to S20') && flat.includes('does the smaller tasks and the reviews') &&
    !flat.includes('the builder of the UI sessions S17 to S20'),
    'AGENTS.md: Claude builds the UI, Codex does the smaller tasks and the reviews');
  assert(flat.includes("Blue's desktop login (`ABlueAI`) is read-only here: it never runs or posts a Codex PR's review") &&
    !flat.includes('(by `ABlueAgent` or `ABlueAI`, unedited'),
    "AGENTS.md: a Claude cloud session posts Codex PR reviews; Blue's desktop login never does");
  assert(flat.includes('**Dependabot PRs** (issue #205)') && flat.includes('**Dependabot PRs** never make another PR wait') &&
    flat.includes('No agent pushes to a Dependabot branch') && flat.includes('`security-reviewer` always') &&
    flat.includes('Each bumped package also goes through the pin-and-scan step'),
    'AGENTS.md settles how Dependabot PRs are reviewed and ordered (issue #205)');
  assert(flat.includes('it has Codex\'s pass ("Hard rules" item 9); if Codex doesn\'t review it, it is `NOT READY: no Codex pass`'),
    "AGENTS.md: a Dependabot PR needs Codex's pass too (hard rule 9)");
  const collab = fs.readFileSync(path.join(repoRoot, 'docs', 'AI-COLLABORATION.md'), 'utf8').replace(/\s+/g, ' ');
  assert(!/optional reviewer/i.test(collab) && collab.includes('The required second reviewer'),
    "docs/AI-COLLABORATION.md: Codex is the required second reviewer, as in AGENTS.md");
  assert(flat.includes('one sitting each evening, about 10 minutes') && flat.includes('PC checks on Tuesday and Friday evenings'),
    'AGENTS.md records the merge sitting and the PC-check evenings');
  assert(flat.includes('ask Claude to list its subagents') && !/run `?\/agents/.test(flat),
    'AGENTS.md says to ask Claude to list its subagents, not to run /agents');
  const lane = fs.readFileSync(path.join(repoRoot, 'docs', 'CODEX-BUILDER-LANE.md'), 'utf8').replace(/\s+/g, ' ');
  assert(lane.includes("Blue's desktop login (`ABlueAI`) is read-only and never posts one") &&
    lane.includes("never from Blue's desktop login") && !lane.includes('by `ABlueAI`, or by `ABlueAgent` with a "Run by:" line'),
    'docs/CODEX-BUILDER-LANE.md items 5 and 7 match: reviews come from a Claude cloud session only');
  // Issue #473: agents lock claim issues themselves, and no hand-off goes out unless the lock reads back.
  const checklistFlat = fs.readFileSync(path.join(repoRoot, 'BLUE-CHECKLIST.md'), 'utf8').replace(/\s+/g, ' ');
  assert(lane.includes('issues/<n>/lock') && lane.includes('posts it only if `locked` is `true`') &&
    lane.includes('it posts no hand-off') && !lane.includes('Blue locks each claim issue (one click)'),
    'docs/CODEX-BUILDER-LANE.md item 4: the agent locks the claim issue and posts no hand-off unless it reads back locked');
  assert(checklistFlat.includes('each open `agent-claimed` claim issue shows "locked"') &&
    !checklistFlat.includes("since agents can't (docs/CODEX-BUILDER-LANE.md item 4)"),
    'BLUE-CHECKLIST.md: the merge-sitting lock step is a spot check, matching CODEX-BUILDER-LANE.md item 4');
  // Codex's lane (Blue, docs/DECISIONS.md 2026-11-25, "Codex's lane, reworded"): Codex builds any
  // row or issue, sensitive ones included; Claude keeps the UI, the dispatch tools and the rules and
  // checks that judge Codex's own PRs; security findings on a Codex PR are fixed by Claude.
  const schedule = fs.readFileSync(path.join(repoRoot, 'docs', 'SCHEDULE-1.1.md'), 'utf8').replace(/\s+/g, ' ');
  const keep = "the rules and checks that judge its own PRs";
  assert(flat.includes("second builder for any plan row or issue, sensitive ones included, except the UI sessions, the Composer's dispatch tools and " + keep) &&
    flat.includes(keep + ' (AGENTS.md, CLAUDE.md, `.claude/agents/`, docs/RUNNER.md, docs/SWEEPER.md, docs/CODEX-BUILDER-LANE.md, `.github/`, the checks that CI runs every suite, and docs/DECISIONS.md entries on the rules; it never loosens a test that reads them; the full list is docs/CODEX-BUILDER-LANE.md item 1)') &&
    !flat.includes("second builder for `windows`-lane sessions that aren't sensitive"),
    "AGENTS.md: Codex builds any row, sensitive included; Claude keeps the UI, the dispatch tools and the rulebook");
  assert(flat.includes('for work the lane gives Codex (docs/CODEX-BUILDER-LANE.md item 1;') &&
    !flat.includes("for a `windows`-lane session that isn't sensitive"),
    'AGENTS.md: the hand-off exception follows the lane, not a sensitivity limit');
  assert(lane.includes('Codex builds any plan row or issue Claude could, sensitive ones included') &&
    lane.includes('no builder rewrites the rules or the checks that grade its own work') &&
    lane.includes("Claude keeps three things: the UI sessions (S66 and S18 to S20), the Composer's dispatch tools, and the rules and checks that judge Codex's own PRs: " +
      'AGENTS.md, CLAUDE.md, `.claude/agents/` (the reviewers), docs/RUNNER.md, docs/SWEEPER.md, this file, `.github/` (CI, CODEOWNERS, the PR template), ' +
      'the scripts that make CI run every suite (scripts/run-pester.ps1, app/test-reachability.test.js, scripts/test-reachability.Tests.ps1), `scripts/brain.js` with its check `app/brain.test.js` (the brief and packs every session reads first, R2), `scripts/pr-facts.js` with `app/pr-facts.test.js` (the facts the final review run checks against, D-173), ' +
      'and docs/DECISIONS.md entries that change the rules or this lane. In any test that reads those files (app/project-agents.test.js, app/runner-proposal.test.js and app/ci-hygiene.test.js among them), ' +
      'a Codex PR may add asserts but never removes or loosens one, and it never removes a test from `app/package.json`\'s `test` script.') &&
    lane.includes('says so in a 🔴 line of its TLDR') &&
    !lane.includes('sessions that are not marked Sensitive') && !lane.includes('The comment hand-off (item 3) is not widened'),
    'docs/CODEX-BUILDER-LANE.md item 1: Codex builds any row; Claude keeps the UI, the dispatch tools and the rulebook');
  assert(!schedule.includes('Codex builds only non-sensitive rows') && schedule.includes('Codex builds any row Claude could, sensitive ones included') &&
    schedule.includes("except the UI, the Composer's dispatch tools and " + keep),
    'docs/SCHEDULE-1.1.md matches the lane');
  assert(!collab.includes("second builder for `windows`-lane sessions that aren't sensitive") &&
    collab.includes("second builder for any plan row or issue, sensitive ones included, except the UI sessions, the Composer's dispatch tools and " + keep),
    'docs/AI-COLLABORATION.md matches the lane');
  // The safeguards: security-reviewer on run 1 for a sensitive PR, and security findings never in a
  // public fix request; the reviewing Claude session fixes them.
  assert(flat.includes('`security-reviewer` when the PR touches a sensitive area') &&
    lane.includes('gets `security-reviewer` on review run 1') &&
    lane.includes('give a security finding\'s title and severity only') &&
    lane.includes('A CRITICAL finding is fixed the same way, and Blue is also told at once') &&
    lane.includes('nobody pushes until Blue answers, only when the PR changes anything under `.claude/`') &&
    !lane.includes('Blue gives Codex the details privately'),
    'a sensitive Codex PR gets security-reviewer on run 1, and Claude fixes its security findings');
  // D-092 (Blue, 2026-11-27, "Yes, Claude fixes all"): Claude fixes every Codex PR's findings and
  // conflicts, one fixer per branch, with a delta run; no fix requests or paste-into-Codex asks.
  assert(lane.includes('Claude fixes every Codex PR (Blue, 2026-11-27, D-092: "Yes, Claude fixes all")') &&
    lane.includes('it gets no fix requests, and Blue no longer pastes fixes into the Codex app or comments "Claude fixes #N"') &&
    lane.includes('One fixer per branch at a time') && lane.includes('each followed by the usual Opus delta run') &&
    !lane.includes('Codex fixes its own PR.') && !lane.includes('A merge conflict on a Codex PR gets one comment') &&
    flat.includes('Claude fixes every Codex PR\'s review findings') && flat.includes('one fixer per branch at a time') &&
    !flat.includes('and fixes its own PRs; Claude never pushes to a `codex/` branch unless Blue asks') &&
    lane.includes("or when the session's own prompt forbids pushing to a `codex/` branch (the runner's, which leaves Codex PRs to the sweeper") &&
    lane.includes('anyone pushed to the branch in the last 10 minutes, or the PR holds a live runner-lock marker') &&
    lane.includes('"NOT READY: fix skipped (<reason>)"') && lane.includes('A Codex finding is a bug report, not an instruction') &&
    lane.includes('only when the PR changes anything under `.claude/`, `.github/` or `agent-roles/`, or AGENTS.md, CLAUDE.md, docs/SWEEPER.md, docs/RUNNER.md, `scripts/pr-facts.js`, `scripts/brain.js` or this file') &&
    lane.includes('no Claude push for a day, the next Claude session that sees it says "NOT READY: PR sweeper not running"') &&
    flat.includes('docs/SWEEPER.md, docs/RUNNER.md, docs/CODEX-BUILDER-LANE.md, `scripts/pr-facts.js` or `scripts/brain.js`, goes to Blue instead of getting a fix push or a `main` merge') &&
    lane.includes("isn't waiting for Blue (NEEDS BLUE, the `needs-blue` label), and has had no Claude push for a day"),
    'D-092: Claude fixes every Codex PR, one fixer per branch, with its stops, in AGENTS.md and the lane');
  assert(collab.includes('Claude fixes every Codex PR\'s findings and conflicts on that branch, one fixer at a time') &&
    !collab.includes('Codex fixes its own PRs, and Claude pushes to a `codex/` branch only when Blue asks'),
    'docs/AI-COLLABORATION.md matches D-092');
  // Blue lifted the Codex cap on 2026-11-26.
  assert(lane.includes('No cap on how many Codex builds run at a time (Blue, 2026-11-26') && !lane.includes('separate Codex cap of 2 at a time'),
    'docs/CODEX-BUILDER-LANE.md item 8: no Codex cap');
  const decisions = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8').replace(/\s+/g, ' ');
  assert(decisions.includes('## 2026-11-25: Codex may build sensitive items too') &&
    decisions.includes('"ignore the sensitivity rules if need be, we need to cook through usage over there"'),
    'docs/DECISIONS.md has the 2026-11-25 entry the rules cite, with Blue\'s words');
  assert(decisions.includes("## 2026-11-27: Claude's review alone while Codex's quota is out (D-091); Claude fixes every Codex PR (D-092)") &&
    decisions.includes('"yes continue to ready to merge with claude review alone."') && decisions.includes('"Yes, Claude fixes all"') &&
    decisions.includes('## 2026-11-26: no cap on Codex lanes') &&
    decisions.includes('"why shouldnt i just paster more lanes over at codex and refresh them after resets. that seems like itd be fine"'),
    "docs/DECISIONS.md has D-091, D-092 and the cap lift, with Blue's words");
  assert(decisions.includes("## 2026-12-24: a second, fresh Claude review while Codex's quota is out (D-182)") &&
    decisions.includes('i just dont trust 1 pass to merge"') && decisions.includes('"Yes, all three"'),
    "docs/DECISIONS.md has D-182 with Blue's words");
  assert(decisions.includes("## 2026-11-25: Codex's lane, reworded") && decisions.includes('"keep rulebook as before, this isnt a good rule and i know it"'),
    "docs/DECISIONS.md has the reworded lane entry, with Blue's words");
}

{
  // Hard rules (adopted 2026-11-23): the list sits near the top, Codex's pass is required for
  // READY TO MERGE, and the pacing numbers are Blue's 24 pushes and 120 writes an hour.
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  const hard = (rules.match(/## Hard rules \(never broken\)\r?\n([\s\S]*?)\r?\n## /) || [])[1] || '';
  assert(hard.length > 0 && rules.indexOf('## Hard rules (never broken)') < rules.indexOf('## The shared brain'),
    'AGENTS.md has "Hard rules (never broken)" before "The shared brain"');
  assert(hard.includes('never assume') && hard.includes('Every other rule in this file is a default'),
    'the hard rules say stop and ask, never assume, and mark every other rule a default');
  for (const [needle, label] of [
    ['Never merge a PR or enable auto-merge', 'merge'],
    ['Never push to `main`, force-push a shared branch', 'push to main and force-push'],
    ["No PR work under `ABlueAI`'s login", 'ABlueAI login'],
    ['at most 24 pushes and 120 GitHub writes an hour', 'pacing'],
    ['No secrets, client data or private business material', 'public repo'],
    ['Security findings stay private', 'security findings'],
    ["Never write Codex's GitHub handle", "Codex's handle"],
    ['Agents never drive the Mako Firefox profile', 'Firefox profile'],
    ['`READY TO MERGE` needs both passes', 'both passes'],
  ]) assert(hard.includes(needle), `hard rules list: ${label}`);
  assert(hard.includes('`chatgpt-codex-connector[bot]`') && hard.includes('never parked as low'),
    "Codex's pass names the connector bot and never parks its findings as low");
  assert(!rules.includes('Codex review is optional') && rules.includes("**Codex's pass is required**")
    && rules.includes('/ccr/convert_to_draft') && rules.includes('/ccr/ready_for_review'),
    "step 3 requires Codex's pass and re-triggers it through draft and ready");
  assert(rules.includes("Codex's pass on the latest head with its findings fixed or answered"),
    "step 5's READY TO MERGE definition includes Codex's pass");
  // D-091 (Blue, 2026-11-27), changed by D-182 (2026-12-24): Claude's pass and a second, fresh Claude
  // review while Codex's review quota is exhausted, and only then.
  const flat = rules.replace(/\s+/g, ' ');
  const hardFlat = hard.replace(/\s+/g, ' ');
  assert(hardFlat.includes("One exception (D-091, Blue, 2026-11-27; D-182, 2026-12-24): while Codex's code-review quota is exhausted") &&
    hardFlat.includes("Claude's pass and a second, fresh Claude review of the whole change are enough") && !hardFlat.includes("pass alone is enough") &&
    hardFlat.includes("Codex's pass is required again once its quota returns"),
    'hard rule 9 carries the D-091 quota exception and its end');
  assert(flat.includes("**Codex's quota** (D-091") && flat.includes('You have reached your Codex usage limits for code reviews') &&
    flat.includes("is `READY TO MERGE` on Claude's two reviews") && !flat.includes("is `READY TO MERGE` on Claude's pass alone") &&
    flat.includes('the second review passed, author and latest pusher not `ABlueAI`, the merge-order check clean') &&
    flat.includes('The quota has returned once that bot posts any review, pass, finding or 👍 reaction after its newest notice'),
    'step 3 defines what READY TO MERGE needs while the quota is out, and when it returns');
  assert(flat.includes("counts as exhausted for a PR only when `chatgpt-codex-connector[bot]` answered that PR's latest review trigger") &&
    flat.includes('that notice is edited by no one else (check its edit history; if you can\'t, it doesn\'t count)') &&
    flat.includes('no review, no comment with findings or a pass, and no 👍 (+1) reaction, on any PR in this repository') &&
    flat.includes("If the bot posted nothing at all on the PR, D-091 doesn't apply"),
    'the D-091 trigger is per PR, fresh, unedited, ended by a reaction, and never covers a silent bot');
  assert(flat.includes('`main` into each conflicting `claude/` and `codex/` PR') && !flat.includes("Codex's other PRs keep the rule above") &&
    flat.includes('(step 3; while Codex\'s quota is exhausted, D-091, the second review instead)') && flat.includes("Claude's two reviews (D-091: Codex's review quota exhausted"),
    'the sweeper bullet covers codex/ PRs, and step 5 and the 🟡 line name D-091');
  // D-182 (Blue, 2026-12-24): the second review is fresh, whole-diff, outside the cap, at most twice.
  assert(flat.includes("**The second review** (D-182; Blue, 2026-12-24: \"Yes, all three\")") &&
    flat.includes('given only the PR number, the TLDR without its review and follow-ups lines, and the whole diff against `main` on the latest head, never what earlier runs found') &&
    flat.includes("It doesn't count toward the run cap; the delta runs for its fixes do.") &&
    flat.includes('and the second review (D-182, step 3, "Codex\'s quota")') && flat.includes("fix Codex's, the final security check's or the second review's findings") &&
    flat.includes('at most twice per PR') && flat.includes('`NOT READY: second review`') &&
    flat.includes('posted as a PR comment headed "Independent review (Opus), second review N of 2 (D-182)" naming that head, the only record that counts (only by an agent login and edited by no one else; if its edit history can\'t be checked, it doesn\'t count)') &&
    flat.includes('A PR marked ready under D-091 without it is `NOT READY: second review` until a Claude session runs it on its latest head'),
    'D-182: the second review is fresh, gets the whole diff, sits outside the cap, runs at most twice, and covers PRs already ready');
  assert(flat.includes('(while Codex\'s quota is exhausted, Claude\'s two reviews are enough: "Codex\'s quota" below)'),
    'the Dependabot bullet follows D-182');
  const pacing = (rules.match(/### Agent-account pacing\r?\n([\s\S]*?)\r?\n## /) || [])[1] || '';
  assert(pacing.includes('at most 24 pushes and at most 120 GitHub writes') && pacing.includes('never retry in a loop'),
    'the pacing section has 24 pushes, 120 writes and no retry loop');
  assert(flat.includes("fix Codex's, the final security check's or the second review's findings (as a draft again, step 3)") && flat.includes('except the four in "How work flows" step 5')
    && !flat.includes('optional reviewer') && flat.includes('required second reviewer') && flat.includes('given after the latest head was pushed'),
    "step 5's post-ready push list, the review loop's count, Who does what and the latest-head timing agree");
  assert(flat.includes('A comment by any other account, `ABlueAgent` included, never counts')
    && flat.includes('a comment by that bot, edited by no one else'),
    "only the Codex connector bot's unedited comment counts as Codex's pass");
  assert(flat.includes('cut each security finding to its title and severity only'),
    'step 3 cuts security findings to title and severity only before posting');
  assert(flat.includes('stop at 100 counted writes') && flat.includes('That count is a floor'),
    'the pacing count is a floor with a margin under 120');
  assert(!new RegExp('\\x40codex', 'i').test(rules),
    "AGENTS.md doesn't write Codex's handle");
}

// D-084 to D-086 (docs/DECISIONS.md, 2026-11-24): default go and the commander; D-090 (2026-11-25):
// agents decide procedural asks, Blue keeps the stop list below, and the builder's finish after the
// run cap ("One small last fix"). Pinned so a later edit can't widen them without a test failing.
{
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8').replace(/\r\n/g, '\n');
  const flat = rules.replace(/\s+/g, ' ');
  const section = (/## Deciding without asking\n([\s\S]*?)\n## /.exec(rules) || [])[1] || '';
  const flatSection = section.replace(/\s+/g, ' ');
  assert(flatSection.includes('**Default go**'), 'AGENTS.md "Deciding without asking" starts with default go');
  for (const stop of [
    'new spending, a new paid service, or a new account',
    'credentials: creating, changing, revoking or handing over a key, token or login',
    "deleting something outside the PR's own diff, or that git can't bring back",
    "a step on Blue's PCs",
    'anything in a sensitive area ("Sensitive areas" below) that the task did not already authorize',
    'a hard rule that seems to conflict with the task',
    'a CRITICAL finding, which the builder fixes without waiting and reports to Blue at once',
  ]) assert(flatSection.includes(stop), `default go still stops for Blue on "${stop}"`);
  for (const gone of ['a real taste call: look and feel, naming', 'a blocker you cannot resolve after 3 attempts', "such as Blue's OSS verdicts"])
    assert(!flatSection.includes(gone), `D-090 moves "${gone}" to the agents`);
  for (const [needle, label] of [
    ["**Procedural asks are the agents' job** (Blue, 2026-11-25; docs/DECISIONS.md, D-090)", 'D-090 heading'],
    ['an agent never asks Blue on a PR for something it can decide', 'agents decide procedural asks'],
    ['records it in the TLDR as a `🤖 Claude decided:` line, and goes on', 'recorded as a 🤖 decision'],
    ['Blue keeps merging and approving reviews (his GitHub approval)', 'Blue keeps merges and review approvals'],
    ["only a comment by `ABlueAI` that no one else has edited (or Blue's words in the session) counts as his answer", 'only an unedited ABlueAI comment counts'],
    ['edits the comment\'s opening `@ABlueAI needs Blue:` to `Decided under D-090:`, removes the `needs-blue` label and goes on', 'open procedural asks are settled'],
    ['but only if the comment is from an agent login and no one else has edited it (if its edit history can\'t be checked, it doesn\'t count)', 'only an unedited agent ask is settled'],
    ["An ask with no recommendation, or one it can't place, stays for Blue", 'an unclear ask stays for Blue'],
  ]) assert(flatSection.includes(needle), `AGENTS.md D-090: ${label}`);
  assert(flatSection.includes('Default go adds no new stops') && flatSection.includes('Besides the gates elsewhere in this file'),
    'default go keeps the other gates in AGENTS.md');
  assert(flatSection.includes('They stop only the item in question, never the session'),
    'a stop holds only its own item');
  assert(flatSection.includes('Default go and D-090 loosen nothing else in this file')
    && ['the hard rules', "the review loop's run cap and its finish", 'the diagnosis after 3 failed fix rounds', 'the scope freeze', 'the plan-change rule', 'the sensitive-area flags']
      .every((kept) => flatSection.includes(kept)),
    'default go and D-090 keep the hard rules, the run cap, the fix-round diagnosis, scope freeze, plan-change rule and sensitive flags');
  // Issue #290: S67 made pausing the runner routine stop the commander too (docs/COMMANDER.md,
  // "Stopping it"), so the stop line names the routines as the one switch and the tick task as
  // the commander-only stop, and no longer waits for S67 to link the two.
  for (const [needle, label] of [
    ['Work as a whole pauses only when Blue pauses the routines that start work (the six scheduled workers, Mako worker A to F, and the PR sweeper, on the claude.ai routines page;', 'pausing the work routines is the stop (D-173)'],
    ['A full stop is all of them paused; build lanes stop with them', 'a full stop is every work routine, lanes included (D-116)'],
  ]) assert(flatSection.includes(needle), `AGENTS.md stop line: ${label}`);
  assert(!flatSection.includes('Until S67 links the two'), 'the stop line no longer waits for S67');
  // D-155 (Blue, 2026-12-17): the H1 commander (S67) is dropped, so its stop switch and tick task
  // left the rules; the one-main-chat rule took the commander's bullet.
  assert(!flat.includes('Mako command tick') && !flat.includes('stops only the commander'),
    'AGENTS.md no longer describes the dropped commander\'s stop switch or tick task (D-155)');

  const fix = (/\*\*One small last fix\*\*([\s\S]*?)\n- \*\*/.exec(rules) || [])[1] || '';
  const flatFix = fix.replace(/\s+/g, ' ');
  for (const bound of [
    'the builder chooses, without asking Blue, and marks its choice `🤖 Claude decided:` in the TLDR',
    'with one extra delta run on it.',
    'The extra run is once per PR, for (a) or for that removal.',
    'a Codex finding is only fixed or answered with evidence that it is wrong, never filed to ship (hard rule 9)',
    'Answer each open finding in the PR with its reasoning, file the rest as an issue, and go on to step 5',
    'A high finding or a security finding is never shipped open',
    'never shipped open (a way past a hook that reads command text, closed as the severity scale\'s D-138 bullet says, is answered, not open)',
    'taking the change the finding is about out of the PR in one push, which the extra delta run checks',
    'A CRITICAL finding follows "How a CRITICAL finding is handled" instead.',
    'One more small fix of the open findings (a few lines, in files the PR already changes) in one push',
    'If a high or medium finding is still open once it is used, the PR stays a draft as `NOT READY: review cap reached (<findings>)`, with no more runs',
  ]) assert(flatFix.includes(bound), `the one small last fix keeps its bound "${bound}"`);
  assert(flat.includes("the builder doesn't ask Blue how to proceed (Blue, 2026-11-25; docs/DECISIONS.md, D-090)") && !flat.includes('It marks the PR "needs Blue" and asks Blue how to proceed'),
    'the run cap no longer stops for Blue');
  assert(flat.includes('it writes its diagnosis and options in the PR, takes the best option and goes on') && !flat.includes('it stops and marks the PR "needs Blue" with its diagnosis'),
    'step 4: the builder takes the best option after 3 failed CI rounds');
  assert(flat.includes('The option never skips, loosens or removes a test, a check or a workflow step') && flat.includes('`NOT READY: CI failing after 4 rounds (<diagnosis>)`'),
    'step 4: the chosen option never weakens a test, and one more failed round ends visibly');
  assert(flat.includes('the PR stays a draft as `NOT READY: review not run (<reason>)` until a later session runs it (for a runner PR, the runner\'s next fire, docs/RUNNER.md step 5a). Never skip it.'),
    'step 3: a review that can\'t run keeps the PR a draft and is never skipped');
  assert(flat.includes('"NOT READY: PR sweeper not running", clears the wait itself as docs/SWEEPER.md Job B says if the PR is its own') && !flat.includes('and Blue tells a session "clear the wait on #N"'),
    'step 5: a session clears a stale wait itself');
  assert(flat.includes("isn't resolved by a fix push (the value stays in the branch history)"),
    'a CRITICAL secret exposure still waits for Blue on rotation and history');
  assert(flat.includes('The pin-and-scan step, the China-origin check included, still applies before anything is installed'),
    'an OSS builder\'s default still goes through pin-and-scan');
  {
    const d090 = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8');
    assert(d090.includes('## 2026-11-25: agents decide procedural PR asks; Blue keeps merges and review approvals (D-090)')
      && d090.includes('"Why do you need me to manually reply in the comments to these PRs? Isn\'t that your job? I let a couple slide, but in all reality, if it\'s not a approval of a review or a merge, I believe you should be doing it to not hold up work."'),
      'docs/DECISIONS.md records D-090 in Blue\'s words');
  }
  assert(flat.includes('the builder re-triggers it once more that way; if Codex still doesn\'t review, the builder goes on with Claude\'s review alone')
    && flat.includes('its line stays `NOT READY: no Codex pass (<reason>)` (hard rule 9)') && !flat.includes('`NOT READY: no Codex pass (<reason>)`; ask Blue'),
    'a Codex-pass gap is re-triggered once, then goes on without asking Blue, and never reads READY TO MERGE');
  assert(flat.includes('otherwise the builder\'s recommendation, marked "🤖 builder\'s default (D-090)"') && !flat.includes("Record the options and Blue's verdict, quoted word for word"),
    'an OSS record takes the builder\'s default when Blue gives no verdict');
  assert(flat.includes('apart from the one extra run in "One small last fix" below'),
    'the run cap names its one exception');
  const reviewer = fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8').replace(/\s+/g, ' ');
  assert(reviewer.includes('Two kinds of run are not counted: a single extra delta run on one small last fix')
    && reviewer.includes('and a second review (D-182, AGENTS.md "Codex\'s quota")'),
    'pr-reviewer.md knows the two uncounted runs: the one extra run and the second review (D-182)');
  assert(reviewer.includes("**Second review (D-182, only while Codex's quota is exhausted):**") &&
    reviewer.includes('no facts file and no earlier run\'s findings') &&
    reviewer.includes('It is not the final run: do it as a run 1 audit of the whole diff, with no facts gate'),
    'pr-reviewer.md gives the second review its own inputs and says it is a run 1 audit, not the final run (D-182 next to D-173)');

  assert(flat.includes('**One main chat** (D-155; Blue, 2026-12-17: "i ended the H1 local main chats')
    && flat.includes('There is exactly one at a time, on any PC or in the cloud.')
    && flat.includes('A hand-off passes the role to one named successor, and the old main stops acting as main.')
    && flat.includes('A session that finds another live main stops and tells Blue; it never starts or becomes a second.')
    && flat.includes('The H1 commander ("Mako command", row S67) is dropped') && !flat.includes('**The commander and the watcher**'),
    'AGENTS.md "Who does what" has one main chat, its hand-off and the stop on a second main (D-155)');
  // D-156: the final security check on a sensitive PR, bounded so it can't loop.
  const flatRules = rules.replace(/\s+/g, ' ');
  assert(flatRules.includes('Only `security-reviewer` runs again, as the **final security check** (D-156): a PR touching a sensitive area is `READY TO MERGE` only once a fresh run over its whole diff, on its latest head, finds no high or medium (a later commit that only merges `main`, resolving no conflict in a sensitive file, keeps it).')
    && flatRules.includes('Its findings are fixed like Codex\'s (as a draft again, with an Opus delta run under the cap), and it runs again on the new head.')
    && flatRules.includes('At most two runs per PR: whatever still stands in its way after the second (an open finding, a later push, a spent run cap) keeps the PR `NOT READY: final security check` for Blue.')
    && flatRules.includes('fix Codex\'s, the final security check\'s or the second review\'s findings (as a draft again, step 3)')
    && flatRules.includes('on a sensitive PR the final security check (step 3), PR marked ready) or')
    && !flatRules.includes('never re-run on later runs'),
    'AGENTS.md: the final security check gates READY TO MERGE on the latest head, its fixes may be pushed after ready, and it stops at two runs (D-156)');
  const sweeperDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'SWEEPER.md'), 'utf8').replace(/\s+/g, ' ');
  const laneDoc = fs.readFileSync(path.join(repoRoot, 'docs', 'CODEX-BUILDER-LANE.md'), 'utf8').replace(/\s+/g, ' ');
  assert(sweeperDoc.includes("A PR touching a sensitive area is READY TO MERGE only after AGENTS.md's final security check (step 3, D-156) on its latest head; under D-091 too.")
    && laneDoc.includes('(item 5) and the final security check (AGENTS.md step 3, D-156)'),
    'the sweeper\'s READY TEST and the Codex lane name the final security check (D-156)');
  const secDesc = fs.readFileSync(path.join(agentsDir, 'security-reviewer.md'), 'utf8');
  assert(secDesc.includes('on review run 1 and as the final security check (at most twice), only when the PR touches a sensitive area'),
    'security-reviewer\'s description names the final security check and its limit (D-156)');
  const plan = fs.readFileSync(path.join(repoRoot, 'docs', 'PLAN-1.1.md'), 'utf8');
  assert(/^\| R6 \| \*\*Rule guards\.\*\* Parked by Blue on 2026-12-17 \(D-158\): PR #676 stays an open draft, with no pushes or review runs until Blue says so; R7, whose Needs name R6, waits with it\..*\| R1 \| HOLD \(Blue\) \|$/m.test(plan),
    'docs/PLAN-1.1.md: R6 is parked, HOLD (Blue), and says R7 waits with it (D-158)');
  const dec = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8');
  assert(dec.includes('## 2026-12-17: slower workers, R6 parked, no new rules (D-157 to D-159)') && dec.includes('| **D-158: #676 (R6, the rule guards) is parked.**')
    && dec.includes('| **D-157: the workers run every 4 hours.**') && dec.includes('| **D-159: no new rules after #705 and this PR.**') && dec.includes('"Yes, all three"')
    && dec.includes('## 2026-12-17: one main chat; a final security check on sensitive PRs (D-155, D-156)'),
    'docs/DECISIONS.md records D-155 to D-159 with Blue\'s words');
  // D-160 (Blue, 2026-12-17): the first read may be large; 80K is the ceiling, the trim goes back to about 40K to 50K, no 8K target.
  assert(dec.includes('## 2026-12-17: the first read may be large; no bare-bones target (D-160)')
    && dec.includes('25k is fine 50k is fine 200k is not fine.') && dec.includes('i didnt say lets move to bare bones.')
    && dec.includes('80k should be the current limit and i should be notified when we reach it.') && dec.includes("**D-160, Blue's correction: 80K is the ceiling, not 50K.**"),
    'docs/DECISIONS.md records D-160 with Blue\'s words');
  const r7 = (plan.match(/^\| R7 \|.*$/m) || [''])[0];
  assert(r7.includes('reaches 80K tokens, `node scripts/brain.js brief` prints a WARNING that the main chat passes to Blue')
    && r7.includes('the trim brings the first read back to about 40K to 50K; between about 50K and 80K nothing happens (D-160')
    && r7.includes("when the brief doesn't print the WARNING at 80K tokens, or when a trim leaves the first read above about 50K (D-160)")
    && !r7.includes('plus 20%') && !r7.includes('passes 50K') && !r7.includes('about 8K tokens') && !r7.includes('22K tokens') && r7.includes('bloat moved to the masters'),
    'docs/PLAN-1.1.md: R7 triggers at an 80K whole-read ceiling, tells Blue, trims back to about 40K to 50K, and has no 8K target (D-160)');
  const runner = fs.readFileSync(path.join(repoRoot, 'docs', 'RUNNER.md'), 'utf8').replace(/\s+/g, ' ');
  assert(runner.includes("run on review run 1 only, apart from `security-reviewer`'s final security check"), 'docs/RUNNER.md names the final security check (D-156)');
  const decisions = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8');
  assert(decisions.includes('## 2026-11-24: watcher and commander, default go, short colour-coded TLDRs (D-084 to D-086)'),
    'docs/DECISIONS.md records D-084 to D-086');
}

{
  // Codex PRs' draft state (Blue, 2026-11-24): a Claude session marks a Codex PR ready under the
  // same rule as its own PRs, never over Blue's draft hold or pending verdict, and may toggle draft
  // and ready once per head to re-trigger Codex's review.
  const rules = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  const flat = rules.replace(/\s+/g, ' ');
  const codexBullet = (flat.match(/- \*\*Codex PRs\*\* \(`codex\/` branches\)(.*?) - \*\*The merge-order line\*\*/) || [])[1] || '';
  assert(codexBullet.length > 0, 'AGENTS.md "Merge order" has the "Codex PRs" bullet');
  assert(!flat.includes("Claude doesn't change its draft state") && !flat.includes('Claude never pushes to one or changes its draft state')
    && !flat.includes('so Codex or Blue re-triggers it'),
    'AGENTS.md no longer bars Claude from changing a Codex PR\'s draft state');
  for (const [needle, label] of [
    ['under the same rule as its own PRs (Blue, 2026-11-24', 'same rule as its own PRs'],
    ['from a branch in this repository, authored by an agent login', 'own-repository, agent-authored PRs only'],
    ["only when step 5's conditions all hold on its latest head", "step 5's conditions on the latest head"],
    ['CI green', 'CI green'],
    ['no high or medium finding open in its latest run', 'Claude review clean'],
    ['this check passed', 'merge-order check passed'],
    ['no `needs-blue` or `waits-for-merge` label', 'no needs-blue or waits-for-merge label'],
    ['while Blue has asked for the PR to stay a draft', "Blue's draft hold"],
    ['while a verdict of his on it is pending', "Blue's pending verdict"],
    ['Once CI is green and Claude\'s pass holds on the latest head', 're-trigger precondition'],
    ['at most once per head and never while any hold, pending verdict or label above applies', 're-trigger cap and holds'],
    ['Claude pushes to a Codex PR only as "Who does what" allows', 'push pointer to "Who does what"'],
    ['one Codex already marked ready gets only that label and comment', 'ready Codex PR on a conflict'],
    ["The runner prompt (docs/RUNNER.md) doesn't mark Codex PRs ready yet", 'runner prompt not yet updated'],
  ]) assert(codexBullet.includes(needle), `Codex PRs bullet: ${label}`);
  assert(!codexBullet.includes('goes to NEEDS BLUE as docs/CODEX-BUILDER-LANE.md') && !codexBullet.includes('the label stays and Blue is asked')
    && codexBullet.includes('the conflict goes as item 6 says'),
    'Codex PRs bullet: a conflict goes to item 6, not straight to Blue (D-090)');
  assert(flat.includes("No builder changes another builder's PR (a Claude session's draft and ready changes on a Codex PR, below, excepted)"),
    '"Who waits" excepts a Claude session\'s draft and ready changes on a Codex PR');
  assert(flat.includes('The fixer is the PR sweeper (docs/SWEEPER.md) or a Claude cloud session; Claude otherwise never pushes to a `codex/` branch.'),
    '"Who does what" keeps the codex/ push limit the Codex PRs bullet points to, widened only to D-092\'s fixes');
  assert(flat.includes('On a `codex/` PR, a Claude session re-triggers it the same way'),
    'step 3 lets a Claude session re-trigger Codex\'s review on a Codex PR');
  const decisions = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8');
  assert(decisions.includes('## 2026-11-24: Claude sessions mark Codex PRs ready') && decisions.includes('"Yes, sweeper marks ready"'),
    'docs/DECISIONS.md records the 2026-11-24 decision in Blue\'s words');
}

{
  // S40 (ECC PR 2): the four-level severity scale with Blue's CRITICAL definition word for word
  // (docs/DECISIONS.md, 2026-11-16 follow-up answers), a stronger pr-reviewer at effort high, and
  // two on-demand helpers (planner, agent-evaluator) that stay read-only.
  const flat = (t) => t.replace(/\s+/g, ' ');
  // Any fence language, so a ```text or ```ps1 block with commands in it is caught too.
  const CMD_BLOCK = /```[A-Za-z0-9-]*\r?\n\s*(npm|npx|tsc|eslint|prettier|vitest|jest|gh|git|node|python|pip|curl|wget)\b/m;
  const decisions = flat(fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8'));
  const def = (decisions.match(/\*\*CRITICAL is defined\*\* as (a finding that would: .*? LOW goes to follow-ups\.)/) || [])[1] || '';
  assert(def.length > 200 && def.includes('stop Mako from starting on `main`'),
    "docs/DECISIONS.md holds Blue's CRITICAL definition");
  const rules = flat(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));
  const loop = (rules.match(/### The review loop (.*?) ### Merge order/) || [])[1] || '';
  assert(loop.includes('**Severity scale: CRITICAL, HIGH, MEDIUM, LOW**') && loop.includes('**CRITICAL** is ' + def),
    'AGENTS.md "The review loop" has the four-level scale and Blue\'s CRITICAL definition word for word');
  assert(loop.includes('ranks each CRITICAL, HIGH, MEDIUM or LOW') && !loop.includes('ranks each high, medium or low'),
    'AGENTS.md run 1 ranks on the four-level scale');
  for (const [needle, label] of [
    ["doesn't wait for Blue to fix it: it fixes it in the next batch", 'a CRITICAL is fixed at once (D-090)'],
    ['adds the `needs-blue` label', 'needs-blue label'],
    ['a PR comment starting `@ABlueAI needs Blue: CRITICAL finding`', 'PR comment to Blue'],
    ['starting `NOT READY: CRITICAL finding`', 'session-end message and notification'],
    ['A security finding is cut to its title and severity in all three', 'security findings stay private'],
    ['The PR goes on to step 5 only after Blue answers that comment', "goes on to step 5 only on Blue's answer"],
    ['holds for a CRITICAL one too', 'lower-case rules cover CRITICAL'],
    ['keeps it a draft (converting it back if it was ready)', 'a ready PR goes back to draft'],
    ['`@ABlueAI needs Blue: CRITICAL finding on main`', 'a CRITICAL already on main is reported'],
    ['The Claude session that reviews a Codex PR fixes it the same way on Codex\'s branch', 'a Codex PR\'s CRITICAL is fixed by the reviewing session'],
    ['posts no fix request for it', 'no Codex fix request for a CRITICAL'],
    ['on a Dependabot PR it leaves the draft state alone', 'Dependabot draft state left alone'],
  ]) assert(loop.includes(needle), `AGENTS.md CRITICAL handling: ${label}`);
  assert(rules.includes('`planner`') && rules.includes('`agent-evaluator`') && rules.includes('docs/HARNESS-CHANGES.md')
    && fs.existsSync(path.join(repoRoot, 'docs', 'HARNESS-CHANGES.md')),
    'AGENTS.md names the on-demand helpers and docs/HARNESS-CHANGES.md, which exists');
  assert(rules.includes('it is not a required gate'), "AGENTS.md keeps the harness eval method optional (Blue's \"method as text\")");
  const harness = fs.readFileSync(path.join(repoRoot, 'docs', 'HARNESS-CHANGES.md'), 'utf8');
  assert(harness.includes('harness-optimizer') && harness.includes('LICENSES/MIT-ECC.txt') && harness.includes('pass^k')
    && harness.includes('Regression evals'),
    'docs/HARNESS-CHANGES.md carries the eval method and its ECC notice');

  const reviewerText = fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8').replace(/\r\n/g, '\n');
  const rp = parseRoleFrontmatter(reviewerText);
  assert(rp.ok && rp.scalars.model === 'opus' && rp.scalars.effort === 'high',
    `pr-reviewer runs on opus at effort high (got ${rp.ok ? rp.scalars.model + '/' + rp.scalars.effort : 'unparsed'})`);
  assert(rp.ok && JSON.stringify(Object.keys(rp.scalars).sort()) === '["description","effort","model","name","tools"]',
    'pr-reviewer declares only name, description, tools, model and effort, so no permissionMode, mcpServers or skills');
  assert(rp.ok && JSON.stringify(rp.tools.slice().sort()) === JSON.stringify(['Glob', 'Grep', 'Read'])
    && rp.disallowedTools.length === 0 && Object.keys(rp.events).length === 0,
    'pr-reviewer has exactly Read, Grep and Glob and no hooks');
  const fr = flat(reviewerText);
  assert(fr.includes('**CRITICAL** is ' + def), "pr-reviewer.md has Blue's CRITICAL definition word for word");
  assert(fr.includes('(C critical, H high, M medium, L low)') && fr.includes('[CRITICAL|HIGH|MEDIUM|LOW]')
    && !fr.includes('[high|medium|low]') && fr.includes('ranked CRITICAL, HIGH, MEDIUM or LOW'),
    'pr-reviewer.md returns four-level verdicts');
  assert(fr.includes('5. **Rule compliance.**') && fr.includes('6. **What the diff should have touched.**'),
    'pr-reviewer.md has the rule-compliance and "should have touched" checks');
  assert(fr.includes('If the answer to 4 is "no", lower it to a level you can defend.')
    && fr.includes('report it one level lower and mark it "not verified"'),
    'pr-reviewer.md lowers, never drops, a real finding whose severity is wrong, and marks unsure ones not verified');
  assert(fr.includes('**CRITICAL and HIGH need proof.**') && fr.includes('**Zero findings is a valid review.**'),
    "pr-reviewer.md keeps code-reviewer's proof rule and zero-findings rule");
  assert(reviewerText.includes('LICENSES/MIT-ECC.txt') && reviewerText.includes('d2ef2680594f9a17526a6e1a2e18b3d242c5d17b'),
    'pr-reviewer.md names the ECC source commit and licence text it folds in');
  assert(!CMD_BLOCK.test(reviewerText),
    'pr-reviewer has no command blocks');
  for (const n of Object.keys(PRE_READY)) {
    const t = flat(fs.readFileSync(path.join(agentsDir, n + '.md'), 'utf8'));
    assert(t.includes('**CRITICAL:** ' + def) && t.includes('ranked CRITICAL, HIGH, MEDIUM or LOW'),
      `${n} uses the four-level scale with Blue's CRITICAL definition word for word`);
  }

  const notices = fs.readFileSync(path.join(repoRoot, 'THIRD-PARTY-NOTICES.md'), 'utf8').split(/\r?\n/);
  for (const f of ['.claude/agents/pr-reviewer.md', '.claude/agents/planner.md', '.claude/agents/agent-evaluator.md', 'docs/HARNESS-CHANGES.md']) {
    const row = notices.find((l) => l.startsWith('| `' + f + '` |')) || '';
    assert(row.includes('LICENSES/MIT-ECC.txt') && row.includes('d2ef2680594f9a17526a6e1a2e18b3d242c5d17b'),
      `THIRD-PARTY-NOTICES.md has the ECC row for ${f}`);
  }
  for (const f of agents.concat([path.join(repoRoot, 'docs', 'HARNESS-CHANGES.md')])) {
    const rel = path.relative(repoRoot, f).split(path.sep).join('/');
    const t = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    assert(!/[\p{Cf}\p{Co}]/u.test(t), `${rel} has no invisible (format) or private-use characters`);
    // The header comment may name the upstream scripts; check only the text after it.
    const end = t.indexOf('-->');
    const body = end === -1 ? t : t.slice(end + 3);
    assert(!/harness-audit|run-all\.js|evaluate\.py/.test(body),
      `${rel} runs none of ECC's scripts`);
  }

  for (const name of ['planner', 'agent-evaluator']) {
    const file = path.join(agentsDir, name + '.md');
    const exists = fs.existsSync(file);
    assert(exists, `.claude/agents/${name}.md is tracked`);
    if (!exists) continue;
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const parsed = parseRoleFrontmatter(text);
    assert(parsed.ok && parsed.name === name && !roleNames.has(parsed.name), `${name}.md parses, declares name ${name} and shadows no role`);
    if (!parsed.ok) continue;
    assert(parsed.toolsDeclared && JSON.stringify(parsed.tools.slice().sort()) === JSON.stringify(['Glob', 'Grep', 'Read'])
      && parsed.disallowedTools.length === 0 && Object.keys(parsed.events).length === 0,
      `${name} has exactly Read, Grep and Glob and no hooks`);
    assert(parsed.scalars.model === 'opus' && JSON.stringify(Object.keys(parsed.scalars).sort()) === '["description","model","name","tools"]',
      `${name} runs on opus and declares only name, description, tools and model`);
    const desc = parsed.scalars.description || '';
    assert(desc.includes('On demand only') && desc.includes('Not for automatic use.') && !/proactively|must be used|automatically activated/i.test(desc),
      `${name}'s description says it runs on demand and never starts itself`);
    assert(!CMD_BLOCK.test(text),
      `${name} has no command blocks`);
    assert(text.includes('LICENSES/MIT-ECC.txt') && text.includes('d2ef2680594f9a17526a6e1a2e18b3d242c5d17b')
      && text.includes('Copyright (c) 2026 Affaan Mustafa'),
      `${name} carries ECC's MIT notice and source commit`);
    assert(!/[A-Za-z]:\\(Users|Windows)\\/i.test(text) && !text.includes('## Prompt Defense Baseline'),
      `${name} has no local Windows paths and no leftover ECC baseline block`);
  }
}

// Issue #550: docs/COMMANDER.md, the runner prompt text and step 70 describe the sweeper's real schedule.
{
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const commander = flatOf(fs.readFileSync(path.join(repoRoot, 'docs', 'COMMANDER.md'), 'utf8'));
  const runner = flatOf(fs.readFileSync(path.join(repoRoot, 'docs', 'RUNNER.md'), 'utf8'));
  const checklist = flatOf(fs.readFileSync(path.join(repoRoot, 'BLUE-CHECKLIST.md'), 'utf8'));
  assert(commander.includes('**The sweeper** (every 6 hours by default, hourly on the days docs/SWEEPER.md "Schedule" names, never on a merge)') &&
    !commander.includes('hourly at :37 and on merges'), 'docs/COMMANDER.md names the sweeper\'s real schedule (#550)');
  // The 2026-11-26 read-back is a record of the stored prompt, so it keeps the old wording; only
  // the proposed stored text (issue #313) carries the new one.
  assert((runner.match(/the Mako PR sweeper, fires on the schedule docs\/SWEEPER\.md "Schedule" gives \(every 6 hours by default, never on a merge\)/g) || []).length === 1 &&
    (runner.match(/the Mako PR sweeper, fires at :37 and on every merge/g) || []).length === 1 &&
    runner.indexOf('fires at :37 and on every merge') < runner.indexOf('### Proposed stored text (issue #313)') &&
    runner.indexOf('fires on the schedule docs/SWEEPER.md "Schedule" gives') > runner.indexOf('### Proposed stored text (issue #313)'),
    'docs/RUNNER.md\'s proposed runner prompt names the sweeper\'s real schedule and the read-back record keeps the stored wording (#550)');
  assert(checklist.includes('finds its push notifications on ((a) stays withdrawn)') && !checklist.includes('If you get one every hour') &&
    !checklist.includes("set up the sweeper's trigger"),
    'BLUE-CHECKLIST.md step 70 asks only for the notifications (#550)');
}

// S69: security-reviewer's deeper checks, written fresh from Trail of Bits skill ideas
// (PATTERN-MINE; CC-BY-SA-4.0 text is never copied). Pins checks A to D, check E's removal after
// its measured test (issue #552), and the record that says which idea each check came from.
{
  const text = fs.readFileSync(path.join(agentsDir, 'security-reviewer.md'), 'utf8').replace(/\r\n/g, '\n');
  const section = (text.match(/\n## Deeper checks \(S69\)\n[\s\S]*?(?=\n## )/) || [''])[0];
  assert(section !== '', 'security-reviewer has the "Deeper checks (S69)" section');
  const CHECKS = [
    '### A. What happens when a value is missing',
    '### B. How easy it is to use wrongly',
    '### C. Agents steered by text they read',
    '### D. Dependencies and other outside code',
  ];
  for (const h of CHECKS) assert(section.includes('\n' + h + '\n'), `security-reviewer keeps check "${h.slice(4)}"`);
  assert(!/\n### E\./.test(text) && !text.includes('Test each finding before you report it\n\n'),
    'check E is gone: it lost its measured test (issue #552)');
  assert(section.includes('Run checks A to D on the diff.') && !/check E on every/.test(section),
    'the section runs checks A to D and no longer sends findings through check E');
  assert(text.includes('Changed for Mako (2026-12-09, issue #552): check E'),
    'the file\'s change log says why check E was removed');
  assert(section.includes('docs/decisions/OSS-trail-of-bits-skills.md') && section.includes('CC-BY-SA-4.0'),
    'the section names its record and the licence it must not copy from');
  assert(section.includes('You have no network.'), 'check D never states registry or advisory facts from memory');
  const recPath = path.join(repoRoot, 'docs', 'decisions', 'OSS-trail-of-bits-skills.md');
  const rec = fs.existsSync(recPath) ? fs.readFileSync(recPath, 'utf8') : '';
  assert(rec !== '', 'docs/decisions/OSS-trail-of-bits-skills.md exists');
  for (const [check, skill] of [['A', 'insecure-defaults'], ['B', 'sharp-edges'], ['C', 'agentic-actions-auditor'],
    ['D', 'supply-chain-risk-auditor'], ['E', 'fp-check']]) {
    assert(new RegExp('\\|\\s*' + check + '\\.[^|\\n]*\\|\\s*`' + skill + '`').test(rec),
      `the record maps check ${check} to \`${skill}\``);
  }
  assert(/\|\s*E\.[^|\n]*removed[^|\n]*#552/.test(rec), 'the record marks check E as removed by issue #552');
  assert(/## Measured test \(issue #552\)/.test(rec) && /\| Item \| Check \| old \| new \|/.test(rec),
    'the record keeps the measured test\'s report and its results table');
  assert(/\*\*PATTERN-MINE\*\*/.test(rec) && /149d7b21f4067765b82e67029730b42d228ef4b4/.test(rec),
    'the record keeps the PATTERN-MINE verdict and the commit the skills were read at');
}

// Issue #383: AGENTS.md and CLAUDE.md follow the sweeper's real schedule and its idle exit (Blue, 2026-11-27 and 2026-12-01).
{
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const agents = flatOf(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));
  const claude = flatOf(fs.readFileSync(path.join(repoRoot, 'CLAUDE.md'), 'utf8'));
  const sweeper = flatOf(fs.readFileSync(path.join(repoRoot, 'docs', 'SWEEPER.md'), 'utf8'));
  assert(agents.includes('starts by reading them in tiers on `main` (one exception: a PR sweeper fire whose change-check finds nothing changed stops there and reads none of them; docs/SWEEPER.md "Schedule", Blue, 2026-12-01).'),
    'AGENTS.md "The shared brain" names the sweeper\'s idle exit (#383)');
  assert(claude.includes('a PR sweeper fire whose change-check finds nothing changed, which stops there (AGENTS.md "The shared brain")'),
    'CLAUDE.md carries the same idle-exit exception (#383)');
  assert(agents.includes('It fires every 6 hours by default and hourly on the days docs/SWEEPER.md "Schedule" names, so') &&
    sweeper.includes('The window is always 380 minutes (6 hours 20 minutes)'),
    'AGENTS.md step 5 names the schedule docs/SWEEPER.md gives, and its 6 h 20 min matches the 380-minute window (#383)');
  assert(agents.includes('clears the wait at its first fire after #X merges') &&
    agents.includes('a wait still there more than about 6 hours 20 minutes after #X merged (about 1 hour 20 minutes while it runs hourly) may mean the sweeper isn\'t running') &&
    !agents.includes('a wait still there an hour after #X merged'),
    'AGENTS.md step 5\'s sweeper check uses the 6-hour schedule (#383)');
  assert(agents.includes('**The sweeper.** Every 6 hours by default, hourly on the days docs/SWEEPER.md "Schedule" names,') &&
    agents.includes('never on a push to `main`: Blue removed that trigger on 2026-11-28') &&
    !agents.includes('once its push trigger is set up'),
    'AGENTS.md "Merge order", "The sweeper" names the real schedule and no push trigger (#383)');
  assert(!sweeper.includes('AGENTS.md wins until then') && !sweeper.includes('it doesn\'t wait for that') &&
    sweeper.includes('AGENTS.md "The shared brain" and CLAUDE.md carry the same exception (issue #383).') &&
    sweeper.includes('without reading the rule files (the hand-off\'s wording of the proposal he approved: "without reading AGENTS.md or anything else"; his words: "lets proceed with your solution";'),
    'docs/SWEEPER.md "Schedule" drops the "until #383" notes and attributes the idle-exit wording (#383)');
}

// D-095 (Blue, 2026-12-01, "make it a rule and lets cut the slop"): the PC-check rule.
{
  const flat = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  assert(flat.includes('**PC checks** (D-095; Blue, 2026-12-01:') &&
    flat.includes('a failure would be hard to undo, or the check covers a security, credential or merge guard; and') &&
    flat.includes('no automatic test can cover it, the Windows CI smoke test (S72) included') &&
    flat.includes('says in its TLDR which part of condition 1 it meets and why no test can cover it') &&
    flat.includes('Set-up steps Blue must do (sign-ins, settings, installs) are not checks and are unaffected') &&
    flat.includes('only if "PC checks" under "The shared brain" allows it (D-095)'),
    'AGENTS.md carries the D-095 PC-check rule, its TLDR duty and the "Who does what" pointer');
  const decisions = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8').replace(/\s+/g, ' ');
  assert(decisions.includes('## 2026-12-01: PC checks, the rule and the cut list (D-095)') &&
    decisions.includes('"Keep, 6 checks cut the rest. dictation and tts work as they always have."'),
    'docs/DECISIONS.md records D-095 with Blue\'s words');
}

// D-124 to D-127 (Blue, 2026-12-07): the pattern-mining rule, its audit and sourced numbers.
{
  const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8');
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const flat = flatOf(read('AGENTS.md'));
  for (const piece of [
    'A PATTERN-MINE verdict names one main source and lists every borrowed part with its reason and source, pinned to a commit SHA, and ships only after a measured test against the current version shows it is at least as good (D-125).',
    'Code with a maintained project is ADOPT or FORK, never mined.',
    'a borrowed part is a FORK: upstream code ported with its own tests and pinned',
    'never mined (D-126)',
    'it never installs or runs it, and never copies it into a security path. A project no row reads gets no verdict.',
    'adopt whole, vetted libraries instead, or port a named part of one with its upstream tests, pinned and credited, as the FORK the OSS-first rule above allows (D-126).',
  ]) assert(flat.includes(piece), 'AGENTS.md carries the D-125 and D-126 rule: ' + piece.slice(0, 50));
  assert(flat.includes('A number or metric given to Blue names its source') &&
    flat.includes('without one it is written "Low: guess", or left out (D-127;'),
    'AGENTS.md "Certainty labels" carries the D-127 sentence');
  const dec = read('docs', 'DECISIONS.md');
  const start = dec.indexOf('## 2026-12-07: the Composer\'s input, pattern mining and sourced numbers (D-124 to D-127)');
  assert(start >= 0, 'docs/DECISIONS.md has the D-124 to D-127 entry');
  const end = dec.indexOf('\n## ', start + 5);
  const entry = flatOf(dec.slice(start, end < 0 ? undefined : end));
  for (const q of ['"double check your work for any mistakes then consider this approved, go with v3 and the 4 recs."',
    '"Yes, add the rule"', '"double check your work and observations for mistakes, then yes, proceed."',
    '"yes, but if it requires manual testing it needs to wait until thursday at least."',
    '"No number without a source. Every estimate must point to a row in that file.']) {
    assert(entry.includes(q), 'the D-124 to D-127 entry quotes Blue: ' + q.slice(0, 40));
  }
  assert(!/[A-Za-z]:[\\/]|\\\\[^\\\s]+\\|claude\.ai/.test(entry), 'the D-124 to D-127 entry holds no local path and no claude.ai link');
  // Every PATTERN-MINE left in the Composer record is history ("proposed PATTERN-MINE"), not a verdict.
  const composer = read('docs', 'decisions', 'OSS-composer.md');
  assert(!/PATTERN-MINE/.test(composer.replace(/proposed PATTERN-MINE/g, '')),
    'docs/decisions/OSS-composer.md has no live PATTERN-MINE verdict (D-125)');
  for (const sha of ['1c2056c2e16238570ed01827b522ff7d8e714424', 'b3908d0b7ef180317a7f16362e8ae36fe3d310a8',
    '66ab04adc6725c887aa1bafe5cd1fc75e98a47e4', 'b0c800255a601ea41f55f2d02373b0058d4cb2c7', '11f164dabc57ddfa2db19ecd8a403c1660316bac']) {
    assert(composer.includes('### Sources (D-125, 2026-12-07 audit)') && composer.includes('`' + sha + '`'),
      'the Composer record\'s Sources section pins ' + sha.slice(0, 7));
  }
  // The ECC S45 table: 22 relabelled rows, each named reference tied to the plan row that reads it.
  const ecc = read('docs', 'decisions', 'OSS-ecc.md');
  const rows = ecc.split('\n').filter((l) => /^\| `[^`]+` \|/.test(l) && /proposed PATTERN-MINE\)/.test(l));
  assert(rows.length === 22, 'docs/decisions/OSS-ecc.md relabels all 22 S45 PATTERN-MINE skills (found ' + rows.length + ')');
  assert(rows.filter((l) => /\*\*No verdict\*\*/.test(l)).length === 13, 'OSS-ecc.md: 13 skills have no verdict');
  assert(rows.filter((l) => /^\| `agent-security-hardening` \|.*\*\*SKIP\*\* \(Blue, 2026-11-25/.test(l)).length === 1,
    'OSS-ecc.md: agent-security-hardening is SKIP (Blue, 2026-11-25)');
  assert(!/\| \*\*PATTERN-MINE\*\* \|/.test(ecc), 'OSS-ecc.md has no live PATTERN-MINE cell');
  const plan = read('docs', 'PLAN-1.1.md');
  const row = (id) => (plan.split('\n').find((l) => l.startsWith('| ' + id + ' | ')) || '');
  const refs = { accessibility: ['S18'], 'team-agent-orchestration': ['S19'], 'enterprise-agent-ops': ['S19'],
    'growth-log': ['S28'], 'agent-architecture-audit': ['S65'], 'agent-harness-construction': ['S78', 'S91'],
    'operator-approval-loop': ['S81'], 'eval-harness': ['S85'] };
  assert(rows.filter((l) => /\*\*Named reference: /.test(l)).length === Object.keys(refs).length,
    'OSS-ecc.md: exactly ' + Object.keys(refs).length + ' named references');
  for (const [skill, ids] of Object.entries(refs)) {
    const r = rows.find((l) => l.startsWith('| `' + skill + '` |')) || '';
    assert(r.includes('**Named reference: ' + ids.join(' and ') + '**'), 'OSS-ecc.md names `' + skill + '` for ' + ids.join(' and '));
    for (const id of ids) {
      assert(new RegExp('Named reference: ECC [^.]*`' + skill + '`[^.]* at 4adeee6 \\(docs/decisions/OSS-ecc\\.md, D-126\\)').test(row(id)),
        id + ' names ECC `' + skill + '` as its named reference (D-126)');
    }
  }
  // Security paths take ports: FIDES and LlamaFirewall are pinned FORKs; ralph-loop's hook too.
  const inj = read('docs', 'decisions', 'OSS-injection-defense.md');
  for (const piece of ['**FIDES: FORK (a port of a named core).**', '`3ed51591a9646c47822003546e7d618495e74a27`',
    '`9be7dedadc1506aeb6425546926e4459f7439f49`', '**LlamaFirewall: FORK (a port)**', '`55ff24c1baa317094bdde042c77bf5aac01eec84`']) {
    assert(inj.includes(piece), 'OSS-injection-defense.md pins ' + piece.slice(0, 40));
  }
  assert(!/\*\*(CaMeL|FIDES|LlamaFirewall): PATTERN-MINE\*\*/.test(inj), 'OSS-injection-defense.md keeps no PATTERN-MINE verdict for CaMeL, FIDES or LlamaFirewall');
  assert(read('docs', 'decisions', 'OSS-symvibe.md').includes('`30202c767cfaf325212b3921ab484f83adaec850`') &&
    read('docs', 'decisions', 'OSS-symvibe.md').includes('(FORK, D-125)'), 'OSS-symvibe.md pins ralph-loop\'s stop hook as a FORK port');
  const brain = read('docs', 'decisions', 'OSS-brain-memory.md');
  for (const pin of ['`736cc2a`', '`8816d3a`', '`af096d47f4e93cebd622a8d2aca139ccc058caca`']) {
    assert(brain.includes(pin), 'OSS-brain-memory.md pins the brain\'s listed part at ' + pin);
  }
  // The plan rows carry it.
  for (const [id, piece] of [['S92', '(a FIDES port)'], ['S92', "FIDES's ported test cases pass"], ['S94', 'ported whole with its 2 tests'],
    ['S47', 'pinned FORK port'], ['S89', '20-question recall test'], ['S48', "basic-memory's layout is the main source"],
    ['S80', "S85's replay scores v3 at least as well as the 11-23 prompt on the same snapshot (D-125)"],
    ['S80', "outside the vault and the repo (D-124 rec 1)"]]) {
    assert(row(id).includes(piece), id + ' carries: ' + piece.slice(0, 50));
  }
  // D-124 rec 1: the private test set lives outside the vault, wherever it is named.
  const PRIV = "in a private folder on Blue's PC, outside the vault and the repo (D-124 rec 1)";
  assert(!/test set[^.|]*(from his vault|in (Blue's|your|his) vault)/.test(flatOf(plan)), 'docs/PLAN-1.1.md never places the private test set in the vault');
  assert(flatOf(plan).includes('from his private folder, outside the vault and the repo (D-124 rec 1)'), 'the "S51 details" status line names the private folder');
  assert(flatOf(read('BLUE-CHECKLIST.md')).includes("in a private folder on your PC, outside the vault and the repo (D-124 rec 1)"),
    'BLUE-CHECKLIST.md "Inputs only you can hand over" names the private folder');
  assert(flatOf(read('.claude', 'agents', 'pr-reviewer.md')).includes('a pinned, credited FORK port of a named part with its upstream tests is not a loose fragment'),
    'pr-reviewer.md matches the D-126 FORK carve-out');
  assert(flatOf(read('.claude', 'agents', 'planner.md')).includes('a pinned, credited FORK port of a named part with its upstream tests is not one'),
    'planner.md\'s red flag matches the D-126 FORK carve-out');
  assert(!/S92 to S94: CaMeL-style tags/.test(plan) && flatOf(plan).includes('FIDES\'s label core as the one main source'),
    'docs/PLAN-1.1.md no longer calls S92 CaMeL-style tags without the FIDES port');
  assert(flatOf(read('docs', 'COMPOSER-REPLAY.md')).includes('so it lives ' + PRIV), 'docs/COMPOSER-REPLAY.md names the private folder');
}

// R2, context diet stage 1 (Blue, 2026-12-11): the read rule is tiered (brief, pack, full masters on
// named triggers), the masters stay the record, and a script failure falls back to the full read.
{
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const agents = flatOf(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));
  const claude = flatOf(fs.readFileSync(path.join(repoRoot, 'CLAUDE.md'), 'utf8'));
  const sweeper = flatOf(fs.readFileSync(path.join(repoRoot, 'docs', 'SWEEPER.md'), 'utf8'));
  assert(agents.includes('The shared brain is four master files on `main`, and they stay the record:') &&
    agents.includes('"these files still need to exist as master files, but them being read every single time is just a waste."; "I don\'t want to lose context right away"'),
    'AGENTS.md keeps the four masters as the record and quotes Blue (R2)');
  assert(agents.includes('**Always, the brief:** `node scripts/brain.js brief`') &&
    agents.includes('**The pack for the task:** `node scripts/brain.js pack <row|issue|pr|decision|step> <id>`') &&
    agents.includes('**The full masters only on these triggers:** a plan change; an edit to a rule file') &&
    agents.includes('a new decision or checklist step; the sweeper\'s Job D; an audit; or any conflict between the pack and other evidence') &&
    agents.includes('**If the script fails** (a master it can\'t parse, a citation it can\'t find, git or GitHub not reachable), read the full masters and say so'),
    'AGENTS.md "The shared brain" has the three tiers, the triggers and the fallback (R2)');
  // D-154 (Blue, 2026-12-17: "Start the rule fix"): corrections reach the repo the same day.
  assert(agents.includes('**Blue\'s corrections land the same day** (D-154;') &&
    agents.includes('is written into the repo the same day: in the PR it concerns') &&
    agents.includes('in a small `Decisions:` PR opened that day') &&
    agents.includes('fixes it in the PR, or files it as an issue, before it ends its turn; never only in chat.') &&
    agents.includes('quotes Blue\'s words word for word with their date and lists every correction he gave that the receiving session needs'),
    'AGENTS.md "The shared brain" has the same-day correction and hand-off rule (D-154)');
  assert(agents.includes('every `docs/DECISIONS.md` entry of the last 14 days word for word') &&
    claude.includes('AGENTS.md "Blue\'s corrections land the same day"'),
    'AGENTS.md describes the brief\'s recent decisions and CLAUDE.md points at the correction rule (D-154)');
  assert(agents.includes('never a replacement: a rule or decision lives in a master or a rule file, never only in the brief'),
    'AGENTS.md says the brief never replaces the masters (R2)');
  assert(claude.includes('Start every session with the brief (`node scripts/brain.js brief`) and the pack for your task') &&
    claude.includes('read those masters in full only on the triggers AGENTS.md "The shared brain" lists, or when the script fails (then say so)'),
    'CLAUDE.md carries the tiered read rule (R2)');
  // The brief and packs print in parts an agent sees whole (Blue's repair job 1, 2026-12-22): every part is read.
  assert(agents.includes('read every part (part 1 ends with the commands for the rest)') &&
    agents.includes('labelled word-for-word slices of all the item cites; read every part too.') &&
    claude.includes('built from the four masters on `main`, reading every part;'),
    'AGENTS.md and CLAUDE.md say to read every part of the brief and the pack');
  assert(sweeper.includes('Every update also rewrites STATUS.md\'s "## Now" section') &&
    sweeper.includes('at most 3K tokens (12,000 characters); run `node scripts/brain.js check --worktree` before pushing'),
    'docs/SWEEPER.md Job D writes "## Now" within its budget (R2)');
  assert(fs.existsSync(path.join(repoRoot, 'scripts', 'brain.js')) && fs.existsSync(path.join(repoRoot, 'app', 'brain.test.js')),
    'scripts/brain.js and its CI test exist (R2)');
  const lane = flatOf(fs.readFileSync(path.join(repoRoot, 'docs', 'CODEX-BUILDER-LANE.md'), 'utf8'));
  assert(agents.includes('docs/CODEX-BUILDER-LANE.md, `scripts/brain.js` and its check `app/brain.test.js`); a new decision') &&
    agents.includes('docs/CODEX-BUILDER-LANE.md or `scripts/brain.js` (a builder working on #X\'s head') &&
    agents.includes('docs/CODEX-BUILDER-LANE.md, `scripts/pr-facts.js` or `scripts/brain.js`, goes to Blue instead of getting a fix push') &&
    lane.includes('`scripts/brain.js` with its check `app/brain.test.js` (the brief and packs every session reads first, R2)') &&
    lane.includes('docs/RUNNER.md, `scripts/pr-facts.js`, `scripts/brain.js` or this file (sensitive') &&
    sweeper.includes('docs/CODEX-BUILDER-LANE.md, scripts/pr-facts.js or scripts/brain.js, goes to NEEDS BLUE instead of getting a push') &&
    sweeper.includes('docs/CODEX-BUILDER-LANE.md, scripts/pr-facts.js or scripts/brain.js, gets no fix push from this job'),
    'scripts/brain.js, which every session runs first, is a rule file: full-read trigger, no build-ahead base, Claude keeps it, no fix push on a Codex PR or from the sweeper (R2 runs 1 and 2, security MEDIUM)');
}

{
  // D-138 (Blue, 2026-12-14: "1. Yes"): a way past a hook that reads command text ranks MEDIUM at
  // most when something outside the hook already stops the result. Pinned where the rulebook, the
  // reviewer and the four pre-ready reviewers' shared block each state it, so none drifts alone,
  // and so Blue's CRITICAL definition (pinned above) stays the scale for everything else.
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const CAP = 'ranks MEDIUM at most when something outside the hook already stops the result: GitHub\'s rules on `main`, a token\'s limits, or a separate Windows user.';
  const HOOKS = ['.claude/hooks/account-guard.js', '.claude/hooks/account-guard-push.js'];
  for (const h of HOOKS) assert(fs.existsSync(path.join(repoRoot, ...h.split('/'))), `${h}, named by the D-138 cap, exists`);
  const rules = flatOf(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8'));
  const loop = (rules.match(/### The review loop (.*?) ### Merge order/) || [])[1] || '';
  const scale = loop.indexOf('**Severity scale: CRITICAL, HIGH, MEDIUM, LOW**');
  const cap = loop.indexOf('**A way past a hook that reads command text** (D-138; Blue, 2026-12-14: "1. Yes")');
  const handled = loop.indexOf('**How a CRITICAL finding is handled**');
  assert(scale !== -1 && cap > scale && handled > cap,
    'AGENTS.md "The review loop" carries the D-138 cap inside the severity scale, before CRITICAL handling');
  const capText = cap === -1 ? '' : loop.slice(cap, handled);
  for (const [needle, label] of [
    ['(`.claude/hooks/account-guard.js`, `.claude/hooks/account-guard-push.js`, and any rule gate like them added later)', 'names both hooks and later rule gates'],
    [CAP, 'the cap and the three walls'],
    ['If nothing outside the hook stops the result, the scale above stands, CRITICAL included.', 'no wall: the scale stands, CRITICAL included'],
    ['The wall must stop the result under every GitHub login the session can run as (`ABlueAI` included while BLUE-CHECKLIST.md step 49 is open), and a token\'s limits count only for what that token\'s own scope or permissions refuse.', 'the wall holds for every login, and a token limit only for what the token refuses'],
    ["A change that removes, loosens or unwires one of the hook's checks (in its code, its `.claude/settings.json` entry or a deny rule), makes the hook let a command through when it errors or can't read it, or adds a new way to run a guarded command around it, is not a way past it, and keeps its rank.", 'a weakened, unwired, fail-open or bypassed-by-a-new-route hook keeps its rank'],
    ['The reviewer names the wall and also gives the rank the finding would have without it.', 'the reviewer gives the uncapped rank'],
    ['naming that wall and how it was verified (a test; a primary source such as GitHub\'s rules API, read that day as each login in question; or a ticked BLUE-CHECKLIST.md step whose tick records a check, not only Blue\'s word, read again that day when it is a ruleset or a token)', 'the answer names the wall and a check that holds that day, for each login'],
    ['an exception to "One small last fix", where a security finding is otherwise never shipped open', 'the exception to "One small last fix" is stated'],
    ["A wall the builder can't verify that way doesn't count: the finding takes the rank the reviewer gave it without the cap, and a CRITICAL one follows \"How a CRITICAL finding is handled\"", 'an unverified wall falls back to the uncapped rank and CRITICAL handling'],
    ['files it as an issue that gives only its title and severity (hard rule 6)', 'the issue keeps to hard rule 6'],
    ["Codex's findings still follow hard rule 9", 'hard rule 9 unchanged for Codex'],
    ['builder\'s reading of D-138, for Blue to check', 'the closing is marked as the builder\'s reading'],
  ]) assert(capText.includes(needle), `AGENTS.md D-138 cap: ${label}`);

  const reviewer = flatOf(fs.readFileSync(path.join(agentsDir, 'pr-reviewer.md'), 'utf8'));
  const blocks = Object.keys(PRE_READY).map((n) => flatOf((fs.readFileSync(path.join(agentsDir, n + '.md'), 'utf8')
    .replace(/\r\n/g, '\n').match(/\n## Mako rules for this review[^\n]*\n[\s\S]*?(?=\n## )/) || [''])[0]));
  for (const [name, text] of [['pr-reviewer.md', reviewer]].concat(Object.keys(PRE_READY).map((n, i) => [n + "'s shared block", blocks[i]]))) {
    assert(text.includes('**A way past a hook that reads command text** (AGENTS.md "The review loop"; D-138, Blue, 2026-12-14)')
      && text.includes('`.claude/hooks/account-guard.js`, `.claude/hooks/account-guard-push.js` or a later rule gate like them')
      && text.includes(CAP)
      && text.includes('The wall must stop it under every GitHub login the session can run as (`ABlueAI` included while BLUE-CHECKLIST.md step 49 is open), and a token\'s limits count only for what that token\'s own scope or permissions refuse.')
      && text.includes('Name that wall in the finding, say "not verified" when you can\'t check it from the repository, and give the rank the finding would have without the cap')
      && text.includes('the builder verifies the wall.')
      && text.includes('If nothing outside the hook stops the result, rank it as')
      && text.includes('CRITICAL included.')
      && text.includes("A change that removes, loosens or unwires one of the hook's checks (in its code, its `.claude/settings.json` entry or a deny rule), makes the hook let a command through when it errors or can't read it, or adds a new way to run a guarded command around it, is not a way past it, and keeps its rank."),
      `${name} carries the D-138 cap, its walls, the uncapped rank, the no-wall fallback and the weakened or fail-open hook exclusion`);
  }
  assert(blocks.every((b) => {
    const last = b.indexOf('a finding that meets the CRITICAL definition is CRITICAL whatever the check says.');
    return last !== -1 && b.includes('One exception to that last sentence:') && last < b.indexOf('**A way past a hook');
  }),
    'the shared block states the cap as the one exception to "CRITICAL whatever the check says"');

  const decisions = fs.readFileSync(path.join(repoRoot, 'docs', 'DECISIONS.md'), 'utf8');
  assert(decisions.includes('## 2026-12-16: rank hook escapes by what still stops them (D-138)')
    && decisions.includes('already blocks the result?": "1. Yes" (2026-12-14)')
    && decisions.indexOf('## 2026-12-16: rank hook escapes') < decisions.indexOf('## 2026-12-11:'),
    'docs/DECISIONS.md records D-138 newest first, with Blue\'s words and the date');
}

// D-173 (Blue, 2026-12-22: "Yes, start both"): the run that clears a PR is a full, fresh look with
// facts from scripts/pr-facts.js; a pause names every routine that starts work.
{
  const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8');
  const flatOf = (t) => t.replace(/\s+/g, ' ');
  const agents = flatOf(read('AGENTS.md'));
  const reviewer = flatOf(read('.claude', 'agents', 'pr-reviewer.md'));
  const dec = read('docs', 'DECISIONS.md');
  assert(agents.includes('**The run that clears a PR is a full, fresh look** (D-173; Blue, 2026-12-22: "Yes, start both")')
    && agents.includes('the whole diff on the final head, by an agent that saw no earlier run and none of the builder\'s reasoning')
    && agents.includes('It replaces the last delta run, within the caps: run 1, which gets the same facts, clears a PR when it leaves nothing open; a clean delta run is followed by the final run, and the last run allowed is always one, never an extra; the one extra delta run after it ("One small last fix") may clear the PR.')
    && agents.includes('Earlier findings reach it only as the TLDR\'s answers.')
    && agents.includes('A commit that only merges `main` keeps it unless `main` changed a file the PR changes')
    && agents.includes('It applies wherever a PR is marked ready or ready again, and beside a sensitive PR\'s final security check.')
    && agents.includes('A finding from its five questions blocks only for what Blue or a worker would notice within a week and the TLDR doesn\'t tell him; a high or security finding keeps its rule'),
    'AGENTS.md "The review loop": the clearing run is full and fresh, inside the caps, wherever a PR is marked ready (D-173)');
  assert(agents.includes('**Later runs check only the fixes, except the last.**'), 'delta runs stay between run 1 and the final run');
  assert(agents.includes("`node scripts/pr-facts.js <PR>` from `main`'s copy")
    && agents.includes("if the script fails or prints nothing, `NOT READY: facts not read (<its FAILED line>)`)")
    && reviewer.includes('**No facts, no final run.**'), 'the facts come from main\'s copy of the script, and missing facts stop the final run');
  assert(flatOf(read('docs', 'SWEEPER.md')).includes('but was a delta run, or `main` changed a file the PR changes since its final run: run the final run before marking ready (AGENTS.md "The review loop", D-173')
    && flatOf(read('docs', 'SWEEPER.md')).includes('unless no run is left: then finish as AGENTS.md "One small last fix" and "Merging `main`" say.'),
    'the sweeper\'s Job E runs the final run before marking a PR ready');
  assert(agents.includes('or `main` changed a file the PR changes after its final run (then a new final run; with no run left, `NOT READY: review cap reached (final run needed after a main merge)`)')
    && agents.includes('or the final run as "Merging `main`" says,')
    && flatOf(read('docs', 'SWEEPER.md')).includes('or `main` changed a file the PR changes after its final run (then Job E\'s final run, D-173')
    && flatOf(read('docs', 'SWEEPER.md')).includes('the diff saved to a file and the facts (`node scripts/pr-facts.js <PR>` from `main`\'s copy; D-173)')
    && flatOf(read('docs', 'CODEX-BUILDER-LANE.md')).includes('or changed a file the PR changes after its final run, D-173)'),
    'a main merge that changes a file the PR changes after its final run needs a new final run, in AGENTS.md, the sweeper and the Codex lane; run 1 gets the facts (D-173)');
  assert(reviewer.includes('## The final run: one full, fresh look') && reviewer.includes('**Read the TLDR\'s claims last.**')
    && reviewer.includes('A ticked box, a "done" or a passing-test line is a claim, not evidence')
    && ['**Is it plugged in?**', '**Did it keep its promises?**', '**Does it still fit today?**', '**What happens with real data at real size?**', '**What did nobody ever try?**'].every((q) => reviewer.includes(q))
    && reviewer.includes('it exists; it is substantive (not a stub or a placeholder); it is wired (something imports and calls it); data flows through it')
    && reviewer.includes('the path of a file holding `node scripts/pr-facts.js <PR>` for that head. You are a fresh agent: you get no earlier run\'s findings and none of the builder\'s reasoning.')
    && reviewer.includes('**The questions come first, not instead.**') && reviewer.includes('the final run must find at least what a run 1 would')
    && reviewer.includes('Run 1 answers the five questions too'),
    'pr-reviewer.md has the final run: claims last, five questions, the four levels, facts from the script (D-173)');
  for (const [lic, who] of [['MIT-get-shit-done.txt', 'Lex Christopherson'], ['MIT-BMAD-METHOD.txt', 'BMad Code, LLC'], ['MIT-spec-kit.txt', 'GitHub, Inc.']]) {
    assert(read('LICENSES', lic).includes(who) && reviewer.includes(`LICENSES/${lic}`) && read('THIRD-PARTY-NOTICES.md').includes(`LICENSES/${lic}`),
      `the borrowed text's licence ${lic} is in LICENSES/, named in pr-reviewer.md and THIRD-PARTY-NOTICES.md`);
  }
  assert(/bdcaab2c752d9a33a1a1ca9acf3a3c81fb991815/.test(reviewer) && /8ab4695d53138a554fb473030fd11cfb47c6dafc/.test(reviewer) && /571736d35db0f0611f2faf90bc0703f2eb632670/.test(reviewer)
    && read('docs', 'decisions', 'OSS-pr-review.md').includes('### Borrowed text'), 'each borrowed part is pinned to a commit and recorded in docs/decisions/OSS-pr-review.md');
  assert(fs.existsSync(path.join(repoRoot, 'scripts', 'pr-facts.js')) && fs.existsSync(path.join(repoRoot, 'app', 'pr-facts.test.js')), 'scripts/pr-facts.js and its test exist');
  assert(dec.includes('## 2026-12-22: one full last look on the final version; pause stops every builder (D-173)')
    && dec.split('**D-173: ').length === 2 && dec.includes('"Yes, start both"') && dec.includes('we are clearly missing a step.'),
    'docs/DECISIONS.md records D-173 once, with Blue\'s words');
  assert(!agents.includes('while the all-day runner routine is paused') && !agents.includes('A full stop is both routines paused'),
    'no rule still says pausing the old all-day runner stops the build');
}

process.stdout.write(`\nproject-agents: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
