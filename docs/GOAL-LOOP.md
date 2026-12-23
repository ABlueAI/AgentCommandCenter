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

## Not built yet (the next S47 PR)

- Wiring: a "Goal" choice in the New Agent dialog (prompt, done-condition, cap) that writes the
  state file in the new pane's worktree and launches the pane with the hook in its `--settings`
  (a sensitive change: process control and Claude settings).
- The iteration count in the pane header, from `readGoalState`.
- Codex panes: Codex CLI's own `/goal` (the OSS record), with the same required cap.
- The row's "works on a real pane" check.
- Keeping other writers out: the wiring should require a non-empty session id in the state file,
  so a file brought in by a checkout or by upstream's own `/ralph-loop` can't drive a Mako pane.
  The state file and its temp files are already ignored by git in this repository's worktrees
  (`.gitignore`); a pane in another repository needs them ignored too, for example through
  `.git/info/exclude`.

Until then nothing in Mako runs the hook: no file outside `app/goal-loop/` requires it.
