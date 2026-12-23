# OSS: connected apps

For: 1.1 rows S96, "Apps off everywhere, and the apps pane", and S99, "App choice, tool list and
guard" (docs/PLAN-1.1.md; docs/DECISIONS.md, D-152 and D-172). Written 2026-12-17, reworked
2026-12-22.

**Blue's verdict** (2026-12-22, his comment on PR #699): "Main OSS source for the switch:
gsong/ccmcp, pinned and scanned first, with Claude Code's own switches underneath." Narrowed the
same day, when he said "Yes to all" to his main chat's recommendation (6), "ccmcp does a smaller
job, with one file of clawed-abode beside it" (relayed by his main chat; D-172). The verdict words
below (FORK, ADOPT) are 🤖 builder's defaults (D-090) that put his choice in the OSS rule's terms.

**Raw material:** both projects were read in source by the main chat's researchers on 2026-12-22,
at the commits pinned below (relayed in this PR's task; not re-read here). Nothing was installed or
run. Pin-and-scan, the China-origin check included, still runs in S99 before anything is ported.

## Verdicts

| Option | Verdict (🤖 builder's default, D-090) | Why |
|---|---|---|
| **gsong/ccmcp** (MIT), pinned at `d95db761fc769f2a7efa97babd2a041a6bab465f` | **FORK**, the main source: only `src/selection-cache.ts` with its 21 tests | Blue named it; the launch path is a security path, so the part is ported with its tests, never mined or installed from npm (D-126). Only that file, because the rest doesn't fit: ccmcp only adds `--mcp-config <path>` per chosen file, never passes `--strict-mcp-config`, never sees claude.ai account connectors, its launcher can't run on Windows, and it needs Node 22.13 or later. |
| **brendanlong/clawed-abode** (MIT), pinned at `93c5610eea4bbc586e16886b1de5f1f31f14759e` | **FORK**, a listed part: `src/lib/mcp-tool-filter.ts` with its 11 tests | The per-tool filter S99's exact tool list needs, which ccmcp lacks. Wrapped so an app not on the list is refused. |
| **Claude Code's own switches** | **ADOPT** (underneath) | The official way to limit what a pane reaches, set per launch, so nothing global changes (below). |
| **Mako-only glue** (the apps pane, its button, IPC, the guard's wiring) | **BUILD FRESH** on the above | Nothing upstream fits Mako's pane UI and main process; no mined fragments in the launch path (D-126). |

Later connected-apps work (1.2 queue) vets its own leads when a row reads them; none has a verdict
here.

## Claude Code's switches (verified by the main chat's measurement on Blue's PC, Claude Code 2.1.355, 2026-12-22, in print-mode sessions, as relayed in this PR's task; not re-run in this session; an interactive pane is still to check, in S96)

- **`allowedMcpServers`** with one `serverUrl` entry left only that app. Mako matches by URL or
  command, never `serverName` (the docs: "not a security control").
- **`--strict-mcp-config`** alone, and **`disableClaudeAiConnectors: true`** alone in `--settings`,
  each left no app.
- **A `PreToolUse` hook on `mcp__.*` with `onFailure` block** refused an unlisted tool in default
  and in auto mode, and refused when the hook file was missing or crashed.
- **Without a hook**, auto mode ran a connected app's tool with no prompt, so S99's guard is
  required, not optional.

## Limits

- Codex panes, cloud sessions, routines and scheduled tasks are outside Mako's launch path; their
  account and task settings cover them.

## Proof (outside evidence)

Rows S96's and S99's tests (docs/PLAN-1.1.md), the ported 21 and 11 tests, and each switch checked
again in an interactive pane on the installed Claude Code, recorded in S96's PR.
