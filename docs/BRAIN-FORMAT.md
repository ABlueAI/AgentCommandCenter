# The brain's note format (S89)

S89, brain structure, sorts about three months of Blue's notes into topics. This note says what a
sorted note looks like, so the sorting pass writes it, the checker (`scripts/brain-check.js`) reads
it, and S90's memory engine searches it. Nothing from Blue's vault is in this repository: the
examples here and the test vault in `app/test-fixtures/brain-vault/` are made up.

The pass itself (reading the vault and filing its notes) runs on Blue's PC once S48 and checklist
step 56 are done. It is not built here.

## Sources

- **Main source: basic-memory's Markdown** (D-125, D-126 (1); docs/decisions/OSS-brain-memory.md).
  A note is a basic-memory note: front matter, a title, and one observation per line,
  `- [category] content (context)`, as S48's task notes are (docs/VAULT-MEMORY.md on PR #411).
- **Listed part, Graphiti's fact fields** (`EntityEdge` at `736cc2a`): each fact carries its source
  (Graphiti's `episodes`), `valid_at` (when it became true) and `invalid_at` (when it stopped).
  Why: a fact that knows when it was true is ended, never deleted, and a superseded answer is not
  given as today's. Left out for now: `expired_at` and `created_at` (when the brain learned or
  dropped the fact, not when it was true; the note's `created` covers the first), and one note per
  fact (Graphiti's edges are separate records; here a topic note holds many facts, as basic-memory's
  observations do). S90 can add them if its search needs them.
- **Listed part, Letta's core and archive split** (`8816d3a`): a small core that every session
  loads, kept apart from the archive, which is searched. Why: what every session reads stays small
  and never changes by accident.
- **Listed part, GBrain's trust tier per fact** (`docs/guides/memory-trust.md` at `af096d4`): each
  fact says how far it can be trusted. Why: a fact Blue confirmed outranks one an agent read in
  outside text.

## Folders

```
Brain/Core/<note>.md               core: a few notes every session loads (tier: core)
Brain/Archive/<topic>/<note>.md    the archive: every other filed note, one folder per topic (tier: archive)
Brain/Unfiled/<note>.md            a note the pass could not file, with its reason (never dropped)
```

A topic is a folder name: letters, digits, spaces, `.`, `_` and `-`, at most 64 characters. A note
in `Core/` must say `tier: "core"`; a note in `Archive/<topic>/` must say `tier: "archive"` and
`topic: "<topic>"`, the folder's own name. A note in the wrong place is unfiled
(`wrong-folder`), so core and archive never mix.

## A filed note

```markdown
---
title: "Boat engine service"
type: "brain-note"
tier: "archive"
topic: "Boat"
created: "2026-12-20"
---

# Boat engine service

## Observations

- [fact] The outboard is serviced every 100 hours (source: [[2026-10-03 marina call]]; valid_at: 2026-10-03; trust: notes)
- [fact] The service shop is on Pier 4 (source: [[2026-09-12 receipt]]; valid_at: 2026-09-12; invalid_at: 2026-11-20; trust: tool)
- [fact] The service shop is on Pier 7 (source: [[2026-11-20 email]]; valid_at: 2026-11-20; trust: confirmed)
```

- `type: "brain-note"`, `tier` and, for the archive, `topic` are required; `title` and `created`
  are basic-memory's own fields.
- Every fact is a `- [fact]` observation whose context (the parenthesis group that ends the line;
  parentheses inside it, as in `[[Marina call (November)]]` or a URL, are fine when they pair up)
  holds `key: value` pairs split by `;`:
  - `source`: where the fact came from: a `[[note]]` link, a URL, or a path. Required.
  - `valid_at`: the day it became true, `YYYY-MM-DD`. Required.
  - `invalid_at`: the day it stopped being true, empty or missing while it is still true; never
    before `valid_at`.
  - `trust`: one of `confirmed` (Blue said so), `notes` (Blue's own notes), `tool` (tool or app
    data) or `untrusted` (outside text, such as a web page or an email from someone else). Required.
- A fact that stops being true gets an `invalid_at` and a new fact beside it; it is never deleted.
- Other observation categories (`- [idea] ...`) are kept as basic-memory keeps them; the checker
  counts only facts.
- A filed note has at least one fact, and every fact in it has a source, a valid date and a trust
  tier. A fact that lacks one is listed by the checker with its note and line, and its note is not
  counted as filed until it is fixed.

## An unfiled note

```markdown
---
title: "Loose page"
type: "brain-note"
unfiled: "no-date"
original: "Daily/Loose page.md"
---
```

`original:` is the path, inside the vault, of the note this one stands for, so the vault check
(below) can see it wasn't dropped. The pass writes it on every unfiled note; on a filed note it
counts for nothing (a filed note's facts name their sources).

`unfiled` is one of: `no-date` (the note can't be dated), `no-source` (its facts can't be traced),
`unreadable` (the original could not be read as text), `no-topic` (it fits no topic) or `other`.
The pass writes such a note to `Unfiled/` instead of dropping it, and the checker lists it as
"unfiled: <reason>".

The checker also lists, with their own reason, every note it can't file for another cause: it
can't read it (`unreadable`), it is over 1 MB (`too-large`), it isn't UTF-8 text (`not-utf8`), it is
a link (`is-a-link`: listed, never followed), it has no front matter or no closing `---`, it isn't a
`brain-note`, it has no `tier`, it sits in the wrong folder (`wrong-folder`), its topic name isn't
allowed (`no-topic`), it has no fact (`no-facts`), or a fact in it is incomplete
(`incomplete-facts`).

## The checker

`node scripts/brain-check.js <brain folder>` reads every `.md` file under the folder (names that
start with `.`, such as Obsidian's `.obsidian/`, are skipped) and prints
the counts (read, filed, unfiled, loose), each unfiled note as `unfiled: <reason>` with its path, each fact
without a source, a date or a trust tier with its path and line, and the core's size. It never
prints a note's text or a fact. A **loose** note is a readable page that is not a brain note (no
front matter, front matter left open, or another `type`) and sits outside `Core/`, `Archive/` and
`Unfiled/`, such as a page Blue kept in the brain folder before any pass: it is Blue's own, so it is
counted and listed apart (`loose (not a brain note, outside Core, Archive and Unfiled): <path>`) and never counted as unfiled. The same page anywhere inside one
of the pass's three folders, at any depth, stays unfiled. `--counts` prints only the counts, which is what S89's PR gives;
`--json` prints the same as JSON. It exits 1 when any note is unfiled or any fact is incomplete, 2
when it can't read the folder.

## The recall test

D-125's measured test for S89: the same 20 questions, from Blue's past chats, answered by a plain
search of the vault before the pass and from the brain after it; the pass ships only if the brain
gives at least as many answers that are right and cite a source.

`node scripts/brain-recall.js --questions <file> --vault <folder> --brain <folder>` runs it.

- The questions file is JSON: `{ "questions": [ { "id", "terms": [...], "expect": "<regex>",
  "stale": "<regex>" } ] }`, exactly 20. `terms` are the words to search for, `expect` matches a
  right answer, and the optional `stale` matches an answer that was true once and no longer is. On
  Blue's PC the file stays in his private vault, never in this repository.
- **Before (plain search):** every line of every note in the vault that holds a search term is a
  candidate, ranked by how many terms it holds, then newest first (the day in the note's file
  name, else its `date` or `created`); the best line is the answer and its note is the source.
  When the brain folder sits inside the vault, as on Blue's PC, the pass's own notes in it are left
  out of this search and counted ("in the brain folder left out"), so the before score is never fed
  by the brain it is measured against; a loose note there stays in, since it was in the vault
  before the pass. A page there that can't be read counts as skipped, not left out. A brain folder that is the vault itself, or holds it, stops the run (exit 2).
- **After (the brain):** every fact in a note the checker files, true on the run's day
  (`valid_at` on or before it, and no `invalid_at`, or one after it; `--today` sets the day), is a
  candidate, ranked the same way; the best fact is the answer and its own `source` is the source.
  Notes the checker doesn't file are not used, and their count is printed.
- An answer counts when it matches `expect`, doesn't match `stale`, and has a source that
  resolves: a URL, or a note that exists, checked the same way for these answers as for a
  session's below.
- `--answers-before <file> --answers-after <file>` scores answers a Claude session wrote instead
  (`{ "<id>": { "answer", "source" } }`), so the real run can use a session that reads the search
  results. Every key must be a question id, or the run stops (exit 2). A source counts when it is
  a URL or names a note that exists in the vault (before), or in the brain or the vault (after: a
  fact's own source is a vault note).
- It prints only question ids, the counts (right and sourced, notes read and skipped, questions
  answered) and the verdict (`pass` when after is at least before and above 0), never a question
  or an answer, and exits 1 on `fail`.

The deterministic answerer is a stand-in for a reader: it shows the tools work and makes the
before-and-after comparison repeatable. Whether a session that reads the results does better is
what the real run on Blue's PC shows.

## The sample of facts

S89's "Done when" asks for a sample of 20 facts, each with a source and dates. The pass's PR may
give no content, so `node scripts/brain-sample.js <brain folder>` draws the sample and never prints
a fact's text. Its first line is `sample 20 of <total> facts, seed <seed>: <n> of 20 complete (a
source, dates, text and a trust tier)`; only that line goes in the pass's PR (`--counts` prints only
it). Then comes one line per drawn fact, for checking on Blue's PC, since a topic or note name can
itself be private: `complete`, or each problem the checker found (`no text`, `no source`, `no start
date`, `bad start date`, `bad end date`, `ends before it starts`, `no trust tier`, `bad trust
tier`), with the note's path and line. It draws from the same facts the checker counts, without
repeats, by a seeded shuffle; when `--seed` is left out it picks one at random and prints it, so
anyone with the folder can draw the same sample again (`--seed <seed>`) and open those lines.
`--size N` draws another number of facts; `--json` prints the same as JSON. It exits 0 when every
drawn fact is complete, 1 when one isn't or there are no facts, 2 when it can't read the folder or
an argument is wrong.

## No note dropped: the vault check

`node scripts/brain-check.js <brain folder> --vault <vault folder>` also compares the vault with
the brain, because the checker alone sees only what the pass wrote: a note it left out entirely
would not show. Every vault note dated from `--since` on (default: 3 months before `--today`, which
defaults to today, UTC) must be accounted for: a fact in some brain note cites it as its source
(`[[name]]`, `[[folder/name]]` with or without an alias or heading, or its path; a fact may list
several sources split by commas), or an Unfiled note names it in `original:`. Names and paths are
matched in any case, as Obsidian's links and Windows' file names are. A bare link names a note only
when no other note, of the vault or the brain, shares its name; a path (with its folder, or `name.md` for a note at the
vault's top) always does, so one note can't hide another's absence. Only a `brain-note` counts: a page Blue kept in the
brain folder himself accounts for nothing. When the brain folder is inside the vault, the pass's own notes
there are left out of the vault's notes, but such a page of his is a vault note like any other, and is
listed until the brain cites it. A vault folder that is the brain folder, or is inside it, is refused (exit 2), and so is one that holds no note. A note that can't be read as text is still checked by its
name and counted as unreadable. A note's day is the date its file name starts with, else its front matter's `date` or
`created`; a note with neither stays in the window (counted as undated), never left out for lack
of a date. An older note that nothing cites, but whose file changed since the window's first day, is listed as
`older, changed since <date> (not a failure): <path>`: a sync or a fresh copy changes a file's time too, so it doesn't fail the run. Each note not accounted for is listed as `missing: <path>`, with the counts (in the
window, accounted, missing, undated, unreadable, older ones left out and how many of those changed since), never a note's text, and the run
exits 1. `--counts` and `--json` work as above.

Some things in a vault are never read: a linked folder (or a link that can't be followed) and a `.markdown` file.
Each is listed as `not looked into: <path> (<why>)` and the run exits 1, since a note there could be dropped without
a word: move the notes into the vault as `.md` files, or use `--only` to leave that folder out. A file or folder
whose name starts with a dot, which Obsidian doesn't show either, is listed when it holds a note (never
`.obsidian`, `.trash` or `.git`), and doesn't fail the run.

`<vault folder>` is always the vault's top, because sources and `original:` are paths from there. Add
`--only <folder>` (its path from the vault's top; again for each further folder) for the folders the pass sorted: only
their notes are checked and printed, and the rest are only counted. Without it the check prints the path of every
note it finds missing in the whole vault, Mako's own files under `Mako/` too. Which of Blue's notes the pass covers is
his to say (D-142). His own pages in the brain folder are always checked. A folder that holds no note is refused (exit 2).

In a list of sources, write a path that has a comma in it as a `[[link]]`; alone, it is read whole. A comma inside a web address
(`https://...`) doesn't split it, so its pieces never stand for a note.

## What S89 still needs after this

- The pass itself over Blue's vault (on his PC, after S48 and checklist step 56), writing notes in
  this format, with the checker's counts in its PR, and the vault check's (`scripts/brain-check.js <brain folder>
  --vault <vault folder> --only <each folder it sorted> --counts`), which must say `missing 0`, with notes in the window and nothing `not looked into`, and exit 0 once every note is filed.
- A sample of 20 facts, each with a source and dates: `scripts/brain-sample.js --counts`, its one line with
  the seed, in the pass's PR (the checker's report covers every fact).
- Blue's word that the topics read right (checklist step 108).
- The recall test on his real questions: before and after, with the verdict.
