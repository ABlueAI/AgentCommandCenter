# Mako status

## Now

Written by the PR sweeper's Job D (docs/SWEEPER.md) on every status PR, at most 3K tokens; the
history below stays the record. The Log below is the coverage record Job D reads, not this section.

- **Merged since the last status (verified: GitHub's REST API, read 2026-12-29 about 16:20 UTC,
  PR sweeper):** 8 more PRs, merged 2026-12-29 by ABlueAI, between 15:33 and 15:34 UTC: #999 (S80
  part 2c (d), the workers' ask listener, off by default), #1031 (Resume keeps "Hard task"), #1064
  (three follow-ups) and #902 (S99, Google Calendar read only); between 16:10 and 16:11 UTC: #982
  (the second review survives a `main` merge that only resolves a conflict; S62), #986 (Page Reader
  report and Video Scout leftovers), #842 (plan change: S98 starts with a trial part, D-181) and
  #978 (Resume waits for Claude status). All but #842 are sensitive. The 9 PRs of 2026-12-28 and
  #1086's entries are below in the Log. No plan row is marked DONE: this fire checked no row's
  "Done when" (not verified).
- **Open PRs (verified: REST, this fire):** 155 open, 78 of them marked ready (READY TO MERGE not
  re-checked this fire), 40 with `waits-for-merge`, 23 with `builds-ahead`, 8 with `needs-blue`.
- **Moved by this fire (verified: its pushes and edits):** `main` 010f72a merged into #1035, #901,
  #545 and #1057, each of whose blockers merged today. #1035 and #1057 no longer wait (labels
  removed; #1057's code merge passed a security-reviewer check); #901 now waits for ready #1012
  and #545 for ready #1161. Each needs CI on its new head, then its builder's remaining steps.
- **Left for the next fire (verified: `git merge-tree` on every open head, this fire):** waits
  over but conflicting with `main` in code: #989 (the pane-start pin) and #981 (`app/main.js`,
  `app/session-memory.js`), both PTY or start-up code; #1047, #1024 and #1014
  (`app/renderer/brain-stage.js`); #1030 (rule files, its builder's). #1071's wait on #902 is over
  and it is clean, but it was pushed minutes before this fire, so it was left to its builder.
  Other drafts conflicting with `main`: #1118, #1097, #1096, #1094, #1093, #1080, #1070, #1025,
  #987, #984, #971, #944, #917, #826, #804, #757, #676 and #134. No ready PR conflicts with `main`.
  Job E took no PR this fire (the 8-PR limit and the pacing budget).
- **Asks for Blue (not re-read this fire):** `needs-blue` is on #1182, #1180, #1042, #979, #838,
  #826, #676 (R6, parked, D-158) and #134 (S24); #1012 and #804 both fix #768 (worker F recommends
  keeping #1012; Blue picks).
- **Build mode:** full tilt for the scheduled workers until 2026-12-30 1 PM Eastern (D-174,
  D-175), ended by hand at that time.
- **PR sweeper schedule:** this fire started at 11:11 Eastern, outside the 6-hour default; full
  tilt runs until 2026-12-30 1 PM Eastern (D-174, D-175), but no full-tilt read-back is recorded
  under docs/SWEEPER.md "Build modes" (verified: its clock and `main`), so its report carries the
  schedule NOT READY line.
- **Blue's newest open steps:** BLUE-CHECKLIST.md steps 127, 122 and 120 (builder's reading of
  the checklist).
- **How to read the brain:** `node scripts/brain.js brief`, then `node scripts/brain.js pack
  <kind> <id>` for the task; the full masters only on AGENTS.md "The shared brain" triggers.

## Log (newest first)

S55 is implemented on its review branch. Independent review and the Windows Firefox profile check
(checklist step 57) are pending.

Updated 2026-12-29 by the PR sweeper's second status update of the day (covers main up to 010f72a:
PR #999: S80: part 2c (d), first piece: the workers' ask listener starts with the Composer (off by
default) (sensitive); PR #1031: Resume and Start fresh keep "Hard task": the model and effort are
stored and passed again (worker F item 0 (3)) (sensitive); PR #1064: Follow-ups: a Claude report's
follow-up never goes to Gemini; Try again names the Terminals tab; a minimized window stops the brain
tab's redraws (sensitive); PR #902: S99: Google Calendar joins the connected apps, read only
(sensitive); PR #982: Leftovers: the second review survives a main merge that only resolves a
conflict; S62 drops a fixed gap (worker E item 11) (sensitive); PR #986: Reports and leftovers: a
Page Reader report survives a restart; Claude Video Scout's leftover folders (worker B item 8)
(sensitive); PR #842: Plan change: S98, the star map, starts with a trial part (D-181); PR #978:
Resume waits for Claude status at start-up; past 20 s it says "reopen this pane" (worker F item 4b)
(sensitive). No plan row becomes `DONE` (summaries: each PR's title; verified: GitHub's REST API,
read 2026-12-29 about 16:20 UTC, shows them merged on 2026-12-29 between 15:33 and 16:11 UTC by
ABlueAI).) The sweeper merged `main` 010f72a into #1035, #901, #545 and #1057 on 2026-12-29 about
16:20 to 16:30 UTC, keeping both sides of each conflict; #1035 and #1057 no longer wait, #901 now
waits for #1012 and #545 for #1161 (verified: `git merge-tree` against `main` 010f72a and the 77
ready PRs, PR sweeper).

Updated 2026-12-29 by the PR sweeper's first status PR of the day (covers main up to 88c7a45: PR
#899: S74: type to a pane by real key presses in the running app, then close it; PR #1084: Issue
#974 part 1: the shark's restart after a graphics reset, tested in the running app (worker F item
8); PR #1085: Part of #767: the Remove test checks every git status call skips submodules; PR
#1078: Three small fixes: the Page Reader says a long page was cut; Video Scout's audio fits longer
videos; a Claude Video Scout run shows in the Library at once (adds BLUE-CHECKLIST.md step 127); PR
#1072: Codex panes and Codex review lanes start with Codex's connected apps off (audit fix, Blue's
57 yes) (sensitive); PR #1004: S18: the brain tab's right panel lists the latest changes with their
times (Activity); PR #1059: S82: a topic survives a Composer pane restart, tested at the pane; PR
#1067: Fix #1011: one shared comment strip that keeps strings whole, for the eight tests that read
source; PR #1036: Lost-account guide: the runbook for a lost agent account, from #169, brought up
to date. No plan row becomes `DONE` (summaries: each PR's title; verified: GitHub's REST API, read
2026-12-29 about 13:00 UTC, shows them merged on 2026-12-28 between 22:43 and 22:45 UTC by
ABlueAI). It also carries the entry of #1086, the status PR of 2026-12-28, which it replaces.)
The sweeper merged `main` 88c7a45 into #849, #910, #1118, #984, #1023, #1022 and #1054 on
2026-12-29 about 12:50 UTC, keeping both sides of each conflict; #849 and #910 no longer wait, and
#1023, #1022 and #1054 now wait for #1050 (verified: `git merge-tree` against `main` 88c7a45 and
the 69 ready PRs, PR sweeper).

Updated 2026-12-28 by the PR sweeper's first status PR of the day (covers main up to 6aa229b: PR
#933: Fix #930: the injection detector's false-flag ceiling is the highest count measured on any
machine; PR #935: Read aloud: wrapped lines join into whole sentences; "Mako 1.1" and "app/main.js"
stay whole; PR #955: Brain tab: redrawn only when a pane's status changed, never while hidden
(worker F item 5); PR #957: Claude Video Scout: runs are saved to the Library; a late failure keeps
the finished parts (worker A item 3e); PR #890: S99: Gmail joins the connected apps (read and draft
tools; each draft's recipients shown) (sensitive); PR #962: Dictate: the speech model loads when
recording starts; a failed load keeps the recording for Try again (worker A item 3f); PR #980:
Composer log and marks: no old mark on a new pane; the dispatch log names a Claude lane's brief, in
local time (worker C item 6); PR #992: S18: Peek on the brain tab's In-focus card shows a working
pane's last lines; PR #985: Page Reader: a very long page is cut in place, not saved where the fence
cannot read it (worker F item 4c) (sensitive); PR #997: Sweeper READY TEST: a main merge keeps the
second review only as AGENTS.md says (part 1 of #983); PR #1007: Fix #1006: the guard-wiring check
reads strings, templates and regexes before dropping comments; PR #1009: Fix #626: the IPC
gate-coverage check reads strings, templates and regexes before dropping comments; PR #1008: Fix
#977: a PuTTY version 3 key file is caught by the Composer's secret scan and the vault check
(sensitive); PR #852: Fix #840: the account guard text-scans a command whose ${...} holds a quote
(sensitive); PR #892: S74: Pause all and Resume all, clicked for real in the running app; PR #938:
Vault pull: Blue's edits are committed first, and an edit left in Git's stash stops the sync; PR
#946: Quiet hours: the top bar's switch can be clicked on (worker D item 3b) (sensitive); PR #969:
Vault sync: a stuck sync tells you again when its kind of failure changes, and once a day (worker E
item 8); PR #998: S18: Open PR on the brain tab's finished card opens that pane's own PR; PR #1010:
S18: Right now lists the PRs ready to merge, each a link to its PR; PR #1021: S18: Right now draws
"PRs merged, last 7 days" as a small trend line; PR #1043: S89: the brain checker reads a fact line
in linear time (follow-up from #882); PR #1048: Fix #1044: vault memory reads a note heading in
linear time; PR #1051: Vault memory: a bullet or observation line is read in linear time (Fixes
#1049); PR #1055: S89: a seeded sample of 20 facts, each said to carry a source and dates, with no
content; PR #1058: Merge audit: keep alerts found before a failed lookup; a push it can't check
opens an issue (#966, #967) (sensitive); PR #960: Vault tidy: a Memory.md, Decisions.md or
Handoff.md Blue wrote himself is left as it is (worker E item 7); PR #1002: Part of #878: the
merge-history doc says the tree is not shown yet; PR #1073: Read aloud: lettered choices are their
own sentences; "e.g." and initials stay whole (audit fix (a), Blue's 57 yes); PR #973: Shark after a
graphics reset, the year on the build mode button, project names with spaces (worker D item 3f)
(sensitive); PR #867: Fix #801 (part 2): the git folder's location counts in the worktree check;
Pause all during the read is tested (sensitive); PR #975: Remove: the bash script that skipped the
PowerShell checks is gone (worker E item 10); PR #926: Connected apps: the agents' own account for
Canva too; no Drive link for Canva alone; the pane names an app with no tools (sensitive); PR #922:
Brain tab: a pane on a long command stays Working, and its Interrupt works, as in the control room
(sensitive); PR #900: S81: the Settings page's Colours list picks the shark's look; PR #927: Old
Remove: refuse a folder another program holds; put the cut links back when Git's remove fails
(sensitive) (titles as GitHub gives them; verified: GitHub's REST API, read 2026-12-28 about 06:45
UTC, shows all thirty-six merged 2026-12-27 07:32 UTC to 2026-12-28 06:14 UTC by ABlueAI). S18, S74,
S81, S89 and S99 stay as they are, their "Done when" not checked by this fire. It also covers the
merges of #1063, the first status PR of 2026-12-27 (marked ready, not merged), whose entry below it
carries over and which it replaces.

Updated 2026-12-27 by the PR sweeper's first status PR of the day (covers main up to aa575db:
PR #934: plan rows past S99, the plan sync and the brain read three-digit row IDs (sensitive); PR
#904: Fix #808, vault memory refuses links before staging, pulling and reading (sensitive); PR
#905: S74, the shark hidden and shown by real clicks and a real minimize; PR #923: the vault check
says "couldn't check" when a laptop wakes before its Wi-Fi; PR #928: the recall test's plain search
leaves out the sorted notes; PR #932: S18, the right panel lists a kind's tasks (Category); PR
#937: settings.json is saved whole; PR #939: a pane's status is logged only when it changes; PR
#940: the brain tab takes a pane's project and branch from its own folder; PR #941: Video Scout's
Gemini CLI reads the whole captions file; PR #947: S80 part 2c (a), the Composer pane's locked
start command and its restart, off by default; PR #956: connected apps, a second Mako on the same
profile leaves them alone (sensitive); PR #958: Quick Links says what is wrong; PR #943: the
morning brief and evening summary are written at once when GitHub fails; PR #945: an agent's record
survives Windows briefly holding the file; PR #949: the agent list shows a Git failure; PR #950:
Pause all counts the panes it left alone (sensitive); PR #952: a cut Library answer says so; PR
#953: Claude Code's trust file and the pane-status ID are not overwritten wrongly (sensitive); PR
#964: plain words on four screens, Resume shows local time; PR #965: the merge-ready list names
D-182's second review (plan change); PR #959: the merge audit alerts on a push that takes commits
off `main`, and CI on `main` never cancels (sensitive) (summaries: builder's reading of their
titles; verified: GitHub's REST API, read 2026-12-27 about 06:45 UTC, shows all twenty-two merged
2026-12-26 between 19:22 and 19:49 UTC by ABlueAI). S18, S74 and S80 stay `IN PROGRESS`, their
"Done when" not checked by this fire. It also covers the merges of #1029, the first status PR of
2026-12-26 (marked ready, not merged), whose entry below it carries over and which it replaces.

Updated 2026-12-26 by the PR sweeper's first status PR of the day (covers main up to e84b9c5:
PR #918: Fix #911, the Video Scout process suite runs alone in CI; PR #912: Fix #894, a vault git
listing too large to read says so; PR #908: S99, the connected-apps guard answers the same in every
permission mode; PR #907: part of #817, Remove stays disabled while the agent list redraws; PR
#903: the shark's four follow-ups, the noise licence still not confirmed; PR #915: Fix #913, a
failed tracked-files listing says git's reason; PR #897: Remove on an old agent refuses ignored
files, an open pane and a lock (sensitive); PR #882: S89, the brain's note format, its checker and
the recall test's runner (part 1); PR #733: S80, the Composer pane (sensitive, plan change); PR
#839: S80 part 2a, the Composer pane wired into the app (sensitive); PR #844: Q43, the second,
fresh Claude review while Codex's quota is out (D-182, sensitive); PR #856: S62, the merge
history's restart check, the row stays `IN PROGRESS`; PR #865: S93, the injection detector's false
flags measured (sensitive); PR #869 and PR #871: S97's planted attack runs (a worker's ask; a
pane's last message, sensitive); PR #870: the shark glow on the Settings page; PR #874: S95 marked
DONE with its evidence; PR #875: S18, live panes as live nodes, end to end (sensitive); PR #879:
Fix #877, the merge history records every merge; PR #880: Fix #851, a failed write to an open pane
says so; PR #884: S99, Canva joins the connected apps (sensitive); PR #886: Fix #872, the In-focus
card says Queued or Status unknown; PR #888: Fix #836, the pause hold follows the shell's state
(sensitive); PR #893: Fix #814, the vault push scans every outgoing version (sensitive); PR #896:
Fix #743, What Mako knows reads this app's project folder; PR #898: Fix #812, #744 and #823, the
vault's morning check and one-branch push (sensitive); PR #891: S93, the detector measured on
made-up receipts (sensitive); PR #881: S18, a card's answer reaches the pane, end to end
(sensitive); PR #883: Fix #873, every brain tab node inside the stage; PR #887: Fix #876, the find
line follows a later read; PR #909: Fix #906, the shark stops while the window is minimized; PR
#925: Fix #895, a git replace ref can't hide a file from the push scan (sensitive); PR #929: part
of #817, Remove says when its note can't be cleared (summaries: builder's reading of their titles;
verified: GitHub's REST API, read 2026-12-26 about 06:40 UTC, shows twenty-six merged 2026-12-25
between 01:47 and 03:03 UTC and seven merged 2026-12-26 between 06:22 and 06:25 UTC, all by
ABlueAI). S80, S99, S18, S93, S97 and S62 stay `IN PROGRESS`, and S89 stays `READY` after its
part 1 (#882), their "Done when" not checked by this fire. #889, the second status PR of 2026-12-24, merged and is not counted; #931, the third,
never merged and is replaced by this PR. This fire also merged `main` into #1022, #1021, #946 and
#973 (Job B) and removed the waits on #1021, #946 and #973.

Updated 2026-12-24 by the PR sweeper's second status PR of the day (covers main up to bfbeaaf:
PR #411: S48, vault memory; PR #750: S96, apps off everywhere, and the apps pane; PR #764: Fix
#405, Remove works for every agent (sensitive); PR #821: Fix #810, remove-agent.ps1 cuts links
first; PR #830: Decisions, Blue's answers of 2026-12-22 and 2026-12-23 (D-176 to D-180); PR #831:
"N panes to resume" on the first screen; PR #832: Fix #801 (part 1), the worktree check and
untracked links (sensitive); PR #833: part of #827, Interrupt only on Blue's own click
(sensitive); PR #835: Fix #834, Pause all and Resume all only on Blue's own click (sensitive); PR
#837: the brain tab can hide the shark (plan change); PR #847: S93, secret masking as a command
(sensitive); PR #850: S97, a retry that can't start keeps the words held; PR #853: S93, the
injection check as a command (sensitive); PR #857: S81, the shark shows Speaking; PR #859: S77,
the MCP Inspector session (sensitive); PR #860: S94 marked DONE with its evidence; PR #861: Fix
#858, empty text while Mako reads aloud; PR #863 and PR #864: S97's planted attack runs (a Codex
review's findings, an unreadable receipt's reason); PR #866: the Video Scout cut check alone; PR
#868: S82, each topic shows its sessions' state after a restart (sensitive) (summaries: builder's
reading of their titles; verified: GitHub's REST API, read 2026-12-24 about 16:40 UTC, shows all
twenty-one merged 2026-12-24 between 16:22 and 16:33 UTC by ABlueAI). S48 and S96 stay
`IN PROGRESS`, their "Done when" not checked by this fire. #841, the first status PR of the day,
merged and is not counted.

Updated 2026-12-24 by the PR sweeper's first status PR of the day (covers main up to da3e680:
PR #775: Fix #388, a Windows cut check closes a Video Scout pane while it downloads; PR #784: Fix
#366 (branch-status half), branch status runs git the hardened way (sensitive); PR #786: Fix #658,
the worktree is checked unchanged around each Codex review (sensitive); PR #815: closing Mako with
several agents open no longer crashes it, node-pty 1.2.0-beta.19 (sensitive); PR #667: S95, the
build mode switch (sensitive); S95 stays `IN PROGRESS (#667)`, its "Done when" not checked by this
fire; PR #802: Fix #728, the aquarium tab hidden (D-163), its code and tests kept; PR #816: Fix
#779 and #780, brain-tab click checks (sensitive); PR #800: Fix #734, UI UX Pro Max's core skill
folder pinned at 4f2dbb6 (sensitive); PR #825: Fix #771, the injection check covers a Codex review
card's text (sensitive); PR #828: Fix #809, the git config is listed again after each hardened git
run (sensitive); PR #829: Fix #807 (part 1), semver 7.8.6 with its pin; PR #806: Fix #790, a
dropped later harness report shows in both Dockview tests; PR #822: Fix #813, the worktree guard
covers the index's per-file flags (sensitive) (summaries: builder's reading of their titles;
verified: GitHub's REST API, read 2026-12-24 about 06:45 UTC, shows all thirteen merged
2026-12-24 between 00:42 and 04:14 UTC by ABlueAI). #819, the third status PR of 2026-12-23,
merged and is not counted. This fire also merged `main` into #804 (Job B; it now waits for #830)
and updated #833's and #832's TLDRs after Codex's pass (Job E).

Before that: updated 2026-12-23 by the PR sweeper's third status PR of the day (covers main up to 4254bc3:
PR #747: D-171, every PR shows its depth check and every reviewer checks it (rule files); PR #735:
worker D's plan rows (`plan-change`, D-168); PR #760: S19, branch status for every agent whose
folder is fine; PR #769: S18, the brain tab shows the brief and this week's merges; S18 stays
`IN PROGRESS (#769)`, its "Done when" not checked by this fire; PR #787: the stall watch clears an
agent that recovers; PR #789: Fix #765, a harness's first named failure is kept; PR #791: Fix
#731, the agent list's gh run pinned and hardened (sensitive); PR #792: Fix #776, a clean
process-tree kill shows as routine; PR #793: LLM Guard, a failed injection check retries once; PR
#796: Fix #717; PR #797: A1 follow-up, the docs/history links open again; PR #798: CI keeps the
e2e pictures only when a check fails; PR #805: Fix #730, a test pins D-163 to D-165's plan text;
PR #738: worker E's plan rows (`plan-change`); PR #778: Fix #716, #714 and #410, brain-tab card
answers act only on Blue's own click; PR #782: S19, restart the real app with resumed panes; PR
#783: a test that no shipped app file uses an undefined name; PR #803: the harness report names
the moved app-gate audit; PR #811: the plan board token's renewal step (summaries: builder's
reading of their titles; verified: GitHub's REST API, read 2026-12-24 about 00:55 UTC, shows all
nineteen merged 2026-12-23 between 20:47 and 23:37 UTC by ABlueAI). #799, the second status PR of
the day, merged at 21:08 UTC and is not counted. This fire also merged `main` into #804 (Job B)
and removed #674's `needs-blue` label after Blue's answer.

Before that: updated 2026-12-23 by the PR sweeper's second status PR of the day (covers main up to 2af97d6:
PR #763: four screen fixes (whole notes, the shark click, Finished, the crew task); PR #652: S93,
LLM Guard, the injection detector as StackOne's Defender (D-170) and secret masking (sensitive);
S93 stays `IN PROGRESS (#652)`, its "Done when" not checked by this fire; PR #772: Fix #463 and
#479 (five failed tries stall a brain-tab task; Remove keeps focus); PR #729: plan change
(`plan-change`), the aquarium leaves 1.1, the Composer pane has started, new row S98 the star map
(D-163 to D-166); PR #761: Fix #660 and #650, spotlighting follow-ups; PR #766: A1, finished
records move to docs/history; PR #762: the brief in parts; PR #773: A1-8, the schedule page says
the plan's order wins; PR #774: Fix #710 and #715, the Composer log's pane summary; PR #781: A1-3,
two plan tests stop pinning a status; PR #785: Fix #720 and #723; PR #788: S81, Ctrl F finds a
task inside a folded group; S81 stays `IN PROGRESS (#500)` (summaries: builder's reading of their
titles; verified: GitHub's REST API, read 2026-12-23 about 17:50 UTC, shows all twelve merged
2026-12-23 between 16:14 and 17:32 UTC by ABlueAI). #777, the first status PR of the day, merged
at 17:16 UTC and is not counted. This fire also merged `main` into #770, #411, #738, #783, #757
and #667 (Job A).

Before that: updated 2026-12-23 by the PR sweeper's first status PR of the day (covers main up to 0aba3fe:
PR #699: plan change (`plan-change`), connected apps move into 1.1 (D-172): S96 the apps pane and
new row S99; PR #748: S99, the app choice, tool list and guard (sensitive); S99 stays
`IN PROGRESS (#748)`, its "Done when" not checked by this fire; PR #752: S73's rail favourites and
sorting (D-100), S73 `DONE (#752)` by that PR; PR #751: S47's goal-stopping loop, part 1 (the Stop
hook and its state file); PR #745: S81's T12 guard tests; PR #741: S19's pane status after a
restart, S19 `DONE (#741)` by that PR; PR #746: S47's launch-crew preset; S47 and S81 stay
`IN PROGRESS` (summaries: builder's reading of their TLDRs; verified: GitHub's REST API, read
2026-12-23 about 06:50 UTC, shows all seven merged 2026-12-23 between 01:35 and 02:24 UTC by
ABlueAI). #753, the third status PR of 2026-12-22, merged at 02:23 UTC and is not counted. This
fire also pushed 85645a5 to #761 (run 2's medium and its PowerShell CI fix) and posted review runs
on #761 (run 3) and #770 (run 4).

Before that: updated 2026-12-22 by the PR sweeper's third status PR of the day (covers main up to 4f16d1c:
PR #402: S73, the agent-list redesign (`plan-change`): the control room's agent list grouped by
status with at most 8 live rows, collapsed Automatic, Other apps and Finished groups, and new agent
worktrees stored outside the workspace; S73 stays `IN PROGRESS`: its rail favourites and sorting
(D-100) are on draft #752; PR #649: S94, spotlighting (sensitive): `app/spotlight.js` marks every
prompt that carries untrusted text, with LlamaFirewall's hidden-Unicode scanner ported whole; S94
stays `IN PROGRESS (#649)`: its TLDR leaves the real planted-text replay measurement to Blue; PR
#732: worker F's plan rows (`plan-change`), S76, S78, S79, S85 and S92 moved to `DONE` with
evidence in that PR; PR #736: S34's verdict copied into `docs/decisions/OSS-pr-review.md` and
checklist step 22 ticked; S34's row is left to open PR #735, which edits it (summaries: builder's
reading of their TLDRs; verified: GitHub's REST API, read 2026-12-23 about 00:45 UTC, shows all four
merged 2026-12-22 by ABlueAI, between 18:55 and 20:22 UTC). #739, the second status PR of the day,
merged at 20:23 UTC and is not counted. On 2026-12-23 about 00:45 UTC this fire merged `main` into
#411 (S48), keeping both docs/DECISIONS.md entries, D-169 above D-167.

Before that: updated 2026-12-22 by the PR sweeper's second status PR of the day (covers main up to 503c174:
PR #722: S97, worker words held back from the Composer (FIDES's hide-by-default; sensitive): a
receipt reaches the Composer only as fixed facts and a reference to its held words, which only Blue
opens (`app/composer/held-words.js`); a failed worker's words go back only to its own one retry; a
report whose facts can't be read, or whose words can't be stored, holds the lane for Blue. S97 stays
`IN PROGRESS (#722)`: the "ask" text, the pane's last message, the held-words cards and the planted
run for every source wait for S80 (summary: builder's reading of #722's TLDR; verified: GitHub's
REST API, read 2026-12-22 about 18:40 UTC, shows #722 merged 2026-12-22 08:08 UTC by ABlueAI).
#727, the first status PR of the day, merged at 17:49 UTC and is not counted.

Before that: updated 2026-12-22 by the PR sweeper's first status PR of the day (covers main up to 1d6784e:
PR #700: Duet's credit work and pre-merge check (D-153): docs/DUET.md gives Claude Duet its own
read-only credit tasks, the first a pre-merge check of every ready agent PR that only reports and
holds no PR, with BLUE-CHECKLIST.md step 120 for Blue and a doc test (`app/duet-doc.test.js`);
AGENTS.md is unchanged (summary: builder's reading of #700's TLDR; verified: GitHub's REST API,
read 2026-12-22 about 06:45 UTC, shows #700 merged 2026-12-22 01:31 UTC by ABlueAI). It also
carries the 2026-12-20 status PR #726, never merged, whose entry follows, so #725, #719 and #713
are covered here; #726 is closed as replaced.

Before that: updated 2026-12-20 by the PR sweeper's first status PR of the day (covers main up to d9063fc:
PR #725: S18, the brain tab: the approved shark design's own drawing code ported into
`app/renderer/shark-renderer.js` and wired in, recording D-162 (Blue's go for putting that code in
the public repo); S18 stays `IN PROGRESS` (#725): its "Done when" still needs 2 working days
without a blocker and one batched PC-check session (builder's reading of the row; #725's TLDR
names likeness by eye and frame time on a real GPU as not covered). It also carries yesterday's
status PR #724, never merged, whose entry follows, so #719 and #713 are covered here; #724 is
closed as replaced (summary: builder's reading of #725's TLDR; verified: GitHub's REST API, read
2026-12-21 about 00:45 UTC, shows #725 merged 2026-12-20 18:56 UTC by ABlueAI).

Before that: updated 2026-12-19 by the PR sweeper's first status PR of the day (covers main up to a2db90c:
PR #719: S84, the morning brief and evening summary, `DONE`: its "Done when" (fixture GitHub
data tests that both jobs run at their times, write their notes and show in the panels, a failed
GitHub read shown as a visible error and never an empty brief, and its "S51 details" failure
paths) is met (verified: "App tests (Windows)" on `main` a2db90c, daily-notes 133 passed and
knows-ipc 69 passed, 0 failed; its TLDR's "not covered" line, a real Windows sleep and wake, is
not part of the "Done when"); PR #713: plan change for D-161, new row S97 (worker words held back
from the Composer) in lane A right after S92, with S93, S80 and S86 waiting for it, and #500's
follow-ups placed (`plan-change`) (summaries: builder's reading of their TLDRs; verified: GitHub's
REST API, read 2026-12-19 about 12:50 UTC, shows both merged by ABlueAI). #718, the second status
PR of 2026-12-18, merged too and doesn't count. On 2026-12-19 this fire merged `main` into #699
(connector profiles, S96), keeping both sides in docs/PLAN-1.1.md: the S96 row then S97's, both
"added after the freeze" sentences in the scope note, and #713's change-log line above #699's;
each side had raised the title to 94 sessions, 88 active, so it now reads 95 and 89 (the plan
tests composer-plan, plan-build-mode and plan-decisions-2026-12-06 check it; all passed locally).

Before that: updated 2026-12-18 by the PR sweeper's second status PR of the day (covers main up to 3c0b5da:
PR #500: S81, the brain tab's conversation and plan card, which stays `IN PROGRESS`: the plan
card drawn in the app and the Playwright checks that wait for S80 and S48 are not covered (its
TLDR's "not covered" line);
PR #708: the small-business skills recorded for the 1.2 queue (`plan-change`); PR #540: S82, "What
Mako knows" and Topics, which stays `IN PROGRESS`: no merged test shows a topic surviving a
Composer pane restart; PR #651: S92, the data tags (a FIDES port), which stays `IN PROGRESS`: the
live planted-text replay in its "Done when" is not covered (its TLDR) (summaries: builder's
reading of their TLDRs; verified: GitHub's REST API, read 2026-12-18 about 18:45 UTC, shows all
four merged by ABlueAI). #712, the first status PR of the day, merged too and doesn't count. On
2026-12-18 this fire merged `main` into #402 (S73), keeping both sides: `validSettingsShape` in
`app/main.js` takes S73's `agentGroupsOpen` and main's `vaultDir`, and the `<script src>` count in
`app/dockview-default-path.test.js` is 57 (main's 56 plus S73's agent-list model; dockview-default-path
394 passed locally). It cleared `waits-for-merge` on #649 (S94) and #652 (S93), whose blocker #651
merged, and asked Blue on each (`needs-blue`) instead of resolving their new conflicts in
`app/composer/dispatch-server.js`, a security path.

Before that: updated 2026-12-18 by the PR sweeper's first status PR of the day (covers main up to 737af71:
PR #709: one main chat at a time (D-155), a final security check on sensitive PRs before
`READY TO MERGE` (D-156), the scheduled workers slowed, R6 parked as `HOLD (Blue)` with R7 waiting
on it (D-158), and R7's size trigger set to one 80K-token ceiling on the first read (D-160);
PR #662: three Codex review lane fixes after S83 (#656, #657, #659: a restart re-runs the review,
and a finished review whose findings Mako can't read is a failed result everywhere); PR #703:
checklist steps 49 and 105 recorded as done on Blue's word (2026-12-17, relayed by the main chat),
each still open for its proof check; PR #704: A1, the scoped audit's report (docs/audits/A1-scoped-audit-2026-12.md),
`DONE`: its "Done when" (the report reviewed by Codex and its PR merged by 2026-12-19) is met
(verified: Codex's 👍 at 2026-12-17 20:18 UTC on ab5eef7, the head that merged at 21:07 UTC);
PR #705: D-154, Blue's corrections land in the repo the same day, and the brief prints the last 14
days of decisions in full, with R7's row changed to leave them alone; PR #665: S91, the claim
check, `DONE`: its "Done when" (fixture tests that mark a receipt git and CI don't match, a claim
reaching Blue only with Codex's verdict or a visible "not cross-checked (reason)", and a weekly
sample of 20 claims with its score) is met (verified: "App tests (Windows)" on `main` a4881e6,
composer-claim-check 161 passed and composer-dispatch-receipts 70 passed, 0 failed); PR #311: S18,
the brain tab, which stays `IN PROGRESS`: its "Done when" still needs 2 working days without a
blocker and one batched PC-check session (summaries: builder's reading of their TLDRs; verified:
GitHub's REST API, read 2026-12-18 about 06:44 UTC, shows all seven merged by ABlueAI). #702, the
third status PR of the day, merged too and doesn't count; #711, the fourth, closed unmerged and
replaced by this one. On 2026-12-18 this fire merged `main` into #708 (small-business skills),
keeping both change-log lines in docs/PLAN-1.1.md, and ran the final security check (D-156) on the
ready #651 and #500: no high or medium on either (verified: their check comments, PR sweeper). An
earlier fire (2026-12-17 evening) merged `main` into #700, #411,
#667 and #402, each conflict resolved by keeping both sides: docs/DECISIONS.md (#700: D-154 above
D-153), BLUE-CHECKLIST.md (#411: main's step 49 note and the PR's step 56 wording), and the
`<script src>` count in `app/dockview-default-path.test.js` (#667 and #402: 54, counted in each
merged `app/renderer/index.html`; dockview-default-path passed on both). #402's wait moved from
#311 to #500, which it now conflicts with in `app/main.js` and that test (verified: `git
merge-tree`, PR sweeper).

Before that: updated 2026-12-17 by the PR sweeper's third status PR of the day (covers main up to 227df84:
PR #695: the Mako 1.1 build pause ends (D-150), in docs/DECISIONS.md and "Weekend pause" in
docs/PLAN-1.1.md, with R4, R6 and R7 finishing alongside the build; PR #694: D-149 added to
BLUE-CHECKLIST.md's "At every merge sitting" list (fixes #693); PR #696: Claude Duet as the
overnight foreman (D-151), docs/DUET.md and BLUE-CHECKLIST.md step 119; PR #646: S83, the Codex
review lane (V6), `DONE`: its "Done when" (tests for the launch line, the receipt from the output
file, the card, and the failure paths and guards "S51 details" lists) is met (verified:
`app/composer/codex-review.test.js` on `main` 227df84, 174 passed, 0 failed, including the
non-zero exit, missing or empty output, usage-limit notice and the red "Codex review failed" card
with Open pane, PR sweeper). The other three aren't plan sessions' PRs, so no other row becomes
`DONE` (summaries: builder's reading of their TLDRs; verified: GitHub's REST API, read 2026-12-17
about 17:50 UTC, shows all four merged by ABlueAI). #698, the second status PR of the day, merged
too and doesn't count. This fire merged `main` into #540 (S82, `builds-ahead` on #500), whose one
conflict was the S80 to S83 rows in docs/PLAN-1.1.md: `main`'s S80 and S83 rows kept with the
branch's own S81 and S82 statuses. It pushed nothing to #652 (S93): its conflict with #646's
`require` lines resolves by keeping both, but the result fails one `codex-review` test (the
dispatch core now needs LLM Guard's wrapper), a change beyond the conflict on a PR with no review
run left, so it went to Blue. The other conflicting PRs (#545, #402, #226, #170, #169 and the stale
#134) conflict in code or rule files and wait on Blue (verified: `git merge-tree` against `main`
227df84, PR sweeper).

Before that: updated 2026-12-17 by the PR sweeper's second status PR of the day (covers main up to 7be7abe:
PR #692: Blue's decisions of 2026-12-12 to 2026-12-17 (D-139 to D-149) in docs/DECISIONS.md, most
relayed by his main chat and marked not verified as his words; the merge-rule part of
BLUE-CHECKLIST.md step 95 closed (D-145; the step's box stays open for its fail-closed check); and a
D-144 note on plan row S93 that LLM Guard was archived, so its builder re-runs the OSS-first check
before building. No plan row becomes `DONE`: it isn't a plan session's PR (summary: builder's
reading of its TLDR; verified: GitHub's REST API, read 2026-12-17 about 07:40 UTC, shows it merged
by ABlueAI at 07:14 UTC). #691, the first status PR of the day, merged too and doesn't count. This
fire merged `main` into #667 (S95, `builds-ahead` on #649), whose one conflict was the S93 to S95
rows in docs/PLAN-1.1.md: `main`'s S93 text kept with the branch's own S94 and S95 statuses. The
other conflicting PRs (#545, #402, #226, #170, #169 and the stale #134) conflict in code or rule
files and wait on Blue (verified: `git merge-tree` against `main` 7be7abe, PR sweeper).

Before that: updated 2026-12-17 by the PR sweeper's status PR of the day (covers main up to ed34a82:
PR #689, D-138: a finding that shows a way past a hook that reads command text ranks MEDIUM at most
when a wall outside the hook stops the result, closed by naming that wall with evidence; AGENTS.md
"The review loop", the five reviewer files and docs/DECISIONS.md carry it, pinned by
`app/project-agents.test.js`. No plan row becomes `DONE`: it isn't a plan session's PR (summary:
builder's reading of its TLDR; verified: GitHub's REST API, read 2026-12-17 about 05:45 UTC, shows it
merged by ABlueAI at 05:24 UTC with 7 of 7 checks green on its head 26252fa). #690, the 2026-12-16
status PR, merged too and doesn't count. This fire pushed no `main` merge: #676 (R6) now conflicts
only in docs/DECISIONS.md, but the merge fails its rule-register test, so it went to Blue with the
`needs-blue` label. The other conflicting PRs (#685, #545, #402, #226, #170, #169 and the stale
#134) conflict in code or rule files and wait on Blue (verified: `git merge-tree` against `main`
ed34a82, PR sweeper).

Before that: updated 2026-12-16 by the PR sweeper's status PR of the day (covers main up to 9a2f2df:
PR #687, fixes #684: the fence and Page Reader half of the guard hardening, split from #685 at
Blue's request; the Page Reader's browser is pinned to the page's own checked host, the research
agents' path fence refuses paths it can't take literally, each Page Reader launch gets its own
config folder, and checklist step 118 asks Blue to re-run `scripts\sync-roles.ps1`. No plan row
becomes `DONE`: it isn't a plan session's PR (summary: builder's reading of its TLDR; verified:
GitHub's REST API, read 2026-12-16 about 08:50 UTC, shows it merged by ABlueAI at 08:10 UTC with 7
of 7 checks green on its head). This fire merged `main` into three drafts whose conflicts came
from #687: #674 (BLUE-CHECKLIST.md, steps 116 and 118 both kept), #667 and #649
(`app/page-reader.test.js`, both added blocks kept). The other conflicting PRs (#685, held by
Blue; #545, #402, #226, #170, #169 and the stale #134) conflict in code or rule files and wait on
Blue (verified: `git merge-tree` against `main` 9a2f2df, PR sweeper).

Before that: updated 2026-12-11 by the PR sweeper's third status PR of the day (covers main up to 833943c:
PR #671, R1: Blue's 2026-12-11 decisions (D-128 to D-137) and the plan change (the weekend pause,
rows R1 to R7 and the audit A1, S67 dropped); PR #672, R2: the context diet's `scripts/brain.js`
brief and packs and the tiered read rule; PR #673, R3: the four pre-ready reviewers start without
CLAUDE.md; PR #675, R5: docs/COMPOSER-V1.md "V14" aligns the Composer with the scheduled workers.
R1, R2, R3 and R5 become `DONE`: each merged with CI green on its head (7 of 7 checks), R1's
"Done when" is its merge, R2's and R3's before-and-after evals are in their TLDRs, and R5's spec
and S80's row are pinned by `app/composer-plan.test.js` (verified: GitHub's REST API, read
2026-12-11 about 17:45 UTC, shows them merged by ABlueAI between 16:43 and 17:21 UTC; summaries:
builder's reading of each PR's TLDR). This fire merged `main` into five drafts whose only
conflicts were in the shared docs: #665 and #662 (docs/DECISIONS.md, docs/PLAN-1.1.md), #500,
#540 and #170 (docs/PLAN-1.1.md); the other conflicting PRs (#545, #402, #226, #169 and the stale
#134) conflict in code or rule files and wait on Blue (verified: `git merge-tree` against `main`
833943c, PR sweeper).

Before that: updated 2026-12-11 by the PR sweeper's second status PR of the day (covers main up to d23d219:
PR #669, fixes #668: the slice-whole scan's CRLF self-check runs the scan's own line-ending
helper, so it fails on any checkout if the scan stops turning Windows line ends into LF (test file
only). No plan row becomes `DONE`: it isn't a plan session's PR (summary: builder's reading of its
TLDR; verified: GitHub's REST API, read 2026-12-11 about 08:40 UTC, shows it merged at 07:48 UTC).
This fire merged `main` into no open PR: the five that conflict with `main` d23d219 (#545, #402,
#226, #169 and the stale #134) already wait on Blue, and #669 changed none of their files
(verified: `git merge-tree` against `main` d23d219, PR sweeper).

Before that: updated 2026-12-11 by the PR sweeper's first status PR of the day (covers main up to bcb9848:
PR #625, fixes #624: the E2E smoke check writes its report once, with the final verdict, so a
failed run can't leave a file saying it passed; PR #619, part of #281 (L1, L2): a test proves every
IPC channel checks its sender first, and the PowerShell quoting helper handles curly quotes; PR
#623, fixes #622: S67's done-when is checked for what its stop sentence says, and S95's settings
table is pinned in full (test only); PR #620, fixes #616: four log-line cuts in `app/main.js` keep
an emoji whole; PR #615, fixes #614: docs/COMPOSER-V1.md says S80 shows a notice when the talk-box
check is off; PR #345, fixes #85 (Codex built it, a Claude session fixed its findings): the shell
account guard always gives a verdict (a call it can't read, or a crash or failed start, is
refused), and checklist step 95 says who can merge after approval; PR #628, part of #618 (S76): a stale pane
binding no longer marks a resumed task lost; PR #634, fixes #621: the branch-status path's eight
failure-detail cuts keep an emoji whole, through a shared `app/slice-whole.js`; PR #638, fixes #618
item 1 (S76): Mako archives the Composer's event log at start-up before it reaches the 64 MiB read
limit (whole file renamed, nothing deleted); PR #664, fixes #271: the account guard's "Known gaps"
comment is corrected and pinned by tests; PR #663, part of #270: the fenced roles' CLI deny list
matches the fence policy; PR #661, fixes #648: the Composer's and the three voice modules' text
cuts keep an emoji whole; PR #647, fixes #639: the branch-status IPC-failure note and the
review-diff refusal's file names keep an emoji whole; PR #645, fixes #629: in restart recovery, a
task a resume moved to a new pane gives up its old pane id; PR #644, fixes #643: `npm test` checks
the step-40 E2E tool lists against the authority levels; PR #642, fixes #641: two test tidy-ups
from #623's review; PR #640, fixes #637: the E2E smoke removes an earlier run's report when it
can't write its own; PR #636, fixes #635: a repo switch or a failed agent refresh no longer leaves
branch status polling old worktrees; PR #631, part of #164: `app/agent-git-env.js` says where
`ABlueAgent`'s user ID comes from, and docs/DEV-INSTANCE.md gives the real reason to save the agent
token in the dev copy; PR #630, fixes #617: two stale texts. No plan row becomes `DONE`: none of
these is a plan session's PR (summaries: builder's reading of each PR's TLDR; verified: GitHub's
REST API, read 2026-12-11 about 05:50 UTC, shows them merged between 2026-12-10 18:59 and
2026-12-11 05:06 UTC). This fire merged `main` into no open PR: #655 conflicts in the Composer's
dispatch files that #661 already changed, and the other conflicting PRs are stale or wait on Blue
(verified: `git merge-tree` against `main` bcb9848, PR sweeper).

Before that: updated 2026-12-10 by the PR sweeper's second status PR of the day (covers main up to 7479169:
PR #611, a #602 follow-up: a test checks that the Composer replay's privacy guard names the role
prompt or the report path, not the test set, when it can't finish a check on one of them; PR #613,
part of #597: S81's plan row (the Brain tab's conversation and plan card) names S79's phrase window
call, `window.ccSafePhraseView.askForLane`, checked by a test against the shipped view's export.
No plan row becomes `DONE`: neither is a plan session's PR (summaries: builder's reading of each
PR's TLDR; verified: GitHub's REST API, read 2026-12-10 about 18:45 UTC, shows them merged on
2026-12-10 at 17:56 and 17:57 UTC). This fire merged `main` into no open PR: every active PR
merges cleanly with `main` 7479169, and the ones that conflict are stale or wait on Blue
(verified: `git merge-tree` against `main` 7479169, PR sweeper).

Before that: updated 2026-12-10 by the PR sweeper's first status PR of the day (covers main up to 1dcc0c8:
PR #586, fixes #552: a measured test (54 runs, graded blind) of the Trail of Bits checks in
`security-reviewer.md` keeps checks A to D and removes check E, recorded in
docs/decisions/OSS-trail-of-bits-skills.md; PR #588, part of #271: the proposed evening-digest
prompt checks the agent account through its permission on this repository, a call a cloud session
can make, instead of `users/ABlueAgent`; PR #600, part of #597: docs/COMPOSER-V1.md's safe-phrase
section matches what S79 ships; PR #601, part of #596: a High pane's switch to auto that times out
with a dialog still on screen names it in its reason, and docs/AUTHORITY-LEVELS.md is corrected in
three places; PR #602, fixes #595: the Composer replay's privacy guard counts a path through a link
inside the vault as in the vault and names the path when a refusal can't finish; PR #604, fixes
#603: docs/decisions/OSS-build-mode.md no longer names auto-yes as its part 3 source; PR #605, part
of #597: the safe phrase's two routine log lines show as `[main]`, not `[main error]`; PR #606, part
of #593: the usage panel's Set up line names node.exe by its full path (the account-guard half of
#593 waits on Blue's call there); PR #607, part of #596: `pty-start`'s switch-mode comment names
the read-only-role exception; PR #610, fixes #609: the commander tick-prompt chain check prints a
pass cleanly and covers a backtick and a lone `||`. No plan row becomes `DONE`: none of these is a
plan session's PR (summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API,
read 2026-12-10 about 09:40 UTC, shows them merged on 2026-12-10 between 09:25 and 09:31 UTC).
This fire merged `main` 1dcc0c8 into #170 (S35): the one conflict was the `pty-start` pin, re-pinned
to main's 20780 plus S35's same +353 code units (verified: launcher-fence-invariant passes on the
merge, PR sweeper). #357 again got no merge, since a merge would leave it no diff, and #169's
AGENTS.md conflict still waits on Blue (verified: `git merge-tree` against `main` 1dcc0c8, PR
sweeper).

Before that: updated 2026-12-09 by the PR sweeper's sixth status PR of the day (covers main up to b9e8f66:
PR #589, fixes #523: AGENTS.md's level-two build-ahead refuses a base whose own changes touch a
sensitive area, pinned by a test; PR #590, fixes #561: docs/decisions/OSS-build-mode.md gets its
"Sources (D-125)" section (Claude Squad as S95's one main source, its commit to be pinned in S95's
depth check, and the baseline for S95's measured test); PR #591, fixes #551: the Composer replay
command refuses a private test set, its role prompt or its report kept inside an Obsidian vault;
PR #592, fixes #587 (security, MEDIUM; title and severity only): the four fenced role files name
`node.exe` by its full path in their hook line; PR #599, fixes #598: the commander tick test also
catches extra spaces, line breaks and chained commands after "with", "run" or "then". No plan row
becomes `DONE`: none of these is a plan session's PR (summaries: builder's reading of each PR's
TLDR; verified: GitHub's REST API, read 2026-12-10 about 03:45 UTC, shows them merged between
2026-12-09 23:11 and 2026-12-10 02:48 UTC). This fire merged `main` into no open PR: #357 still
conflicts only where `main` already has its change, and the other conflicting PRs are stale or
wait on Blue (verified: `git merge-tree` against `main` b9e8f66, PR sweeper).

Before that: updated 2026-12-09 by the PR sweeper's fifth status PR of the day (covers main up to 4cabfe8:
PR #515, fixes #510: a High Claude pane now ends up in auto mode with the env scrub still on (once
its prompt is up, Mako presses Shift+Tab until the status line reads "auto mode on", and says so in
Logs and on the High tag if it couldn't); PR #547: Blue's 2026-12-07 answers recorded as D-124 to
D-127 (S80's Composer input approved, the pattern-mining rule, the pattern-mine audit answers, no
number without a source), carried into AGENTS.md, docs/PLAN-1.1.md and 10 OSS records; PR #582,
fixes #579: the Composer replay also catches drive-relative, PowerShell, chained environment
variable and `~user` roots; PR #585, fixes #584: the Page Reader's MCP config names Node.js by its
full path from Mako's helper-programs lookup, and refuses visibly if Node isn't found. No plan row
becomes `DONE`: none of these is a plan session's PR (summaries: builder's reading of each PR's
TLDR; verified: GitHub's REST API, read 2026-12-09 about 22:55 UTC, shows them merged on
2026-12-09 between 20:53 and 21:00 UTC).
The sweeper merged `main` 4cabfe8 into #311, #402, #500, #540 and #170 (test-pin and plan-row
conflicts, both sides kept; #170's `pty-start` pin is main's plus S35's same +353 code units) and
marked #588 ready; #357 again got no merge, since a merge would leave it no diff (verified:
`git merge-tree` against `main` 4cabfe8 and each open PR, a test merge of #357, and each merged
branch's own tests, PR sweeper).

Before that: updated 2026-12-09 by the PR sweeper's fourth status PR of the day (covers main up to 6846521:
PR #512, S79, the safe phrase (issue #429): Tier 3 lanes wait for a phrase Blue sets in Settings,
kept only as a scrypt hash in Windows-protected storage, typed only in Mako's own window, one
approval per lane, 3 wrong tries lock it for 15 minutes, and a reset goes through Windows Hello
by Windows' own consent API (no native add-on); PR #530, fixes #528: a second launch in a fenced
sandbox already used is refused as `sandbox-already-used`, from a new prepared-sandboxes module
with its own tests; PR #569, fixes #565: the Composer replay also catches a sensitive path joined
to a typed dash and the rooted spellings (`%USERPROFILE%`, `D:AGENTS.md`, `path=D:`), with its
own message for an absolute spelling; PR #574, fixes #568: the `list-repos` refusal is one
bounded line and the repo picker says when the projects folder is missing or can't be read;
PR #577, fixes #575: the commander test also checks the word after "with"; PR #578, fixes #562:
the rule files' Claude-decided lines point to AGENTS.md "The TLDR" for their colour, form and
place. No plan row becomes `DONE`: S79 (#512) stays `IN PROGRESS` until checklist step 111 (the
Windows Hello prompt for a new safe phrase, a PC check) is done (summaries: builder's reading of
each PR's TLDR; verified: GitHub's REST API, read 2026-12-09 about 19:45 UTC, shows them merged
on 2026-12-09 between 16:56 and 19:01 UTC; step 111 verified open in BLUE-CHECKLIST.md on `main`
6846521).
The sweeper merged `main` 6846521 into #311, #402 and #545 (each a test-file conflict, both sides
kept); #357 got no merge: its other changes are already on `main`, and `main`'s newer text wins
where they conflict, so a merge would leave it no diff (verified: `git merge-tree` against `main`
6846521 and each open PR, and a test merge of #357, PR sweeper).

Before that: updated 2026-12-09 by the PR sweeper's third status PR of the day (covers main up to 3e74690:
PR #365, S47 piece 3 of 3: branch status per agent, through a new `worktree-branch-status` IPC
that runs `git status` only on repos and worktrees under the projects folder that main checks
itself; PR #559, 🔴 rules, D-123: every PR's TLDR now opens with the builder's red decisions, each
in five labelled plain-sentence parts, then Summary, Before you merge, Worth a look and Routine; PR #564,
fixes #441: the commander's files match D-108 and D-109 (hourly tick, a longer deny list), and
Blue copies the permission file from docs/COMMANDER.md "Permissions" to H1 again (checklist step
80 says so); PR #570, fixes #566: a test
ties the commander tick's commands to its allow list; PR #549, fixes #383, and PR #553, fixes
#550: AGENTS.md, CLAUDE.md, docs/COMMANDER.md, the runner prompt and step 70 follow the sweeper's
real schedule (a wait is overdue after about 6 hours 20 minutes); PR #573, fixes #413: the first
sweeper fire after a resume does the full sweep; PR #554, part of #271: docs/RUNNER.md names PRs
#83 and #171; PR #563, fixes #534: the Composer replay catches dashed, suffixed and absolute
sensitive paths; PR #567, fixes #520: `list-repos` says why the projects folder can't be read;
PR #572, fixes #571: the E2E suite says what was still running when a Mako copy doesn't close in
time; PR #556, fixes #555: the aquarium check reads the unknown fish's pixel only when no other
fish covers it; PR #558 and PR #576: wording fixes in docs/SETUP-WINDOWS.md and a code comment
in `app/renderer/app.js`. No plan row becomes `DONE`: S47 (#365) stays `IN PROGRESS` until its
"Done when" (each piece works on a real pane) is checked on evidence (summaries: builder's
reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-09 about 16:50 UTC, shows
them merged on 2026-12-09 between 16:14 and 16:26 UTC).
The sweeper merged `main` 3e74690 into #530, #544, #500 and #540 (one conflict each, both sides
kept) and cleared #530's wait for #365; build lanes were already clearing the waits on #402,
#411, #547 and #512 (verified: `git merge-tree` against `main` 3e74690 and each open PR, PR
sweeper).

Before that: updated 2026-12-09 by the PR sweeper's second status PR of the day (covers main up to 68085e7:
PR #518, fixes #517: the High launch notice no longer tells Reviewer and Codebase Scout panes to
press Shift+Tab for auto mode, with an end-to-end launch test; PR #525, fixes #524: a Reviewer or
Codebase Scout pane whose deployed role file grants a tool beyond `Read, Grep, Glob` is refused
with a Logs line naming the tools and the fix (`scripts/sync-roles.ps1`); PR #527, fixes #526:
`normalizeLauncherDir`'s doc comment back above it, comment and tests only; PR #533, fixes #532:
the Composer replay harness catches sensitive paths hidden behind `..` or a curly apostrophe;
PR #541, 🔴 plan change for D-117: build pacing becomes a per-repository mode (off, steady, full
tilt) with a guaranteed end, new row S95 "Build mode switch" on Claude Squad's pattern; PR #542:
Video Scout in the `setx` pane list, and SETUP-WINDOWS Phase 3 without Vibe Kanban; PR #543,
fixes most of #539: S78's low follow-ups in the lane watch, the receipt hook and store and the
workers' `ask` tool (the `dispatch-server.js` items wait for #512); PR #412, 🔴 rules: Blue's
2026-12-03 answers (D-096 to D-101), a way to pause both routines for a night, and checklist
step 80's `credential.helper` line fixed for Windows PowerShell 5.1. No plan row becomes `DONE`
(summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-09
about 08:55 UTC, shows them merged on 2026-12-09 between 08:17 and 08:27 UTC).
The sweeper found no wait to clear: #365 and #402, which the `waits-for-merge` PRs wait for, are
still open (verified: GitHub's REST API, PR sweeper). #357 has nothing left to merge: #519
carried its whole change (verified: a test merge of `main` into it leaves no diff).

Before that: updated 2026-12-09 by the PR sweeper's first status PR of the day (covers main up to 4057640:
PR #535, fixes #522: from 2026-12-17, a sweeper fire outside its four default hours says so first
in its report and once a day in the status PR's TLDR, so a D-114 hourly schedule nobody set back
shows; PR #499, S78, with a 🔴 plan change (S78's row describes the worker-only `Stop` hook, S80's
row lists the wiring it adds): worker receipts reach the app through a worker-only `Stop` hook and
are checked before Mako sees them, workers get their own tool server with only `ask`, and a lane
watch counts every failed turn (one re-brief, never a third) and warns on long runs, failed tries
and usage resets without stopping anything; PR #529, fixes #502: AGENTS.md and the S67 row
describe the commander as the "Mako command tick" task on H1, wording only; PR #537, fixes #521: a
Video Scout stop on Windows that comes before the helper exits no longer hangs on a descendant
`taskkill /T` missed (2 s grace, then the pipes are dropped and the Logs tab says so); PR #531:
app/README.md brought up to date (no Vibe Kanban, `npm ci`, where the projects folder is changed);
PR #519, replacing Codex's #357: the user docs (README and seven guides) brought up to date with
`main`. No plan row becomes `DONE`: S78 (#499) stays `IN PROGRESS` until its "Done when" is checked
on evidence (summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API, read
2026-12-09 about 07:45 UTC, shows them merged on 2026-12-09 between 03:31 and 03:36 UTC).
The sweeper found no wait to clear: every PR the `waits-for-merge` PRs wait for (#365, #518, #402)
is still open, and #357 now conflicts with `main` because #519 carried its content (verified:
`git merge-tree` against `main` 4057640 and each open PR, PR sweeper).

Before that: updated 2026-12-09 (2026-12-08 Eastern) by the PR sweeper's fourth status PR of 2026-12-08 (covers main up to 297df6f:
PR #506, fixes #491: `cross-spawn` goes from 7.0.6 to 7.1.2 with its S75 pin (Dependabot's #445 was
closed as superseded); PR #490, S77, with a 🟡 small plan change: the Composer's real dispatch
server, with every call checked in the main process (tiers, model rule, lane check, 3-agent count,
injection guard, pause all, sensitive paths) and reached only through a per-pane token on a named
pipe; it is built and tested but not yet wired into the app, which S80's row now carries; PR #514,
fixes #494: a Video Scout stop on Windows after the helper exited ends the run at once; PR #513,
🔴 rules: D-116 (self-running build lanes, building ahead two levels, bundles of up to 5 issues)
and D-114 (the sweeper hourly and runner override 8 until 2026-12-16) written into AGENTS.md,
docs/RUNNER.md and docs/SWEEPER.md; PR #507, fixes #477: the Reviewer's "diff ready" line reports
the saved file's real UTF-8 size; PR #511, fixes #509: CI runs the PowerShell suites four at a
time on GitHub Actions, every suite still runs and the 30-minute limit stays. No plan row becomes
`DONE`: S77 (#490) stays `IN PROGRESS` until its "Done when" is checked on evidence (summaries:
builder's reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-09 about 02:45 UTC,
shows them merged on 2026-12-08 between 22:46 and 22:54 UTC).
The sweeper found no wait to clear: #365, #402, #519 and #531, the PRs that others wait for, are
still open; it asked Blue on #412 about its new `main` conflict in docs/SWEEPER.md "Schedule"
(verified: `git merge-tree` against `main` 297df6f and each open PR, PR sweeper).

Before that: updated 2026-12-08 by the PR sweeper's third status PR of the day, second update (covers main up to a210e63:
PR #478, fixes #394 (LOW security finding): working and launcher folders must be local drive-letter
folders, and network and device paths are refused before the file system is read; PR #493, from
#270: Video Scout sends no process-tree kill to a helper that has already exited; PR #501, fixes
#290: AGENTS.md's stop lines now say how stopping works (pausing the routines is the stop; the
commander's tick task stops only the commander); PR #504, fixes #503: Mako says when a High pane
starts without Claude Code's auto mode (Claude Code drops it while the env scrub is on) and how to
reach it, the scrub stays; PR #505, part of #366 (MEDIUM security issue): the review-diff half,
git runs behind the Reviewer's review diff are hardened (#366 stays open for the branch-status
half). No plan row changes (summaries: builder's reading of each PR's TLDR; verified: GitHub's
REST API, read 2026-12-08 about 20:40 UTC, shows them merged on 2026-12-08 between 19:59 and 20:12
UTC).
The sweeper merged `main` a210e63 into #365 on 2026-12-08 about 20:35 UTC (one conflict, two
adjacent `require` lines in `app/main.js`, both kept) and cleared its wait for #478 (verified:
`git merge-tree` against `main` a210e63 and each open non-draft PR, #445 and #506, PR sweeper).

Before that: updated 2026-12-08 by the PR sweeper's third status PR of the day (covers main up to 9403e80:
PR #496, fixes #281 (its L6 item): the worktree scripts (`new-agent` and `remove-agent`, PowerShell
and Bash) check their own inputs, and `new-agent.ps1` reuses a folder only when Git lists it as this
repository's worktree on `agent/<task>`; PR #497, fixes #341: the launch command builder guards its
own opening-prompt input, a prepared fenced sandbox launches only once, and a builder failure hands
back the admission claim and shows in the Logs tab; PR #469, fixes #269: the renderer's content
security policy allows only what the app uses (connections only to the voice-model download hosts;
frames, plugins, `<base>` and form posts refused), and a blocked host is named in the Logs tab;
PR #495, fixes #473: the agent that opens a Codex claim issue locks it and checks the lock before the
hand-off, and Blue's lock step becomes a spot check; PR #486, fixes #196: token save and clear
refusals name their failed step once in the Logs tab, and the version gate says why it stayed
closed. No plan row changes (summaries: builder's reading of each PR's TLDR; verified: GitHub's
REST API, read 2026-12-08 about 19:45 UTC, shows them merged on 2026-12-08 between 14:15 and 18:55
UTC).
The sweeper merged `main` 9403e80 into #311, #365, #402 and #500 on 2026-12-08 about 19:40 UTC
(one conflict each, the script count in `app/dockview-default-path.test.js`, both sides kept: each
PR's count plus #269's CSP block logger) and cleared #402's wait for #469; #365 now waits for #478
only (conflict in `app/main.js`) (verified: `git merge-tree` against `main` 9403e80 and each open
non-draft PR, and local runs of the two affected test files, PR sweeper).

Before that: updated 2026-12-08 by the PR sweeper's second status PR of the day (covers main up to 7fb6b2d:
PR #455, S76: the Composer's append-only event log (intent written and synced before any side
effect; a torn or unreadable log is named and refuses new entries), the Claude half of the six-call
adapter plus Codex start and resume, and the data for the "this was running when Mako stopped"
card; no pane is started by this code yet; PR #321, S19: the control room (tab 2): a "needs you"
strip, F8 and a taskbar dot, silent toasts held in quiet hours, Pause all and Interrupt acting on
panes (one Esc each, nothing killed), stall watch in the pane header, and a cheat sheet; PR #403,
fixes #329: Remove refuses to delete a worktree with uncommitted, untracked or unpushed work, and a
test fails if Mako's code gains a local network listener not on its allow-list; PR #487: the
remaining licence-policy, Gemini IPC, navigation-guard and authority-documentation audit rows;
PR #460, S85, with a 🔴 small plan change (a row whose defence the threat model names swaps that
item's test in the same PR): the Composer's threat model with one test per item, model-free attack
tests, the offline replay with its pass-bar report, and a brain-tab smoke step in CI's E2E job;
PR #492, 🔴 rulebook and plan change, D-115: a Claude builder may "build ahead" on an open PR's head
as a `builds-ahead` draft, reviewed only on its own diff once that PR is on `main`. No plan row
becomes `DONE`: S19 (#321), S76 (#455) and S85 (#460) stay `IN PROGRESS` until their "Done when" is
checked on evidence (summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API,
read 2026-12-08 about 10:50 UTC, shows them merged on 2026-12-08 between 07:15 and 10:09 UTC).
The sweeper marked #469 (fixes #269, renderer CSP) ready on 2026-12-08 about 10:45 UTC: its blocker
#311 went back to draft (review cap reached), so the wait was cleared; #402 and #365 now wait for
#469 (verified: `git merge-tree` against `main` 7fb6b2d and each open non-draft PR, PR sweeper).

Before that: updated 2026-12-08 by the PR sweeper's status PR of the day, PR #489 (covers main up to b89c631:
PR #484, Dictate follow-ups: Dictate recovers from a recorder that stops on its own or never sends
its stop event, shows an empty recording, empty transcript or decode failure as a visible refusal,
the Whisper and Kokoro downloads get a revision setting (still unset), and a test keeps new
China-origin model names out of the speech code; PR #483, Video Scout follow-ups from #270 and #281:
model text is cleaned before it reaches a pane, standalone arguments are checked before any download
or paid call, downloader filter refusals and the two IPC timeouts are reported plainly, and long
videos keep speech at Whisper's 2-minute window boundaries; PR #485, fixes #475: the cross-process
admission race test races only the submissions and fails visibly if the race didn't happen (test
only); PR #481, refs #408: text boxes and drop-downs get a visible edge and a readable placeholder
in every theme (the label-colour part of #408 is left for the UI overhaul); PR #482, fixes #443: the
E2E smoke counts an unhandled rejection as a failure of the run, so its negative control no longer
crashes CI for the wrong reason. No plan row becomes `DONE` (summaries: builder's reading of each
PR's TLDR; verified: GitHub's REST API, read 2026-12-08 about 06:50 UTC, shows them merged on
2026-12-08 between 02:04 and 02:10 UTC).
The sweeper merged `main` b89c631 into #460 (conflict in `app/e2e/first-window-smoke.js` with #482;
both sides kept: #482's late-rejection handling and #460's brain-tab run name) and pushed a fix for
at-codex's P2 on #478 (an off-Windows test fixture; review run 3: no findings), on 2026-12-08 about
06:45 UTC (verified: `git merge-tree` against `main` b89c631 and local test runs, PR sweeper).

Before that: updated 2026-12-07 by the PR sweeper's second status PR of the day (covers main up to be78dd4:
PR #457, authority levels and log levels: Claude Code's explicit file grants are scoped, and the
Logs tab shows closed version gates and token-save failures (its TLDR reports, 🔴, that an
integration session pushed and opened a draft PR without being able to count its writes, a
deviation from hard rule 4); PR #480, the E2E smoke's cut check expects #457's authority tool lists,
which turned E2E smoke green again on `main` and every open PR; PR #474, refs #313: the all-day
runner's proposed stored prompt states Codex's pass as hard rule 9 does (with D-091's quota
exception), with a test that keeps every guardrail of the stored text (#313 closes once the text is
applied and read back); PR #465, the rest of the month-one lows (#164); PR #456, the first-window
smoke runs on a throwaway profile and checks parts of cut PC checks 97, 29 and 45 (issue #388),
largely overlapping S74's cut checks from #423; PR #458, S49's read-only study of T3 Code's dispatch
core (`docs/research/S49-T3-CODE-DISPATCH-STUDY.md`; the rest of S49 is still to build); PR #459,
Web Scout's Logs tab records the tool and tag of each fence refusal (#389 stays open until a run
shows why searches are refused), and 🔴 BLUE-CHECKLIST.md step 110 (re-deploy the fence hook and
restart Mako) is due, or the fenced panes won't start; PR #464, follow-ups from #228, #281, #286,
#314, #316 and #334 (settings refusals name the unknown key, credential-store cleanup logs a bounded
error code, the sanitizer recognises Unicode home folders); PR #466, the remaining low S38
hardening: Open Terminal refuses folders with shell-significant characters (#281 L7) and vault
setup refuses drive roots, network, device and mapped network paths (#270); PR #467, tests for
untested branches merged since 2026-12-01, which found one bug, filed as #477; PR #472, fixes #305:
docs/CODEX-BUILDER-LANE.md's not-verified rows filled from GitHub's records; PR #476, fixes #364:
the Page Reader requires the exact Chromium build its Playwright needs. No plan row becomes `DONE`
(summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-08 about
00:40 UTC, shows them merged on 2026-12-07 between 07:30 and 19:39 UTC).
The sweeper merged `main` be78dd4 into #482 and #478 (both conflicted with `main`: #482 in
`app/e2e/first-window-smoke.js`, both sides' additions kept; #478 in the export lists of
`app/launchers.js` and its test, both sides kept, checked by security-reviewer with no findings) and
into #481 (no conflict; it picks up #480's E2E fix), on 2026-12-08 about 00:45 UTC (verified:
`git merge-tree` against `main` be78dd4, PR sweeper).

Before that: updated 2026-12-07 by the PR sweeper's status PR of the day, PR #471 (covers main up to 002fec1:
PR #423, 🔴 plan change: new row S74 "Automated testing in 1.1" (D-103, a scope-freeze exception on
Blue's word): CI's Windows E2E job now runs scenarios covering the PC checks Blue cut on 2026-12-01
as far as a runner can (issue #388), each starting the real Mako dev copy in its own temporary
profile, the E2E job's time limit goes from 20 to 30 minutes, the App tests job installs the agent
roles with `sync-roles.ps1` first, and each covered cut step in BLUE-CHECKLIST.md gets a "Covered in
CI by S74" line (all stay cut and closed); part (b), a sandboxed test lane on a disposable Windows
machine, is designed in "S74 details" and built next, so S74 stays `IN PROGRESS (#423)`; PR #462,
🔴 plan change: the runner's `parallel_cap` goes from 1 to 4 (D-108), so the H1 commander can start
up to 4 runner fires at once, and checklist step 8 (Max 5x) no longer changes the cap; merged on
Claude's review alone under D-091; PR #468, Fix #274: Dictate and read-aloud load ONNX Runtime
from the installed packages instead of jsdelivr, the window's content security policy no longer
allows jsdelivr scripts, and the first-window smoke checks the runtime loads (check 7). No plan row
becomes `DONE` (summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API, read
2026-12-07 about 07:25 UTC, shows them merged 2026-12-07 01:36, 04:20 and 06:56 UTC, with all
checks green on #423's and #462's merged heads and on `main` b6a45b2).
The sweeper merged `main` b6a45b2 into PRs #402, #455 and #460 on 2026-12-07 about 06:45 UTC
(plan conflicts in #402 and #455; in #460 both sides' new CI steps kept, checked by
security-reviewer); #402 now waits for #321, and the waits of #455 and #460 on #423 and #454 are
over (verified: `git merge-tree` against `main` b6a45b2 and the open, non-draft PRs, PR sweeper,
2026-12-07 about 06:50 UTC). After #468 it merged `main` 002fec1 into #456 and #460 (both
conflicted in `app/e2e/first-window-smoke.js`); #469's conflict in the renderer's content
security policy carries `needs-blue` (verified: `git merge-tree` against `main` 002fec1, PR
sweeper, 2026-12-07 about 07:15 UTC).

Before that: updated 2026-12-06 by the PR sweeper's second status PR of the day, PR #454 (covers main up to 50232e8:
PR #437, S75, the Composer's contracts (the eight dispatch tools' schemas, the worker receipt,
refusal codes, the event-log record and the six-call adapter) and a stand-in MCP server over stdio
that answers each tool with fixture data and that the app never launches, with the MCP TypeScript
SDK 1.32.2 and zod 4.6.7 pinned exactly; PR #439, 🔴 plan change: Blue's later decisions of
2026-12-06 (D-105 to D-113): the brain comes first (new rows S89 and S90 after S48), the claim check
(S91) and injection defenses (S92 to S94) join 1.1 as scope-freeze exceptions, the OSS stocktake's
attack run and CI scanner become S87 and S88 (`NEEDS BLUE` for their row text), S60 is folded into
S28, S86 is one working day after the Brain day, and checklist steps 104, 105, 107 and 108 are
added; PR #440, two OSS records (basic-memory for the brain with a US-made embedding model, and
prompt-injection defenses; LLM Guard not adopted, a 🔴 builder's default Blue can overrule), with
rows proposed only; PR #444, S71, the one elephant-goldfish trial on docs/COMPOSER-V1.md, with its
write-up in docs/research/ and checklist step 106 for Blue's verdict on further use. S71 and S75 are
`DONE` (summaries: builder's reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-07
about 00:15 UTC, shows them merged 2026-12-06 23:43, 23:45, 23:45 and 23:49 UTC in the order #437,
#439, #440, #444, and all seven checks green on each of #437's and #444's merged heads). The sweeper
merged `main` 50232e8 into PRs #423, #411 and #402 on 2026-12-07 about 00:05 UTC (plan and checklist
conflicts only); #170 no longer waits for #437 but conflicts with `main` in its lockfile and carries
`needs-blue` (verified: `git merge` in a scratch checkout, PR sweeper, 2026-12-07 about 00:05 UTC).

Before that: updated 2026-12-06 by the PR sweeper's status PR of the day, PR #438 (covers main up to 8f20086:
PR #421, the H1 commander's tick reads the all-day runner and evening digest routines by their
fixed trigger IDs with RemoteTrigger `get` (not `list`, which shows only the newest 20 routines),
and a routine it can't find ends the tick with nothing started; step 80's narrowing check now says
"getting and running"; PR #419, Video Scout reads X (Twitter) video posts (added to 1.1 after the
freeze on Blue's word, D-102) and refuses a link on any other unsupported site in the launch dialog
instead of the pane vanishing; PR #414, a review diff refuses to leave out untracked files and names
them, and a Page Reader report that can't be read is told apart from one not written yet; PR #424,
🔴 plan change: Blue signed the Composer v1 scope (D-104), docs/COMPOSER-V1.md is the spec, S51 is
split into build rows S75 to S86 (S80 `NEEDS BLUE`, S86 Blue's acceptance), S50's prototype day is
folded into S86's acceptance, S71 is `READY`, and checklist steps 102 (set the safe phrase after
S79) and 103 (S86's two working days) are added; none of them marks a plan row `DONE` (summaries:
builder's reading of each PR's TLDR; verified: GitHub's REST API, read 2026-12-06 about 13:00 UTC,
shows them merged 2026-12-06 06:48, 08:31, 08:31 and 11:34 UTC in that order). The sweeper merged
`main` 8f20086 into PRs #170, #321, #365, #402 and #411 on 2026-12-06 about 12:50 UTC; #402 and
#321 now wait for #311 (`app/dockview-default-path.test.js`), and #170 no longer waits (verified:
`git merge-tree` against main 8f20086 and #311's head d832b28, PR sweeper, 2026-12-06 about 12:55
UTC).
Before that: updated 2026-12-05 by the PR sweeper's status PR of the day, PR #420 (covers main up to 97c3018:
PR #417, the aquarium no longer stays grey on H1 (Blue's step 55 test, 2026-12-03): a pane whose
status Mako can't see draws as a hollow creature with a "?" and its crew row says why, the tank
says when Claude status is off, and Needs you, Turn ended and Idle hold until the next event
instead of fading after 2 minutes (only Working still ages); step 55 now starts with checking the
toolbar says "Claude status: on", and is still unticked (verified: BLUE-CHECKLIST.md at 97c3018);
S20 stays `IN PROGRESS`; not a plan row (summary: builder's reading of PR #417's TLDR); verified:
GitHub's REST API, read 2026-12-06 about 00:45 UTC, shows it merged 2026-12-05 19:13 UTC). PRs
#402, #414 and #170 still conflict with main in `app/main.js` and carry `needs-blue` (verified:
`git merge-tree` against main b2837d2 and the PRs' labels, PR sweeper, 2026-12-06 about 00:40 UTC).
Before that: updated 2026-12-04 by the PR sweeper's second status PR of the day, PR #418 (covers main up to d666650:
PR #374, the CI test harnesses report every failure (the shell navigation test needs a clean
Electron exit; the Pester gate fails if no case ran or any case failed, was skipped, pending or
inconclusive; the feed-gemini child test drains both streams with a bounded wait); PR #330,
launchers and roles check their inputs and sources (#259, #264): each role pane gets its synced
definition through `--agents` (and a fenced role its hook through `--settings`), panes start only
in a repo, a worktree or a Mako sandbox, role files must be exact, and task names are refused, not
rewritten; step 94, the live Windows pane check #330's TLDR asked for before merging, is still
unticked on main (verified: BLUE-CHECKLIST.md at d666650);
neither is a plan row (summaries: builder's reading of each PR's TLDR); verified: GitHub's REST
API, read 2026-12-05 about 00:50 UTC, shows them merged 2026-12-04 19:36 and 19:38 UTC in that
order). Since #330 merged, PRs #402 and #414 conflict with main in `app/main.js` IPC code; both
carry `needs-blue` (verified: `git merge-tree` against main d666650 and the PRs' labels, PR
sweeper, 2026-12-05 about 00:50 UTC).
Before that: updated 2026-12-04 by the PR sweeper's status PR of the day, PR #416 (covers main up to 6a6765b:
PR #407, Video Scout's "Analysis focus / instructions" box is styled like the dialog's other
inputs in every theme, and its only limit is the enforced 2,000 characters (the `maxlength="4000"`
is gone); Blue reported on 2026-12-03 that he couldn't see the box; PR #372, four Windows CI audit
rows (the real FFmpeg test is required in CI with a pinned, SHA-256-checked FFmpeg; Pester 3.4.0
pinned; every Pester suite timed; CI now depends on those two pinned downloads); PR #415, Firefox
presets error-handling follow-ups from #221 (discovery keeps looking after a read error, distinct
refusals, an absent optional presets file lists zero presets); none of them is a plan row
(summaries: builder's reading of each PR's TLDR); verified: GitHub's REST API, read 2026-12-04
about 06:40 and 07:00 UTC, shows them merged 2026-12-04 06:37 to 06:40 UTC in that order).
Before that: updated 2026-12-03 by the PR sweeper's second status PR of the day, PR #409 (covers main up to f4f6764:
PR #404, the aquarium test harness answers the pane-id call from #325, which fixes #401 (`main`'s
"App tests (Windows)" check is green again; test harness only, not a plan row; summary: builder's
reading of PR #404's TLDR); verified: GitHub's REST API, read 2026-12-04 about 00:25 UTC, shows it
merged 2026-12-03 19:32 UTC, issue #401 closed, and all 7 checks green on `main` at f4f6764).
Before that, the same PR covered main up to 5be1651:
PR #323, the main process starts its helper programs (PowerShell, taskkill, Git, VS Code and the
rest) by full path without a shell, and reports a missing one (#258, #275); PR #325, PTY start-up
options, main-issued pane IDs and input checks (#262, #263, #268); PR #322, S20's aquarium tab MVP
(S20 stays `IN PROGRESS`: Blue's look on H1, checklist step 55, his 2 working days and the old
layout's removal remain); only #322 is a plan row (summaries: builder's reading of each PR's TLDR). After these three merged, `main`'s "App tests
(Windows)" check failed (issue #401; fixed by PR #404, above); verified: GitHub's REST API, read
2026-12-03 about 18:45 UTC, shows them merged 2026-12-03 07:08 to 07:49 UTC in that order, and that
check failing on `main` at 5be1651).
Before that: updated 2026-12-03 by the PR sweeper's status PR of the day, PR #400 (covers main up to 9d77f19:
PR #361, the account guard recognises a push spelled through a git alias (#337); PR #348, Library
refresh races (audit rows; one scan at a time); PR #398, Video Scout scripts and follow-ups (four
audit rows); PR #397, PowerShell tests that can't fail (four test-audit rows); PR #370, behaviour
tests instead of source-text checks (three test-audit rows); PR #399, Video Scout's duration probe
no longer hangs on Windows (every child gets a closed stdin; the cause of checklist step 100's
refusals, builder's reading of PR #399's TLDR); none of them is a plan row; verified: GitHub's REST API, read 2026-12-03 about 06:50
UTC, shows them merged 2026-12-03 02:01 to 02:04 UTC in that order).
Before that, it carries PR #396's update, which it replaces, never merged:
updated 2026-12-02 by the PR sweeper's third status PR of the day (covers main up to b38a3e6:
PR #371, test suites can't pass without asserting (audit rows); PR #354, Codex's test-suite audit
(ten test gaps on `main`); PR #350, the Quick Links editor waits for its data (audit rows); PR
#391, the 12 plan rows that waited only on a cut PC check marked `DONE` (D-095, Blue: "Yes, mark
done"); PR #378, merge-history parser and diagnostics follow-ups (#288); PR #331, the month-one
low follow-ups (#164; pane IDs now survive a renderer reload, with Blue's answer 8 on #332's
conflict); PR #373, the four plan-sync CI audit rows; PR #289, S67's commander on H1 (standing
prompt and set-up; S67 stays `IN PROGRESS` until Blue sets it up on H1, checklist step 80);
verified: GitHub's REST API, read 2026-12-02 about 18:40 UTC, shows them merged 2026-12-02 08:25
to 16:27 UTC in that order).
Before that: updated 2026-12-02 by the PR sweeper's second status PR of the day, PR #393 (covers main up to 6bb4906:
PR #347, settings read failures refused visibly and one process per profile owns session records
(audit rows); PR #319, Video Scout's Gemini and download hardening (Gemini CLI signs in with
`GEMINI_API_KEY` only, tools denied, minimal child environment, native executables only); PR #306,
S72's E2E smoke test on Windows runners, which completes S72; PR #390, the PC-check rule (D-095:
16 PC checks cut, 6 kept) and AGENTS.md naming the sweeper's Job E; verified: GitHub's REST API,
read 2026-12-02 about 08:15 UTC, shows them merged 2026-12-02 07:30 to 07:33 UTC in that order).
Before that: updated 2026-12-02 by the PR sweeper's status PR of the day, PR #392 (covers main up to b62f66b:
PR #385, docs/SWEEPER.md carries every rule of the sweeper's stored prompt (Job E stays broad,
Blue, 2026-12-02); PR #351, scripts report failure through their exit code (four audit rows);
PR #333, plain Node branch tests across 62 main-process modules; PR #346, dependency patch and
minor updates (the Page Reader's Playwright pins, checklist step 98); PR #349, controlled-run
admission (three audit rows); PR #386, checklist ticks for PC checks 88, 90, 91 and 96 (step 89
half done) and the `npm ci` line; none of them is a plan row; verified: GitHub's REST API, read
2026-12-02 about 06:50 UTC, shows them merged 2026-12-02 05:36 to 05:56 UTC in that order).
Before that: updated 2026-12-01 by the PR sweeper's third status PR of the day, PR #384 (covers main up to b74fdf5:
PR #382, usage fixes for the Claude routines (the PR sweeper's change-check and 6-hour schedule,
Plan sync twice a day, the all-day runner kept off); not a plan row; verified: GitHub's REST API,
read 2026-12-01 about 22:15 UTC, shows it merged 2026-12-01 19:44 UTC). Before that: updated
2026-12-01 by the PR sweeper's second status PR of the day, PR #381 (covers main up to 115c785:
PR #376, Codex's follow-up on safe error codes (the Gemini key IPC refusal comment, #248; seven
other rows deferred); PR #377, Codex's follow-up on the licence checker and notices (the app
README's vendor layout and the TTS comment, #168; the other rows deferred); neither is a plan row;
verified: GitHub's REST API, read 2026-12-01 about 17:15 UTC, shows them merged 2026-12-01 16:24
and 16:25 UTC in that order). Before that: updated 2026-12-01 by the PR sweeper's status PR of
the day, PR #380 (covers main up to 8c13978:
PR #369, `npm test` discovers the app's test files (`app/run-tests.js`) instead of a list in
`app/package.json`; PR #335, S38's low-severity hardening (explicit renderer sandbox, no
webviews; Blue's restart check is checklist step 97); neither is a plan row; verified: GitHub's
REST API, read 2026-12-01 about 12:50 UTC, shows them merged 2026-11-29 16:01 and 16:02 UTC in
that order). It also carries PR #379's update, which it replaces, never merged:
updated 2026-11-29 by the PR sweeper's status PR of the day (covers main up to 6203b82:
PR #356, startup wiring and preference saves (audit rows 10, 27 and 28); PR #355, Codex's audit
of unfiled follow-ups (`docs/audits/followups-2026-11.md`); PR #353, launch dialogs keep their own
options (four renderer audit rows); PR #344, Pester coverage for `scripts/`; PR #332, app
follow-ups from the S39 proof replay (issue #196, part); none of them is a plan row; verified:
GitHub's REST API, read 2026-11-29 about 06:50 UTC, shows them merged 2026-11-28 07:04, 07:05,
07:06, 07:07 and 07:10 UTC in that order). It also carries PR #375's update, which it replaces:
updated 2026-11-28 by the PR sweeper's status PR of the day (covers main up to 4a879f1:
PR #308, S56's five renderer state bugs (#234 to #237 and #239), which completes S56 with #307;
verified: GitHub's REST API, read 2026-11-28 about 07:10 UTC, shows it merged 2026-11-28 02:46
UTC). Before that: updated 2026-11-27 by the PR sweeper's third status PR of the day, PR #368
(covers main up to 365dd26:
PR #352, Codex's CI audit; PR #359, Video Scout's Logs copies only the exact usage line (#358);
verified: GitHub's REST API, read 2026-11-27 about 17:15 UTC, shows them merged 2026-11-27 16:17
and 16:18 UTC in that order). Before that: updated 2026-11-27 by the PR sweeper's second status PR
of the day, PR #367 (covers main up to c50b569:
PR #302, S69's Trail of Bits patterns in security-reviewer; PR #315, account guard line endings
and PowerShell deny rules; PR #288, S62's tree and merged-work history data; PR #327, the fence
hook's page-reader host rule; PR #339, D-091 and D-092 in the rules (Claude's review alone while
Codex's quota is out; Claude fixes every Codex PR); PR #307, S56's audio bugs; PR #310, fix #210
(the 3 install scripts); PR #314, fix #249 (secure.json refuses instead of overwriting); PR #316,
one trusted-sender check on every IPC handler; PR #324, the account guard's remaining command
forms and work budget; PR #326, authority levels match the docs; PR #334, terminal clipboard,
paste and links; PR #360, Quick Links refuses every Unicode bidi control (#340); PR #343, renderer
module tests; PR #362, checklist step 90's duplicate renumbered to 96; verified: GitHub's REST
API, read 2026-11-27 about 15:50 UTC, shows them merged 2026-11-27 05:11 to 15:37 UTC in that
order). Before that: updated 2026-11-27 by the PR sweeper's status PR #338 (covers main up to d664229: PR #317, Codex's
main-process and scripts audit; PR #318, Codex's renderer audit; PR #286, S46's session hygiene;
PR #287, S47's Symvibe OSS record; verified: GitHub's REST API, read 2026-11-27 about 05:15 UTC,
shows them merged 2026-11-26 23:42 UTC to 2026-11-27 05:10 UTC in that order). Before that:
updated 2026-11-26 by the PR sweeper's second status PR of the day, PR #328, never merged, its
edits carried here (covers main up to 0baa0cd:
PR #312, the runner record for issue #304, merged 2026-11-26 18:42 UTC (verified: GitHub's REST
API, read 2026-11-26 about 23:40 UTC); before it, up to 1136f88: PR #303, the checklist cleanup; PR #301, D-090 in the rules; PR #300, S68's re-pins; PR #283, S66's
shared navigation; PR #208, S53's AgentPlayback record; verified: GitHub's REST API, read
2026-11-26 about 18:45 UTC, shows them merged 2026-11-26 06:59 to 07:05 UTC in that order). Before
that: updated 2026-11-26 by the PR sweeper's status PR #309 (covers main up to 0a5702c: PR #254, S38's full
security check; PRs #291, #293 and #292, Codex's lane widened to sensitive work; PR #230, S54's
Claude video analysis; PR #294, Blue's open-source verdicts and rows S68 to S72; verified: GitHub's
REST API, read 2026-11-26 about 05:45 UTC, shows them merged 2026-11-25 08:51 UTC to 2026-11-26
03:45 UTC in that order). Before that: PR #285 (status 2026-11-25, never merged; its edits are
carried here) covered main up to 28c7e18: PR #225, the PR
sweeper and its rules; PR #255, S45, updated this file itself; verified: GitHub's REST API,
read 2026-11-25 about 06:50 UTC, shows #257, #255 and #225 merged in that order at 06:29 to 06:31
UTC, and #282 before them at 06:13 UTC. Before that: updated 2026-11-24 by PR #230 (S54: Claude Code option in Video Scout, rebuilt to Blue's approved design, pending review and PC check). Before that, updated 2026-11-24 by PR #257 (status: plan rows and this file after the merges of 2026-11-23 and
2026-11-24; "2026-11-24 (status PR #257)" under Next). Before that: updated 2026-11-23 by PR #206 (S52 HyperFrames vetting, sandbox render and Blue's conditional FORK
verdict; review fixes pushed by a Claude cloud session on Blue's ask). Before that: updated 2026-11-24 by PR #209 (S48's OSS record, docs/decisions/OSS-memory.md, with Blue's
verdict: PROTOTYPE an isolated Open Second Brain subset, PATTERN-MINE ai-memory and GBrain; step 68
ticked). Before that: updated 2026-11-24 by PR #241 (S56 no longer marked Sensitive in the plan; its 9 bug issues, #232
to #240, were opened the same day). Before that: updated 2026-11-23 by PR #223 (S61: the 1.1
schedule and Blue's answers on it). Before that:
updated 2026-11-21 by PR #212 (Blue's decisions of 2026-11-16 to 2026-11-21: the scope freezes on
2026-12-01, a Codex pane in 1.1, the Composer prototype dates, new rows S63 to S65). Before that:
updated 2026-11-18 by PR #204 (Blue's answers to PR #195's questions: S48 split, A10 and A11
placed, Dependabot alerts and security updates for Blue to turn on, step 65). Before that: updated
2026-11-17 by S36: Electron pinned to 42.11.16, audit re-read;
Blue's voice check (step 15) remains pending. Before that: updated
2026-11-17 by PR #195 (Blue's answers to PR #173's five questions), and before that on
2026-11-16 by the Mako 1.1 decision-sheet plan change (PR #173, merged 2026-11-17), which changed the
"Right now" and "Next" sections where the sheet touches them and nothing else. Before that: updated
2026-11-05 by the all-day runner's status PR for 2026-11-05, for the one PR merged since
the 2026-11-04 status PR (#165): #166 (merge order). Before that, the 2026-11-04 status PR (#165)
covered #130 (S15), #146, #147, #140, #155 (S33), #152 (S31), #153, #157 (S34) and #154 (S32);
#158 to #160 merged just before it (2026-11-05 00:00 to 00:02 UTC).
Also updated 2026-11-24 by PR #282 (Blue's decisions D-084 to D-086: default go, short
colour-coded TLDRs, and the commander on H1; a plan change; "Right now" below).
Only the PR sweeper's status PR edits this file (AGENTS.md "The shared brain";
[docs/SWEEPER.md](docs/SWEEPER.md), Job D).

## Right now

- **Your next steps:** [BLUE-CHECKLIST.md](BLUE-CHECKLIST.md), starting with its "Do next" box.

- **Default go, short TLDRs and the H1 commander (PR #282, a plan change; Blue, 2026-11-24,
  docs/DECISIONS.md D-084 to D-086):** once Blue merges it, build work no longer waits for his go:
  builders take the recommended default, put open questions in the PR, and stop for him only on
  spending or new accounts, credentials, deleting things, taste calls, sensitive work the task
  didn't cover and blockers after 3 tries (AGENTS.md "Deciding without asking"). S46, S47 and S62 move from `HOLD (Blue)` to `READY` (they still wait for S14);
  PR #253 (open; not verified until it merges) records Blue's go on the UI and sets S14 in
  progress and S66 and S18 to S20 `READY`. Every PR's TLDR starts with a short
  colour-coded block for Blue (🔴 🟡 🟢, Claude's own decisions marked 🤖). A local "Mako command"
  chat on H1 is to run the build and send Blue the evening merge list in merge order (new row S67,
  `READY`; Blue sets it up, checklist step 80); Mako main, the laptop chat, becomes the watcher. A
  proposal of Claude's, for Blue to check: one small last fix of one medium finding and one extra
  review run past the run cap, instead of stopping as "needs Blue".

- **The PR sweeper (PR #225, merged 2026-11-25, verified as above; Blue approved it on 2026-11-23, docs/DECISIONS.md
  2026-11-23):** a Claude routine, "Mako PR sweeper". Since PR #382 (merged 2026-12-01), docs/SWEEPER.md
  "Schedule" sets it to fire every 6 hours (1:37, 7:37, 13:37 and 19:37 Eastern), hourly only on
  days Blue says are busy (through 2026-12-16 Eastern it fires hourly at :37 whether or not Blue says
  "busy": D-114, PR #513, merged 2026-12-08; docs/SWEEPER.md "Schedule" records the routine read
  back on 2026-12-08 about 21:35 UTC as `CRON_TZ=America/New_York 37 * * * *`), never on a push to
  `main` (Blue removed that trigger on 2026-11-28), and
  every fire except the daily 1:37 full sweep first runs a change-check and stops at once when
  nothing changed in the last 6 hours 20 minutes; the short prompt, change-check included, is
  applied as of 2026-12-02, and the schedule's read-back is below. It merges `main` into conflicting `claude/` PRs and, since PR #339 (D-092, merged 2026-11-27),
  every conflicting `codex/` PR too, fixing Codex's PRs itself instead of asking Codex, clears
  `waits-for-merge` waits, opens PRs for Codex branches that have none and reviews them, and keeps
  this file current through one status PR a day. Its instructions are
  [docs/SWEEPER.md](docs/SWEEPER.md). Blue's part: checklist step 70 (about 5 minutes: turn on its
  notifications; its push-trigger part was withdrawn by PR #382). PR #384's fire (2026-12-01 about 22:09 UTC,
  outside the 6-hour times) still ran the older long prompt (verified then by that fire's own prompt text, PR #384's TLDR). PR #385 (merged 2026-12-02) makes docs/SWEEPER.md carry every
  live rule of the stored prompt, Job E (moving PRs whose builder has ended through review to ready)
  included, and keeps the dropped sentences in the record docs/SWEEPER-STORED-PROMPT-2026-12-01.md.
  PR #392's fire (2026-12-02 06:37 UTC) ran the short prompt (verified: the fire's own
  prompt text). The hourly read-back recorded in docs/SWEEPER.md (2026-12-08) replaces the earlier
  "not verified" note on its schedule; after 2026-12-16 the daily main chat sets the 6-hour schedule
  back and records that read-back there.
- **Video Scout (S54, PR #230, merged 2026-11-26):** Claude Code analyzes a YouTube or Vimeo video from frames
  sampled at scene changes (at least one every 10 seconds, near-duplicates dropped, 640 px or 1280 px
  in detail mode, at most 120 frames with batching) and an on-device Whisper transcript, using
  Claude.ai subscription sign-in, after an estimate the user can cancel (Blue's design, D-065).
  Reviewed by Claude and Codex before the merge (builder's reading: the PR's TLDR; not re-checked
  here); the real-video PC check (step 73) was cut by Blue on 2026-12-01 (D-095). PR #319 (merged
  2026-12-02) hardens the Gemini route and downloads: the Gemini CLI signs in with
  `GEMINI_API_KEY` only (a cached Google sign-in no longer works for it), every model tool is
  denied, yt-dlp and Gemini get a minimal environment (no proxy or `PATH`), and only native `.exe`
  launchers are accepted.
- **Codex's lane (PRs #291, #293 and #292, merged 2026-11-25; Blue, 2026-11-25, docs/DECISIONS.md):**
  Codex may build any plan row or issue Claude could, sensitive ones included, through the normal
  hand-off. Claude keeps the UI rows (S66, S18 to S20), the Composer's dispatch tools and the rules
  and checks that judge Codex's own PRs (docs/CODEX-BUILDER-LANE.md item 1).
- **Open-source verdicts and rows S68 to S72 (PR #294, merged 2026-11-26; a plan change; Blue,
  2026-11-25):** step 82 is ticked (all 314 ECC rows have his verdict). New rows: S68 re-pins
  SkillSpector and Obsidian Skills, S69 pattern-mines Trail of Bits skills into `security-reviewer`,
  S70 one claude-security trial scan (Blue starts it, checklist step 85), S71 one elephant-goldfish
  trial on the Composer spec, S72 an E2E smoke test on Windows runners.
  S71 is done (PR #444, merged 2026-12-06): the trial ran on docs/COMPOSER-V1.md; its write-up is
  docs/research/S71-elephant-goldfish-trial.md, with a blank for Blue's verdict (checklist step 106).
  S72 is done (PR #306, merged 2026-12-02): the "E2E smoke (Windows)" CI job starts Mako with
  Playwright's `_electron.launch` and checks its first window loads; verified: its check runs
  failed on the planted break (`15f87ad`) and passed on the revert (`c3af315`, 1 min 47 s) and on
  the merged head (`fadb050`). Making it a required check is Blue's (repository settings).
- **PC checks (PR #390, merged 2026-12-02; Blue, 2026-12-01, D-095):** a PR adds a PC check for
  Blue only when a failure would be hard to undo or it covers a security, credential or merge
  guard, and no automatic test (S72's smoke test included) can cover it (AGENTS.md "PC checks").
  The 16 checks Blue cut are closed in BLUE-CHECKLIST.md as "Cut by Blue, 2026-12-01 (D-095)",
  never as passed; steps 94, 95, 78, 69, 65 and 70 are kept. The cut steps are 15, 29, 38, 39, 40,
  41, 44, 45, 48, 73, 74, 76, 79, 81, 83 and 97: wherever a bullet below still names one of them
  as a check Blue has to do, it is cut, not pending, and no agent asks Blue for it again. Plan rows that waited only on a cut
  check are marked done by PR #391 (merged 2026-12-02; verified: GitHub's REST API).

- **Procedural asks go to agents (PR #301, merged 2026-11-26; Blue, 2026-11-25, D-090):** agents
  no longer ask Blue procedural questions on PRs (one more push or run, finishing after the review
  cap, OSS verdicts and taste calls with a recommendation, Codex-pass gaps, failed CI rounds); they
  take the recommended default, mark it 🤖 in the TLDR, and his merge approves it. Merges, review
  approvals, credentials, spending, deletes and his PC steps stay his (AGENTS.md "Deciding without
  asking").
- **Checklist cleanup (PR #303, merged 2026-11-26):** BLUE-CHECKLIST.md opens with "Open for Blue,
  by when", one short list of what is still his; steps done, superseded or moved to agents are
  ticked, struck or re-labelled there.
- **Shared navigation (S66, PR #283, merged 2026-11-26):** the three-tab layout (brain, control
  room, aquarium) behind a setting, the Ctrl K palette and the one Settings page are on `main`. Its
  PC check (checklist step 81) was cut by Blue (D-095), so S66 is DONE (#283) since PR #391 (merged
  2026-12-02).
- **S68 done (PR #300, merged 2026-11-26):** the pin-and-scan scanner is SkillSpector 2.13.7
  (commit `c323ad4`, Apache-2.0, `--no-llm` only) and Obsidian Skills is 1.2.3 from
  `obsidianmd/obsidian-skills` (commit `a53f591`, MIT); verified: docs/decisions/OSS-ecc.md and
  docs/decisions/OSS-obsidian-skills.md on `main` record both pins and audits, and BLUE-CHECKLIST.md
  step 31 names the new source and pin. The Obsidian Skills scan was partial, so its result is
  not a pass, and the plugin install from the new source waits for Blue's word on PR #300 (step 31).
- **S53 done (PR #208, merged 2026-11-26):** AgentPlayback is vetted and recorded in
  docs/decisions/OSS-agentplayback.md with Blue's verdict, PATTERN-MINE; no build.
- **Codex's November audits (PRs #317 and #318, merged 2026-11-26 and 2026-11-27):**
  `docs/audits/codex-main-2026-11.md` (main process and scripts) and
  `docs/audits/codex-renderer-2026-11.md` (renderer) list findings on `main` at `1136f88`, each
  with severity and a fix idea; security rows give a title and severity only. Codex PR #336
  (issue #329, confirm before removing a worktree), open as of 2026-11-27 05:15 UTC, takes the main
  audit's first high row (verified: GitHub's REST API for #336 and #329, and the audit's line 9).
  PR #352 (merged 2026-11-27) adds `docs/audits/codex-ci-2026-11.md`, the CI workflow audit at
  `1b23fc8`, in the same form. PR #359 (merged 2026-11-27) fixes the renderer audit's security row
  "Video Scout log handling" (medium; issue #358, closed; verified: GitHub's REST API for #358).
  On 2026-12-02, PR #351 fixed four main-audit rows (scripts report failure through their exit
  code), PR #349 the three controlled-run admission rows Codex was asked to fix, and PR #333 added branch tests across 62
  main-process modules. PR #347 (merged 2026-12-02) fixes the settings and session-record rows: a
  broken settings.json stops boot visibly instead of being replaced with defaults, and only one
  Mako process per profile owns session records.
  On 2026-12-03, PRs #348 and #398 fixed the Library refresh and Video Scout audit rows, and PRs
  #397 and #370 the PowerShell and behaviour-test rows of the test-suite audit (#354).
- **Session hygiene (S46, PR #286, merged 2026-11-27):** every recorded Claude session has an
  owner, a state and a "done when"; finished sessions archive themselves; the Terminals tab shows
  a once-a-day list of sessions idle 3 days or more. Its PC check (checklist step 83) was cut by
  Blue (D-095), so S46 is DONE (#286) since PR #391 (merged 2026-12-02).
- **Symvibe record (S47, PR #287, merged 2026-11-27):** `docs/decisions/OSS-symvibe.md` records
  the builder's defaults under D-090 (crew presets BUILD FRESH, goal-stopping loops ADOPT, branch
  status BUILD FRESH), which the merge approved; checklist step 84's done-when is met by that merge
  (not yet ticked). No code yet, so S47
  stays READY for its build.

- **Release: Mako 1.0.0 is released.**
  - Tag `v1.0.0` was created on 2026-10-18 at `main` commit `37009eb`, which includes the
    Electron-binary fix (PR #33, landed on `main` through PR #34).
  - Before tagging, on Blue's PC: `npm ci` restored Electron's binary by itself, and Mako opened from
    the desktop shortcut showing `Mako 1.0.0 · main@37009eb`.
  - The GitHub release is "Mako 1.0.0", from docs/RELEASE-NOTES-1.0.md.
- **Mako 1.1 scope is signed (PR #173, a plan change):** Blue signed his Mako 1.1 decision sheet on
  2026-11-16 ("Go: record everything ticked in docs/DECISIONS.md and the plan-change PR. Open items
  stay open."). His decisions are in [docs/DECISIONS.md](docs/DECISIONS.md), 2026-11-16, and the plan
  follows them in [docs/PLAN-1.1.md](docs/PLAN-1.1.md) "Mako 1.1 scope".
  - **What 1.1 is:** an item is in when the UI overhaul needs it, or it lets sessions run unattended
    for about 5 hours, or it is a known fix or security gap. The scope is frozen: new ideas go to the
    1.2 queue. 1.1 is done when every 1.1 item is done and the token audit and the sanitizer test
    pass. The target is 2027-01-15, with all of 1.1 within 60 days of 2026-11-17 and a pace
    checkpoint on 2026-12-20; nothing is cut for it (Blue, 2026-11-22; it was about 2026-12-13 to
    2027-01-13).
  - **Main focus: the Composer.** Mako, the shark, is the conductor, in a Claude Code pane. **2026-12-06
    (PR #424):** Blue signed its v1 scope (D-104); docs/COMPOSER-V1.md is the spec and S51 is split
    into build rows S75 to S86, with S50's prototype day folded into S86's acceptance. S75, the
    contracts and stand-in server, is done (PR #437, merged 2026-12-06). **2026-12-06 (PR #439):** the
    brain comes first, over everything (S89 and S90 after S48), and the claim check (S91) and
    injection defenses (S92 to S94) join 1.1 as scope-freeze exceptions (D-105 to D-113). Before that,
    its v1 scope was being written in a separate chat, and the pre-build studies (S49) and a one-day
    prototype (S50) came first. **2026-11-21:** the practice
    test is on 2026-11-22 and prototype day (3 to 5 real tasks) on 2026-11-23, either a day later if
    Claude Max isn't active yet; the re-scout's agreed scope changes are in S49 and S51, and the
    scope freezes on 2026-12-01 (docs/DECISIONS.md, 2026-11-21).
  - **Three tabs:** the shared navigation first (S66, split from S18 on 2026-11-22), then the
    brain (S18), the control room (S19) and the aquarium MVP (S20) in parallel on top of it. Claude
    builds and Codex reviews; S17 is done (Shark A). **2026-11-24:** S61 merged (PR #223) and Blue
    said go on the UI (checklist step 18). PR #253 adds S14's brief, `docs/DESIGN-BRIEF-1.1.md` (the
    three tabs, the look, the shark, the test plan, and 18 questions for Blue, each with a default),
    and sets S66, S18, S19 and S20 to `READY`; merging it releases them (S66 first). The brief moves
    the pieces every tab shows (top bar, emblem rail, the shared In-focus card) into S66.
  - **New rows S36 to S60**, among them three small security items first (Electron 42.11.16, the
    account guard's PowerShell gap, one full security check), ECC in 3 PRs (S39 to S41), a rulebook
    update for AGENTS.md (S42), the release row (S59) and the role-file rewrite (S60). Nothing in AGENTS.md, `CLAUDE.md` or
    `.claude/` changed in PR #173. S39 (PR #174, merged 2026-11-17) added the four pre-ready
    reviewers. **S42 (PR #242, merged 2026-11-24):** AGENTS.md carries the decision sheet's rules:
    certainty labels, a cap of 2 runs on docs-only PRs (5 otherwise), the model rule, the clarified
    China-origin rule, the scope freeze on 2026-12-01, Claude builds the UI, Codex PR reviews only
    from a Claude cloud session, the merge sitting and PC-check evenings, and Dependabot PRs' review
    (issue #205). S40 (PR #256, merged 2026-11-24, verified: GitHub's REST API, read 2026-11-26) ranks reviews CRITICAL, HIGH, MEDIUM, LOW.
  - **The 1.1 schedule (S61, PR #223):** [docs/SCHEDULE-1.1.md](docs/SCHEDULE-1.1.md), adopted:
    Blue merged that PR on 2026-11-24: the UI gate (about 2026-11-28 to 2026-12-02), the Composer and tab chains,
    a main-case release of about 2026-12-18 to 2027-01-05 against the 2027-01-15 target, and the
    2026-12-20 checkpoint. Blue's answers of 2026-11-23 (docs/DECISIONS.md): step 58 by 2026-11-27 (before it if ahead),
    Mako's main chat keeps the Claude lanes full, and if the checkpoint says behind, the date slips
    and only pop-out windows may move to 1.2. Then his go on the UI (step 18) releases the UI rows.
  - **Blue's new steps:** checklist steps 54 to 63 (the H1 setup day first; step 62 is done).
    Step 28 is closed and step 10 is dropped.
  - **Nothing from Blue's sheets is open:** he answered the 14 items the sheet left open the same
    day (docs/DECISIONS.md, 2026-11-16, "Follow-up answers"), among them the definition of
    CRITICAL, subagents on by default with a cap of 3, and a "pause all" button.
- **Full security check (S38, PR #254, run 2026-11-24, merged 2026-11-25):** one read-only check of every sensitive
  area in AGENTS.md on `main` at `b99e377` (builder's reading: one `security-reviewer` pass per
  area plus the builder's own checks; PR #254 lists the areas covered). Public text gives titles and
  severities only (docs/DECISIONS.md 2026-11-21, item 7). The details went to Blue in the S38
  session's final message (not verified: Blue confirms he has them when he does step 78). New
  findings: 1 high (#258), 11 medium (#259 to #269) and 16 low (15 hardening items and 1 question
  for Blue; checklist issue #270) (verified: the issues on GitHub, 2026-11-24). Known issues #85,
  #249 (since fixed by PR #314, merged 2026-11-27) and #252 still hold (builder's reading: the code they name is unchanged on `b99e377`; not
  re-tested). Nothing was fixed in that PR: each fix comes in its own PR with a neutral title. #265
  needs a repository-settings change only Blue makes (BLUE-CHECKLIST.md step 78), and some findings
  need a check on his PC (step 79).
- **Plan:** 1.1 month-one plan approved with that merge: [docs/PLAN-1.1.md](docs/PLAN-1.1.md).
  - **UI sessions on hold, Composer research planned (approved with the PR #48 merge; updated by
    the 2026-11-16 bullet above):** S14
    and S17 to S20 are `HOLD (Blue)` until Blue says go (checklist step 18). S16 becomes "Composer
    research (includes the Dodaios trial)", ending in `docs/decisions/OSS-composer.md` and Blue's
    verdict (step 19); Composer build sessions and workflow automations come in a later plan change.
    S21 (logo) is IN PROGRESS: PR #133 (B2 shark, picked 2026-10-28) merged 2026-10-29; S21 is
    done once Blue checks the taskbar icon (checklist step 45).
- **GoHighLevel lead pipeline (plan change merged in PR #119 on 2026-10-24):** new S29 ranks
  every Florida marina from the official Google Places API (a new paid Google Cloud account, Blue's
  to confirm; checklist step 33), new S30 writes a personal email opener for each, and Blue sends
  them from HighLevel in approved batches of about 20; S24's read-only workflow becomes a reply/lead
  watcher (a separate scheduled task, 7:30 AM to 8:00 PM Eastern, notifying only on news; step 34
  first). Marina and lead data stay in the private repo `ABlueAI/mako-business`. S29 and S30 are
  `HOLD (Blue)` until he starts them; S29 also waits on step 33, and the watcher on step 34.
- **Runner work added (plan change merged in PR #147 on 2026-11-04):** after S15, nothing on the
  plan was `READY` for the runner, so a plan change adds S31 (PC-check fixes), S32 (1.1 gap audit),
  S33 (Plan sync guard) and S34 (PR reviewer research). All four merged on 2026-11-04: S31 (#152),
  S32 (#154), S33 (#155) and S34 (#157); PR #153 added the account guard the same day (Guardrails
  below). Blue moved step 17's token audit to the
  end of 1.1 (push protection is already on) and stays on Pro until the UI work runs usage up
  (docs/DECISIONS.md, 2026-11-03).
- **Claude plan:** Pro. The Max 5x upgrade is pushed back "until 11/19 or until usage begins
  flowing" (Blue, 2026-11-15, docs/DECISIONS.md 2026-11-16; before that, when the UI work runs
  usage up; checklist step 8, not ticked on `main` as of 2026-11-16). The runner's cap was
  `parallel_cap: 1` until PR #462 (merged 2026-12-07; D-108) set it to 4, which step 8 no longer
  changes.
- **CI and dependencies (S02, done in PR #45):** every GitHub Action is pinned to a commit SHA, and both
  Windows checks were confirmed as required on `main` (ruleset `protect-main`, read 2026-10-19).
  S36 pins Electron to exactly 42.11.16, fixing GHSA-jr5w-w6x2-84p9. The 2026-11-17 audit drops
  from 4 high findings before the bump to 3 high after it: `sharp` and its dependents
  `@huggingface/transformers` and `kokoro-js`. S02's four moderate findings are no longer reported
  by the registry, with no changes to those dependencies. The remaining exposure is in the speech
  stack's Node-side packages, which Mako's renderer never loads; details and the historical S02
  result are in [docs/DEPENDENCY-ADVISORIES.md](docs/DEPENDENCY-ADVISORIES.md).
  Dictation and TTS on the new Electron still need a check on Blue's PC (checklist step 15).
  Both of Blue's PCs run Node.js 26.13.1 (updated 2026-11-19 to 2026-11-20, Blue's word); CI stays
  on Node 22 to test the oldest supported version. Two issues from his PCs are open: #210 (npm's
  allowScripts) and #211 (`app/page-reader.test.js` on a PC with the page-reader agent installed).
  #211 was closed by PR #231 (merged 2026-11-24; checklist step 74 re-runs the tests on his PC);
  #210 was fixed by PR #310 (merged 2026-11-27).
- **Composer research (S16, PR #82):** [docs/decisions/OSS-composer.md](docs/decisions/OSS-composer.md)
  covers Dodaios (sandboxed trial without any model or key), Claude Code's parallel-agent features
  and Projects, Microsoft Conductor, the R15 pattern mine, Cloudroom (no Windows build) and workflow
  automation, each with a proposed verdict. Blue's verdict (2026-10-21, checklist step 19; his words in
  docs/DECISIONS.md): no option adopted, everything stays open for study, questions deferred; the
  Composer's design is to come from more OSS review.
  No Composer build session is planned yet.
- **Needs-you alerts (S05, PR #49 merged 2026-10-21, still IN PROGRESS):** Mako observes the
  existing pane-status views and uses Electron's native Windows notifications for attention and
  turn-ended transitions. The phone setup note is [docs/NEEDS-YOU-ALERTS.md](docs/NEEDS-YOU-ALERTS.md).
  S05 is done once Blue's real-pane toast check passes (checklist step 23); no Windows toast or phone
  delivery has been verified yet.
- **Quick Links bundle (S12, PR #86 merged 2026-10-22, in progress):** Quick Links' editor gets "+ Add Mako
  bundle", which adds seven links (Claude desktop, Codex app, Mako PRs, Project board, Obsidian
  vault, Hermes docs, Dodaios docs) without touching existing ones. The URL policy now also accepts
  exactly three app links (`claude://claude.ai/new`, `codex://threads/new`, `obsidian://open`) and
  nothing else outside http(s). Blue checks the links on his PC and confirms whether his existing
  "Starboard Platform" link is his Hexona login (checklist step 29).
- **Plan to issues (S03, PR #54 merged 2026-10-21, in progress):** a workflow keeps one `Sxx: <title>` issue per plan
  session, with status, authority, lane and sensitive labels and the "1.1 Month 1" milestone, in step
  with docs/PLAN-1.1.md on `main`. The Project board joins once Blue connects it (checklist step 25).
  Blue connected it on 2026-11-02, but the first run (41501308744) crashed on a workflow bug
  (`getOctokit is not defined`), and every hourly run until 2026-11-04 failed before the issue sync too. The
  fix, PR #146 (merged 2026-11-04 07:08 UTC), builds the board client from github-script's own
  Octokit class; every Plan sync run since has passed (run 41790199214 first). Step 25 is still
  unticked: its re-run checks the board on GitHub. S33 (PR #155, merged 2026-11-04, DONE) makes the
  sync refuse and create nothing when its listing misses every existing sync issue, the cause of the
  2026-10-22 duplicates. PR #247 (issue #156, merged 2026-11-24) makes it refuse too when its listing
  finds fewer items in the "1.1 Month 1" milestone than GitHub counts there (a partial listing).
  Since PR #382 (merged 2026-12-01) its timer runs twice a day (05:17 and 17:17 UTC) instead of
  hourly; a push that changes the plan still runs it at once.
- **Research capture (S15, PR #130 merged 2026-11-04, in progress):** Blue's verdict (2026-11-03): ADOPT
  Playwright MCP as the page reader. Claude in Chrome was rejected: on his PC it returned "This site
  is blocked." on reddit.com, while Playwright MCP read a www.reddit.com thread with no login
  (checklist step 43, ticked). The build in PR #130: a "📄 Page" choice in New Agent that takes a
  URL, a fenced `page-reader` pane allowed only to navigate, snapshot and write its own report, and
  the Reviewer reading that report (docs/decisions/OSS-research-capture.md); step 48 checks it on
  his PC, and S15 is done once it passes.
  PR #346 (merged 2026-12-02) moves its pins to `@playwright/mcp` 0.0.86 and `playwright` and
  `playwright-core` 1.66.0-alpha-2026-11-18; Blue re-installs the browser in checklist step 98.
- **Obsidian Skills (S13, PR #115 merged 2026-10-23, in progress):** `scripts/new-mako-vault.ps1` creates Blue's
  private vault outside this repo, with `Mako index.md` (links to STATUS, PLAN, DECISIONS and the
  checklist on GitHub) an `AGENTS.md` and a `CLAUDE.md`; the kepano/obsidian-skills plugin is to be installed in
  Claude Code from the vault (ADOPT recorded in docs/decisions/OSS-obsidian-skills.md). Blue sets it up
  on his PC (checklist step 31). Only local agents can reach the vault.
- **Marina research brief (S22, PR #116 merged 2026-10-23, done; builder's reading, from step 32's verification):** the brief is in Blue's private repo
  `ABlueAI/Mako-Business` (PR 1 there, commit `24ddc8e`; checklist step 32 ticked). The cloud session
  couldn't open web pages, so its facts come from search extracts of public pages and need a check
  on each source before outreach. No marina data is in this repo.
- **Client paperwork drafts (S23, PR #122 merged 2026-10-28, done):** an intake questionnaire laid out for a
  Hexona form, a scope-of-work template, a services agreement and its Care plan schedule, in Blue's
  private repo `ABlueAI/Mako-Business` (PR 2 there). Blue's answers of 2026-10-28 are applied
  (checklist step 37): scope first with one fixed fee, one Care plan, no hour blocks or hourly rate
  shown. Blue approved the revised drafts by merging PR #122 on 2026-10-28 (the row's "Done
  when"); amounts, the legal name, an attorney's and an
  accountant's review and the Hexona form are step 46. No client data or prices are in this repo.
- **Codex builder lane (S26, PR #114 merged 2026-10-23, needs Blue):** docs/CODEX-BUILDER-LANE.md
  records what is known (Codex's PRs are opened as `ABlueAgent`; its reviews can't approve) and
  proposes the lane: hand-off on a locked `agent-claimed` issue, Codex fixes its own PRs, Blue
  checks the "Run by:" link of the Opus review before approving a Codex PR. The trial ran as PR
  #140 (issue #139), merged 2026-11-04. Whether it meets S26's "Done when", and step 30's records
  of what Codex did, are still to be checked (docs/1.1-GAP-AUDIT.md, A4). **2026-11-16:** Blue
  made the trial S26's result ("until we burn through codex usage ... not necessarily a permanent
  change"), keeps ChatGPT and will "use heavily over the next 3 weeks ... use claude as backup
  reviewer". The lane stays open to about 2026-11-30 for non-sensitive early tasks (widened on 2026-11-25 by PRs #291 to #293 to sensitive work too; see above) (S36 and S56
  in the lane; S56's 9 bug issues are #232 to #240, and from PR #241 its row is no longer tagged Sensitive; S52 and S53, `blue`-lane rows, started by Blue himself), Codex reviews Claude's PRs with Sonnet as backup, and he checks in on 2026-11-30 (checklist
  step 63); S26 closes when his resets are used. The lane's rules and the required Opus review are
  unchanged. **2026-11-21:** ChatGPT Plus stays through the 1.1 release and Codex's heavy use runs
  to about 2026-12-29, checked weekly; Codex does the smaller tasks and reviews, 2 at a time
  (docs/CODEX-BUILDER-LANE.md item 8), and builds S54 and S63; its PRs' reviews are run and posted
  by a Claude cloud session under the agent account (docs/DECISIONS.md, 2026-11-21).
- **Stable and dev copies (S07, PR #123 merged 2026-10-24, in progress):** `npm run start:dev` starts a dev copy of
  Mako with its own settings folder (`%APPDATA%\command-center-dev`), its own taskbar button and a
  `Mako (dev)` title, and it never installs or changes Claude Code hooks. The stable copy is
  unchanged. How to run it and what the two still share: [docs/DEV-INSTANCE.md](docs/DEV-INSTANCE.md).
  Blue checks both side by side on his PC (checklist step 38).
- **Session memory 1 (S08, PR #124 merged 2026-10-27, in progress):** every Claude pane Mako starts gets a session ID
  that Mako picks and passes with `--session-id`, and `session-memory.json` in Mako's settings folder
  records it with the pane's role, worktree and start and stop times; the records survive a restart.
  Nothing is resumed yet (that's S09). How it works: [docs/SESSION-MEMORY.md](docs/SESSION-MEMORY.md).
  Blue checks it on his PC (checklist step 39).
- **Session memory 2 (S09, PR #131 merged 2026-10-27, in progress):** when Mako opens after closing (or stopping
  unexpectedly) with Claude panes open, the Terminals tab offers **Resume** (the same role in the
  same folder, with `claude --resume <id>`) or **Start fresh** for each one. Main checks every
  Resume against its own records; fenced roles are never resumed. Claude Code deletes transcripts
  after `cleanupPeriodDays` (30 days by default). Details: [docs/SESSION-MEMORY.md](docs/SESSION-MEMORY.md).
  Blue checks it on his PC (checklist step 44).
- **Process cleanup and link hardening (S06, PR #121 merged 2026-10-23, in progress):** closing a
  pane or Mako ends its whole process tree, the old `open-external` handler goes through the Quick
  Links URL policy, and Mako can store the `ABlueAgent` token in its key setup (safeStorage) and
  give it only to unfenced agent panes once Blue saves it there. Blue checks it on his PC (checklist
  step 35).
- **One-click authority (S10, PR #125 merged 2026-10-24, in progress):** the terminal toolbar's
  **Authority** selector starts new Claude panes at Minimum (`plan`), Medium (`acceptEdits`, the
  default) or High (`auto`); Maximum opens claude.ai/code instead of a local pane. Mako never
  launches `bypassPermissions`. Details: [docs/AUTHORITY-LEVELS.md](docs/AUTHORITY-LEVELS.md). Blue
  checks it on his PC (checklist step 40); whether Mako's flag wins over a role file's
  `permissionMode: default` isn't verified yet.
- **Usage panel (S11, PR #126 merged 2026-10-24, in progress):** Mako's top bar shows the 5-hour
  and weekly usage with reset countdowns, read from Claude Code's status line data once Blue sets
  the `statusLine` line; it turns red at 90% and **Pause runner** opens claude.ai/code/routines.
  Details: [docs/USAGE-PANEL.md](docs/USAGE-PANEL.md). Blue checks it on his PC (checklist step 41).
- **Logo (S21, PR #133 merged 2026-10-29, in progress):** the app icon stays the Mako shark, with its white centre "M"
  drawn bolder and the fins tapered to their original tips (B2a: Blue picked B2 on 2026-10-28 and
  its redraw B2a on 2026-10-29; PR #127's new "M" icon was rejected and closed). PR #133 regenerated
  `app/assets/mako.ico` with `scripts/logo/render-shark-b2.py` and gave the top bar's
  `mako-mark.svg` the same bolder M. Blue checks the taskbar on his PC
  (checklist step 45).
- **PC-check fixes (S31, PR #152 merged 2026-11-04, in progress):** fixes for what Blue's PC checks
  of 2026-10-29 to 2026-11-02 found: each authority level passes its own allowed-tools list (the
  env scrub forces default mode); the pane-status variable is renamed so the scrub no longer drops
  it; Ctrl+V pastes once; the token box strips invisible characters and says why it refuses;
  routine lines show as "[main]"; agent panes' `git config` says ABlueAgent; read-aloud keeps its
  selection after a speed change. S31 is done once Blue's re-runs of checklist steps 23, 24 and 40
  pass on his PC (step 38 gains a commit-author check).
- **1.1 gap audit (S32, PR #154 merged 2026-11-04, done):** [docs/1.1-GAP-AUDIT.md](docs/1.1-GAP-AUDIT.md)
  checks every month-one row, every merged 1.1 PR and every unticked step; 11 items need attention
  (A1 to A11), each with a proposed fix. PRs #158, #159 and #160 (merged 2026-11-05 UTC) took A3 and A6 to A9.
- **PR reviewer research (S34, PR #157 merged 2026-11-04, in progress):**
  [docs/decisions/OSS-pr-review.md](docs/decisions/OSS-pr-review.md) compares qodo-ai/pr-agent,
  claude-code-action, Anthropic's `code-review` and `pr-review-toolkit` plugins, Kodus and Mako's
  own loop, each with a proposed verdict. Blue's verdict, word for word, is checklist step 22; any
  reviewer change comes in a later PR.
- **All-day runner (S04, PR #84 merged 2026-10-23, partly applied):** the hourly runner
  (`trig_01LPKxs49xvwN7mcuGLGwyN8`, :07 Eastern, no push) is on and fired at 07:09 UTC. As read
  on 2026-10-23 at about 07:40 UTC, the evening digest (`trig_0166nBynncK2BWPaarALAq8q`) is off,
  the old daily runner is still on with the new prompt, and both new tasks have connectors the plan
  didn't call for (the digest has the GoHighLevel CRM). Step 28 was closed on 2026-11-16 (usage
  credits off, Blue's word of 2026-11-04). The S04 follow-up fixed the prompts' open follow-ups and
  recorded this read-back (PR #117, merged 2026-10-24; docs/RUNNER.md "Applied so far"). Read back
  again on 2026-11-26 (PR #312, issue #304; docs/RUNNER.md "Read back 2026-11-26 (issue #304)"):
  the all-day runner is on (:07 Eastern, Opus 5.5, no connectors, fires succeed, PRs open as
  `ABlueAgent`), the evening digest is on (8:03 PM Eastern, push on, no connectors), and the old
  daily runner is off; checklist step 27 is ticked against that read. The runner's stored prompt,
  a short wrapper set on 2026-11-24 outside a PR, is now recorded there; changing it is issue
  #313. Applying the current digest prompt is still step 50. Since PR #382 (merged 2026-12-01;
  docs/RUNNER.md), the all-day runner has been off since 2026-11-27 and stays off until a plan row
  needs it and Blue says to turn it on (not verified here: the routines page is not read back).
- **Guardrails:**
  - The repo-side files are live on `main`, and the merge audit has passed on every merge.
  - Part A (checklist step 2) is done and verified on 2026-10-18. `main` now requires a pull request
    and both Windows checks, and blocks force-pushes and deletion.
  - Part B (step 7, the agent account) is done: set up 2026-10-18, verified 2026-10-19 by the
    checker session. Cloud agents now act as `ABlueAgent` (write access, no admin). `main` needs 1
    approval from a code owner (`ABlueAI`), approval of the latest push, and both Windows checks, so
    no agent PR merges without Blue's Approve. Local agents on Blue's PC still use his git login until
    he saves the `ABlueAgent` token in Mako (S06, PR #121, merged 2026-10-23) and checklist step 35 passes;
    until then they only verify and don't open PRs (docs/SETUP-GUARDRAILS.md, "What is still not
    covered"). The token exists (checklist step 14, ticked 2026-10-23 on Blue's word; expires
    2027-01-21, renew by 2027-01-14).
  - No PR work under Blue's own login (decided 2026-11-04, PR #153): PRs #142 and #144, opened from Claude desktop chats as `ABlueAI`, couldn't be
    approved and were re-opened as #146 and #147. Desktop chats now only plan and talk (AGENTS.md
    "No PR work under ABlueAI's login"), and the `PreToolUse` hook `.claude/hooks/account-guard.js`
    blocks `gh pr create`, `gh pr ready` and `git push` only when `gh` is logged in as `ABlueAI`.
    Since S37 (PR #218, issue #217, merged 2026-11-24) it checks Claude Code's PowerShell tool too,
    which it didn't see before; Blue's live check is checklist step 69. Blue removes that login
    from every PC Claude runs on after step 35 (checklist step 49).
  - Agent identity (PR #171, a plan change; Blue's decisions of 2026-11-10 and 2026-11-11): the GitHub App
    `mako-agents[bot]` becomes the primary agent identity for local panes and the local runner, `ABlueAgent`
    stays for cloud sessions, and agents never approve or merge. The merge audit and the runner and
    digest prompts read one list of agent logins (`.github/scripts/agent-logins.js`, `agent_logins` in
    docs/RUNNER.md); the audit alerts when an agent approved a PR that `ABlueAI` authored (the PR #133 pattern,
    issue #137); `.claude/settings.json` and the account guard block review and merge calls, and the guard
    does so under any login. The `agent-running` label is gone from the runner design. The live scheduled
    tasks keep their older prompt text until a checklist step applies the new prompts (docs/RUNNER.md).
  - Hard rules (PR #227, merged 2026-11-24; docs/DECISIONS.md 2026-11-23): AGENTS.md opens with
    its hard rules; `READY TO MERGE` needs both Claude's review pass and Codex's pass on the latest
    head (since PR #339, D-091, merged 2026-11-27: Claude's pass alone while Codex's review quota is
    exhausted); the agent account keeps to 24 pushes and 120 GitHub writes an hour. PR #244 (merged
    2026-11-24) lets a Claude session mark a Codex PR ready under the same rule as its own.
  - The merge audit raised a false alert on 2026-10-18 (issue #35): PR #33 was stacked on #32's
    branch, and its commits reached `main` through PR #34. The audit now counts every commit of a PR
    merged into `main`, and AGENTS.md forbids stacked PRs. Fixed in PR #37, merged 2026-10-18;
    the audit passed on that merge and Blue closed #35 (checklist step 11, verified).
  - A second false alert on 2026-10-19 (issue #40): on PR #39, the first PR authored by
    `ABlueAgent`, GitHub's commit-to-PR lookup returned no PR for any of its commits, even 10 minutes
    after Blue approved and merged it. The audit now also finds a PR merged into `main` by its merge
    commit when that lookup comes back empty; everything else still alerts. A replay against GitHub's
    live data for the #39 push gives the three #40 alerts with the old audit and none with the fix.
    The fix merged as PR #41 (`8846eed`), the audit passed on that merge, and Blue closed #40
    (checklist step 12, verified 2026-10-19).
  - Independent review: Codex reviewed Blue's PRs automatically but not the agent's (#39 skipped,
    #41 only on request), its "All PRs" setting won't save, and, before the 2026-10-20 re-link, it ignored review
    requests from `ABlueAgent` (PR #42; they work now, see below). Blue chose a separate Claude
    Opus reviewer instead (checklist step 13). Builders run the read-only `pr-reviewer` subagent on
    their own PR and post "Independent review (Opus)" before marking it ready. Codex is optional.
  - Codex auto-review test (2026-10-20): **PASS**. Blue says he linked ChatGPT/Codex's GitHub to
    `ABlueAgent` on 2026-10-20. On PR #48, authored by `ABlueAgent`, Codex started a review 9 seconds
    after the PR opened, with no `@codex review` comment (its summary's "Review trigger" reads "PR
    opened"), and completed it on `cc58b93` at 15:16 UTC with no findings. The result is recorded
    here and in BLUE-CHECKLIST.md step 16 (added and ticked in PR #47). The Opus review stays the required one; Codex adds a second opinion.
  - Manual Codex requests from `ABlueAI` now fail: Blue's `@codex review` on PR #48 (16:13 UTC) got
    "To use Codex here, create a Codex account and connect to github" and no review. Likely cause, not
    verified: Codex's GitHub link moved to `ABlueAgent`, so `ABlueAI` is no longer a linked account.
    Automatic reviews on PR open still work. A manual request from `ABlueAgent` works: an agent's
    review request on PR #47 (03:43 UTC, 2026-10-21) got a Codex review of `1544d35` 3 minutes later,
    with no findings.
  - Scope of the re-link (checklist step 20, done 2026-10-21 on Blue's word): the ChatGPT/Codex
    installation on `ABlueAI` is set to "Only select repositories", with Blue's main few repositories
    selected, not only `AgentCommandCenter`; he adds new ones as they're created. What the link
    authorizes on `ABlueAgent` (step 20's second page) wasn't reported, and Blue asked to move on.
- **Old daily runner (replaced by S04):** "Mako daily runner" is set to fire once a day at 8:01 AM Eastern
  from 2026-10-18; its 2026-10-19 run opened the first runner PR, #44. It ran with the
  `pr-reviewer` step, then PR #52's capped review loop, on Opus 5.5. PR #83's claim-check prompt
  (step 26, now dropped) was never applied to it: since 05:48 UTC on 2026-10-23 it runs PR #84's
  runner prompt ([docs/RUNNER.md](docs/RUNNER.md) "Applied so far"). S04's hourly all-day runner
  replaces it (S04 bullet above). It is off since 2026-11-05 (last fire 2026-11-04), as read on
  2026-11-26 (PR #312, docs/RUNNER.md "Read back 2026-11-26 (issue #304)"); checklist step 27 is
  ticked.
- **Review loop (adopted: PR #52 merged 2026-10-21, applied to the runner the same day):** every PR gets one complete first review ranked
  high, medium and low; high and medium findings are fixed in one batch, low ones go to Follow-ups;
  later runs check only the fixes; at most 5 runs, then "needs Blue" with questions for Blue; one
  scope per PR; no pushes after a PR is marked ready except for CI, a conflict or Blue asking
  (AGENTS.md "The review loop"). It applies to every PR; the runner's prompt carries it since
  2026-10-21 (checklist step 21). Why: PR #46 took 37 commits and 31 review runs, none with a high
  finding.
- **Merge order (PR #166, merged 2026-11-05 00:51 UTC; adopted):** a PR is marked ready only when
  it test-merges cleanly with `main` plus every other ready PR; otherwise it stays a draft labelled
  `waits-for-merge` until its blocker merges, and every summary listing several PRs ends with a
  "Merge order:" line (AGENTS.md "Merge order"). Why: on 2026-11-04 PRs #145, #154, #157 and #165
  each conflicted after another merged, and each fix push dismissed Blue's approval. The runner and
  digest follow it once their prompts are applied (checklist step 50, not ticked on `main` as of
  2026-11-05).
- **Licence notices (found 2026-11-07, fixed by PR #168):** a GPT planning review flagged, and
  Claude checked, that the read-aloud bundle `app/renderer/vendor/kokoro.web.js` (in the repo
  since `d2b2eea`, PR #19) contains the eSpeak NG speech engine and its data, which are
  GPL-3.0-or-later, while npm declares the bundle's packages Apache-2.0 only; the repo had no
  third-party notices, and the vendored xterm.js files lacked their MIT notice. PR #168 adds
  [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) (every vendored file with its upstream, version,
  licence, copyright and pinned source; the bundle's components one by one), the licence texts in
  `LICENSES/`, a README pointer and a test that fails if a tracked vendor file has no row. No
  vendored code changed, so voice needs no new PC check. This is notice compliance, not legal
  advice. Replacing the GPL phonemizer, a licence check in review or CI, and installer notices are
  separate follow-ups.

## 1.0: done

Quick Links · pane status (now works on current Claude Code) · P1 environment containment · H1
acceptance · fence stack and deterministic roles · Mako branding, taskbar identity and shortcut ·
daily-driver workday · Shift+Enter newline · real build label · Vibe Kanban removed · Windows CI ·
lost-work recovery · PC smoke test · Electron binary installed by `npm ci` · `v1.0.0` tag.

## 1.0: left

1. ~~Windows CI green on PR #27~~ Done: app tests and PowerShell tests (983 passed, 0 failed) pass on
   GitHub's Windows runner.
2. ~~On Blue's PC: recover the lost conversations; smoke test~~ Done 2026-10-18 (results below).
3. ~~Blue merges PR #27~~ Done 2026-10-17.
4. ~~Tag `v1.0.0`~~ Done 2026-10-18 at `37009eb`, after PR #33's fix reached `main` (PR #34).

Nothing is left for 1.0.

Known limitations shipping with 1.0 are in [docs/RELEASE-NOTES-1.0.md](docs/RELEASE-NOTES-1.0.md).

## 1.0 close-out on Blue's PC (2026-10-18)

- **Smoke test: passed** on `main` at `ab5ce5a`, started from the desktop shortcut. Blue checked each
  row and Claude confirmed the running process:
  - The toolbar and window title read `Mako 1.0.0 · main@ab5ce5a`.
  - Mako opens on Agents, with no Board tab and no Vibe Kanban button.
  - Shift+Enter inserts a newline and Enter sends.
  - Claude status is on, and the badge went from working to turn ended in color.
  - Claude Code is 2.1.302, so the "unverified" tooltip is expected.
- **Tests on this PC:** `scripts\run-pester.ps1` gave 984 passed, 0 failed. CI's 983 is the expected
  one-test machine difference, the same 984 as the October 2 record. `npm test` in `app/` passed.
- **Install note:** `npm ci` did not download Electron 42's binary, and the desktop shortcut runs
  `app\node_modules\electron\dist\electron.exe` directly, so it took a manual
  `node node_modules\electron\install.js`. The cause is Electron 42 itself: it has no install script
  and downloads lazily on the first `npm start`. Fixed in PR #33: an `app/package.json` postinstall
  downloads and checks the binary, and `npm test` now fails first if it is missing. On `main` since
  PR #34; it was verified on the PC with a clean `npm ci` at `37009eb`.
- **Recovered work:** the missing reviewer work was found intact. It is two Claude Code conversations
  Mako had open on Oct 6 and 7 (business research). Blue confirmed it is the missing work. Mako
  doesn't reopen panes after a restart, so it looked lost; both can be resumed with `claude --resume`.
  No builder transcript exists for that period. Blue can't recall the task, so it is dropped. The
  private summary is kept off-repo in `outputs\recovered-2026-10\`.
- **Why the app closed:** a Windows Update restart. At 06:36 on Oct 15 Windows restarted the PC
  unattended (System log event 1074, `MoUsoCoreWorker.exe`, "Service pack (Planned)"). Both open
  transcripts stopped at that second. There were no crash events (6008 or 41). Blue has set Windows
  Update active hours and restart notifications.
- **Transcript retention:** Blue chose to keep Claude Code's 30-day default (`cleanupPeriodDays` not
  changed).
- **Branches:** classified, nothing deleted: [docs/BRANCHES-2026-10.md](docs/BRANCHES-2026-10.md).

## Next

Token hygiene (PR #46, merged 2026-10-21): checklist step 17 has Blue audit old GitHub tokens on
both accounts and API keys with each provider, sets the rules for every new token, and has Blue turn
on push protection. Step 14's `ABlueAgent` token is now a classic `public_repo` token, because
GitHub doesn't support fine-grained tokens for an account that is only a collaborator on a personal
account's repository (found by Codex on PR #46; GitHub's docs not yet read directly, step 14). Step
14 was ticked on 2026-10-23 on Blue's word (PR #118; see Guardrails above). S06 (PR #121) stores
it in Mako's key setup (safeStorage) and gives it only to unfenced agent panes.

**2026-11-16:** the Mako 1.1 decision sheet (PR #173) sets what comes next. `READY` for a builder
once it merges: S36 (Electron 42.11.16), S37 (the account guard's PowerShell gap), S41 (the sanitizer
test), S42 (the rulebook update), S43, S52 to S54, S57 and S58. S46 and S47 are held with S14's
brief, and S45 waits for S39. S39 (ECC PR 1, the four pre-ready reviewers) is IN PROGRESS in PR
#174, built by a cloud session from the brief Blue confirmed on 2026-11-17.
**2026-11-17 (PR #195):** S25 is dropped, the business rows don't count toward the 1.1 release,
the runner's `parallel_cap` is unchanged, and the plan sync keeps opening session issues. Waiting on
Blue: the 1.1 schedule (S61, step 64), then his go on the UI (step 18), the H1 setup day (step 54), his Composer scope sign-off
(S51), the brief for S60, the Codex check-in on 2026-11-30 (step 63).
**2026-11-18 (PR #204):** the vault memory (S48) now starts after the H1 setup day, not the
schedule; the tree and merged-work history (new S62) still wait on S14. Dependabot's version updates
and the speech-stack upgrade are in the 1.2 queue, Nimbalyst is dropped, and Blue turns on
Dependabot alerts and security updates (step 65).
**2026-11-21 (PR #212):** Blue's decisions of 2026-11-16 to 2026-11-21 (docs/DECISIONS.md,
2026-11-21). The scope freezes on 2026-12-01. New rows: S63 (Codex's UI-library sweep, before
2026-11-25), S64 (the guidebook, near the release) and S65 (a fuller security audit before S59).
Security findings stay private: public text gives titles and severity only. S55 becomes Quick Links
presets in the "Mako" Firefox profile, and agents never drive that profile. S18 is split
(2026-11-22): the shared navigation (new S66) comes first, then S18 to S20 can build in parallel. 1.2's headline is the
Private pane. Blue's next steps: step 60 (practice test and prototype day) and step 68 (his verdict
on PR #209's OSS record for S48).
**2026-11-23 (S43, PR #222):** the one-off spec-miner trial ran read-only on the dockview layout;
its write-up is [docs/research/S43-spec-miner-trial.md](docs/research/S43-spec-miner-trial.md).
The spec was accurate (35 of 40 blocks, none wrong) but missed what S66 most needs (the engine
flag pinned as not a setting, no restore at startup, the four top-level tabs, the markup tests,
Ctrl K reaching the PTY); verdict: an occasional one-off, never installed. Once it merges, S66
waits only on S14 and Blue's go on the UI (step 18).
**2026-11-24 (PR #209):** S48's OSS record, `docs/decisions/OSS-memory.md`, carries Blue's verdict
(step 68): PROTOTYPE an isolated Open Second Brain subset, PATTERN-MINE ai-memory and GBrain. S48
still starts after the H1 setup day (step 54).
**2026-11-24 (S45, PR #255):** ECC's 314 skills are listed in
[docs/decisions/OSS-ecc.md](docs/decisions/OSS-ecc.md) "ECC's other skills (S45)", each with a
proposed verdict (1 FORK, 4 PROTOTYPE, 22 PATTERN-MINE, 286 SKIP; `gateguard` left to S44) and a
blank for Blue's. Nothing installed. S45 is DONE (merged 2026-11-25); Blue's per-skill verdicts are
pending (BLUE-CHECKLIST.md step 82), and a pick becomes a 1.2 plan row only after his verdict.

**S52 (PR #206):** [HyperFrames vetting and trial](docs/decisions/OSS-hyperframes.md) are recorded.
The pinned upstream package offers MiniMax/Qwen models through its media commands. Blue's verdict
is FORK, conditional (step 66): first a Windows trial on the VM, with the browser sandbox on,
outside connections blocked and logged, and the media commands that call China-origin models
removed; fork only if that trial shows no outside connections and no sandbox downgrade. Neither the
trial nor the fork has a plan row or issue yet.

**2026-11-24 (status PR #257):** what merged on 2026-11-23 and 2026-11-24 (UTC), and where the
plan stands. No status PR had run since 2026-11-05. PR states and merge dates are verified (GitHub's
REST API, read 2026-11-24 about 10:00 UTC); S22's `DONE` is the builder's reading of step 32's
verification, and the brief's PR in the private repo was not opened.

- **Sessions merged:** S43 (#222, 2026-11-23), S61 (#223), S41 (#228), S57 (#243), S42 (#242),
  S58 (#245), S37 (#218), S52 (#206) and S63 (#224). Each row is now `DONE`, as is S22 (#116,
  merged 2026-10-23: its brief was delivered to the private repo, checklist step 32). S39 (#174,
  merged 2026-11-17) is `DONE` too. S63 delivered an OSS record,
  `docs/decisions/OSS-ui-libraries.md`, in place of the `docs/research/` write-up its row names;
  Blue's verdict on it is checklist step 71. PR #246, a first S58 attempt, was closed unmerged and
  replaced by #245.
- **Fixes and rules merged:** #231 (issue #211), #247 (#156), and #248, #250 and #251 (issues
  #161 to #163, gap audit A5a to A5c); #227 (hard rules, Codex's pass, pacing), #241
  (S56 not tagged Sensitive), #209 (S48's OSS record) and #244 (Claude sessions mark Codex PRs
  ready).
- **S56 is `DONE` (#308):** all 9 bug issues (#232 to #240), opened on Blue's "Yes, open them"
  (docs/DECISIONS.md, 2026-11-24), are fixed and closed: PR #307 (merged 2026-11-27) fixes #232,
  #233, #238 and #240, and PR #308 (merged 2026-11-28) fixes #234 to #237 and #239, each with a
  test named for its issue (`app/renderer/renderer-state.test.js` for #308), CI green on both
  heads (verified: GitHub's REST API for both PRs' check runs and the 9 issues, read 2026-11-28
  about 07:10 UTC).
- **Merged but still `IN PROGRESS`,** because each "Done when" needs a check or a verdict: S03
  (step 25), S04 (steps 27 and 50; the runner is off), S05 (steps 23 and 24), S06 (35), S07 (38),
  S08 (39), S09 (44), S10 (40), S11 (41), S12 (29), S13 (31), S15 (48), S21 (45), S31 (re-runs of
  23, 24 and 40), S34 (Blue's verdict, step 22) and S36 (the voice check, step 15). Since PR #391
  (merged 2026-12-02; D-095), S07 to S12, S15, S21 and S36 are DONE; the rest are as listed.
- **Open PRs:** #221 (S55) and #225 (PR sweeper) are marked ready and wait for Codex's pass; #208
  (S53) and #230 (S54) wait for #221; #226 (runner refresh) waits for #225; #253 (S14), #254 (S38),
  #255 (S45) and #256 (S40) are drafts being built (on `main`, S14 still reads `HOLD (Blue)` and
  S38, S40 and S45 `NEEDS BLUE`; this PR leaves those rows to their own PRs); #170 (S35) and #134 (S24) need Blue; #169 (agent account
  safety) is a draft labelled `waits-for-merge`.
- **Waits on Blue:** the merges above; step 18, his go on the UI (S66, S18 to S20, S46, S47 and
  S62 stay held); step 54, the H1 setup day (S44, S48); step 60 (S50); his Composer scope sign-off
  (S51); the S28 package and S60's brief; S49's scout report; step 71 (S63's verdict); step 72
  (PR #227's Codex question); the PC checks in steps 69, 74, 75 and 76; and the Codex check-in on
  2026-11-30 (step 63).

The paragraphs below are from before the sheet.

Month one's runner sessions S31 to S34 merged on 2026-11-04. The next `READY` row is S25, the
month review, from 2026-11-14 (S24 is `READY` but held as draft PR #134 by Blue's choice of
2026-11-03). The UI sessions (S14, S17 to S20) wait for Blue's go (checklist step 18), and S29 and
S30 wait for Blue to start them. Most other sessions are merged and wait on a check on Blue's PC
(BLUE-CHECKLIST.md "Do next"). The 1.1 gap audit ([docs/1.1-GAP-AUDIT.md](docs/1.1-GAP-AUDIT.md))
lists what is still open; A1, A2, A4 and A5 (d) need Blue. See the plan.

Plan change merged in PR #47 (2026-10-21): S04 becomes an all-day runner with an evening digest
and needs only S01, so it can run right after S03; new session S26 adds Codex as a second builder
(Codex's GitHub is already linked to `ABlueAgent`: checklist step 16, done 2026-10-20). Also in
it: READY TO MERGE / NOT READY at the start of every session-end notice, documented pausing and a
usage alert (S04), a Pause button in Mako where it can be done safely (S11), and new session S28
agent profile refresh. S27 (Composer) from the same PR is dropped, because PR #48 folded the Composer
into S16. S04 merged as PR #84 and is partly applied (see the S04 bullet above); the
checklist-numbering, Codex-handle, READY TO MERGE and Codex-PR review rules apply from this PR's
merge, the STATUS.md and plan-row rule once S04 is merged and applied.
