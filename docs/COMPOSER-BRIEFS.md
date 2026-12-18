# Morning brief and evening summary (S84)

S84 builds V11 from docs/COMPOSER-V1.md: two timed jobs, written as fixed code paths, not model
loops (`app/composer/daily-notes.js`). No vault text belongs in this public repository.

| Job | When (the PC's local time) | What it says | Vault note |
|---|---|---|---|
| Morning brief | 7:30 | The first thing to do, usage, what merged since 22:00 yesterday, and what waits on Blue | `Mako/Briefs/<YYYY-MM-DD>.md` |
| Evening summary | 22:00 | Each PR merged since 7:30, anything still blocked, "Proposals" and "How adopted OSS landed" (D-113) | `Mako/Summaries/<YYYY-MM-DD>.md` |

Both show in "What Mako knows" (the brief, the latest summary, and each job's state) and in the
brain tab's "Right now" (each job's state: done, late, failed with its reason, or missed).

## Where the facts come from

- **GitHub:** the public REST API for this repository, with no token, through S67's reader
  (`app/commander-read.js`: paging, fork filter and fixed error codes). It reads open PRs, recently
  closed PRs, and, for "How adopted OSS landed", the files of up to 10 PRs merged that day.
- **What waits on Blue:** only GitHub facts, never a PR's own text. "Marked ready" is an agent PR
  that is not a draft and has no blocking label; "asks you a question" is the `needs-blue` label.
  Blocked is `needs-blue`, `hold`, `waits-for-merge` or `builds-ahead`. Whether a PR is
  READY TO MERGE stays in its TLDR: the note says to check that line.
- **Usage:** the figures S11's usage panel reads (`app/usage/usage-file.js`). A reading older than 6
  hours says when it was taken.
- Nothing else. No model writes a line of either note.

## D-113's two evening sections

- **Proposals:** at most 3 ideas, each cross-checked by Codex. Ideas need a model, and V11's jobs
  are fixed code, so the section says that proposals come from the Composer (S80) with Codex's
  cross-check (S91's lane), and lists none until then.
- **How adopted OSS landed:** each PR merged that day that adds or changes a
  `docs/decisions/OSS-*.md` record.

## When a job runs

- A check runs at start-up and every minute. A job runs when its latest time has passed and that
  day's note is missing. The note is the record, so a restart, a second tick or a second Mako copy
  never writes it twice, and an existing note is never replaced.
- **Missed while Mako was closed or the PC asleep:** the latest missed run happens at the next check
  and says "Late (Mako was not running at 07:30); ran at 09:15". An older day with no note is never
  run for a past day; it shows as "missed (Mako was not running)", counted only after the oldest
  note in the last 7 days, so the days before the jobs first ran are not called missed.

## Failure paths ("S51 details", S84)

- **GitHub can't be read:** the note is still written and its first line names the fixed error code
  (`rate-limited`, `network-error`, `http-error`, `bad-response`, `too-many`), saying what merged
  and what waits are unknown, not empty. The front matter's `github:` field carries the code, and
  the panels show "written, but GitHub could not be read".
- **Usage can't be read:** the brief says "Usage: unavailable (<reason>)" and is still written.
- **The vault can't be written** (not chosen, unreadable, `Mako/Briefs` a link or a file, a locked
  file): the job shows "failed" or "its note can't be read" with the reason, and a write is tried
  again at most once every 10 minutes.

## Guards

- No token and no write to GitHub: the public API only.
- PR titles are text anyone with a PR can write. Each is cut to one line of at most 100 characters,
  with control and invisible characters removed and the characters Markdown and Obsidian turn into
  links, HTML, code or headings (square and angle brackets, backticks, pipes and a leading #) taken
  out, and is written in quotes
  after its PR number.
- Writes only `Mako/Briefs/<date>.md` and `Mako/Summaries/<date>.md`; every folder from the vault
  down is checked to be a real folder, not a link or junction; each note is written to a temporary
  file and renamed into place.

## Tests

`app/composer/daily-notes.test.js` runs both jobs against fixture GitHub data, a fake clock and a
temporary vault: each job at its time, the catch-up after a closed app or a sleeping PC, every
GitHub failure code, a linked or blocked folder, a locked file and its retry, an existing note
kept, and untrusted titles. `knows-ipc.test.js`, `knows-panel.test.js` and `brain-stage.test.js`
cover the read and both panels.
