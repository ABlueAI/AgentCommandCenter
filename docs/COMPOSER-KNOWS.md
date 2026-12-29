# "What Mako knows" and Topics (S82)

S82 builds V9 ("What Mako knows"), V13 (Topics) and V5's dispatch-log list from
docs/COMPOSER-V1.md. This page records what the app reads and writes in Blue's vault, so S80 (the
Composer pane) and S84 (the morning brief) build on the same paths. No vault text belongs in this
public repository.

## The vault folder

The app reads the vault from one setting, `vaultDir` in Mako's `settings.json`.

- It is set only through the main process's own folder picker, from "Choose vault folder" in the panel.
- It is not one of the keys `save-settings` accepts, so the page can't point the app at another folder.
- A vault that is not set, missing, unreadable, not a folder, a network or device path, or not a full path is shown as "Vault not readable", with the folder and the reason. The panel is never left empty (docs/PLAN-1.1.md "S51 details", S82).

## What it reads (app/composer/vault-knows.js)

| Panel section | Where |
|---|---|
| Today's brief | `Mako/Briefs/<YYYY-MM-DD>.md` (local date), written by S84's 7:30 job (docs/COMPOSER-BRIEFS.md). Before it runs the panel says no brief yet. Under it, each job's state: done, late, failed with its reason, or missed |
| Evening summary | `Mako/Summaries/<YYYY-MM-DD>.md`, written by S84's 22:00 job: today's, else yesterday's |
| Recent decisions | S48's rollup `Mako/Projects/<project>/Decisions.md` (`- <date> · <decision> · [[note\|title]]`; struck lines skipped), and the `## <date>: <title>` headings of this repo's docs/DECISIONS.md. Newest first |
| Recent session notes | `Mako/Projects/<project>/Tasks/<year-month>/*.md` (S48's task notes), newest first by file name |
| What Mako is unsure of | Bullets under an `## Unsure` heading, and lines that say "not verified", in the 30 newest task notes and every topic note |
| Search | Plain text, case-insensitive, over every `.md` file in the vault |

`<project>` is the folder S48 files this app's own repository under (D-169, docs/VAULT-MEMORY.md
"The vault's layout"): the `projects` map's entry for `ABlueAI/AgentCommandCenter` in each PC's
`vault-memory.json`, else `AgentCommandCenter`. The panel reads no other project's folder for its
lists. A project folder S48 hasn't written yet shows "No vault notes yet for <project>" in the
decisions and session-notes sections; a `vault-memory.json` that can't be read, a project name that
isn't one folder name, or a project folder that is a link or a file shows "can't be read" with the
reason and is listed under the panel, never shown as an empty list (issue #743). The search still
covers the whole vault folder Blue chose, as before.

How the reader stays safe:

- **No links followed.** It never follows a symlink or junction: each folder from the vault down to the file is checked, `Mako/` and the project's folder and `Tasks/` included, and a link it meets is listed under the panel.
- **Folders skipped.** It skips dot folders (`.obsidian`, `.git`, `.trash`).
- **Bounded.** It reads only `.md` files of at most 512 KiB. A search stops at 50 results, 5,000 files, 64 MiB or 800 ms, and says which limit stopped it. The panel's walk of the project's `Tasks/` stops at 5,000 files or 800 ms and takes the newest folders and notes first, so a limit drops the oldest.
- **Nothing hidden.** A file it can't read is listed under the panel, never skipped silently; past the first ten, the rest are counted.
- **Links checked.** A line opens only if the panel was shown it. The file is checked again inside the vault's real path, then opened in Obsidian (`obsidian://open?path=`). The repo's decisions log opens at its fixed GitHub URL.

## What it writes (app/composer/topics.js)

Only `Mako/Topics/<slug>.md` (one note per topic) and `Mako/Topics.md` (the index).

S84's timed jobs (app/composer/daily-notes.js) write `Mako/Briefs/<date>.md` and `Mako/Summaries/<date>.md`; docs/COMPOSER-BRIEFS.md gives their rules.

| Rule | Detail |
|---|---|
| Phrases | "new topic: <name>" opens a topic, and opens a closed one again with its notes kept. "close topic <name>" marks it done. Both are typed in the panel's Topics box. S80's talk box will use the same parser. |
| Topic note | Front matter is `mako-topic`, `name`, `repo`, `state` (working, needs_you, waiting, done), `next`, `holder`, `opened`, `closed`, and `sessions` (lower-case UUIDs). Below it come the sections Decisions, Next and Unsure. The app changes only these fields; the text below and any property Blue adds (such as `tags`) are kept. A field typed by hand in a form Mako can't use (a `repo` that isn't a project folder's name, a `next` over 300 characters, a value over several lines) is a note that can't be read: the topic is off the list and can't be changed until it is corrected, so nothing typed is written over. |
| Index | Lists every open topic, and by file name each note that can't be read. It is rewritten at every change Mako makes, so a note edited by hand shows there from the next one on. If a note was saved but the index write failed (a locked file), the next phrase or update that names a valid topic repairs the index first, even one that is then refused as already open or already closed (which then also says if the repair failed). The Composer reads it whenever its pane starts, restarts or compacts (S80 wires the read). |
| Ledger restore | After a PC restart, `withLedger()` gives each of a topic's sessions its true state from S76's recovery card: resumed, waiting_on_you, pane_gone or not_started. A session the ledger never saw shows as not_in_ledger. |

How writing stays safe:

- **Atomic.** Each note is written to a temporary file, then renamed into place.
- **No linked folders.** If `Mako/` or `Mako/Topics/` is a link or not a folder, the write is refused.
- **Safe file names.** The file name is the topic's slug: a to z, 0 to 9 and dashes.
- **One-line fields.** Front-matter values are kept on one line. The free-text ones (`name`, `next`) are written as YAML double-quoted strings, so a name like "Fix: login" is still valid front matter for Obsidian.
- **Nothing hidden.** A note that can't be read is named, never dropped.

## IPC (app/composer/knows-ipc.js)

Each channel is invoke-only and checks the trusted sender first.

| Channel | What it does |
|---|---|
| `knows-read` | The panel's data and the Topics list; with the word `topics`, the Topics list only (the control room's 10-second refresh, which never walks the vault) |
| `knows-search` | Plain-text search |
| `knows-open` | Opens a link the panel was shown |
| `knows-choose-vault` | Opens main's own folder picker |
| `topics-phrase` | Opens or closes a topic by phrase |

The page acts only on Blue's own click or submit (`isTrusted`). An Open or a folder choice that fails is written next to the button Blue clicked, as well as in Logs.

## The dispatch log (app/renderer/dispatch-log.js)

The control room's Logs view lists each start and resume from S76's event log, newest first:

- when it started, in the PC's local time;
- who started it: Tier 1 by itself, Tier 2 after Blue's "start", Tier 3 after his phrase;
- what it is: task and lane, role and repo;
- the model and effort;
- why: the brief's first line, from the lane's first send when its start or resume carries none (a Claude start never does);
- its lane's latest state.

A record it can't read is counted, never dropped. So are the event-log lines the read couldn't parse, and a read that began after the log's start.
