# S71: one elephant-goldfish trial on the Composer spec

Run 2026-12-06 by the Mako all-day runner (a Claude cloud session on the agent account), PR #444.
Certainty labels are AGENTS.md's. The full findings, condensed, are in
[S71-elephant-goldfish-findings.md](S71-elephant-goldfish-findings.md).

## What ran, on what

- **Document:** [docs/COMPOSER-V1.md](../COMPOSER-V1.md) on `main` at `8f20086` (389 lines), the
  only document S71 may use. Nothing else was reviewed.
- **Tool:** Google's elephant-goldfish-model ("EGM"), tag `v0.1.1` = commit
  `dea7761de06ce5b51c177ebb9bba0469f24af5a4` (annotated tag object `0c00c16`), Apache-2.0
  (verified: `git ls-remote` and the `LICENSE` file at the tag). A newer `v0.2.0` exists; not used.
- **What EGM is** (verified, by reading it at the pin): not a program but a set of reviewer
  prompts ("personas") plus an orchestration skill. The orchestrator (the "elephant") holds the
  context; each persona runs as a fresh subagent with no history (a "goldfish"). There is no model
  of its own, no API key and no service: it runs on whatever agent harness reads it, here Claude
  Code subagents on Blue's existing plan.
- **How it ran:** the `egm-review` skill's "Consolidated report" preset, followed by hand
  (nothing installed into `.claude/` or the app). The spec has no implementation-plan section, so
  by the skill's own rule only stages 5 to 8 ran (stage 9, implementation readiness, needs one):
  stage 5 zoom-out and inventive catalyst; stage 6 comprehension; stage 7 design critic, structural
  and style; stage 8 an intermediate zoom-out over the earlier findings. Seven fresh, read-only
  Opus subagents, each given its persona file and the document's path only; goldfish context empty
  (the spec has no Markdown links for the skill to add).
- 🤖 Claude decided: direct dispatch (one subagent per persona) instead of the skill's
  "synthesizer" persona, which the skill allows when a harness can't nest subagents; the runner
  merged and ranked the findings itself.

## Pin-and-scan

- **China-origin check:** passed. A search of the whole tree for Qwen, GLM, DeepSeek, Kimi,
  Doubao, MiniMax and similar names found only two base64 fragments inside `package-lock.json`
  integrity hashes (not model references). The prompts name no model.
- **SkillSpector 2.13.7** (`c323ad4`), `--no-llm`, under `env -i` (verified: `llm_requested:
  false`, empty `inference_usage`):
  - Whole tree (287 files, 95.5% coverage): risk 100/100, `DO_NOT_INSTALL`, 44 HIGH. The highs sit
    in the parts S71 never used: install and adapter scripts (`adapters/opencode/install.py`),
    CI workflows, tests, the site's scripts and harness docs.
  - The 27 files the trial used (`agents/`, `resources/`, `skills/egm-review`,
    `skills/egm-review-loop`; 100% coverage): risk 19/100, LOW, `SAFE`. Its 17 MEDIUM hits are all
    in `test_scenarios.yaml` files, which no subagent was given.
  - So: fit to read as prompts in a sandbox, as here; not fit to install as a plugin without its own
    review.

## What it found

Seven reports, 125 raw findings (5 Blocker, 64 Major and 56 Nit by EGM's own scale, as counted by the runner; 100 from stages 5 to 7 and 25 from stage 8, most of which restate earlier ones), many
duplicated across personas. After merging, the ones that hold up (checked against the repo by the
runner, marked verified where it did so):

1. **Reuse the spec doesn't name** (zoom-out; verified: the files exist). V4's "checked send path"
   is called "one new path on top of the raw PTY write", but `app/admission-pty-boundary.js` is
   already the sole PTY write point, with its own submit framing (text, 300 ms, then CR). V5's run
   ledger and restart card repeat S08/S09's `app/session-memory.js`, `app/session-resume.js` and
   `app/renderer/session-resume-view.js` (the S76 row says it builds on them; the spec doesn't).
   Two write paths or two restart cards would be the likely result if a builder follows the spec
   alone.
2. **V12's pass bars have no denominators** (comprehension, style, design; verified at lines
   308-313): the test set is 10 tasks run 3 times, but the bars read "4 of 5" and "80%".
3. **"Mako" means two things** (comprehension, style; verified at lines 22 and 23): the glossary
   says Mako is the Composer pane, while lines 3, 109, 218 and 293 use it for the app.
4. **The 3-agent count is listed as a blocking check (line 153) but V3 says subagents can't be
   blocked (lines 124-128)** (zoom-out, comprehension, inventive, stage 8).
5. **Agent-account push pacing (AGENTS.md hard rule 4) has no home** once Tier 1 builds push on
   their own (design, stage 8; builder's reading).
6. **One ID from intent record to receipt** (inventive, stage 8): reconciling the log with live
   panes, idempotent submit retries and V3a's single re-brief all need it.
7. **Two "S" numbering schemes collide** (draft shark items S1 to S8 against plan rows; S4 to S7
   are cited in V8 but defined nowhere) and several smaller wording gaps: "Medium" used as a
   certainty label (line 203), "vault", "taint", "fence", "the rail" and "Right now" undefined,
   Codex's receipt source given two ways (lines 199-200 against V6).
8. **Security findings, title and severity only** (AGENTS.md hard rule 6; details go to Blue
   privately in the S71 run's session-end message). Severity is the highest any persona gave:
   injection guard's reach and its pass bar (Blocker); what the tier rules can enforce against code
   a Tier 1 lane runs (Blocker); send-path timing and
   duplicate submits (Major); who reads an approval word (Major); safe-phrase limits and recovery
   (Major); worker text shown beside the permission control (Major).

## What it missed, against the baseline

The baseline is PR #424's own three review runs (`pr-reviewer` plus four pre-ready reviewers),
which reviewed the same spec as it was written.

- Already handled before this trial: most of #424's findings on the spec (Codex lane "done",
  unreadable log, unconfirmed submit after the retry cap, missing grades, missed timed jobs,
  unreadable vault) were fixed in #424 by failure paths in docs/PLAN-1.1.md "S51 details". The
  goldfish readers, given the spec alone, re-raised several as "missing" (the design critic's
  risks section, lockdown fail-closed rule, permission-control and event-log findings); the stage 8 pass caught that they live in the plan.
- Not found by EGM: Esc probably not stopping `codex exec` (a LOW in #424); the plan-side items
  (tests, checklist steps, row statuses), which EGM never looks at.
- Found by EGM and not by #424: items 1 to 7 above. Item 1 (reuse) is the most useful; the
  baseline reviewers worked from the diff and never compared the spec with `app/`.
- Noise: the structural and design personas grade against a feature-spec template (Problem
  Statement, Alternatives Considered, Risks & Mitigations). On a signed scope document that
  produced 3 of the 5 Blockers (structural's two, design's B1), which the stage 8 pass rejects as
  the wrong template. One style finding (Hello's
  date, line 190) is only half right: docs/DECISIONS.md records it in an entry dated 2026-11-21
  that covers decisions from 2026-11-16 on.

## What it cost

- **Usage:** about 556,000 subagent tokens on Blue's plan (7 runs, 69,000 to 93,000 each), plus the
  runner's own orchestration (not measured). No API key, credits or paid service. Plan usage isn't
  readable from a cloud session, so the share of the 5-hour window is not verified.
- **Time:** about 3.5 minutes of wall time for the reviews (six in parallel, about 100 s, then
  stage 8, about 97 s); about 30 minutes for the whole session including pin-and-scan and this
  write-up.

## Worth using again?

🤖 Builder's recommendation: **yes, narrowly**: once per new spec, before its build rows start,
stages 5, 6 and 8 plus stage 7's design critic, with the zoom-out persona allowed to search
`app/`. Those produced every finding above; the design critic alone found three of the six security
titles. Skip stage 7's structural and style personas on Mako's scope documents (template and
wording noise, about 145,000 tokens; their few real points, naming and denominators, comprehension
also found), and never install the plugin (SkillSpector `DO_NOT_INSTALL` on the full tree). Any further use needs Blue's verdict.

**Blue's verdict on further use:** ____________________ (date: __________)
