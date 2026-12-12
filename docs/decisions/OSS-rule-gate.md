# OSS record: the rule gate and rule register (R6)

**Verdict: BUILD FRESH, as an extension of `.claude/hooks/account-guard.js`.** 🤖 builder's default
(D-090), which Blue's merge of PR #676 approves. Blue's words for the task, 2026-12-11: "yes like
this but targeted. not optional. direct acknowledgement, keeping usage low to keep the agent
receptive to rules and reacting properly." and "A guard for every hard rule - yes".

## What is needed

A Claude Code `PreToolUse` hook that (1) makes an agent acknowledge a short, action-specific set of
this repository's rules by ID before it pushes, opens a PR, marks one ready, comments or edits a rule
file, and (2) refuses what a program can check (login, the stop after a rate-limit reply, banned text, merge tools,
READY TO MERGE claims). Plus a register mapping every AGENTS.md rule to its enforcer, checked by a
test. Windows first, no new dependency on Blue's PCs.

## Options looked at (builder's reading; none installed or run)

| Option | What it is | Why not adopted |
|---|---|---|
| Open Policy Agent / Conftest | General policy engine (Rego) for config and CI checks | A second language and a Go binary on every PC for a hook that needs Node's existing parser; checks files, not an agent's tool calls with acknowledgement. |
| GitHub rulesets, push protection and secret scanning | GitHub's own server-side guards | Already used for HR-1 and HR-2 (the register names them). They can't make an agent acknowledge rules, can't see a comment before it is posted, and repository settings are Blue's alone. |
| Claude Code permission rules (`.claude/settings.json` deny) | Static allow and deny by command pattern | Already used. Patterns can't count pushes, read a body file or ask for an acknowledgement. |
| pre-commit / pre-push git hooks (pre-commit.com, husky) | Local git hooks | Run only for git, not for `gh api` comments or MCP tools, and live in `.git/hooks`, which a fresh worktree or cloud clone doesn't have. |
| Third-party Claude Code hook collections | Community hook scripts | None found that does acknowledgement-by-ID; adopting loose hook code into a guard path is what AGENTS.md "Engineering rules" forbids without a pinned FORK. |

## What is reused

`account-guard.js`'s own shell and PowerShell parsers (`splitCommands`, `splitPowerShell`) and its
PATH lookup (`resolveProgram`, absolute PATH entries only), so one parser decides what a command is.
No outside code is copied.

## Evidence it works

`app/rule-gate.test.js` tries each guarded violation and sees it refused (break-it tests), and
`app/rule-register.test.js` proves every AGENTS.md rule has a register row; both run in "App tests
(Windows)", a required check.
