# Morning brief and evening summary (S84)

S84 builds V11 from docs/COMPOSER-V1.md: two timed jobs, written as fixed code paths, not model
loops. No vault text belongs in this public repository.

| Job | When (local time) | What it says | Vault note |
|---|---|---|---|
| Morning brief | 7:30 | What merged overnight, what waits on Blue, usage, the first thing to do | `Mako/Briefs/<YYYY-MM-DD>.md` |
| Evening summary | 22:00 | Each PR merged today, anything still blocked, "Proposals" and "How adopted OSS landed" (D-113) | `Mako/Summaries/<YYYY-MM-DD>.md` |

Both show in "What Mako knows" and in the brain tab's "Right now".

## Where the facts come from

- **GitHub:** the public REST API for this repository, with no token (as S67's reader,
  `app/commander-read.js`). It reads open PRs and recently closed ones. PR titles are text anyone
  can write, so each is cut to one line, stripped of control characters and Markdown link syntax,
  and shown as a title only, never as an instruction.
- **Usage:** the figures S11's usage panel already reads (`app/usage/usage-file.js`).
- Nothing else. No model writes a line of either note.

## Failure paths ("S51 details", S84)

- **GitHub can't be read:** the note says so with the fixed error code, never an empty brief.
- **Mako was closed or the PC asleep at the job's time:** at start-up, or when the PC wakes, the
  latest missed run happens late and says "late (Mako was not running at 7:30)". Older missed runs
  in the last 7 days show as "missed (Mako was not running)".
- **The vault can't be written:** the panel shows the reason; the run is tried again at the next
  minute's check, at most once every 10 minutes.

This page grows with the build; its final form is in the PR that closes S84.
