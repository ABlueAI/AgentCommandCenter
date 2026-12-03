# S73: how the control room's agent list is organised

2026-12-03. Plan row S73 (docs/PLAN-1.1.md), PR #402. Blue's words are in docs/DECISIONS.md
(2026-12-03): hide old and automatic worktrees, at most 8 rows on the main screen, optional names,
Codex and Claude told apart, agent worktrees stored outside the workspace, a faster list. The
question here: is there a maintained open-source project to adopt for the list, or patterns to mine?

Blue's verdict, word for word: none given. Verdict: **PATTERN-MINE**, 🤖 builder's default (D-090),
which Blue's merge of PR #402 approves.

Research was done by a cloud session on 2026-12-03. Each fact is **verified** (V, from the linked
primary source, read that day) or **not verified** (NV, with how to check it). conductor.build,
emdash.sh and vibekanban.com were outside the session's network, so their own sites weren't read;
facts that only they hold are NV. Repository files were read on github.com and
raw.githubusercontent.com.

## Options

| Tool | What it is | Licence | How the list is grouped | Provider shown as | Worktrees stored | China-origin agents offered |
|---|---|---|---|---|---|---|
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | Go terminal app, needs tmux (V) | AGPL-3.0 (V) | Sessions can be paused and resumed; no grouping or status filter in the README (V) | A named profile picked when a session starts (V); whether the list shows it is NV (run it) | `~/.claude-squad/worktrees/<branch>_<time>`, one user-level folder ([worktree.go](https://github.com/smtg-ai/claude-squad/blob/main/session/git/worktree.go), [config.go](https://github.com/smtg-ai/claude-squad/blob/main/config/config.go), V) | None named; README names Claude Code, Codex, Gemini, Aider, OpenCode, Amp (V) |
| [Orca](https://github.com/stablyai/orca) | Desktop app, Electron 45 as a dev dependency (V, `package.json`) | MIT (V) | A "Needs you" section where an agent waits on a question (V, README screenshot caption); archive NV | Each agent's logo by its name (V, README) | NV (README gives none; check its settings docs) | Yes: Qwen Code, Kimi, DeepSeek Harness, MiMo Code and ZCode among its 34 agents (V, README) |
| [Emdash](https://github.com/generalaction/emdash) | Desktop app for parallel agents (V); Electron NV (root `package.json` only allows its build script) | Apache-2.0 (V) | Archive preferred over delete (NV: third-party copies of its docs; check emdash.sh/docs/tasks) | Detects installed provider CLIs (V); badge NV | NV: copies of its docs disagree (`~/emdash/worktrees` or a sibling `../worktrees`) | Yes: Qwen Code (V, README) |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | Kanban board plus agent workspaces; "sunsetting" (V, README) | Apache-2.0 (V) | Pinned first; archived hidden behind "View Archive" ([managing-workspaces.mdx](https://github.com/BloopAI/vibe-kanban/blob/main/docs/workspaces/managing-workspaces.mdx), V) | NV | `%TEMP%\vibe-kanban\worktrees` on Windows by default (V, same page) | Yes: Qwen Code ([supported-coding-agents.mdx](https://github.com/BloopAI/vibe-kanban/blob/main/docs/supported-coding-agents.mdx), V) |
| [Crystal](https://github.com/stravu/crystal) | Desktop app for Claude Code and Codex in worktrees; deprecated February 2026, replaced by Nimbalyst (V) | MIT (V) | NV | NV | NV | None named (V, README) |
| [Claude Code desktop](https://code.claude.com/docs/en/desktop) (closed) | Anthropic's app; pattern reference only | product | Group and sort menu; archived sessions in their own tab; optional auto-archive when the PR merges or closes (V) | Model picker per session (V) | `<project-root>/.claude/worktrees/` by default, a setting moves it (V) | n/a |
| Conductor, Codex desktop app, Cursor background agents (closed) | Pattern references only | product | NV: their docs hosts were outside this session's network | NV | NV (third-party posts say `~/conductor/workspaces`) | NV |

Vibe Kanban was removed from Mako in 1.0, and Blue dropped Nimbalyst on 2026-11-18 (docs/PLAN-1.1.md);
neither is a candidate.

## Why not ADOPT or FORK

- **No list component exists to take.** Every candidate is a whole app (a TUI or a desktop app with
  its own stack and state), not a list widget Mako's plain-JavaScript renderer could use.
- **Claude Squad is AGPL-3.0**, and Mako is MIT: its code can't come in, only ideas. It is also Go
  and tmux, with no native Windows.
- **Orca, Emdash and Vibe Kanban offer China-origin agents** (Qwen Code at least; Orca also Kimi,
  DeepSeek and others). Code Mako takes in would need them removed (AGENTS.md "No China-origin AI").
- **Vibe Kanban is sunsetting and Crystal is deprecated**: nothing to depend on.

## Patterns Mako takes

- **Status first.** Live rows are grouped "Needs you" (waiting for input, failed or ready for
  review), then "Working". Orca's "Needs you" section is the closest match (V).
- **Finished and automatic work out of sight.** Collapsed groups with a count, closed by default:
  "Automatic", "Other apps" and "Finished", like Vibe Kanban's "View Archive" and the Claude app's
  Archived tab (V).
- **Provider as a badge**, a Claude or Codex badge on each row (Orca shows a logo per agent, V),
  not a folder per provider; Codex and Claude get sub-groups only under "Other apps".
- **One central user-level folder** for new worktrees, `%LOCALAPPDATA%\Mako\worktrees\<repo>\<id>`,
  as Claude Squad keeps `~/.claude-squad/worktrees` (V). Not `%TEMP%` (Vibe Kanban's default, V),
  which Windows clean-up may empty (builder's reading), and not inside the workspace (the Claude
  app's default is inside the project, V), so the repo rail shows only real repositories.
- **Optional names**: a typed name in quotation marks, otherwise the date and a short title.

The rule of at most 8 visible rows is Blue's own (2026-12-03, "should not show more than 8"), not
taken from any tool: none of the sources read publishes a fixed row cap.

## China-origin check and pin-and-scan

Nothing is installed and no code is copied (patterns only), so the pin-and-scan step has nothing to
scan. The China-origin agents listed above are named here only as a reason not to adopt; Mako offers
none of them.
