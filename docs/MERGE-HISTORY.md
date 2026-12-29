# Merged-work history and tree (S62)

`app/merge-history.js` keeps one record per pull request merged into a repository's `main`, and
builds a tree of that history meant for the brain tab's history and Ctrl+F (docs/DESIGN-BRIEF-1.1.md:
finished work "stays in the history and in Ctrl+F"). The tree is not shown yet: no app file calls
`tree()`, so the brain tab lists only "Merged this week" from `list()`, and Ctrl+F doesn't search
merges (issue #878; `app/merge-history.test.js` fails if this line stays once an app file reads it).
It is data only: no IPC, no UI, and it starts no process.

## Where it lives

`merge-history.json` in Mako's settings folder (Electron userData, so the S07 dev copy keeps its
own file), next to `session-memory.json`. Written atomically (temp file, flush, one rename), so a
crash leaves the old file or the new one, never half of either.

## What a record holds

| Field | Meaning |
|---|---|
| `repo` | `owner/name` |
| `number` | the PR number |
| `mergeSha` | the merge commit on `main` |
| `mergedAt` | when it merged (UTC) |
| `title` | the PR title, or `null` until a caller supplies it |
| `branch` | the PR's head branch, or `null` |
| `session` | the plan session (`S62`) from a title that starts `Sxx:`, else from a branch named like `claude/s62-…`, or `null` |
| `recordedAt` | when Mako recorded it |

## The rules

- **Once.** One record per repository and PR number (letter case in the repository name ignored:
  a new merge takes the spelling already stored, and the tree groups by it). Recording the same merge
  again changes nothing and writes nothing.
- **Never overwritten.** The same PR number with a different merge commit is refused
  (`merge-history-conflicting-merge`), and the whole batch with it.
- **A title once.** A merge recorded without a title gets one the first time a caller gives it;
  after that the title never changes.
- **Refuse, never repair.** A file that is malformed, too large (over 4 MiB), a link or a folder is
  refused and left exactly as it was; nothing is written over it.
- **Never dropped.** Nothing disappears unless Blue deletes it (docs/DESIGN-BRIEF-1.1.md, "Nothing
  disappears"). The store holds up to 5,000 merges, over a year at a dozen a day; a batch that would
  go past that is refused whole (`merge-history-full`) and the file is left as it is.
- **Strict times.** A merge time must be ISO 8601 with a time zone, as `git log %cI` writes it;
  anything else is refused, never guessed.

## Where merges come from

`parseGitMergeLog(repo, text)` reads the output of

```text
git log -z --first-parent --merges --format=%H%x00%cI%x00%s%x00%b origin/main
```

(`GIT_LOG_FORMAT` in the module; the caller must pass `-z`, which ends each record with NUL) from a local clone and keeps the commits GitHub writes as "Merge
pull request #N from owner/branch". GitHub puts the PR title on the first line of the merge commit's
body when its merge message includes it, so such a merge gets its title and, from a `Sxx:` title, its
plan session. This repository's merge commits carry no body (checked 2026-11-25 on #225 and #282), so
here the session comes from a branch named like `claude/s62-…`, and the rest go under `other` until a
caller supplies their titles (app/brain-right.js, S18, gives them from GitHub's public API). Other merges (a local
`main` merge, for instance) are skipped and counted, each with its subject, commit and index; output in another format (the
earlier tab-separated one, or a log read without `-z`) refuses the whole log with the index of the
record that broke it. Squash
and rebase merges have no merge commit and aren't seen; this repository uses merge commits. No GitHub token or network call is needed. Running git, and when to do it, is left to the
caller: app/brain-right.js (S18, behind the `brain-right-read` channel) runs it on `origin/main` with no fetch at most every 5 minutes, reads GitHub's public API with no token at most every 30, records both here, and the brain tab's "Right now" lists the last 7 days.

## The tree

Not shown in the app yet (issue #878). `tree()` returns repositories, then plan sessions (merges with no `Sxx:` title go under `other`),
then merges, newest first at every level. Each repository and session node carries its merge count
and newest merge time, so a folded node still says how much is under it.
