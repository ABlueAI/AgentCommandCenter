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

# Must be inside a git repo
$repoRoot = (& $GitExe rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) { throw "Not inside a git repository. cd into your project repo first." }

$repoName     = Split-Path $repoRoot -Leaf
$branch       = "agent/$Task"
$worktreePath = if ($WorktreePath) { $WorktreePath } else { Join-Path (Split-Path $repoRoot -Parent) "$repoName-$Task" }

# Idempotent: if the worktree folder is already there, reuse it (the app just reopens a terminal).
if (Test-Path -LiteralPath $worktreePath) {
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
