# Setup: Agent Command Center on Windows

A step-by-step build of a parallel-agent workflow using tools you already own. ~90 min
total, but each phase stands alone — you have a useful setup after Phase 2.

Prereqs: Git, Node.js 22.12.0+ for Mako, and Claude Code installed and connected to GitHub.
Default shell is **PowerShell**; fall back to **WSL2** if you hit path/shell friction.

---

## Phase 0 — Turn this kit into its own repo (5 min)
This folder is your home base. Make it a real repo:

```powershell
cd path\to\agent-command-center
git init
git add .
git commit -m "Agent Command Center starter kit"
# Optional: create an empty repo on GitHub, then:
git remote add origin https://github.com/<you>/agent-command-center.git
git push -u origin main
```

`CLAUDE.md` here is read automatically by any Claude Code session started in this folder.

---

## Phase 1 — Understand git worktrees (10 min)
This is THE concept that makes parallel agents safe. See `docs/WORKTREE-CHEATSHEET.md`
for the full mental model. Try it on a throwaway repo first:

```powershell
cd path\to\your\repo
git worktree add ..\repo-agent1 -b agent1-task
git worktree add ..\repo-agent2 -b agent2-task
git worktree list
git worktree remove ..\repo-agent1   # cleanup later
```

Two sibling folders, each on its own branch, one shared history. That's the whole trick.

---

## Phase 2 — Manual parallel agents (15 min) — the $0 foundation
This is "multiple agents at once" at its core. No extra tools.

```powershell
# Window 1
..\agent-command-center\scripts\new-agent.ps1 -Task task-a
cd ..\<repo>-task-a
npm install   # each worktree has its own node_modules
claude

# Window 2 (new PowerShell tab)
..\agent-command-center\scripts\new-agent.ps1 -Task task-b
cd ..\<repo>-task-b
claude
```

Two independent Claude Code instances, each isolated to its own branch. Give each a small
task. When one finishes: review its diff, open a PR, merge on GitHub. **If you stopped
here you'd already have the core workflow.** Everything below is a nicer control surface.

---

## Phase 3 — Run the agents from Mako (20 min)
Mako is the control surface for the same workflow. Install and start it with
[INSTALL-WINDOWS.md](INSTALL-WINDOWS.md). Then:
1. Write the brief first: fill in `prompts/TASK-BRIEF-TEMPLATE.md`. The brief is the single
   biggest quality lever.
2. Press **+ New**, pick the **Builder** role (or **Plain** for a Codex or Gemini CLI) and a
   task name: Mako creates an `agent/<task>` worktree (the same `scripts/new-agent.ps1` as
   Phase 2) and opens the agent in its own terminal. Paste the brief there. The other roles
   run in an existing checkout and make no worktree.
3. Review the diff, send feedback in the agent's pane, and merge on GitHub when it is clean.

It uses your existing Claude Code (and Codex once added), with no new model bill. Mako 1.0
removed the Vibe Kanban board this phase used to set up (its maker shut down in April 2026;
[RELEASE-NOTES-1.0.md](RELEASE-NOTES-1.0.md)). Phase 2's manual flow stays your
dependency-free bedrock.

---

## Phase 4 — Drop in your project brief as CLAUDE.md (10 min)
Already done for *this* repo (`CLAUDE.md` in the root). For **each project repo** you run
agents against, add a `CLAUDE.md` describing *that* project + these conventions, so every
agent boots already knowing the project, your plan→review→test→human-merge discipline,
and what's out of scope. You stop re-explaining the project every session.

> Tip: use "How work flows" and "Out of scope unless Blue explicitly approves the guardrails first"
> in this repo's `AGENTS.md` as references for each project's `CLAUDE.md`, and write its
> "What this project is" section to match that project.

---

## Phase 5 — Optional: add a second model (Codex CLI) (15 min)
Route work across models — Claude for deep reasoning, Codex for a second opinion. Install
the Codex CLI, sign in with your OpenAI account, and start a Codex pane in Mako next to the
Claude panes (one agent builds, another reviews). Skip for day one — it's a
bolt-on, not a dependency.

---

## Phase 6 — One real run, end to end (10 min)
Prove the whole loop on something small and real:
1. Write a brief for a tiny, low-risk change (a copy tweak, a small helper, a test).
2. Let the agent build it in its worktree.
3. Make sure tests run and pass.
4. Review the diff yourself.
5. Merge the PR.

That round trip — **brief → agent builds in isolation → tests → your review → merge** — is
the entire engine. Everything fancier (more agents, more models, automation) is just
volume on top of this loop.

---

## Deliberately NOT doing yet (the real time sinks / risk)
- Autonomous "fix production error → auto-PR → auto-merge" loops.
- Full observability wiring (Sentry, PostHog).

Add them later, gradually, and keep a **human merge gate** on anything touching auth,
payments, or customer data. The setup above is complete and useful without them.
