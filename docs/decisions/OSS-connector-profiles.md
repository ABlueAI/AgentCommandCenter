# OSS: per-project connector profiles

For: the 1.2 queue's item #1, per-project connector switching, and 1.1 row S96, "A connected-apps
switch in every Mako pane" (docs/PLAN-1.1.md; docs/DECISIONS.md, D-152). Written 2026-12-17,
updated 2026-12-22.

**Blue's verdict** (2026-12-22, his comment on PR #699): "Main OSS source for the switch:
gsong/ccmcp, pinned and scanned first, with Claude Code's own switches underneath." The verdict
words below (FORK, ADOPT) are 🤖 builder's defaults (D-090) that put his choice in the OSS rule's
terms.

**Raw material:** the main chat's research of 2026-12-17 (about 50 projects checked; nothing was
installed or run), relayed in this PR's hand-off and not repeated here in full. Claude Code's own
switches were read again by this PR's session on 2026-12-17 from the official docs pages named
below. Facts about the other projects are the research's, **not verified** here unless marked.

## Verdicts

| Option | Verdict (🤖 builder's default, D-090) | Why |
|---|---|---|
| **gsong/ccmcp** (MIT; TypeScript on Node.js 20+; a CLI that picks MCP server configs for a Claude Code session and remembers the choice per project) | **FORK** (Blue's main source) | Blue named it. Mako's launch path is a security path, so the part S96 takes is ported with its own tests and pinned, never mined, and never installed from npm (D-126). The part: ccmcp's MCP server selection (how it discovers and validates server configs, remembers the choice per project and hands the chosen set to Claude Code), with the tests for that part. S96's builder confirms that part after pin-and-scan, including ccmcp's install scripts and lockfile; if ccmcp has no part that fits, it stops for Blue instead of building around it. Pin candidate: release v1.4.4, tag commit d95db76 (read on its GitHub releases page, 2026-12-22; not verified with git). S96's builder pins the full SHA, runs pin-and-scan with the China-origin check, records the licence, and confirms how ccmcp passes servers to Claude Code (not found in its README) and whether it runs on Windows (not stated) before anything is ported. Maintainer's location: not stated. |
| **Claude Code's own switches** | **ADOPT** (underneath) | The official, maintained way to limit what a pane can reach, set per launch, so nothing global changes. Each is listed under "Claude Code's switches" below. |
| **Mako-only glue** (the pane's switch control, its IPC and the per-pane state) | **BUILD FRESH** on the two above | Only what ccmcp, a CLI, has no counterpart for: the control in Mako's pane UI and its main-process handler, with their own tests; no mined fragments in the launch path (D-126). |

**Candidates for the 1.2 item (no verdict yet).** Under the OSS-first rule (AGENTS.md "Engineering
rules", D-125 and D-126) a project gets a verdict, or becomes a named reference pinned to a commit,
only once a plan row reads it, and 1.2's steps 2 to 4 are not rows yet. The research's leads, for
the row that builds each step to vet (pin-and-scan first):

- **ifcproxy**, a runtime blocker for the private data, untrusted text and way out mix (step 3).
  The research suggests PROTOTYPE, and a FORK pinned to v0.2.0, commit 1e7e71ac, if kept (the
  research's pin, not verified).
- **Cisco mcp-scanner**, as a scan before approving a new server, with its AI analyzers off. The
  research suggests PROTOTYPE.
- **Docker MCP Gateway**, only if container isolation or one shared sign-in store is ever wanted.
- **1MCP**'s per-worktree `.1mcprc` for the profile data model (step 2), and **ToolHive**,
  **mcpproxy-go**, **Obot** and **mcp-hub** for description pinning (step 4): ideas only, read as
  data at a pinned commit by the row that takes them, never installed or copied into a security
  path.
- The research set aside archived, stale, AGPL, hosted and multi-user gateways; none is a lead.

**Why not a gateway first.** A gateway can't sit in front of claude.ai account connectors (builder's
reading), it adds Docker or a network listener (a sensitive area), and several gateways had serious
security advisories in 2026 (the research's finding; not verified, so no count is given here:
check each project's GitHub security advisories page before citing one).

## Claude Code's switches (verified against the docs, 2026-12-17)

- **`disableClaudeAiConnectors: true`** in any settings scope, or the environment variable
  **`ENABLE_CLAUDEAI_MCP_SERVERS=false`**, "which has the same effect for the current shell
  session" (code.claude.com/docs/en/mcp, "Disable claude.ai connectors"). The page also says
  connectors a cloud host delivers stay on. The settings page lists `true` from any scope as
  honoured even when a managed source sets `false`. S96 uses it while a pane's switch is off.
- **`--strict-mcp-config` with `--mcp-config <file>`**: load only the servers passed with
  `--mcp-config`, skipping `.mcp.json`, `~/.claude.json` and plugin servers (cli-reference).
  Whether it also drops claude.ai connectors: **not verified** (the docs don't say), so S96 doesn't
  rely on it for that.
- **`deniedMcpServers` / `allowedMcpServers`**: entries match by `serverUrl`, `serverCommand` or
  `serverName`; the docs say "A `serverName` entry, in either list, is not a security control", so
  Mako matches by URL or command only (code.claude.com/docs/en/managed-mcp).
- **Permission rules on MCP tools**: `mcp__<server>__*` or `mcp__<server>__<tool>`, evaluated
  deny, then ask, then allow (code.claude.com/docs/en/permissions). S96 uses allow rules for
  connected apps' read and draft tools, so they run with no prompt. A wildcard deny
  (`mcp__<server>__*`) can't do "deny the rest", because deny wins over allow and would block the
  read tools too; and denies listed one by one miss a tool Mako doesn't know, which would then fall
  to a prompt.
- **A `PreToolUse` hook** can match MCP tools (`mcp__<server>__.*`) and deny a call
  (code.claude.com/docs/en/hooks). S96 uses a pane-scoped hook on `mcp__.*` that denies any
  connected-app tool not on the pane's allow list, so an unknown tool is refused and never falls to
  a prompt (Blue's "No pop-ups"); 1.2 step 3 builds on it. Not verified against the installed
  Claude Code: S96's builder checks it there, with the tests in row S96.

## Limits

- Codex panes, cloud sessions, routines and scheduled tasks are outside Mako's launch path, so
  none of this reaches them; they need account and task settings instead.
- Pin-and-scan, the China-origin check included, runs before anything here is installed; most
  maintainers' countries are not verified.

## Proof (outside evidence)

S96's tests (docs/PLAN-1.1.md, row S96): every place Mako starts Claude Code starts with the switch
off, as an invariant that fails for a launch path added later without it; while it is off, no
connected app is reachable, not even from a Claude Code started inside the pane; only Blue's own
control turns it on; turning it on reaches only that pane, and closing the pane turns it off; with
it on, only read and draft tools run, and every other tool, an unknown one included, is refused
with no prompt; a launch that can't set the switch, or can't confirm the installed
Claude Code honours it, refuses visibly; nothing outside the pane changes; a setting in the pane's
repository can't turn connectors on; and ccmcp's pin and scan, and each switch checked against the
installed Claude Code's own docs, are recorded in its PR.
