# S77: the MCP Inspector session on the dispatch server (2026-12-24)

Plan row S77's "Done when" asks that "the server passes a by-hand MCP Inspector session run locally
only (pinned, never exposed)". PR #490 built the server and its tests but left this session out
("Not covered: a by-hand MCP Inspector session"). This page records it.

## What ran

- **Where:** Mako worker F's cloud session (a sandboxed Linux container, as `ABlueAgent`), on
  `main` at da3e680 plus this PR's rig. Run by hand, one Inspector call at a time, from a shell.
  Local only: the Inspector's CLI mode starts the server over stdio and opens no web page or port
  (builder's reading of its stdio transport; each CLI call is short-lived, so no listing could
  catch one during a call). The dispatch pipe is a Unix socket file here (a named pipe on Windows).
  Verified for the rig while it served: no TCP listener by any node process (`ss -ltnp`).
- **The Inspector, pinned:** `@modelcontextprotocol/inspector-cli` 1.0.9 (npm, published
  2026-12-11; integrity
  `sha512-gg0sTYvZeaz6CYPD6i2Gfwpm7YG3ZXOyVXZSW58xoQp+EWN0vsZnWyoamQvRqKJBd7U5ushgEAZAqw8pzLIxTg==`),
  from github.com/modelcontextprotocol/inspector, the Model Context Protocol project's own tool.
  Installed in a scratch folder outside the repo with `npm install --ignore-scripts --save-exact`;
  nothing was added to `app/package.json`. Pin-and-scan: 100 packages in its tree (express, commander,
  spawn-rx and the MCP SDK), `npm audit` found 0 vulnerabilities, no install scripts ran, and no
  China-origin model or hosted AI is named anywhere in the tree (searched for Qwen, DeepSeek,
  DashScope, Moonshot, Zhipu, BigModel, Volcengine, Doubao and Baichuan: no hits). The full
  Inspector 2.20.0 package was not used: it adds a web UI, a keyring add-on and about 20 more direct
  dependencies that this check doesn't need. Inspector 1.x prints that it reaches end of life on
  2027-01-01; a later re-run should pin the 2.x CLI after its own pin-and-scan.
- **The server:** `app/composer/inspector-rig.js` (this PR) starts the real dispatch core, the real
  pipe and per-pane token and the real send path, with stand-in panes (no process starts, nothing is
  typed anywhere real), LLM Guard's real secret masker and a stand-in injection detector. The
  Inspector reached it only through `app/composer/dispatch-shim.js` over stdio, the way Claude Code
  will (S80). `app/composer/inspector-rig.test.js` repeats the session's main calls in CI so the
  rig keeps working.
- **An upstream quirk:** inspector-cli 1.0.9 finds its own `package.json` relative to the current
  folder, so it has to be run from a folder whose parent holds a `package.json` (here
  `app/composer`). Not a Mako problem.

## The session

Each line is one Inspector call (`--method tools/list` or `--method tools/call`) and what the server
answered.

| # | Call | Answer |
|---|---|---|
| 1 | `tools/list` | 8 tools: propose_plan, start_pane, send_brief, read_status, wait, interrupt, pause_all, read_receipt |
| 2 | `propose_plan`, two lanes (Tier 1 Opus 5.5 high, Tier 2 Sonnet 5.5) | a plan id, lane check ok, agent count 2 |
| 3 | `propose_plan` with Haiku 5.5 | refused `model_not_allowed` |
| 4 | `propose_plan` with a forged `caller_id` argument | refused by the schema: "Unrecognized key: caller_id" |
| 5 | `start_pane` on the Tier 2 lane | refused `tier_needs_start` (waits for Blue's start) |
| 6 | `start_pane` on the Tier 1 lane | started (a stand-in pane, state `starting`) |
| 7 | `read_status` on that pane | its status |
| 8 | `read_status` on a pane that isn't this caller's | refused `unknown_pane` |
| 9 | `send_brief` (220 characters) | delivered: a bracketed paste, then the submit confirmed |
| 10 | `interrupt` | `sent: esc` (one Esc written; no process ended) |
| 11 | `pause_all` | paused; the working pane got Esc |
| 12 | `propose_plan`, then `start_pane`, while paused | the plan is proposed; the start is refused `paused` |
| 13 | `tools/list` with a wrong random token | no session: the shim exits 1, and the rig logs "connection refused: unknown token" |
| 14 | `read_status` again with the right token | answered (a new connection, the same caller) |

Stopping the rig (SIGTERM) removed its temporary folder.

## What it doesn't cover

- A real Claude Code pane on the other end: that is S80's wiring (docs/PLAN-1.1.md, row S80).
- Windows: this run used a Unix socket. The same calls through a Windows named pipe are covered by
  `app/composer/dispatch-pipe.test.js` and this PR's `inspector-rig.test.js` on Windows CI (calls 1
  to 14 above, through the SDK's client instead of the Inspector), but not by the Inspector itself. Running the rig on Blue's PC is optional and not a PC check (D-095:
  nothing here is hard to undo, and the CI tests cover it).
- The write check, the sensitive-path deny rules and the injection guard are not MCP tools (they
  act on PreToolUse writes and receipts), so the Inspector can't call them; their tests are
  `app/composer/dispatch-policy.test.js` and `app/composer/dispatch-server.test.js`.
