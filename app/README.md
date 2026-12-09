# Mako (desktop app)

A one-click **dark launcher** that ties your agentic dev tools into a single window:
parallel **Claude / Codex / Gemini** agents running in **embedded terminals**,
**VSCode**, and **GitHub** — each agent isolated in its own
git worktree. A BridgeSpace-style ADE built on proven tools.

## Run it
```powershell
cd D:\Workspace\agent-command-center\app
npm ci           # first time, and again after a pull that changes package-lock.json (Electron + node-pty + xterm)
npm start
```
(Or double-click the **Mako** desktop shortcut.)

## What it does
- **Repo picker** — scans your projects root (default `D:\Workspace`; change it with 📁 in the top bar,
  or in **Settings** → **Today's settings** → **Change projects folder**) for git repos.
- **Embedded terminals** — agents run *inside* the app: "+ New" creates an `agent/<id>`
  worktree in `%LOCALAPPDATA%\Mako\worktrees` (a short generated id; the optional name you type is
  only shown; via `../scripts/new-agent.ps1`) and opens a real ConPTY terminal running your
  chosen CLI. The **Terminals** tab tiles them in a multi-pane grid (`+ Shell` for a plain shell).
  Agent cards also re-open a terminal, open VSCode, or remove the worktree.
- **Themes** — 5 dark themes (Obsidian, Void, Dracula, Nord, Synthwave) via the top-bar
  switcher; persists and re-themes live terminals.
- **Quick launchers** — open the active repo in VSCode, its GitHub page, or a terminal.

## Architecture
- `main.js` — Electron main; **all** shelling-out + the `node-pty` ConPTY sessions live here
  behind IPC handlers (`pty-start/write/resize/kill`, `pty-data/exit`).
- `preload.js` — exposes a tidy `window.cc` API; renderer has **no** Node access (contextIsolation on).
- `renderer/` — `index.html` + `styles.css` (theme variable sets) + `app.js` (pure UI + xterm)
  + `vendor/` (xterm.js, xterm.css, and the fit, Unicode 11, web links, and WebGL add-ons,
  plus the `kokoro.web.js` speech bundle and the Inter and Cascadia Code fonts under `fonts/`).

## Terminal stack notes
- Uses **`@lydell/node-pty`** (prebuilt N-API ConPTY) — no native compile, loads in Electron.
  Stock `node-pty` fails to build on Windows (winpty `GetCommitHash.bat` bug).
- Agents launch via `powershell -ExecutionPolicy Bypass -Command <agent>` so npm `.ps1`
  shims always run. Each agent needs a one-time first-run login (`claude`, `codex`, `gemini`).

## Roadmap (remaining)
1. **Agent roles** — builder/reviewer/scout tags that pre-shape each agent's brief.
2. **Command-blocks** — Warp-style input/output blocks per agent.
3. **Agent coordination** — shared "mailbox" between agents.

> Git worktrees already give us BridgeSpace's "exclusive file ownership"
> (no two agents touch the same files) for free.
