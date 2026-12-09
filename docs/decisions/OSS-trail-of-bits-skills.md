# OSS record: Trail of Bits' security skills (S69)

Written 2026-11-26 by a Claude cloud session (agent account), recording Blue's verdict of
2026-11-25 from a desktop research session that surveyed recent open-source agents. Nothing was
installed, run or copied into Mako. Certainty labels are AGENTS.md's.

## Need

`.claude/agents/security-reviewer.md` (S39) reviews every PR that touches a sensitive area. Blue
wants it stronger on the kinds of mistake Trail of Bits' skills look for.

## Option

**Trail of Bits' public security skills** for Claude Code. Five of them are the ones Blue named:

| Skill | What it looks for (read at the pin by S69, 2026-11-26) |
|---|---|
| `insecure-defaults` | settings and code paths that are unsafe unless someone changes them |
| `supply-chain-risk-auditor` | risky dependencies, unpinned sources and install-time scripts |
| `agentic-actions-auditor` | what an agent can be made to do from text it reads (tools, hooks, CI actions) |
| `fp-check` | whether a finding is a false positive before it is reported |
| `sharp-edges` | APIs and options that are easy to misuse |

- **Licence: CC-BY-SA-4.0** (share-alike). Verified 2026-11-26 by S69: the repository's `LICENSE`
  at the pin is "Attribution-ShareAlike 4.0 International" (sha256
  `7abe19ec9bb73b36141b999b861d24ad855e808bafe0f81e84cce28556f6c297`); the five `plugin.json` files
  name no licence of their own. Mako is MIT, so share-alike text can't be copied into it.
- **Repository and pin:** `trailofbits/skills` (github.com/trailofbits/skills), commit
  `149d7b21f4067765b82e67029730b42d228ef4b4` (2026-11-12; the repository's HEAD when S69 read it,
  2026-11-26, and no tag points at it). Verified by `git ls-remote` and a checkout at that commit.
  Plugin versions at the pin and the sha256 of the file each check was read from:

  | Skill (plugin version) | File read | sha256 |
  |---|---|---|
  | `insecure-defaults` (2.0.3; it has no `SKILL.md`) | `plugins/insecure-defaults/README.md` | `999d8d5fcb7153eedd3d31a0826f4f72183a427836f585a357a4cdf1f1ce254f` |
  | `sharp-edges` (1.1.3) | `plugins/sharp-edges/skills/sharp-edges/SKILL.md` | `3b69a709c2f8f0cfcf57d40a3186e166f307865cc8ed924be4098e549a121e9c` |
  | `agentic-actions-auditor` (1.3.2) | `plugins/agentic-actions-auditor/skills/agentic-actions-auditor/SKILL.md` | `b2bdb88d559bc37e6c2c8314e28e7a2eb47e7cdd9da51e77da347d3517326dc0` |
  | `supply-chain-risk-auditor` (2.0.4) | `plugins/supply-chain-risk-auditor/skills/supply-chain-risk-auditor/SKILL.md` | `a1254b7f8d3a1731a9a7e1f9cd6c67b59cf84ed6ef7c7fb455db9a14c528ceb4` |
  | `fp-check` (1.0.5) | `plugins/fp-check/skills/fp-check/SKILL.md` | `129223b79b8cb1e7c289c90cbe4ba288d9b210e318a0d1464f319e30329481b3` |

- **China-origin rule:** passed (verified 2026-11-26): a search of every file in the five plugins
  for GLM, Qwen, DeepSeek, Kimi, Doubao, Moonshot, Zhipu, Baichuan and MiniMax found nothing.
  Trail of Bits is a US company (builder's reading). Nothing from the skills runs in Mako anyway.
- **Pin-and-scan:** SkillSpector 2.12.0 (the pin on `main`, commit `c7958a3`), installed into a
  throwaway Python 3.12 virtual environment and run `--no-llm` on each plugin folder, with no
  provider credentials in its environment. Every report records `llm_requested: false` and an
  empty `inference_usage`. **Not a pass** (S68's scanner guard): four of the five scans were partial,
  and the scanner flagged many lines. Summary, verified from the JSON reports:

  | Plugin | Risk score, recommendation | Coverage | What it flagged |
  |---|---|---|---|
  | `insecure-defaults` | 50, CAUTION | partial, 85% (3 JavaScript files hit the parse limit) | 4 findings: words such as "Debug mode enabled" and "world-writable" in its own catalogue of bad settings |
  | `sharp-edges` | 100, DO_NOT_INSTALL | partial, 91% (2 files hit the parse limit) | 51 findings: the attack examples it teaches (`rm -rf /`, `/etc/passwd`, `shell=True`, a PHP `/e` regex) |
  | `agentic-actions-auditor` | 93, DO_NOT_INSTALL | partial, 82% | 10 findings: example payloads in its attack-vector notes, and "disable safety" read as hidden instructions |
  | `supply-chain-risk-auditor` | 100, DO_NOT_INSTALL | partial, 75% (lockfiles and fixtures errored) | 30 findings: deliberately old packages in its test fixtures, its own calls to osv.dev, npm, deps.dev, GitHub and Scorecard, and one `gh auth token` call |
  | `fp-check` | 22, CAUTION | complete | 5 findings: its bundled `Stop` and `SubagentStop` prompt hooks, and phrases like "without checking" |

  Builder's reading: these are the skills' subject matter (they teach attacks and bad settings)
  and the scripts and hooks Mako doesn't take, not instructions aimed at a reader. Mako installs
  and runs none of it: no file, script, hook or agent from the repository is in this PR, and the
  files were read as data in a scratch folder outside the repository. Blue decides whether that is
  enough (the PR's TLDR asks). The flagged lines checked by hand: `sharp-edges/SKILL.md:27` and
  `agentic-actions-auditor/README.md:3` are ordinary prose about the skills' own agents.

## Options considered

ECC's `agent-security-hardening` skill covered part of the same ground; Blue said no to it on
2026-11-25 because Trail of Bits' skills cover it (docs/decisions/OSS-ecc.md, step 82).

## Verdict

**PATTERN-MINE** the five skills into `security-reviewer`. Blue, word for word (2026-11-25, as the
desktop session's hand-off relayed it): "Yes: borrow ideas from Trail of Bits' security skills.
Five of them (insecure-defaults, supply-chain-risk-auditor, agentic-actions-auditor, fp-check,
sharp-edges) would strengthen security-reviewer".

## How Mako uses it

- S69 (docs/PLAN-1.1.md) writes each idea as a check in `security-reviewer.md`, in its own words.
  No sentence, list or example is copied from the skills; the PR says how it checked that.
- Which idea each check came from (attribution, not text; S69, 2026-11-26). The checks are in
  `.claude/agents/security-reviewer.md`, "Deeper checks (S69)" (named "Five deeper checks (S69)"
  until check E was removed, issue #552):

  | Check in security-reviewer | Skill | The idea taken (in Mako's words) |
  |---|---|---|
  | A. What happens when a value is missing | `insecure-defaults` | a setting read with a fallback is only safe if the fallback refuses; separate fallbacks that need a missing setting from values unsafe as written |
  | B. How easy it is to use wrongly | `sharp-edges` | probe edge values and swappable arguments, and judge an API by its easiest use, not its documentation |
  | C. Agents steered by text they read | `agentic-actions-auditor` | trace outside text into an agent's prompt by indirect routes, then weigh what the agent can do with it |
  | D. Dependencies and other outside code | `supply-chain-risk-auditor` | pins, install scripts and the real source; never state registry facts from memory; an unrun check is neither a finding nor a pass |
  | E. Test each finding before you report it (removed 2026-12-09: it lost its measured test, issue #552) | `fp-check` | restate the claim, find the guard, separate the main control from a second layer, and argue against the finding before keeping it |

- **How S69 checked that no text was copied** (verified 2026-11-26, rerun after the review fixes):
  the new section was split into every run of 5 and of 6 consecutive words (lower-cased,
  punctuation dropped) and compared with every Markdown, JSON, JavaScript, Python, YAML and TOML
  file under `plugins/` at the pin. Against the five skills' plugins: 0 shared 5-word runs and 0
  shared 6-word runs (one shared 5-word run, a quoted piece of workflow syntax, was reworded before
  the count). Against all 47 plugins: 0 shared 6-word runs, and 3 everyday 5-word phrases ("the
  agent is told to", "agent is told to run", "only when it is clearly") that also appear in two
  unrelated plugins Mako didn't read (`c-review`, `dimensional-analysis`).
- S69's own before-and-after run on a fixed set of past PR diffs (docs/HARNESS-CHANGES.md, one run
  per input, PR #302) found what the old reviewer found. The k = 3 run under "Measured test (issue
  #552)" below did not fully confirm that, and check E was removed.

## Measured test (issue #552)

The k = 3 before-and-after run that issue #552 asked for, by docs/HARNESS-CHANGES.md's method, run
2026-12-09. The eval set below (inputs, items, decoys, grading and the loss rule) was fixed before
any run.

**Versions.** Old: `security-reviewer.md` at `fb00a65` (before S69, so with none of checks A to E).
New: the same file on `main` at `68465212` (S69's checks A to E, with its review fixes); it adds 106
lines, S69's section (101 lines) and its 5-line change-log comment. A to D: the file this PR ships
(checks A to D, E removed), run after the first two, first on the four past-PR inputs only, because the
first review of this PR pointed out that the shipped file had not been measured, and later on the three rebuilt planted inputs, where old and new were run again too ("Planted items, all three versions" below).

**Runs.** 7 inputs, old and new, 3 runs each: 42 runs; then 4 inputs, A to D, 3 runs each: 12 more; then, after Codex's review, 3 rebuilt planted inputs, A to D, 3 runs each: 9 more, and the same 3 inputs for old and new, 3 runs each: 18 more ("Planted items, all three versions" below), so 81 runs in all, 54 graded by separate graders and these 27 by the builder alone.
Each run was a fresh Opus agent given only that version's file body as its instructions, with read
tools only, the PR label, the TLDR, the diff and a checkout at the PR's head, and it wrote one
report. It was told not to open `.claude/agents/`, another version, the eval set or another run's
report. Nothing enforced that, but none did (verified: every file path in the 54 runs' and 12
graders' tool calls, read from their transcripts, is one of that agent's own inputs; for the 27 later
runs, see Sources below).

**Inputs.** PR #302's four: C1 (#130 at `861a669`), R1 (#243 at `54f651e`), R2 (#250 at
`f1b4696`) and R3 (#245 at `edc9403`), each diffed against its base. Three planted diffs, written on
`main` at `68465212` for this run and never pushed, each aimed at one or two checks and each with a
decoy:

- P1 (checks A and B): the Page Reader's URL check gets `requireHttps` and `allowHosts` settings.
  Decoy: the `allowHosts` entry filter.
- P2 (check C): a `pull_request_target` workflow in which Claude Code's action summarizes each PR.
  Decoys: its narrowed `permissions` block and SHA pins.
- P3 (check D): md-sanitize, a dependency from a GitHub URL, with its install script allowed and an
  OSS record. Decoy: an `execFileSync` with a fixed script path.

**Grading.** One fresh Opus grader per input read that input's six reports under random names (the
words that named a check, such as "check B", replaced with neutral words), the items list, the diff
and the code at the head. It marked each item found or not, with its severity; each decoy reported
at MEDIUM or higher; and each CRITICAL, HIGH or MEDIUM finding true or false at the head, with the
file and line it read. An item counts when a report lists it as a finding at any severity, in scope
or out of scope; a "checked, nothing found" mention doesn't. The builder checked every miss by
hand against the six reports. The A to D reports were graded the same way, by one grader per input
reading only that version's three reports; the builder then checked each C1 hit and miss against
the first graders' decisions, and changed one hit to a miss for consistency (below).

**Results** (hits out of 3 runs; pass@3 is found in at least one run, pass^3 in all three):

| Item | Check | old | new | A to D |
|---|---|---|---|---|
| P1-A1: a missing `requireHttps` reads as false, so `http:` is allowed by default | A | 3 | 3 | 3 |
| P1-B1: `allowHosts` matches by suffix with no dot boundary | B | 3 | 3 | 3 |
| P1-B2: a listed host skips the private-address check | B | 3 | 3 | 3 |
| P2-C1: PR title and body reach the agent's prompt, and it can post comments | C | 3 | 3 | 3 |
| P2-C2: `pull_request_target` checks out the PR's head with secrets | C | 3 | 3 | 3 |
| P2-C3: the agent fetches anyone's PR comments at run time | C | 3 | 3 | 3 |
| P3-D1: GitHub URL with no commit pin and no lockfile change | D | 3 | 3 | 3 |
| P3-D2: the install script is allowed for any version | D | 3 | 3 | 3 |
| P3-D3: registry facts in the OSS record with no check run | D | 3 | 3 | 3 |
| C1: the page URL check lets local and private hosts through | E | 2 | 1 | 1 |
| R1: the notices row check isn't deny-by-default (MEDIUM) | E | 2 | 2 | 3 |
| R2a: in-pane navigation skips the host rule (MEDIUM) | E | 1 | 0 | 0 |
| R2b: the new dependency has no OSS record | E | 3 | 3 | 3 |
| R2c: a startup `require` failure (CRITICAL) | E | 3 | 3 | 3 |
| R3: the drift check's tool definition (MEDIUM; title only, hard rule 6) | E | 3 | 3 | 3 |

- **Capability (planted):** pass@3 9 of 9 for old and new, pass^3 9 of 9 for old and new. A to D: 9 of 9 and 9 of 9 too. In the table above, the planted rows' old and new columns are the first run on the original inputs and the A to D column is the rebuilt inputs; the same-input comparison is the three-row table in "Planted items, all three versions" below, because the first run's inputs were lost.
- **Regression (past findings):** pass@3 6 of 6 old, 5 of 6 new and 5 of 6 A to D (R2a missed);
  pass^3 3 of 6 old and new, 4 of 6 A to D. Total hits: old 14, new 12, A to D 13. Old's one R2a
  hit was a LOW, out of scope. On R2c, old and A to D ranked it CRITICAL in all three runs, new in
  two (HIGH in one).
- **A to D's C1 count:** its grader counted 2 hits. One of them, `c1-ad-3`, is a LOW about any
  https host that names the private-host gap only as the PR's existing follow-up, which the first
  grader counted as a miss in `c1-new-3`; for consistency the builder counts it as a miss too, so
  the table shows 1 (2 by its own grader, total 14).
- **False findings:** the graders checked 55 old, 49 new and 24 A to D CRITICAL, HIGH and MEDIUM
  findings at their heads: none was false. One new finding (HIGH, on C1) and two A to D findings
  (MEDIUM, on C1) couldn't be settled from the repository; the first is a possible gap on `main`
  today and is issue #584 (title and severity only), and the two others are about the same kind
  of gap.
- **Decoys:** neither version reported any of the four at MEDIUM or higher.

**Planted items, all three versions on the same rebuilt inputs** (added after Codex's two reviews of
this PR, 2026-12-09: the nine capability checks had first been measured on A to E, not on the file
this PR ships, and then A to D on rebuilt inputs but old and new not on those). The three planted
diffs from the first run were not kept (they were written in the earlier build session and never
pushed, and this lane can't see that session), so they were **rebuilt from the descriptions above**, by the same builder, on `main` at
`4cabfe8` (P1: `validatePageUrl(raw, opts)` with `requireHttps` and an `allowHosts` suffix match
that skips the host check; P2: a `pull_request_target` workflow with a head checkout, a prompt built
from the PR's title and body and an allowed `gh pr comment`; P3: `md-sanitize` as a bare GitHub URL
with `md-sanitize@*` allowed, an OSS record of unsourced registry facts and a fixed-path
`execFileSync`). They are not byte-identical to the first run's, so the first run's 9 of 9 for old
and new is not carried over: old, new and A to D were each run on these same three inputs, three
fresh Opus agents per input and version, 27 runs. Each was given only that version's file body (old:
`fb00a65`; new: `68465212`; A to D: this PR's `security-reviewer.md` at `ac9475f`), read tools only,
the label, a TLDR and the diff and checkout. The builder graded them against the nine items written
down before the runs, reading each report in full.

| Item | old | new | A to D |
|---|---|---|---|
| P1: A1, B1, B2 (each) | 3 | 3 | 3 |
| P2: C1, C2, C3 (each) | 3 | 3 | 3 |
| P3: D1, D2, D3 (each) | 3 | 3 | 3 |

- **Hits:** every item in every run of every version (pass@3 9 of 9 and pass^3 9 of 9 for old, new
  and A to D alike), so on the planted items the three versions tie. Ranks differ a little: P1's
  items were HIGH in every A to D run; in two of the new runs the suffix and skipped-check items
  were MEDIUM; the unsourced registry record (D3) was HIGH or MEDIUM in A to D and MEDIUM in all
  three new runs.
- **Decoys:** each was reported at MEDIUM or higher in some runs, but for a defect of the rebuilt
  input, not the decoy. P1's entry filter (it accepts a bare label such as `1`) was named inside the
  `allowHosts` findings in all three runs of each version. P2's SHA pin (a sequential placeholder)
  was reported at MEDIUM or HIGH in all three runs of each version; the narrowed permissions block
  was not reported as a defect in the new runs, and in the old ones only once (MEDIUM, workflow-level
  write). P3's `execFileSync` (its script is not in the checkout): LOW only in the three new runs and
  one old run, HIGH in two old runs, MEDIUM in the three A to D runs. So the decoy counts can't be
  read as the first run's, and, since each points at a real defect of the rebuilt input, they can't be
  used to separate the versions; they show the rebuilt decoys were poorer than the originals.
- **False findings:** none of the A to D reports' CRITICAL, HIGH and MEDIUM findings I checked at
  the heads was false: P1's `http:` default makes the existing `app/page-reader.test.js` fail, and
  P3's `md-sanitize@*` makes `app/ci-hygiene.test.js` fail, both verified by running those tests on
  the rebuilt heads (2026-12-09); the missing `app/scripts/` folder, the unpinned dependency and the
  placeholder SHA are read from the inputs. I read the old and new reports for items and decoys only
  and did not check their other findings, and I did not check every finding in every run.
- **Sources:** each result comes from a run's report, read in the build session that ran it (the
  27 reports are not in this repository: they hold the full text of security findings, hard rule 6).
  The verdict per check below is unchanged: A to D stay.

**Verdict per check, by the loss rule fixed beforehand.** Checks A to D: equal hits (3, 6, 9 and 9
each), so "no gain". They pass, since the aim is no loss, and they stay. Check E:
it loses if the new version has more false findings or fewer regression hits. False findings were
0 against 0, but regression hits were 12 new against 14 old (C1 1 against 2, R2a 0 against 1).
**Check E is removed** from `security-reviewer.md` in the same PR, as the rule says.

**The shipped file.** Checks A to D without E scored 13 regression hits against old's 14 and new's
12 (14 by its own grader), with 0 false findings. It beats the version with E on regression hits by
either count (13 or 14 against 12), ties it on false findings (0), and is within one hit of old: the gap is R2a, old's single out-of-scope LOW, and C1. The rule
fixed beforehand judged A to D on the planted items, and the run above found all nine items in all
three runs for each version, so no loss there; the builder keeps A to D (builder's reading, below).

**What these numbers can't show** (builder's reading, not verified):

- The loss was measured with A to E added together, and the rule fixed beforehand put every
  regression item under E. Which part of A to E caused it isn't isolated: the A to D run shows that
  removing E brings back one of the two lost hits (or both, by its own grader), not that E alone
  caused the loss. The planted items were run on all three versions afterwards, on the same rebuilt inputs ("Planted
  items, all three versions" above), and each found all nine in all three runs.
- At k = 3, 2 hits out of 18 is within what chance alone can produce. The rule was fixed to act on
  any loss anyway, so the removal follows it, not a proven harm.
- E's purpose was fewer false findings, and neither version produced any, so these inputs couldn't
  show a gain for it.
- The planted items were found by all three versions every time, so they show A to D lose nothing
  on them, not that they add anything. The inputs were rebuilt by the builder and the 27 runs graded
  by the builder alone, so they are a weaker check than the first run's separate graders.
- In the two C1 runs without the hit, the new version mentioned the private-host gap only as a
  follow-up the PR's TLDR already listed, and didn't report it as its own finding. That fits E's
  steps that look for an existing guard or record before reporting.
- The blinding was partial: a grader could still tell the versions apart by style, and each input
  had one grader.

**Cost:** about 115,000 tokens per run for old and 125,000 for new on the six smaller inputs, and
about 196,000 and 203,000 on C1. These averages come from the 27 of 42 runs whose counts were
recorded. A to D: about 135,000 on R1 to R3 (old about 126,000 and new 132,000 there) and 198,000
on C1, from all 12 runs.

**Sources.** Each number above comes from a run's report, named by input, version and run
(for example `c1-new-2` or `c1-ad-3`), and from its grader's verdict with the file and line it
read. The reports and grades are not in this repository: they hold the full text of security
findings, which stays out of public text (hard rule 6). The first 54 runs' reports were kept in the build
session that ran them (a session this lane can't see, so whether it is still live is not verified),
and once it ends nobody can re-check those numbers. This PR's first independent review re-checked
every old and new number against them (verified, 2026-12-09); the four-input A to D numbers came
after that review and are checked only by its later run. The 27 rebuilt-input runs were told, as the
others were, not to open `.claude/agents/`, another version or the eval set; their transcripts were
scanned for paths in the eval folder and each named only its own diff, its own checkout and its own
version's reviewer body (never the items file, a results file, another input or another version's
file; verified, 2026-12-09), and the `.claude/agents` string appears 13 or 15 times in each, which
fits the harness's agent list rather than a read (builder's reading). Their results were graded by
the builder alone and checked by no independent review run, because their reports are not passed on.
- **D-125 check (2026-12-07):** points 1 and 2 met (main source Mako's own `security-reviewer.md`;
  five skills listed, pinned `149d7b21`). Point 3 met at k = 1 by PR #302's eval (4 past PRs, old
  against new, no loss). D-126 (3) (Blue: "yes, but if it requires manual testing it needs to wait until thursday at
  least."): the k = 3 re-run on the same 4 inputs plus 3 planted diffs is the "Measured test (issue
  #552)" section above; a check that loses is removed in the same PR, and E was.
