<#
.SYNOPSIS
  Remove an agent's worktree once its work is committed and pushed.
.DESCRIPTION
  Removes the sibling folder ..\<repo>-<task>, but only when:
    - the worktree has no uncommitted changes and no untracked files, and
    - every commit in it is on a remote branch.
  Files Git ignores (build output, node_modules, a local .env) are not checked and are deleted with
  the folder, as Git's own `worktree remove` does.
  If either check finds work, or a check cannot run, nothing is removed: the script writes one
  plain-words reason to stderr, naming the counts, and exits with code 3 (a check that cannot run
  throws, exit code 1). There is no force option: Git's own `worktree remove` runs without its
  force flag, so Git refuses too if the worktree changed after the checks.
  The branch agent/<task> is never deleted; delete it yourself with `git branch -d` when you are
  sure it is merged.
.EXAMPLE
  .\remove-agent.ps1 -Task search-bar
#>
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [string]$GitExe = "git"
)
$ErrorActionPreference = "Stop"

# The same task-name rule the app applies (app/task-name.js, its characters, length and device names), so a name run by hand can't point the
# removal at another folder (for example with "..", a slash or a leading dash).
if ($Task.Length -gt 64 -or $Task -cnotmatch '^[a-z0-9_][a-z0-9_-]*\z') {
    throw "Task name may contain only lowercase letters, digits, dash and underscore, must not start with a dash, and must be at most 64 characters: '$Task'"
}
if ($Task -cmatch '^(con|prn|aux|nul|com[0-9]|lpt[0-9])\z') {
    throw "Task name '$Task' is a Windows reserved device name, so Git cannot create the branch agent/$Task. Choose another name."
}

$repoRoot = (& $GitExe rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) { throw "Not inside a git repository. cd into your project repo first." }

$repoName     = Split-Path $repoRoot -Leaf
$worktreePath = Join-Path (Split-Path $repoRoot -Parent) "$repoName-$Task"

if (-not (Test-Path $worktreePath)) { throw "No worktree found at: $worktreePath" }

# The worktree's files are written by an agent, so Git must not be steered from inside it. Two guards:
#  1. The worktree must belong to THIS repository: its common Git directory must be the repository's
#     own. Otherwise an agent could repoint the worktree's `.git` file at a Git directory it wrote,
#     whose config Git would then read (and run commands from) when Mako checks or removes it.
#  2. Every Git call in the worktree runs with the file-system monitor hook off (`core.fsmonitor=false`), which
#     `git status` would otherwise run; `-c` also reaches the status check `worktree remove` runs.
$repoCommon = (& $GitExe -C $repoRoot rev-parse --path-format=absolute --git-common-dir)
if ($LASTEXITCODE -ne 0 -or -not $repoCommon) { throw "Could not read the repository's Git directory, so nothing was removed." }
$wtCommon = (& $GitExe -c core.fsmonitor=false -C $worktreePath rev-parse --path-format=absolute --git-common-dir)
if ($LASTEXITCODE -ne 0 -or -not $wtCommon) { throw "Could not read the worktree's Git directory, so nothing was removed: $worktreePath" }
$normalize = { param($p) [System.IO.Path]::GetFullPath(([string]$p).Trim()).TrimEnd('\', '/') }
if ((& $normalize $wtCommon) -ne (& $normalize $repoCommon)) {
    throw "Not removed: $worktreePath is not a worktree of this repository (its Git directory is elsewhere), so nothing was removed."
}

# Uncommitted changes and untracked files (ignored files are not counted, as in Git's own check).
$statusLines = @(& $GitExe -c core.fsmonitor=false -C $worktreePath status --porcelain=v1 --untracked-files=all)
if ($LASTEXITCODE -ne 0) { throw "Could not check the worktree for uncommitted files, so nothing was removed: $worktreePath" }
$dirtyCount = @($statusLines | Where-Object { $_ -ne '' }).Count

# Commits reachable from the worktree's HEAD that no remote-tracking branch contains. This reads the
# remote branches as last fetched, so it can be stale either way: too high after new pushes upstream
# (a needless refusal), too low after a remote branch was deleted or rewritten (the commits then stay
# on the kept local branch, unless HEAD is detached).
$unpushedText = (& $GitExe -c core.fsmonitor=false -C $worktreePath rev-list --count HEAD --not --remotes)
if ($LASTEXITCODE -ne 0) { throw "Could not check the worktree for unpushed commits, so nothing was removed: $worktreePath" }
$unpushedCount = 0
if (-not [int]::TryParse(([string]$unpushedText).Trim(), [ref]$unpushedCount)) {
    throw "Could not read the unpushed commit count, so nothing was removed: $worktreePath"
}

if ($dirtyCount -gt 0 -or $unpushedCount -gt 0) {
    $files   = if ($dirtyCount -eq 1) { '1 uncommitted or untracked file' } else { "$dirtyCount uncommitted or untracked files" }
    $commits = if ($unpushedCount -eq 1) { '1 commit not on any remote branch' } else { "$unpushedCount commits not on any remote branch" }
    # One line; the path goes last so a length limit downstream can only cut the path. The commits
    # would stay on the kept branch (unless HEAD is detached), but unpushed work is refused all the same.
    [Console]::Error.WriteLine(
        "Not removed: the worktree has $files and $commits. " +
        "Commit and push that work, then remove it again. Worktree: $worktreePath")
    exit 3
}

& $GitExe -c core.fsmonitor=false worktree remove $worktreePath
if ($LASTEXITCODE -ne 0) { throw "Could not remove the worktree." }

Write-Host "Removed worktree: $worktreePath (files Git ignores, such as build output, were deleted with it)" -ForegroundColor Green
Write-Host "Branch agent/$Task still exists. When you're sure it's merged, delete it with:" -ForegroundColor Yellow
Write-Host "  git branch -d agent/$Task"
