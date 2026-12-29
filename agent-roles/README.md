# Agent Roles (Blue Helm)

The five **roles** the command center launches agents with. A *role* is a reusable
**access + behavior profile** applied at launch; a *task brief* is the specific mission.
Role underneath, brief on top, per-task routing on the side.

This folder is the **canonical, version-controlled source**. Deploy it with
[`../scripts/sync-roles.ps1`](../scripts/sync-roles.ps1), which copies the roles into
`~/.claude/agents/` (user scope) so they're discoverable in **every** project the command
center drives — not just this repo.

## The five roles

| Role | Model | effort | Tools | Read-only? | Color | Runs on |
|---|---|---|---|---|---|---|
| `builder` | sonnet (Opus override for hard tasks) | medium | Read, Edit, Write, Grep, Glob, Bash, and Mako's worker question tool (`mcp__mako-worker__ask`, S80; present only in a Composer lane) | No | orange | Claude |
| `reviewer` | opus | high | Read, Grep, Glob | **Yes** | green | Claude (ideally a different model than built the code) |
| `codebase-scout` | sonnet | low | Read, Grep, Glob | **Yes** | cyan | Claude |
| `web-scout` | sonnet | medium | WebSearch, WebFetch, Read, Write | Repo: yes | cyan | Claude (text) / **Gemini (video)** |
| `operator` | sonnet | medium | Read, WebSearch, WebFetch, Write | Repo: yes | purple | Claude |
| `page-reader` | sonnet | medium | Read, Write, and two Playwright MCP tools (`browser_navigate`, `browser_snapshot`) | Repo: yes | cyan | Claude (S15: reads one page Blue chose, writes `report.md`) |

## The read-only guarantee (what makes a role real)

The hard constraint is the **`tools` allowlist, not the prompt**. `reviewer` and
`codebase-scout` get `Read, Grep, Glob` only — with no Write, Edit, or Bash, they
**cannot** modify files or run commands no matter what any prompt (or prompt injection)
says. That constraint is what makes their output trustworthy.

Consequence: the Reviewer has no shell, so it **cannot run `git diff` itself** — the
launcher provides the diff (`git diff main...<branch>`) as its opening input.

## Identity vs. routing (the launch model)

- **Frontmatter = stable identity:** `name`, `description`, `tools`, `model`/`effort`
  defaults, `permissionMode`, `color`, and the system prompt (the file body).
- **Launch flags = per-spawn routing:** the launcher overlays `--model` / `--effort` /
  `--permission-mode` per task. The builder's *"Opus override for difficulty-7+"* is the
  launcher passing `--model claude-opus-4-8` at spawn — one `builder.md`, dialed up when
  the task warrants it.

Launch a role as a top-level session in a worktree:

```powershell
claude --agent builder        # read-write roles get a fresh worktree first
claude --agent reviewer        # read-only roles skip worktree creation; point at a branch
```

## Verified against Claude Code 2.1.195

- **`effort`** accepts `low | medium | high | xhigh | max` (availability is model-dependent).
- **`model`** accepts `sonnet`/`opus`/`haiku`/`fable`, a full ID like `claude-opus-4-8`, or
  `inherit` (default). Use a full ID to pin a version against drift.
- **`color`** is a fixed set: `red, blue, green, yellow, purple, orange, pink, cyan`. The
  hex shades in the build spec are the app's pane-badge layer, separate from this CLI color.
- **Plugin caveat:** if these are ever packaged as a *plugin*, `permissionMode`, `hooks`,
  and `mcpServers` frontmatter are ignored. As project/user-scope files (the path here),
  they work normally.

## Write-fencing (web-scout / operator / source-scout / page-reader)

These roles have the `Write` tool, which the allowlist can't scope to a directory. So
they carry a **PreToolUse hook** (`scripts/hooks/fence-write.js`) that **hard-denies any
Write/Edit outside the session cwd**. The launcher runs them in a dedicated sandbox
(`<projectsRoot>/.command-center/outputs/<role>-<timestamp>`), so they cannot touch any
repo no matter what their prompt says. The hook deploys to `~/.claude/hooks/` and its
absolute path is injected in place of the `__CC_HOOK__` placeholder by `sync-roles.ps1`, and the
absolute path of `node.exe` (found in `Program Files\nodejs`, never through PATH, #587) in place of
`__CC_NODE__` —
so **these roles only enforce after a `sync-roles.ps1` run** (don't hand-copy the .md).

`page-reader` (S15) also routes its two Playwright MCP tools through the same hook: navigation only to
`https:` pages, and no snapshot written to a file. Mako starts it with one pinned Playwright MCP
server (`--mcp-config`, `--strict-mcp-config`) and the URL in `page-request.json`, never on the
command line (docs/decisions/OSS-research-capture.md).

**Every role that reads the web is fenced (S58).** A role counts as reading the web when its
`tools:` line has any tool outside a short reviewed list (`NON_WEB_TOOLS` in
`app/role-fence-policy.js`: Read, Grep, Glob, Edit, Write, MultiEdit, NotebookEdit, TodoWrite and the
builder's Bash; and one MCP tool by its exact name, `mcp__mako-worker__ask`, in `MAKO_LOCAL_TOOLS`).
That covers `WebSearch`, `WebFetch`, every other MCP tool, `Agent` and `Task` (a subagent
has the web tools by default) and any new tool name; a role with no `tools:` line inherits all of
them. Such a role must be in `FENCED_ROLES` in `app/main.js` and pass the fence policy
(`app/role-fence-policy.js`: the tool allowlist, the hook entry and its matcher), and no subagent in
`.claude/agents/` may read the web at all. `app/web-reading-fence.test.js` checks every tracked role
and subagent in CI, so a new web-reading role that skips the fence fails CI. The hook also keeps its
own copy of the allowlist, as a second layer: a well-formed call for any other tool that reaches it
refuses with `[fence-tool-not-allowed]` instead of passing. The first layer is the role's `tools:`
line and Mako's `--disallowedTools`; only the tools a role's matcher names reach the hook at all. After a change to the
hook, run `sync-roles.ps1` again: until the deployed hook matches the tracked one, Mako refuses to
launch the fenced roles (`fence-policy-hook-content-not-tracked-identity`), visibly.

**Web Scout searches without a prompt (#389, D-118).** Mako starts an ordinary fenced `web-scout`
pane with `--allowedTools 'WebSearch'` (`WEB_SCOUT_SEARCH_GRANT` in `app/role-fence-policy.js`, a
main-owned constant), so its searches no longer stop at a terminal prompt; before this, one refused
prompt cancelled every parallel search with it. No other role gets it. Fetching pages is unchanged:
WebFetch keeps its permission prompt and the fence hook's origin gate. The admission-controlled pane
keeps its reviewed tool set: exactly its one `WebFetch(domain:example.com)` rule, and no WebSearch.

## Open items (still to verify when building)

- Precedence when both frontmatter `effort` and a launch-time `--effort` flag are set
  (test before relying on launch-time override for the builder's hard-task dial-up).
- Live-confirm the fence fires when launched via `claude --agent web-scout` (frontmatter
  hooks are documented to apply; verify once by asking it to write outside the sandbox).
- Optional: extend the same fence to keep the **builder** inside its worktree.

> The human merge gate is sacred: no role auto-merges to `main`, ever. Never run a role in
> bypass-permissions mode against anything that can reach production.
