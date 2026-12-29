# Morning brief and evening summary (S84)

S84 builds V11 from docs/COMPOSER-V1.md: two timed jobs, written as fixed code paths, not model
loops (`app/composer/daily-notes.js`). No vault text belongs in this public repository.

| Job | When (the PC's local time) | What it says | Vault note |
|---|---|---|---|
| Morning brief | 7:30 | The first thing to do, usage, what merged since 22:00 yesterday, and what waits on Blue | `Mako/Briefs/<YYYY-MM-DD>.md` |
| Evening summary | 22:00 | Each PR merged since 7:30, anything still blocked, "Proposals" and "How adopted OSS landed" (D-113), and the claim sample's line (S91) | `Mako/Summaries/<YYYY-MM-DD>.md` |

Both show in "What Mako knows" (the brief, the latest summary, and each job's state) and in the
brain tab's "Right now" (each job's state: done, late, failed with its reason, or missed; and, from S18's
app/brain-right.js, the latest brief's own first lines with the rest one click away).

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

## The claim check (S91)

S91 says every claim that reaches Blue, these two notes included, shows Codex's verdict or a visible
"not cross-checked (reason)", and that the weekly sample's score (BLUE-CHECKLIST.md step 107) shows
in the evening summary. The cross-check's live wiring is issue #666; until then, each note ends with
"Not cross-checked (Codex's cross-check of these lines is wired by issue #666)".

The summary's "Claim sample" line is live (`app/composer/claim-sample.js`). The first summary after a
week ends (Monday to Sunday, UTC) draws 20 claims at random from that week's worker receipts in the
Composer's event log and keeps them in Mako's data folder (`composer/claim-samples/<week>.json`). The
line gives the score, "not scored", how many were drawn when there were fewer than 20, or why nothing
could be drawn, and names reports that couldn't be read. A week that couldn't be drawn on any evening
of the week after it stays undrawn. It never carries a claim's words. The screen where Blue scores them is not built yet.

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

- **GitHub can't be read:** the note is written at the first failed try: its first line names the
  fixed error code (`rate-limited`, `network-error`, `http-error`, `bad-response`, `too-many`), says
  what merged and what waits are unknown, not empty, and says Mako keeps trying. The front matter's
  `github:` field carries the code, and `fill: pending` with a `fill_hash:` (the SHA-256 of the note
  as written) marks it to be filled in. Mako tries again every 10 minutes for the first 4 tries,
  then waits twice as long each time (at most 2 hours), or for a rate limit from the reset time
  GitHub gives (`Retry-After` or `x-ratelimit-reset`, 1 minute to 2 hours ahead), until
  the job's next scheduled time, after a restart too; the panels show "GitHub could not be read,
  trying again" with the code and the next try. When a try works, the note is replaced by the real
  one, which says "Written at 07:40, after 2 tries", but only if it still matches its `fill_hash:`
  (checked again just before the swap): a note Blue edited stays as he left it, the log says so
  once, and the panels show "written, but GitHub could not be read" with "you edited the note, so
  Mako left it as it is". A note that can't be read or replaced at that moment (held by a sync
  client, say) is not called an edit: the job shows "failed" with `vault-read` or `vault-write` and
  is tried again 10 minutes later. A retry never marks a note late (late means Mako missed the time itself).
  The next try's time and the count of tries are saved in `daily-notes-retries.json` in Mako's own
  data folder (never the vault), so a restart waits for a rate limit's reset time and keeps the
  backoff instead of reading GitHub at once (Codex on PR #943); a saved time is kept at most 2 hours
  ahead, and a file or entry that can't be read, parsed or saved is logged as `REFUSED`. Before each
  later try, the note is checked first: one Blue has edited is left as he left it with no further
  GitHub read. A failure note that can't be written (a held file) is tried again in 10 minutes, but
  never before a rate limit's reset time, after a restart too (Codex on PR #943).
  Each read stops after 20 seconds, so a stalled connection is a `network-error`. (Worker A queue
  item 3d, 2026-12-25: before, the note was written only after 3 tries in 20 minutes and never
  filled in.)
- **Usage can't be read:** the brief says "Usage: unavailable (<reason>)" and is still written.
- **The vault can't be written** (not chosen, unreadable, `Mako/Briefs` a link or a file, a locked
  file): the job shows "failed" or "its note can't be read" with the reason, logged once per job,
  day and reason, and a write is tried again at most once every 10 minutes. The folder is checked
  before GitHub is read, so a vault that can't take the note costs no GitHub read.

## Guards

- No token and no write to GitHub: the public API only.
- PR titles and OSS record names are text from GitHub. Each title is cut to one line of at most 100
  characters, with control and invisible characters removed, a URL's `://` broken (Obsidian links a
  bare URL by itself), and the characters Markdown and Obsidian turn into
  links, HTML, code or headings (square and angle brackets, backticks, pipes and a leading #) taken
  out, and is written in quotes
  after its PR number.
- Writes only `Mako/Briefs/<date>.md` and `Mako/Summaries/<date>.md`; every folder from the vault
  down is checked to be a real folder, not a link or junction; each note is written to a temporary
  file and put in place by a step that fails if the note already exists (a hard link, or an
  exclusive copy where the drive has none), so a note written meanwhile by a second Mako copy or by
  Blue is kept. A note's state is read from its first 1 KB only.
- Mako's main process now loads `app/commander-read.js` and `.github/scripts/agent-logins.js` at
  start-up (the reader and the list of agent logins).

## Tests

`app/composer/daily-notes.test.js` runs both jobs against fixture GitHub data, a fake clock and a
temporary vault: each job at its time, the catch-up after a closed app or a sleeping PC, the
`rate-limited`, `network-error`, `http-error`, `bad-response` and `too-many` codes, the retry that
clears, closed-PR paging and its "stopped early" line, the files read failing and its caps, a linked
or blocked folder, a locked file and its retry, a note written meanwhile kept, the usage file, and
untrusted titles. `vault-knows.test.js` covers which summary shows. `knows-ipc.test.js`, `knows-panel.test.js` and `brain-stage.test.js`
cover the read and both panels.
