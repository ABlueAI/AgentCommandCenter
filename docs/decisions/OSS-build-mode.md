# S95: OSS record for the build mode switch

2026-12-09, by a Claude cloud session (build lane C) writing the D-117 plan change. S95 adds per-repository
build modes (off, steady, full tilt), each setting how many agent lanes run, how far they build
ahead, the PR sweeper's speed and the usage target (docs/DECISIONS.md, D-117; docs/PLAN-1.1.md,
"S95 details"). Mako is MIT-licensed, Electron, Windows first, and already runs each agent in its
own git worktree and pane.

## Blue's verdict (word for word)

> **Date and verdict:** 2026-12-08, PATTERN-MINE: "adopt the pattern ... from Claude Squad"

Relayed by his desktop main chat (Mako main) to the session that wrote this record; not verified
here, since this cloud session can't see that chat. "Adopt the pattern" is read as PATTERN-MINE:
Mako takes Claude Squad's ideas, not its code (its licence is AGPL-3.0, below).

## Options

Each read first-hand on 2026-12-09 from the project's own GitHub page and licence file (**verified**
by that read, through a web fetch; the licence names are each file's own first lines).

| Option | Licence, state | What it does | Fit for Mako |
| --- | --- | --- | --- |
| **Claude Squad** (`smtg-ai/claude-squad`) | AGPL-3.0 (LICENSE.md: "GNU AFFERO GENERAL PUBLIC LICENSE, Version 3"); latest release v1.0.20, "20 Aug" (the page showed no year) | A terminal app that runs Claude Code, Codex, Gemini, Aider and other agents side by side: each session in its own tmux session and git worktree, on its own branch. A list of sessions to move through, with a preview and a diff tab; `-y, --autoyes` ("[experimental] ... automatically accept prompts"); `c` "Commits changes and pauses the session", `r` resumes it, `s` commits and pushes the branch. Needs tmux, so not native Windows. Its README mentions no limit on sessions, no schedule and no end time. | **PATTERN-MINE** (Blue's verdict). The pattern: one list of sessions with their state, pause and resume per session that keeps the branch, and one switch for how freely sessions run. Mako has worktrees and panes already; what it lacks is the mode with an end. AGPL-3.0 code can't go into MIT Mako, and tmux doesn't fit Windows, so no code is taken. Auto-yes is not taken as a mode setting (D-117): Mako's authority levels (S10) and the safe phrase (S79) decide what a pane may do on its own, and a mode never widens them. |
| **Vibe Kanban** (`BloopAI/vibe-kanban`) | Apache-2.0; the README opens "Vibe Kanban is sunsetting" | A kanban board of coding-agent workspaces (a branch, a terminal and a dev server each), served as a local web UI through `npx`. No modes, schedule, end time, lane limit or usage target mentioned. | No: being shut down, and it has nothing on pacing or ends. |
| **Crystal** (`stravu/crystal`) | MIT; the README says "Deprecated: February 2026" and "Crystal Is Now Nimbalyst" | An Electron desktop app that runs Codex and Claude Code sessions in parallel git worktrees. No modes, schedule, end time, lane limit or usage target mentioned. | No: deprecated. Its successor, Nimbalyst, was dropped by Blue on 2026-11-18 (docs/PLAN-1.1.md). |
| **Build the modes in Mako** | n/a | A per-repository mode with an end date, read by the Composer's dispatch before it starts a lane, and shown in the control room's top bar next to Pause all. | **Yes**, on Claude Squad's pattern: none of the three has modes or ends, which is what D-117 asks for. |

No package is installed, so no pin-and-scan step runs. None of these is a model or hosted AI, and
none calls one from a company based in China, so the China-origin check has nothing to flag; the
agents each runs are the user's own choice.

## Verdict

**PATTERN-MINE** Claude Squad (Blue's, above), and build the modes in Mako (🤖 builder's default,
D-090; Blue's merge of the D-117 plan-change PR approves it). Vibe Kanban and Crystal: no.

## Sources (D-125, 2026-12-09)

Added for D-125, the pattern-mining rule (docs/DECISIONS.md, 2026-12-07; Blue: "Yes, add the rule").
This record was written before D-125 was recorded in the repo (PR #547). The same section is in
`OSS-composer.md` ("Sources (D-125, 2026-12-07 audit)"); issue #561 asked for it here.

- **Main source:** Claude Squad (`smtg-ai/claude-squad`, AGPL-3.0), the one skeleton. The release read
  is v1.0.20, the latest on the project's GitHub page when this record was written (its date showed
  "20 Aug", no year). **Design taken, not code**, each part with its reason (D-125 item 2):
  1. *Its list of sessions with each session's state:* so one view says what is running, which is what
     the mode's end date needs to be seen against.
  2. *Pause and resume per session, keeping the branch:* so a mode that drops to steady at its end
     date can park lanes without losing work.
  3. *One switch for how freely sessions run:* the shape of a single mode setting only. This part is
     the builder's reading beyond D-117's two listed parts (session list, pause and resume), taken
     from Claude Squad's README (its list of command-line flags); Claude Squad's auto-yes is not taken as a mode setting (D-117).
  No file, text or code from it goes into Mako (AGPL-3.0 can't go into MIT Mako, and it needs tmux).
- **Pin (S95, PR #667, 2026-12-11).** The three parts above are pinned to Claude Squad's release tag
  `v1.0.20`, commit `11630a8f08608e7cd46c0314bb33066d05de4b58` (**verified**: `git ls-remote
  https://github.com/smtg-ai/claude-squad` on 2026-12-11 shows that tag at that commit; the branch
  head was then `070eb9387cda2be2e64aa1a32ee81be160c457a1`). S95 read no file there: the parts are
  design only, from the README and licence read on 2026-12-09, so no file is listed. That the README
  read on 2026-12-09 matches this tag is the builder's reading (it was the latest release then).
  The pin came after S95's first build commit, not before as this record asked; the build commits
  take no code or text from it, so the order changes nothing (builder's reading).
- **Reference only, not borrowed:** Vibe Kanban and Crystal (the options table above). Neither has modes,
  ends or pacing, and both are being shut down.
- **Measured test (D-125 item 3).** The baseline is how Mako paces lanes today, with no mode in the
  app: the settings D-114, D-115 and D-116 keep by hand in AGENTS.md, the runner's stored prompt and
  the sweeper's schedule, and from 2026-12-13 (D-131) the main chat's "steady by hand" (docs/PLAN-1.1.md, "S95
  details", "Until S95 is built"). Nothing there refuses a lane over the limit, and an end date is
  remembered by a person. S95 ships only if it is at least as good as that baseline (D-125's words),
  measured on the S95 row's "Done when" tests, which include: a lane over the mode's limit, a
  build-ahead deeper than the mode allows and a bundle outside full tilt are each refused at dispatch;
  off and full tilt are refused without a future end date; the drop to steady at the end date holds,
  also when it passed while Mako was closed; an unreadable or unknown stored mode shows steady with a
  notice, never full tilt. One full-tilt week under S95 then shows the drop to steady in the evening
  merge lists on its end date (the baseline's drop is by hand). **Builder's reading** of what D-125
  means for a mode switch with no content to compare; not verified with Blue.
