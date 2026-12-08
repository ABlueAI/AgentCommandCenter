# Authority levels in Mako (S10)

Mako's terminal toolbar has an **Authority** selector. It sets the level every Claude pane you start
next launches at; panes already running keep theirs. The levels are the ones in AGENTS.md
"Authority levels", mapped to Claude Code's own `--permission-mode` flag. Mako sends that flag, but
while the env scrub is on Claude Code starts every pane in `default` ("manual") mode instead (next
section). A level holds through its tool lists, and since issue #510 Mako switches High and Medium
panes to their mode right after launch with Shift+Tab ("Switching after launch" below):

| Level | Claude Code mode | What it means |
|---|---|---|
| Minimum | `plan` | Read, research and plan. No edits. |
| Medium (default) | `acceptEdits` | Edits are accepted; commands with side effects still ask. |
| High | `auto` | Multi-step work with few interruptions. |
| Maximum | none on this PC | The task goes to a cloud session: Mako opens claude.ai/code instead of a pane. |

Mako never launches `bypassPermissions` or `dontAsk`. Maximum is meant for sandboxes only (AGENTS.md),
so it never runs a Claude agent on Blue's PC.

## The env scrub and explicit tool sets (S31)

Every Claude pane runs with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (AGENTS.md "Security rules"). With
it set, Claude Code ignores `--permission-mode` and starts in `default` mode. Claude Code 2.1.316
reported it on Blue's PC (checklist step 40), and issue #503 checked it again on Claude Code 2.1.339
(**verified**, 2026-12-08, on Blue's laptop, by starting `claude --allowedTools '<High set>'
--permission-mode auto` in a real terminal through node-pty, the way Mako starts a pane):

- With the scrub on, the screen says "Permission mode forced to default — CLAUDE_CODE_SUBPROCESS_ENV_SCRUB
  is set (allowed_non_write_users hardening). Declare allowedTools explicitly, or set
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=0 to opt out." Shift+Tab then goes to accept edits, plan, and
  auto: **three presses for auto mode**.
- With the scrub off, the same command starts in auto mode.
- The same happens with `--permission-mode acceptEdits` and with `permissions.defaultMode` set to
  `auto` through `--settings` (checked in print mode, whose start-up message reports the mode).
- Claude Code's docs describe the scrub only as removing credentials from the environment of the
  commands, hooks and MCP servers a session starts
  ([env-vars](https://code.claude.com/docs/en/env-vars)); they don't mention the mode.

So the levels hold through these lists, and Mako switches the mode after launch (next section).
Turning the scrub off for High panes would start them in auto, but would break the AGENTS.md
security rule, so the scrub stays on (issue #503's PR, #504). Mako passes
the rules below through
`--allowedTools` and `--disallowedTools`. Claude Code applies both lists under the scrub
(**verified** 2026-12-08, Claude Code 2.1.339, in print mode with the scrub on, asking the agent to
write a file: with Minimum's lists the Write tool wasn't there at all and no file was made; with
High's lists the file was written without a prompt). The sets live in `app/authority-level.js` (`ALLOWED_TOOLS`, `DISALLOWED_TOOLS`).

## Switching after launch (issue #510)

Claude Code doesn't honour `--permission-mode` while the scrub is on, but Shift+Tab inside the pane
still changes the mode, and the scrub stays on. So once a pane's Claude Code is up, Mako presses
Shift+Tab (`ESC [ Z`) itself, the way Blue did by hand, until the status line shows the level's mode:

- **High**: auto. **Medium**: accept edits. **Minimum**: no switch; it stays in manual mode with
  its edit tools denied. **Maximum**: still a cloud session. Fenced roles, shells, Codex and Gemini
  panes never get the key: main decides who does (`postLaunchModeSwitch` in `app/authority-level.js`,
  from the same re-checked mode the command carries), and the renderer checks again.
- Mako reads the pane's **rendered screen** (xterm's buffer), not its byte stream: Claude Code's
  renderer rewrites only the cells that change, so the words of the status line don't always arrive
  together. Only a row below the input box's bottom rule that starts with a mode indicator counts.
- One press at a time, and the screen is read again right before each. No key while the status line
  is missing or a dialog is on screen (the folder-trust question, a permission prompt), so Shift+Tab
  is never a keystroke inside a dialog. At most 6 presses; at most 60 s waiting for the status line
  and 4 s for each press to show. It stops as soon as the mode shows.
- The result shows on the pane header (a tag after the level: "auto…" while switching, then "auto",
  or "not auto" in red with the reason in its tooltip) and as one line in the Logs tab. A failure is
  never silent, and Mako doesn't retry after it: press Shift+Tab in the pane yourself.
- The keys go through `pty-write`, main's one input chokepoint, like Blue's own typing
  (`app/renderer/auto-mode-switch.js`, wired in `app/renderer/app.js`).

What it reads (**verified** 2026-12-08, Claude Code 2.1.339 on Linux, `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`,
`claude --permission-mode auto` through a pseudo-terminal and a terminal emulator; the screens are in
`app/test-fixtures/claude-code-2.1.339-mode-screens.json`): the pane starts with "⏸ manual mode on ·
? for shortcuts"; Shift+Tab steps through "⏵⏵ accept edits on", "⏸ plan mode on" and "⏵⏵ auto mode
on", then back to manual. `--permission-mode acceptEdits` and `plan` start in manual mode too. With
the scrub at 0 the same command starts in auto mode. A permission prompt replaces the status line
("Do you want to proceed?"), so an opening prompt whose first tool call asks for permission (the
Reviewer's) can hold the switch until Blue answers it; the switch then reports "not auto" if it
didn't get through within 60 s.

For the Composer's dispatched workers (S77's dispatch server, S80's wiring): a worker started through
the normal pane start (`openInAppTerminal` in `app/renderer/app.js`, which calls `pty-start`) gets the
switch with no extra code. Its first brief should wait for the switch's result (`paneData.modeSwitch`
is the running switch; its `done` promise resolves with the result), so the brief's first tool call
doesn't hit a permission prompt before auto is on. A worker started some other way must use
`createModeSwitch` itself.

| Level | Explicit allows | Explicit denies |
|---|---|---|
| Minimum | `Read(/**)`, `TodoWrite` | `Edit`, `Write`, `NotebookEdit` |
| Medium | Minimum's, plus `Edit(/**)` | None |
| High | Same as Medium | None |

The leading `/` in these CLI rules anchors them to the pane's primary working directory, and `**`
includes nested paths. `Edit(/**)` also covers `Write` and `NotebookEdit`. Searches use Claude Code's
normal permission checks. See [Claude Code's path rules](https://code.claude.com/docs/en/permissions#read-and-edit).

- **Minimum** can't use the edit tools at all. Shell commands still ask, and one you approve can change
  files. Plan mode works the same way (Claude Code's docs: in plan mode other shell commands go through
  the regular permission flow), so say no to a command at Minimum unless it only reads.
- **High** leaves `git commit` and `git switch` to Claude Code's normal permission checks in every
  repository, including repositories with tracked hooks or `core.hooksPath`. This keeps the
  preset independent of the current hook configuration. High also leaves `git branch`, `git add`,
  and all other shell commands to Claude Code's permission checks, which include its built-in
  read-only command handling.

The command is `claude [--agent <role>] --allowedTools '<set>' [--disallowedTools '<set>']
--permission-mode <mode> ["<opening prompt>"]`: the lists come before the mode because they take
several values and would otherwise swallow the opening prompt. Mako also passes the selected
`--permission-mode`. When the scrub forces default mode, High uses default mode's permission checks.

## How it works

- The renderer sends only the level's name with `pty-start` (`app/renderer/authority-choice.js`).
- Main checks it right after it classifies the launch (`app/authority-level.js`, called from the
  pty-start authority's classify step in `app/main.js`). An unknown level, or Maximum for a Claude
  pane, is refused before anything else runs, with a visible reason in the Logs tab, and no process
  starts. The permission mode comes from a table in main; no renderer text reaches the command line.
- `buildAgentCommand` adds ` --permission-mode <mode>` to a role pane (`claude --agent <role> ...`,
  before any opening prompt) and to a plain `claude` pane.
- At Maximum, a Claude launch creates no pane and requests no PTY: Mako opens `https://claude.ai/code`
  through the existing open-external path (trusted sender, Quick Links URL policy, http(s) only).
  Start the task there. Mako doesn't pass the task text along.
- The level is remembered in the instance's settings (`authority`), so the stable and dev copies
  each keep their own. An unrecognised stored value falls back to Medium and says so in the Logs tab.

## Which panes it applies to

- **Applies:** unfenced Claude panes: builder, reviewer, codebase-scout, and a plain Claude pane.
- **Fenced roles** (web-scout, operator, source-scout, page-reader) keep the launch they had: their fence (tool
  denials, the write-fence hook and the sandbox folder) is their authority, and plan mode would stop
  them writing their reports. The Logs tab shows `permission-mode=not-applied` for them. At Maximum
  they go to the cloud like every Claude launch.
- **Codex, Gemini, Video Scout and shell panes** have no Claude permission mode and launch as before
  at every level, including Maximum.

## Limits

- Setup a launch flow does before its pane (a worktree, a fenced role's sandbox folder, the
  reviewer's diff) still happens at Maximum; only the pane is skipped.
- The role files in agent-roles/ declare `permissionMode: default`. Whether Claude Code's
  `--permission-mode` flag wins over that frontmatter for `claude --agent <role>` is not verified
  here; BLUE-CHECKLIST.md step 40 was its check on a builder pane, cut untested by Blue on 2026-12-01 (D-095; issue #388). If the frontmatter wins, a follow-up
  drops `permissionMode` from the unfenced role files (agent-roles/README.md already treats launch
  flags as an overlay on the frontmatter).
- Changing the level doesn't change panes that are already running. Inside a pane, Claude Code's own
  Shift+Tab still cycles modes; Mako doesn't block that.
- `auto` is available on Blue's plan: a pane reaches it with Shift+Tab, and starts in it with the
  scrub off (**verified** 2026-12-08, Claude Code 2.1.339, issue #503).
- The switch after launch depends on Claude Code's status-line words and its Shift+Tab cycle (2.1.339).
  If a later version changes them, the switch reports "not auto" on the pane header and in the Logs
  tab; it never guesses.
- At every local level the pane starts in `default` mode while the scrub is on (see "The env scrub"
  above), so Minimum isn't in plan mode either: what holds there is the denied edit tools.
