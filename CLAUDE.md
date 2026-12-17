# Mako: Claude Code instructions

All project rules live in AGENTS.md, shared with Codex and GPT so every agent works from the same
rulebook:

@AGENTS.md

Claude-specific notes:

- Start every session with the brief (`node scripts/brain.js brief`) and the pack for your task
  (`node scripts/brain.js pack <kind> <id>`), built from `STATUS.md`, `docs/PLAN-1.1.md`,
  `docs/DECISIONS.md` and `BLUE-CHECKLIST.md` on `main`; read those masters in full only on the
  triggers AGENTS.md "The shared brain" lists, or when the script fails (then say so). The exception:
  a PR sweeper fire whose change-check finds nothing changed, which stops there (AGENTS.md "The
  shared brain").
- In cloud sessions, stay subscribed to your own PR and fix CI failures and review findings until it
  is green, then update the TLDR and mark it ready.
- `.claude/settings.json` denies merge and push-to-main tools. Do not work around it.
- Under Blue's own GitHub login (`ABlueAI`, e.g. the desktop app), do no PR work: see AGENTS.md "No PR
  work under ABlueAI's login". Its account-guard hook blocks it.
