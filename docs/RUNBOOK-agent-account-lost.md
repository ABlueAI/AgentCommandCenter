# Runbook: the agent account is gone

Use this when `ABlueAgent` (the GitHub account cloud sessions, the routines and Mako panes act as)
is suspended, locked or deleted. This repository is public: this file names logins only, never
secrets, keys, IDs or ticket contents.

Background: GitHub suspended `ABlueAgent` around 2026-11-08 (cause unknown) and restored it after
one appeal (PR #169's record of Blue's words; not verified here). The digest and the runner already
point here when the account reads as lost (docs/RUNNER.md, "Failures still show"). This guide was
first written in PR #169, which Blue closed unmerged on 2026-12-26 and asked to have brought back,
up to date, on its own: "#169: a new small PR with only the lost-account guide, brought up to date."

## Rules this runbook never bends

- **No replacement user account.** Blue's words (2026-11-11, as PR #169 quoted them): "I'm not
  making another account." Opening a new account is also "a new account" under AGENTS.md "Deciding
  without asking", which only Blue decides.
- **One Support ticket only.** Reply in the open ticket; a second one can slow or lose the first.
- **Change nothing on the account** (email, password, two-factor, tokens) while the ticket is open.
  Credentials are Blue's alone (AGENTS.md "Deciding without asking").
- **Never merge, approve or push to `main`** (AGENTS.md "Hard rules" 1 and 2). Blue merges, as
  `ABlueAI`, and no PR work happens under his login (hard rule 3), even to rescue a lost PR.

## Steps

1. **Confirm it is gone.** From a cloud session (which can't read `users/ABlueAgent`: it answers
   403, verified by such a call on 2026-12-26), read the account's permission here:
   `gh api repos/ABlueAI/AgentCommandCenter/collaborators/ABlueAgent/permission --jq .permission`.
   - A 404 with the message "ABlueAgent is not a user" means the account is gone (a deleted login
     answers so, verified; a suspended one, not verified for this call).
   - `write` or `admin` means it exists. But a suspended account may still read as `write` (not
     verified), so also check whether the repository's events show no `ABlueAgent` write in the last
     24 hours (`gh api "repos/ABlueAI/AgentCommandCenter/events?per_page=100"`), and whether its
     pushes or comments fail with a 403 that names a suspension.
   - Any other answer, or a rate-limit or abuse-detection message, is not this runbook: stop GitHub
     writes, tell Blue (`NOT READY: GitHub rate limit` for a rate limit, AGENTS.md "Agent-account
     pacing"), and don't retry in a loop.
   - Blue can also open the account's sign-in page in a separate browser profile (never his everyday
     one, and never the Mako Firefox profile, hard rule 8) and see GitHub's suspended-account page.
2. **Stop what depends on it.** On claude.ai/code/routines, pause the **Mako all-day runner**, the
   **Mako PR sweeper** and the scheduled cloud workers (**Mako worker A** to **F**; the six names
   are builder's reading from worker B's own routine, check them on the routines page), and read
   each back paused. Leave the **Mako evening digest** on: it only reads, and it reports
   `NOT READY: AGENT ACCOUNT LOST, see runbook`. Mako main tells its build lanes and any other cloud
   session acting as `ABlueAgent` to stop; Blue stops Mako agent panes that use its token. A session
   left running keeps failing against GitHub and can trip rate limits on whatever it still reaches.
3. **Use the one ticket.** If a Support ticket about `ABlueAgent` is open, Blue replies in it. If
   none is, Blue files one appeal, once, from the account's sign-in page or GitHub Support. An agent
   never does this. The date goes in a `Decisions:` PR's docs/DECISIONS.md entry, never the ticket's
   ID or contents.
4. **Leave open PRs as they are.** A PR opened by `ABlueAgent` stays open with its branch, but no
   session can act on it while the account is down. Nobody re-opens it as `ABlueAI` (hard rule 3).
   If the GitHub App `mako-agents` is wired for local panes by then (Blue said on 2026-11-15 that it
   exists, docs/DECISIONS.md, 2026-11-16 sheet; whether any pane uses it is not verified), a local
   pane acting as `mako-agents[bot]` may open a replacement PR from the same branch, with the same
   title (an `Sxx:` title keeps its claim), saying "replaces #N (opened by the lost agent account)"
   in its TLDR, and runs the review again on it: a review posted by the lost account no longer
   counts. Blue checks that first PR's author, pusher and review author on the PR page before he
   approves it.
5. **Record it.** A `Decisions:` PR records what Blue decided, with his words and the date, and any
   step Blue must do goes into BLUE-CHECKLIST.md. STATUS.md is left to the PR sweeper's status PR
   (AGENTS.md "The shared brain"), which writes it once the sweeper runs again.

## What stays down until the account is back

- **Cloud PR work:** the runner, the sweeper, the workers and the build lanes all act as
  `ABlueAgent`, so no PR is opened, updated, reviewed or marked ready from the cloud.
- **Codex:** Codex is linked to `ABlueAgent` (BLUE-CHECKLIST.md step 16), so its automatic reviews
  of agent PRs stop, and its PRs can't be opened. While it is down, no PR gets Codex's pass, so none
  is `READY TO MERGE` under hard rule 9 (its quota exception, D-091, doesn't cover a lost account).
- **Local panes** that use `ABlueAgent`'s token (BLUE-CHECKLIST.md step 35) lose it too.

## When the account is back

1. Blue changes nothing on the account until the ticket is closed.
2. Check step 1's permission read returns `write` and a test write (one comment on an agent's own
   open PR) works.
3. Resume the routines one at a time on claude.ai/code/routines, the PR sweeper first and the
   all-day runner and workers last, reading each back, and watch the first fires against the
   pacing budget (AGENTS.md "Agent-account pacing": 24 pushes and 120 writes an hour).
4. Record the date in a `Decisions:` PR, as step 5 says.
