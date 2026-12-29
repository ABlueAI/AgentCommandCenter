# Merged-work history and tree (S62)

`app/merge-history.js` keeps one record per pull request merged into a repository's `main`, and
builds the tree the brain tab's "Merged-work history" shows (docs/DESIGN-BRIEF-1.1.md: finished
work "stays in the history and in Ctrl+F"), and the merges Ctrl+F finds (issue #878). It is
data only: no IPC, no UI, and it starts no process; `app/brain-right.js` reads it for the brain tab.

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
caller supplies their titles. app/brain-right.js gives them from GitHub's public API: the last 7 days'
with its usual reading, and older ones in the background (`fillTitles`), at most 10 pages of the closed-PR
listing every 30 minutes, until none is missing or the listing ends. It fills in a title only for a merge
already stored under the same merge commit; the panel says how many are missing and why. Other merges (a local
`main` merge, for instance) are skipped and counted, each with its subject, commit and index; output in another format (the
earlier tab-separated one, or a log read without `-z`) refuses the whole log with the index of the
record that broke it. Squash
and rebase merges have no merge commit and aren't seen; this repository uses merge commits. No GitHub token or network call is needed. Running git, and when to do it, is left to the
caller: app/brain-right.js (S18, behind the `brain-right-read` channel) runs it on `origin/main` with no fetch at most every 5 minutes, reads GitHub's public API with no token at most every 30, records both here, and the brain tab's "Right now" lists the last 7 days.

## The tree

`tree()` returns repositories, then plan sessions (merges with no `Sxx:` title go under `other`),
then merges, newest first at every level. Each repository and session node carries its merge count
and newest merge time, so a folded node still says how much is under it.

The brain tab's right panel shows it as "Merged-work history" (issue #878): folded, it counts every
merge and plan session, with the merges of no plan session apart; "Show by plan session" lists this repository's sessions newest first, and a
session opens to its newest 10 merges, with "Show 50 older" down to its first. Each read sends every
merge of at most 300 sessions (`HISTORY_SESSIONS` in app/brain-right.js); the counts cover all of them.

Ctrl+F on the brain tab searches those merges too (issue #878; `findMerges` in
app/renderer/brain-stage.js): a merge matches when every word of the query is in its PR number,
title or plan session, and a word written `#N` matches PR N only. With no task match, the find
line names the first merge found and the history opens at its plan session, with each found merge
marked; with a task match, the task keeps the focus and the line counts the merges. It searches
every merge the panel holds, old ones included, and shows the list down to the first one found. Past
300 sessions the oldest aren't sent, and a find that matches no merge then says so. A history not read yet, or one that couldn't be
read, is named on the find line, never taken for "no merge".
