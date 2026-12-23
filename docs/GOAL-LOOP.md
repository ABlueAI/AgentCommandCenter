# Goal-stopping loops (S47 piece 2)

A goal loop keeps a Claude pane working on one prompt until it says a stated done-condition is met,
or until an iteration cap, whichever comes first. It is piece 2 of S47 (docs/PLAN-1.1.md), from the
OSS record docs/decisions/OSS-symvibe.md: **ADOPT** the official mechanism, a Claude Code Stop hook,
with ralph-loop's stop-hook script ported to Node one-for-one (a FORK, D-125 and D-126).

## What is built (PR #751)

- `app/goal-loop/stop-hook.js`: the Stop hook. A one-for-one Node port of
  `plugins/ralph-loop/hooks/stop-hook.sh` from anthropics/claude-plugins-official at
  `30202c767cfaf325212b3921ab484f83adaec850` (Apache-2.0, THIRD-PARTY-NOTICES.md). It reads the
  loop's state file, `.claude/ralph-loop.local.md` in the pane's working folder; if the last
  assistant text holds `<promise>done-condition</promise>`, or the cap is reached, it lets the stop
  through and removes the file; otherwise it blocks the stop, feeds the same prompt back and counts
  one more iteration. Mako's changes: a cap of 0 (upstream's "unlimited") or over 200 stops the
  loop, whoever wrote the file, so a loop never runs without a cap; and a state file missing a
  field says why instead of failing silently.
- `app/goal-loop/goal-state.js`: Mako's own writer and reader for that file, in the layout
  ralph-loop's setup script writes. It refuses, and writes nothing, for a missing or out-of-range
  cap (1 to 200), a done-condition the hook would read back differently (a quote, `<`, `>`, a
  newline, doubled spaces), a prompt the hook would change (a `---` line, an `iteration: ` line),
  or a second loop in the same folder. `readGoalState` gives the iteration count for the pane
  header; `clearGoalState` stops a loop by hand (upstream's `/cancel-ralph`).
- Tests: `app/goal-loop/stop-hook.test.js` (every branch of the bash script, Mako's two changes, and the
  hook run as a process) and `app/goal-loop/goal-state.test.js`. Upstream has no tests.
- `scripts/goal-loop-upstream-diff.js`, run by hand: the upstream bash hook and the port on the same 36
  inputs. On 2026-12-22, 29 were identical in exit code, output, error output and the state file;
  the others differ only where expected: in error text (Node's JSON errors are worded differently
  from jq's, and the missing-field message is Mako's), and in Mako's cap change.

## What is built (the wiring, part 2)

- **The New Agent dialog.** Choose Plain with Claude, then tick "Run as a goal loop" and fill in
  the goal's prompt, an optional done-condition and a cap (1 to 200 rounds, 10 by default). The
  fields are checked in the dialog first (`app/renderer/goal-choice.js`), and a refusal keeps the
  dialog open with its reason. A crew pane never gets a goal.
- **pty-start** (`app/main.js`, `app/goal-loop/goal-launch.js`). A goal is refused, visibly, unless
  the pane is a bare Claude pane (no role, not fenced, not Video Scout, not Codex or Gemini), with no
  resume and no other opening prompt, in a folder the dialog names (never the home-folder fallback), on
  Windows. A goal pane is also never the turn admission budget's controlled pane
  (`admission-launch-goal-blocked`): its rounds start turns the budget can't admit. Its prompt must pass the opening-prompt rule
  (`app/opening-prompt.js`: a letter or digit first, then letters, digits, spaces and
  `. , / ! ? _ : ( ) ' -`), because it is the pane's opening prompt. Then main:
  1. writes the hook's shim, `goal-loop\goal-stop-hook.cmd` in Mako's user-data folder, before the
     admission claim;
  2. after the claim and the session id, writes the state file in the pane's worktree with that
     session id, so the hook drives this session only;
  3. starts `claude ... --settings $env:MAKO_GOAL_SETTINGS "<prompt>" --session-id <id>`, where
     `MAKO_GOAL_SETTINGS` is main's own value (`app/pty-env.js`): one Stop hook, in exec form.
  A failed command build or spawn removes the state file again, and says so if it can't.
- **The hook chain**, the one pane status measured on Windows: Claude Code spawns `cmd.exe /d /c
  <shim>` with no shell; the shim sets `ELECTRON_RUN_AS_NODE=1` for its own child only and runs
  `app/goal-loop/goal-hook-entry.js` on Mako's own Electron; the shim passes the hook's output and
  exit code back, since the output is the loop's answer. `goal-hook-entry.js` adds one check in
  front of the ported hook: a state file with no session id (one Mako didn't write) never drives a
  Mako pane.
- **Tests.** `app/goal-loop/goal-launch.test.js` (the checks, the shim, the settings, the state file,
  the entry, and on Windows the whole chain as Claude Code spawns it), `app/goal-loop/goal-launch-main.test.js`
  (the command, pty-start's order, the pane environment) and `app/renderer/goal-choice.test.js`
  (the dialog).

## Not built yet (the next S47 PR)

- The round count in the pane header, from `readGoalState`.
- Codex panes: Codex CLI's own `/goal` (the OSS record), with the same required cap.
- The row's "works on a real pane" check.
- A pane in another repository needs the state file ignored by git there too, for example through
  `.git/info/exclude`; this repository's `.gitignore` already ignores it.
- A goal prompt with characters the opening-prompt rule refuses (quotes, `$`, new lines) would need
  another way into the command line; until then such a prompt is refused in the dialog.
