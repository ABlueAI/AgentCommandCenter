# R4: the dispatcher

2026-12-11. Verdict: **BUILD FRESH**, 🤖 builder's default (D-090), which Blue's merge of PR #674
approves. No package is installed, so the pin-and-scan step (the China-origin check included) has
nothing to scan: the workflow uses only `actions/checkout` and `actions/github-script`, both already
pinned and used by the plan sync and the merge audit.

What R4 needs: apply docs/WORKER.md step 0's rules to GitHub's state with no Claude tokens, keep one
"Merge list" issue, raise a dead-man alert, and start a worker routine through its `/fire` endpoint
(a research-preview API: https://platform.claude.com/docs/en/api/claude-code/routines-fire, read
2026-12-11), all inside this repository's trust rules (no `pull_request_target`, no token for a
branch's workflow).

Options considered (from the builder's knowledge of these tools; not re-checked on the web today):

| Option | Fit | Verdict |
|---|---|---|
| GitHub's own auto-merge, merge queue and required reviews | They act on merges, which no agent may do (hard rule 1), and know nothing of workers, step 0 or Codex's pass. | Not used |
| Mergify, Kodiak, bulldozer (merge bots) | Built to merge or queue merges; a paid or broad-access app, and merging is Blue's alone. | Not used |
| Probot apps and generic "PR dashboard" actions | A hosted app with its own credentials (a new account and a new credential) or a list without step 0's rules. | Not used |
| `app/commander-read.js` (in this repository) | Already reads PRs and lock markers for the commander; its lock-marker parser is reused. Its PR summary targets the commander's counts, not step 0. | Part reused (`lockExpiries`) |
| Small script on `actions/github-script` + GitHub REST | Does step 0 and the list in one tested file, no new dependency, the same pattern as the plan sync (docs/decisions/OSS-plan-sync.md). | BUILD FRESH |

The decision logic is `.github/scripts/dispatch.js`, its tests are `app/dispatch.test.js`, and the
workflow is `.github/workflows/dispatch.yml`.
