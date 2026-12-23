# Launch crews (S47 piece 1)

A crew is a saved set of panes that one click starts: for example a lead builder on Opus, a second
builder for the tests and a plain Codex pane for a second opinion. It is piece 1 of plan row S47
(Symvibe's three pieces); the verdict is BUILD FRESH (docs/decisions/OSS-symvibe.md). The record cites
Claude Squad's named profiles for the general idea of a saved launch set. Claude Squad is AGPL, and
this build read none of its code or text, so no commit is pinned and no part is borrowed.

## How to save a crew

Mako never writes the file; you do. Copy `app/crew-presets.example.json` to `crew-presets.json` in
Mako's settings folder, next to `settings.json` (`%APPDATA%\command-center\crew-presets.json` on Windows; the dev instance uses `command-center-dev`), and
edit it. The next time the New Agent dialog opens, the crew picker appears under the options. With no
file, nothing changes in the dialog.

```json
{
  "schemaVersion": 1,
  "crews": [
    {
      "id": "build-and-check",
      "label": "Build and check",
      "panes": [
        { "role": "builder", "hard": true, "name": "Lead builder" },
        { "role": "builder", "name": "Tests", "task": "Write the tests for the lead builder's change" },
        { "role": "plain", "cli": "codex", "name": "Second opinion" }
      ]
    }
  ]
}
```

| Field | Rule |
|---|---|
| `id` | Lowercase letters, digits and dashes, up to 40, starting with a letter or digit; unique. |
| `label` | What the picker shows, up to 60 characters, one line. |
| `panes` | 1 to 6 panes. |
| `role` | `builder` (Claude, with the Builder role) or `plain` (a plain CLI). Only these two: each pane gets its own worktree, as those two choices in the dialog do. Read-only and fenced roles are refused. |
| `cli` | A plain pane's CLI: `claude`, `codex` or `gemini`. A builder is always `claude`. |
| `hard` | Builder only: `true` is the dialog's "Hard task" box (Opus, xhigh effort). |
| `name`, `task` | Optional, the same as the dialog's Name and Task boxes, with the same checks. A Builder pane's `task` is also its opening message (below), so it may hold only letters, digits, spaces and `. , / ! ? _ : ( ) ' -`, starting with a letter or digit. |

Any other key, or one bad crew, refuses the whole file: the dialog shows the reason (for example
`crew-pane-role-invalid`) and Logs say so, so a typo is never silently skipped.

## What a crew launch does

- Every pane goes through the dialog's own launch: main creates its worktree (`new-agent`, with its
  repository, name and task checks) and starts its PTY (`pty-start`, with the authority level and
  the admission budget). A crew gets no channel of its own and no check is skipped.
- Panes start one after another in the repository picked in the sidebar. Each waits for main to
  confirm its PTY before the next starts.
- Pause all is checked before every pane. Once it is on, nothing more starts.
- The first pane that fails stops the crew. The panes already started stay open, and an alert names
  the ones that didn't start; Logs say why.
- If main gives no answer for a pane within 60 seconds, the crew stops there too, but the alert says
  that pane may still be running (never "not started"), and a late answer is written to Logs.
- The repository is the one picked when you click Launch crew; picking another mid-crew changes
  nothing for that crew.
- A Builder pane opens with its `task` as its opening message, so Claude starts on it at once. It goes
  through the same opening-message check as every other pane (`app/opening-prompt.js`; main checks it
  again in `pty-start`). A task that check refuses (a `$`, a quote, a `#` at the start, a letter
  outside A to Z) stops the crew before anything starts, and the alert names the pane and the
  character, for example `pane 2 (builder): its task has "$" (U+0024)`. Change the task in the file.
- A Plain pane can't take an opening message (main refuses one for a plain CLI), so its `task` is kept
  only as the agent's description, and the picker says "opens without its task" next to it.
- If main refuses a pane's launch, the alert gives main's reason, not only "see Logs".
- While a controlled admission run is on (the launch admission budget), main refuses a Claude pane
  that starts with an opening message (`admission-launch-prompt-blocked`). A crew whose Builder pane
  has a task then stops at that pane, and the alert gives that reason.
- The picker's line under the list shows each pane's role, name and task (cut to 40 characters), so
  you can read what a crew will brief its panes with before launching it.
- A second crew can't start while one is starting; the dialog says so.

## Tests

- `app/crew-presets.test.js`: the file checks (every field and limit, the whole-file refusal, a
  missing file, a link or folder in its place, a file that isn't UTF-8 or is too large), and main's
  and preload's wiring.
- `app/renderer/launch-crew.test.js`: one pane at a time, Pause all, a failure stopping the crew,
  the busy guard, and app.js's wiring run in a vm: each pane asks `new-agent` for its own worktree
  and opens its terminal with the dialog's role, CLI, model and effort; a Builder pane with its task
  as its opening message and a Plain pane with none; a refused task stopping the crew before
  anything starts; main's refusal reason in the alert.
- `app/crew-presets.test.js` also checks that a refused task is named by its first character, by the
  same rule `opening-prompt.js` applies.
- `app/e2e/screen-fixes.js` (CI's Windows e2e job): the real Mako starts a saved crew with a stub
  `claude`, whose arguments include the Builder pane's task and not the Plain pane's.

Not covered by an automatic test: a crew started on a real Windows pane with real Claude Code and
Codex panes. That is the row's "works on a real pane" part, still open.
