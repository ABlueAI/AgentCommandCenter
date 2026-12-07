# S71: elephant-goldfish findings, per reviewer (condensed)

The seven reports from the S71 trial ([S71-elephant-goldfish-trial.md](S71-elephant-goldfish-trial.md)),
condensed by the runner. Line numbers refer to docs/COMPOSER-V1.md at `8f20086`. Severity is EGM's
own (Blocker, Major, Nit). Security findings are cut to title and severity (AGENTS.md hard rule 6),
marked [security]; their details go to Blue privately in the S71 run's session-end message. 🤖 Claude decided: the reports are kept
condensed rather than verbatim, because verbatim copies carry the security details and run to about
40 KB; nothing else was dropped on purpose. The runner's checks are in the trial write-up.

## Stage 5: zoom-out (92,164 tokens, 70 s; searched `app/`)

0 Blocker, 5 Major, 5 Nit.

- Major: V5's run ledger and restart card repeat S08/S09 (`app/session-memory.js`,
  `app/session-resume.js`, `app/renderer/session-resume-view.js`); two restart cards and two
  sources of truth. The S76 row says it builds on them; the spec doesn't (lines 214-224, 331).
- Major: V4's checked send path is "new" (line 155) though `app/admission-pty-boundary.js` is the
  sole PTY write point with its own framing; also how the admission budget (a turn cap) sits beside
  "No usage caps" (line 42).
- Major: V11's 22:00 summary overlaps the commander's evening digest; where the 7:30 brief runs
  today is unstated (lines 288-293).
- Major: V6's local Codex review overlaps Codex's automatic GitHub review; state its purpose
  (lines 226-236).
- Major: the 3-agent count is listed as blocking (line 153) but can't block subagents (124-128).
- Nit: the safe-phrase reset depends on a native add-on not yet found (decided by Blue; noted).
- Nit: build-level numbers and flags in a scope document (lines 79-84, 157-158, 184, 340, 346-348).
- Nit: most of the shark section belongs to S18's design brief.
- Nit: three panels show overlapping status (V7 "Right now", V9, V13 Topics).
- Nit: no problem statement.
- Reuse the spec should name: session memory, resume and hygiene; the admission PTY boundary and
  budget; the pane-status pipe and freshness modules; `merge-history.js`; `in-focus-card.js`;
  `process-tree.js`.

## Stage 5: inventive catalyst (70,511 tokens, 66 s)

5 Major, 1 Nit; each a proposal to remove a trade-off the spec accepts.

- Major: enforce the 3-agent cap at launch by giving each lane a share of slots (no subagent tool
  for a lane with none) instead of a red node after the fact.
- Major [security]: send-path timing and duplicate submits.
- Major [security]: the injection guard's reach.
- Major: a validated `submit_receipt` worker tool instead of parsing the `Stop` hook's last message.
- Major [security]: safe-phrase recovery and change detection.
- Nit: the run ledger needs one ID set before launch so start-up can match records to live panes.

## Stage 6: comprehension (69,421 tokens, 61 s; the document alone)

Its paraphrase of the spec was accurate. 11 Major, 9 Nit.

- Major: "Mako" means both the Composer pane (glossary, line 22) and the app (lines 3, 109, 218, 293).
- Major: two "S" schemes (draft shark items and plan rows); S4 to S7 are cited in V8 but defined
  nowhere.
- Major: "the vault" is never defined.
- Major [security]: the injection guard and its pass bar (lines 162-164, 315); "taint" undefined.
- Major: authority levels and "fence" used but not explained (lines 154, 167-172, 211, 222).
- Major: "Medium claim" (line 203) is not one of the certainty labels in line 15.
- Major: re-scout items and draft open questions cited but not stated (lines 378-381).
- Major: the pass bars don't match the test set (10 tasks, 3 runs; bars "4 of 5", "80%").
- Major: the dispatch tools and the six-call adapter don't line up (line 59 against 144-145).
- Major: the 3-agent cap read as both enforced and not (124-128 against 153).
- Major: UI places named but not described ("the rail", "Right now", control room; line 132's
  "only repos on the rail" depends on one).
- Nits: "A2" (lines 29, 36); Blue never introduced; lines 85-86 can't be parsed; the plan-sync
  aside (7-8); "this PR" inside a repo file (375-378); who can ask for a kill (161, 173); the 90-minute
  and 20-minute red warnings may overlap, "5-hour limit" unexplained; sources without links (65-70);
  "auto" on the tier chip (99).

## Stage 7: design critic (86,566 tokens, 99 s)

3 Blocker, 13 Major, 6 Nit, against EGM's feature-spec standard.

- Blocker: no compared alternatives for the main design forks (tool transport, receipt channel,
  phrase storage, one persistent pane, event log).
- Blocker [security]: the injection guard's provenance.
- Blocker [security]: what the tier rules can enforce against code a lane runs.
- Major: no problem statement; no risks section (main-process crash, pipe failure, log corruption,
  double starts on Restart).
- Major [security]: send-path timing and duplicate submits.
- Major [security]: who reads an approval word.
- Major: no app-side push and write budget for hard rule 4 once Tier 1 builds push on their own.
- Major: the Composer's lockdown flags are unverified, with no fail-closed rule (lines 79-86).
- Major: the receipt channel differs for Codex (lines 199-200 against 228-231) and has no format.
- Major [security]: safe-phrase strength and recovery.
- Major [security]: worker text shown beside the permission control.
- Major: the event log's durability, location and retention are left open (line 224).
- Major: pass bars' denominators; a 3-card calibration; the private replay can't run in CI.
- Major: titled "signed" though the sign-off words are not verified (lines 10-13).
- Major: the "S" ID schemes collide.
- Nits: "Medium" as a label; "fenced roles" undefined; "the same step failing 5 times" undefined;
  timed jobs when the PC is asleep; the channel for "Opus max asks Blue"; the estimate not split
  per row.

## Stage 7: structural (69,528 tokens, 53 s)

2 Blocker, 8 Major, 6 Nit, against EGM's feature-spec standard.

- Blocker: no Alternatives Considered section.
- Blocker: no Risks and Mitigations section (limits scattered; no scale limits).
- Major: no Problem Statement; no Goals and Non-Goals heading; the architecture section lacks the
  data flow and trust boundaries; bold paragraphs used as headings in V4 and V12; item IDs without
  one anchor each (V2b, V3a, V4a to V4e, V13 twice); the shark heading holds only S1 to S3 and S8;
  private-draft references a reader can't resolve; no Markdown links at all.
- Nits: line 13's "at the end"; V9 and V11 in prose; heading styles; the code fence has no info
  string; one horizontal rule; where the build estimate sits.

## Stage 7: style (74,978 tokens, 56 s)

9 Major, 17 Nit.

- Major: "Mako" two meanings; "Medium" as a certainty label (line 203); Codex's receipt source given
  two ways and unlabelled (199-200).
- Major [security]: the safe phrase's stated limit claims more than its controls do (193-194).
- Major: pass bars that can't be measured as written (306-316); the kill rule reads two ways
  (160-161); line 274 promises an outcome ("never mistaken for a fact"); line 346 states a scan in
  the past tense without a record; lines 297-298 "Blue confirmed them" unlabelled.
- Nits: line 8's tooling aside; the estimate caveat and the default rule each said twice; "A2"
  undefined; line 65's wording; line 86's fragment; "about 8 seconds" for an enforced check (155);
  Hello's date (190; see the write-up); "No, optional" (207); decision history in the spec (233-236);
  "nebula" (260); the Allow once change buried (265-267); filler (304); a dangling "it" (333);
  "glowing" twice (337); "Right now" undefined (247); "(S5)" unclear (254).

## Stage 8: intermediate zoom-out (93,098 tokens, 97 s; read the stage 5 to 7 summaries)

13 Major, 12 Nit (counted by the runner; most restate stage 5 to 7 findings with a verdict).

Verdict: the spec passes the context check; most stage 5 to 7 proposals would make it heavier
without lowering risk.

- Adopt (each a sentence or one field): build the send path on the existing PTY write boundary;
  extend S08/S09 rather than duplicate them; one ID from intent record to receipt; [security]
  approvals and the injection guard against its pass bar (Major); a home for push pacing; say
  whether the 3-agent count blocks (lanes) or warns (subagents).
- Reject for v1: Alternatives and Risks sections (they live in docs/decisions/OSS-composer.md,
  docs/DECISIONS.md and docs/PLAN-1.1.md "S51 details"; add pointers); the pull-style brief queue
  and the `submit_receipt` tool (each reopens a re-scout item Blue agreed).
- Already covered or misplaced: event-log design (Blue left it to the builder); scale limits;
  [security] safe-phrase mechanisms (Nit; fix the wording instead); lockdown fail-closed (S80's
  failure path); the permission control (S81's guard test).
- Wording fixes worth making: "Mako"; pass-bar denominators; the shark items' ID scheme; "Medium";
  the kill rule; a short problem statement; how V11 relates to the evening digest; V6's purpose;
  Codex's receipt source.
- Judged wrong or out of scope: the template sections, "signed" in the title, cosmetic structure
  and style nits, and most of the private-draft reference findings.
