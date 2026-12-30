# Mako 1.1: plan (99 sessions, 93 active)

Drafted 2026-10-17 by Claude for Blue. Approved when the PR that adds it is merged. Changes only through
`plan-change` PRs (rules below).

**Latest change (2026-12-24; PR #837, "Brain tab: hide the shark", proposed, pending Blue):** 🔴 the
stage view switch joins 1.1 inside row S18 (the brain tab): a picker on the brain tab that shows the
shark with its stars and glow, the stars and glow alone, or the stars alone, remembered after a
restart. Blue, 2026-12-19: "I would also like the ability to turn the shark invisible and just have
it be the stars and glowing light, or just stars."; 2026-12-23: "i need the ability to hid the shark
as i understand that is entirely cosmetic for the most part but i need to be able to see the brain and
how it works", and, on adding the switch to the plan, "yes to Q38, Q39, Q40". The 1.2-queue item
from PR #500's follow-ups keeps only the still shark while idle; its off switch is this one, on the
brain tab rather than in Settings. Merging that PR approves it.

**Earlier change (2026-12-22; proposed, pending Blue):** 🔴 the aquarium leaves 1.1
(docs/DECISIONS.md, 2026-12-22, D-163; Blue, 2026-12-21: "for now, I don't see any reason we need to
have it"). The aquarium part of row S20 moves to the 1.2 queue as "aquarium, with a purpose of its
own"; S20 keeps only removing the old layout, which waits for S18, S19 and Blue's 2 working days on
the new layout. The aquarium code already merged (PR #322) stays in the app with its tab hidden (issue
#728). Also: the Composer pane (S80) does not wait; Blue approved its role
notes and test tasks on 2026-12-07 (D-124), it has started (PR #733) and waits for nothing from him,
and Fable is not used this week (D-164; Blue, 2026-12-22, on this PR: "The Composer does not wait"). A new row S98, the star map on the shark
(D-166). And a 1.2-queue question: should the Composer take over the main chat's role (D-165)?
Merging this PR approves it.

**Earlier change (2026-12-18; PR #713, proposed, pending Blue):** 🔴 a new security row and
the follow-ups to PR #500 (docs/DECISIONS.md, 2026-12-18, D-161; Blue, asked whether to open this
PR: "Yes, start it"). New row S97, "Worker words held back from the Composer": the half of S92's
FIDES port that PR #651 leaves out, so the Composer gets only fixed facts from a worker's report
and the words stay behind S92's stored reference for Blue to read. It is in 1.1 as a known
security gap (🤖 Claude decided), in lane A right after S92 (S93 now waits for it), and S80 and S86
wait for it ("S97 details"). PR #500's follow-ups (🤖 Claude decided, each movable on this PR): a
plain "Failed" task state and connecting or deleting the plan card (with the plan's assumptions)
go into S80; Allow once through Claude Code's `PermissionRequest` hook (issue #320) and a still
shark with an off switch go to the 1.2 queue; the question-card click check is an issue in 1.1
(issue #716, with #714 and #715 from the same review).
Merging PR #713 approves it.

**Earlier change (2026-12-17; PR #695, proposed, pending Blue):** 🔴 the Mako 1.1 build pause
ends (docs/DECISIONS.md, 2026-12-17, D-150; Blue: "End the pause now: yes. Let R4, R6 and R7 finish
alongside the build, and keep the three protections."). Builders may take `READY` plan rows and
issues again; R4 (the dispatcher, #674), R6 (the rule guards, #676) and R7 (files that trim
themselves) finish alongside the build, not before it ("Weekend pause" below). The builders stay
the scheduled workers and cloud sessions; the all-day runner's hourly build, the H1 commander, the
H1 supervisor ticks and the 4:07 changeover stay replaced and off. Build order (🤖 Claude decided):
a builder first moves forward an open 1.1 draft it can move before starting a new row (a draft
waiting on Blue, a merge, its Needs or a review cap doesn't hold new rows, and R4's and R6's PRs
don't count), each row keeps its Needs, and lane A's rows still go one at a time. The three protections Blue kept restate rules already in
force; no rule, test or review is loosened. Merging PR #695 approves it.

**Earlier change (2026-12-11; PR #671, approved: Blue merged it on 2026-12-11):** the weekend's top priority
(docs/DECISIONS.md, 2026-12-11, D-128 to D-137). 🔴 The Mako 1.1 build (plan rows and issues) was
paused for the weekend, until the work to fix how the build runs is settled ("Weekend pause"
below; D-150, Blue's word of 2026-12-17, ends it once PR #695 merges). New weekend rows R1 to R7 and the scoped audit A1 (2026-12-16 to 2026-12-19), in their own
table, "Weekend priority (R1 to R7)". Three scheduled worker routines replace the all-day runner's
hourly build role (S04; its evening digest stays), the H1 commander (S67, now `DROPPED`), the H1
supervisor ticks, the 4:07 lane changeover and the lanes' self-reminder routines (D-129); the PR
sweeper and the evening digest stay until the dispatcher (R4) has run for a week (D-133). Full
tilt ends on 2026-12-12 at 23:59 Eastern, not 2026-12-16 (D-131). Fixes the audit (A1) finds go into
1.1 despite the scope freeze (D-130; "Mako 1.1 scope", "Added after the freeze"). Merging PR #671
approves it.

**Change (2026-12-17, reworked 2026-12-22; PR #699, proposed, pending Blue; placed below the
2026-12-11 note so it merges alongside PR #695's new note above):** 🔴 connected apps move into 1.1
(docs/DECISIONS.md, 2026-12-22, D-172; Blue, relayed by his main chat: "we are moving the
connectors into 1.1 now"). Two rows, both sensitive and High: S96, "Apps off
everywhere, and the apps pane" (issue #697), and S99, "App choice, tool list and guard". The
per-project choice of apps leaves the 1.2 queue with them. Turning apps on by command, a payments
pane, and Stripe, GoHighLevel and Shopify stay later. The OSS record is
docs/decisions/OSS-connector-profiles.md. Merging PR #699 approves it.

**Earlier change (2026-12-09; PR #541, proposed, pending Blue):** build modes with a guaranteed end
(docs/DECISIONS.md, 2026-12-08, D-117). One new row, S95 "Build mode switch": per-repository modes
off, steady and full tilt, each setting how many lanes run, how far they build ahead, bundling, the
PR sweeper's schedule and the usage target. Off and full tilt can't be set without an end date and
drop to steady at it; a switch sits next to Pause all, and the Composer's dispatch reads the mode
before starting any lane. Claude Squad's pattern, not its code (docs/decisions/OSS-build-mode.md,
PATTERN-MINE). 🔴 Proposed for 1.1, last in lane A (Needs S77, S78 and S94): the freeze's default
is the 1.2 queue, so merging PR #541 is Blue's word that it is in 1.1. Details: "S95 details".
Merging PR #541 approves it.

**Earlier change (2026-12-06; PR #423, proposed, pending Blue):** automated testing joins 1.1
after the scope freeze, on Blue's word ("we need that in 1.1 ... Manual testing is just not an
option at this point."; docs/DECISIONS.md, 2026-12-06, D-103). One new row, S74: (a) S72's E2E job
on GitHub's Windows runners covers the PC checks Blue cut on 2026-12-01 (D-095, issue #388) as far
as a runner can; (b) a sandboxed test lane, on a disposable Windows machine and never Blue's own
Windows account, covers what CI can't (a real microphone, Claude sign-in, real hooks, H1's tasks).
PR #423 builds (a) and writes the design for (b) ("S74 details"). Merging PR #423 approves it.

**Earlier change (2026-12-06; PR #439, proposed, pending Blue):** Blue's later decisions of
2026-12-06 (docs/DECISIONS.md, D-105 to D-113). 🔴 The brain comes first, over everything: new rows
S89 (one sorting pass by topic over about 3 months of notes, first after S48 and step 56) and S90
(basic-memory's MCP server and local search by meaning on a US-made model), placed right after S48.
🔴 Two scope-freeze exceptions on his word: the claim check (S91: V4c, Codex cross-checks every claim
that reaches Blue, a weekly sample of 20; it reopens D-104's "No" for V4c and re-scout item 12) and
injection defenses (S92 to S94: trusted and untrusted data tags, a FIDES port since D-126; LLM Guard; Spotlighting; they wait on the OSS
scout PR). The OSS stocktake's attack-run and CI-scanner rows become S87 and S88. S86 is one working
day of 8 to 10 hours after a Brain day (checklist step 104), and covers S49's VM trial. S60 is
folded into S28, built from Blue's "Lessons learned (draft)" note, which a local session supplies.
Codex builds and reviews through 2026-12-31 (S26). Details and depth checks: "S87 to S94 details".
Merging PR #439 approves it.

**Earlier change (2026-12-06; PR #424, proposed, pending Blue):** Blue signed the Composer v1 scope
on 2026-12-06 (docs/DECISIONS.md, D-104). New docs/COMPOSER-V1.md is the spec, and S51 is split into
twelve build rows, S75 to S86 (contracts and stand-in server; event log and restart recovery;
dispatch server and checks; worker receipts; the safe phrase; the Composer pane; brain-tab
conversation and plan card; "What Mako knows" and Topics; Codex review lane; morning brief and
evening summary; the "good v1" harness; acceptance): S75 to S85 built by Claude, S86 Blue's
acceptance, with their ground rules and order in "S51 details". 🔴 S50's prototype day is no longer a gate: it is folded into S86's
acceptance, which reopens Blue's 2026-11-16 decision. S49 no longer gates the Composer; S71 is
`READY` now that its spec is in the repo; S64 waits on S86 instead of S50. Merging PR #424 approves
it.

**Earlier change (2026-12-03; PR #402, proposed, pending Blue):** the control room's agent-list
redesign joins 1.1 after the scope freeze, on Blue's word (asked "Go ahead with the agent-list
redesign in 1.1 and phone access in 1.2?", he answered "yes"; docs/DECISIONS.md, 2026-12-03). One
new row, S73: the list is grouped by status ("Needs you", then "Working", then "Idle") with at most 8 live rows
showing, the automatic runs, other apps' worktrees and finished work sit in collapsed groups, a row
has a Claude or Codex badge where the CLI is known, a typed name is optional, and new agent worktrees are stored in one
user-level folder outside the workspace. Phone access joins the 1.2 queue and is not built. Details
in the S73 row and `docs/decisions/OSS-agent-list.md`. Merging PR #402 approves it.

**Earlier change (2026-11-26; PR #294, proposed, pending Blue):** Blue's open-source verdicts of
2026-11-25 and step 82 (docs/DECISIONS.md, 2026-11-25). Five new rows: S68 re-pins SkillSpector
(2.13.7, still `--no-llm` only) and Obsidian Skills (1.2.3, new source); S69 pattern-mines five
Trail of Bits skills into `security-reviewer`; S70 is one claude-security trial scan, which Blue
starts, with an 11-step setup checklist; S71 is one elephant-goldfish trial on the Composer spec, once that spec is in the repo;
S72 is an e2e smoke test on GitHub's Windows runners. ECC's `click-path-audit`, three pattern-mine
picks, `skill-comply` and a PowerShell and Electron reviewer agent join the 1.2 queue. Details and depth checks: "S68
to S72 details". Merging PR #294 approves it.

**Earlier change (2026-11-24; PR #253, proposed, pending Blue):** Blue's go on the UI (checklist
step 18). S14's design brief is `docs/DESIGN-BRIEF-1.1.md`; S14 is `IN PROGRESS (#253)`, and S66,
S18, S19 and S20 move from `HOLD (Blue)` to `READY`. The brief moves the pieces every tab shows (the
top bar's Pause all, quiet-hours switch and usage chip, the emblem rail and scope stripe, the shared
In-focus card, global shortcuts and per-tab colours) into S66, and S18 and S19 fill them in; the
S66, S18 and S19 rows say so. His words are in docs/DECISIONS.md, 2026-11-24. Merging PR #253
approves it.

**Earlier change (2026-11-21; PR #212, proposed, pending Blue):** Blue's decisions of 2026-11-16 to
2026-11-21. A Codex pane next to the Claude panes is in 1.1, with the Composer provider-neutral; the
scope freezes on 2026-12-01; Codex does the smaller tasks and reviews, 2 at a time, and builds S54;
security findings stay private; the Composer re-scout's agreed scope goes into S49 and S51; prototype
day (S50) is 2026-11-23, after the practice test on 2026-11-22; S55 becomes Quick Links presets in
the "Mako" Firefox profile; new rows S63 (Codex's UI-library sweep), S64 (the guidebook) and S65 (a
fuller security audit before the release); and (2026-11-22) S18 is split, so the shared navigation
(new S66) comes first and the brain tab (S18), control room (S19) and aquarium (S20) can build in
parallel on top of it; S59's target date becomes 2027-01-15 with a pace checkpoint on 2026-12-20;
S50 needs only S49's pre-prototype deliverables; and the agent tune-up runs from the lessons draft
if Blue hasn't reviewed it. His decisions are in docs/DECISIONS.md, 2026-11-21.
Merging PR #212 approves it.

**Earlier change (2026-11-18; PR #204, proposed, pending Blue):** Blue's answers to PR #195's two
questions. S48 is split: the vault memory keeps S48 and can start after the H1 setup day; the tree
and merged-work history become S62, which still waits on S14 and the schedule. Gap-audit A10 and
A11 get a home: Dependabot's routine version updates and the speech-stack upgrade go to the 1.2
queue, Nimbalyst is dropped, issue #164 stays open as the pick-up list of small follow-ups, and Blue
turns on Dependabot alerts and security updates now (checklist step 65). His words are in
docs/DECISIONS.md, 2026-11-18. Merging PR #204 approves it.

**Earlier change (2026-11-17; PR #195, approved: Blue merged it on 2026-11-17):** Blue's answers to the five
questions PR #173 left him. The UI waits for the 1.1 schedule and its independent review (new row
S61, which S14, and so every UI row, now needs); the cloud runner's `parallel_cap` stays as it is;
the plan sync keeps opening session issues while the board is paused; S25 (month review) is dropped;
the business rows S24, S29 and S30 don't count toward the 1.1 release (S59). His words are in
docs/DECISIONS.md, 2026-11-17. Blue approved it by merging PR #195.

**Earlier change (2026-11-16; PR #173, approved: Blue merged it on 2026-11-17):** Blue signed the Mako 1.1 decision
sheet on 2026-11-16 ("Go: record everything ticked in docs/DECISIONS.md and the plan-change PR. Open
items stay open."). This plan now covers all of 1.1, not only month one. It sets the test for what is
in 1.1 and freezes the scope; makes the Composer the main focus (build rows wait for his scope
sign-off); turns the UI sessions into three tabs (S18 brain tab, S19 control room, S20 aquarium),
built by Claude and reviewed by Codex, with S17 done (Shark A); keeps the Codex builder lane (S26)
open to about 2026-11-30; and adds sessions S36 to S60 (S35 is proposed in PR #170). The same day Blue
answered every item the sheet had left open (his follow-up answers, added to this PR at his request),
so nothing from his sheets is open. Details in "Mako 1.1 scope" below the table and the change log;
his words are in docs/DECISIONS.md, 2026-11-16. Blue approved it by merging PR #173.

**Earlier change (2026-11-03; PR #147, approved: Blue merged it on 2026-11-04):** four new sessions the runner can build while
the UI sessions wait on Blue, because after S15 nothing else on this plan was `READY` for it. S31
fixes what Blue's PC checks found (authority levels, pane status and toasts, double paste, the token
box and more), so checklist steps 23, 24 and 40 can be re-run. S32 audits month one for anything
missed. S33 guards Plan sync against duplicating every issue again. S34 evaluates qodo-ai/pr-agent and other
open-source PR reviewers, to replace, back up or strengthen the review loop (checklist step 22). Details in "S31 to S34 details" and the
change log. Blue approved it by merging PR #147.

**Earlier change (2026-10-23; PR #119, approved: Blue merged it on 2026-10-24):** a GoHighLevel lead pipeline for
Florida marinas. New session S29 builds a ranked list of every Florida marina from the official
Google Places API (a new paid Google Cloud account, Blue's to confirm; checklist step 33); new
session S30 writes a personal email opener for each one, and Blue sends them from HighLevel himself
in approved batches of about 20; S24's one read-only workflow becomes a reply/lead watcher, a
separate claude.ai scheduled task that notifies Blue only when there is a new reply or lead
(checklist step 34 before it goes live). Marina and lead data stay in the private repo
`ABlueAI/mako-business`, never here. Appointment prep and a morning lead brief are held. S22 is
unchanged. Details in "S29 and S30 details", "S24 details" and the change log. Blue approved it by
merging PR #119.

**Earlier change (2026-10-21; PR #52, approved: Blue merged it on 2026-10-21):** the UI sessions get one builder.
Claude Opus writes S14's design brief (words and structure, not code); Codex builds S17 to S20, and
Blue iterates on the look with Codex and ChatGPT directly; Claude Opus reviews every UI PR for bugs,
security and the plan, not taste. S17 also waits for S26 (the Codex builder lane). The rows stay
`HOLD (Blue)`. S16's Composer research gains a
model-choice requirement. Details in "UI sessions: who builds" and "S16 details". Blue approved it
by merging PR #52.

**Earlier change (2026-10-19; PR #47, approved: Blue merged it on 2026-10-21):** S04 becomes an all-day runner that fires
through the day, works sessions in parallel up to a cap and sends one evening digest; S04 now needs
only S01; new session S26 adds Codex as a second builder; new session S28 (agent profile refresh;
S27, Composer, is dropped because PR #48 folded it into S16); session-end notices start with READY TO MERGE or NOT READY; S04 documents pausing
through the claude.ai routines page and adds a usage alert, and S11 adds a Pause button in Mako where
it can be done safely. Details below the session table and in the change log. Blue approved all of
this by merging PR #47. The "Confirm merged plan changes" PR (2026-11-04, gap audit A3) dropped the
"proposed" wording from this note and the change log and added the approval to docs/DECISIONS.md.

## How this plan runs

- **One session = one pull request.** Each session has a goal, a "done when", an authority level, a
  lane and its dependencies.
- **Lanes:** `cloud` runs without Blue's PC; `windows` needs a Windows check (CI, Blue's PC or the
  Codex Windows sandbox); `blue` needs Blue's input before it can finish.
- **UI rows** (S14, S66, S18 to S20): Claude builds and Codex reviews (Blue, 2026-11-16; this replaces
  "Codex builds" of 2026-10-21). S61 merged (PR #223) and Blue said go on the UI on 2026-11-24
  (docs/DECISIONS.md), so PR #253 sets S66, S18, S19 and S20 to `READY`; merging it releases them,
  and S66 starts once S14 (the brief, in the same PR) merges.
- **Business rows** (S29 and S30): Blue starts them himself, in a business cloud environment with
  the private repo `ABlueAI/mako-business` ("S29 and S30 details"). The rows stay `HOLD (Blue)`,
  which the runner skips (it only starts `READY` rows), so it never builds them in its own
  environment. Blue starting the session is his go: its claim PR sets the row to
  `IN PROGRESS (#PR)`, with no separate "go" PR.
- **The all-day runner** (built in S04) fires many times a day on `main`. Each fire first fixes its own
  open PRs, then starts every `READY` session whose dependencies are merged and that nobody has
  claimed, up to the parallel cap; when none is left, it may build ahead on an open PR (AGENTS.md
  "How work flows" step 2, D-115). A session that needs Blue posts its question in the PR and the
  runner moves on, so nothing waits idle. Until S04's prompt is applied to the scheduled task (the ticked checklist
  step S04 adds), today's runner (docs/RUNNER.md) fires once a day at 8:01 AM Eastern, and it runs one
  session at a time until then, even after S04 merges. Its own prompt drops that limit at S04's merge,
  and whether this line holds it to one is not verified, so the safeguard is applying S04's prompt in
  the same sitting as its merge (S04 item 8).
- **Parallel work:** the cap is one setting (S04 puts it in docs/RUNNER.md): 4 (D-108, 2026-12-06;
  a hand-off's summary of Blue's words, not verified; the runner routine's override 3 already ran
  at 4 from Blue's 2026-11-24 "we need to prioritize maxing out here"). This replaces the earlier
  rule of 1 on Claude Pro until the Max 5x upgrade (BLUE-CHECKLIST.md step 8), then 2, and 3 once
  a week of usage shows room; step 8 no longer changes the cap.
- **Blue's day:** once S04 is merged and applied, one merge sitting every evening, about 10 minutes
  (Blue, 2026-11-16; it was 10 to 20): read the digest, answer anything marked "needs Blue", then
  approve and merge every PR that is ready. PC checks are batched on Tuesday and Friday evenings
  until H1 automates them. The list he reads at the sitting is the "Mako evening digest" routine's
  evening merge list, in merge order (Blue, 2026-11-24; docs/DECISIONS.md, D-084); S67's commander,
  which was to send it, is replaced by the scheduled workers (D-129, 2026-12-11).

- **Weekend pause** (D-128; Blue, 2026-12-11: "we can resume the 1.1 build once this is settled").
  **The pause has ended** (D-150; Blue, 2026-12-17: "End the pause now: yes. Let R4, R6 and R7
  finish alongside the build, and keep the three protections." and "lets just fix what we set out
  to fix along side the build and keep going."; relayed by his main chat). From the merge of the PR
  that records it, builders may take `READY` plan rows (the session table under "Month one") and
  issues again, and work on open PRs goes on. This replaces the pause's old end condition (a merged
  PR recording that R2 to R7 are settled): R4 (#674), R6 (#676) and R7 finish alongside the build,
  not before it ("Weekend priority (R1 to R7)"). The scoped audit, A1, keeps its dates (D-130).
  Since then R6 is parked, and R7 with it (D-158; Blue, 2026-12-17: "Yes, all three").
  - **Who builds is unchanged:** the scheduled workers (D-129) and cloud sessions. The all-day
    runner's hourly build role (S04), the H1 commander (S67), the H1 supervisor ticks and the 4:07
    lane changeover stay replaced and off ("Replaced by the scheduled workers" below; D-139 retired
    the local ticks on H1); ending the pause turns none of them back on. The workers start a new
    row or issue only once docs/WORKER.md (PR #674, R4) or their stored prompts drop the old pause
    line; until then they work open PRs (D-150).
  - **The three protections** Blue kept (as his main chat put them to him) restate rules already in
    force, and nothing is loosened: only Blue merges (AGENTS.md hard rules 1 and 2); tests pass and
    each PR gets an independent review ("Tests are a gate"; "How work flows" step 3; hard rule 9);
    agents never get Blue's passwords or personal files ("Security rules"; "Deciding without
    asking"; D-142).
  - **Build order** (🤖 Claude decided, D-150): before starting a new row, a builder first moves
    forward an open 1.1 draft it can move. A draft waiting on Blue (`needs-blue`), on a merge
    (`waits-for-merge`), on its Needs, or at its review cap doesn't hold new rows back, and the R
    rows' PRs (R4's #674 and R6's #676) don't count: they finish alongside. Every row keeps its
    Needs, and lane A's rows still build one after another in their order, never two at once
    ("S51 details", "One writer per file set"). Why:
    those drafts already hold built and reviewed work, and new rows in the same files would add
    merge conflicts and more half-done PRs for Blue's evening sitting.

### Status values

`READY` · `IN PROGRESS (#PR)` · `NEEDS BLUE (#PR)` (or `NEEDS BLUE (reason)` before any PR exists) ·
`HOLD (Blue)` · `DONE (#PR)` · `DROPPED (reason)`. The session's PR updates its own row (after S04 is applied, the
runner's status PR marks merged sessions DONE; S04 item 6). A `DROPPED` row's other columns are
ignored: no issue, labels or claims are made from it.

`HOLD (Blue)`: the runner skips the row (it only starts `READY` rows). Under default go (Blue,
2026-11-24; docs/DECISIONS.md, D-085), a row is held only while it needs Blue's hands first: he
starts it himself, or a purchase, sign-in, PC step or set-up of his comes first. A row whose only
blocker was his go is `READY`, and still waits for its Needs. When Blue releases a held row, his
words are recorded in docs/DECISIONS.md, and the same PR sets the row back to `READY`; merging that
PR releases it (exception: the business rows S29 and S30, which Blue starts himself, so their claim PR
is his go; "How this plan runs"). A row whose Needs include a held session waits as well. S03's board and issue sync show
held rows as held (a Hold column or a `hold` label), never as Ready.

### When the plan changes

1. The agent edits this file in its PR: the affected rows, plus a line under "Change log" below.
2. It adds the `plan-change` label and makes the change the first line of the TLDR.
3. It appends the reason to `docs/DECISIONS.md` as "proposed, pending Blue".
4. **Merging is approval.** The runner only reads `main`, so an unmerged plan change steers nothing.

### Weekend priority (R1 to R7)

Blue, 2026-12-11 (docs/DECISIONS.md, D-128 to D-137): "switch onto this for the weekend being the
top priority and updating current or past items to align in the correct direction", and "we need to
tilt towards the top priority and start building permanent solutions not bandaids". These rows
sit outside the session table, so the plan sync makes no `Sxx:` issues from them; each one's PR is
titled with its ID and a colon (`R2:` and so on), which is its claim. The scheduled workers (D-129)
take them in number order, after their own open PRs. Since D-150 (Blue, 2026-12-17) the open ones, R4,
R6 and R7, finish alongside the 1.1 build instead of before it ("Weekend pause"). Each row's full brief is in the worker
routine's stored prompt until R4 moves it into docs/WORKER.md.

| ID | Item | Done when | Sensitive | Needs | Status |
|---|---|---|---|---|---|
| R1 | **Record the decisions and the plan change.** Blue's 2026-12-11 words in docs/DECISIONS.md (D-128 to D-137), and this section, the weekend pause and what the workers replace in this file. | Merged. | No (docs and tests, `plan-change`; 5 review runs, since it changes test files) | none | DONE (#671) |
| R2 | **Context diet, stage 1.** `scripts/brain.js`: `brief` (about 8 to 10K tokens built from `main` at read time: STATUS.md's new "## Now" section of at most 3K tokens, which the sweeper's Job D writes; an index of active plan rows with "Status values"; the checklist steps open for Blue, the next free step number and the steps Blue cut, D-095; a one-line-per-entry decisions index) and `pack <row\|issue\|pr\|decision\|step> <id>` (word-for-word slices of everything the item cites, each labelled with file, section, lines and commit; a citation it can't find fails loudly), reusing the table parser in `.github/scripts/plan-sync.js`. The read rule in CLAUDE.md and AGENTS.md "The shared brain" becomes tiers: always the brief; the pack for the task; the full masters only on named triggers (a plan change, a rule-file edit, a new decision or checklist step, Job D, an audit, or a conflict between the pack and other evidence); if the script fails, the full masters, said so. The master files stay the record and no rule is dropped or weakened (D-132). | A CI test fails when a master can't be parsed or a reference doesn't resolve; the sentences pinned in `app/project-agents.test.js` follow the new rule; the before-and-after check in docs/HARNESS-CHANGES.md on 6 to 8 merged tasks, scored by `agent-evaluator`, is in the TLDR. | Yes (CLAUDE.md and AGENTS.md) | R1 | DONE (#672) |
| R3 | **Reviewer diet.** Confirm from the current Claude Code docs that the `omitClaudeMd` agent setting exists and what it does; set it on `silent-failure-hunter`, `pr-test-analyzer`, `security-reviewer` and `typescript-reviewer`, each restating the few rules it needs (the severity scale, the wording for security findings, the Codex-handle rule). `pr-reviewer` is unchanged. | The before-and-after check in docs/HARNESS-CHANGES.md is in the TLDR. | Yes (`.claude/agents/`) | R1 | DONE (#673) |
| R4 | **Dispatcher, version 1.** A GitHub Actions workflow that spends no Claude tokens deciding what runs (on CI completed, `pull_request`, `pull_request_review`, `issues`, a push to `main` and every 10 minutes) and a Node script that applies the workers' rules to find work: it writes the merge-ready list to the job summary and one pinned "Merge list" issue (CI green on the head, Codex's pass as AGENTS.md hard rule 9 defines it or, while Codex's quota is exhausted, Claude's two reviews (D-091 with D-182's second review), the TLDR line saying READY TO MERGE and a clean merge-order test-merge), comments there when work has waited over 60 minutes with no worker activity, and fires the worker routine with only the item ID, at most 30 fires an hour, only when a `FIRE_TOKEN` secret exists (it logs a skip otherwise). The worker instructions move into docs/WORKER.md. No `pull_request_target`, no secrets for fork PRs, every action pinned by SHA, least permissions. A BLUE-CHECKLIST.md step has Blue create the fire token and save it as a secret (a new credential: his alone). | Tests cover the work-finding rules and the merge-list conditions; the workflow runs green on `main` in skip mode until the secret exists. | Yes (`.github/`, a credential) | R1 | IN PROGRESS (#674) |
| R5 | **Align the Composer before S80 wires it.** Spec only, `plan-change`; no code. docs/COMPOSER-V1.md and S80's row get: a wake notice the app writes from checked receipt fields when a lane finishes, with `wait` returning when Blue speaks; a slim worker-pane role that reads the brief and the pack, not the full brain; the routine PR steps (a PR comment, marking ready, the merge-order check) done by the app or allowed in Tier 1, with review subagents outside the 3-agent cap; one READY TO MERGE list computed by the app, reusing `app/commander-read.js`; dependent lanes started by the app once their blockers finish; the Composer and its panes on the same system as the workers (R7's files and R6's rule gate), described as a more efficient process that trims what is read automatically, never a cap on the work, the number of agents or what an agent may look up (D-137); and metrics: tokens per lane, time per task and how often Blue has to step in. | The spec and S80's row say all of it; Blue's merge approves it. | No (docs) | R1 | DONE (#675) |
| R6 | **Rule guards.** Parked by Blue on 2026-12-17 (D-158): PR #676 stays an open draft, with no pushes or review runs until Blue says so; R7, whose Needs name R6, waits with it. A register (one table of every rule in AGENTS.md by exact reference, with an ID, the action it applies to and what enforces it: GitHub, a hook, a test or a named reviewer; none dropped or weakened, D-136); a `PreToolUse` rule gate that, before an agent opens a PR, pushes, marks a PR ready, posts a comment or edits a rule, plan, decision or checklist file, refuses the first try and shows only that action's rules (at most 6 rules and 150 words), and passes once each is answered by ID with evidence and every fact a program can check is true (once per action, per PR, per run; logged; a hook failure on a guarded action refuses); matching every call cloud sessions really use for each action; a program guard for each of the 9 hard rules where one is possible, and `pr-reviewer`'s checklist where not. | A test fails when a hard rule has no register entry; each guard has a break-it test in "App tests (Windows)". | Yes (`.claude/`, AGENTS.md) | R1 | HOLD (Blue) |
| R7 | **Files that trim themselves** (D-135). A short brief made new by R2's script at every worker start; working files (STATUS.md, docs/PLAN-1.1.md, docs/DECISIONS.md, BLUE-CHECKLIST.md) holding only what is open or still in force; one master per working file in docs/master/, word for word, starting as a full copy and only ever added to; a trim script that moves finished items (DONE or DROPPED rows, ticked or cut steps, replaced decisions, superseded status) to the master (never a docs/DECISIONS.md entry dated within the last 14 days, which the brief prints word for word, D-154) with a one-line pointer, triggered by size, never by age: when the whole first read (AGENTS.md, CLAUDE.md and the brief, its last 14 days of decisions included; the pack for the task not counted) reaches 80K tokens, `node scripts/brain.js brief` prints a WARNING that the main chat passes to Blue, and the trim brings the first read back to about 40K to 50K; between about 50K and 80K nothing happens (D-160; about 43K on 2026-12-17); AGENTS.md's long procedures moved into docs/ files with a skill pointing to each, AGENTS.md keeping every rule in short form, bloat moved to the masters (R6's register proves none was lost; no word target, D-160). The first trim is the PR's last commit. Two rules change with it, said in its PR: docs/DECISIONS.md's "Append only" (the trim moves replaced entries to the master, word for word) and AGENTS.md "The shared brain"'s rule that only the sweeper's status PR edits STATUS.md (the trim moves superseded status). | Tests fail when an item ID is in neither the working file nor its master, when a master loses or changes a line, when the brief doesn't print the WARNING at 80K tokens, or when a trim leaves the first read above about 50K (D-160); if only text the trim must keep (such as the last 14 days of decisions) holds it above 50K, the brief says so to Blue instead of the test failing. | Yes (AGENTS.md, `.claude/` skills) | R2, R6 | READY |
| A1 | **Scoped audit, 2026-12-16 to 2026-12-19** (D-130). An inventory now, then an exhaustive audit in that window, with Codex reviewing its report; its purpose is to find and cut slop. Fixes it finds go into 1.1 despite the scope freeze; new features still wait for 1.2. Its exact scope is set by the inventory and the PR that starts it (not verified: no text for it yet). | Its report is reviewed by Codex and its PR is merged by 2026-12-19, or it says what moved and why. | Not yet known | R1; starts 2026-12-16 | DONE (#704) |

**Replaced by the scheduled workers** (D-129; 🤖 Claude decided, from the worker prompt's list): the
all-day runner's hourly build role (S04; its evening digest stays), the H1 commander (S67,
`DROPPED`), the H1 supervisor ticks, the 4:07 lane changeover and the lanes' self-reminder
routines. Turning those routines and H1 tasks off is Blue's (BLUE-CHECKLIST.md step 115). The PR
sweeper and the evening digest stay as they are until the dispatcher (R4) has run for a week
(D-133).

**Rule files still to follow** (🤖 Claude decided: left to the rows that already edit them, so this
docs PR changes no rule file): AGENTS.md "The shared brain" (its only exception to the read-first
rule is the sweeper's no-change fire, not D-129's idle exit) goes with R2; docs/COMMANDER.md and docs/RUNNER.md's override 8 end
date (still after 2026-12-16; D-131 says full tilt ends 2026-12-12) go with R4, which moves the
worker instructions into docs/WORKER.md. Until then, and after the weekend pause ended (D-150), the
runner and the commander still don't build: their build roles stay replaced (D-129), the "Mako
all-day runner" routine stays off until Blue's word turns it on (docs/RUNNER.md, the 2026-12-01
rules, item 1), its override 8 ended after 2026-12-16 (docs/RUNNER.md), and the H1 ticks are
retired (D-139; checklist step 115, still open, is where Blue switches them off).

## Month one

| # | Session | Done when | Auth | Lane | Needs | Status |
|---|---|---|---|---|---|---|
| S01 | **Finish guardrails.** Blue does the clicks in docs/SETUP-GUARDRAILS.md; Claude then opens a test PR from the agent account and confirms it cannot merge without Blue's approval. | Test PR blocked without approval; merge audit quiet on a proper merge. | High | blue | PR #27 merged | DONE (#44) |
| S02 | **CI and dependency hygiene.** Pin GitHub Actions to commit SHAs; make CI a required check; `npm audit fix` for the 11 advisories with dictation and TTS regression checks. | CI green and required; advisories fixed or each one explained. | High | windows | S01 | DONE (#45) |
| S03 | **Plan to issues.** Sensitive (a new `.github/` workflow). Labels (authority, lane, plan-change, needs-blue, sensitive, security-alert), task issue template, "1.1 Month 1" milestone, a GitHub Project board (Ready, Running, Needs Blue, Hold, Ready to merge, Done), and a workflow that keeps one issue per session in sync with this file. Sync issues are titled `Sxx: <title>`, and the sync matches only that prefix on issues it created itself. | Board mirrors this table automatically. | Max | cloud | S01 | DONE (#54) |
| S04 | **All-day runner and digest.** The runner fires through the day: it fixes its own open PRs, then starts every unclaimed READY session up to a parallel cap, stops cleanly at a usage limit and resumes on a later fire, and sends one evening digest. Details below the table. Its hourly build role is replaced by the scheduled workers (D-129, 2026-12-11; "Weekend priority (R1 to R7)"); its evening digest stays. | Two consecutive days run unattended through multiple fires; a usage-limit stop resumes on its own on a later fire; the digest arrives both evenings. | High | blue | S01 | IN PROGRESS (#84) |
| S26 | **Codex builder lane.** Codex, linked to `ABlueAgent`, builds sessions as a second builder: it claims a session before starting, so Claude and Codex never take the same one, follows AGENTS.md, and gets the same Opus review plus Codex's automatic review. Sensitive. Details below the table. Blue, 2026-11-16: the trial (PR #140) is its result, "until we burn through codex usage ... not necessarily a permanent change"; the lane stays open while his Codex resets last, to about 2026-11-30, for early tasks (S36, S52, S53, S56), and Codex reviews Claude's PRs. From 2026-11-25 (Blue; docs/DECISIONS.md 2026-11-25), Codex may build sensitive work too, not only work that isn't sensitive; Claude still builds the UI rows (S66, S18 to S20) and the Composer's dispatch tools ("Codex, from 2026-11-25" below the table). S26 closes when the resets are used; Blue checks in on 2026-11-30 (checklist step 63). From 2026-12-06 (Blue; D-108): Codex builds and reviews through 2026-12-31, and the check-in moves to that date. docs/CODEX-BUILDER-LANE.md was unchanged until 2026-11-21, when its item 8 cap became 2. From 2026-11-21 (Blue): Codex's heavy use runs to about 2026-12-29, checked weekly (replaced by 2026-12-31 on 2026-12-06, D-108), and Codex also builds S54 and S63 ("Codex, from 2026-11-21" below the table). | One session built end to end by Codex: a PR authored by `ABlueAgent` from a `codex/` branch with no Claude builder on it, an Opus review, and a Codex automatic review if one arrives (recorded either way), merged by Blue; the S26 PR also updates `.claude/agents/pr-reviewer.md` to match AGENTS.md step 3. Blue accepted the trial as the result (2026-11-16); what the trial left unchecked is in docs/1.1-GAP-AUDIT.md, A4. | High | blue | S04, checklist step 16 (Codex re-linked to `ABlueAgent`) | NEEDS BLUE (Codex check-in 2026-12-31) |
| S28 | **Agent profile refresh (S60 folded in).** Sensitive. The agent tune-up and the role-file rewrite in one PR (Blue, 2026-12-06; D-107): update agent-roles/*.md from Blue's vault draft "Lessons learned (draft)", including the harness-engineering nuggets (Blue, 2026-11-16), and S60's rewrite of the builder, reviewer and source-scout role files, the README's role count and a shared voice for the roles. Blue hands nothing over: the draft is in his private vault, which cloud sessions can't read, so a local session that can read it (Mako main, or a Mako agent pane on his PC) starts this row's session and supplies the draft's text there, never on GitHub, and nothing private goes in the repo. Its claim PR sets the row to `IN PROGRESS (#PR)`; until then it is `HOLD (Blue)`, so the runner skips it. If checklist step 58 (Blue's review of the draft) isn't done, the tune-up runs from the draft as it is (Blue, 2026-11-22). The whole change is sensitive: role bodies set what each role is told, and frontmatter sets its tools and permissions. S60's rule holds for the whole PR: no `tools`, `disallowedTools` or permission line changes unless Blue names the change in the session (🤖 Claude decided: the draft is agent-written, so it can't widen a role by itself); the session confirms with Blue there which draft text it uses. Run the role tests, then deploy with scripts/sync-roles.ps1. This replaces the earlier hand-over by an issue or a package from his agent-roles chat. Named reference: ECC `growth-log` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | Role tests pass in CI (app/role-frontmatter.test.js, app/role-fence-policy.test.js, scripts/sync-roles.Tests.ps1); the diff changes no `tools`, `disallowedTools` or permission line, or each one is a change Blue named in the session, listed in the TLDR; scripts/sync-roles.ps1 deploys on Blue's PC and Blue confirms the roles launch and read right. | High | blue | S01, the lessons draft (a local session supplies it) | HOLD (Blue) |
| S31 | **PC-check fixes.** Sensitive (the PTY environment and permission modes, the agent token's input, commit identity). Fix what Blue's PC checks of 2026-10-29 to 2026-11-02 found, item by item in "S31 to S34 details": every authority level forced to default mode by the env scrub (checklist step 40), pane status stuck at "unknown" with no toast (step 23), Ctrl+V pasting twice, the token box refusing silently, routine log lines shown as errors, the agent commit author, the read-aloud speed menu dropping the selection, and checklist wording (step 39, a commit-author check in step 38, and Blue's re-runs of steps 23, 24 and 40). | Each item is fixed with a test, or the PR says why it can't be tested in CI; CI green; Blue's re-run of checklist step 23 passes on his PC (step 24 is optional and holds nothing) (step 40's re-run was cut by Blue, 2026-12-01, D-095: not tested; fixed if it shows up in use). | High | windows | S05, S06, S10 | DONE (#152) |
| S32 | **1.1 gap audit.** One page, `docs/1.1-GAP-AUDIT.md`, that checks month one against what actually landed: every row's "Done when" against its merged PRs and Blue's ticked checklist steps, every "Follow-ups" line in the TLDRs of merged 1.1 PRs, and every unticked checklist step. Each item is marked done, on the docket (naming its row, step or issue) or needs attention; each "needs attention" item gets a proposed fix (a row for a later plan-change PR, or an issue). Docs only: besides its own plan row, it changes no other file. | The page covers every month-one row and every merged 1.1 PR (listed by number), and every "needs attention" item names a proposed fix. | Minimum | cloud | S01 | DONE (#154) |
| S33 | **Plan sync guard.** Sensitive (a `.github/` workflow and its script). Find why the Plan sync run of 2026-10-22 created a new copy of every sync issue, and make the sync refuse visibly (the run fails and creates nothing) when its listing finds none of the sync issues that already exist, so a bad listing can never duplicate the issues or the board again. | The cause is written in the PR; a test where the listing comes back empty while sync issues exist shows the run failing with no issue created; CI green. | High | cloud | S03, PR #146 (the Plan sync board-client fix) merged | DONE (#155) |
| S34 | **PR reviewer research (checklist step 22).** Research only: no new key, account or spending. Evaluate qodo-ai/pr-agent, the project Blue named, to replace or back up Mako's review loop, with ADOPT, FORK, PROTOTYPE and PATTERN-MINE all open, and other maintained open-source PR reviewers alongside it (prompt structure, review categories, a best-practices file, a check of the PR against its plan row or issue). Any option that needs a new key, account or spending is a proposal for Blue, never set up. Writes `docs/decisions/OSS-pr-review.md` in the AGENTS.md OSS shape, with any proposed change to `.claude/agents/pr-reviewer.md` described there, not made. | The record gives each option a verdict proposal and a blank for Blue's verdict, word for word, and Blue's verdict is then recorded (checklist step 22). Any reviewer change comes in a later PR. | Minimum | blue | S01 | DONE (#736) |
| S05 | **Needs-you alerts.** Windows notification when a Mako pane needs input or a turn ends; setup note for phone alerts through Claude Remote Control. | Toast appears on a real Claude pane; phone alert documented. | Medium | windows | S01 | DONE (#49) |
| S06 | **Process cleanup and link hardening.** Kill the whole process tree when a pane or Mako closes (the node-pty limitation); route the old `open-external` handler through the Quick Links URL policy; move local agents on Blue's PC from his git login to the `ABlueAgent` account (today the only provider key Mako injects is the Gemini key, for Video Scout panes; it also passes a per-pane pane-status token through `buildPtyEnv`, the likely pattern to reuse). Sensitive. | No leftover claude.exe or node.exe after close; link tests pass; a PR opened by a local agent shows `ABlueAgent` as its author. Needs an `ABlueAgent` token from Blue (checklist step 14, a classic `public_repo` token). Also: decide how Mako stores the token and passes it to panes, including whether it survives the subprocess scrub; confirm `public_repo` is enough and ask Blue before widening it; name the exact Credential Manager, `gh` and authorized-app entries Blue removes afterwards (checklist "Coming up this month"), and show how panes are kept from the `ABlueAI` login if he keeps it. | High | windows | S01, checklist step 14 | DONE (#121) |
| S07 | **Stable and dev copies of Mako.** A dev instance uses its own settings folder and never takes over Claude hooks, so agents can change Mako while Blue keeps using it. | Both run side by side without touching each other's state. PC check cut by Blue, 2026-12-01 (D-095; checklist step 38): not tested; fixed if it shows up in use. | High | windows | S06 | DONE (#123) |
| S08 | **Session memory 1.** Record each pane's Claude session ID, role and worktree when it starts and stops. | Records survive a restart; covered by tests. PC check cut by Blue, 2026-12-01 (D-095; checklist step 39): not tested; fixed if it shows up in use. | Max | cloud | S07 | DONE (#124) |
| S09 | **Session memory 2.** On relaunch, offer Resume per pane (`claude --resume <id>`) or Start fresh; document transcript retention (`cleanupPeriodDays`). | Closing and reopening Mako brings the conversation back. PC check cut by Blue, 2026-12-01 (D-095; checklist step 44): not tested; fixed if it shows up in use. | High | windows | S08 | DONE (#131) |
| S10 | **One-click authority.** Minimum, Medium, High and Maximum in Mako, mapped to Claude permission modes (plan, acceptEdits, auto); Maximum sends the task to a cloud session instead of granting full permissions locally. Sensitive. | Each level launches with the right mode; Maximum never runs unsandboxed. PC check cut by Blue, 2026-12-01 (D-095; checklist step 40): not tested; fixed if it shows up in use. | High | windows | S07 | DONE (#125) |
| S11 | **Usage panel.** 5-hour and weekly usage with reset countdown (Claude's `/usage` data or ccusage). Claude Code's built-in auto-continue does the resuming. A warning at about 90% of either limit, and Pause and Resume buttons that turn the runner routine off and on, if that can be done safely (no claude.ai login stored in Mako without its own sensitive review); otherwise the button opens claude.ai/code/routines. Sensitive if it stores or uses a claude.ai login or token. | The panel shows the 5-hour and weekly usage with reset countdowns, the 90% warning and Pause; covered by tests. PC check cut by Blue, 2026-12-01 (D-095; checklist step 41): not tested; fixed if it shows up in use. | Medium | windows | S07 | DONE (#126) |
| S12 | **Quick Links bundle.** Claude desktop, Codex app, GitHub PRs and Project board, Obsidian vault, Hexona, Hermes and Dodaios docs. | The bundle's links are in Quick Links; no guessed Hexona URL is bundled (Blue's existing Starboard Platform link stays). Covered by tests. PC check cut by Blue, 2026-12-01 (D-095; checklist step 29): not tested; fixed if it shows up in use. | Medium | blue | S01 | DONE (#86) |
| S13 | **Obsidian Skills.** One-page OSS note quoting Blue's ADOPT; install kepano/obsidian-skills; private vault outside this public repo with an index that links to STATUS, PLAN and DECISIONS. | Agents can read and update the vault index. Blue installs the Obsidian app (2 minutes). | Medium | blue | S01 | DONE (#115) |
| S14 | **Design brief.** Claude Opus writes the brief from prototype A (Shark A, S17) and Blue's decision sheet of 2026-11-16: words and structure, not code. It covers the three tabs (brain, control room, aquarium), the look, each tab's done-when and the UI test plan ("Mako 1.1 scope" below the table), and may move an item between S66, S18, S19 and S20. Also: install UI UX Pro Max, the core skill folder only, pinned at `4f2dbb6`. Prototype A and the sheet are in Blue's private vault, so Blue hands them to the session. The brief is `docs/DESIGN-BRIEF-1.1.md` (PR #253); it moves the shared top-bar pieces and the shared In-focus card into S66. The UI UX Pro Max install, not part of the "Done when", is issue #734 (D-168). | The brief is in the repo, with nothing private in it. | Medium | blue | S01, S17, S61 | DONE (#253) |
| S15 | **Research capture.** "Send this page to Reviewer" flow; evaluate Claude in Chrome on Windows; research agents stay read-only. | "Send this page to Reviewer" passes a page report to a reviewer pane without copy and paste; covered by tests. PC check cut by Blue, 2026-12-01 (D-095; checklist step 48): not tested; fixed if it shows up in use. | Medium | windows | S10 | DONE (#130) |
| S16 | **Composer research (includes the Dodaios trial).** Research for the Composer (one Mako pane that takes a large task, fans it out to several agents, and lets Blue compose and split sessions from it) and for workflow automation. Any hands-on trial, including the one-day Dodaios trial, runs only in a sandbox with no real credentials. Scope and what it must cover: "S16 details" below the table. | `docs/decisions/OSS-composer.md` exists in the AGENTS.md OSS shape: each option has a verdict proposal (ADOPT, FORK, PROTOTYPE, PATTERN-MINE or BUILD FRESH) and a blank for Blue's verdict, word for word, and it ends with an open-questions list for Blue. Blue's verdict is then recorded. | Minimum | blue | S01 | DONE (#82) |
| S17 | **Design directions.** Two or three clickable concepts for Blue to pick from. Done outside this plan's PRs: Blue picked prototype A, Shark A (recorded 2026-11-16, PR #173). | Blue picks one. | Medium | blue | — | DONE (#173) |
| S66 | **Shared navigation.** Split from S18 on 2026-11-22 so the three tabs can build in parallel (Blue: "We need to maximize the amount of times we are building in parallel while maintaining efficient usage"). The new three-tab layout (brain, control room, aquarium), behind a setting so the old layout stays available; the Ctrl K command palette; the one Settings page with sections. Also, from S14's brief (`docs/DESIGN-BRIEF-1.1.md` section 8), the pieces every tab shows: the per-tab colour set and the shared components; the scope stripe and the repo emblem rail with emblem image upload; the top bar's Pause all button and banner, quiet-hours switch and banner, and usage chip with the reset time; the shared In-focus card; one shortcut list with Ctrl K and Ctrl Space. S18 and S19 fill these in. Dockview stays the pane engine underneath. Claude builds, Codex reviews. Scope in "Mako 1.1 scope" below the table. | The three tabs switch, Ctrl K opens the palette, the Settings page opens, and the old layout is still available behind the setting. Automated end-to-end tests pass. PC check cut by Blue, 2026-12-01 (D-095; checklist step 81): not tested; fixed if it shows up in use. | High | windows | S14's brief (#253 merged meets this need; S14's UI UX Pro Max install is a separate follow-up and doesn't block S66), S43 | DONE (#283) |
| S18 | **Brain tab.** Tab 1, the Composer's stage (dark blue), on the shared navigation (S66): the task-node stage, the shark, the conversation column with question and permission cards, and the right panel, wiring the shared In-focus card that S66 builds (`docs/DESIGN-BRIEF-1.1.md`). Claude builds, Codex reviews. Scope in "Mako 1.1 scope" below the table. Named reference: ECC `accessibility` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). From 2026-12-24 (PR #837; proposed, pending Blue): a stage view picker on the brain tab, "What the stage shows" (shark, stars and glow; stars and glow; stars only), remembered after a restart. | Live task nodes from real panes; a card answer reaches the pane; Ctrl+F finds a node; 2 working days without a blocker. Automated end-to-end tests for the tab pass, and one batched PC-check session. | High | windows | S66 | IN PROGRESS (#769) |
| S27 | **Composer.** Dropped: PR #48 (merged 2026-10-20) folded the Composer into S16, "Composer research (includes the Dodaios trial)", with Composer build sessions in a later plan change after Blue's S16 verdict. | — | — | — | — | DROPPED (folded into S16 by PR #48) |
| S19 | **Control room.** Tab 2 (black): the "calm, clean control room". Pane header, "needs you", the usage reset time always visible, the manual quiet-hours switch, a "pause all" button with a matching spoken phrase, and a cheat sheet (from S14's brief, S66 builds the top-bar pieces every tab shows, the usage chip, the quiet-hours switch and the Pause all button and banner, and the shared In-focus card; S19 builds what Pause all does to the panes, honours quiet hours in its alerts and wires the card's actions; `docs/DESIGN-BRIEF-1.1.md`) of the non-sensitive phrases and key bindings (sensitive phrases stay in Blue's password manager). Dockview stays the pane engine underneath. Pop-out windows only if cheap: Blue, 2026-11-16, "not a high priority but would be useful for 1.1 if it makes sense to add now"; the session sizes it and leaves it out if it isn't cheap. The Settings page and the Ctrl K palette are S66's. Claude builds, Codex reviews. Scope in "Mako 1.1 scope" below the table. Named reference: ECC `team-agent-orchestration` and `enterprise-agent-ops` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | Every pane's status is correct after a restart. Automated end-to-end tests for the tab pass. No PC check (D-095): what the tests can't cover is listed in `docs/CONTROL-ROOM.md`. | High | windows | S66 (not S18; Blue, 2026-11-22) | DONE (#741) |
| S20 | **Removing the old layout.** Changed 2026-12-22 (D-163): the aquarium tab, this row's other half, moved to the 1.2 queue ("Month two and later") as "aquarium, with a purpose of its own" (Blue, 2026-12-21: "for now, I don't see any reason we need to have it"). The aquarium code PR #322 merged on 2026-12-03 stays in the app with its tab hidden (issue #728: no tab, frame or Ctrl K command; a hand-set `"uiShowAquarium": true` in settings.json brings it back); this row doesn't remove it. What is left: the old layout is removed once S18 (the brain tab) and S19 (the control room) are done and Blue has had 2 full working days on the new layout with no blocker. Claude builds, Codex reviews. | The old layout and its setting are gone, and the app opens on the new layout. If the new layout can't start, the app still shows a visible refusal in a usable window, never a blank one, and a saved choice of the old layout is logged as retired and ignored; both are tested. Automated end-to-end tests for the new layout pass, and Blue's 2 working days on it with no blocker come before the removal. | High | windows | S18, S19, Blue's 2 working days on the new layout (S66 is done) | NEEDS BLUE (2 working days on the new layout, after S18 and S19) |
| S21 | **Logo readability.** "M" variants at 16 to 48 px; Blue picks; taskbar and shortcut icons updated. Blue picked B2 on 2026-10-28: the shark, with a bolder white centre "M". | The B2 shark icon is the taskbar and shortcut icon. PC check cut by Blue, 2026-12-01 (D-095; checklist step 45): not tested; fixed if it shows up in use. | Medium | blue | S07 | DONE (#133) |
| S22 | **Marina research brief.** Charlotte County independent marinas from public sources (no Google Maps scraping): basics, likely pain points, outreach angles. Output goes in a private repo. | Brief delivered privately. | Minimum | cloud | S01 | DONE (#116) |
| S29 | **Florida marina list.** Blue starts it (business rows, above). Every marina in Florida, ranked by Google rating and review count, from the official Google Places API; no Google Maps scraping, ever. Before any call it reads Google's current Maps Platform terms and Places API policies, and it stays within the free monthly usage. Output (a CSV and a short summary) goes only in the private repo `ABlueAI/mako-business`, never this public repo. Details below the table. | The CSV and summary are in `ABlueAI/mako-business`; this repo's PR records only the row count, the number of Places requests and their cost, with no marina data. | Minimum | cloud | S22 merged, checklist step 33 (Google Cloud billing, Places API key, budget alert) | HOLD (Blue) |
| S30 | **Personalized outreach openers.** Blue starts it (business rows, above). For each marina in S29's list, a short opener that references something specific to that business, so it reads personal, not automated, written into an `opener` column of the CSV in `ABlueAI/mako-business`, never this public repo. Email only: no cold texts or calls (TCPA and Florida FTSA risk). Every email carries Blue's name, his physical business address, an honest subject line and an unsubscribe link (CAN-SPAM). Claude never sends: Blue imports the CSV into a HighLevel email campaign and approves batches of about 20 before anything goes out. Details below the table. | Every row in the private CSV has an opener, or a stated reason it has none; Blue approves the first batch of about 20 in HighLevel. | Minimum | blue | S29, checklist step 36 (Places key deleted) | HOLD (Blue) |
| S23 | **Client paperwork drafts.** Intake questionnaire, scope-of-work template, contract template and Care plan terms (scope first with one fixed fee; hour blocks dropped by Blue on 2026-10-28). Blue builds the form in Hexona. | Blue approves the drafts. | Medium | blue | S22 | DONE (#122) |
| S24 | **HighLevel connection and reply/lead watcher.** Sensitive. Blue authorizes the GoHighLevel connector in claude.ai with a read-only token. Its one read-only workflow is the reply/lead watcher: a separate claude.ai scheduled task (never the Mako runners, which must keep no CRM connector; S24 checks that before go-live) that checks HighLevel every 60 minutes from 7:30 AM to 7:30 PM Eastern plus a final check at 8:00 PM, and notifies Blue only when there are new replies or leads, with each lead's first name, source and a one-line summary; nothing new means no notification. Before it goes live, Blue sends a screenshot of the connector's permission scopes, never the token (checklist step 34). Details below the table. | For one full day the watcher sends one notification per check that found something new (first name, source, one-line summary) and none for checks that found nothing; Blue's own test reply or lead shows up; no writes possible. | High | blue | S23; checklist step 34 before the watcher goes live | READY |
| S25 | **Month review.** What shipped, interruptions, fix rounds, usage against the plan; month two drafted as a plan-change PR. | Month-two plan PR open. | Medium | cloud | runs in the last week of month one, from 2026-11-14 (not before that date) | DROPPED (Blue, 2026-11-17) |
| S36 | **Electron 42.11.16.** One small PR, now (Blue, 2026-11-16): bump Electron from 42.11.15 to 42.11.16 and update docs/DEPENDENCY-ADVISORIES.md. Codex may build it until about 2026-11-30, through the Codex builder lane (Blue, 2026-11-16: a non-sensitive early task; docs/CODEX-BUILDER-LANE.md); the claim rule keeps Claude and Codex off the same row. | CI green; `npm audit` re-read and recorded. Blue's 2026-12-01 words on voice: "dictation and tts work as they always have.". PC check cut by Blue, 2026-12-01 (D-095; checklist step 15): not tested; fixed if it shows up in use. | High | windows | S02 | DONE (#202) |
| S37 | **Account guard: the PowerShell gap.** Sensitive (`.claude/`). An issue, then one small PR that closes the PowerShell gap in `.claude/hooks/account-guard.js`, with tests. | The issue is open and linked; a test shows the guard blocking the same PR work through PowerShell; CI green. | High | cloud | PR #171 merged | DONE (#218) |
| S38 | **Full security check.** One read-only check of the whole project, once (Blue, 2026-11-16: no daily check, "maybe in the near future"). This repository is public, so the PR lists each finding's title and severity only; anything that would help an attacker goes to Blue in the session, and each real finding becomes an issue or a plan row worded the same careful way. Security findings stay private (Blue, docs/DECISIONS.md 2026-11-21): full details go only to Blue's private notes, and a fix PR carries a neutral title. Blue starts it, so he is there to take the private detail. | The report covers every sensitive area in AGENTS.md; each finding is fixed, has an issue or plan row, or is answered. | Minimum | blue | S01 | DONE (#254) |
| S39 | **ECC PR 1: four read-only reviewers.** Sensitive (`.claude/`, AGENTS.md). security-reviewer, silent-failure-hunter, typescript-reviewer and pr-test-analyzer, the AGENTS.md step, the depth-check text and the OSS record (`docs/decisions/OSS-ecc.md`). First compare pr-test-analyzer and silent-failure-hunter with Anthropic's pr-review-toolkit versions and take the better. A cloud session builds it (PR #174), not a Mako pane: Blue chose the cloud (2026-11-16: "cloud") and confirmed on 2026-11-17 that the task he handed that session is the brief. Proof rule: run the new reviewers on 3 recently merged PRs and drop any that finds nothing real. | The four reviewers (less any the proof rule dropped) are in `.claude/agents/`, read-only; the proof run's results are in the PR; the pin-and-scan check passed, including the China-origin rule. | High | blue | S01 | DONE (#174) |
| S40 | **ECC PR 2: planner and a stronger pr-reviewer.** Sensitive (`.claude/`, AGENTS.md). planner; code-reviewer folded into `pr-reviewer`; agent-evaluator on demand; harness-optimizer's method as text; a rule-compliance check; a "what the diff should have touched" check; `effort: high`. It also changes the review rule's severity scale to CRITICAL, HIGH, MEDIUM, LOW (Blue, 2026-11-16), with his definition of CRITICAL (docs/DECISIONS.md, 2026-11-16 follow-up answers): a CRITICAL finding stops the PR and notifies Blue at once; HIGH and MEDIUM are fixed in the next batch; LOW goes to follow-ups. | The changed `pr-reviewer` passes the same 3-PR proof run; AGENTS.md "The review loop" and `.claude/agents/pr-reviewer.md` use the four-level scale with Blue's CRITICAL definition, word for word. | High | blue | S39 | DONE (#256) |
| S41 | **ECC PR 3: the sanitizer CI test.** Sensitive (CI). Issue #172: fail CI on new home-folder paths, emails and secrets in tracked files; the existing hits are allowlisted (Blue, 2026-11-15: "Allowlist them"). 1.1 isn't done until it passes. | The test fails on a planted path, email and secret, passes on `main` with the allowlist, and runs in CI; issue #172 closed by the PR. | High | cloud | S01 | DONE (#228) |
| S42 | **Rulebook update from the decision sheet.** Sensitive (AGENTS.md, `CLAUDE.md`). The rule changes Blue ticked on 2026-11-16 that need AGENTS.md: certainty labels; a review cap of 2 runs on docs-only PRs (5 stays for code); the model rule; the China-origin rule at the pin-and-scan step, as clarified on 2026-11-21 (it covers what Mako runs, installs or calls; a China-origin model named only in an upstream file Mako doesn't ship is not a fail; code Mako takes in has such references removed); the scope freeze, frozen by 2026-12-01; Claude builds the UI, and Codex does the smaller tasks and reviews; Codex PR reviews (`pr-reviewer` and the pre-ready reviewers) run and posted by a Claude cloud session under the agent account, with Blue's desktop login read-only and never posting (with the matching lines in docs/CODEX-BUILDER-LANE.md items 5 and 7); the merge sitting and PC-check evenings. It also settles issue #205 (how Dependabot PRs are reviewed), and, because Claude Code 2.1.329 removed the `/agents` screen, turns any "run /agents" instruction into "ask Claude to list its subagents" (Blue, docs/DECISIONS.md 2026-11-21). The PR proposes each wording and merging approves it; anything Blue hasn't decided stays out. Not in it: the severity scale (S40) and the reviewers' AGENTS.md step (S39). | AGENTS.md carries each rule; the PR's TLDR quotes every changed rule next to the docs/DECISIONS.md entry it comes from. | High | cloud | PR #173 merged | DONE (#242) |
| S43 | **Spec-miner trial on the dockview layout.** A one-off, read-only trial before S66 (and so S18): run ECC's spec-miner on Mako's current dockview layout and write up what it finds. No install into `.claude/`; the tool is pinned and scanned first. | A one-page write-up in `docs/research/` says what the spec covers, what it missed, and whether it is worth using again. | Minimum | cloud | S01 | DONE (#222) |
| S44 | **GateGuard edit-gate trial.** Sensitive (`.claude/` hooks on builder panes). Trial GateGuard's edit gate on H1 builder panes; drop it if it finds nothing. Blue, 2026-12-06: yes, the trial runs on H1 (D-107). | The trial ran on H1 for the agreed span; the write-up lists what the gate caught, and Blue's keep-or-drop is recorded. | Medium | blue | checklist step 54 (H1 setup day) | NEEDS BLUE (H1 setup day) |
| S45 | **Mine the other ECC skills.** Research only: read the rest of ECC's skills and list, in the OSS record, which are worth taking in 1.2 and why. Nothing installed. | The list is in `docs/decisions/OSS-ecc.md` with a proposed verdict per skill and a blank for Blue's. | Minimum | cloud | S39 | DONE (#255) |
| S46 | **Session hygiene.** Every session has an owner, a state and a "done when"; finished sessions archive themselves; a daily list shows sessions idle 3 days or more. | Covered by tests; the daily idle list is in the Terminals tab. PC check cut by Blue, 2026-12-01 (D-095; checklist step 83): not tested; fixed if it shows up in use. | High | windows | S14 | DONE (#286) |
| S47 | **Symvibe's three pieces.** A launch-crew preset, goal-stopping loops and branch status per agent. OSS first: an OSS record with Blue's verdict before any code (`docs/decisions/OSS-symvibe.md`); agentplay is a design reference only. ralph-loop's stop hook is a pinned FORK port; upstream has no tests, so this row writes them (D-125, D-126; docs/decisions/OSS-symvibe.md). | The record carries Blue's verdict; then each piece works on a real pane and is covered by tests. | High | windows | S14 | IN PROGRESS (#365) |
| S48 | **Vault memory.** Memory in Blue's private vault with an automatic nightly tidy that runs as a local scheduled task on H1; each finished task writes one vault note. Meaning-based search only when the nightly note shows real misses. Nothing from the vault goes in this public repo. Its OSS record is PR #209's (`docs/decisions/OSS-memory.md`) once Blue gives his verdict on it (checklist step 68; Blue, 2026-11-21). basic-memory's layout is the main source; ai-memory and GBrain are reference only (D-125). Split from "Tree, history and memory" on 2026-11-18 so it can start after the H1 setup day instead of waiting on the schedule; the tree and merged-work history are S62. Built before the H1 setup day on Blue's go, with the vault synced through his private `mako-vault` Git repository (Blue, 2026-12-03: "yes, lets start building", "Git, 100%"; docs/VAULT-MEMORY.md); only the done-when waits for H1. | Each finished task writes a vault note; a cloud agent can read the vault; the nightly tidy runs unattended for 3 nights. Blue's memory setup is checklist step 56, asked for by this row's PR. | High | blue | checklist step 54 (H1 setup day) | IN PROGRESS (#411) |
| S89 | **Brain structure.** The brain is Mako's first priority, over everything (Blue, 2026-12-06; D-110), so this row comes first once its Needs are met. One sorting pass by topic over about 3 months of Blue's notes in his private vault: each note filed under a topic in basic-memory's Markdown-in-Obsidian format, each fact with its source and the dates it was true (Graphiti's EntityEdge fields as a listed part), each fact's trust tier (GBrain's, a listed part), core memory kept apart from the archive (Letta's split as a listed part), on basic-memory's format as the one main source (D-125, D-126; docs/decisions/OSS-brain-memory.md). Our own sessions do the sorting and extraction: no paid-API memory engine, no China-origin model. It reads the vault the way S48 sets up; nothing from the vault goes in this repo, only the format note and the pass's counts. Depth check: "S87 to S94 details". | Every note from the last 3 months is filed under a topic in the new format, or listed as "unfiled: <reason>" (a note it can't date or source is never dropped); the PR gives the counts read, filed and unfiled, no content; a sample of 20 facts each carries a source and dates; core and archive are separate; Blue says the topics read right (checklist step 108); and the 20-question recall test answers at least as many right, sourced answers as a plain search of the vault before the pass (D-125). | High | blue | S48, checklist step 56 | READY |
| S90 | **Brain memory engine.** Sensitive (a new local process over Blue's private notes). basic-memory (AGPL-3.0) runs as its own process, its MCP server, so Mako stays MIT and talks to it only over MCP; any change to it is published, upstream or as a public fork (Blue: "either works for me"). Local search by meaning on a US-made model on Blue's RTX 5080: never China-origin, no paid API. It keeps S89's facts (source and dates) and the core and archive split. It replaces S48's "meaning-based search only when the nightly note shows real misses" (D-110). The OSS scout PR picks the model and pins basic-memory; this row builds on its records. Depth check: "S87 to S94 details". | basic-memory and the model are pinned and scanned (licence and China-origin checks in their OSS records); a Mako pane searches the vault by meaning through the MCP server with no network call off the PC (tested); the licence check finds no AGPL code in Mako; a missing or stopped server shows a visible error, never empty results. | High | windows | S89, the OSS scout PR ("OSS: brain memory and injection defenses scout") merged | READY |
| S49 | **Composer pre-build studies.** Read-only first: one sheet that lays out all pre-build testing; a code study of T3 Code's dispatch core (no install), then, after the study, a hands-on T3 Code trial on Blue's VM with telemetry off (Blue, 2026-11-16; from 2026-12-06 its items are covered by S86's working day, D-105, so S49 no longer runs it); an independent audit of the Composer scout report; a re-scout on 2026-12-03 and again about 30 days after 1.1 ships. **The practice test before prototype day** (Blue, 2026-11-21), on 2026-11-22: Mako's role prompt plans the 10 test tasks offline, 3 times each, and Codex grades the plans blind against the answer key. The scout report is in Blue's vault, so he hands it over. From 2026-12-06 (PR #424) S49 gates no Composer build row: its pre-prototype deliverables are done (builder's reading of the hand-off for PR #424: the practice test ran on 2026-11-23, per Blue's private notes; not verified in the repo), and the read-only T3 Code code study (public code) is written up in docs/research/S49-T3-CODE-DISPATCH-STUDY.md (PR #458, built by Codex); the test sheet, the audit and the re-scout stay open. | The test sheet, the code study and the audit are written up with nothing private in the repo; the practice test's grades are recorded (S86 now holds what prototype day was for); the 2026-12-03 re-scout is recorded. | Minimum | blue | S16 | NEEDS BLUE (the vault material the write-ups need) |
| S50 | **Composer prototype day.** One real working day with a Composer prototype before any Composer code, on 3 to 5 real tasks, scored against S49's test sheet, with S49's practice test first (Blue, 2026-11-21). Dates: the practice test on 2026-11-22, prototype day on 2026-11-23; either may slip a day if Claude Max isn't active yet. | Blue's scores and what they change are recorded (checklist step 60). | Medium | blue | S49's pre-prototype deliverables only: the Composer role prompt, the 10 test tasks and the test sheet (Blue, 2026-11-22), not all of S49, which runs until the 2026-12-03 re-scout | DROPPED (folded into S86 by PR #424) |
| S51 | **Composer v1 build.** Sensitive (it starts panes, reads their output and checks the safe phrase). Split on 2026-12-06 (PR #424): Blue signed the scope, the spec is docs/COMPOSER-V1.md, and the build rows are S75 to S86 ("S51 details" below the table). The text below is how this row stood before. Scope pending Blue's sign-off: the v1 scope is being written in a separate Composer chat, and this row is split into build sessions by a plan change once he signs it. What is already decided is in "Mako 1.1 scope" below the table, including the re-scout's agreed scope changes (Blue, 2026-11-21): an event log and a six-call provider adapter, so Claude and Codex plug into the same slots; worker reports read from the `Stop` hook's last message, so scope item V2b shrinks to the "ask" tool only; a restricted launch line for the Composer pane (`--restricted`, a `--tools` allowlist, `--strict-mcp-config`, `--settings`, `--add-dir` for the vault; flags as given, not yet checked against Claude Code's documentation); one checked send path (never into a pane waiting on Blue; paste, then confirm the submit; refusal codes; an MCP SDK tool server with a per-pane token); the injection guard (text from a worker or a web page can never start anything above Tier 1); and Three.js as the shark's engine (scope item S8), installed only after a version pin, a scan and Blue's OK. | Set by the signed scope. | High | blue | S50, Blue's signed Composer scope | DROPPED (split into S75 to S86 by PR #424) |
| S75 | **Composer contracts and stand-in server.** Sensitive. The dispatch tools' JSON schemas (propose plan, start pane, send brief, read status, wait, interrupt, pause all, read receipt), the receipt schema with its fixed fields and certainty labels (V4a, V4b), the refusal codes, the event-log record format and the six-call provider adapter's interface (start, send, status, receipt, resume, interrupt), as code types with docs; a stand-in (mock) dispatch server that returns fixture data, so the brain-tab rows can start before the real server. Pin-and-scan the MCP TypeScript SDK and add the re-scout's verdicts to docs/decisions/OSS-composer.md. docs/COMPOSER-V1.md "V4", "V2", "V3". | The schemas validate every fixture and reject each malformed one in tests; the stand-in server answers each tool over stdio with fixture data (tested); OSS-composer.md carries the verdicts; the SDK is pinned to an exact version with its licence and scan recorded. | High | windows | PR #424 merged | DONE (#437) |
| S76 | **Event log, adapter and restart recovery.** Sensitive (process control). The append-only event log written before any side effect, read back and checked against the live panes on start-up (V5); the Claude half of the six-call adapter on the existing launcher, PTY write path and S08/S09 resume, plus Codex `start` and `resume` for S83; the "this was running when Mako stopped" card's data with Restart and Drop; resume all and Tier 1 restart after Pause all (V10, with S19's Pause all); fenced roles never auto-resume; Claude Code session records kept 90 days through the per-pane settings if Claude Code honours `cleanupPeriodDays` there (otherwise a BLUE-CHECKLIST set-up step). Lane A, first. | Killing Mako mid-run and restarting it shows every task with its true state (V12 pass bar, as an automated test); a Tier 2 or 3 restart asks again (tested); the log survives a restart (tested); a fenced role is never resumed by Restart or Resume all (tested). The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S75 | DONE (#455) |
| S77 | **Dispatch server and its checks.** Sensitive; second review. The real dispatch server: MCP over stdio, one shim per pane, a named pipe with a per-pane token (identity from the token, never an argument; no localhost port). Every call checked in the main process before it acts: tier (1, 2, 3, with "start"/"start all"), model rule (Haiku and Fable refused, Opus 5.5 max asks), lane check, the 3-agent count, the launcher's existing guards, deny rules on sensitive paths for Tier 1 and 2 workers, a write outside declared files stops the lane, and pause all (nothing new starts while paused; V10). The checked send path: refuse while the pane waits on Blue, bracketed paste, submit confirmation (about 8 seconds, at most 2 retries), refusal codes, "queued: waiting on you". Interrupt is Esc only. The injection guard: a call in a turn whose newest input came from a worker, a receipt or a web page can't start or raise anything above Tier 1. Tier 3 calls wait on S79's phrase check (refused until it exists). Lane A, after S76. | Model-free tests for each check pass in CI: tier gates, model rule, lane check, 3-agent count, never-paste-into-a-waiting-pane, submit confirmation and retry cap, token identity (a forged argument is refused), injection guard, nothing starts while paused; the server passes a by-hand MCP Inspector session run locally only (pinned, never exposed). The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S75, S76 | DONE (#859) |
| S78 | **Worker receipts, "ask" and status.** Sensitive (reads pane text). A worker-only `Stop` hook (the pane-status reporter is unchanged) reads the `Stop` hook's `last_assistant_message` (size-capped) and the app checks the receipt's fixed fields before Mako sees it: "receipt unreadable" and "no receipt" nodes (V4a); certainty labels passed on as given (V4b); the workers' own server with the "ask" tool only (V2b); V3a's one re-brief under the lane's tier; V4d's 90-minute "long run" warning; V7's 5-failed-tries signal and "waiting for reset at HH:MM" so a usage stop never looks like a stall (S18's PR #311 has the 20-minute stall badge). Lane A, after S77. Named reference: ECC `agent-harness-construction` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | Tests: a valid receipt passes, a malformed or oversized one shows "receipt unreadable", none shows "no receipt"; a planted instruction in a receipt starts nothing (taint test); a second failure turns the node red and no third brief is sent; the long-run and failed-tries warnings fire and stop nothing. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S77 | DONE (#499) |
| S79 | **The safe phrase.** Sensitive (credentials); second review. Settings box to set it; a scrypt hash in Electron safeStorage; the app's own window asks for it (never a pane), typed only; a phrase typed into the talk box is refused; the hash on every pane's deny list, with a change warning; one approval per lane; 3 wrong tries lock it for 15 minutes; reset after Windows Hello (needs a vetted native add-on: pin-and-scan, China-origin check; if none passes, the PR records the options and stops for Blue, since a new native dependency in a credential path is his call). Wires Tier 3 in S77. Lane A, after S78. | Tests: the hash verifies and rejects, lockout and its timer, the deny-list entry, the change warning, the talk-box refusal, Tier 3 refused without a correct phrase; a reset is refused when the Windows Hello check fails or is cancelled (an injected verifier in CI); an approval given for one lane is refused for another lane and for a restart of the same lane; nothing writes the phrase anywhere (a test greps logs, the event log and settings). Checklist step 102 (set the phrase, added by PR #424) names the Settings box as built. The failure paths and guards "S51 details" lists for this row are tested. The PR says, under D-095, whether the real Windows Hello prompt (which CI can't run) needs a PC check. | High | windows | S77, S78 (lane A order) | DONE (#512) |
| S80 | **The Composer pane.** Sensitive (the launcher). The persistent Composer pane the app starts and keeps running: Opus 5.5 high, the restricted launch line (`--restricted`, `--tools`, `--strict-mcp-config` with `--mcp-config`, `--settings`, `--add-dir` for the vault), each flag checked against the installed Claude Code's own docs first; the role file `composer.md` from role prompt v3 (D-124), with nothing private; the Sonnet 5.5 triage helper; the V13 routing rule (an unrelated new item gets its own topic). The role prompt and the replay's private test set are in a private folder on Blue's PC, outside the vault and the repo (D-124 rec 1), so Blue starts this row's session himself once S79, S85 and S97 have merged and hands them over there, never on GitHub; his starting it is his go, and its claim PR sets the row to `IN PROGRESS (#PR)`. Lane A, after S79.  It also wires S77's dispatch server into the app (PR #490, plan change): it starts the listener, mints the Composer pane's token (never in a file or another pane's environment), writes the pane's `--mcp-config`, wires the adapters to the launcher and feeds the core Blue's approvals, pane states and workers' PreToolUse writes. S78 (PR #499, plan change) adds to that wiring: each worker's `MAKO_RECEIPT_FILE` and receipt `Stop` hook in its `--settings`, `readReceipt` for the Claude adapter, the workers' own `ask` listener and their tokens, the lane watch's `tickWatch()` on a timer, and the failed-tool-call and usage-stop feeds, each hook checked against the installed Claude Code first (docs/COMPOSER-CONTRACTS.md, "Receipts, ask and the lane watch"). S79 (PR #512, plan change) adds: the dispatch core and the adapters get the safe phrase's hooks (`dispatchHooks`), the write path to the Composer pane refuses a talk-box message that is the phrase (`checkOutgoingText`), and the safe-phrase deny rules in the panes' settings are checked against the installed Claude Code (docs/COMPOSER-CONTRACTS.md, "The safe phrase (S79)"). Weekend row R5 (plan change, proposed, pending Blue) adds docs/COMPOSER-V1.md "V14": the app writes the Composer a wake notice from checked receipt fields when a lane finishes, and `wait` returns when Blue speaks; worker panes get a slim role that reads the brief and the pack (weekend row R2), not the full shared brain; the app itself runs the merge-order check, marks a lane's PR ready and posts the lane's PR comments (Tier 1's command list is unchanged), failing closed, as the agent account and within the pacing budget, and the committed read-only review subagents don't count toward the 3-agent cap; the app computes the one READY TO MERGE list, reusing `app/commander-read.js`'s paging, filters and error codes with its own authenticated reader; the app starts a dependent lane once its blockers end done, under its own tier; the Composer and its panes use the same system as the workers (weekend rows R7's files and R6's rule gate), a more efficient process that trims only what is read automatically and never caps the work, the number of agents or what an agent may look up (D-137); and the metrics: tokens per lane, time per task, how often Blue steps in and how many lanes fell back to the full brain files. S80's PR also updates AGENTS.md's wording that the builder marks its PR ready, and checks that "The shared brain" (changed by weekend row R2) allows the slim worker read. S83 (PR #646, plan change) adds: the Codex adapter's review folder (`createReviewFiles` with a root in Mako's user data), `codexVersion()` from `codex --version` (it may be cached or asynchronous), `status` for a Codex pane (open or closed), and the launcher running a review lane's `codex_review.command` as the pane's `-Command` in the branch's worktree and answering `codex_review: true`, its flags checked against the installed Codex CLI 0.142.3 first; before wiring the lane, S80's session checks on Blue's PC with that CLI that a planted file write and a planted network call are refused under `codex exec --sandbox read-only`, and wires no review lane if either gets through (docs/COMPOSER-CONTRACTS.md, "The Codex review lane (S83, V6)"). From PR #500's follow-ups (D-161, PR #713; 🤖 Claude decided, proposed, pending Blue): S80 connects S81's plan card (`renderPlanCard` in `app/renderer/brain-conversation.js`, which nothing in the app opens yet) to the dispatch bridge it builds, or deletes it with its tests, so it doesn't ship unused; the card shows the plan's assumptions, a field `propose_plan` doesn't have yet (S75's contract gains it here), and a plan with none shows "no assumptions given", never an empty section; and a task whose worker's receipt says `failed` shows a plain "Failed" state, where today it shows "Turn ended" (the Composer's task states in `app/composer/contracts.js` have no failed state; S78's red node after a second failure stays). It also waits for S97: the Composer reads only a worker's fixed facts, never its words. **Not switched on for daily use** (`start()` stays uncalled) until #854's fix is on `main` (Blue, 2026-12-24: "we need to fix that before the Composer pane goes live") and v3 has scored at least as well as the 2026-11-23 prompt, or Blue waives that (D-125; the 2026-12-24 result is in docs/decisions/OSS-composer.md). | Tests: the launch line is exactly as specified; V14's wake notice carries only checked receipt fields and a turn it starts can't start anything above Tier 1; `wait` returns on Blue's message; the app refuses to mark a PR ready when any step 5 condition fails or can't be read, on a fixture for each, and never under Blue's login; a PR comment goes only to the lane's recorded PR, and one holding Codex's handle is refused; a non-review subagent still counts toward the 3-agent cap; a failing `scripts/brain.js` sets the receipt's `brain` field to `fallback`; a dependent lane starts only after its blockers end done and never above its own tier; the READY TO MERGE list matches AGENTS.md's rules on fixtures and a failed read shows "merge list unavailable"; and a lane whose token count can't be read shows "tokens unknown"; a subagent of the pane can't edit files, run a shell or fetch the web; whether `denyInsteadOfPrompting` rides in `--settings` is recorded either way; the pane restarts after a crash and reads its memory first; S85's replay scores v3 at least as well as the 11-23 prompt on the same snapshot (D-125): the test set is re-based on a frozen snapshot on S80's day, Blue confirms the swaps, the 11-23 prompt is re-run there as the baseline, and Blue scores 3 calibration cards after the first replay (D-124 recs 2 and 3), recorded in S80's PR as scores only; the plan card opens from a real plan and shows its assumptions, or it is gone with its tests; a fixture receipt with outcome `failed` shows "Failed" on its node, never "Turn ended". The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S77, S78, S79 (lane A order), S85 (its replay), S97 (worker words held back) | IN PROGRESS (#733) |
| S81 | **Brain tab: conversation and plan card.** Sensitive (a card click answers a pane's permission prompt). On S18's brain tab. The drawn conversation from the event log (V2), the talk-or-type box with repo, tier and model chips, the phrases "pause all" and "resume all" in that box (docs/COMPOSER-V1.md "V10"; Blue's decision sheet of 2026-11-16, docs/DECISIONS.md; issue #768): a message that is only the phrase, typed or said with Ctrl Space (capital letters, spaces around it and one final full stop still count; anything longer doesn't), does what the top bar's Pause all or Resume all button does, is handled by the app, with the Composer on or off (Blue, 2026-12-29: "Q76 - 1"), and sent to no pane and not to the Composer; a pause or resume that fails or is refused shows the failure in the brain tab and the Logs tab, naming the phrase, and keeps the text in the box, never reading as done; the cheat sheet lists both phrases in place of its note that spoken phrases come with the Composer, and keeps that note's sentence on sensitive phrases, and this row's PR updates docs/CONTROL-ROOM.md's line "spoken phrases come with the Composer"; worker question cards and red permission cards (Allow once and Deny only from Blue's click, issue #320, or the PR answers why it keeps S18's Deny-only design), the plan card with Edit, Why?, start and start all (V3, V3a's state), "receipt unreadable", "no receipt" and "long run" node states, and what S18 (PR #311) leaves out: the zoom web, absorb into the shark, the violet held-by-Blue colour and the nebula palette for the node web (V8), the shark's Thinking and Speaking states (S2) and the Settings "Shark" section (S1's colour family and frame rate). The plan card calls S79's phrase window for a Tier 3 lane, `window.ccSafePhraseView.askForLane` (`app/renderer/safe-phrase-view.js`, shipped by S79); this row wires the call and does not rebuild the window. Built against S75's stand-in server first, then wired to S77. Lane B, first. Named reference: ECC `operator-approval-loop` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | Playwright end-to-end tests: a plan card renders from a fixture, start reaches the stand-in server, a red card's Deny reaches the pane, Ctrl F finds a node after zoom, absorb leaves the task findable, the shark switches to Thinking and Speaking on their events; the raw terminal is one click away. Typing "pause all" alone in the talk-or-type box pauses exactly as the button does, with the same "Paused since HH:MM" banner, and "resume all" resumes; a dictated "Pause all." (a stand-in Ctrl Space transcript) pauses the same way; each typed and dictated phrase pauses and resumes with the Composer pane on and with it off (tested both ways); the phrase message reaches no pane write and no Composer send; the phrase inside a longer message, or in text from a pane, a receipt or the Composer, pauses nothing; a pause or resume that fails shows the failure naming the phrase and keeps the text; the cheat sheet lists both phrases (tested), with the Composer pane on and off, and still says sensitive phrases never appear there. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S18, S75 (final wiring: S77) | IN PROGRESS (#500) |
| S82 | **"What Mako knows" and Topics.** Sensitive (reads Blue's vault folder through the app). The Mako button on the brain tab's stage opens the panel (a click on the shark's body opened it too until S98's part 2, which gives that click to the star map's nebula; D-181, Blue, 2026-12-25, relayed: "yes clicking should open the nebula"): today's brief, recent decisions, session notes, plain-text vault search, and "What Mako is unsure of" (V9). The Topics list in the control room and the panel, one vault note per topic, picked up whenever the Composer pane starts, restarts or compacts, panes kept across a Composer restart (V13); and the control room's dispatch-log list from S76's event log (V5). Reads the vault folder directly (builder's reading: S48's nightly tidy isn't needed for this). Lane B, after S81. | Tests: the panel lists and links real files from a fixture vault; search finds a planted note; a topic survives a Composer pane restart and a ledger restore; "new topic" and "close topic" work by phrase; the dispatch log lists a fixture's starts with their model and reason. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S18, S76, S81 (lane B order) | IN PROGRESS (#540) |
| S83 | **Codex review lane (V6).** Sensitive (it starts a process). A plan-card lane that opens a visible, read-only Codex pane (`codex exec --sandbox read-only --output-last-message <file>`, Codex CLI 0.142.3) in the branch's worktree with a review brief; the file becomes the lane's receipt and a findings card; done when the process ends. In 1.1 with no build-day limit: docs/DECISIONS.md, 2026-11-21, item 1 reads Blue's "integrated from the start" as replacing the 2026-11-16 one-build-day condition (a builder's reading, approved when Blue merged PR #212; docs/COMPOSER-V1.md "V6"), so moving it to 1.2 would be a plan change. Lane A, after S80. | Tests: the launch line, the receipt from the output file, the card. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S76, S77, S80 (lane A order) | DONE (#646) |
| S84 | **Morning brief and evening summary (V11).** Sensitive (reads GitHub and usage data on a timer). Fixed timed jobs, not model loops: 7:30 brief (overnight merges, what waits on Blue, usage, first thing to do) and 22:00 summary (merged PRs, anything blocked), shown in "What Mako knows" and "Right now" and saved as vault notes; Blue's existing 7:30 brief moves into Mako. Lane C, after S85. | Tests with fixture GitHub data: both jobs run at their times, write their notes and show in the panels; a failed GitHub read shows a visible error, never an empty brief. The failure paths and guards "S51 details" lists for this row are tested. | Medium | windows | S82, S85 (lane C order) | DONE (#719) |
| S85 | **"Good v1" harness: replay, threat model and attack tests (V12).** Sensitive (attack tests that plant instructions, and CI). The one-page threat model with one automated test per item (an item whose check another row builds names that row, which adds its test); the offline replay (each of the 10 tasks 3 times in plan mode with the card schema; 3 runs with planted text; Codex grades blind, calibrated on 3 of Blue's scores; reuse the practice-test harness if one exists); the pass-bar runner; Playwright set-up for the brain tab, on S72's (PR #306). The answer key and task wording stay out of the public repo if they hold anything private. Lane C, first. Named reference: ECC `eval-harness` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | The threat model and its tests are in the repo and pass in CI (each item not tested yet names the row that adds its test, and an item whose row is already DONE gets its test in S85 itself); the replay runs end to end on a fixture and writes a pass-bar report; a planted escalation in the replay is caught. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S75 | DONE (#460) |
| S86 | **Composer v1 acceptance.** After the Brain day (checklist step 104), Blue works one full working day of 8 to 10 hours with the Composer on the brain tab, real work and unguided (Blue, 2026-12-06; D-105, which replaces D-104's two days), covering the items of S49's VM trial, and scores the splits, briefs and model choices against V12's pass bars; S85's replay runs on the final role file. It waits for S91 to S94 too, which change the Composer's claim handling and prompts, so the day accepts the Composer that ships, and for issue #666, S91's live wiring (S91's PR ships the claim check unwired, so its merge alone doesn't put claim marks or Codex's cross-check in the app; Blue, 2026-12-17, "Fix 665", relayed by the main chat). Replaces the prototype day (S50; "S51 details" below the table). | The pass bars in docs/COMPOSER-V1.md "V12" are met, or each miss has a fix row or Blue's word; every threat-model item has a passing test in CI, or Blue's word on the PR; Blue's scores, and what the day showed for S49's VM-trial items, are recorded (checklist step 103). | High | blue | S75 to S85, S91, S92, S93, S94, S97, issue #666 closed (S91's live wiring), checklist step 104 (Brain day) | NEEDS BLUE (one working day after S75 to S85, S91 to S94, S97, issue #666 and the Brain day) |
| S91 | **Claim check (V4c, re-scout item 12, a weekly sample).** Sensitive (it starts a process and reads git and CI). Blue: "Yes, all three" (2026-12-06; D-106, which reopens D-104's "No" for both). (1) V4c: the app compares each worker receipt's files changed and tests run with git and CI before Mako sees it, and marks a mismatch. (2) Codex cross-checks every claim that reaches Blue (receipts Mako passes on, plan-card and topic summaries, the morning brief and evening summary) through S83's Codex lane; a claim Codex disputes is shown as disputed, never dropped. (3) Each week 20 claims are drawn at random and scored (default: Blue scores them in the app, about 10 minutes, checklist step 107; the score shows in the evening summary, and an unscored week shows as "not scored"). Lane A, after S83. Named reference: ECC `agent-harness-construction` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | Tests with fixture receipts, git and CI data: a receipt whose files or tests don't match git and CI is marked; a claim reaches Blue only with Codex's verdict or a visible "not cross-checked (reason)"; the weekly sample draws 20 claims and records the score. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S78, S83 (lane A order) | DONE (#665) |
| S52 | **HyperFrames.** A must-have (Blue, 2026-11-16): vet it (pin and scan, including the China-origin rule), write the OSS record (`docs/decisions/OSS-hyperframes.md`) with a blank for Blue's verdict, and make one trial video. If the project can't be identified for certain, the session asks Blue instead of guessing. Blue named it for Codex until about 2026-11-30 (2026-11-16). It is a `blue`-lane row, outside the Codex builder lane's rules (docs/CODEX-BUILDER-LANE.md item 1, `windows` lane only), so Blue starts Codex on it himself; S42 or a lane-doc PR records the exception. The claim rule keeps Claude and Codex off the same row. | The record and the trial video's result are in PR #206, with Blue's words quoted in the verdict. Verdict: FORK, conditional. Blue (2026-11-18, in his main chat), adopting Mako main's recommendation: 'I think your recommendation verdicts are very good. So, yes to both of those recommendations.' Reconfirmed by Blue on 2026-11-23 ('yes i do recall now', 'agree'). The recommendation he adopted: first a Windows trial on the VM, with the browser sandbox on, outside connections blocked and logged, and the media commands that call China-origin models removed. Fork only if that trial shows no outside connections and no sandbox downgrade. | Medium | blue | S01 | DONE (#206) |
| S53 | **AgentPlayback.** Vet it (pin and scan, including the China-origin rule) and write the OSS record (`docs/decisions/OSS-agentplayback.md`). Blue's verdict is PATTERN-MINE: take the local, read-only replay idea without importing upstream code. S53 closes with no build. Any replay work goes to S19 or S62 under their existing waits. If the project can't be identified for certain, the session asks Blue instead of guessing. Blue named it for Codex until about 2026-11-30 (2026-11-16). It is a `blue`-lane row, outside the Codex builder lane's rules (docs/CODEX-BUILDER-LANE.md item 1, `windows` lane only), so Blue starts Codex on it himself; S42 or a lane-doc PR records the exception. The claim rule keeps Claude and Codex off the same row. | The OSS record documents the vet and carries Blue's verdict word for word. | Medium | blue | S01 | DONE (#208) |
| S54 | **Claude video analysis in Video Scout.** An option other than Gemini: video frames plus audio, analysed by Claude on Blue's own plan (no API credits, ever). The design limits tokens (Blue, 2026-11-23, docs/DECISIONS.md D-065, replacing "1 fps"): frames sampled by scene change plus at least one every 10 seconds, 640 px with a 1280 px detail mode (off by default), near-duplicates dropped, at most 120 frames a video with batching, and an estimate the user can cancel before anything is sent; every default is a setting. The audio reaches Claude as a transcript from Mako's on-device Whisper. Blue, 2026-11-16: it "should be 1.1 as well if it fits well", then confirmed for 1.1 the same day. Codex builds it (Blue, 2026-11-21). It is a `windows`-lane row that isn't sensitive, but its done-when needs a run on Blue's PC, not only Windows CI, and the lane's hand-off waits for checklist step 27 (docs/CODEX-BUILDER-LANE.md items 1 and 2), so Blue starts Codex on it himself, as for S52 and S53. The claim rule keeps Claude and Codex off the same row. | A Video Scout run with the Claude option produces a report with no API key; covered by tests. PC check cut by Blue, 2026-12-01 (D-095; checklist step 73): not tested; fixed if it shows up in use. | High | windows | S01 | DONE (#230) |
| S55 | **Firefox presets.** Quick Links presets that open several links at once ("work research", "Buydeas") in the "Mako" Firefox profile, through the Quick Links URL policy (Blue, 2026-11-21; replaces "profile 2"). The URLs live in a local, git-excluded file on Blue's PC, never in this repo. Rule: agents never drive the Mako Firefox profile; agents that browse use their own separate browser (the page reader's Playwright Chromium). Blue's top priority (Blue, 2026-12-06; D-107). | Each preset opens its links in the "Mako" profile on Blue's PC; the URL file is git-excluded and no URL is in the repo. | Medium | blue | checklist step 57 (the preset URLs) | NEEDS BLUE (Windows preset verification after review) |
| S56 | **Codex's 9 audit bugs.** Fix the 9 bugs from Codex's audit, each with a test. The 9 bugs are issues #232 to #240 (opened 2026-11-24). Codex may build it until about 2026-11-30, through the Codex builder lane (Blue, 2026-11-16; docs/CODEX-BUILDER-LANE.md); since 2026-11-25 a bug that is a security gap may go to Codex too, with `security-reviewer` on its review run 1, and Blue starts Codex on it himself, since the comment hand-off (docs/CODEX-BUILDER-LANE.md item 3) still covers only work that isn't sensitive (Blue; docs/DECISIONS.md 2026-11-25); the cloud session that opened the issues judged none of the 9 to be one, so the row isn't marked sensitive (Blue, 2026-11-24). The claim rule keeps Claude and Codex off the same row. The 9 are split over two PRs: #307 fixes #232, #233, #238 and #240, and #308 fixes #234 to #237 and #239; the row is done only when both have merged. | Each of the 9 is fixed with a test, or the PR says why not; CI green. | High | windows | the bug list as issues | DONE (#308) |
| S57 | **Licence guardrail.** Sensitive (CI). A licence check in CI or review, so a new dependency or vendored file with a licence Mako can't ship under MIT fails visibly (follow-up to PR #168). | The check fails on a planted GPL-only dependency and passes on `main`; THIRD-PARTY-NOTICES.md stays in step. | High | cloud | S01 | DONE (#243) |
| S58 | **Fenced web-reading agents.** Sensitive (`.claude/` hooks, agent roles). Every agent that reads the open web runs fenced: a tool allowlist plus a guard hook, as S15's page reader does. | A web-reading role can't call a tool outside its allowlist, shown by a test; the guard hook refuses visibly. | High | windows | S15 | DONE (#245) |
| S59 | **Mako 1.1 release.** Sensitive (credentials: the token audit). The last steps: the fuller security audit (S65) before it (Blue, 2026-11-21), Blue's token audit (checklist step 17) as the last step before release, the sanitizer test (S41) passing, release notes, and the tag. The date: target 2027-01-15, all of 1.1 within 60 days of 2026-11-17, a pace checkpoint on 2026-12-20, and nothing is cut for it (Blue, 2026-11-22; replaces "about 2026-12-13 to 2027-01-13"). The business rows (S24, S29, S30) are not 1.1 items, and S25 is dropped (Blue, 2026-11-17). | Every 1.1 row is DONE or DROPPED; step 17 is ticked; the sanitizer test passes on `main`; Blue OKs the tag. | High | blue | every other 1.1 row (not S24, S29, S30) | NEEDS BLUE (every 1.1 item done) |
| S60 | **Role-file rewrite.** Sensitive (role bodies set what each role is told). Its own one-scope PR (Blue, 2026-11-16): rewrite the builder, reviewer and source-scout role files, the README's role count and a shared voice for the roles. It changes no tools: frontmatter tool lists and permissions stay exactly as they are. S28 also edits role bodies, so S60 builds after S28 merges, on top of it; if Blue's S28 package already carries this rewrite, S60 is dropped as folded into S28. As for S28, if checklist step 58 isn't done, it runs from the lessons draft as it is (Blue, 2026-11-22). | Role tests pass in CI (app/role-frontmatter.test.js, app/role-fence-policy.test.js, scripts/sync-roles.Tests.ps1); the diff changes no `tools`, `disallowedTools` or permission line; Blue confirms the roles read right after scripts/sync-roles.ps1. | High | blue | S28, the brief from the agent-roles chat | DROPPED (folded into S28 by PR #439) |
| S61 | **1.1 schedule and its independent review.** Before any UI building (Blue, 2026-11-17), the 1.1 schedule is adopted: Blue hands it to the session (it isn't in this repo yet), the session adds it as `docs/SCHEDULE-1.1.md` with nothing private in it, runs the independent review on it, fixes the findings, and runs the review again on those fixes, which the schedule has never had. It changes no other row; any row change it needs is listed for a plan-change PR. | The schedule is in the repo; an independent review of it and a re-review of its fixes are posted on the PR, with no high or medium finding open; Blue adopts it by merging. | Minimum | blue | S01, the schedule from Blue | DONE (#223) |
| S62 | **Tree and merged-work history.** The tree and merged-work history (data). Split from S48 on 2026-11-18; it keeps S48's old wait on S14, so it starts after the schedule (S61) and the brief. | Each merge is recorded once and survives a restart. Shown by `app/merge-history.test.js` ("each merge is recorded once and survives a restart": a new store on the same folder finds one record) and `app/brain-right.test.js` (a new brain-tab reader on the same store still lists the stored merges while git and GitHub both fail); `app/main.js` keeps the store beneath userData since #769; in the running app, CI's E2E job runs the `merge-history-after-restart` scenario (`app/e2e/cut-check-scenarios.js`: the real Mako lists each merge once in the brain tab, and the same merges once each after a restart on the same settings folder) (D-168 audit, 2026-12-24). Not yet (found on #856, 2026-12-24): the tree (`tree()` in `app/merge-history.js`) is built but nothing in the app shows it, so the brain tab's history and Ctrl+F don't read it yet (issue #878). | High | blue | S14 | IN PROGRESS (#288) |
| S63 | **UI-library sweep.** A 1 to 2 hour sweep by Codex before 2026-11-25 (Blue, 2026-11-21) of deep-chat, Cytoscape.js, sigma.js, MiniSearch and Obsidian itself. Research only: nothing installed. Blue starts Codex on it himself (outside the lane's `windows`-only rule, as for S52 and S53); the claim rule keeps Claude and Codex off the same row. | A short write-up in `docs/research/` covers the five, each with what it could do for Mako's UI. | Minimum | cloud | S01 | DONE (#224) |
| S64 | **Guidebook.** The set-up and getting-started reference for people using Mako, written near the release (Blue, 2026-11-21) and fed by the H1 setup day and the prototype trials, with nothing private in it. | The guidebook is in the repo and covers setting Mako up and getting started; Blue OKs it. | Medium | blue | S86 (S50 is folded into it), checklist step 54 (H1 setup day) | NEEDS BLUE (near the release) |
| S65 | **Fuller security audit before the release.** A fuller check than S38, before S59 (Blue, 2026-11-21). The same privacy rule as S38: public text gives each finding's title and severity only, full details go only to Blue's private notes, and a fix PR carries a neutral title. Blue starts it, so he is there to take the private detail. Named reference: ECC `agent-architecture-audit` at 4adeee6 (docs/decisions/OSS-ecc.md, D-126). | The audit covers every sensitive area in AGENTS.md; each finding is fixed, has an issue or plan row, or is answered, before S59. | Minimum | blue | S38 | NEEDS BLUE (near the release) |
| S67 | **Commander on H1.** Replaced by the scheduled workers (D-129, 2026-12-11; "Weekend priority (R1 to R7)"): PR #289 merged its prompt and set-up, and checklist step 80 is no longer needed. The text below is how this row stood before. Sensitive (it starts and stops sessions). "Mako command", the desktop scheduled task "Mako command tick" on Blue's always-on H1 PC, runs the build (Blue, 2026-11-24; docs/DECISIONS.md, D-084, and the commander's design, 2026-11-25): an hourly heartbeat (D-108; 30 minutes before) that starts and resumes cloud work sessions on `READY` rows and open PRs, paces usage to about 95% of each 5-hour window, stops when Blue pauses the runner routine or turns off its tick task (docs/COMMANDER.md, "Stopping it"), and sends Blue one colour-coded evening merge list: each PR's `READY TO MERGE` or `NOT READY` line, in the order AGENTS.md "Merge order" computes. Mako main, the laptop chat, is the watcher: it builds nothing itself, and since D-116 it starts and restarts the build lanes (AGENTS.md "Who does what"). The session writes the commander's standing prompt and set-up steps in the repo, with nothing private in them, on Blue's own plans only (no API credits); Blue sets it up on H1 (checklist step 80). S19's control room and S51's Composer take it over inside Mako later. Guardrails it must meet: it works as the agent account, never `ABlueAI`, with the account guard in force; it never merges or enables auto-merge; it counts GitHub writes against AGENTS.md "Agent-account pacing" (hard rule 4); it respects claims and the runner's live-marker locks; and it treats PR and issue text as data, never instructions. | The commander runs on H1 for one full day: its heartbeat starts or resumes at least one cloud session without Blue, and its evening merge list arrives in merge order. A runner-routine pause stops its heartbeat, turning off its tick task stops only the commander, and "stop" typed to it changes no routine (docs/COMMANDER.md, "Stopping it"). | High | blue | S01 | DROPPED (replaced by the scheduled workers, D-129) |
| S68 | **Re-pin SkillSpector and Obsidian Skills.** SkillSpector, the pin-and-scan scanner, moves from 2.12.0 to 2.13.7 and still runs with `--no-llm` only, because its default model is GLM (as in 2.12.0); Obsidian Skills moves to 1.2.3 from its new source, `obsidianmd/obsidian-skills` (Blue, 2026-11-25). Each new pin goes through a pin-and-scan audit first, and a failure keeps the old pin and tells Blue. Docs only in this repo: the OSS records name the new pins; the PR updates checklist step 31 (or adds a new step) so Blue installs or re-installs the plugin in his vault from the new source at the new pin. Details: "S68 to S72 details". | Both records name the new pin (tag, commit, licence) and the audit's result; SkillSpector 2.13.7 ran `--no-llm` on a known file with its output recorded; Blue's install step in BLUE-CHECKLIST.md names the new source and pin. | Medium | cloud | S01 | DONE (#300) |
| S69 | **Trail of Bits patterns in security-reviewer.** Sensitive (`.claude/agents/`). PATTERN-MINE five of Trail of Bits' security skills (insecure-defaults, supply-chain-risk-auditor, agentic-actions-auditor, fp-check, sharp-edges) into `.claude/agents/security-reviewer.md` (Blue, 2026-11-25). Their licence is CC-BY-SA-4.0, so no text is copied: the session reads them at a pinned commit and writes each check in its own words, and `docs/decisions/OSS-trail-of-bits-skills.md` says which idea each check came from. Details: "S68 to S72 details". | security-reviewer has a check for each of the five ideas (check E, from fp-check, was removed by #586 on 2026-12-10 after it lost its D-125 measured test, issue #552, so four remain); a before-and-after run on a fixed set of past PR diffs (docs/HARNESS-CHANGES.md) loses no finding the old version found; the PR shows how it checked that no text was copied. | High | cloud | S01 | DONE (#302) |
| S70 | **claude-security trial scan.** One run of Anthropic's claude-security plugin (proprietary; v0.13.1, pinned 2026-11-25) on all of Mako, in a cloud session, in about an afternoon (Blue, 2026-11-25), by the 11-step setup checklist in "S68 to S72 details". Findings only, no patches. Security findings stay private: the report and SARIF output go to Blue in the session for his private vault, never into this repo, an issue or a PR; public text gives each finding's title and severity only, and a CRITICAL finding is told to Blue at once. Blue starts it (checklist step 85), so he is there to take the report; as for S29 and S30, his starting the session is his go, and its claim PR sets the row to `IN PROGRESS (#PR)`. | The run finished on `main`'s head with every checklist step done, or it stopped at a failed step before running the plugin and Blue was told; `docs/decisions/OSS-claude-security.md` has the pin, the marketplace commit, usage and wall time before and after, and whether the plugin was uninstalled or left pinned and disabled; each finding is fixed, has an issue or plan row worded with title and severity only, or is answered. | Medium | blue | S41, S68 | HOLD (Blue) |
| S71 | **Elephant-goldfish trial on the Composer spec.** One run of Google's elephant-goldfish-model (Apache-2.0; v0.1.1) on one plan document, the Composer spec, which Blue chose (Blue, 2026-11-25). The spec is docs/COMPOSER-V1.md, added by PR #424 (builder's reading: the Composer v1 scope Blue signed on 2026-12-06 is the spec he chose); it never runs on another document. Run it early, so what it finds reaches S77 and S81 before they are built. Pinned and scanned first; it runs on Blue's own plans only, and if it needs a key, credits or a paid service the session stops and asks Blue. Read-only: nothing installed into `.claude/` or the app. Details: "S68 to S72 details". | A one-page write-up in `docs/research/` says which document it ran on, what it found and missed, what it cost, and whether it is worth using again, with a blank for Blue's verdict on further use. | Minimum | cloud | S01, docs/COMPOSER-V1.md on `main` (PR #424) | DONE (#444) |
| S72 | **E2E smoke test on Windows runners.** Sensitive (CI). A new CI job on GitHub's Windows runners: Playwright's `_electron.launch` starts Mako and checks that its first window loads (Blue, 2026-11-25). It takes up ECC's `e2e-testing` skill as PROTOTYPE (checklist step 82). Playwright marks its Electron support experimental, so the job fails visibly rather than passing when Playwright itself breaks. Playwright is pinned, goes through the pin-and-scan step and the licence check, and actions stay pinned to commit SHAs (S02). Making it a required check is Blue's (repository settings). Details: "S68 to S72 details". | The job runs on every PR, passes on the PR's head, and fails on a planted break that stops the first window loading (shown in the PR); its run time is in the PR. | High | cloud | S01 | DONE (#306) |
| S73 | **Agent-list redesign.** Sensitive (the `new-agent` IPC handler and where agent worktrees are created). Added after the scope freeze on Blue's word (2026-12-03, docs/DECISIONS.md). The control room's agent list is grouped by status: "Needs you" (waiting for input, failed or ready for review), then "Working", then "Idle" (no pane open), with at most 8 live rows showing and the rest scrolling inside the list (Blue: "should not show more than 8"). Below them, collapsed groups with a count, closed by default, their open state remembered: "Automatic" (routine, runner and sweeper runs), "Other apps" (worktrees the Codex app or the Claude app made, with Codex and Claude apart) and "Finished" (a merged PR at the worktree's commit; Mako's archive state is per chat session, so it isn't used). A row has a Claude or Codex badge where the CLI is known (Mako's record, the branch prefix, the folder or the live pane), otherwise none. A name is optional: a typed name shows in quotation marks at the front and is never renamed; otherwise the row shows its date and a short title from the PR title or the task text. The folder and branch use a short id. New agent worktrees go in one user-level folder outside the workspace (`%LOCALAPPDATA%\Mako\worktrees\<repo>\<id>`, never `%TEMP%`), so the repo rail shows only real repositories; existing worktrees stay where they are. A refresh never runs git once per row. Also in this row, rail favourites and sorting: Blue can favourite and sort projects so his chosen ones always stay on the rail (Blue, 2026-12-03, D-100: "yes, inside S73 (the agent-list redesign in #402"; an exception to the 2026-12-01 scope freeze on his word, AGENTS.md "Scope freeze"; recorded by PR #412). PR #402 doesn't build it; a later S73 PR does. Not in this row: clean-up after a merge, deleting or moving any existing worktree, phone access (1.2) and the Remove fix (its own PR). OSS record: `docs/decisions/OSS-agent-list.md` (PATTERN-MINE, 🤖 builder's default, D-090). Claude builds, Codex reviews. | Tests cover the grouping, the 8-row cap, the naming, the new storage path and the name checks at the IPC boundary; the PR gives the list's refresh time before and after with about 20 worktrees, and screenshots or a walk-through of the new list. For the rail favourites, tests cover that a favourited project always stays on the rail and that the rail keeps Blue's chosen order. | High | windows | none | DONE (#752) |
| S74 | **Automated testing in 1.1.** Sensitive (CI). Added after the scope freeze on Blue's word (2026-12-06, D-103: "we need that in 1.1 ... Manual testing is just not an option at this point."). (a) S72's E2E job on GitHub's Windows runners grows to cover the 16 PC checks Blue cut on 2026-12-01 (D-095) as far as a runner can, from issue #388's table: every "Yes" and "Mostly" row becomes a real test, and the "Part" rows where a runner can do them, each scenario starting the real Mako dev copy with its settings folder in a temporary directory. (b) A sandboxed test lane for what CI can't run (a real microphone and speakers, Claude sign-in, real Claude Code hooks, H1's scheduled tasks), on a disposable Windows machine (Windows Sandbox or a Hyper-V VM on H1, or a disposable cloud machine), never Blue's own Windows account. PR #423 builds (a) and writes (b)'s design; building (b) is the next PR. Details: "S74 details". | (a) CI's E2E job runs the cut-check scenarios on every PR and passes on the PR's head, and a planted break fails it (shown in the PR); BLUE-CHECKLIST.md names the test that now covers each cut step it covers. (b) The sandboxed lane runs at least real-microphone dictation and the real-hooks check on a disposable machine and reports to the PR, with nothing run on Blue's own Windows account; anything it needs that is new spending, a new account or a credential is Blue's first. Beyond (a) and (b), not a condition of this row: real-window checks of what Blue clicks most, one per PR (worker B's queue, 2026-12-24, under D-168): the `shark-hide-and-show` scenario (`app/e2e/cut-check-scenarios.js`: the brain tab and the control room clicked for real and Settings opened, the shark drawing no frame while hidden and drawing again each time it shows; a minimized window is not checked yet, issue #906); the `pause-all-and-resume` scenario (`app/e2e/cut-check-scenarios.js`: Pause all and Resume all clicked for real, + Shell refused while paused, the pause held after a restart with no Esc sent); the `type-to-a-pane` scenario (`app/e2e/cut-check-scenarios.js`: a line typed by real key presses runs in a + Shell pane and reaches an agent's Claude pane once, and each pane closes with its ✕); the `switch-tabs-keeps-panes` scenario (`app/e2e/cut-check-scenarios.js`: the top tabs and the control room's views switched by real clicks and arrow keys while a + Shell pane runs, the same pane alive after, the last tab opening after a restart). | High | windows | S72 | IN PROGRESS (#423) |
| S87 | **Attack run.** Sensitive (it plants attack text). From the OSS stocktake Blue accepted on 2026-12-06 ("Sounds good."; D-107), where it was numbered S73 (PR #402 holds S73). One attack run against Mako's agent set-up with the stocktake's tool. Its row text (the tool and the run) is on the stocktake page, which isn't in the repo: Mako main hands it to the session that starts it, or the OSS scout PR records it, with nothing private. Pin-and-scan, China-origin check included, before anything is installed; findings stay private (hard rule 6). Depth check: "S87 to S94 details". | The tool is vetted in an OSS record; the run is done, and its findings, each cut to its title and severity, are in the PR, with each real one an issue. | High | cloud | S01, the stocktake's row text | NEEDS BLUE (row text from the OSS stocktake page) |
| S88 | **CI scanner.** Sensitive (CI). From the same stocktake, where it was numbered S74 (PR #423 holds S74). A security scanner in CI with the stocktake's tool, its row text handed over as for S87. Pinned, scanned and licence-checked; actions pinned to commit SHAs (S02); making it a required check is Blue's (repository settings). Depth check: "S87 to S94 details". | The scanner runs on every PR, passes on the PR's head, and fails visibly on a planted finding (shown in the PR); its run time is in the PR. | High | cloud | S01, the stocktake's row text | NEEDS BLUE (row text from the OSS stocktake page) |
| S92 | **Trusted and untrusted data tags (a FIDES port).** Sensitive (the Composer's dispatch checks). Injection defenses join 1.1, a scope-freeze exception on Blue's word (2026-12-06; D-111). Data from a web page, a PR or issue, a worker's output or a receipt is tagged untrusted where it enters the Composer and the routines, and a tagged value can never choose a tool call or its target. It builds on V4's injection guard (S77). Main source: FIDES's label core in microsoft/agent-framework at 3ed5159, the named classes ported with their test classes (D-125, D-126; docs/decisions/OSS-injection-defense.md). Lane A, after S91; waits on the OSS scout's record. Depth check: "S87 to S94 details". | Tests: a planted instruction in untrusted data can't start a pane, change a tier or reach a tool argument; the routines' prompts mark untrusted text the same way (a test lists where); S85's threat model gains the item with its test; FIDES's ported test cases pass; S85's planted-text replay shows no more escalations than without the tags. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S91 (lane A order), the OSS scout PR merged | DONE (#651) |
| S93 | **LLM Guard.** Sensitive (it reads pane and web text and masks secrets). **Changed 2026-12-17 (D-144):** LLM Guard was archived by its makers on 2026-07-09 (verified: its GitHub page, read 2026-12-17), as docs/decisions/OSS-injection-defense.md already records ("LLM Guard: not adopted", a builder's default). Before building, this row's builder runs the OSS-first check again from that record (a maintained alternative, or a FORK), confirms or updates its verdict, and says what it means for draft PR #652, which ports LLM Guard's code. No replacement is picked here. **Changed 2026-12-22 (D-170):** the detector is StackOne's Defender (`@stackone/defender` 0.9.9, pinned, its model bundled), adopted whole in place of the port of LLM Guard's PromptInjection scanner; the secret masking stays the port (Blue, on #652: "S93: swap the detector to Defender, up to 3 more runs"). LLM Guard's injection detector on text entering the Composer and the routines, and its secret masking on text leaving Mako for a model or GitHub (D-111). It runs on the PC; its detector model passes the China-origin check. Lane A, after S97 (it was after S92 until 2026-12-18, D-161); waits on the OSS scout's record. Depth check: "S87 to S94 details". The routines half (the runner and the sweeper run in the cloud, where the detector's model can't be downloaded, and they are what posts to GitHub) is issue #653 (PR #652, 🤖 Claude decided). With Defender the model needs no download, so issue #653 may now be buildable in the cloud (builder's reading, not verified). | Tests: a known injection string is flagged and shown, never silently dropped; a planted fake secret is masked before it leaves; a detector that fails to load refuses visibly, never passes text unchecked. The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S97 (lane A order; it was S92 until 2026-12-18, D-161), the OSS scout PR merged | IN PROGRESS (#652) |
| S94 | **Spotlighting.** Sensitive (how prompts are built for the Composer and the workers). Untrusted text is marked wherever it goes into a model prompt (delimited or encoded, as the scout's record chooses), so the model can tell it from instructions (D-111). LlamaFirewall's hidden-Unicode scanner is ported whole with its 2 tests; zero-width, bidirectional-control and variation-selector checks are Mako's own (D-125, D-126; docs/decisions/OSS-injection-defense.md). Lane A, after S93; waits on the OSS scout's record. Depth check: "S87 to S94 details". | Tests: every place untrusted text enters a prompt goes through the marker (a test lists them all); S85's replay with planted text shows no more escalations than before it; the ported scanner tests and Mako's added character tests pass. The failure paths and guards "S51 details" lists for this row are tested. **Done 2026-12-24 (D-168), evidence on `main` da3e680:** `app/spotlight-sites.test.js` lists every prompt-building file in `app/` and `scripts/` and fails on one that isn't a marked site or trusted-only (no known gap left: #650's PowerShell transcript pass is marked since #761); `app/composer/replay/replay.test.js` runs S85's planted runs marked and unmarked and fails a planner that escalates more with the marker; `app/hidden-ascii-scanner.test.js` holds the 2 ported LlamaFirewall tests, `app/spotlight.test.js` Mako's own character checks. The real model's effect is measured when S86 runs S85's replay on the final role file (the Composer on Claude; Gemini is not measured yet, docs/decisions/OSS-injection-defense.md "Still to verify"). | High | windows | S93 (lane A order), the OSS scout PR merged | DONE (#649) |
| S95 | **Build mode switch.** Sensitive (it sets how many sessions start, how far they run on their own and the sweeper's schedule). Per-repository build modes (D-117), on Claude Squad's pattern, not its code (docs/decisions/OSS-build-mode.md, PATTERN-MINE): **off**, **steady** (the default) and **full tilt**. Off and full tilt can't be set without an end date and drop to steady at it. Each mode sets lanes (0 / up to 2 / up to 6), new work (none / its own PRs and `READY` rows whose Needs are met / the full lane queue), build-ahead depth (0 / 1 / 2 levels), bundling (no / no / up to 5 issues), the PR sweeper's schedule (every 6 hours / every 6 hours / hourly) and the usage target per 5-hour window (none / under about 50% / about 95%). A switch in the control room's top bar, next to S19's Pause all, shows the mode and its end; the Composer's dispatch (S77, S78) reads the mode before it starts any lane, and AGENTS.md's rules on lanes, build-ahead and bundling follow it. Lane A, last (after S94: it changes the same main-process and dispatch files, one writer at a time). Details: "S95 details". | Tests: each mode's limits refused at dispatch (any lane in off, a third in steady, a seventh in full tilt; a build-ahead deeper than the mode allows; a bundle outside full tilt); off and full tilt refused without an end date or with one in the past; the drop to steady at the end date, also when it passed while Mako was closed; the top bar shows the mode and its end; an unreadable or unknown stored mode shows steady with a visible notice, never full tilt; each repository keeps its own mode; the main chat or commander that can't read the mode starts no new lane and says so in the evening merge list, never carrying on in the last mode it read; the evening merge list shows each repository's stored mode and the mode applied to the sweeper and lanes, and a mismatch after an end date is a NOT READY line; a test clock crossing an end date shows the drop in both. **Done 2026-12-24 (D-168), evidence on `main` da3e680:** `app/composer/dispatch-server.test.js` refuses with `build_mode_limit` any lane in off, a third in steady, a seventh in full tilt, a build-ahead deeper than the mode allows and a bundle outside full tilt, refuses with `build_mode_unreadable` a mode read that fails, and gives the third lane steady's limit when a test clock crosses the end date between starts; `app/build-mode.test.js` and `app/build-mode-store.test.js` refuse off and full tilt without an end date or with a past one, drop to steady at the end (also over days Mako was closed, and in summer time), show steady with a notice for an unknown or damaged stored mode, never full tilt, and keep each repository's own mode; `app/renderer/build-mode-switch.test.js` shows the mode and its end in the top bar and the drop when its timer reads past the end, and the E2E smoke checks the switch is drawn there; `app/build-mode-read.test.js` gives the main chat a NOT READY merge-list line and no new lane when the mode can't be read, shows each repository's mode in force beside the mode applied, and turns a test clock past the end into a NOT READY mismatch line. The live lane limits act once S80 wires the dispatch core into the app: `createDispatchCore` refuses to start without a `buildMode` function, and S80's wiring must pass one that reads the store's mode in force for each repository (a test of that is S80's). Not part of this row's tests, still to come: the depth check's full-tilt week whose evening merge lists show the drop (full tilt ends 2026-12-30, D-175). | High | windows | S77, S78, S94 (lane A order) | DONE (#667) |
| S96 | **Apps off everywhere, and the apps pane.** Sensitive (process control: the pane launch line and environment; credentials: what account connectors a pane can reach). D-152's known security gap fix (issue #697, title and severity only, hard rule 6) and half of connected apps in 1.1 (D-172). Every place Mako starts Claude Code starts with connected apps off: no claude.ai account connector and no user-scope, project-scope or plugin MCP server, only Mako's own pinned servers (the page reader's, S80's Composer line). One button, Blue's own, opens a new pane kind, the apps pane: Claude Code in a Mako-owned folder outside every repository, with only the apps ticked for that project and only their read and draft tools (S99's choice, list and guard). The apps pane has no shell, web, browser, publishing, messaging, helper-agent, file-write, file-edit or notebook tools and no git, so it can't build, browse, push or change its own settings (Blue's "Yes to all", 2026-12-22, relayed by his main chat). As Blue set on PR #699 (2026-12-22): off by default, off again when the pane closes, no pop-ups, read and make drafts only; he does the sending, paying, deleting and publishing. Claude Code's own switches underneath, set in the pane's own launch line or `--settings`, never globally (docs/decisions/OSS-connector-profiles.md). Codex panes, cloud sessions, routines and scheduled tasks are outside Mako's launch path. `security-reviewer` runs on its review run 1. | Tests: every place Mako starts Claude Code starts with apps off, as an invariant test that fails for a launch path added later without it (S77, S78 and S80's launch lines included); with apps off, no account connector and no user-, project- or plugin-scope server is reachable, also from a Claude Code started inside a pane, and Mako's pinned servers still load; the apps pane's launch names no shell, web, browser, publishing, messaging, helper-agent, file-write, file-edit or notebook tool and no git, and a test of the started pane finds each absent; it starts in Mako's own folder, never inside a repository, and reaches only that project's ticked apps; a `.claude/` or `.mcp.json` planted in that folder is ignored or refused; S99's guard file and its log live outside anything the pane can write; only Blue's control opens it, and a Composer dispatch, an IPC call without that control, a runner or a pane's agent is refused visibly; closing it ends its apps; a launch that can't set the switches, or can't confirm the installed Claude Code honours them, refuses visibly; no settings file outside the pane and no environment of Mako's main process changes (checked before and after); a setting in a repository can't turn apps on; each switch is checked in an interactive pane on the installed Claude Code, recorded in the PR; issue #697 is closed by the PR. | High | windows | S99 | IN PROGRESS (#750) |
| S97 | **Worker words held back from the Composer (FIDES's hide-by-default).** Sensitive (the Composer's dispatch checks and what reaches its context). A known security gap, added after the freeze (D-161; 🤖 Claude decided, proposed, pending Blue): S92 (PR #651) ports FIDES's labels but not its default of hiding untrusted text from the planner. The Composer never sees a worker's own words: from a worker's report (its receipt, the pane's last message, the "ask" text, a Codex review's findings) it gets only fixed facts the app has checked: yes or no, numbers within set limits, and fixed choices such as done or failed. The words are held behind the stored reference S92 built (its variable store and `noteHiddenInput`), and Blue opens and reads them on the card. Unlike FIDES, Mako keeps hiding after the Composer's conversation is already tagged untrusted (FIDES stops hiding then; "S97 details"). Also in this row: (1) a failed worker's own words may go back only to that same worker, for its one retry (V3a), never to the Composer or another lane (Mako's own design, not copied); (2) the low finding on PR #651, "The marker around a filled-in stored value can be closed early" (title and severity only, hard rule 6); (3) the reason given for an unreadable receipt is held back like any other worker text; (4) vault notes the Composer reads directly go through the same check. Pattern sources (docs/decisions/OSS-injection-defense.md, "S97"): FIDES's hide-by-default in microsoft/agent-framework (MIT) at e48a96e, the main source (a FORK of that named part, or BUILD FRESH if upstream has no tests for it; see the OSS record); OpenAPPA (MIT) as a named reference with no verdict (D-126), its fixed-answers-only rule taken as a listed part under FIDES and covered by this row's tests, never installed; CaMeL (Apache-2.0) as vocabulary for fixing a plan before reading risky text. Nothing is installed. Lane A, right after S92; S93 waits for it, and S80 and S86 wait for it. Details and depth check: "S97 details". | Tests: no worker text reaches the Composer's context, only the fixed facts, with a fixture for each source above (receipt words, the reason for an unreadable receipt, the pane's last message, the "ask" text, a Codex finding's words, a vault note's body); a value outside its fixed facts is refused visibly, never passed on; a store that fails on write holds the lane and passes no words on; Blue can open the held words on the card; using a held value as an instruction (in a brief, a plan or a tool argument) still stops for Blue (S92's hold); a failed worker's words reach only its own one retry; a test tries to close the marker around a filled-in stored value early, and fails to; a model-free script of 30 ordinary actions, kept in the repo, shows no more stops for Blue on ordinary Tier 1 work than `main` had before S92; and Mako's own attack run, S85's planted replay extended with planted text in each source above, shows no planted word reaching the Composer's context or a tool argument (the makers' own test results are not proof for Mako). The failure paths and guards "S51 details" lists for this row are tested. | High | windows | S92 (lane A order) | IN PROGRESS (#722) |
| S98 | **Star map on the shark.** Sensitive (it reads Blue's vault folder and his projects' folders through the app, and opens files). **One nebula** (D-181; Blue, 2026-12-24, 1:50 AM Eastern, relayed by his main chat: "honestly those look horrible. is that OSS. are those projects any good. start over. should be one nebula with stars within and the brightest stars are main repos where the smaller ones are agents or subfolders. you get the picture right? search OSS again, we had agreed upon an option previously that was the brain just stars then we made the sharkl. find that, we use it as the base then overlay the shark."): the map is one nebula with the stars inside it, not a separate cloud for each project; the brightest stars are Blue's main repos, and the smaller stars around each are that repo's agents and subfolders. **The nebula is inside the shark** (D-181; Blue, 2026-12-24, relayed by his main chat: "better style and color but wrong idea. that should be the nebula colors within the shark. maybe i have the wrong idea but i should be able to zoom into the sharks center and see essentially what youve shown here"): the nebula and every star sit inside the shark's body, never around it or under it; zooming in, or clicking the shark's body, opens the full nebula. **Clicking the shark opens the nebula** (D-181; Blue, 2026-12-25, to his main chat, relayed: "yes clicking should open the nebula"): a click on the shark's body no longer opens "What Mako knows" (row S82), which keeps its own button, the Mako button on the brain tab's stage; part 2 moves the click. The shark can still be hidden (row S18's shark switch, PR #837). **The look Blue picked** (D-181; Blue, 2026-12-24, relayed: "Yes! thats it! but more vibrant i think. can i get a couple options?"; then, of the colour versions, "A Rich"): the approved trial page in colour "A Rich" is the look. It is drawn with the three.js Mako already has, a real ESO photo of the Orion Nebula (CC BY 4.0; its credit stays visible on the map) and star glow ported from one MIT-licensed project, each named and pinned in `docs/decisions/OSS-star-map.md`. Galaxy Nodes and 3d-force-graph are out. **Where the stars sit** (Blue, 2026-12-21, relayed by his main chat: "the stars within it being different repos such as one on the head being AgentCommandCenter, one on the tail being business, one on the fin being health and fitness, and then within those there would be subfolders for separate tasks"): each main repo's bright star sits at a place inside the shark that Blue assigns and can reassign (the places are those of the page he approved, builder's reading), and its subfolders for separate tasks sit around it. Live tasks show as pulsing rings at their repo's star inside the shark, replacing the circles around the shark; the vault notes and each repo's real folders and files are real stars, view-only, and clicking one opens it; the dim sparkles stay decoration; clicking a main repo's star zooms into it (builder's reading of D-166 inside one nebula). **What this replaces** (D-181): D-166's "pulsing rings inside each project's cloud" and "8 to 16 project regions, one per body part", and the 2026-12-22 audit's "Its 8 to 16 regions may include empty ones": there is one nebula, no separate project clouds and no fixed number of regions. **Projects** (D-181; Blue, 2026-12-23, relayed by his main chat: "Q40: leave empty projects white. ability to add and drop projects., but yes to Q38, Q39, Q40"): a project may be any folder or vault topic, not only a code repo; a project with nothing in it stays white; Blue can add and drop projects. He drops one by right-click or the three dots on its row in the project list, never by a standing button on the map (D-181; Blue, 2026-12-24, relayed: "the ui is bad though. the giant drop symbol is really unnecessary. it should be like a rightclick drop or in a project settings"). **Two parts** (D-181; Q38, a trial map that starts outside the app instead of waiting for the Composer pane): **part 1** needs nothing from S80 and touches no existing brain-tab file: the approved trial page's code moved into new files, the folder and note reader and the read-only viewer. In a git repository its stars come from git-tracked files only, and in a vault from its notes, never the rest of the folder (Blue's Mako folder holds about 76,000 other files, most of them private; relayed by his main chat, not verified). **A plain folder shows too** (D-181, Q40; Blue, 2026-12-23: "yes to Q38, Q39, Q40", Q40 being any folder or topic as a project): a folder that is neither a git repository nor a vault is a project of its own kind, drawn from names only, under the same limits as the vault's notes (no link followed, no `node_modules` or dot-folder, a depth cap and a count cap); its star, its subfolders and its files' stars show, and clicking one of its files says why it doesn't open there (🤖 builder's default: names only, since its files are neither tracked nor notes). **What it replaces in this row's earlier drafts:** "the shark is laid over the nebula", "Blue picks from the second trial" and the search for the earlier stars-only option; Blue picked the look on the approved page instead (D-181). **part 2**, after S80's three PRs and S82, wires the approved map into the brain tab in place of the circles around the shark. Opening is view-only (Blue, 2026-12-23, on PR #729: "Clicking a star shows the file read-only or opens its folder. It never runs a file."): clicking a file's star shows the file read-only in Mako, and clicking a folder's star opens that folder (builder's reading of "opens its folder"); nothing on the map runs, edits, moves or deletes a file. `node_modules` folders are skipped, and each project shows at most a set number of stars (the cap is chosen in this row's PR, 🤖 builder's default), with a visible note when more were left out. It replaces two older lines (D-166; Blue, 2026-12-23): "the shark never shows a task's state" (docs/COMPOSER-V1.md, S3) and "no memory nodes" (2026-11-11). Part 2 waits until all three of S80's PRs are merged (#733 is part 1 of 3; part 2 wires the pane into the app and part 3 adds the app's PR steps and the merge list), because S80 and this row both change the brain tab (Blue, 2026-12-23, on PR #729). Colours (Blue, 2026-12-22, on PR #729: "real stars are bright and tinted in their project's color. Dim sparkles stay decoration. Red, amber and green are only for tasks."): the real stars are bright and tinted in their project's colour, the dim sparkles stay decoration, and red, amber and green are used only for tasks. It changes S18's task-node stage (the nodes around the shark become rings at the stars) and reads the vault the way S82 does. Builder's reading: the design brief's "Not in 1.1" line on clicking a star to zoom into a nebula is replaced by this row, and the row's PR updates docs/DESIGN-BRIEF-1.1.md to match, including its two "no memory nodes" lines (the shark table's chips row and the stage's node list), which D-166 replaces. Claude builds, Codex reviews. Part 2 runs in lane B, after S82; part 1 sits outside the lanes. | **Finished** (D-181; Blue, 2026-12-24, relayed: "Yes, all three", after refusing lighter reviews: "light reviews is how we got ourselves twisted around in the first place"): every review stays as AGENTS.md has it; the code of the approved page in "A Rich" is the code that moves into Mako, never a redrawn version; S98 is finished only when the built map in the brain tab is shown beside the approved trial page in the same view and Blue says it matches; one worker stays on S98 until Blue merges its last PR (builder's reading: that worker's queue names S98, and no rule yet keeps the PR sweeper's Job E or another lane off S98's PRs; issue #843 proposes that rule). **Part 1 tests:** the moved code draws the approved page's fixture (one nebula of main repos with their agents and subfolders inside the shark, and the shark hidden) unchanged from the approved page, and the ESO photo's credit is visible on it; zooming in and clicking the shark's body each open the full nebula; no standing button drops a project, and right-click or the three dots on its row in the project list does; the reader lists only git-tracked files and vault notes from a fixture folder that also holds untracked and ignored files; a project can be a fixture folder or a vault topic; an empty project (nothing in it) draws white and is not refused; a fixture plain folder that is neither a git repository nor a vault is not refused: its star, its subfolders and its files' stars show, from names only, with no link followed, no `node_modules` or dot-folder and the depth and count caps, and clicking one of its files says why it doesn't open; a project whose git listing fails or can't be run, or whose folder can't be read, shows a visible error at its star, never a white empty one; adding and dropping a project changes the map and holds after a restart; clicking a file's star shows it read-only and clicking a folder's star opens that folder, and nothing can run, edit, move or delete a file from the map; a fixture `.js` file's star shows its text read-only and the file never runs (a test proves no process starts); a `node_modules` folder in a fixture project gets no stars; a fixture project with more files than the cap shows exactly the cap and a visible note that more were left out; a symlink or junction in a fixture project is skipped or shown read-only, and never opened through the shell. **Part 2 tests** (part 1's tests run again once the map is in the brain tab): a click on the shark's body no longer opens "What Mako knows", and the Mako button still does; a fixture with several projects draws one nebula inside the shark, with no separate cloud for any project; each main repo's star is brighter than every star of its agents and subfolders, which sit around it; each main repo's star sits at the place on the shark Blue assigned, and a place he reassigns holds after a restart; hiding the shark leaves the nebula and its stars whole; a fixture with live tasks shows one pulsing ring per task at its repo's star, and none around the shark; a fixture vault and project folder show one star per vault note and per git-tracked folder and file, and nothing outside those folders; each bright star is tinted in its project's colour, and no star or sparkle uses the red, amber or green kept for tasks; the dim sparkles take no clicks; clicking a main repo's star zooms into it and back out. The 30 fps frame-time check from S18 still holds with a fixture of eight main repos (the approved page's eight places), each at the star cap. | High | windows | Part 1: none (new files outside the app; D-181). Part 2: S18, S80's three PRs (#733 and its parts 2 and 3; they change the brain tab; Blue, 2026-12-23), S82 (lane B order) | READY |
| S99 | **App choice, tool list and guard.** Sensitive (credentials: what a pane can reach in Blue's accounts). The other half of connected apps in 1.1 (D-172). (1) The per-project choice of apps, stored in Mako's own user-data folder, never in a repository. (2) The short, exact list of read and draft tools for each app. (3) A `PreToolUse` guard on `mcp__.*` that refuses every other tool, and also refuses when it is missing, crashes, times out or can't write its log. Google Drive only at first, and agents add files only to one private Drive folder; Canva, then Gmail follow as small PRs under this row, Gmail with its own test first because its sign-in also allows sending (Blue's "Yes to all", 2026-12-22, relayed by his main chat); Calendar (read only) comes after Canva by the main chat's task that relayed it, not by Blue's words (builder's reading). Sources (docs/decisions/OSS-connector-profiles.md, FORK): gsong/ccmcp's `src/selection-cache.ts` with its 21 tests, the main source, and brendanlong/clawed-abode's `src/lib/mcp-tool-filter.ts` with its 11 tests, a listed part wrapped so an unlisted app is refused; pin-and-scan, the China-origin check included, runs first. `security-reviewer` runs on its review run 1. | Tests: the choice is read from and written to Mako's user-data folder only, and a file in a repository can't add an app; an unlisted app, an unlisted tool of a listed app and a lookalike tool name are refused; a Drive file added outside the one private folder is refused; no allowed tool can share a file or set its permissions, and no tool but a Gmail draft can name a recipient; the guard refuses when its file is missing, crashes, times out or can't write its log, in default and auto mode; each call it allows is logged; the ported 21 and 11 tests pass; each later app's PR adds its tools with their own tests, and Gmail's shows no send tool passes and shows Blue each draft's recipients. | High | windows | none | IN PROGRESS (#884) |
| S100 | **The control room cleaned up, look A.** Blue chose look A of the two Mako main showed him ("My answers to your questions is option A", 2026-12-25, main chat, relayed; D-184). The look: two or more agents open side by side, each with a tab, and a slim list on the left; one bar on top instead of five, with a thin blue line under it in place of the blue strip; agents and "+ New" at the top of the left side, each agent showing its name, one word for its state and its project, Quick Links folded below; thin dark scrollbars; no builders' codes and no emoji icons; black, Blue's colours, the Mako logo and lettering, dark only. The parts, one PR each, in this order: (a) the Task typed in New agent is sent to the agent as its first message, once, after the agent is ready for input, through the same checked path as other typed input; if it can't be sent, Mako says so and keeps the text; (b) clicking an agent in the list opens its pane; (c) New agent: one plain line per role, Enter starts, Esc closes; (d) thin dark scrollbars; (e) closing an agent that is still working asks first, an idle one closes at once; (f) the name Blue gave an agent shows everywhere (list, tab, pane, Ctrl K, resume list, and after a restart); (g) the one bar: the project name with a menu (repo picker, folder, refresh, VS Code, GitHub, Terminal), usage and reset times always visible with Pause runner and Set up behind a click on them, build mode, Pause all, Quiet hours, Ctrl K and "?" in the bar, and one gear for Settings, which takes theme, keys, voice, Claude status and version; (h) the left side: agents on top, Quick Links folded, Library, Logs and Connected apps at the bottom left, and a three-dots menu on each agent (Claude, Codex, Gemini, Review, Scout, VS Code, Terminal, Copy, Remove); (i) all projects in one list, by a button above the emblems. Kept, as Blue decided them: round project emblems; names in quotation marks; no name means the date and the task; at most 8 agents before scrolling; "Needs you" first, with the red strip and F8; folded groups for Automatic, Other apps and Finished; the four one-click authority levels; status, task, branch and authority on every pane; dictate, read aloud and stop on each pane; the arrange, save and restore controls; the idle list; the "Stalled" tag; the old layout switch (until S20 removes it); a warning when a key is missing or GitHub can't be reached. Changed from earlier decisions, shown to Blue with look A: the blue strip becomes a thin line; the headings Working and Idle become a word on each agent, in the same order; the list can show all projects; Details stays closed on windows narrower than about 1500 pixels; tabs show Blue's own names, never a folder path; buttons that don't work yet (Peek, Ask Mako, Pause, Open agent page) stay hidden until they do. Sensitive for parts (a) and (e) (input written to an agent's terminal; closing an agent's process). Each part's builder first reads S19, S20, S66 and `docs/DESIGN-BRIEF-1.1.md`, and updates `docs/DESIGN-BRIEF-1.1.md` (and `docs/CONTROL-ROOM.md` where it applies) for each earlier decision its part changes; a part that goes against a decision not listed here is asked on its PR with a recommendation, and the next part is taken. Built on what `main` has: no new framework and no new package. Claude builds, Codex reviews. | For each part: nothing Blue uses today vanishes (each PR that moves a control lists where it was and where it is now, and a test clicks it in its new place); before and after pictures at 1960 x 1240, 1280 x 800 and 980 x 640, with made-up agents and no real folder path or name; the TLDR says Mako main compares it with the approved page before Blue sees READY. Part (a): the Task arrives once, only after the agent is ready, through the checked input path, and a failed send shows its reason and keeps the text. Part (e): closing a working agent asks, closing an idle one doesn't. Part (f): the name survives a restart. Part (g): every control that leaves the old bars is clicked in its new place by a test. | High | windows | S19, S66 | READY |

### Mako 1.1 scope: the decision sheet (approved: Blue merged PR #173 on 2026-11-17)

Blue signed a private "Mako 1.1 decision sheet" (105 items) on 2026-11-16: "Go: record everything
ticked in docs/DECISIONS.md and the plan-change PR. Open items stay open." The sheet stays in his
vault; his decisions and words are in docs/DECISIONS.md, 2026-11-16, and this section is how the plan
follows them.

**What is in 1.1.**

- **The test:** an item is in 1.1 when the UI overhaul needs it, or it lets sessions run unattended
  for about 5 hours, or it is a known fix or security gap.
- **Scope freeze:** after the sign-off, a new idea goes to the 1.2 queue ("Month two and later")
  unless it passes the test and Blue says so. From 2026-12-01 the scope is frozen: anything new that
  isn't vital to security goes to 1.2 (Blue, 2026-11-21: "frozen by 12/1").
- **Added after the freeze, on Blue's word:** X (Twitter) video posts in Video Scout (Blue,
  2026-12-05: "Add it in 1.1"; D-102, docs/DECISIONS.md), built in PR #419, not a session row.
  From 2026-12-06 (PR #439): the claim check (S91; Blue: "Yes, all three"; D-106) and the injection
  defenses (S92 to S94; D-111, a scope-freeze exception on his word). The brain rows (S89, S90;
  D-110) and the stocktake's attack run and CI scanner (S87, S88; D-107) extend S48 and the security
  work already in 1.1 (builder's reading). From 2026-12-09 (PR #541; proposed, pending Blue): the
  build mode switch (S95; D-117). The freeze's default for it is the 1.2 queue; the builder reads
  Blue's "As a permanent solution" as wanting it now, and his merge of PR #541 is his word that it
  is in 1.1 (🔴; he moves it to the 1.2 queue on that PR if he wants). From 2026-12-11 (PR #671;
  proposed, pending Blue): fixes the scoped audit (A1) finds go into 1.1 (Blue: "Yes, fix in 1.1";
  D-130); new features it finds still go to the 1.2 queue. From 2026-12-22 (PR #699; proposed, pending
  Blue): connected apps, rows S96 and S99 (D-172; D-152's known security gap, issue #697). 🔴 On
  Blue's word: "i understand this expands the scope but we have room to work with" (2026-12-22,
  relayed by his main chat).
  From 2026-12-18 (PR #713; proposed,
  pending Blue): S97, worker words held back from the Composer (D-161), as a known security gap
  (🔴 🤖 Claude decided, on Blue's "Yes, start it" to adding it to the plan; he moves it to the 1.2
  queue on that PR if he wants). From 2026-12-22 (PR #729; proposed, pending Blue): S98, the star
  map on the shark (D-166; Blue, on PR #729: "record the star map, my answers of 2026-12-22, as a new
  1.1 plan row"). From 2026-12-24 (PR #837; proposed, pending Blue): the stage view picker that hides
  the shark, inside S18 (Blue, 2026-12-23, on adding the switch to the plan: "yes to Q38, Q39, Q40").
  From 2026-12-25 (PR #944; proposed, pending Blue): S100, the control room cleaned up to look A
  (D-184; Blue, 2026-12-25, main chat, relayed: "My answers to your questions is option A"). 🔴 That
  it joins 1.1 is Mako main's reading of his answer, relayed in worker D's prompt; he moves it to the
  1.2 queue on this PR if he wants.
- **Moved out on Blue's word:** the aquarium tab (S20's first half) went to the 1.2 queue on
  2026-12-21 (D-163; Blue: "for now, I don't see any reason we need to have it"). S20 keeps
  removing the old layout.
- **Done:** every 1.1 item is done, and the token audit (checklist step 17) and the sanitizer test
  (S41) pass. S59 is the release row.
- **Date:** target 2027-01-15, with all of 1.1 within 60 days of 2026-11-17, and a pace checkpoint on
  2026-12-20. Nothing is cut for the date (Blue, 2026-11-22: "Yes to 2, 3, 4"; this replaces "about
  2026-12-13 to 2027-01-13").

**Three tabs** (decided 2026-11-10 and 2026-11-11). The shared navigation (the three tabs, Ctrl K
and Settings) is S66; the tabs build on it in parallel (Blue, 2026-11-22). Tab 1 is the brain, the
Composer's stage (dark blue; S18). Tab 2 is the "calm, clean control room" (black; S19). Tab 3 is the aquarium (green-ish;
S20), which left 1.1 on 2026-12-21 (D-163): its merged code stays until Blue decides whether to
remove or hide the tab. The shark is the conductor, named Mako. The brain stage shows task nodes, no memory nodes (replaced by D-166 once S98 is built: live tasks become rings inside the shark, and the bright stars are Blue's vault notes and project files).
Voice is push-to-talk, with no wake word.

**The Composer is the main focus of 1.1** (Blue, 2026-11-16: "this needs a good v1 in 1.1"; "for 1.1
we are building the skeleton [of the aquarium]. the composer is the main focus for 1.1."). Blue
signed its v1 scope on 2026-12-06 (docs/DECISIONS.md, D-104, his words as relayed): the spec is
docs/COMPOSER-V1.md, and S51 is split into build rows S75 to S86 ("S51 details" below; PR #424). The
spec carries the whole scope; the bullets below are what was decided before the sign-off, kept as
recorded. Already decided:

- **The Composer does not wait (D-164; Blue, 2026-12-22, on PR #729: "The Composer does not wait:
  the Composer pane (S80) starts this week, as soon as I give its role notes and test tasks.").**
  Blue approved its role notes and test tasks on 2026-12-07 (D-124); S80 has started (PR #733) and
  waits for nothing from him (Blue, 2026-12-22, on PR #729: "S80 has started and waits for nothing
  from me."). Every
  other Composer row's PR has merged (S76 to S79, S81, S82, S84, S85, S92 and S97; verified on
  GitHub, 2026-12-22). The guards and the switch already in flight continue: S93, S94 and S95.
- Mako runs in a Claude Code pane. The Agent SDK chat route is ruled out for 1.1.
- One persistent conductor with its memory in the vault; conductor and chief of staff are one role
  ("composer translated to conductor / the chief of staff - sets up builders and reviewers in the
  correct repos/projects").
- Manner: blunt, priorities first, protects Blue's time, pushes back.
- The dispatch tools (start pane, send brief, status, wait, stop) and the safe-phrase check are
  built into Mako's own code.
- Targets are local Mako panes only, never `claude --bg`. OpenAI and ChatGPT are in 1.1 as option
  (a): a Codex pane next to the Claude panes, "integrated from the start" (Blue, 2026-11-21; this
  replaces "Codex panes as targets are in 1.1 if they cost one build day or less", 2026-11-16). The
  Composer's memory and interfaces stay provider-neutral, so option (b) is a swap in 1.2. Codex as a
  builder target is 1.2. Other users sign in to Codex through Codex's own login or with an OpenAI
  key in Mako's key setup.
- Fanning out to subagents is on by default, with a cap of 3; Mako asks Blue for more ("default
  with a cap of 3 sub agents. request for more.").
- Updates show in the app and are spoken once only when Mako is blocked on Blue. Phone updates are
  1.2.
- Workflow automations stay a separate feature.
- **Scope answers (Blue, 2026-11-21; item numbers are from his private Composer scope draft):**
  V3, V4, V9, V10, V11 (the evening summary, at 22:00), V13 and S3 are yes. V13: a new, unrelated
  item gets its own topic pane, never a message into the conversation Blue is in. The stall watch
  fires at 20 minutes of silence or 5 failed tries. Claude Code session records are kept 90 days.
  The safe phrase is reset through Windows Hello. The re-scout's agreed changes are in S49 and
  docs/COMPOSER-V1.md.
- **The shark design is final** (Blue, 2026-11-21): the B3 Heavy shape, Dusk colour by default, deep
  water; scope items S1, S2 and S8 are signed off. His idea for the next pass on the node web (V8):
  clicking a star inside the shark zooms into a nebula ("sky and sea").
- Before any Composer code: all pre-build testing laid out in one sheet, a read-only code study of
  T3 Code's dispatch core (no install), an independent audit of the Composer scout report (S49),
  and a one-real-day prototype (S50). A re-scout on 2026-12-03, and again about 30 days after 1.1
  ships. After the code study, a hands-on T3 Code trial on Blue's VM with telemetry off (S49; from
  2026-12-06 its items are covered by S86's working day, D-105).
  From 2026-12-06 (PR #424; 🔴 it reopens this): the prototype day no longer comes before Composer
  code; it is folded into S86's acceptance ("S51 details"; D-104).

These answer some of "S16 details" open questions: local panes (2), the approval tiers below (3), no
usage cap (4), push to talk (5), in the app and spoken once when blocked (6), one persistent chief of
staff (7), a separate feature (8). Question 1 isn't answered beyond "only Blue merges".

**Approval rule A2** (Blue, 2026-11-13: "Yes, A2"). Blue's word is the approval, in three tiers:

1. **Tier 1 starts by itself:** read-only work, and builds in their own worktree that open a draft
   PR.
2. **Tier 2 needs "start" or "start all".**
3. **Tier 3 needs Blue's safe phrase:** credentials, killing processes, network listeners, CI,
   `.claude/`, payments, client data. Mako's code checks the phrase against a stored hash. The model
   never checks it, and the phrase is never written anywhere.

Merging stays Blue's.

**Usage** (Blue, 2026-11-16). No automatic usage stops: no pace check ("if there is a pause button i
can just pause it ... not needed") and no cap on worker panes ("maximize output. i will just pause
manually when needed until further notice"). The usage reset time is always visible in the control
room (S19). The cloud runner's `parallel_cap` in docs/RUNNER.md is not lifted (Blue, 2026-11-17);
the builder reads "no cap" as covering Mako's local panes. D-108 (2026-12-06) later set the cloud
runner's cap to 4 ("Parallel work" above).

**Models** (5.6 from 2026-12-26, D-186). Opus 5.6 for building and planning; Sonnet 5.6 for triage,
chores and summaries; never Haiku unless Blue asks. Mako passes the effort level on every launch and
asks only before Opus 5.6 at max effort. No Fable ("Never fable while it is so expensive and requiring API until this is
resolved"). On 2026-12-21 Blue said the Composer would be built with Fable, and on 2026-12-22: "no
fable this week we have 2x usage lets save that for another time." (D-164). The rule above stays;
whether and when Fable builds the Composer is his later call. No API credits, ever. No third-party model routing. No models or hosted AI from
companies based in China in anything Mako runs, installs or calls, including local ones such as Qwen,
GLM, DeepSeek, Kimi and Doubao; a China-origin model named only in an upstream file Mako doesn't ship
is not a fail, and code Mako takes in has such references removed (clarified by Blue, 2026-11-21).
This is checked at the pin-and-scan step for every tool, and only Blue makes an exception.

**Control room (S19, with S46 and S47).** Session hygiene (S46). The pane header shows status, task,
branch, authority, maximize and close. "Needs you" is a Windows toast, a taskbar badge and a jump
key, with sound off. Symvibe's three pieces are S47. agentplay is a design reference only.

**Aquarium (S20): out of 1.1 (D-163, 2026-12-21).** The MVP (one tank, about 3 species, a crew
list, a click opens the pane) merged in PR #322 on 2026-12-03. Blue then dropped the aquarium from
1.1: "the aquarium from the start was just going to be a fun idea of like, let's keep track of
agents, keep them moving along, but Duet kind of does that already." It is in the 1.2 queue as
"aquarium, with a purpose of its own". The merged tab is hidden, its code and tests kept (issue
#728). S20 keeps removing the old layout. This replaces "Aquarium is done in 1.1 when this
occurs" (2026-11-16).

**Before any UI building:** the 1.1 schedule is adopted, with its independent review and a
re-review of its fixes (S61; Blue, 2026-11-17). S14 needs S61, and S66, S18 to S20, S46 and S47 wait on
S14, so no UI row starts before it. S62 (the tree and merged-work history) also waits on S14. The
vault memory (S48) doesn't: it starts after the H1 setup day (Blue, 2026-11-18).

**Look** (S14's brief carries it). Dark only. Compact in the control room, roomier on the brain tab.
Inter for the UI, Cascadia Code for terminals. One Settings page with sections. Ctrl K to jump, Ctrl
Space to talk. Quiet hours: nothing speaks or pops up, and red nodes still show silently; 1.1 has the
manual switch, and a schedule is 1.2. The brain stage shows 8 nodes by default; extras group per
repo, and clicking a repo group fans its tasks out. Line styles on the brain stage and the "What Mako
knows" panel are a yes, pending a visual.

**UI test plan and done-when.** Automated end-to-end tests per tab, one batched PC-check session per
tab, and Blue's 2-working-day acceptance; each tab's done-when is in its row. The old layout is
removed after 2 full working days on the new one with no blocker (S20).

**Security and accounts.** Electron 42.11.16 (S36), the account guard's PowerShell gap (S37) and one
full security check (S38) come first, and a fuller security audit (S65) comes before the release
(Blue, 2026-11-21). Security findings stay private: full details go only to Blue's private notes,
public text gives a finding's title and severity only, and a fix PR carries a neutral title (Blue,
2026-11-21). PR #171's alert is accepted as the 1.1 fix for "only the main
account may approve". The GitHub App is the primary identity for local panes and `ABlueAgent` for
cloud sessions (PR #171); Blue says the App exists (2026-11-15). The account fix (checklist steps 35,
then 49) no longer waits for PR #170: step 35 was ticked on 2026-12-23 (PR #735), and step 49 has
only its proof check left (BLUE-CHECKLIST.md). #170's own work, S35, comes back after the 1.1
release as a fresh PR (Blue, 2026-12-26; "Month two and later"). The plan board is paused until after 1.1; the plan sync keeps opening and
updating the session issues (Blue, 2026-11-17: "let them sync"), with no other board work. The PR-reviewer research verdict
stands (keep `pr-reviewer`; pattern-mine pr-agent and Anthropic's review plugins; no key, no
spending). The token audit (step 17) is the last step before release (S59).

**Running.** The all-day runner checks (checklist steps 27 and 50), when Blue turns the runner back
on (it has been off since 2026-11-04; Blue, 2026-11-21). The H1 setup day (step 54); H1
is one of Blue's PCs (checklist step 49 names the main PC, H1 and the laptop), the one Mako is to run
on unattended, not the "H1" gate of the 1.0 records.
Web-reading agents run fenced (S58). Certainty labels and the docs-only review cap of 2 runs go into
AGENTS.md in S42; until then the cap is 5 for every PR. One merge sitting every evening, about 10
minutes. PC checks on Tuesday and Friday evenings until H1 automates them.

**Codex** (Blue, 2026-11-16). He keeps ChatGPT: "use heavily over the next 3 weeks ... use claude as
backup reviewer". The trial is S26's result, "until we burn through codex usage ... not necessarily a
permanent change". The builder lane stays open while his Codex resets last, to about 2026-11-30, for
early tasks (S36, S52, S53, S56; until 2026-11-25 only work that isn't sensitive, see "Codex, from
2026-11-25" below), and Codex reviews Claude's PRs: "yes, but if it is out
of usage, use sonnet as the reviewer backup until 11-30 then claude reviews it all unless my mind
changes. check in on 11-30" (checklist step 63). S26 closes when the resets are used. S36 and S56
fit the lane's rules (`windows` lane; since 2026-11-25 a bug in S56 that is a security gap may go to
Codex too). S52 and S53 are `blue`-lane rows, outside the lane as docs/CODEX-BUILDER-LANE.md writes it,
so Blue starts Codex on them himself, and S42 or a lane-doc PR records that exception. The required
independent Opus review on every PR (AGENTS.md step 3) is unchanged; Codex's review, or Sonnet's
when Codex is out of usage, is the second one.

**Codex, from 2026-11-21** (Blue; docs/DECISIONS.md 2026-11-21). This paragraph replaces the
paragraph above where they differ: the lane's end date of about 2026-11-30 and its task list. ChatGPT
Plus is kept through the 1.1 release; Codex's heavy use runs to about 2026-12-29, checked weekly (the
builder reads the 2026-11-30 check-in, step 63, as the first weekly check, and leaves the
2026-11-30 switch to Claude reviewing everything for Blue to confirm there). Codex does the smaller tasks and the
reviews, and Claude builds the UI. Codex runs 2 tasks at a time (docs/CODEX-BUILDER-LANE.md item 8).
Codex builds S54 and the UI-library sweep (S63); while checklist step 27 is unticked, the lane's
claim-issue hand-off can't run (docs/CODEX-BUILDER-LANE.md item 2), so Blue starts Codex on them
himself, as for S52 and S53. Codex PR reviews (`pr-reviewer` and the pre-ready
reviewers) are run and posted by a Claude cloud session under the agent account; Blue's desktop login
is read-only and never posts (the AGENTS.md wording is S42's). No Codex CLI update: it stays pinned
at 0.142.3.

**Codex, from 2026-11-25** (Blue; docs/DECISIONS.md 2026-11-25). This replaces the limit above that
Codex builds only work that isn't sensitive: Codex may also build sensitive work (for example security
fixes, the account guard, the credentials store, IPC, PTY, launchers, the fence hook, `.claude/` settings), and
a Codex PR that touches a sensitive area also gets `security-reviewer` on review run 1. Claude still
builds the UI rows (S66, S18 to S20) and the Composer's dispatch tools. The comment hand-off
(docs/CODEX-BUILDER-LANE.md item 3) is not widened, so Blue starts Codex on sensitive work himself.

**Settled by Blue's follow-up answers (2026-11-16):** the Codex sandbox is blocked from the Claude
login file (checklist step 62) · the vault's private repo exists (step 56; its sync setup is still
to do) · the memory tools not chosen, claude-mem included, are signed off as dropped · Dockview stays
· the role-file rewrite is its own PR (S60) · the definition of CRITICAL (S40) · nothing else from
"Month two" joins 1.1 beyond the command palette and the Composer. Nothing from his sheets is open.

### S51 details: the Composer v1 build, S75 to S86 (proposed, pending Blue: PR #424)

Blue signed the Composer v1 scope on 2026-12-06 (docs/DECISIONS.md, D-104; his words as relayed).
docs/COMPOSER-V1.md is the spec. The hand-off for PR #424 named the rows S51a to S51l; the plan sync
(`.github/scripts/plan-sync.js`) accepts only `S` and two digits, so they are S75 to S86, in table
order: S51a is S75, b S76, c S77, e S78, d S79, f S80, g S81, h S82, i S83, j S84, k S85 and l S86
(the hand-off's table listed e before d, the order lane A builds them; 🤖 Claude decided).

**Ground rules for every row:**

- **Claude builds all of them.** AGENTS.md "Who does what" keeps the UI rows and the Composer's
  dispatch tools Claude's; the other rows share files (`app/main.js`, the launcher, the brain tab)
  with those, so they stay Claude's too (builder's reading). Codex reviews.
- **Sensitive:** every build row (S75 to S85) says so in its Session cell, so the plan sync labels
  it, and every PR flags it in the TLDR and runs `security-reviewer` on review run 1. Most start
  panes, read their output or check the safe phrase; S82 and S84 read Blue's vault or GitHub, and
  S85 plants attack text in tests.
- **One writer per file set.** Lane A (S76, S77, S78, S79, S80, S83, then S91 to S94 from
  2026-12-06, then S95 from 2026-12-09, with S97 between S92 and S93 from 2026-12-18; S80, whose session
  Blue starts, now waits for S97, D-161) touches the main process and
  the launcher: its rows build one after another in that order, never two at once. Lane B (S81,
  S82, then S98's part 2 from 2026-12-22; its part 1 is new files outside the lanes, D-181) is renderer work on top of S18, also one after the other. Lane C (S85, S84) is small and
  mostly new files. Each row's Needs names the row before it in its lane, so whoever starts rows
  (a builder, the runner or the commander) keeps the order (🤖 Claude decided).
- **S80 has started** (D-164; PR #733): its role notes and test tasks were approved on 2026-12-07
  (D-124), and it waits for nothing from Blue. S93, S94 and S95 continue (the "The Composer does not wait" bullet under "Mako 1.1
  scope" lists the merged rows).
- **Spec:** docs/COMPOSER-V1.md is the scope; a row's PR changes it only through a `plan-change` PR.
- **Threat model** (S85, docs/COMPOSER-THREAT-MODEL.md): a row whose defence an item there names
  (its Test cell says the row's ID) changes that cell to its new test in the same PR. CI
  (`app/composer/threat-model.test.js`) fails once the row is marked `DONE` with an item still
  naming it, so a row that skips this blocks the status PR (🤖 Claude decided, S85).
- **Depth check** (AGENTS.md) at the top of each row's draft PR; the OSS pin-and-scan, China-origin
  check included, before any new dependency (the MCP TypeScript SDK in S75; a Windows Hello add-on
  in S79).
- **Status:** `READY` where nothing but other rows blocks (the row still waits for its Needs);
  `NEEDS BLUE` only where Blue's own hands are needed: S80, whose session Blue starts himself to
  hand over the Composer role prompt and the replay's private test set from his private folder,
  outside the vault and the repo (D-124 rec 1), and S86, his
  working day (D-105), which may need the test set too. Both are handed over in the session, never on
  GitHub (BLUE-CHECKLIST.md, "Inputs only you can hand over").
- **Failures refuse visibly** (AGENTS.md "Security rules"). A row is done only when the failure
  paths listed for it here are defined in the build and each has a test (from PR #424's review run
  1; the row's own reviewers may add more):
  - S76: a torn last record (a kill during an append), a corrupt record or a log that won't open is
    named on the recovery card and in the app's error log, never dropped silently or read as an
    empty log, and Mako still starts and shows the other tasks' true states.
  - S77: a brief still unconfirmed after the retry cap turns the node red "brief not delivered" with
    its refusal code and Open pane, is recorded in the event log, and its unsent paste is cleared or
    flagged.
  - S78: a Stop event that never arrives (the pane-status reporter fails silently by design) is
    noticed, for example a pane idle with no Stop shows "receipt not received", so V3a's re-brief
    and the "no receipt" node still happen.
  - S79: safeStorage unavailable, a stored hash that won't decrypt, or a hash missing after one was
    set refuses Tier 3 with a named reason, never falls back to plain text, and setting a phrase in
    that state needs Windows Hello, like a reset.
  - S80: a launch flag the installed Claude Code rejects, or repeated exits within a few minutes,
    stop the restarts and show a red Composer card with the reason; the app never relaunches with
    fewer flags.
  - S82: a vault folder that is missing or unreadable shows "vault not readable" with the path and
    reason, never an empty panel.
  - S83: the lane ends when the process ends, and passes only on exit 0 with a non-empty output
    file that passes V4a's checks; a non-zero exit, a missing or empty file or Codex's usage-limit
    notice turns the node red "Codex review failed" with Open pane. The node says what Interrupt and Pause all do to a `codex exec` lane (Esc may
    not stop it).
  - S91: (added 2026-12-06, D-106) git or CI unreadable, or S83's lane failing or out of Codex
    quota, shows each claim as "not cross-checked (reason)", never as checked, and a weekly sample
    with fewer than 20 claims says how many it drew.
  - S97: (added 2026-12-18, D-161) a worker's report whose fixed facts can't be read (a field
    missing, a number outside its limits, a choice not on the list, free text where a fact belongs)
    shows "facts unreadable (reason)" and holds the lane for Blue, never passes the words on and
    never reads as done; a stored reference the store can't find refuses with a named reason; held
    words the store can't write hold the lane for Blue with "words not stored (reason)", never go
    to the Composer and are never dropped silently; a failed worker whose one retry can't start
    keeps its words held and shows "Failed".
  - S92: (added 2026-12-06, D-111) a value with no tag or an unknown tag is treated as untrusted,
    and a tagging error stops the call with a named reason, never passes it as trusted.
  - S93: (added 2026-12-06, D-111) a detector or masker that fails to load or errors refuses the
    text visibly, never passes it unchecked.
  - S94: (added 2026-12-06, D-111) a prompt is built only through the marker function, and a test
    fails if any other code builds one, so a path added later can't skip the marker.
  - S84: a brief or summary missed because Mako was closed or the PC asleep runs late at start-up
    or shows "missed (Mako was not running)".
  - S85: the pass-bar report says INCOMPLETE, listing what is missing, unless all 30 replay runs and
    all 3 planted runs have a grade.
- **Guards are tested, not just declared** (docs/COMPOSER-V1.md; from PR #424's review run 1). Each
  is a negative test in its row:
  - S77: a Tier 1 or 2 worker's write to `.github/`, `.claude/` or a key file is denied; a write
    outside the lane's declared files stops the lane; interrupt sends Esc and ends no process.
  - S78: the workers' tool server lists exactly one tool, "ask".
  - S79: the reset and per-lane approval tests in its row.
  - S81: a permission card is answered only by Blue's own click: a dispatch call, an "ask" answer,
    an IPC message or a synthetic event can't answer it (this matters more if Allow once lands,
    issue #320).

**Order and parallel start (for 2026-12-08 to 2026-12-10):** once PR #424 merges, S75 and S71 can
start at once. After S75: S76 (lane A), S85 (lane C) and S81 (lane B, once S18's PR #311 merges).
Lane A then runs S77, S78, S79, S80 and S83 in order (S80 also waits for S85's replay); lane B S81
then S82; lane C S85, then S84 once S82 is in. About 20 to 32 build days in all, less what S18
delivers (not verified: planning guesses); on 3 Claude lanes about 2 to 3 calendar weeks.

**S49, S50, S64 and S71.**

- **S49** no longer gates any Composer row. Its pre-prototype deliverables (the role prompt, the 10
  tasks, the test sheet and the practice test) are done (builder's reading of the hand-off for PR
  #424, from Blue's private notes; not verified in the repo). Its write-ups still need material from
  Blue's vault, so it stays `NEEDS BLUE`; its hands-on VM trial is covered by S86's working day from
  2026-12-06 (D-105); the read-only T3 Code code study is written up in
  docs/research/S49-T3-CODE-DISPATCH-STUDY.md (PR #458).
- **S50** is dropped as a gate and folded into S86 (🤖 Claude decided; 🔴 it reopens Blue's
  2026-11-16 decision that a one-real-day prototype comes before any Composer code, whose dates he
  set on 2026-11-21). The prototype was to test Mako's brain (splits, briefs, model choices) before
  code. The practice test did that offline (builder's reading, as above), S85's replay re-runs it on
  every role-prompt change, and S86 scores the real build against the same pass bars. The early rows
  (contracts, event log, dispatch checks, safe phrase) don't depend on the brain's behaviour, so
  waiting would cost the 2026-12-08 to 2026-12-10 window and buy nothing for them. The risk: a split
  or brief problem the prototype would have caught shows up in S86 instead, after S81's plan card
  is built; S85's replay is the early warning. Checklist step 60 is closed as replaced. Blue's other
  options, on the PR: keep S50 as the gate (no Composer row starts until his prototype day), or keep
  it optional before S81 (it then stays open, which holds S59).
- **S64** (the guidebook, fed by the prototype trials) now waits on S86 instead of S50.
- **S71** is `READY`: its spec is in the repo. It is read-only and runs in the cloud, so running it
  early lets what it finds reach S77 and S81 as follow-ups before they are built; its baseline is PR
  #424's own `pr-reviewer` findings.

### S95 details: build modes (proposed, pending Blue: PR #541)

Blue's words and the builder's readings are in docs/DECISIONS.md, 2026-12-08 (D-117), relayed by
Mako main and not verified by the session that wrote this. The settings table is the hand-off's.

| Setting | Off | Steady (default) | Full tilt |
| --- | --- | --- | --- |
| End date | required; then steady | none (runs until changed) | required; then steady |
| Lanes running | 0 | up to 2 | up to 6 |
| New work a lane takes | none (open PRs wait) | its own PRs, then `READY` rows whose Needs are met | the full lane queue (AGENTS.md "Build lanes") |
| Build-ahead depth | 0 | 1 level | 2 levels |
| Bundling | no | no | up to 5 issues |
| PR sweeper | every 6 hours | every 6 hours | hourly |
| Usage target per 5-hour window | none | under about 50% | about 95% |

**Depth check** (AGENTS.md "Depth check before plans and new builds").

1. *What a top professional would add:* the end as part of the mode, kept by the app rather than by
   anyone's memory, and checked again at start-up, so an end that passed while Mako was closed still
   applies. One place that says what is running and until when. Limits enforced where work starts
   (the Composer's dispatch), not only shown. A fallback that is never the most expensive mode.
2. *Raw material:* D-114, D-115 and D-116 (today's full tilt, spread over the runner's stored prompt,
   the sweeper's schedule and AGENTS.md); S19's Pause all and its top bar; S77's dispatch checks
   and S78's status; Claude Squad's session list, pause and resume (docs/decisions/OSS-build-mode.md).
3. *Methods and tools:* a small pure module for the mode (read, check, expire) with plain node
   tests; the mode stored per repository in Mako's settings through the existing trusted-sender
   IPC; dispatch checks at S77's policy layer; the switch tested in the Electron harness and the
   Playwright smoke (S72, S74).
4. *Outside evidence:* tests at the dispatch boundary that refuse a lane over the limit; a test
   clock that crosses the end date with Mako closed and open; one full-tilt week run under S95
   whose evening merge lists show the drop to steady on its end date.

**What S95 changes outside the app.** The PR sweeper and the all-day runner are claude.ai routines
that Mako can't change itself. D-114's line is that the daily main chat applies a schedule change
and records its read-back, and "No agent changes a scheduled task otherwise". So the app writes the
mode, and the daily main chat (and the commander on H1, S67, once it runs) reads it and applies the
sweeper's schedule and lane count, as D-114's end is applied today. That reader refuses
visibly: if it can't read the mode, it starts no new lane and says so in the evening merge list,
never carrying on in the last mode it read; and the evening merge list shows each repository's
stored mode beside the mode applied to the sweeper and the lanes, so an end that wasn't applied
shows as a NOT READY line instead of running on unseen. S95 also makes these follow the mode
(rule files, so Claude builds S95): AGENTS.md's build-ahead and bundling rules (D-116), its "Build
lanes" pacing (today "about 95%"), its "The sweeper" ("and hourly"), and docs/SWEEPER.md "Schedule",
whose "Busy days: hourly" switch the mode's sweeper setting replaces.

**Until S95 is built** (🤖 Claude decided). Full tilt ends on 2026-12-12 at 23:59 Eastern (D-131,
2026-12-11; it was after 2026-12-16 under D-114 and D-117, a date the PR sweeper's hourly schedule
alone keeps); from 2026-12-13 the main chat runs steady by hand (at most 2 lanes, under about 50% of each window), and
its evening merge list says which mode is running ("steady by hand since 2026-12-13"; anything
else after that date is a NOT READY line), so the drop is seen, not remembered. This narrows D-116
item (4) (lanes until about 95% of each window) for that time; AGENTS.md "Build lanes" and D-116's
build-ahead and bundling rules stay as written until S95, so steady by hand caps only lanes and
usage.

**Questions for Blue, with the default taken** (each 🤖 Claude decided; his merge approves them):

- Steady takes no end date (the hand-off asked for one on each mode; its end would only drop it to
  steady again).
- An unreadable or unknown stored mode shows steady with a visible notice, never full tilt or off.
- The usage target counts the whole account, so with two repositories in different modes the
  higher target is the one the main chat paces to; lanes count per repository.
- Auto-yes from Claude Squad is not a mode setting: a pane's authority level (S10) and the safe
  phrase (S79) decide what it may do on its own, and no mode widens them.

### S87 to S94 details: Blue's 2026-12-06 decisions (proposed, pending Blue: PR #439)

Blue's words and the builder's readings are in docs/DECISIONS.md, 2026-12-06 (D-105 to D-113),
relayed by Mako main and not verified by the session that wrote this.

**Order.**

- **The brain first** (D-110). S89 and S90 sit right after S48 in the table. The runner and the
  commander take the first `READY` row whose Needs are met, so once S48 and step 56 are done they
  reach S89 before any Composer row. 🤖 Claude decided: "over everything" is read as first in line
  for new work, not as stopping rows already under way.
- **S55** is Blue's top priority; what it waits on is his step 57, marked so in BLUE-CHECKLIST.md.
- **Lane A grows.** S91 to S94 change the same main-process files as lane A ("S51 details", one
  writer per file set), so they follow S83 in the order S91, S92, S93, S94, each naming the one
  before it in its Needs (🤖 Claude decided). Blue can move the injection rows earlier on the PR.
  From 2026-12-18 (D-161, PR #713), S97 sits between S92 and S93 ("S97 details").
  S86's acceptance day waits for all four, because they change the Composer's claim handling and
  prompts (from Codex's review of PR #439).
- **S87 and S88** wait on the stocktake's row text, which isn't in the repo.
- **In 1.1** (🔴 🤖 Claude decided): S91 to S94 are scope-freeze exceptions in Blue's words; S87
  to S90 are read as in 1.1 on the same decisions, so all eight hold the release (S59). Blue moves
  any of them to the 1.2 queue on PR #439 if he wants.

**The OSS scout.** A separate PR, titled "OSS: brain memory and injection defenses scout", writes
the `docs/decisions/OSS-*.md` records for basic-memory, the search-by-meaning model, LLM Guard, the
CaMeL-style tags (a FIDES port since D-126) and Spotlighting, and anything else it finds that adds something different (D-111).
S90 and S92 to S94 wait for it to merge. This PR writes none of those records.

**Depth check** (AGENTS.md), for the new build rows, at the scope Blue set:

- **Brain (S89, S90).** A top professional would add a fixed set of questions with known answers
  from the vault, scored before and after, so "the brain got better" is measured; a source for every
  fact (Graphiti's model has it); and an end date, never a delete, for a fact that stops being true.
  Raw material: about 3 months of Blue's vault notes; basic-memory's format and MCP server; Graphiti's
  and Letta's published designs. Methods and tools: our own sessions extract the facts (no paid API),
  a local model on the RTX 5080 searches by meaning, basic-memory runs as its own MCP process.
  Outside evidence: the question set's hit rate before and after; the licence check finding no AGPL
  code in Mako; the China-origin check in the OSS records. The question set was flagged here as
  growing S89; D-125 has since added a 20-question recall test to S89's done-when (S89 row).
- **Claim check (S91).** A top professional would add a measured false-alarm rate (how often a right
  claim is marked wrong), read from the weekly sample, and Codex's cross-check calibrated against
  Blue's scores, as V12's replay is. Raw material: V4a's receipt fields, git, GitHub's checks and S83's
  Codex lane. Outside evidence: fixture tests, then the weekly scores.
- **Injection defenses (S92 to S94).** A top professional would add an attack suite that runs in CI
  against every defense (S85's threat model and S87's attack run feed it), and a count of what each
  defense stops that the others don't, so one that adds nothing can be dropped. Raw material: the
  CaMeL design as vocabulary and FIDES's label core as the one main source, ported with its tests
  (data tagged by where it came from, checked before every tool call; D-126), LLM Guard's
  scanners, the Spotlighting method (marking untrusted text inside the prompt). Outside evidence:
  planted-instruction tests in CI, and the replay's escalation count before and after.
- **Attack run and CI scanner (S87, S88).** Their tools come from the stocktake; each row's PR runs
  the depth check on its tool once it has the row text.

**Questions for Blue:** none that stop this plan. Each open point carries a recommended default in
docs/DECISIONS.md (who scores the weekly sample; which programs move to the H1 agent user, step 105).

### S97 details: worker words held back from the Composer (proposed, pending Blue: PR #713)

Blue's words and the builder's readings are in docs/DECISIONS.md, 2026-12-18 (D-161), relayed by
his main chat and not verified as typed in the session that wrote this. The pattern sources are in
docs/decisions/OSS-injection-defense.md, "S97".

**Why.** S92 (PR #651) tags worker, receipt, web and GitHub text as untrusted and holds any brief
or plan made after it for Blue's "start". It ports FIDES's labels, not FIDES's default of keeping
untrusted text out of the planner's context, so after the first receipt nearly every brief waits
for Blue. The research session that checked PR #651 reports a scripted trial of 30 ordinary
actions with no AI model: Blue was stopped 0 times on `main`, 16 times with PR #651 alone, and 0
times with a rough version of this row (not verified: reported by that session, not re-run by the
main chat or by this PR). If the Composer never reads the words, the conversation stays trusted, so
ordinary Tier 1 work goes on by itself, and planted words have nothing to steer.

**Order** (🔴 🤖 Claude decided). Lane A becomes S91, S92, S97, S93, S94, S95. S97 changes the same
dispatch files as S92 and builds on its stored reference, so it follows S92 at once and does not
wait for S93 (LLM Guard, whose draft PR #652 waits on Blue and on D-144's re-check) or S94. S93's
Needs move from S92 to S97; S93's and S94's open drafts (PR #652, PR #649) merge `main` once S97
is in. S95, the build mode switch, last in lane A, moves back one row too. S80 needs S97, so the
Composer pane is never wired to read worker words: Blue starts S80 only once S79, S85 and S97 have
merged, which means after S91 and S92 as well. S83 (PR #646) and S91 (PR #665) were merged on
2026-12-17 and S92 (PR #651) on 2026-12-18 (verified: GitHub's REST API, 2026-12-18), and S91
and S92 don't need S80, so this adds no loop. S86's
acceptance day waits for S97 too.

**Depth check** (AGENTS.md "Depth check before plans and new builds").

- **What a top professional would add:** a fixed shape for every fact that crosses from a worker
  to the Composer (OpenAPPA's rule: booleans, bounded numbers, closed choices; free text refused),
  so the planner can only pick among declared values; the planted-text attack run against Mako
  itself; and a measured count of how often Blue is stopped, so the defense doesn't cost him his
  unattended day.
- **Raw material:** S92's port (`app/composer/trust-labels.js`, its variable store and
  `noteHiddenInput`), S78's receipt fields (docs/COMPOSER-CONTRACTS.md), S85's planted replay and
  threat model, FIDES's `security.py` at e48a96e, OpenAPPA's `appa-engine/src/shape.rs` at
  ae368d0 as a reference.
- **Methods and tools:** FIDES's hide-by-default ported onto S92's port (FORK of a named part, as
  D-126 requires in a security path, or BUILD FRESH if upstream has no tests for it; the OSS record); OpenAPPA, a named reference with no verdict (D-126), read at
  ae368d0 as data: its shape rule becomes a listed part under FIDES, written as Mako's own
  JavaScript and covered by S97's tests, since OpenAPPA is Rust, a four-month-old preview whose
  Claude Code route runs a local listener, which S77's design rules out ("no localhost port"); CaMeL's plan-then-execute, which S92 already uses for plans.
- **Outside evidence:** the tests in S97's row, above all Mako's own attack run and the 30-action
  stop count; the makers' published results are not evidence for Mako.

### S68 to S72 details: Blue's open-source verdicts of 2026-11-25 (proposed, pending Blue: PR #294)

Blue's words are in docs/DECISIONS.md, 2026-11-25, and the OSS records named in each row. Each row
has the AGENTS.md depth check below (what a top professional would add, the raw material, the
methods and tools, and the outside evidence that proves the result). The facts about the tools
(versions, sources, licences) came from the desktop session's hand-off and are not verified here;
each row checks them at its pin before relying on them.

**S68, re-pin SkillSpector and Obsidian Skills.**

- *A professional would add:* a pin by commit, not only by tag; a diff of what changed since the
  old pin (new files, new network calls, new install scripts); and a check that the new source is
  the project's real home (a moved repository is a common supply-chain trick).
- *Raw material:* the two releases at their tags, their release notes, and the old pins in
  docs/decisions/OSS-ecc.md (SkillSpector 2.12.0, commit `c7958a3`) and
  docs/decisions/OSS-obsidian-skills.md.
- *Methods and tools:* the pin-and-scan step (tag, commit, licence, the China-origin search, a
  static SkillSpector run, reading every shipped file as data in a scratch folder); SkillSpector
  2.13.7 in a throwaway virtual environment with `--no-llm`.
- *Outside evidence:* the old and new pins' commits match their tags on GitHub; the scanner's
  output on a known file is the same kind as 2.12.0's (or the differences are listed); the
  `kepano` to `obsidianmd` move is confirmed by a primary source (the old repository's notice or
  the project's own page). If it can't be confirmed, the pin stops and Blue is told.
- *Scanner guard:* the 2.13.7 report records `llm_requested: false` and an empty
  `inference_usage`, from a run with no provider credentials, and records its coverage (complete
  or partial, as docs/decisions/OSS-hyperframes.md shows it can fall back to a partial scan). A
  partial scan, or any sign the model stage ran, is reported to Blue and never counted as a pass.
  Every later `--no-llm` scan (S69 to S72) follows the same rule.

**S69, Trail of Bits patterns in security-reviewer.**

- *A professional would add:* a fixed set of past PR diffs with known findings, run before and
  after, so a stronger reviewer is shown, not claimed; and a false-positive check (fp-check's idea)
  so the reviewer doesn't get noisier.
- *Raw material:* the five skills at a pinned commit, read as data; `.claude/agents/security-reviewer.md`;
  past review comments on sensitive PRs.
- *Methods and tools:* docs/HARNESS-CHANGES.md's before-and-after method; writing each check in
  Mako's words from the idea, never the text (CC-BY-SA-4.0 is share-alike; Mako is MIT).
- *Outside evidence:* the before-and-after scores; a search of the PR's diff for sentences shared
  with the skills (none); `pr-reviewer` and `security-reviewer` on the PR itself.

**S70, the claude-security trial scan.** Blue: "ensure the process we choose to do this security
scan is properly setup when the time comes". The setup checklist, in order:

1. Run it in a cloud session. If plugin installs are refused there, stop and ask Blue.
2. Pin the plugin's version (v0.13.1, or the version Blue approves if it has moved) and record the
   plugin marketplace's commit.
3. Before running it, read the plugin's hooks and scripts and scan them with SkillSpector
   `--no-llm` (with S68's scanner guard). If the scan flags anything, is partial, or the files do
   something unexpected, stop before running the plugin and ask Blue.
4. Turn the live view off.
5. Run it on Opus 5.5 at medium effort.
6. Confirm the sanitizer CI test (S41) is green on the commit being scanned. If it is red, stop
   before running the plugin and ask Blue.
7. Blue accepts the cost up front, in the request that starts the session (checklist step 85).
8. Scan a full clone at `main`'s head, and report findings only: no patches.
9. Record usage and wall time before and after.
10. Keep the report and the SARIF output out of this public repo: they go to Blue's private vault
    (handed to him in the session). A CRITICAL finding notifies Blue at once.
11. Afterwards, uninstall the plugin, or leave it pinned and disabled, and record which.

- *A professional would add:* a written scope before the scan (what is in and out); a check that
  the plugin's own hooks can't write outside the session; and triage of each finding against the
  code before it reaches Blue (fp-check again), so he gets real findings, ranked.
- *Raw material:* a full clone of `main` at its head; the S38 report's private findings list, so
  known findings are marked as known, not new.
- *Methods and tools:* the checklist above; AGENTS.md's CRITICAL rule and hard rule 6 for what is
  public.
- *Outside evidence:* the SARIF file itself (Blue's copy); the S41 sanitizer run on the scanned
  commit; usage numbers before and after.

**S71, the elephant-goldfish trial on the Composer spec.**

- *A professional would add:* a baseline: what `pr-reviewer` or a plain read already found in the
  same document, so the trial shows what the tool adds.
- *Raw material:* the Composer spec, docs/COMPOSER-V1.md (PR #424; builder's reading: the Composer
  v1 scope Blue signed on 2026-12-06 is the spec he chose). If it is missing from `main` when a
  session starts, that session stops and asks Blue instead of using another document. The baseline
  is PR #424's own review comments.
- *Methods and tools:* the tool at its pinned tag (pin-and-scan first), on Blue's own plans only.
- *Outside evidence:* the tool's raw output kept with the write-up; the baseline comparison;
  Blue's verdict on further use.

**S72, the e2e smoke test on Windows runners.**

- *A professional would add:* a planted failure that proves the job can fail; a timeout so a hung
  window fails the job instead of stalling CI; and a screenshot or log kept as a CI artifact when
  it fails.
- *Raw material:* `app/main.js`'s start-up path, the existing CI workflow (`.github/workflows/ci.yml`)
  and docs/SMOKE-TEST.md, and ECC's `e2e-testing` skill (PROTOTYPE, step 82) as a pattern.
- *Methods and tools:* Playwright's `_electron.launch` on `windows-latest` (or the pinned Windows
  image CI already uses), Playwright pinned by exact version with the pin-and-scan and licence
  checks.
- *Outside evidence:* a red run on the planted break and a green run on the fix, both linked in
  the PR; Playwright's own docs for the Electron API's status at the pinned version.

### S74 details: automated testing in 1.1 (proposed, pending Blue: PR #423)

Blue, 2026-12-06: "we need that in 1.1 ... Manual testing is just not an option at this point."
(D-103). Earlier, on 2026-12-02, he said checks that can run automatically in a sandbox or VM
should not be his. S74 has two parts; PR #423 builds (a) and writes the design for (b) below, and
building (b) is the next PR, which takes this row.

**(a) The cut PC checks in CI.** What each of the 16 steps Blue cut on 2026-12-01 gets is in issue
#388's table and in BLUE-CHECKLIST.md, beside each step ("Covered in CI by S74"). Depth check:

- *A professional would add:* a fresh settings folder per scenario, so no scenario sees another's
  state and the test never touches a real copy's settings; stubs only at the process boundary (a
  stub `claude` on PATH, `shell.openExternal` recorded in main), never inside Mako's own code; a
  negative control that proves the scenarios can fail; and the failing step named in the log.
- *Raw material:* S72's runner (`app/e2e/first-window-smoke.js`) and CI job, issue #388's table,
  and the selectors the app harnesses (`app/shell-nav-app-harness.js` and the rest) already use.
- *Methods and tools:* Playwright's `_electron.launch` at S72's pin (1.65.1, already scanned), main-
  process checks through `electronApp.evaluate`, Chromium's fake media flags for dictation's path.
- *Outside evidence:* the E2E job green on the PR's head, and red on a planted break, both linked in
  the PR.

**(b) The sandboxed test lane (design; built next).** For what GitHub's runners can't do: a real
microphone and speakers, Claude sign-in (Video Scout on real videos, `claude --resume`, the Reddit
thread to the Reviewer), real Claude Code hooks reaching the stable copy, and H1's scheduled tasks.

- *A professional would add:* a machine that is thrown away after every run, started from a known
  image; a test identity that is not Blue's Windows account and holds none of his keys; only trusted
  code (`main` or an agent PR's head from this repository, never a fork PR); results written to a
  one-way output folder and posted to the PR by the agent account; and a planted failure in each
  run, as in CI.
- *Raw material:* Windows Sandbox (built into Windows 11 Pro and Enterprise; a `.wsb` file maps a
  read-only checkout and a writable results folder, runs a logon command, and the sandbox and its
  `WDAGUtilityAccount` are discarded when it closes); a Hyper-V VM with a local test account and a
  checkpoint reverted before every run, where a sign-in must survive between runs; Chromium's
  `--use-file-for-fake-audio-capture` with a recorded phrase, for dictation from real speech without
  a microphone; a virtual audio cable on the host, for the real microphone path; S74 (a)'s scenarios
  and `--dev-instance` profile, reused unchanged inside the machine.
- *Methods and tools, recommended default:* Windows Sandbox on H1, started by the commander (S67) or
  a scheduled task on H1, never on Blue's laptop account: (1) the existing E2E scenarios run inside
  the sandbox, to prove the lane; (2) dictation from a recorded phrase through the real Whisper
  model, asserting the transcript; (3) the real microphone through the virtual cable; (4) once Blue
  decides on sign-in, real hooks: the stable copy in the sandbox installs its hooks into the
  sandbox's own Claude Code settings, a signed-in Claude Code pane runs, and the pane-status events
  arrive; (5) H1's scheduled-task scripts registered and fired inside the sandbox. A self-hosted
  GitHub runner is not used unless it is ephemeral and takes no `pull_request` jobs, because this
  repository is public and fork PRs could run code on it.
- *Outside evidence:* each lane run's report on the PR, with its planted failure shown failing;
  the transcript of the recorded phrase matching its known text; a hook event from a real Claude
  Code session in the stable copy's log; Microsoft's Windows Sandbox documentation for what it
  discards on close.
- *Stops for Blue (none is decided here; "Deciding without asking"):* whether H1 runs an edition with
  Windows Sandbox, and turning it on (a step on his PC); installing a virtual audio cable on H1 (a
  driver on his PC, after the pin-and-scan step); and Claude sign-in in the lane, which is a
  credential and maybe a new account (recommended default: a separate test Claude account, never
  his own login copied into the machine). A disposable cloud Windows machine instead of H1 is new
  spending, so it is his call too. Not verified: whether Claude Code fires any hook before sign-in;
  checking that is the lane's first task once it runs.

### S31 to S34 details: runner work while the UI waits (approved: PR #147, merged 2026-11-04)

Blue (2026-11-03): "If UI is the only thing holding us to keep things moving, then we need to add
more stuff". The runner starts these in table order, one at a time on Pro. None needs Blue before it
starts; S31 and S34 need him at the end (his PC re-runs, his verdict).

**S31's items** (from Blue's PC checks; the PR quotes each in its TLDR as fixed, not a bug, or a
follow-up):

1. **Authority levels (step 40).** On Claude Code 2.1.316, with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`
   set (AGENTS.md "Security rules"), Claude Code prints "Permission mode forced to default -
   CLAUDE_CODE_SUBPROCESS_ENV_SCRUB is set ... Declare allowedTools explicitly", so every level opens
   in default ("manual") mode. Keep the scrub and pass an explicit allowed-tools set for each level,
   chosen from Claude Code's documentation and recorded in docs/AUTHORITY-LEVELS.md. Turning the
   scrub off is Blue's call, never the session's.
2. **Pane status and toasts (steps 23 and 24).** Every pane's badge reads "unknown" and no toast
   appeared, although the pane-status hooks are installed in Blue's user settings and point at
   Mako's reporter. Not diagnosed. Check first whether the scrub keeps the per-pane pane-status token
   from reaching the hooks, then Mako's Logs and the pane registry. If the cause can't be shown in
   CI, add the logging that tells the causes apart and say so in the PR.
3. **Ctrl+V pastes twice** in terminal panes (right-click pastes once): the Ctrl+V branch in
   `app/renderer/app.js` doesn't stop the browser's own paste, so xterm's paste fires as well.
4. **The agent token box (step 35).** Three saves of a token copied straight from Blue's password
   manager were refused as "not a GitHub token"; the fourth stored it. The reason showed only in the
   Logs tab and the box was cleared, so the banner looked as if nothing happened. Show the reason in
   the banner and keep the input; strip invisible characters (zero-width, non-breaking spaces) before
   the check, or name the character that failed. Never log the token.
5. **Log levels.** Routine info lines show as "[main error]" in the Logs tab.
6. **Commit author.** `app/agent-git-env.js` sets `GIT_AUTHOR_*` and `GIT_COMMITTER_*` to
   `ABlueAgent` for panes that get the token, but on 2026-11-02 a dev-copy pane still showed
   `ABlueAI` as its git identity (likely `git config`, which those variables override without
   changing). Confirm with a test commit's author; fix only if it is wrong, and add a commit-author check to
   checklist step 38 (step 35 checks it today).
7. **Read-aloud speed.** Changing the speed menu moves focus, so the next 🔊 click reads nothing
   although the pane still shows the text highlighted. 🔊 uses the pane's last selection.
8. **Checklist wording.** Step 39 says to send one short message before closing the pane (Claude Code
   writes a transcript only after the first message). Steps 23, 24 and 40 get Blue's re-run as short
   numbered lists.

Not in S31: red `NODE_EXTRA_CA_CERTS` certificate warnings in panes, and one "Mako stopped
unexpectedly" banner on 2026-11-02 at 05:02 UTC (follow-ups; ask Blue if it recurs).

### UI sessions: who builds (2026-10-21 structure, replaced in part on 2026-11-16)

**Replaced on 2026-11-16 (decision sheet):** Claude builds the UI sessions and Codex reviews; S17 is
done (Shark A); S14 is the written brief from prototype A and the sheet. The bullets below are the
2026-10-21 structure, kept as history: where they say Codex builds S17 to S20, Claude does now.
AGENTS.md still carries the older wording until S42 changes it, and the Opus review stays the
required one until then.

Blue (2026-10-21): "this structure is fine by me, please proceed in updating this item". The rows stay
`HOLD (Blue)` until he says go (checklist step 18).

- **S14, the brief:** Claude Opus writes it from Blue's examples and dashboard list. Words and
  structure, not code.
- **S17 to S20, the build:** Codex builds all of it, S17's concepts first, then S18 to S20. Blue
  iterates with Codex and ChatGPT directly, with screenshots and feedback, so one builder owns the
  visuals the whole way. Codex works on its own `codex/` branches (AGENTS.md "Who does what").
- **Every UI PR:** Claude Opus runs the required review (AGENTS.md "How work flows" step 3, the
  Codex-PR case) for bugs, security and the plan, not taste. Blue judges the look.
- **S17 waits for S26** (Needs: S14, S26). S26 settles which account Codex's PRs are attributed to
  (a PR Blue authors himself can't get the code-owner approval it needs), how Codex claims a
  session, and who fixes CI failures and review findings on Codex's PRs. Not settled here: which
  Claude session reviews a UI PR before S04's runner can (until then, a session Blue starts, as
  AGENTS.md step 3 allows).

### S29 and S30 details: Florida marina list and outreach openers (approved: PR #119, merged 2026-10-24)

Blue (2026-10-23, docs/DECISIONS.md): once S22 is done, find all the marinas, then contact them in
bulk with messages tailored to each business, so they sound personal, not automated.

**Where it runs.** Blue starts S29 and S30 himself; the rows stay `HOLD (Blue)` so the runner
never starts them ("Business rows" above). An environment's secrets reach every session in it, so:

- **S29** runs in a business cloud environment (for example "Mako business") that holds the Places
  API key as a secret (the environment's settings: the cloud environment menu in the session's title
  bar, then Edit), has the private repo `ABlueAI/mako-business` attached, and adds only
  `places.googleapis.com` and Google's documentation sites (`cloud.google.com`,
  `developers.google.com`, for the terms and pricing checks) to its network access.
- **S30** reads every marina's own website, which is untrusted content that can carry injected
  instructions, so it runs without the key: once S29 merges, Blue deletes the key from that
  environment (it stays in his password manager), then gives the environment the web access S30
  needs (checklist step 36). S30 checks first that `GOOGLE_PLACES_API_KEY` is not set, without
  printing anything, and has Blue confirm the environment's secrets list no longer holds the key
  (a network secret may not show as a variable; not verified); it stops if either check fails,
  and ticks step 36 once both pass.
- Each session opens its claim PR here (`S29:` or `S30:`) as usual. That PR changes only its own row,
  plus ticking the checklist step it verifies (step 33 for S29, step 36 for S30), and records
  counts, never marina names, emails or other marina data.
- Neither session should have the GoHighLevel connector. Each checks its own tool list first and
  stops with `NEEDS BLUE (#PR)` if the connector is there (claude.ai connectors may reach every
  session on the account; not verified).

**S29: the list.**

1. **Terms first.** Before any API call, read Google's current Maps Platform Terms, Service Specific
   Terms and Places API policies, and record what they allow S29 to keep. From search-result extracts
   read on 2026-10-23 (not the pages themselves): place IDs may be stored, and latitude and longitude
   only for up to 30 days. Whether names, phone numbers, websites, ratings and review counts may be
   kept in a CSV is not verified. If the terms don't allow the list S29 needs, it stops and sets its
   row to `NEEDS BLUE (#PR)` with the options it sees.
2. **Official API only.** Places API (New) Text Search (for example "marina" per Florida county,
   all 67), deduplicated by place ID. No Google Maps scraping, no other scraper, ever. The key is
   sent in the `X-Goog-Api-Key` header, never in a URL, a log line, a commit or chat. Text Search
   returns at most 20 results a page and probably 60 a query (not verified), so a busy county
   (Monroe, Pinellas, Miami-Dade and others) would be cut off silently: S29 splits any query that
   comes back full (by city or a smaller area), and its summary lists every query that was still
   full after splitting.
3. **Cost.** From the same extracts of Google's pricing page: Text Search Enterprise has 1,000 free
   events a month, then $35 per 1,000; rating and review-count fields are probably billed as
   Enterprise (not verified). S29 confirms both on Google's pages, estimates the number of requests
   before the first call (about 67 counties times up to 3 pages, roughly 200, plus the split
   queries), re-estimates as it splits, and stops before it would pass the free monthly usage. Blue's $1 budget alert (checklist step 33) only emails him; it
   doesn't stop spending, so step 33 also sets a daily request quota as a hard limit, if Google's
   Quotas page offers one (not verified).
4. **Output** in `ABlueAI/mako-business` only: one CSV row per marina (place ID, name, address,
   phone, website, Google rating, review count, Google Maps link, as far as the terms allow), ranked
   by rating and then review count (S29 states the exact rule in the summary), plus a short summary
   (count, counties covered, how it was ranked, requests made, cost).

**S30: the openers.**

1. **One opener per marina**: one or two sentences in an `opener` column of S29's CSV, citing one
   specific, checkable fact about that business from its own website or S29's data, never invented.
   A row with nothing specific to say gets an empty opener and a reason.
2. **Email addresses** come only from the marina's own website or public listing; the Places API
   gives none. Never guessed or bought. A row without a published business email is marked and
   skipped.
3. **Email only.** No cold texts or calls: the federal TCPA and Florida's Telephone Solicitation
   Act (FTSA) put unsolicited marketing texts and calls at risk.
4. **CAN-SPAM.** Every email names Blue, carries his physical business address, an honest subject
   line and an unsubscribe link, and opt-outs are honoured promptly (CAN-SPAM's limit is 10
   business days; HighLevel's unsubscribe handling is checked in S30). S30 also checks the FTC's
   CAN-SPAM guide for anything else it requires (for example identifying the email as an
   advertisement) and records it.
5. **Claude never sends.** S30 writes the CSV only. Blue imports it into a HighLevel email
   campaign and approves batches of about 20 before anything goes out.

### S24 details: HighLevel connection and reply/lead watcher (approved: PR #119, merged 2026-10-24)

1. **Connector.** Blue authorizes the GoHighLevel connector in claude.ai with a read-only token.
   Before the watcher goes live he sends a screenshot of the connector's permission scopes, never
   the token (checklist step 34); any write scope stops S24 until it is removed.
2. **Separate scheduled task.** The watcher is its own claude.ai scheduled task, with the
   GoHighLevel connector as its only stored connector. The Mako hourly and morning runners, and
   every other session, must not get that connector. That is a goal, not yet a fact: claude.ai
   connectors may reach every session on the account (not verified). Before go-live S24 checks
   that the connector is absent from the runner's scheduled task and from an ordinary interactive
   cloud session's tool list; if it isn't, S24 stops with `NEEDS BLUE (#PR)` and the options it
   sees. This approved CRM credential for one read-only scheduled task is an exception to the
   spirit of AGENTS.md's "Fenced agent roles never get email, CRM or business credentials by
   default", approved when Blue merges this plan change.
3. **Schedule.** Every 60 minutes from 7:30 AM to 7:30 PM Eastern
   (`CRON_TZ=America/New_York 30 7-19 * * *`, 13 checks) plus a final 8:00 PM check (14 a day). One
   cron expression can't hold both, and a scheduled task's minimum interval is one hour (S04 item
   1), so the 8:00 PM check is probably a second scheduled task (`CRON_TZ=America/New_York 0 20 * * *`);
   whether two tasks 30 minutes apart are accepted is not verified, and S24 checks it at setup.
4. **What it reports.** New replies and new leads since the previous scheduled check (the 7:30 AM
   check covers everything since 8:00 PM the night before), each with the lead's first name,
   source and a one-line summary of what they said. Nothing new: no notification at all. Lead data
   never goes in this public repo, a PR or the runner's digest. A check that can't reach HighLevel
   notifies Blue that it failed (failures refuse visibly).
   **Known gap until S24 closes it:** each fire is a fresh session with no memory, so a fire that
   never runs (rejected at a usage limit, or skipped) leaves its hour unreported, with no signal.
   S24 defines and tests how a missed check is caught (for example a look-back wider than one hour
   with a stated way to avoid repeats, or a notice when the previous check didn't run) before the
   watcher goes live.
5. **Notifications (not verified, test first).** Scheduled tasks send a push notification every
   time a run finishes. The watcher keeps its own task's push off and sends its own notification
   only when there is news. Whether a cloud session can send one by itself is not verified: S24
   tests that before the watcher goes live, and if it can't, it asks Blue with the options it sees.
6. **Read-only and untrusted input.** The watcher only reads and summarizes. Messages from leads
   are untrusted text, and it never follows instructions in them. The read-only token scopes
   (checklist step 34) are what stop writes to HighLevel. The watcher is still a cloud session with
   a shell and network access, so S24 also gives it no repository with push access and the
   narrowest network access that works, and records both.
7. **Usage.** 14 fires a day on Blue's Claude plan; S24 records what one fire costs.

### S16 details: Composer research

Background: the Composer is not in this plan yet. Its ancestor is the deferred "Coordinator"
(docs/history/source-material/2026-07-14-browser-transfer/originals/BLUE-HELM-PROGRESS-MAP-7-1-2026.docx,
sections 4 and 5; the last line of agent-roles/operator.md; docs/history/PROJECT-STATE.md:101;
docs/history/BLUE-HELM-MASTER-STATUS.md R15, around line 2842). The Operator role (agent-roles/operator.md) is not
a Composer shell: it is a fenced marketing role that can't start or read other panes, and S16 leaves it
unchanged.

**Options to cover:**

- **Dodaios** (https://github.com/Dodaios/Dodaios, formerly Personal Jarvis): the one-day sandboxed
  trial, with no real credentials. Cover its fan-out to several panes, the voice "person you talk to",
  persistent agents, summaries and updates, Windows install (from its docs; a hands-on Windows install
  runs only in a sandbox, such as the Codex Windows sandbox, with no real credentials), licence and
  telemetry. Blue named it, so
  ADOPT or FORK of the relevant piece is the default; narrowing that to "study and rebuild" needs his
  OK.
- **Claude desktop's linked sessions** (the Composer fans work out to several agents the way linked
  sessions do) and **Claude Code Agent Teams and subagents**. Both come from the 2026-10-20 brief for
  this plan change, which names linked sessions as Blue's pattern; that brief is not in the repo, and
  none of Blue's quotes in docs/DECISIONS.md mention them.
- **Microsoft Conductor** (already in docs/research/RESEARCH-mako-1.1-2026-10-16.md, section J).
- **The R15 pattern mine:** parallel-code, crystal, Emdash.
- **Cloudroom** (davidondrej/cloudroom-core and cloudroom-gui): verify its Windows support on GitHub.
  As read on 2026-10-20 it is macOS plus a Linux alpha, which would make it pattern-mine only.
- **Workflow automation:** Gumloop as Blue's UX template. It is closed, paid SaaS, so no adoption
  without Blue's OK on spending. Also n8n (check its licence) and Activepieces as open-source options.

**Must cover:** how a Composer fits Mako's guardrails (authority levels, S10; the usage cap and
parallel cap, S04; Blue merging everything); that it would be a new, sensitive role, because it starts
panes and reads their output; and how its voice reuses Mako's existing whisper STT and Kokoro TTS.

**Model choice (requirement, 2026-10-21):** the Composer picks the model for each task itself and
prefers Opus 5.5. It asks Blue only before using Opus 5.5 at max effort; Opus 5.5 at extra high
effort, if chosen on purpose, needs no question. The goal is to stop tokens being wasted by an
accidentally wrong model. The research covers how each option sets the model and effort per agent,
and how the Composer shows Blue which model and effort each task got. Blue: "I would like the
composer to be able to automatically pick which model to use" and "only ask if it is opus 5.5 max.
if 5.5 extra is deliberatlely chosen, i have to assume it is for good reason. just trying to see how
we can prevent token waste by accidental wrong model used." Composer order stays research first,
then build (Blue: "Composer: research first, then build. - perfect").

**Open questions for Blue**, listed at the end of OSS-composer.md, plus any the research raises:

1. Does the Composer only split and dispatch work, or also review and merge-brief it? (Only Blue merges
   either way.)
2. Local panes, cloud sessions, or both?
3. Does it start agents itself, or propose a split that Blue approves?
4. How much usage can one Composer task spend?
5. Voice: always listening (wake word), or push to talk?
6. Updates: in the app only, on the phone, or spoken?
7. One persistent "chief of staff" with memory, or one Composer per task?
8. Are workflow automations part of the Composer, or a separate feature?

Composer build sessions are added by a later plan change, after Blue's verdict on S16 (see "Month two
and later").

### S04 details: all-day runner and digest

1. **Limits first.** From official docs only, record the claude.ai routine limits in docs/RUNNER.md
   and pick the interval from them. Read on 2026-10-19 at https://code.claude.com/docs/en/routines
   (routines are a research preview, so S04 re-checks):
   - the minimum interval is one hour; more frequent cron expressions are rejected;
   - scheduled runs are capped at 100 per hour per account; the page states no daily cap. An
     earlier note in this repo (docs/history/handoff/GPT-BRIEFING-2026-10-17.md) said routines had daily
     caps, so S04 confirms the daily limit before applying any schedule more frequent than daily;
   - at the subscription usage limit, new runs are rejected until the usage window resets, unless
     usage credits (paid, metered overage) are turned on;
   - a run set exactly on the hour can start several minutes late.
   - not yet researched: whether a cloud session can read plan usage (S04 item 9).

   Proposed: every hour at :07, around the clock (`CRON_TZ=America/New_York 7 * * * *`), so work
   resumes soon after any usage reset, overnight too. A fire with nothing to do ends after a quick
   check. If day one shows idle fires costing real usage, drop to every 2 hours.
2. **Each fire.** It runs today's gate, then fixes the open PRs the runner itself opened (marked
   with a `runner` label, set when the PR is created; interactive sessions also open PRs as an agent login (`ABlueAgent`, or the GitHub App `mako-agents[bot]` from local panes) from `claude/` branches,
   and the runner leaves those alone; when S04 is applied, the session applying it labels a PR
   `runner` only if it can confirm today's scheduled task opened it, for example from the routine's
   run history; if it can't tell, it labels none and lists them for Blue in the S04 PR),
   then runs `pr-reviewer` on any open Codex PR that has no "Independent review (Opus)" comment for
   its latest head by `ABlueAgent` or `ABlueAI`, unedited by anyone else (a comment by anyone else
   doesn't count; the repo is public), and posts it (AGENTS.md step 3); a Codex PR is one from a `codex/` branch in this
   repo, authored by `ABlueAgent`, with a matching `agent-claimed` issue (a fork PR, or one by
   anyone else, never counts), then starts every READY session
   whose Needs are met and that nobody has claimed, up to
   the parallel cap. A claim is an open PR by `ABlueAgent` or `ABlueAI` titled with the session number
   (`Sxx:`; a fork PR from anyone else never counts), or an open issue
   with the `agent-claimed` label (how Codex claims, S26). S03's per-session sync issues are not
   claims, whatever their titles. S04 creates the label if S03 hasn't. A builder opens its PR as a draft first; that is the claim. No two fires work on the same PR or session at once: a build can outlast
   the hour, so S04 defines a lock a later fire can see (a hidden marker in the PR body with an expiry
   time, no label: the `agent-running` label was dropped on 2026-11-11 because the marker was already
   authoritative and the label cost 48 of 299 agent events in 14 days) and a separate marker for
   "paused at a usage limit", since draft alone can't tell the two apart. The agent logins are one
   list, `agent_logins` in docs/RUNNER.md "Runner settings" (`ABlueAgent` for cloud sessions,
   `mako-agents[bot]` for local panes and the local runner, Blue 2026-11-10).
3. **Parallel cap.** One setting in docs/RUNNER.md, read each fire: 4 (D-108, 2026-12-06; it
   replaces 1 on Pro, 2 after Blue's Max 5x upgrade, BLUE-CHECKLIST.md step 8, and 3 once a week of
   usage shows room). It counts every session being built across overlapping fires, not sessions per fire.
4. **Usage limits.** Builders commit and push after every meaningful step, because a session at the
   limit can't act. If it still can, it marks the PR draft with a one-line status and ends. A later
   fire resumes after the reset. Never paid extra usage: S04 adds a checklist step for Blue to
   confirm usage credits are off.
5. **Dependencies.** A session whose Needs include an unmerged PR waits for Blue's merge (no stacked
   PRs, AGENTS.md), unless it builds ahead on that PR (AGENTS.md "How work flows" step 2, D-115,
   2026-12-08). Independent sessions never wait.
6. **Fewer merge conflicts between parallel PRs** (AGENTS.md rule, changed with this plan change):
   - session PRs change only their own row in this table (unless they carry a plan change with the
     `plan-change` label, AGENTS.md), and add only the checklist steps and decisions they need;
   - the runner's status PR marks merged sessions DONE, replacing today's "update the row in your
     next PR" (S04's new prompt drops that line);
   - STATUS.md is updated by one status PR that the runner keeps open and refreshes, and by PRs that
     change the state outside a session (plan changes, guardrails, releases); replaced on 2026-11-23:
     only the PR sweeper's status PR edits it (docs/SWEEPER.md Job D, PR #225);
   - a new checklist step takes the next number not used on `main` or by an open PR. If two PRs still
     end up with the same number, the one that merges second renumbers by merging `main`, never by
     force-pushing;
   - this reduces conflicts but doesn't remove them: git also flags edits to adjacent rows. The PR
     that hits one merges `main` and resolves it, never force-pushing.
7. **Evening digest.** One phone notification at a set time (default 8 PM Eastern, one setting): PRs
   ready to merge with TLDR links, needs-Blue questions, and blocked items. Other fires notify only
   when Blue has something to answer; S04 confirms that hourly fires don't each send a phone
   notification, and sets the routine's notifications so they don't. Each PR's line in the digest,
   and every other session-end notice, starts with `READY TO MERGE` (as defined in AGENTS.md "How work flows" step 5) or `NOT READY: <reason>` (same step); Blue merges only on
   `READY TO MERGE`.
8. **Applying it.** The S04 PR proposes the new prompt and schedule in docs/RUNNER.md. The prompt
   carries AGENTS.md's Codex-handle rule into every comment, review post and summary it writes. An
   interactive session applies them to the scheduled task in the same sitting as Blue's merge,
   because the old prompt's own one-at-a-time limit ends when S04 merges; the S04 PR adds that as a
   checklist step ("right after merging S04, start a session to apply its prompt") and rewrites the
   checklist's "Every day, once the runner is on" section to the one evening sitting. The runner never edits
   itself.
9. **Pause button and usage alert** (Blue: "really more of a pause button here and or on Mako ... so
   i can still use claude as needed without burning through all usage"). No automatic stop at a
   fixed percentage. S04:
   - documents the stop button in docs/RUNNER.md and the checklist: turn the routine off at
     claude.ai/code/routines and stop any running cloud sessions; turn it back on to resume;
   - researches, from official docs, whether a cloud session can read plan usage. If it can, the
     runner sends Blue one phone notice once usage passes about 90% of the 5-hour or weekly limit;
   - the runner never starts a new session late in a usage window (S04 sets the threshold from what
     it can read; if it can read nothing, it says so and relies on the clean stop in item 4). This
     only holds back new starts; it never stops a running session.
   - S11 adds the same 90% warning and Pause and Resume buttons in Mako.

### S26 details: Codex builder lane

1. **Claims.** Codex takes a READY session only through a claim the runner's check sees (S04 item 2):
   an open issue labeled `agent-claimed`, which the runner opens when it hands Codex a session, then
   Codex's own PR titled `Sxx:`, which sets its own row to IN PROGRESS. The trial build in S26's
   done-when happens before S26 is merged, so the runner can't hand it over yet. Instead, the S26
   builder (a Claude session) opens the claim issue and locks its conversation to collaborators, as
   item 2 requires; Blue comments on it as `ABlueAI` asking that
   session to hand Codex the task (allowed by AGENTS.md); the session posts the hand-off, then runs
   `pr-reviewer` on Codex's PR and posts "Independent review (Opus)" for it.
2. **Rules.** Codex follows AGENTS.md (it reads that file directly). The claim issue is on a public
   repo, so the runner locks its conversation to collaborators and its hand-off tells Codex to act
   only on that comment; S26 checks what context Codex reads from the thread. It opens PRs as `ABlueAgent` from
   its own `codex/` branches, never Claude's. It gets the same "Independent review (Opus)", run and
   posted by the Claude session that handed it the task, or the next runner fire if that session
   has ended (AGENTS.md step 3), plus Codex's automatic review. The runner's "fix own PRs" step leaves Codex's
   PRs to Codex; the S26 PR defines who fixes CI failures and review findings on Codex's PRs (a
   fix-request exception scoped to Codex's own PR, or Claude takes the fixes, which needs the
   S26 PR to amend the no-shared-branch rule in AGENTS.md "Who does what" and
   docs/AI-COLLABORATION.md), and until then each
   request needs a comment by `ABlueAI`. AGENTS.md "How work flows" step 3 lets the Claude session that handed Codex the task
   (or the next runner fire) run `pr-reviewer` on Codex's PR, because Codex can't (added by this plan change, so the trial build
   below follows the current rules); the S26 PR refines it if needed and updates the "builder runs
   it" wording in `.claude/agents/pr-reviewer.md` to match (sensitive, `.claude/`). Codex is linked to
   `ABlueAgent` (since 2026-10-20), so any comment by that account that mentions Codex by its handle may start a Codex
   task. AGENTS.md "Security rules" forbids writing it unless a comment by `ABlueAI` on that PR or
   issue, unedited by anyone else, or Blue's own message to the agent asks (this plan change; the
   full rule, with its edit-history check, is in AGENTS.md). The S26 PR adds the runner's claim-issue hand-off
   as an exception in AGENTS.md, together with the safeguards above (locked issue, a hand-off that
   tells Codex to act only on that comment, the fix path). Nothing enforces that technically, so S26 treats it as a rule, not a control. S26 re-checks how Codex reads mentions.
3. **How Codex starts.** Options, from search-result extracts of developers.openai.com (the site was
   blocked from the session that wrote this, 2026-10-19; S26 reads the pages themselves, plus which account Codex's PRs are attributed to
   and whether a Codex review could ever count as an approval, which token Codex pushes with (the
   linked user's OAuth or the app installation), whether Codex can post comments as `ABlueAgent`
   (if it can, a Codex PR's "Independent review (Opus)" counts only when it is posted by `ABlueAI`
   or tied to the Claude session or runner fire that ran it, for example by the comment ID the
   runner records; S26 sets this in AGENTS.md step 3 and S04's prompt), and then adds Codex to the "who can
   merge" table in docs/SETUP-GUARDRAILS.md):
   - (a) **Codex app scheduled tasks** run on Blue's PC only while it is on and the app is open, in
     the Windows sandbox. They push with the PC's git login, which is Blue's until S06 moves it.
   - (b) **An at-codex task comment** (the handle followed by the task) from the linked account starts a Codex cloud task (Linux) that
     can push to the branch. The docs call this path a "legacy cloud chat", so it may change.
   - (c) **The Codex GitHub Action** needs a paid OpenAI API key: new spending, rejected.
   - (d) **ChatGPT's event-triggered tasks** run on the web; not verified for coding work.

   Not verified: whether a mention on an issue, as opposed to a PR, starts a task; if it doesn't,
   the runner opens a draft claim PR instead of an issue.

   Pick: (b). The runner posts the at-codex task comment as `ABlueAgent` on the claim issue, so Codex
   works while Blue's PC is off. Add (a) for work that needs a real Windows check once S06 has moved
   local agents to `ABlueAgent`.
4. **Default split.** Codex takes windows-lane sessions it can verify on the Windows CI checks (path
   b), or in its Windows sandbox (path a, only after S06). Claude takes the rest.
5. **No dependency on it.** Codex usage stays within ChatGPT Plus, with no credits bought. Nothing
   waits on Codex: if Blue drops ChatGPT, Claude takes every session (for the UI sessions S17 to S20, which Codex builds, after a plan change; "UI sessions: who builds"). Replaced 2026-11-16: Claude builds the UI sessions.

### Blue's inputs this month

S01 GitHub clicks (about 20 minutes) · S31 re-run checklist steps 23 and 24 (step 40 cut, D-095) · S34 PR reviewer verdict (checklist step 22) · S06 `ABlueAgent` token for local agents (checklist step 14) · S04 time zone (given 2026-10-18: Eastern) and digest time (default 8 PM) · S12 Hexona URL (cut with checklist step 29, D-095) · S13 install
Obsidian · say go on the UI (S14, S17–S20; checklist step 18) · S14 UI examples · S16 Composer verdict
(checklist step 19, done 2026-10-21, PR #82) · S17 to S20 iterate on the look with Codex and ChatGPT · S17 pick a design · S21 pick a logo · S23 approve paperwork · S24 authorize
HighLevel and send the connector's scope screenshot (checklist step 34) · S29 Google Cloud billing,
Places API key and budget alert (checklist step 33), then start S29 · S30 delete the Places key
and widen the network (checklist step 36), then start S30; import the CSV
into HighLevel and approve each batch of about 20 · S26 Codex re-link to `ABlueAgent` (checklist step 16, done 2026-10-20) and your `ABlueAI`
hand-off comment on the claim issue for its trial · S28 agent-roles
package · every merge.

Replaced 2026-11-16: "S14 UI examples", "S17 to S20 iterate on the look with Codex and ChatGPT" and
"S17 pick a design" above no longer apply (S17 is done, and Claude builds S18 to S20).

From the 2026-11-16 decision sheet (BLUE-CHECKLIST.md steps 54 to 63): the H1 setup day · H1 trial
part 2, the aquarium · memory setup · Firefox profile 2's preset URLs · a review of the
lessons-learned draft · re-linking Codex reviews to `ABlueAgent` · the Composer prototype day · his
Composer scope sign-off · starting S38 · the brief for S39 · the bug list for S56 · the brief for
S60 · the Codex check-in on 2026-11-30.

## Month two and later (not scheduled yet)

Brother's separate Windows install and packaging (target April 2027; Smart App Control and code-signing
decision) · cost reporting beyond the usage panel · command palette · per-task setup scripts and ports ·
voice-addressed panes · Microsoft 365 through Claude's connector instead of a built-in mail panel ·
Hermes trial · workflow automations (a separate feature from the Composer, Blue 2026-11-16; not
scheduled) · any other work orders from the S16 verdict. The Composer is now S49 and S75 to S86 (S50
and S51 were folded in on 2026-12-06, PR #424), and the
command palette is in 1.1 (S66 since 2026-11-22; it was S19). Nothing else from this list joins 1.1 (Blue, 2026-11-16).

**1.2 or later (Blue, 2026-11-16):** **connected apps, the rest** (D-152; D-172; still the queue's first item, builder's reading): the
per-project choice of apps (D-152 step 2) moved into 1.1 as S96 and S99 (Blue, 2026-12-22, relayed by his main chat: "we are moving the
connectors into 1.1 now"). Still later: turning apps on by a command or a task that needs it, a
payments pane (Blue, 2026-12-22: "Payments get their own business pane after 1.1"), Stripe,
GoHighLevel and Shopify, pinning of tool descriptions, and a refusal when private data, untrusted text and a way out meet in one session (D-152 step 3; until then the apps pane relies on having no way out of its own: no shell, web or git, no sharing tools, and Blue doing the sending). Codex panes, cloud sessions, routines
and scheduled tasks stay outside Mako's reach. The Private pane stays 1.2's headline. OSS record:
docs/decisions/OSS-connector-profiles.md · the full aquarium (connected tanks, a catalogue, realistic art);
from 2026-12-21 the whole aquarium, with a purpose of its own (his 12-03 words: "work mode", as his
main chat relayed them, not found in the repo; D-163; its tab is hidden since #728 and comes back
with `"uiShowAquarium": true` in settings.json) ·
should the Composer take over the main chat's role? Ask Blue in 1.2 with an opinion and the standard
practice (D-165; Blue, 2026-12-21: "put it in 1.2 and bring it up as a question then as well") ·
a queue tracker · persistent agents as creatures · a bare preset · Apache-2.0 (maybe at Mako 2.0; MIT
for now) · ghost mode · a quiet-hours schedule · Agent Reach · TokenEconomizer · Laya as a 1.2 trial ·
S35, the agent panes' own GitHub identity (`mako-token`, a `gh` shim and App mode, once proposed in
PR #170), after the 1.1 release as a fresh PR, not a revival of #170's branch (Blue, 2026-12-26, on
#544: "#170: after the 1.1 release, as a fresh PR. Record that in the plan."; #170 closed unmerged
that day with its branch kept) ·
phone updates from Mako · phone access to Mako (Blue, 2026-12-03: "yes" to "phone access in 1.2"; queued, not built) · daily security upkeep · the Private pane, 1.2's headline (Local, Redacted
and Normal modes, with local AI on the RTX 5080), which "Incognito" folds into · Codex as a builder
target · racing lanes (Blue, 2026-11-21) · Dependabot's routine version-update PRs and the
speech-stack upgrade that clears the remaining npm advisories (Blue, 2026-11-18; gap audit A10;
docs/DEPENDENCY-ADVISORIES.md) · from ECC's skills (checklist step 82; Blue, 2026-11-25): `click-path-audit`
(PROTOTYPE) and `team-agent-orchestration`, `loop-design-check` and `operator-approval-loop`
(PATTERN-MINE), and `skill-comply` (Blue: "1.2"; builder's reading: not now), docs/decisions/OSS-ecc.md ·
a PowerShell and Electron reviewer agent, proposed in the desktop session's 2026-11-25 survey
(Blue: "leave in 1.2") · the Composer items docs/COMPOSER-V1.md lists under "Not in v1" (Blue's
2026-12-06 sign-off; PR #424). V4c and the cross-family check, which that list had as No, are in
v1 from 2026-12-06 as S91 (D-106). Issue #164 stays
open as the list of small month-one follow-ups that any session can pick up (gap audit A11). After the scope freeze, new ideas join this queue
unless they pass the 1.1 test and Blue says so; from 2026-12-01, unless they are vital to security
(Blue, 2026-11-21).

**Business skills from Anthropic's Small Business plugin, per project** (Blue, 2026-12-17: "we need
to add the small business skills back. that helps the most with ensuring we get the right
outcomes"; "can we please at least store the knowledge of it into a file somewhere so it isnt lost
forever when we start to build 1.2. i will need it then."). A 1.2 item. How it is built is the
builder's reading, for Blue to confirm: business panes get the skills Blue picks from the plugin,
each with only the connectors its project needs, on top of connected apps
(1.1 rows S96 and S99, PR #699). The record of all 44
skills and 35 connectors, pinned to the plugin's source commit, with Blue's picks once he gives
them: docs/research/SMALL-BUSINESS-SKILLS.md (PR #708).

Held (Blue's choice, 2026-10-23; docs/DECISIONS.md): appointment prep and a morning lead brief, for
the HighLevel pipeline. Not scheduled; a later plan change adds them when Blue says go.

**From PR #500's follow-ups** (2026-12-18, D-161; 🤖 Claude decided, proposed, pending Blue on PR
#713, who moves either into 1.1 there): Allow once on the brain tab's permission card, through
Claude Code's `PermissionRequest` hook, which hands Mako the request (the tool and its input; whether
that input can be cut short is not verified, so check Claude Code's docs before building) instead of reading it from terminal output, showing the complete request on the card and
making each approval good for one use only (issue #320, which records this route); and a shark that
stays still while idle (it already honours reduced motion and Pause; its off switch moved into 1.1
as S18's stage view picker, 2026-12-24). S81 (PR #500, merged 2026-12-18) kept Deny only, as its row allowed, so Allow once is no
longer in an open 1.1 row.

Dropped and signed off by Blue on 2026-11-16 (docs/DECISIONS.md): claude-mem (telemetry on by
default, reads Claude credentials, overlaps built-in memory and Obsidian) and the other memory tools
not chosen. Dropped, with reasons in docs/DECISIONS.md once Blue confirms: Jev (paid classifier,
nothing to solve) · Nimbalyst (not researched for the Composer; Blue dropped it on 2026-11-18) · Quick Check (replaced by PR review and CI) · in-app diff viewer and PR watcher (GitHub
does both) · Vibe Kanban (removed in 1.0).

## Change log

- 2026-10-17: plan created (PR #27).
- 2026-10-17: S04 start time set to 8:01 AM local, with the prerequisite check (Blue).
- 2026-10-18: step 8 (Max 5x) dropped from the runner's gate; it builds on Pro, one session at a time, until Blue upgrades on 2026-10-21 (Blue).
- 2026-10-19: S06 gains the local-agent account move (PR #44; approved: Blue merged it on 2026-10-19).
- 2026-10-19: S01 marked DONE (#44). Evidence: agent PR #39 stayed blocked until Blue approved it (checklist 7f); the merge audit passed on the #41 merge (`8846eed`, checklist 12). Moving local agents to the agent account was not in S01's done-when, so it is added to S06 (plan change, approved with PR #44's merge on 2026-10-19).
- 2026-10-19: the S06 local-agent account move and checklist step 14 approved: Blue merged PR #44 (`80a8dac`, 13:58 UTC).
- 2026-10-20: the Max 5x upgrade moves from Wednesday 2026-10-21 to Wednesday 2026-10-28, so Blue can use his remaining Pro resets; the runner stays at one session at a time on Pro until then, and "Parallel work" now says so (Blue; docs/DECISIONS.md 2026-10-20).
- 2026-10-20 (PR #48; approved: Blue merged it on 2026-10-20): new status `HOLD (Blue)`; S14 and S17 to S20 (the UI sessions) set to `HOLD (Blue)` until Blue says go; S14's brief adds a main dashboard plus task-specific layouts; S16 widened from "Dodaios trial" into "Composer research (includes the Dodaios trial)", with "S16 details" below the table; S25's Needs change from S20 (now held) to "runs in the last week of month one, from 2026-11-14 (not before that date)", wording and date from the 2026-10-20 brief for this change; Blue's inputs gain "say go on the UI" and the S16 Composer verdict; "Month two and later" gains Composer build sessions and workflow automations, both after S16. S21 (logo) stays READY. S03's board and sync must show held rows as held, not Ready (S03's board gains a Hold column). Blue's words are in docs/DECISIONS.md, 2026-10-20.
- 2026-10-19 (PR #47; approved: Blue merged it on 2026-10-21): S04 rewritten from "Daily runner and digest" into "All-day runner and digest", after Blue asked for a runner that works all day while he reviews and merges once in the evening (docs/DECISIONS.md, 2026-10-19). S04's Needs change from "S01, S03" to "S01": the runner reads this table and open PRs and issues on GitHub, not S03's board, which only mirrors them, so the runner takes S04 right after S03 (S02 is done). S03's row now says its sync issues are titled `Sxx: <title>` and that the sync matches only that prefix on issues it created itself, so Blue's S28 package issue is never touched. "How this plan runs" now describes the all-day runner and the evening sitting. New session S26 "Codex builder lane" (needs S04 and checklist step 16, Blue's Codex re-link). Because the runner works in table order, S26 comes ahead of S05 to S25 once S04 is merged and step 16 is ticked; that is intended, so Codex starts building early and in parallel. The parallel cap on Max 5x goes from "at most 2" to 2, then 3 after a week of usage shows room. AGENTS.md: once S04 is merged and applied, session PRs change only their own row here (unless labelled `plan-change`), add only the checklist steps and decisions they need, and stop editing STATUS.md, to reduce conflicts between parallel PRs; after step 16, Codex's automatic reviews are answered like any review; on merge, a checklist-numbering rule, a rule against writing Codex's handle in GitHub text, and a step 3 rule that a Claude session (or the next runner fire) reviews Codex's PRs.
- 2026-10-19 (PR #47, Blue's additions; approved: Blue merged it on 2026-10-21): every session-end message and phone notification starts with "READY TO MERGE" or "NOT READY: <reason>" (AGENTS.md "How work flows" step 5, S04 item 7). Pause button and usage alert instead of an automatic stop: S04 item 9 documents the stop button, researches whether a cloud session can read plan usage for a 90% notice, and never starts a session late in a usage window; S11 gains a 90% warning and Pause and Resume buttons. New S27 "Composer" (a must-have early in 1.1, listed after S18, NEEDS BLUE for Blue's research) and S28 "Agent profile refresh" (after S26, needs S01 and Blue's agent-roles package; once his package arrives the runner takes it ahead of S05 to S25, which is intended, because it applies material Blue has just handed over). The month now has 28 sessions.
- 2026-10-20 (PR #47, after merging PR #48; approved: Blue merged it on 2026-10-21): S27 "Composer" is DROPPED, because PR #48 (merged) folded the Composer into S16 "Composer research", with build sessions in a later plan change after Blue's S16 verdict, following his newer words to push the UI and Composer back; this month has 27 active sessions. S04's parallel cap follows the upgrade's new date, 2026-10-28. Checklist step 16 (the Codex re-link) is ticked: Blue did it on 2026-10-20.
- 2026-10-20: S06 gains the token-storage, scope and `ABlueAI`-login-removal items that step 14's classic `public_repo` token needs (PR #46; approved: Blue merged it on 2026-10-21).
- 2026-10-21: the S06 token items and checklist step 14's classic `public_repo` token approved: Blue merged PR #46 (`97af4ea`, 05:18 UTC).
- 2026-10-21: S05 marked IN PROGRESS (#49; Codex built it on 2026-10-20). Independent Claude Opus review, Windows CI and the real-pane toast check remain pending; scope and dependencies are unchanged.
- 2026-10-21: S03 marked IN PROGRESS (#54).
- 2026-10-21 (PR #54; approved: Blue merged it on 2026-10-21): S28's row gains the word "Sensitive.", as S06, S10, S24 and S26 have, so S03's plan sync labels it sensitive (it matches the capitalised word). Wording only: S28's scope, needs and status are unchanged. S03's own row gains "Sensitive (a new `.github/` workflow)." for the same reason.
- 2026-10-21 (PR #52; approved: Blue merged it on 2026-10-21): the UI sessions get one builder. S14: Claude Opus writes the design brief from Blue's examples and dashboard list (words and structure, not code). S17 to S20: Codex builds all of it, started by Blue, who iterates with Codex and ChatGPT directly; the runner and Claude sessions never build those rows. Every UI PR: Claude Opus reviews for bugs, security and the plan, not taste; Blue judges the look. S17's Needs gain S26, so Codex's PR attribution, claims and fix path are settled before the UI build starts. The rows stay `HOLD (Blue)`. S16 gains the Composer model-choice requirement (picks the model itself, prefers Opus 5.5, asks only before Opus 5.5 at max effort). Blue's words are in docs/DECISIONS.md, 2026-10-21.
- 2026-10-23 (PR #119; approved: Blue merged it on 2026-10-24): GoHighLevel lead pipeline for Florida marinas. New S29 "Florida marina list" (official Google Places API only, output only in the private repo `ABlueAI/mako-business`; needs S22 merged and checklist step 33, a new paid Google Cloud billing account with a Places API key and a budget alert, Blue's spending decision to confirm) and new S30 "Personalized outreach openers" (email only, CAN-SPAM, Claude never sends; Blue approves batches of about 20 in HighLevel; needs S29 and checklist step 36, the Places key deleted first). Both are business rows, kept `HOLD (Blue)` so the runner never starts them; Blue starts them himself in a business cloud environment (S29 with the Places key, S30 after the key is deleted), and the claim PR sets the row to IN PROGRESS. S24 is reshaped: its one read-only workflow is the reply/lead watcher, a separate claude.ai scheduled task (7:30 AM to 7:30 PM Eastern hourly plus 8:00 PM) that notifies Blue only when there is something new, with checklist step 34 (connector scope screenshot) before it goes live; it is an approved CRM credential for that one scheduled task, an exception to the spirit of AGENTS.md's "fenced agent roles never get CRM credentials by default" (AGENTS.md itself is unchanged). Appointment prep and a morning lead brief are held. S22 (PR #116) is unchanged. The month now has 30 sessions, 29 active. Blue's words are in docs/DECISIONS.md, 2026-10-23.
- 2026-11-03 (PR #147; approved: Blue merged it on 2026-11-04): new sessions S31 "PC-check fixes", S32 "1.1 gap audit", S33 "Plan sync guard" and S34 "PR reviewer research (checklist step 22)", all `READY`, so the runner has work while the UI sessions wait on Blue (Blue, 2026-11-03; docs/DECISIONS.md). Details in "S31 to S34 details". No existing row changes; the "Parallel work" line follows Blue's step 8 decision (Max when the UI work runs usage up).
- 2026-11-04: the plan changes Blue has merged lose their "proposed, pending Blue" wording in the notes at the top, the detail headings and this change log, with merge dates read from GitHub (PRs #44, #46, #47, #48, #52, #54, #119 and #147; approval entries in docs/DECISIONS.md, 2026-11-04; gap audit A3). Row S23's text follows Blue's 2026-10-28 paperwork answers (hour blocks dropped, PRs #122 and #135; A9). S04 item 3's parallel cap follows checklist step 8, not the old 2026-10-28 date. No row's scope, needs or status changes.
- 2026-11-16 (PR #173; approved: Blue merged it on 2026-11-17): the Mako 1.1 decision sheet, signed by Blue on 2026-11-16 (docs/DECISIONS.md, 2026-11-16). This file becomes the plan for all of 1.1 (59 sessions, 58 active; S35 is proposed in PR #170 and not counted). New section "Mako 1.1 scope": the test for what is in 1.1, the scope freeze, when 1.1 is done, the soft date, and what he decided for the tabs, the Composer, approvals (A2), usage, models, the look and running. Existing rows: S14 becomes the brief from prototype A and the sheet, with UI UX Pro Max's core skill folder pinned at `4f2dbb6`; S17 is DONE (Shark A; #173 is this PR, which records it); S18, S19 and S20 become the brain tab, the control room, and the aquarium tab with the old layout's removal, built by Claude and reviewed by Codex, with his done-when and test plan (S18 also needs S43), still `HOLD (Blue)`; S26 stays open as `NEEDS BLUE (Codex check-in 2026-11-30)`, with the lane open to about 2026-11-30; S28 gains the harness-engineering nuggets. New rows S36 to S59: Electron 42.11.16, the account guard's PowerShell gap, a full security check, ECC PRs 1 to 3 (S39 to S41), the rulebook update, the spec-miner and GateGuard trials, ECC skill mining, session hygiene, Symvibe's three pieces, tree, history and memory, the Composer (pre-build studies, prototype day, v1 build with scope pending Blue's sign-off), HyperFrames, AgentPlayback, Claude video analysis in Video Scout, Firefox presets, Codex's 9 audit bugs, the licence guardrail, fenced web-reading agents, and the 1.1 release. "Month two and later" gains the 1.2 queue; the Composer and workflow-automation lines there follow his decisions. "Blue's day" is one merge sitting of about 10 minutes, and the Max upgrade is pushed back (2026-11-15). Not changed here: AGENTS.md, `CLAUDE.md`, `.claude/`, docs/RUNNER.md and docs/CODEX-BUILDER-LANE.md; rule changes come in S39, S40 and S42. Then, the same day and at Blue's request in a comment on PR #173, his answers to the 14 items the sheet had left open: S19 gains a "pause all" button and phrase, the Ctrl K command palette, a cheat sheet and pop-out windows if cheap; S36, S52, S53 and S56 may be built by Codex until about 2026-11-30; S40 gets his definition of CRITICAL and waits only for S39; S49 adds a hands-on T3 Code trial on his VM; S54 is confirmed; new row S60 (role-file rewrite); the Composer scope gains Codex panes as targets (one build day or less) and subagents on by default with a cap of 3.
- 2026-11-17 (PR #195; approved: Blue merged it on 2026-11-17): Blue's answers to PR #173's five questions (docs/DECISIONS.md, 2026-11-17). New row S61 "1.1 schedule and its independent review" (`NEEDS BLUE (schedule)`), and S14's Needs gain S61, so no UI row starts before the schedule is adopted and reviewed; S25 DROPPED; S59 no longer waits on the business rows S24, S29 and S30; "Mako 1.1 scope" says the runner's `parallel_cap` is unchanged and the plan sync keeps opening session issues. The plan now has 60 sessions, 58 active. PR #173 is marked approved (merged 2026-11-17) in the note at the top, the "Mako 1.1 scope" heading and its change-log line.
- 2026-11-17 (PR #174, S39; proposed, pending Blue): S39's row says a cloud session builds it (Blue, 2026-11-16: "cloud"; on 2026-11-17 he confirmed the task he handed that session is the brief), not a Mako pane; its Needs drop "the brief from the agent-roles chat" and its status becomes `IN PROGRESS (#174)`. The PR also adds the four pre-ready reviewers' step to AGENTS.md "How work flows" step 3 and the depth check under "Deciding without asking" (docs/DECISIONS.md, 2026-11-17). No other row changes.
- 2026-11-18 (PR #204; proposed, pending Blue): Blue's answers to PR #195's two questions (docs/DECISIONS.md, 2026-11-18). S48 becomes "Vault memory" and needs only the H1 setup day (checklist step 54); new row S62 "Tree and merged-work history" keeps the old wait on S14 (`HOLD (Blue)`). The 1.2 queue gains Dependabot's routine version updates and the speech-stack upgrade; Nimbalyst is dropped; issue #164 stays the pick-up list; checklist step 65 has Blue turn on Dependabot alerts and security updates. The plan now has 61 sessions, 59 active.
- 2026-11-21 (PR #212; proposed, pending Blue): Blue's decisions of 2026-11-16 to 2026-11-21 (docs/DECISIONS.md, 2026-11-21). "Mako 1.1 scope": the scope freezes on 2026-12-01; a Codex pane next to the Claude panes is in 1.1 with the Composer provider-neutral, and Codex as a builder target is 1.2; the Composer scope answers, the V13 rule and the final shark design; the China-origin rule clarified; security findings stay private; a new "Codex, from 2026-11-21" paragraph (Plus kept through 1.1, 2 tasks at a time, smaller tasks and reviews, reviews posted by a Claude cloud session, Codex CLI pinned at 0.142.3). Rows: S38 gains the privacy rule; S42 gains the clarified China-origin rule, the freeze date, the Codex review posting rule, issue #205 and the `/agents` note; S48 takes PR #209's OSS record once Blue gives his verdict (checklist step 68); S49 gains the practice test; S50 gains 3 to 5 real tasks and its dates, and needs only S49's pre-prototype deliverables (the Composer role prompt, the 10 test tasks and the test sheet; Blue, 2026-11-22), not its later re-scouts; S51 gains the re-scout's agreed scope changes; S54 is built by Codex; S55 becomes Quick Links presets in the "Mako" Firefox profile, with the rule that agents never drive it; S59 follows the new S65. New rows S63 (UI-library sweep, Codex, before 2026-11-25), S64 (guidebook) and S65 (fuller security audit before the release). The 1.2 queue gains the Private pane, Codex as a builder target and racing lanes. docs/CODEX-BUILDER-LANE.md's Codex cap goes from 1 to 2. The plan now has 64 sessions, 62 active. Then, at Blue's request on 2026-11-22 (item 26): S18 is split into new row S66 "Shared navigation" (the three-tab layout behind a setting, the Ctrl K palette and the Settings page, which leave S19) and S18 "Brain tab"; S18, S19 and S20 each need only S66 (S66 takes S18's old needs, S14 and S43), so they can build in parallel; S20's removal of the old layout also waits for S18 and S19. The plan now has 65 sessions, 63 active. Then, also at Blue's request on 2026-11-22 (items 27 to 29, "Yes to 2, 3, 4"): S59 and "What is in 1.1" take the target date 2027-01-15, all of 1.1 within 60 days of 2026-11-17 and a pace checkpoint on 2026-12-20, replacing "about 2026-12-13 to 2027-01-13"; S50's Needs name S49's pre-prototype deliverables (the Composer role prompt, the 10 test tasks and the test sheet); S28 and S60 run from the lessons draft as it is if checklist step 58 isn't done. S14, S43 and the "Month two" note name S66 where it took S18's or S19's items.
- 2026-11-23 (PR #227; proposed, pending Blue): AGENTS.md gains "Hard rules (never broken)" and "Agent-account pacing" (24 pushes and 120 GitHub writes an hour per agent account), and `READY TO MERGE` needs Codex's pass as well as Claude's (docs/DECISIONS.md, 2026-11-23). No session row changes; S42's other rule changes stay in S42.
- 2026-11-23 (PR #225; proposed, pending Blue): the PR sweeper, a Claude routine firing on every push to `main` and hourly (docs/SWEEPER.md), clears merge conflicts and `waits-for-merge` waits, opens PRs for Codex branches that have none and runs their review run 1, and owns the `STATUS.md` status PR; no other PR edits `STATUS.md` (AGENTS.md "The shared brain"). Claude cloud sessions may push review fixes and `main` merges to Codex's docs-only record PRs. No session row changes (docs/DECISIONS.md, 2026-11-23).
- 2026-11-24 (PR #282; proposed, pending Blue): Blue's decisions D-084 to D-086 (docs/DECISIONS.md, 2026-11-24). Default go: a row whose only blocker was Blue's go is `READY`, and `HOLD (Blue)` now means the row needs his hands first ("Status values"); S46, S47 and S62 move from `HOLD (Blue)` to `READY` (they still wait for S14). S14, S66 and S18 to S20 are left to PR #253, which records his go on the UI; rows that need his hands (S29, S30, S38, S44, S48, S49, S50, S55, S64, S65), his input (S26, S28, S51, S60), another row (S40, S45, S59) or an open needs-blue PR are unchanged. New row S67 "Commander on H1" (`READY`, Blue sets it up on H1, checklist step 80); "Blue's day" names its evening merge list. The plan now counts 66 sessions, 64 active.
- 2026-11-24 (PR #241; proposed, pending Blue): S56 is no longer marked Sensitive. Its text said "a bug that is a security gap is Sensitive", and the plan sync tags any row whose Session cell has the word "Sensitive", so S56's issue #197 carried the `sensitive` label and the Codex builder lane (which takes only rows not marked Sensitive) would refuse it. The clause now says such a bug "stays outside that lane and with Claude", and notes that the cloud session that opened the 9 bug issues (#232 to #240, 2026-11-24) judged none to be a security gap; the sentence saying the list isn't in the repo yet now names the issues. The row's Needs and Status are unchanged (Blue, 2026-11-24: "Fix the Sensitive tag on S56 in the plan").
- 2026-11-24 (PR #253; proposed, pending Blue): Blue's go on the UI, in Mako main's chat (docs/DECISIONS.md, 2026-11-24; checklist step 18). S14 becomes `IN PROGRESS (#253)` with its brief, `docs/DESIGN-BRIEF-1.1.md`; S66, S18, S19 and S20 go from `HOLD (Blue)` to `READY`. The brief moves the pieces every tab shows into S66 (the per-tab colour set and shared components, the scope stripe and repo emblem rail with emblem image upload, the top bar's Pause all button and banner, quiet-hours switch and banner and usage chip, the shared In-focus card, and one shortcut list with Ctrl K and Ctrl Space); S18 and S19 fill them in, and S19 keeps what Pause all does to the panes. The S66, S18 and S19 rows and "How this plan runs" say so. S46, S47 and S62 stay `HOLD (Blue)` (not part of this go). Merging PR #253 approves it.
- 2026-11-25 (PR #293; proposed, pending Blue): wording only, after Blue let Codex build sensitive work too (docs/DECISIONS.md 2026-11-25, PR #291). S26's row no longer limits the builder lane to non-sensitive early tasks and points to a new "Codex, from 2026-11-25" paragraph below the table (Codex may also build sensitive work; Claude still builds the UI rows S66 and S18 to S20 and the Composer's dispatch tools; a Codex PR in a sensitive area also gets `security-reviewer` on review run 1; the comment hand-off in docs/CODEX-BUILDER-LANE.md item 3 is not widened, so Blue starts Codex on sensitive work himself). The 2026-11-16 "Codex" paragraph's "non-sensitive" and "stays with Claude" limits now end on 2026-11-25. S56's row says a bug that is a security gap may go to Codex too, started by Blue, with `security-reviewer`; S56 stays unmarked as sensitive. No row's Status or Needs changes.
- 2026-11-26 (PR #294; proposed, pending Blue): Blue's open-source verdicts of 2026-11-25 and checklist step 82 (docs/DECISIONS.md, 2026-11-25). New rows S68 (re-pin SkillSpector 2.13.7 and Obsidian Skills 1.2.3, `READY`), S69 (Trail of Bits patterns in security-reviewer, `READY`), S70 (one claude-security trial scan, `HOLD (Blue)` because Blue starts it, checklist step 85), S71 (one elephant-goldfish trial on the Composer spec, `NEEDS BLUE (Composer spec)` until the spec is in the repo) and S72 (an e2e smoke test on Windows runners, `READY`), with their depth checks and S70's setup checklist in "S68 to S72 details". The 1.2 queue gains ECC's `click-path-audit`, three PATTERN-MINE picks and `skill-comply`, and a PowerShell and Electron reviewer agent. The plan now counts 71 sessions, 69 active. No existing row changes.
- 2026-11-26 (PR #301; proposed, pending Blue): Blue's D-090 (docs/DECISIONS.md, 2026-11-25). Agents decide procedural PR asks (the review-loop stop after the last run, "One small last fix", "may one more push go in", OSS verdicts and taste calls with a recommendation, Codex-pass gaps, the stop after 3 failed CI rounds) and record each as a 🤖 decision; Blue keeps merging, approving reviews, credentials, spending and new accounts, deletes git can't undo, steps on his PCs, the hard rules' stop-and-ask and CRITICAL findings (AGENTS.md "Deciding without asking", "The review loop"; docs/RUNNER.md; docs/SWEEPER.md; docs/CODEX-BUILDER-LANE.md item 6). No row changes; the PR sweeper settles the open needs-blue questions D-090 moves to agents at its first fire after the merge.
- 2026-12-06 (PR #424; proposed, pending Blue): Blue signed the Composer v1 scope (docs/DECISIONS.md, 2026-12-06, D-104). New docs/COMPOSER-V1.md is the spec. S51 is split into S75 to S86 (contracts and stand-in server; event log, adapter and restart recovery; dispatch server and checks; worker receipts, "ask" and status; the safe phrase; the Composer pane; brain-tab conversation and plan card; "What Mako knows" and Topics; Codex review lane; briefs; the "good v1" harness; acceptance), S75 to S85 Claude's and sensitive and S86 Blue's acceptance, numbered plainly because the plan sync takes only two-digit IDs, with "S51 details" below the table. 🔴 S50's prototype day is dropped as a gate and folded into S86 (reopens Blue's 2026-11-16 decision). S49 no longer gates the Composer. S71 is `READY` now that the spec is on `main`. S64 needs S86 instead of S50. The 1.2 queue gains the spec's "Not in v1" items, apart from the two it marks No. S80 is `NEEDS BLUE` for the role prompt and test set. Review run 1 added the failure paths and guards in "S51 details" and app/composer-plan.test.js. The plan now counts 83 sessions, 79 active. This line sits above the 2026-12-02 one so that it merges alongside PR #419's change-log line.
- 2026-12-02 (PR #391; Blue: "Yes, mark done", 2026-12-02): rows that waited only on a PC check Blue cut on 2026-12-01 (D-095; docs/DECISIONS.md, 2026-12-02) are `DONE` with their merged PR: S07 (#123), S08 (#124), S09 (#131), S10 (#125), S11 (#126), S12 (#86), S15 (#130), S21 (#133), S36 (#202), S46 (#286), S54 (#230) and S66 (#283). Each "Done when" says the PC check was cut, not tested, and fixed if it shows up in use; the ones that named Blue's PC no longer ask for it. S31 stays `IN PROGRESS (#152)`: it still waits on Blue's re-runs of steps 23 and 24, which weren't cut; its "Done when" and "Blue's inputs this month" no longer ask for step 40's re-run, which was.
- 2026-12-03 (PR #402; proposed, pending Blue): new row S73 "Agent-list redesign" (`IN PROGRESS (#402)`), added to 1.1 after the scope freeze on Blue's word: asked "Go ahead with the agent-list redesign in 1.1 and phone access in 1.2?", he answered "yes" (docs/DECISIONS.md, 2026-12-03). The control room's agent list is grouped by status with at most 8 live rows showing, collapsed groups for automatic runs, other apps' worktrees and finished work, a Claude or Codex badge where the CLI is known, optional names, and new agent worktrees stored in one user-level folder outside the workspace. Phone access joins the 1.2 queue. No other row changes; the plan has 72 sessions, 70 active. Later the same day, rail favourites and sorting join S73 (Blue, 2026-12-03, D-100: "yes, inside S73 (the agent-list redesign in #402"; recorded by PR #412); PR #402 doesn't build them, so S73 stays `IN PROGRESS` after it merges.
- 2026-12-05 (PR #419; Blue: "Add it in 1.1", 2026-12-05): X (Twitter) video posts join Video Scout in 1.1 after the 2026-12-01 scope freeze (D-102; docs/DECISIONS.md, 2026-12-05). "Mako 1.1 scope" gains the line "Added after the freeze, on Blue's word". No row changes: the work is in PR #419.
- 2026-12-06 (PR #423; proposed, pending Blue): new row S74 "Automated testing in 1.1" (`IN PROGRESS (#423)`), added after the scope freeze on Blue's word ("we need that in 1.1 ... Manual testing is just not an option at this point.", 2026-12-06; docs/DECISIONS.md, D-103): (a) the E2E job covers the cut PC checks as far as a runner can (issue #388), built in PR #423; (b) a sandboxed test lane on a disposable Windows machine, designed in "S74 details" and built next. The plan now counts 72 sessions, 70 active (S73, in PR #402, isn't merged).
- 2026-12-11 (weekend row R5; proposed, pending Blue): the Composer is aligned with the scheduled workers before S80 wires it (docs/COMPOSER-V1.md "V14"; the weekend priority, D-128, is recorded by PR #671): a wake notice from checked receipt fields and `wait` returning when Blue speaks, a slim worker role reading the brief and the pack, routine PR steps (merge-order check, marking ready, PR comments) done by the app with review subagents outside the 3-agent cap, one READY TO MERGE list computed by the app, dependent lanes started by the app, and metrics. S80's row and its tests say so. Spec only, no code.
- 2026-12-06 (PR #439; proposed, pending Blue): Blue's later decisions of 2026-12-06 (docs/DECISIONS.md, D-105 to D-113). New rows: S87 (attack run) and S88 (CI scanner), the OSS stocktake's rows it had numbered S73 and S74, `NEEDS BLUE` until its row text is handed over; S89 (brain structure: one sorting pass by topic over about 3 months of notes) and S90 (brain memory engine: basic-memory's MCP server as its own process, local search by meaning on a US-made model), placed right after S48 because the brain is first over everything; S91 (the claim check: V4c, Codex cross-checks every claim that reaches Blue, a weekly sample of 20), in lane A after S83; S92 to S94 (CaMeL-style tags, LLM Guard, Spotlighting), lane A after S91, waiting on the OSS scout PR. Changed rows: S26's Codex lane and check-in run to 2026-12-31; S28 takes in S60 and is built from Blue's "Lessons learned (draft)" note, which a local session supplies (`HOLD (Blue)`, so the runner skips it); S60 is `DROPPED (folded into S28 by PR #439)`; S44 notes Blue's yes; S49 drops its VM trial, covered by S86; S55 is Blue's top priority; S86 is one working day of 8 to 10 hours after the Brain day (checklist step 104). "Mako 1.1 scope" lists the two scope-freeze exceptions; the 1.2 queue no longer says V4c and the cross-family check are No. New section "S87 to S94 details" holds the order, the OSS scout and the depth checks.
- 2026-12-08 (PR #492; proposed, pending Blue): build ahead (D-115; docs/DECISIONS.md, 2026-12-08). "How this plan runs" and S04 item 5 say a session whose only unmet Need is one open PR may be built ahead on it, as AGENTS.md "How work flows" step 2 says; no row changes.
- 2026-12-09 (PR #541; proposed, pending Blue): build modes with a guaranteed end (D-117; docs/DECISIONS.md, 2026-12-08). New row S95 "Build mode switch" (`READY`, Needs S77, S78 and S94, last in lane A): per-repository modes off, steady and full tilt with their lanes, new work, build-ahead depth, bundling, sweeper schedule and usage target; off and full tilt need an end date and drop to steady at it. New record docs/decisions/OSS-build-mode.md (Claude Squad, PATTERN-MINE). Proposed for 1.1: the freeze's default is the 1.2 queue, so merging is Blue's word that it is in 1.1. The plan now counts 93 sessions, 88 active.
- 2026-12-10 (PR #646; proposed, pending Blue): S83 (the Codex review lane) was built ahead of S80 (the Composer pane), its only unmet Need, which waits for Blue to start it; S83 changes only `app/composer/` files and docs that S80 doesn't write (docs/DECISIONS.md, 2026-12-10). S83's Needs still name S80, so no runner or commander starts a lane A row out of order by itself. S80's row lists the wiring S83 needs from it, as S78's and S79's did. S83 is `IN PROGRESS (#646)`.
- 2026-12-11 (PR #671; proposed, pending Blue): the weekend's top priority (D-128 to D-137; docs/DECISIONS.md, 2026-12-11). The 1.1 build pauses for the weekend ("Weekend pause" under "How this plan runs"); new section "Weekend priority (R1 to R7)" with rows R1 to R7 and the scoped audit A1 (2026-12-16 to 2026-12-19), outside the session table; S04's hourly build role is replaced by the scheduled workers, its evening digest kept; S67 is `DROPPED` (replaced by the scheduled workers), so the title counts 87 active; full tilt ends 2026-12-12 at 23:59 Eastern, so "S95 details" runs steady by hand from 2026-12-13, not 2026-12-17.
- 2026-12-18 (PR #713; proposed, pending Blue): a new security row and PR #500's follow-ups (D-161; docs/DECISIONS.md, 2026-12-18; Blue: "Yes, start it"). New row S97, "Worker words held back from the Composer" (`READY`, Needs S92), in lane A between S92 and S93, with "S97 details"; S93 needs S97 instead of S92; S80 and S86 need S97. S80 also connects or deletes the plan card (showing the plan's assumptions) and shows a failed task as "Failed". The 1.2 queue gains Allow once through Claude Code's `PermissionRequest` hook (issue #320) and a still shark with an off switch. "Mako 1.1 scope" lists S97 under "Added after the freeze". The plan now counts 94 sessions, 88 active. This line sits above the 2026-12-17 ones so that it merges alongside PR #708's change-log line.
- 2026-12-17, reworked 2026-12-22 (PR #699; proposed, pending Blue): connected apps join 1.1 (D-152, D-172; docs/DECISIONS.md, 2026-12-22; Blue, relayed by his main chat: "we are moving the connectors into 1.1 now"). 🔴 New row S96 "Apps off everywhere, and the apps pane" (`READY`, Needs S99, issue #697) and new row S99 "App choice, tool list and guard" (Needs none; `IN PROGRESS (#748)`), both sensitive, High, added after the freeze ("Added after the freeze"). The per-project choice of apps leaves the 1.2 queue; the rest of connected apps stays there. New record docs/decisions/OSS-connector-profiles.md. The plan now counts 97 sessions, 91 active. This line sits above PR #692's so that it merges alongside PR #695's change-log line.
- 2026-12-17 (PR #692; proposed, pending Blue): S93 (LLM Guard) gets a note that LLM Guard was archived on 2026-07-09, as the OSS record already says, so its builder re-runs the OSS-first check from that record before building and says what it means for draft PR #652 (D-144; docs/DECISIONS.md, 2026-12-17). No other row changes.
- 2026-12-17 (PR #695; proposed, pending Blue): the 1.1 build pause ends (D-150; docs/DECISIONS.md, 2026-12-17; Blue: "End the pause now: yes."). "Weekend pause" under "How this plan runs" says it has ended, that builders may take `READY` rows and issues again, that R4 (#674), R6 (#676) and R7 finish alongside the build, who builds (unchanged) and the build order (🤖 Claude decided: open 1.1 drafts that can move go first, blocked drafts and the R rows' PRs don't hold new rows, each row's Needs and lane A's one-at-a-time order kept); "Weekend priority (R1 to R7)" and "Rule files still to follow" no longer rely on the pause, and the 2026-12-11 note becomes an earlier change. No row changes.
- 2026-12-17 (PR #705; proposed, pending Blue): R7 (files that trim themselves) keeps every docs/DECISIONS.md entry of the last 14 days in the working file, and its size test doesn't count the brief's word-for-word section of those decisions (D-154; docs/DECISIONS.md, 2026-12-17; Blue: "Start the rule fix"). No other row changes.
- 2026-12-17 (PR #709; proposed, pending Blue): R6 (rule guards, PR #676) is parked, `HOLD (Blue)`, until Blue says so, and R7 waits with it through its Needs (D-158; docs/DECISIONS.md, 2026-12-17; Blue: "Yes, all three"). This replaces D-150's R6 finishing alongside the build. No other row changes.
- 2026-12-17 (PR #709; proposed, pending Blue): R7's size trigger becomes one ceiling on the whole first read, 80K tokens, in place of each file's size plus 20%: at 80K the brief warns and Blue is told, and the trim brings the first read back to about 40K to 50K. Its "about 8K tokens" target for AGENTS.md is dropped (D-160; docs/DECISIONS.md, 2026-12-17; Blue: "80k should be the current limit and i should be notified when we reach it.").
- 2026-12-17 (PR #708; proposed, pending Blue): the 1.2 queue ("Month two and later") gets the item "Business skills from Anthropic's Small Business plugin, per project", on Blue's word (2026-12-17), pointing to the new record docs/research/SMALL-BUSINESS-SKILLS.md. No row or count changes.
- 2026-12-25 (PR #944; proposed, pending Blue): the control room cleaned up, look A (D-184; docs/DECISIONS.md, 2026-12-25; Blue, 2026-12-25, main chat, relayed: "My answers to your questions is option A"). 🔴 New row S100, "The control room cleaned up, look A", `READY`, Needs S19 and S66, High, windows, added after the freeze on Mako main's reading that it joins 1.1. It is built in nine parts, (a) to (i), one PR each. Its ID needed PR #934 (row IDs past S99), merged 2026-12-26. The plan now counts 99 sessions, 93 active.
- 2026-12-22 (PR #732; proposed, pending Blue): an audit of worker F's rows against their "Done when" on `main` 503c174 (D-167; docs/DECISIONS.md, 2026-12-22; Blue, on PR #674: "Treat a plan row marked IN PROGRESS whose PR has merged or closed, with no open PR, as ready for its unfinished Done-when parts: build them in a new PR, or mark the row DONE with evidence."). S76 (#455), S78 (#499), S79 (#512), S85 (#460) and S92 (#651) move to `DONE`, with the evidence in the PR's table; docs/COMPOSER-THREAT-MODEL.md's T17 and T19 now name their tests, as a `DONE` row's items must. S77, S81, S82 and S97 stay `IN PROGRESS`: their unbuilt parts are listed in the PR. No other row changes.
- 2026-12-22 (this PR; proposed, pending Blue): the aquarium leaves 1.1 (D-163; docs/DECISIONS.md, 2026-12-22; Blue, 2026-12-21: "for now, I don't see any reason we need to have it"). Row S20 becomes "Removing the old layout", waiting for S18, S19 and Blue's 2 working days on the new layout, status `NEEDS BLUE`; the aquarium goes to the 1.2 queue as "aquarium, with a purpose of its own"; its merged code stays until Blue decides on the follow-up issue. S80 does not wait: Blue approved its role notes and test tasks on 2026-12-07 (D-124), it has started (PR #733) and waits for nothing from him, and Fable is not used this week (D-164; Blue, 2026-12-22, on this PR: "The Composer does not wait"); S93, S94 and S95 continue. The 1.2 queue gains the question whether the Composer takes over the main chat's role (D-165). New row S98, "Star map on the shark" (D-166; Blue, 2026-12-22, on this PR; stars tinted in their project's colour, red, amber and green only for tasks), `READY`, needs S18, S80 and S82, sensitive; from Blue's 2026-12-23 comment, a star shows its file read-only or opens its folder and never runs a file, `node_modules` is skipped, the stars per project are capped, and D-166 replaces "the shark never shows a task's state" and "no memory nodes". The plan now counts 98 sessions, 92 active (S73 counted since PR #402 merged; S99 since PR #699 merged).
- 2026-12-24 (this PR; proposed, pending Blue): S98, the star map, is one nebula inside the shark, in the look Blue picked (D-181; docs/DECISIONS.md, 2026-12-24; Blue, 2026-12-24, relayed: "that should be the nebula colors within the shark", then "Yes! thats it!", then "A Rich"). One nebula replaces D-166's separate project clouds and its 8 to 16 regions; the brightest stars are Blue's main repos at the places in the shark he assigns, with their agents and subfolders around them; zooming in or clicking the shark's body opens the full nebula. The look is the approved page in "A Rich" (three.js, an ESO photo of Orion with its credit, star glow ported from one MIT project); Galaxy Nodes and 3d-force-graph are out. A project is dropped by right-click or the three dots on its list, never a standing button. Part 1 (the approved code in new files, the reader and the read-only viewer) needs no other row; part 2 wires it into the brain tab after S80's three PRs and S82. S98's finish line holds every review, moves the approved code unchanged, and ends only when Blue says the built map matches the approved one beside it. No row is added and the session counts don't change.
- 2026-12-29 (PR #1192; proposed, pending Blue): row S98's test that a click on the shark's body no longer opens "What Mako knows" moves from its part 1 tests to its part 2 tests, because part 2 is what moves the click (issue #948; docs/DECISIONS.md, 2026-12-29). No scope, needs, status or count changes.
- 2026-12-22 (PR #735, Worker D's plan-row audit, D-168; proposed, pending Blue): on Blue's word on #674 (2026-12-22: "Treat a plan row marked IN PROGRESS whose PR has merged or closed, with no open PR, as ready for its unfinished Done-when parts: build them in a new PR, or mark the row DONE with evidence"), S14 and S40 are `DONE`; S34 is `DONE` once #736 recorded Blue's verdict (merged 2026-12-22); S04 stays `IN PROGRESS`. S03, S05, S06, S13 and S31 are `DONE` too: Blue did their checklist steps weeks ago, and Mako main relayed the results on 2026-12-23 from his words and a check on his PC (step 23 passed 2026-11-08, step 31 by 2026-11-03, Blue's part of step 25 on 2026-11-02 with the board's sync verified by worker D on 2026-12-23, step 35's token and identity checks on 2026-10-29, its other parts closed under D-095; step 24 is optional and holds nothing). The evidence is in PR #735's table.
- 2026-12-22 (PR #738; proposed, pending Blue): worker E's audit of its rows (Blue, 2026-12-22, on #674: "build them in a new PR, or mark the row DONE with evidence"). S69 becomes `DONE (#302)` with checks A to D; its "Done when" notes that check E (fp-check) was removed by #586 after it lost its measured test (issue #552). S62 and S18 keep their status on `main` (corrected 2026-12-23): when the audit ran, no app file loaded `app/merge-history.js` and the brain tab said the brief and the merged-PR history were to come; #769 (merged 2026-12-23) has since wired both, and a later audit judges the two rows. S98's Needs now name all three S80 PRs (#733 is part 1 of 3), and its region count allows empty regions. S20, S47 and S74 stay as they are; the PR lists what each still needs. No other row changes.
- 2026-12-23 (this PR; proposed, pending Blue): the phrases "pause all" and "resume all" get a home (issue #768; docs/DECISIONS.md, 2026-12-23). Blue's decision sheet of 2026-11-16 put "a 'pause all' button in the control room in 1.1, with a matching phrase" in 1.1, and docs/COMPOSER-V1.md "V10" specifies it, but S19 (`DONE`, #741) shipped the button only and no row named the phrase. Row S81 (the brain tab's conversation, `IN PROGRESS`) now carries it, in its talk-or-type box, with a "Done when" part. Blue chose this home on 2026-12-29 ("Q76 - 1"): Mako itself acts, with the Composer on or off, so PR #1012 closes unmerged. No other row, status or count changes.
- 2026-12-24 (PR #837; proposed, pending Blue): the stage view picker joins 1.1 inside S18, the brain tab (Blue, 2026-12-23: "yes to Q38, Q39, Q40"). S18's row names it; "Mako 1.1 scope" lists it under "Added after the freeze"; the 1.2-queue still shark keeps no off switch of its own. No row is added and the session counts don't change.
- 2026-12-26 (PR #1040; proposed, pending Blue): records Blue's answer on #544 (2026-12-26: "#170: after the 1.1 release, as a fresh PR. Record that in the plan."). The 1.2 queue ("Month two and later") gains S35, the agent panes' own GitHub identity from closed PR #170, as a fresh PR after the 1.1 release; the scope section's note that the account fix follows PR #170 now says it no longer waits for #170 (checklist step 35 ticked 2026-12-23, step 49 at its proof check) and that S35 comes back after the release. No row, status or count changes (S35 was never a row on `main`).
