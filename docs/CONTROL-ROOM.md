# The control room (S19)

![The control room in the Electron test harness: the Needs you strip, a working pane's In-focus card in the right panel, and Pause all in the top bar](assets/s19-control-room.png)

Tab 2 of the three-tab layout (`docs/DESIGN-BRIEF-1.1.md` section 5), built on S66's shell. What
each piece does, and the signals it reads:

| Piece | What it does | Reads | Code |
|---|---|---|---|
| Needs you strip | One chip per pane waiting on you, oldest first, above the panes; a click focuses the pane | pane status `attention` | `app/renderer/needs-you-strip.js` |
| F8 jump key | Focuses the next waiting pane, oldest first; consumed before the terminal sees it | the strip | same, and S66's shortcut list |
| Taskbar badge | A red dot on Mako's taskbar button while any pane waits; its description gives the count (Windows only) | pane status in main, a Composer worker's open question | `app/needs-you-taskbar.js` |
| Toasts | Silent; held during quiet hours and shown when they end if the pane still waits | pane status, a Composer worker's open question, `uiQuietSince` | `app/pane-status/pane-status-notifications.js` |
| Pause all | One Esc to each working pane, once; nothing killed; waiting, idle and status-less panes untouched; new panes refused until Resume all, which sends nothing | pane status, S66's paused state | `app/renderer/pause-all.js` |
| Stall watch | "stalled" in the pane header after 20 minutes of silence while working, or 5 failed turns in a row (cleared once a retry clearly works); "waiting for reset at hh:mm" when a usage window is full | PTY output, pane status, S11's usage figures | `app/renderer/stall-watch.js` |
| Pane header tags | The branch, and for Claude panes the authority it started at (read-only for fenced roles) | the worktree list, the launch | `app/renderer/pane-header.js` |
| Right panel | In the three-tab layout, on a window at least 1280 px wide (hidden below, so the panes keep the room): S66's In-focus card for the selected pane; Open pane, Terminal and Interrupt (one Esc) are wired, the rest stay disabled with their reason | pane status | `app/renderer/control-focus.js` |
| Cheat sheet | The "?" button and a palette command list S66's one shortcut list; spoken phrases come with the Composer; sensitive phrases never appear | `SHORTCUTS` in `shell-nav.js` | `app/renderer/cheat-sheet.js` |

Builder's reading of the signals (no Blue decision behind them):

- "Needs you" is the pane status `attention` (Claude Code's `Notification` hook). Mako can't tell a
  permission prompt from another question (docs/NEEDS-YOU-ALERTS.md), so the right panel shows the
  question card for both.
- On the brain tab, F8 goes to the next red node instead of a pane (`jumpToRed` in
  `app/renderer/brain-stage.js`): one that asks, has failed or has stalled, oldest first, and opens
  its card. While that view is paused, F8 focuses the waiting pane, as in the table.
  With no red node, an agent the strip counts but the stage shows as "Turn ended" or "Queued" is
  passed over, and the line under the stage says that nothing waits.
- A "failed try" is a `failed` status (Claude Code's `StopFailure` hook). The count goes back to 0
  when a turn ends normally or the pane is idle.
- A pane with failed tries that is still `working`, and fresh, more than 3 minutes after its retry
  began has recovered: a `working` status ages out 2 minutes after the last hook event, so that
  proves a later tool call. It stops showing "stalled" on tries in both tabs; the count stays, so a
  new `failed` stalls it again, and a normal turn end or idle resets both.
- A usage stop is a 5-hour or weekly window at 100% or more with its reset still ahead.
- A status that only aged out (`unknown`, reason `stale`: no new hook event for 2 minutes,
  `app/pane-status/pane-status-freshness.js`) is not a change. Every piece above keeps the pane's last
  trusted state, as S05's toasts do. So a pane waiting on Blue stays in the strip and keeps the
  taskbar dot, and a pane working through a long tool call still gets Pause all's Esc. Any other
  `unknown` (no signal, hooks removed) ends it.
- Pause all and Interrupt request the Esc through `cc.ptyWrite`, a one-way message: main doesn't
  confirm delivery, so Logs and the notice say "requested". Panes with no Claude status are named,
  not interrupted.
- The 20-minute silence stall counts any PTY output as activity. Claude Code redraws its spinner
  while a turn runs, so a hung turn may never be 20 minutes silent (not verified: no automatic test
  runs a real Claude spinner). The 5-failed-turns stall doesn't depend on output.

## Pop-out windows: sized, left out of 1.1

Blue asked for pop-outs "if it makes sense to add now" (2026-11-16); the brief has S19 size them and
leave a seam (question 12). Sizing (builder's reading): a pop-out is a second `BrowserWindow` on the
same `index.html`. Every IPC handler in main accepts only the one trusted window
(`app/trusted-ipc-sender.js`), the navigation lockdown and the media-permission policy anchor on it
too, and `pty-data` is sent to that window only. A second window would need all of these to accept a
set of trusted windows, and the pane data to be routed to whichever window shows the pane. That
touches every sensitive boundary in main, so it is not cheap: it moves to the 1.2 queue.

The seam: `createShell` takes its `doc` and `win`, and everything S19 adds is keyed by pane id, not
by window or position, so one window can host any tab and a later pop-out can host one.

## What the automatic tests don't cover

No PC check (D-095, AGENTS.md "PC checks"): Pause all and Interrupt only request an Esc and kill
nothing, so a failure would show in normal use and can be fixed afterwards. Windows CI runs the real
renderer (`app/shell-nav-app-integration.test.js`) with main stubbed and counts writes, starts and
kills at the IPC boundary; `app/renderer/launch-dialogs.test.js` checks that every launch and resume
path refuses while paused. They can't show the toast, the taskbar dot, F8 against a live terminal,
or an Esc reaching a real Claude pane.

A pane's status after a restart is covered by `app/pane-status/control-room-restart.test.js`. It
runs the real pane-status controller twice on the same folders, after a clean quit and after a run
that never shut down, sends hooks through the second run's real pipe, and feeds what it publishes
into the real Needs you strip and taskbar badge. A resumed pane starts as `unknown`/`no-signal`,
never with the state it had before the restart, and stays so past the staleness bound until Claude
Code reports; a hook with a token from the run before is refused; and the resumed pane's own hooks
then drive the strip and the badge as usual. It doesn't start a real `claude --resume` or run in Electron, it doesn't feed the pane header's
status badge (`app/renderer/pane-status-badge.js`, which shows the same views), and a crash
in the middle of a settings write is the recovery tests' job (`app/pane-status/pane-status-recovery.test.js`).

The real app's side of it is the `claude-panes-stub` scenario in `app/e2e/cut-check-scenarios.js`,
which Windows CI's e2e runs. It quits the real Mako with two Claude panes open, starts it again,
resumes one pane and starts the other fresh, and checks in the real window that both panes are open
(each in its own tab, read by clicking it, since Dockview keeps only the shown tab in the page) and that the agent card shows a real branch status, not "status unavailable". It then does the same
restart in the stable copy, the one Blue runs (the dev copy's pane-status controller is a stub that
sends no view), and checks that each pane's header shows its own status badge with the true state:
`unknown`, because the pane was opened without the hooks, which the test profile never sets up. It
saves pictures of each view. A badge driven by real hooks after a restart is not covered there: the
stub `claude` runs no hooks.
