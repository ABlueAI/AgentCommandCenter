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
| **Claude Squad** (`smtg-ai/claude-squad`) | AGPL-3.0 (LICENSE.md: "GNU AFFERO GENERAL PUBLIC LICENSE, Version 3"); latest release v1.0.20, "20 Aug" (the page showed no year) | A terminal app that runs Claude Code, Codex, Gemini, Aider and other agents side by side: each session in its own tmux session and git worktree, on its own branch. A list of sessions to move through, with a preview and a diff tab; `-y, --autoyes` ("[experimental] ... automatically accept prompts"); `c` "Commits changes and pauses the session", `r` resumes it, `s` commits and pushes the branch. Needs tmux, so not native Windows. Its README mentions no limit on sessions, no schedule and no end time. | **PATTERN-MINE** (Blue's verdict). The pattern: one list of sessions with their state, pause and resume per session that keeps the branch, and one switch for how freely sessions run. Mako has worktrees and panes already; what it lacks is the mode with an end. AGPL-3.0 code can't go into MIT Mako, and tmux doesn't fit Windows, so no code is taken. Auto-yes is not adopted as is: Mako's authority levels (S10) and the safe phrase (S79) decide what a pane may do on its own, and a mode never widens them. |
| **Vibe Kanban** (`BloopAI/vibe-kanban`) | Apache-2.0; the README opens "Vibe Kanban is sunsetting" | A kanban board of coding-agent workspaces (a branch, a terminal and a dev server each), served as a local web UI through `npx`. No modes, schedule, end time, lane limit or usage target mentioned. | No: being shut down, and it has nothing on pacing or ends. |
| **Crystal** (`stravu/crystal`) | MIT; the README says "Deprecated: February 2026" and "Crystal Is Now Nimbalyst" | An Electron desktop app that runs Codex and Claude Code sessions in parallel git worktrees. No modes, schedule, end time, lane limit or usage target mentioned. | No: deprecated. Its successor, Nimbalyst, is a later look if S95's session list needs more (not read for this record). |
| **Build the modes in Mako** | n/a | A per-repository mode with an end date, read by the Composer's dispatch before it starts a lane, and shown in the control room's top bar next to Pause all. | **Yes**, on Claude Squad's pattern: none of the three has modes or ends, which is what D-117 asks for. |

No package is installed, so no pin-and-scan step runs. None of these is a model or hosted AI, and
none calls one from a company based in China, so the China-origin check has nothing to flag; the
agents each runs are the user's own choice.

## Verdict

**PATTERN-MINE** Claude Squad (Blue's, above), and build the modes in Mako (🤖 builder's default,
D-090; Blue's merge of the D-117 plan-change PR approves it). Vibe Kanban and Crystal: no.
