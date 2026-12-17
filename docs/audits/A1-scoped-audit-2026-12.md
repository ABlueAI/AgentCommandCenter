# A1: scoped audit, 2026-12-16 to 2026-12-19

Plan row A1 (docs/PLAN-1.1.md, "Weekend priority (R1 to R7)"); decision D-130 (docs/DECISIONS.md,
2026-12-11). Blue: "i agree An inventory now, then a scoped audit from 12-16 to 12-19." Its depth:
"exhaustive". Its purpose: "true, we need to audit and cut out slop. thats part of the reason we
need to be exhaustive about it." Fixes it finds go into 1.1 ("Yes, fix in 1.1"); new features wait
for 1.2. Codex reviews this report ("yes, absolutely").

This file is the audit's one report. Each worker run that works A1 adds to it; the finished report
is what Codex reviews and Blue merges.

## Depth check (AGENTS.md "Depth check before plans and new builds")

- **What a top professional would add:** a measured inventory first (sizes, references, what runs in
  CI), so the audit judges the repo against facts, not impressions; one finding per item with
  evidence and a proposed fix; and a clear line between "cut" (git can bring it back) and "decide"
  (needs Blue).
- **Raw material:** the tracked files on `main` (`git ls-files`), CI's workflow and test runners
  (`.github/workflows/ci.yml`, `app/run-tests.js`, `scripts/run-pester.ps1`), the open PR list, and
  the rule and master files.
- **Methods and tools:** reference counts (every tracked file searched for each file's name),
  size measurements, the test runners' own discovery rules, and a read of each area in scope. No new
  tool is installed (a dead-code finder such as knip would need the pin-and-scan step first; the
  audit proposes it only if the manual pass shows it is worth it).
- **Outside evidence:** each finding names the command or file it rests on, so a reviewer can
  re-run it in under 2 minutes; Codex reviews the report (D-130).

## Scope (proposed by this PR; Blue's merge approves it)

Builder's reading of D-130's "scoped" and "cut out slop": the audit covers what makes the repo
heavier to read, run or trust without making Mako better. It leaves to other rows what they already
own, so no two PRs cut the same thing:

- **Not in scope:** trimming the four masters and moving AGENTS.md's long procedures (R7, "Files
  that trim themselves"); the register of rules (R6, "Rule guards"); the dispatcher (R4). The audit
  only notes findings there and hands them to those rows.
- **In scope, one area per pass:**
  1. **Docs.** Historical and unreferenced docs (inventory below), duplicated or stale guidance.
  2. **Tests.** Tests that pin the wording of docs (they break on every trim and test prose, not
     behaviour), duplicated suites, slow or flaky suites.
  3. **Code.** Dead code and unused exports in `app/` and `scripts/`, one-off scripts whose job is
     done.
  4. **Rule files.** docs/RUNNER.md and docs/SWEEPER.md sections whose job the scheduled workers
     replaced (D-129), and rules that say the same thing twice (handed to R6 and R7 where they own
     it).
  5. **Open PRs.** Old drafts waiting on Blue, listed with a recommendation each, for him to close
     or keep (closing one is his call: "Deciding without asking").

## Inventory (2026-12-17, `main` 227df84)

All numbers verified by measurement on `main` 227df84 with the commands named.

**Tracked files** (`git ls-files`): 766. By top folder: `app` 436, `docs` 163, `scripts` 114,
root 12, `.github` 11, `.claude` 11, `agent-roles` 8, `LICENSES` 8, `prompts` 3. All tracked files
under `docs/` total about 4.06 MB (`git ls-files docs | xargs wc -c`).

**Masters and rule files** (`wc -c`, `wc -l`):

| File | Bytes | Lines |
|---|---:|---:|
| docs/DECISIONS.md | 226,196 | 1,084 |
| docs/PLAN-1.1.md | 222,223 | 1,451 |
| BLUE-CHECKLIST.md | 191,221 | 2,322 |
| STATUS.md | 113,135 | 1,275 |
| docs/RUNNER.md | 79,233 | 626 |
| AGENTS.md | 70,218 | 851 |
| docs/SWEEPER.md | 47,997 | 287 |
| docs/CODEX-BUILDER-LANE.md | 17,146 | 163 |
| CLAUDE.md | 1,084 | 20 |

The four masters are R7's; RUNNER.md and SWEEPER.md are in this audit's area 4.

**Historical docs** (AGENTS.md "History" names them historical: read for background, ceremonies not
recreated):

| Group | Files | Bytes |
|---|---:|---:|
| docs/BUILDER-HANDOFF-*.md | 48 | 1,402,653 |
| docs/source-material/ | 17 | 304,196 |
| docs/OSS-PROCUREMENT-*.md (still valid records, AGENTS.md "Engineering rules") | 3 | 272,478 |
| docs/PROTOTYPE-EVIDENCE-*.md | 1 | 68,399 |
| docs/WORK-ORDER-*.md | 9 | 46,571 |
| docs/MERGE-PACKET-v5-stack.md | 1 | 17,131 |
| docs/SESSION-HANDOFF-2026-07-02.md | 1 | 12,887 |
| BLUE-HELM-MASTER-STATUS.md (root) | 1 | 188,926 |
| BLUE-HELM-CHAT-HANDOFF-4.md (root) | 1 | 12,179 |

**Unreferenced docs.** 35 tracked files under `docs/` or Markdown at the root are named by no other
tracked file (a search of every tracked text file for the file's name, with and without its path);
34 of them are Markdown and 33 are handoffs, work orders or packets. The largest:
`docs/BUILDER-HANDOFF-pane-status-admission-budget.md` (71 KB),
`docs/BUILDER-HANDOFF-install-windows-source-tree.md` (34 KB),
`docs/BUILDER-HANDOFF-pester-reachability-exact-match.md` (23 KB),
`docs/WORK-ORDER-v5c2b-retention-reconciliation.md` (20 KB). Also unreferenced:
`docs/assets/s20-aquarium.png` (78 KB) and `docs/audits/codex-tests-2026-11.md`.

**Code and scripts.** No source file in `app/` or `scripts/` is unreferenced: every non-test file
is required or named by another (each of the four that a by-file-name search missed is required
without its extension: `app/page-reader-browser.js` and `app/fence-refusal-log.js` from
`app/main.js`, `app/test-fixtures/renderer-boot.js` from two integration tests,
`scripts/lib/clean-video-scout-pane-text.js` from `app/claude-video-scout-ipc.js`). Dead code inside
files is not measured yet (area 3).

**Tests.** 223 `*.test.js` files under `app/`, all run by `app/run-tests.js`, which finds every
`*.test.js` itself (one listed skip, run through Pester instead). Pester suites are found the same
way by `scripts/run-pester.ps1` (`*.Tests.ps1` under `scripts/`). So no test file is silently left
out of CI. 31 of the `app/` tests name a master or rule file (`git grep -l` for `PLAN-1.1.md`,
`DECISIONS.md`, `BLUE-CHECKLIST.md`, `STATUS.md`, `AGENTS.md`, `RUNNER.md` or `SWEEPER.md`), but
only 13 read one (a `read` call on the file; the other 18 name it in a comment or as a path in a
fixture). Area 2 below sorts the 13.

**Open PRs** (GitHub's REST API, 2026-12-17 about 18:15 UTC): 26 open, 21 of them drafts; 13 carry
`needs-blue`, 10 of those last updated before 2026-12-12 (#134, #169, #170, #226, #342, #402, #544,
#545, #546, #632).

## Findings

Ranked on AGENTS.md's scale. None is a security finding. Each says what to do; "cut" means a later
A1 PR removes or moves it (git keeps it), "Blue" means it needs his word.

- **A1-1 (MEDIUM, docs, cut).** 33 historical handoffs, work orders and packets under `docs/`
  (about 408 KB in all) are named by no other file. Proposed fix: move
  every file AGENTS.md "History" calls historical into one `docs/history/` folder with a one-line
  index, and update AGENTS.md "History" to point there. Their content stays word for word; they
  stop showing up next to live docs in `docs/` listings and searches. Area 1 below gives the set by
  group (80 files) and every live file that names one, so the move can update each in the same PR.
- **A1-2 (MEDIUM, docs, cut).** `BLUE-HELM-MASTER-STATUS.md` (189 KB) and
  `BLUE-HELM-CHAT-HANDOFF-4.md` sit at the root next to the live masters, though AGENTS.md calls
  them historical. Proposed fix: move them with A1-1 (their names are referenced, so the move
  updates each reference).
- **A1-3 (MEDIUM, tests).** Of the 13 tests that read a master or rule file (area 2 below), 4
  pin dated plan and decision text that changes in normal work: `app/plan-build-mode.test.js`
  asserts "S95 is READY" (`row.status.kind === 'ready'`, line 32), so whoever moves S95's row to
  IN PROGRESS or DONE has to edit this test too; `app/composer-plan.test.js` asserts S51's exact
  DROPPED text in docs/PLAN-1.1.md (line 45), and `app/plan-decisions-2026-12-06.test.js` and
  `app/plan-weekend-2026-12-11.test.js` pin rows, order and quotes in the working files. All four
  break when R7 moves DONE or DROPPED rows and old decisions to the masters. Proposed fix (handed to
  R7, since it moves the text): each such check reads the working file and its master together (or
  `scripts/brain.js`'s parser over both), and a status pin is dropped once the row's own PR is the
  record. R7's "item ID in neither file" test then covers what these pins guard.
- **A1-4 (LOW, open PRs, Blue).** 10 `needs-blue` drafts not updated since before 2026-12-12. Area 5
  gives each a one-line recommendation (close, keep, or what it waits for) for Blue's evening
  sitting.
- **A1-5 (LOW, tests).** `app/repo-sanitizer.test.js` keeps an allow-list of historical docs by
  path (`HISTORICAL_DOC`, line 133 on). A1-1's move must update those paths in the same PR, or the
  sanitizer fails CI. Noted so the fix PR plans for it.

## Area 1: docs (2026-12-17, `main` 227df84)

Method (verified by running it on `main` 227df84): for every tracked file under `docs/` and every
Markdown file at the root, list the tracked text files that name it, by its path or, when no other
tracked file shares its base name, by its base name. This report is left out as a referrer. A
reference counts as live only when the referring file is not itself historical, so a handoff named
only by another handoff counts as unreferenced.

**The historical set** (AGENTS.md "History" groups, plus `docs/source-material/`, `docs/WORK-ORDER-*`,
`docs/MERGE-PACKET-*`, `docs/SESSION-HANDOFF-*` and `docs/PROTOTYPE-EVIDENCE-*`, which the inventory
counts with them, and `docs/BLUE-HELM-WORKORDER-2026-07-01.md`, which no group pattern
names): 80 files. 63 of them (about 1.02 MB) have no live reference. 17 are named by a live
file:

| Historical file | Named by (live files) |
|---|---|
| `BLUE-HELM-MASTER-STATUS.md` | AGENTS.md, docs/PLAN-1.1.md, docs/INSTALL-WINDOWS.md, docs/RELEASE-1.0-FOUR-DAY-PLAN.md, docs/AUDIT-test-runner-wiring.md, docs/BACKUP-RECOVERY-EVIDENCE-2026-08-14.md, docs/BRANCHES-2026-10.md, docs/DECISION-RECONCILIATION-release-1.0.md, docs/OSS-PROCUREMENT-backup-recovery.md, docs/OSS-PROCUREMENT-dockview.md, docs/OSS-PROCUREMENT-pane-status.md, docs/decisions/OSS-composer.md |
| 14 `docs/BUILDER-HANDOFF-*.md` and `docs/PROTOTYPE-EVIDENCE-pane-status-claude-hook.md` | `app/repo-sanitizer.test.js` (its `HISTORICAL_DOC` allow-list, A1-5) for 12 of them; also docs/INSTALL-WINDOWS.md, docs/OSS-PROCUREMENT-backup-recovery.md, docs/OSS-PROCUREMENT-pane-status.md, docs/DECISION-RECONCILIATION-release-1.0.md, docs/AUDIT-app-gate-reliability.md, and two code comments (`app/main.js` names `BUILDER-HANDOFF-fence-completion.md`; `app/pane-status/pane-status-runtime-shim.js` names `BUILDER-HANDOFF-pane-status-production.md`) |
| `docs/source-material/.../BLUE-HELM-PROGRESS-MAP-7-1-2026.docx` | docs/PLAN-1.1.md |

So the A1-1 move touches, besides the moved files: `app/repo-sanitizer.test.js`, two code comments,
the live docs in the table, docs/PLAN-1.1.md (R7's) and AGENTS.md "History" (a rule file: 5 review
runs and the security reviewer). Recommended: one move PR after R6 merges (R6 also edits AGENTS.md), or folded
into R7, which edits AGENTS.md and the plan anyway; the move changes paths only, never content.

**A1-6 (MEDIUM, docs, cut).** Ten live-looking docs are finished 1.0-era records that AGENTS.md
"History" doesn't name, so they sit beside current guidance with nothing saying they are done:

| File | Why it is a record, not guidance |
|---|---|
| `docs/MERGE-GATE.md`, `docs/PROJECT-STATE.md`, `docs/RELEASE-1.0-FOUR-DAY-PLAN.md` | Each starts "HISTORICAL since 2026-10-17" |
| `docs/DECISION-RECONCILIATION-release-1.0.md` | Dated 2026-08-12, "This record authorizes no implementation" |
| `docs/BRANCHES-2026-10.md` | "This file is a record only" (2026-10-18) |
| `docs/handoff/GPT-BRIEFING-2026-10-17.md`, `docs/handoff/FINISH-1.0.md` | One-time handoffs of 2026-10-17 |
| `docs/AUDIT-test-runner-wiring.md`, `docs/AUDIT-SCOPE-environment-deployment.md` | Audits of 1.0-era commits; the test runners now find every suite themselves (inventory, "Tests") |
| `docs/AUDIT-app-gate-reliability.md` | Still says "Status: **OPEN**" (opened 2026-08-21), with AGR-1 and AGR-2 "OPEN" |

Proposed fix: move them with A1-1 into `docs/history/`, and list them in its index. AGR-1 and
AGR-2 are tracked nowhere else (verified 2026-12-17: GitHub issue search for "AGR-1" and "app-gate"
finds no issue for them, and `git grep` finds them only in this audit, docs/AUDIT-app-gate-reliability.md and three historical handoffs),
so the move PR first files one issue for them, or records that the E2E harness they describe is
gone (area 3 checks). `scripts/merge-gate.ps1`
still names docs/MERGE-GATE.md; area 3 checks whether that script still runs anywhere.

**A1-7 (MEDIUM, docs, rule files).** `docs/COMMANDER.md` describes the H1 commander (plan row S67)
as the one that "runs the build from Blue's always-on H1 PC", with no note that D-129 marked S67
`DROPPED` and replaced it with the scheduled workers (docs/PLAN-1.1.md line 23). AGENTS.md "Who does
what" also still describes the commander as running the build, and is the source of the stale
claim. Five tests read COMMANDER.md's wording (`app/commander-prompt.test.js`,
`app/project-agents.test.js`, `app/runner-proposal.test.js`, `app/sweeper-resume.test.js`,
`app/plan-decisions-2026-12-06.test.js`); `app/plan-weekend-2026-12-11.test.js` only checks that
the plan names it. Proposed fix: hand to R7 (it shortens AGENTS.md "Who does
what") with area 4 (RUNNER.md and SWEEPER.md against D-129): the AGENTS.md line says the workers
build and the commander is dropped; COMMANDER.md gets a one-line "dropped by D-129" banner and moves
to history once no test reads it.

**A1-8 (LOW, docs).** `docs/SCHEDULE-1.1.md` was last changed 2026-12-06 (`git log -1`) and says
nothing of the weekend priority, the build pause (D-128) or its end (D-150), yet two tests read it
(`app/project-agents.test.js` line 226, `app/commander-prompt.test.js` line 111). Its estimates are
planning guesses by its own words. Proposed fix: a one-line note at its top that docs/PLAN-1.1.md's
order wins and the dates were set before D-128; or, if Blue no longer uses it, a move to history
with those two tests' checks pointed elsewhere (Blue: does he still read it?).

**A1-9 (LOW, docs).** Two unreferenced live files: `docs/assets/s20-aquarium.png` (78 KB, named
by no doc; S20's doc could show it, or it goes) and `docs/audits/codex-tests-2026-11.md`, the one
November Codex audit that STATUS.md (lines 751 to 757) doesn't list beside its siblings
`codex-main`, `codex-renderer` and `codex-ci`. Proposed fix: a pointer from docs/audits' siblings or STATUS.md's
next status PR (the sweeper's, since only it edits STATUS.md).

No duplicated live guidance was found beyond A1-7: docs/AUTHORITY-LEVELS.md maps AGENTS.md's levels
to Mako's selector rather than restating them, and docs/SWEEPER-STORED-PROMPT-2026-12-01.md says
itself that it is a record the sweeper never reads (docs/SWEEPER.md line 19 agrees).

## Area 2: tests that read master and rule files (2026-12-17)

The 13 that read one, by what they check (a read of each file's asserts):

| Kind | Tests | Verdict |
|---|---|---|
| Structure a program needs | `app/brain.test.js` (masters parse, citations resolve), `app/e2e-cut-checks.test.js` (each cut check is named in the checklist), `app/composer/threat-model.test.js` (a named row exists and isn't DONE) | Keep. R7 points them at working file plus master. |
| Rule wording that protects a rule | `app/project-agents.test.js`, `app/runner-proposal.test.js`, `app/commander-prompt.test.js`, `app/pr-template.test.js`, `app/decided-item-form.test.js`, `app/sweeper-resume.test.js` | Keep until R6's register tests the rules by reference; then hand each pin to the register entry it guards (R6, R7). `project-agents` (279 string checks) and `runner-proposal` (149) are the largest. |
| Dated plan or decision text | `app/plan-build-mode.test.js`, `app/composer-plan.test.js`, `app/plan-decisions-2026-12-06.test.js`, `app/plan-weekend-2026-12-11.test.js` | A1-3. |

Counts of string checks are `grep -c` of `includes(`, `match(` and `indexOf(` per file, a rough
size, not a count of asserts.

## Area 3: code, first pass (2026-12-17, `main` 227df84)

Method: every name a non-test file under `app/` or `scripts/` exports was searched for in every
other tracked `.js`, `.html`, `.ps1` and `.cmd` file (a script run on `main` 227df84). 352 exported
names are used by no other non-test file: 276 are used only by tests, which is how this repo tests
pure functions, and 76 by nothing outside their own file (mostly constants also used inside it).
Neither is slop on its own. The files whose only exports have no non-test user are the real
candidates, read one by one:

- **A1-10 (LOW, code, keep).** `app/commander-read.js` (7.7 KB) is S67's "commander's one GitHub
  read", run by hand on H1 (its header). D-129 dropped S67 and no app file calls it yet, but it is
  not dead code: R5 (DONE, #675) specifies that the Composer's one READY TO MERGE list reuses it
  (docs/PLAN-1.1.md line 268; docs/COMPOSER-V1.md line 427), S80's row reuses its "paging, filters
  and error codes" (docs/PLAN-1.1.md line 353), and `app/composer-plan.test.js` line 94 pins that.
  Like A1-11 and A1-13, it is built ahead of S80. Proposed fix: none to the file; A1-7's fix
  rewords its header from "the commander's read" to the reader S80 reuses. (Run 1 of this PR's
  review corrected an earlier "cut" here.)
- **A1-11 (LOW, code).** `app/merge-history.js` (15 KB, S62, merged in #288 on 2026-11-27) builds
  the merged-work history store, but no app file calls `createMergeHistoryStore` yet: only its test
  does (no open PR changes it either, checked on #311, #500 and #540). It is data built ahead of the
  brain tab that will read it, not dead code; noted so the brain tab's row wires it or the row says
  when.
- `app/licence-policy.js` is likewise test-only by design (S57: "pure functions, no I/O", fed by
  `app/third-party-notices.test.js`), so it is a CI check, not slop.
- The Composer's modules (`app/composer/`) are reached from `app/composer/startup.js`, which
  `app/main.js` requires; a whole-graph reachability check from the app's entry points needs a
  proper module-graph tool, since several renderer and Composer files are loaded by built paths a
  text search can't follow. The next area 3 pass reads them file by file.

**A1-12 (MEDIUM, plan data).** 21 rows in docs/PLAN-1.1.md still say `IN PROGRESS (#n)` though PR
#n is merged (verified 2026-12-17 with GitHub's REST API for each): S03 #54, S04 #84, S05 #49,
S06 #121, S13 #115, S14 #253, S19 #321, S20 #322, S31 #152, S34 #157, S40 #256, S47 #365, S62 #288,
S69 #302, S74 #423, S76 #455, S77 #490, S78 #499, S79 #512, S83 #646, S85 #460. Each lands in the
brief's "Active plan rows" every session, so the brief lists finished work as active, and R7's trim
can't move them (it moves only DONE or DROPPED rows). Some may be split rows whose other half is
still open (not verified per row). Proposed fix: one small plan PR that checks each row's "done
when" against its merged PR and sets DONE (#n) or names what is left; then R7's trim moves them.

## Area 3: code, second pass (2026-12-17, about 20:00 UTC, `main` 227df84)

Method: a module graph of the 190 tracked non-test `.js` and `.html` files under `app/`, following
`require()`, `import`, `<script src>` and `path.join(__dirname, ...)` literals, walked from the
app's six entry points (`app/main.js`, `app/preload.js`, `app/renderer/index.html`,
`app/run-tests.js`, `app/ensure-electron-binary.js`, `app/dockview-tripwire.js`). 148 are reached.
Of the 42 that aren't, each was read for how it is loaded:

- **Reached another way (7):** `app/renderer/dockview-fit-policy.js`, `dockview-panel-policy.js`
  and `dockview-prototype.js` are loaded by name from a list in `app/renderer/app.js` (line 1087
  on), which a text graph can't follow; `app/composer/replay/replay-cli.js` (with `replay.js` and its
  two fixtures) is a by-hand tool documented in docs/COMPOSER-REPLAY.md.
- **Test and CI infrastructure (20):** the three app harnesses (`aquarium-`, `dockview-`,
  `shell-nav-app-harness.js`, with the bootstrap harness's `.js` and `.html`), everything under
  `app/e2e/` (run by `.github/workflows/ci.yml`), `app/test-fixtures/renderer-boot.js`,
  `app/test-helpers/run-async-suite.js` and `app/composer/recovery-kill-child.js` (a child process
  `recovery.test.js` starts). Not slop.
- **Test-only by design, already noted (3):** `app/licence-policy.js`, `app/merge-history.js`
  (A1-11), `app/commander-read.js` (A1-10).
- **The Composer's dispatch side (12), A1-13 below.**

`scripts/` (every `.js`, `.ps1`, `.cmd` and `.sh` file not a test): each was searched for by name in
every tracked file outside the historical docs (AGENTS.md "History", `docs/source-material/` and
the audits). Every one is named by a live file; the ones named only by Markdown and their own
tests are A1-14 and A1-15.

- **A1-13 (LOW, code).** 12 files under `app/composer/` (about 181 KB: `dispatch-server.js`,
  `worker-server.js`, `dispatch-pipe.js`, `dispatch-shim.js`, `dispatch-policy.js`, `adapters.js`,
  `codex-review.js`, `lane-watch.js`, `receipt-hook.js`, `receipt-store.js`, `send-path.js`,
  `stand-in-server.js`) are reached only from their tests: `app/main.js` loads
  `composer/startup.js` (which loads `event-log.js` and `recovery.js`), `safe-phrase.js` and
  `windows-hello.js`, and nothing else in `app/composer/`. They are S77, S78 and S83's merged work
  (#490, #499, #646), built ahead of S80, the Composer pane that wires them, which is `NEEDS BLUE`.
  Like A1-11, this is built-ahead code, not slop. The risk is drift: until S80 the dispatch server
  runs in no e2e test or live app, so a change elsewhere that breaks its contract shows only in its
  own unit tests. Proposed fix: S80's row names these 12 files as the ones it wires, and its
  acceptance includes one e2e start of the dispatch server from `app/main.js`; if S80 moves to 1.2,
  the row says so, so these files aren't later read as dead.
- **A1-14 (MEDIUM, code, Blue).** `scripts/merge-gate.ps1` (44 KB), `scripts/lib/merge-gate-plan.ps1`
  and `scripts/merge-gate.Tests.ps1` (about 105 KB together) are Merge Gate v1, the 1.0-era helper
  that performs a local `git merge --no-ff` after a typed confirmation. Since the 2026-10-17 rules,
  Blue merges on GitHub (AGENTS.md "How work flows" step 6); no workflow, app file, rule file or
  other script runs it, and only `.gitignore` (its `.merge-gate/` folder), docs/MERGE-GATE.md and
  historical docs name it (`git grep`, `main` 227df84). Its Pester suite still runs in CI on every
  PR. Proposed fix: once Blue confirms he no longer runs it on his PCs (not verified: no repo file
  can show that), remove the script, its lib and test and docs/MERGE-GATE.md in one PR, and keep the
  `.merge-gate/` line in `.gitignore`: docs/OSS-PROCUREMENT-backup-recovery.md line 153 records a
  real `.merge-gate\` folder of human-authored plans on Blue's PC, and without the ignore line an
  agent pane's `git add -A` there could commit it to this public repo (hard rule 5). The line goes
  only once Blue confirms that folder is gone from every PC; and update docs/AUDIT-test-runner-wiring.md, which lists its Pester gate.
- **A1-15 (LOW, code, Blue).** Three by-hand tools are documented only in historical docs, so A1-1's
  move would leave no live file telling Blue they exist: `scripts/backfill-video-scout-manifests.ps1`
  (a one-shot backfill of manifests into pre-V5a Video Scout run folders; with its lib and tests,
  about 48 KB), `scripts/video-scout-retention-sweep.ps1` (the manual media retention sweep) and
  `scripts/pane-status-chain-perf.js` (the pane-status timing harness). Proposed fix: cut the
  backfill once Blue confirms his PCs' old runs are backfilled or no longer kept; give the other two
  a line each in a live doc (`app/README.md` or a "Tools" list) in A1-1's move PR.

## Area 4: RUNNER.md and SWEEPER.md against D-129 (2026-12-17, about 20:05 UTC, `main` 227df84)

Method: docs/RUNNER.md (79 KB) and docs/SWEEPER.md (48 KB) searched for D-129, D-133, D-139, D-150,
the workers, the commander (S67), the H1 ticks, the lanes and the full-tilt dates, and each hit
read in its section. Neither file names D-129, D-139, D-150 or the scheduled workers. The plan
already hands part of this to R4 (docs/PLAN-1.1.md, "Rule files still to follow", line 280: the
override 8 end date, AGENTS.md "Who does what" and docs/COMMANDER.md), and R4 (#674) is a draft at
its review cap, so these stay open until it or a smaller PR lands.

- **A1-16 (MEDIUM, rule files).** docs/RUNNER.md's opening rules still read as if the runner
  builds when it is on: "Item 1 of the 2026-12-01 rules below ('stays off') no longer holds while
  D-108 has the runner on" (lines 32 to 33), and item 1 keeps it off "until a plan row is due for it"
  (line 39). D-129 replaced its hourly build role with the scheduled workers (the evening digest
  stays), and nothing in the file says so; a runner fire reads this file, not the plan. Line 42
  still says "once S67 runs, the commander", though S67 is dropped. Line 32 says the daily main
  chat removes override 8 from the stored prompt after 2026-12-16 "and records the read-back here";
  no such read-back is on `main` (not verified whether the stored prompt changed: a cloud session
  can't read it). Proposed fix: one opening paragraph, "Since 2026-12-11 (D-129) the runner doesn't
  build; the scheduled workers do; its evening digest stays (D-133)", the S67 clause cut, and the
  override 8 read-back recorded by whoever removes it. Goes with R4's rule-file follow-ups, or a
  small PR of its own if R4 stays held.
- **A1-17 (MEDIUM, rule files, Blue).** "Pause for a night" (docs/SWEEPER.md line 63) pauses two
  routines, the sweeper and the all-day runner, and tells Blue to tell the commander "stop". Since
  D-129 the build runs in the three "Mako worker" routines (and D-139 moved the H1 ticks to cloud
  routines), which that answer doesn't name, so following it word for word leaves the workers
  firing every hour; the commander it names is dropped. AGENTS.md "Deciding without asking" has the
  same gap ("A full stop is both routines paused"). Proposed fix: the pause and resume steps list
  every Mako routine by name (sweeper, runner, workers A to C, and the D-139 routines), and the
  commander lines go; the AGENTS.md sentence goes with R7's rewrite of that section. A pause rule
  is Blue's to word (he set it on 2026-12-03), so this is a recommendation for his sitting.
- **A1-18 (MEDIUM, rule files).** The workers and the sweeper's Job E both do "the remaining
  builder steps" on a PR whose builder has ended, and neither names the other. They keep apart only
  by the 20-minute window and the runner-lock marker (docs/SWEEPER.md line 223); the worker prompt
  skips the same two, but sets no lock and posts its claim ("Worker <X> takes this run") only just
  before its first push. Until that comment, a worker's reading and review time is invisible to
  the sweeper and to the other workers (this run: about 15 minutes from start to its claim on
  #704). Proposed fix, for docs/WORKER.md (R4): a worker writes a runner-lock marker (or its claim
  comment) when it picks a PR, before any work, and docs/SWEEPER.md's Job E names the workers as
  builders whose live lock it respects.

## Area 5: old `needs-blue` drafts (2026-12-17, about 19:10 UTC)

The 10 from A1-4, each with the open ask (the latest "needs Blue" comment or TLDR line, read on
GitHub's REST API that time; `ABlueAI` has answered none of them since) and a recommendation for
Blue's evening sitting. Closing one is his call ("Deciding without asking"); these are
recommendations only, builder's reading.

| PR | Waits on | `main` | Recommendation |
|---|---|---|---|
| #134 S24, HighLevel watcher (opened 2026-10-28) | One design choice, asked 2026-10-28 | conflicts | Close, and re-open from `main` when S24 is next; seven weeks of drift make a rebuild cheaper than a merge. |
| #169 Agent account safety (2026-11-11) | `main` conflict in AGENTS.md and BLUE-CHECKLIST.md; its rules overlap R6's register | conflicts | Close; R6 (#676) now carries the rule guards. Anything R6 lacks goes to an issue. |
| #170 S35, mako-token and gh shim (2026-11-11) | A sensitive fix in `account-guard.js` and review runs past its cap | conflicts | Keep only if Blue wants S35 in 1.1; otherwise close and move S35 to the 1.2 queue (a plan change). |
| #226 Runner refresh (2026-11-24) | Removing 6 test pins (only Blue may) | conflicts | Close: D-129's workers replaced the runner's build role, and R4 rewrites the routing. |
| #342 Fix #279, required check sources (2026-11-27) | Blue confirming a repository setting | blocked | Keep: a two-minute answer on its 2026-11-27 comment finishes it. |
| #402 S73, agent-list redesign (2026-12-03) | `main` conflict in `app/renderer/app.js` and an e2e file | conflicts | Keep if S73 stays in 1.1; Blue's word lets the next worker merge `main`. |
| #544 D-118 answers (2026-12-09) | Where the supervisor tick's prompt lives on H1 | blocked | Close or cut to what still holds: D-139 retired the H1 ticks for cloud routines, so the H1 question is moot (builder's reading). |
| #545 Fix #389, Web Scout WebSearch (2026-12-09) | `main` conflict in `app/main.js` and three tests | conflicts | Keep; Blue's word lets the next worker merge `main` (a sensitive area, so it can't without it). |
| #546 Fix #422, delete own one-off routines (2026-12-09) | Blue's own answer on #422 (relayed via D-118, not verified) | blocked | Keep; it needs his one-line answer on #422. |
| #632 Fix #626, IPC gate test strip (2026-12-10) | One more review run for Codex's P2 | blocked | Keep; "one more run on #632" finishes it. |

Mergeable states are GitHub's `mergeable_state` ("dirty" written as "conflicts").

## Next passes (each a worker run, in this order)

1. Area 1: done ("Area 1" above).
2. Area 2: done ("Area 2" above); its fixes go to R7 (A1-3).
3. Area 3: done (first and second pass above, A1-10 to A1-15).
4. Area 4: done ("Area 4" above, A1-16 to A1-18).
5. Area 5: done ("Area 5" above).
6. The fixes that need no decision from Blue, as their own small PRs, each citing its finding here;
   then Codex's review of this report.

If the window ends before every area is done, the report says what moved and why (the row's
"done when").
