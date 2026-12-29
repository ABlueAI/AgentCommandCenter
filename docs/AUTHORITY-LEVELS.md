# Authority levels in Mako (S10)

Mako's terminal toolbar has an **Authority** selector. It sets the level every Claude pane you start
next launches at; panes already running keep theirs. The levels are the ones in AGENTS.md
"Authority levels", mapped to Claude Code's own `--permission-mode` flag. Mako sends that flag, but
while the env scrub is on Claude Code starts every pane in `default` mode instead (next section), so
today a level holds through its tool lists, and High starts like Medium:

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

So the levels hold through these lists, not through the mode. A High pane starts like Medium, and
Mako then switches it to auto mode itself, with the scrub still on (issue #510; next section).
Reviewer and Codebase Scout are not switched and get no Logs-tab line: they have only Read, Grep and
Glob (main checks their deployed role files at each launch, `app/read-only-roles.js`), so they have
no edits or commands for auto mode to let through (a read outside their folder may still ask)
(#517). Turning the scrub off for High panes would start them in auto, but would break the AGENTS.md
security rule, so Mako doesn't (issue #503's PR). Mako passes
the rules below through
`--allowedTools` and `--disallowedTools`. Claude Code applies both lists under the scrub
(**verified** 2026-12-08, Claude Code 2.1.339, in print mode with the scrub on, asking the agent to
write a file: with Minimum's lists the Write tool wasn't there at all and no file was made; with
High's lists the file was written without a prompt). The sets live in `app/authority-level.js` (`ALLOWED_TOOLS`, `DISALLOWED_TOOLS`).

On every PR, `app/e2e/real-claude-authority.js` starts a real Claude Code on GitHub's Windows machine
with Mako's own line for each level, as a plain pane and as a Builder, and checks what it may do in its
folder, outside it, in a shell and with the safe-phrase file (a High pane as it starts, before its switch
to auto mode). One exception to "commands with side effects still ask", which it checks: at Medium and High
a simple `echo ... > file` in Bash, in the pane's own folder, runs without asking, as an edit there
does. In PowerShell, at Minimum, and outside the folder at every level, it doesn't run without a yes.
Bash's `>` to the safe-phrase file is refused at every level. PowerShell's doesn't run by itself either,
but Claude Code only calls it "blocked", as for any file it may not write, so whether a yes in a pane
would let it through is not verified.

| Level | Explicit allows | Explicit denies |
|---|---|---|
| Minimum | `Read(/**)`, `TodoWrite` | `Edit`, `Write`, `NotebookEdit`, plus the safe-phrase rules |
| Medium | Minimum's, plus `Edit(/**)` | The safe-phrase rules only |
| High | Same as Medium | The safe-phrase rules only |

The safe-phrase rules (S79) are `Read(//**/mako-safe-phrase.json),Edit(//**/mako-safe-phrase.json)`:
every Claude pane Mako launches carries them, with or without a level, in its one
`--disallowedTools` list (`PHRASE_DENY_RULES` in `app/composer/safe-phrase.js`). They cover Claude
Code's own Read and Edit tools, not a shell (a plain `>` to it apart, above); see
docs/COMPOSER-CONTRACTS.md, "The safe phrase".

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

The command is `claude [--agent <role>] --allowedTools '<set>' --disallowedTools '<set>'
--permission-mode <mode> ["<opening prompt>"]` (the deny list is always there, since it holds the
safe-phrase rules at every level): the lists come before the mode because they take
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
  flags as an overlay on the frontmatter). With the scrub on it makes no difference: both start in
  `default` mode, and the lists hold for a Builder pane too (`app/e2e/real-claude-authority.js`).
- Changing the level doesn't change panes that are already running. Inside a pane, Claude Code's own
  Shift+Tab still cycles modes; Mako doesn't block that.
- `auto` is available on Blue's plan: a pane reaches it with Shift+Tab, and starts in it with the
  scrub off (**verified** 2026-12-08, Claude Code 2.1.339, issue #503). Mako presses Shift+Tab for a
  High pane itself (issue #510, below).
- At every local level the pane starts in `default` mode while the scrub is on (see "The env scrub"
  above), so Minimum isn't in plan mode either: what holds there is the denied edit tools.

## High panes switch to auto after start (issue #510)

Since the scrub stays on, a High pane starts in default mode, and Mako moves it to auto mode once it
is up, as Blue did by hand:

- Main decides, from its own table: `pty-start` returns `switchMode: 'auto'` only for an unfenced
  Claude pane (a bare `claude` pane or an unfenced role) at High, never for a fenced role, the
  read-only Reviewer and Codebase Scout (#517: auto mode gains them nothing), Video Scout, a shell
  or another CLI (`modeToSwitchTo` in `app/authority-level.js`). Minimum and Medium
  aren't switched: their tool lists already hold them, and plan mode would change how a Minimum pane
  works. Every pane launch path on `main` (New agent, the Agents list, Resume and Start fresh, the
  Reviewer, the role launchers) starts panes through the same `openInAppTerminal`, so each is asked
  once and gets a switch only where main's table (the first bullet here) says (never the Reviewer
  or Codebase Scout); a later path
  that starts panes there (such as the Composer's dispatch, plan row S77) gets it too.
- The renderer (`app/renderer/permission-mode-switch.js`) waits up to 120 s for Claude Code's input
  box, waits 0.8 s for it to settle, then sends Shift+Tab (`ESC [ Z`) through `pty-write`, the
  same checked path as typing, one press at a time. After each press it reads the status line just
  under the input box on the pane's live screen and stops as soon as it shows "auto mode on".
- It never presses while a dialog is on screen: a start-up dialog (trust this folder, a numbered
  choice) is waited out, and the key Blue answers it with doesn't stop the switch; a dialog that
  opens mid-switch (a tool permission) gets no key, and the switch ends as a failure. It never sends
  more than 4 presses (one full cycle) and stops at "bypass permissions" if that ever shows, which
  leaves the pane in that mode (Mako passes no flag that adds bypass to the cycle, so it should not show).
  In a resumed pane, the conversation down to its last entry (a `●` or `⎿` line) above the input
  box is history and isn't read as a dialog; everything after that entry still is, so a reply's
  own later lines that read like a dialog leave the tag at "High ⚠" rather than risk a press.
- Once the prompt is up, Blue's own input stops it at once: a key, Shift+Enter, a paste (Ctrl+V,
  right-click or native), Pause all or Interrupt. So does the pane closing or its process exiting.
  Dictation isn't counted as input yet (a follow-up); it can only add to what the pane receives.
- Every outcome is one Logs-tab line. A failure (no prompt, or dialog-like text still on
  screen when the 120 s wait ran out, with no key pressed, no answer to a press within 5 s, auto never came round, the
  screen couldn't be read, Blue's input first, the pane closed or exited) also turns the pane's
  High tag to "High ⚠" with the reason in its tooltip.
- What 2.1.339 shows (**verified** 2026-12-08, Claude Code 2.1.339 on Blue's laptop, started with
  `--permission-mode auto` and the scrub on in node-pty, its output replayed into xterm.js): each
  Shift+Tab steps default, "accept edits on", "plan mode on", "auto mode on", then "manual mode on"
  (default again). The switch, run against that real Claude Code, reached auto in 3 presses, accept
  edits in 1 and plan in 2, about 2 s after the prompt showed.
- The input box starts with `❯`, or with `>` where Claude Code takes the terminal for one that can't
  draw `❯` (**verified** 2026-12-28: 2.1.346 on GitHub's Windows machines, issue #1154). Mako reads
  both, for the box and for a numbered choice. `app/e2e/real-claude-mode.js` starts a High pane with a
  real Claude Code on GitHub's Windows machine on every PR, and fails unless it reaches auto mode.
- If a later Claude Code changes that text, the switch says it couldn't confirm auto mode rather
  than guess; its tests pin the 2.1.339 screens (`app/renderer/permission-mode-switch.test.js`).
