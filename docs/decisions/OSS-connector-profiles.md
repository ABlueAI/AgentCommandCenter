# OSS: per-project connector profiles

For: the 1.2 queue's item #1, per-project connector switching, and 1.1 row S96, "Connectors off by
default in every Mako pane" (docs/PLAN-1.1.md; docs/DECISIONS.md, D-152). Written 2026-12-17.

**Blue's verdict:** none given. Every verdict below is a 🤖 builder's default (D-090), which Blue's
merge approves or he changes on the PR.

**Raw material:** the main chat's research of 2026-12-17 (about 50 projects checked; nothing was
installed or run), relayed in this PR's hand-off and not repeated here in full. Claude Code's own
switches were read again by this PR's session on 2026-12-17 from the official docs pages named
below. Facts about the other projects are the research's, **not verified** here unless marked.

## Verdicts

| Option | Verdict (🤖 builder's default, D-090) | Why |
|---|---|---|
| **Claude Code's own switches** | **ADOPT** | They are the official, maintained way to limit what a pane can reach, set per launch, so nothing global changes. Each is listed under "Claude Code's switches" below. |
| **A thin profile layer in Mako's launch path** | **BUILD FRESH** | Nothing found does per-project profiles for Claude Code panes on Windows (the research's finding, not verified). It sits in a security path (`pty-start`, the launch line and environment), so no mined fragments (D-126): it is Mako's own code over the ADOPTed switches, with its own tests. |
| **ifcproxy** (a runtime blocker for the private data, untrusted text and way out mix) | **PROTOTYPE, later** (1.2 step 3) | If kept, it is a FORK pinned to v0.2.0, commit 1e7e71ac (the research's pin, not verified), ported with its tests. |
| **Cisco mcp-scanner** | **PROTOTYPE, later** | As a scan before approving a new server, with its AI analyzers off. |
| **Docker MCP Gateway** | **PROTOTYPE, only if needed** | Only if container isolation or one shared sign-in store is ever wanted. |
| **1MCP** (its per-worktree `.1mcprc`), **ToolHive**, **mcpproxy-go**, **Obot**, **mcp-hub** | **Named references** | 1MCP for the profile data model; the others for description-pinning ideas (1.2 step 4). Read at a pinned commit during the depth check, as data; never installed or copied into a security path. |
| Archived, stale, AGPL, hosted or multi-user gateways | **No** | Ideas at most. |

**Why not a gateway first.** A gateway can't sit in front of claude.ai account connectors (builder's
reading), it adds Docker or a network listener (a sensitive area), and several gateways had serious
security advisories in 2026 (the research's finding; not verified, so no count is given here:
check each project's GitHub security advisories page before citing one).

## Claude Code's switches (verified against the docs, 2026-12-17)

- **`disableClaudeAiConnectors: true`** in any settings scope, or the environment variable
  **`ENABLE_CLAUDEAI_MCP_SERVERS=false`**, "which has the same effect for the current shell
  session" (code.claude.com/docs/en/mcp, "Disable claude.ai connectors"). The page also says
  connectors a cloud host delivers stay on. The settings page lists `true` from any scope as
  honoured even when a managed source sets `false`. This is S96's switch.
- **`--strict-mcp-config` with `--mcp-config <file>`**: load only the servers passed with
  `--mcp-config`, skipping `.mcp.json`, `~/.claude.json` and plugin servers (cli-reference).
  Whether it also drops claude.ai connectors: **not verified** (the docs don't say), so S96 doesn't
  rely on it for that.
- **`deniedMcpServers` / `allowedMcpServers`**: entries match by `serverUrl`, `serverCommand` or
  `serverName`; the docs say "A `serverName` entry, in either list, is not a security control", so
  Mako matches by URL or command only (code.claude.com/docs/en/managed-mcp).
- **Permission rules on MCP tools**: `mcp__<server>__*` or `mcp__<server>__<tool>`, evaluated
  deny, then ask, then allow (code.claude.com/docs/en/permissions). For 1.2 step 3.
- **A `PreToolUse` hook** can match MCP tools (`mcp__<server>__.*`) and deny a call
  (code.claude.com/docs/en/hooks). For 1.2 step 3.

## Limits

- Codex panes, cloud sessions, routines and scheduled tasks are outside Mako's launch path, so
  none of this reaches them; they need account and task settings instead.
- Pin-and-scan, the China-origin check included, runs before anything here is installed; most
  maintainers' countries are not verified.

## Proof (outside evidence)

S96's tests: every pane launch path carries the switch, a launch that can't set it refuses
visibly, the page reader's pinned server still loads, and each switch is checked against the
installed Claude Code's own docs and recorded in its PR.
