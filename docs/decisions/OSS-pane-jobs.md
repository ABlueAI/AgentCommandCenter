# OSS record: ending the programs a pane's agent let go of (issue #1244)

Written 2026-12-30 by the cloud session that fixes issue #1244. Sources: the npm registry (`npm view`
and `npm search`, read 2026-12-30), this repository, and Microsoft's Job Object API, written from
knowledge and proved by running it on GitHub's Windows machines (`app/pane-jobs.test.js`).

## Need

`taskkill /T` finds a pane's programs only through a starter that still runs, so a dev server started
with `&` lives on after its pane, or Mako, is closed (measured with a real Claude Code, PR #1251).
Windows can keep the link itself: a Job Object holds everything started under a program, whoever has
ended since. Node has no call for it.

## Blue's verdict (word for word)

None. 🤖 builder's default (D-090), which Blue's merge approves.

## Verdict

**BUILD FRESH, with no new package.** `app/pane-jobs.cs` makes the Windows calls and `app/pane-jobs.js`
talks to it. Windows PowerShell 5.1, which ships with Windows, compiles and runs it, as it already runs
Mako's Windows Hello check (docs/decisions/OSS-windows-hello.md). One such process runs per Mako, from
the first pane on.

| Option | Facts (npm, 2026-12-30) | Verdict |
|---|---|---|
| Windows' own API through Windows PowerShell 5.1 | No package, no install script, nothing to pin. Costs one PowerShell process while panes are open. | **Taken** |
| `koffi` 3.6.0 | MIT, one maintainer; an install script, and a ready-made binary per system in 20 optional packages; 3.6.0 is one day old. Calls any Windows function from inside Mako. | Not taken: compiled code loaded into Mako's own process, where a wrong call crashes Mako. Worth another look if the PowerShell process proves too slow or is blocked on a PC. Not scanned. |
| `@vscode/windows-process-tree` 0.8.0 | MIT, Microsoft; built with `node-gyp` at install. | Not taken: it reads the same parent links as taskkill, so it misses the same programs. |
| Looking at the pane's programs now and then | No package. | Not taken: the starter ends right after starting the server, so a later look finds no link (#1244). |

China-origin check: the option taken adds no package, model or hosted AI.

## What is ended, and what isn't

A job would end everything in it, also VS Code opened with `code .` from a pane. So the job is only
asked what is still in it, and only console programs are ended. A program with windows of its own (its
file says so), everything it started, a program that may be one of those, and one that can't be looked at
are left running and named in Logs.

## Not verified

- A PC where a policy stops PowerShell from compiling code: Logs then says the helper stopped, and panes
  close as they did before.
- VS Code itself, and programs run as administrator, in a pane.
