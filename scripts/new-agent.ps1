<#
.SYNOPSIS
  Create an isolated git worktree + branch for a parallel agent.
.DESCRIPTION
  Run from inside the repo you want to work on. Creates a sibling folder
  ..\<repo>-<task> checked out to a new branch agent/<task>, branched off <Base>.
  -WorktreePath puts the worktree in that folder instead (Mako passes its own worktree
  folder outside the workspace, S73); the branch is still agent/<task>.
.EXAMPLE
  .\new-agent.ps1 -Task search-bar
.EXAMPLE
  .\new-agent.ps1 -Task hotfix-login -Base develop
#>
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [string]$Base = "main",
    [string]$GitExe = "git",
    [string]$WorktreePath = ""
)
$ErrorActionPreference = "Stop"

# The same task-name rule the app applies (app/task-name.js, its characters, length and device names): lowercase letters, digits, dash and
# underscore, not starting with a dash, at most 64 characters. The name becomes a folder name and the
# branch agent/<task>, so anything else is refused before Git runs, also when the script is run by hand.
if ($Task.Length -gt 64 -or $Task -cnotmatch '^[a-z0-9_][a-z0-9_-]*\z') {
    throw "Task name may contain only lowercase letters, digits, dash and underscore, must not start with a dash, and must be at most 64 characters: '$Task'"
}
if ($Task -cmatch '^(con|prn|aux|nul|com[0-9]|lpt[0-9])\z') {
    throw "Task name '$Task' is a Windows reserved device name, so Git cannot create the branch agent/$Task. Choose another name."
}
# The base is passed to Git as a revision, so a value Git could read as an option, or one with
# spaces or control characters, is refused.
if ([string]::IsNullOrWhiteSpace($Base) -or $Base.StartsWith('-') -or $Base -match '[\s\x00-\x1f\x7f]') {
    throw "Base must be a branch, tag or commit name, not starting with a dash and without spaces: '$Base'"
}

# Must be inside a git repo
$repoRoot = (& $GitExe rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) { throw "Not inside a git repository. cd into your project repo first." }

$repoName     = Split-Path $repoRoot -Leaf
$branch       = "agent/$Task"
$worktreePath = if ($WorktreePath) { $WorktreePath } else { Join-Path (Split-Path $repoRoot -Parent) "$repoName-$Task" }

# Idempotent: if the worktree folder is already there, reuse it (the app just reopens a terminal),
# but only when Git lists it as a worktree of this repository on the branch agent/<task>. A plain
# folder, or a worktree on another branch, is refused rather than handed to an agent as its worktree.
# Git is asked from the repository root, never from inside the folder, whose files may be an agent's.
if (Test-Path -LiteralPath $worktreePath) {
    if (-not (Test-Path -LiteralPath $worktreePath -PathType Container)) {
        throw "Not reused: $worktreePath exists but is not a folder."
    }
    $listing = @(& $GitExe -C $repoRoot worktree list --porcelain)
    if ($LASTEXITCODE -ne 0) { throw "Could not list this repository's worktrees, so $worktreePath was not reused." }
    $normalize = { param($p) [System.IO.Path]::GetFullPath(([string]$p).Trim()).TrimEnd('\', '/') }
    $wanted = & $normalize $worktreePath
    # Git marks an entry "prunable" when its folder no longer holds the worktree (for example the
    # folder was deleted and a plain one made in its place), so such an entry doesn't count.
    $registered = $false
    $current = $null; $onBranch = $false; $prunable = $false
    foreach ($line in @($listing + '')) {
        if ($line -like 'worktree *') { $current = & $normalize $line.Substring(9); $onBranch = $false; $prunable = $false }
        elseif ($line -ceq "branch refs/heads/$branch") { $onBranch = $true }
        elseif ($line -like 'prunable*') { $prunable = $true }
        elseif ($line -eq '') {
            if ($current -and $current -eq $wanted -and $onBranch -and -not $prunable) { $registered = $true }
            $current = $null; $onBranch = $false; $prunable = $false
        }
    }
    if (-not $registered) {
        throw "Not reused: $worktreePath is not a worktree of this repository on branch $branch. Move or remove that folder, then try again."
    }
    Write-Host "Worktree already exists, reusing: $worktreePath"
    exit 0
}

# If the branch already exists (e.g. a prior agent was removed but its branch was preserved),
# attach that branch to the new worktree instead of trying to re-create it.
$branchExists = & $GitExe branch --list $branch
if ($LASTEXITCODE -ne 0) { throw "Could not check the worktree branch." }
# Handle Git's exit code directly, including when the caller uses PowerShell 7 native errors.
$PSNativeCommandUseErrorActionPreference = $false
if ($branchExists) {
    & $GitExe worktree add $worktreePath $branch
} else {
    & $GitExe worktree add -b $branch $worktreePath $Base
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ""
Write-Host "Agent worktree ready:" -ForegroundColor Green
Write-Host "  Folder: $worktreePath"
Write-Host "  Branch: $branch  (off $Base)"
Write-Host ""
Write-Host "Next:" -ForegroundColor Cyan
Write-Host "  cd `"$worktreePath`""
Write-Host "  claude"
