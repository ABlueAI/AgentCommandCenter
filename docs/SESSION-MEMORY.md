# Session memory (S08, S09)

Mako keeps a record of each Claude pane it launches, so it can offer Resume
(`claude --resume <id>`) when Mako opens again.

## What is recorded

When Mako starts a Claude pane (a role pane such as builder or reviewer, or a bare `claude` pane),
main makes a new session ID and starts Claude Code with `--session-id <that ID>`. Claude Code uses
it as the conversation's ID, so Mako knows it without reading Claude's hooks or transcripts. Codex,
Gemini, Video Scout and plain shell panes are not recorded.

Each record has:

| Field | Meaning |
|---|---|
| `sessionId` | The Claude session ID Mako passed with `--session-id`. |
| `paneId` | The pane's ID in this Mako run (it changes between runs). |
| `role` | The role (`builder`, `reviewer`, ...), or `null` for a bare `claude` pane. |
| `cli` | Always `claude` for now. |
| `worktree` | The folder the pane started in. |
| `startedAt`, `stoppedAt` | UTC times. `stoppedAt` is `null` while the pane runs. |
| `lastAliveAt` | Only on a record stopped as `unknown`: the last time Mako knew the pane was alive (the latest of its start, its last activity and the session file's last write), or absent when no time is known. Resume clears it. |
| `stopReason` | `exited` (the pane's shell exited; quitting Claude alone leaves the shell running, so the record stays open), `closed` (you closed the pane), `mako-closed` (Mako shut down with it open) or `unknown` (Mako found it still open at its next start, after a crash or a forced kill). |
| `model`, `effort` | The model and effort the pane was started with, such as `opus` and `xhigh` for a "Hard task" pane, or `null` when it started on the defaults. Optional, so older files stay valid, and an older copy of Mako ignores them. A value outside pty-start's lists (`VALID_MODELS`, `VALID_EFFORTS` in `app/main.js`) makes the whole file invalid, as for every other field (see below). |

## Where it lives

`session-memory.json` in Mako's settings folder: `%APPDATA%\command-center` for the stable copy,
`%APPDATA%\command-center-dev` for the dev copy (S07), so each copy has its own. It keeps at most
200 records: when it is full, the oldest finished record makes room first; only if none has
finished does the oldest closed one still offered for Resume go, and the Logs tab says so as an
error. A still-running session is never dropped; if all 200 are open, a new session isn't recorded and Mako says so
(`session-memory-open-record-limit`). It holds folder paths and session IDs, never prompts, output
or keys.

**One copy per profile.** Only one running Mako process owns a profile's session records. It holds
a lock on `session-memory-lock.sqlite` in the same folder, which the system releases even after a
crash. A second copy started on the same profile records nothing, offers no Resume, can't edit
done-when and never marks the first copy's running sessions as interrupted; it says so once
(`session-memory-profile-in-use`). Close the other copy and reopen to use session history there.
A busy lock at start-up is first taken for the Mako that was just closed and is still stopping its
panes: Mako tries again every 250 ms for up to 10 seconds while the window opens, refusing with
`session-memory-profile-waiting` meanwhile (a Claude pane opened then isn't recorded, and the apps
pane waits), then either goes on with session history, Resume and connected apps on, or says
plainly that the old Mako is still closing or another Mako is open.

If the file can't be read (for example it was edited by hand and is no longer valid), Mako leaves it
exactly as it is, records nothing, and says so once in the Logs tab and the error banner. Panes still
start. Delete or fix the file to start recording again.

## Limits

- The record is the session Mako started. If you type `/clear` in the pane, or exit Claude and run
  `claude` again in the same pane's shell, Claude starts a new session that this record doesn't
  know about.
- Claude Code deletes old transcripts after `cleanupPeriodDays` (30 days by default), so an old
  record may no longer resume. "Transcript retention" below says more.

## Resume or Start fresh (S09)

When Mako starts, it looks for the Claude panes that were still open when it last went away:
records stopped as `mako-closed` (you closed Mako) or `unknown` (Mako stopped unexpectedly). If
there are any, the top of **Terminals** (under **Control room** in the three-tab layout) lists them,
one row each, with the role, the folder and when Mako closed (for a row stopped as `unknown`, the
last time the pane was known to be alive, or "unknown time"):

- **Resume** opens the same role in the same folder, with the same model and effort it started with, and runs `claude --resume <sessionId>`, so the
  conversation continues where it was. The pane starts at the authority level picked now. At
  Maximum, Resume does nothing and says so in the Logs tab, because Maximum starts no local Claude
  pane.
- **Start fresh** opens the same role in the same folder, with the same model and effort, and a new conversation.
- **Not now** (or **Dismiss**, on a row whose folder is gone) stops offering them.

So the offer isn't missed on another screen, a banner at the top of every screen and tab ("Mako
closed with Claude panes open.") says how many panes can be resumed, such as "1 pane to resume".
Its button opens the list with the first Resume button focused. Rows whose folder is gone aren't
counted, and the banner goes once every row is answered.

Only the newest batch is offered: all the panes from the last time Mako closed with Claude panes
open. Older ones are not offered again. A resumed pane is recorded again under the same session ID
(Claude Code keeps it when resuming), so if it is still open the next time Mako closes, it is
offered again.

Main decides what may be offered (`app/session-resume.js`) and checks every Resume again before
starting anything. The pane must be the same kind (the same role, or a bare `claude` pane) in the
same folder as the record, with no opening prompt, and the session must not already be running in
another pane. The ID that reaches `--resume` is main's own copy from `session-memory.json`, never
the value the window sent. A refused Resume starts nothing and shows `Resume refused [<reason>]` in
the Logs tab.

Fenced roles (web-scout, operator, source-scout, page-reader) are never offered. They are one-shot research
panes with a new outputs folder each run, and resuming one would carry web content from an old run
into a new one.

The record file gains one optional field, `offered: true`, set when you choose Start fresh, Not now
or Dismiss, or when a newer batch replaces the record's. S08's copy of Mako ignores it.

## Transcript retention (`cleanupPeriodDays`)

Resume works only while Claude Code still has the conversation's transcript. Claude Code deletes
transcripts older than `cleanupPeriodDays`, a setting in `~/.claude/settings.json`; the default is
30 days. Mako doesn't read or change it. A row for a session that stopped more than 30 days ago
says the conversation may have been deleted. If it has, `claude --resume` is expected to say it
can't find the conversation and leave the pane at a PowerShell prompt in that folder (not yet
checked on Windows); close it and use Start fresh. To keep transcripts longer, raise `cleanupPeriodDays` in `~/.claude/settings.json`, for
example `"cleanupPeriodDays": 90`.

Transcripts live under `~/.claude/projects/`, in a folder named after the worktree's path, which
is why Resume must run in the same folder.

## Session hygiene (S46)

Each record now also carries, all optional so older files stay valid:

- `owner`: who started the session: `blue` (every pane Blue opens from Mako's UI, the only kind
  today), `composer` or `runner` (for later). A record from before S46 reads as Blue's, marked
  "assumed".
- `doneWhen`: one line of plain text, at most 200 characters, set from the idle list's field. A line
  break or other control character is refused, never stripped.
- `lastActiveAt`: the last time input reached the pane (typing, a pasted or spoken prompt), written
  at most once an hour per session.
- `archivedAt`: when the session archived itself.

A session's **state** is `running` (open in a pane), `waiting` (open when Mako went away, Resume or
Start fresh not answered yet), `finished` (the shell exited, Blue closed the pane, or the offer was
answered) or `archived`. Finished sessions archive themselves at startup and on each hourly check;
archived records stay in the file until the 200-record limit drops them (finished records go
first). Once a local day, the **Terminals** view (under **Control room** in the three-tab layout)
lists the sessions idle 3 days or more (no input, stop or start for 3 days), with their owner,
state and done-when. S19's control room takes the list over in its right panel.
