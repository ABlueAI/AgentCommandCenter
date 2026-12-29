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
  3. merges the goal's one Stop hook, in exec form, into the launch's single `--settings`
     (`app/composer/lane-receipt.js` `withStopHook`, just before S96's `appsOffDefinition` adds the
     apps-off switches and the safe-phrase rules), and starts `claude ... --settings
     $env:MAKO_LAUNCH_ROLE_SETTINGS "<prompt>" --session-id <id>`, where that variable is main's own
     value (`app/pty-env.js`). A goal pane gets no second `--settings`.
  A failed command build or spawn removes the state file again, and says so if it can't.
- **The hook chain**, the one pane status measured on Windows: Claude Code spawns `cmd.exe /d /c
  <shim>` with no shell; the shim sets `ELECTRON_RUN_AS_NODE=1` for its own child only and runs
  `app/goal-loop/goal-hook-entry.js` on Mako's own Electron; the shim passes the hook's output and
  exit code back, since the output is the loop's answer. `goal-hook-entry.js` adds three steps
  around the ported hook (the port itself is unchanged):
  1. **The pane's own folder.** A hook runs in the session's current folder, which follows the
     agent's `cd`, so the entry finds the state file through `CLAUDE_PROJECT_DIR`, "the directory
     the session started in", which stays the same after a `cd` (Claude Code hooks docs, read
     2026-12-23). With no usable `CLAUDE_PROJECT_DIR`, the hook says so and exits 1 (a hook error that
     never blocks). Before this, an agent that ran `cd app` ended its loop at round 1 with no word
     (Blue's main chat, 2026-12-22).
  2. **No session id, no loop.** A state file with no session id (one Mako didn't write) never
     drives a Mako pane.
  3. **The agent is told how to finish.** The pane starts with the goal's prompt only; the
     done-condition is never put in the launch command. Each time the hook blocks a stop, the text
     fed back to Claude (the Stop hook's `reason`, which "Tells Claude why it should continue") is the
     prompt plus one paragraph: the round, the cap, what counts as done and the exact
     `<promise>...</promise>` line to write. The ported hook's `systemMessage`, which Claude Code
     shows to the user, is left as it is. So an agent that is done in round 1 learns the line when
     its first stop is blocked, and the loop ends in round 2. Before this, such an agent never
     learned it and the loop ran to its cap (Blue's main chat, 2026-12-22).
- **When the pane ends.** When a goal pane's process exits (its PowerShell, not only Claude Code)
  or the pane is closed, main removes its state file if the file still names that pane's session.
  While a goal pane stays open, its folder counts as held even if its Claude Code has ended, and a
  new goal there is refused with a Logs line saying to close that pane. If Mako closed mid-loop or crashed, a
  later goal in that folder is refused as "a loop is already running". When no live goal pane runs
  there, Mako asks whether to clear the stopped loop's file (`goal-clear-stopped`, which refuses
  while a live goal pane runs in that folder). After the clear, start the goal again from New Agent.
- **Claude Code's own limit.** Claude Code ends a turn after a Stop hook has continued it eight
  times in a row without a tool call (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`; hooks docs, read
  2026-12-23). A goal loop whose agent calls no tool for eight rounds therefore ends before a higher
  cap. Mako doesn't change that setting.
- **Tests.** `app/goal-loop/goal-launch.test.js` (the checks, the shim, the settings, the state file,
  the entry, a whole session in which an agent that is done in round 1 is stopped by round 2, a hook
  started in a subfolder that keeps its loop, and, on Windows, both of those again through the whole
  chain as Claude Code spawns it), `app/goal-loop/goal-launch-main.test.js`
  (the command, pty-start's order, the pane environment) and `app/renderer/goal-choice.test.js`
  (the dialog).

## Not built yet (the next S47 PR)

- The round count in the pane header, from `readGoalState`.
- Codex panes: Codex CLI's own `/goal` (the OSS record), with the same required cap.
- The row's "works on a real pane" check: never tried on a real Claude Code (2026-12-23, PR #757: the cloud session that built the fixes has no Claude Code that can run a Mako pane).
- A pane in another repository needs the state file ignored by git there too, for example through
  `.git/info/exclude`; this repository's `.gitignore` already ignores it.
- A goal prompt with characters the opening-prompt rule refuses (quotes, `$`, new lines) would need
  another way into the command line; until then such a prompt is refused in the dialog.
