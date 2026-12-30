<#
.SYNOPSIS
  Remove an agent's worktree once its work is committed and pushed.
.DESCRIPTION
  Removes the sibling folder ..\<repo>-<task>, but only when:
    - the worktree has no uncommitted changes and no untracked files, and
    - every commit in it is on a remote branch.
  Files Git ignores (build output, node_modules, a local .env) are not checked here and are deleted
  with the folder, as Git's own `worktree remove` does. When Mako runs it, Mako refuses first
  (app/agent-remove.js, checkOldAgentFolder): any ignored file other than packages, caches and logs,
  a lock, an open Mako pane, and another program holding the folder; and it passes -IgnoredDigest, so this script refuses (code 3) when
  Git's list of ignored paths changed after that check. A link or junction inside the folder that Git
  doesn't track (such as a node_modules junction to the main copy) is cut first, on its own and
  never followed, so the files it points at stay (issue #810); if Git's remove then fails, each cut
  link is put back with its own kind and target, and one that can't be is named. A worktree that Git itself won't
  remove because of submodules (a checked-out submodule, or a `modules` folder that
  `git submodule deinit` left in its Git folder) and a folder inside it that holds its own .git
  (another repository) are refused with code 3 before any link is cut, and a folder that is itself
  a junction or link is refused before Git runs in it.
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
    [string]$GitExe = "git",
    # Mako passes the SHA-256 of the paths Git ignores, as app/agent-remove.js read them when it
    # refused the files it won't delete (ignoredDigest). Right before the first link is cut, this
    # script reads them again and refuses if they changed, so a file saved meanwhile is not deleted.
    [string]$IgnoredDigest = '',
    # How many ignored paths Mako saw, named in the refusal when the digests differ.
    [int]$IgnoredCount = -1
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

if ($IgnoredDigest -and $IgnoredDigest -cnotmatch '^[0-9a-f]{64}\z') {
    throw "IgnoredDigest must be 64 lowercase hex characters, so nothing was removed."
}

# Git writes paths as UTF-8, and Windows PowerShell reads them in the console's old encoding: a project
# folder with an accent in its name was then never found. UTF-8 for the whole script, the
# refusals it writes itself (exit 3) included; put back at the end, for a console it was run in by hand.
$consoleEncoding = $null
$utf8Note = ''
try { $consoleEncoding = [Console]::OutputEncoding; [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false }
catch {
    # Said in the refusals below too: Mako shows a refusal, never a warning.
    $utf8Note = " (PowerShell could not read Git's output as UTF-8, so a folder name with accents may not be found: $($_.Exception.Message))"
    Write-Warning $utf8Note.Trim()
}
try {
$repoRoot = (& $GitExe rev-parse --show-toplevel 2>$null)
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) { throw "Not inside a git repository. cd into your project repo first." }

$repoName     = Split-Path $repoRoot -Leaf
$worktreePath = Join-Path (Split-Path $repoRoot -Parent) "$repoName-$Task"

# -LiteralPath: [ and ] in a path are wildcards otherwise.
if (-not (Test-Path -LiteralPath $worktreePath)) { throw "No worktree found at: $worktreePath$utf8Note" }
# The agent's folder itself must be a real folder, not a junction or link: Git and the link walk below
# would otherwise act on whatever it points at.
if (((Get-Item -LiteralPath $worktreePath -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "Not removed: $worktreePath is itself a junction or link, not a worktree folder, so nothing was removed. Remove the link itself with: cmd /c rmdir `"$worktreePath`""
}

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
# Git gives both as full, resolved paths, so they are compared as Git wrote them, letter by letter; only
# the kind of slash and upper or lower case may differ. Nothing tidies them first: GetFullPath and Trim
# drop dots and blanks, and -ne ignores invisible characters, so each made another folder pass as this
# one.
if (@($wtCommon).Count -ne 1 -or @($repoCommon).Count -ne 1 -or "$wtCommon$repoCommon".Contains([string][char]0xFFFD)) {
    throw "Could not read where the worktree's or the repository's Git directory is (more than one line, or a letter that can't be read), so nothing was removed: $worktreePath$utf8Note"
}
$asWritten = { param($p) ([string]$p).Replace('\', '/') }
if (-not [string]::Equals((& $asWritten $wtCommon), (& $asWritten $repoCommon), [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Not removed: this folder is not a worktree of this repository (its Git directory is elsewhere), so nothing was removed. Its Git directory: '$wtCommon'; the repository's: '$repoCommon'. Worktree: $worktreePath$utf8Note"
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

# Links inside the folder that Git doesn't track (a packages junction such as node_modules pointing
# at the main copy, or a symbolic link an agent made): each is cut on its own, never followed, before
# Git's remove (issue #810). By issue #810's reading of Git for Windows 2.54's notes (not verified
# here), 2.54 no longer follows a junction when it deletes a work tree; an older Git may follow one
# and delete the files it points at. The walk never goes
# inside a link. A link Git tracks is left to Git, which removes the link itself. Any link the dirty
# check above would have counted (untracked, not ignored) has already stopped the remove, so every
# link cut here is one Git ignores.
# `-s` gives each entry as "<mode> <object> <stage><TAB><path>"; mode 160000 is a submodule (a gitlink).
$trackedLines = @(& $GitExe -c core.fsmonitor=false -C $worktreePath ls-files -s -z)
if ($LASTEXITCODE -ne 0) { throw "Could not list the worktree's tracked files, so nothing was removed: $worktreePath" }
$tracked = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$gitlinks = New-Object 'System.Collections.Generic.List[string]'
foreach ($entry in (($trackedLines -join '') -split "`0")) {
    if ($entry -eq '') { continue }
    $tab = $entry.IndexOf("`t")
    if ($tab -lt 0) { throw "Could not read the worktree's tracked files, so nothing was removed: $worktreePath" }
    $entryPath = $entry.Substring($tab + 1)
    # Only a checked-out submodule (its folder has a `.git`) counts, as in Git: an unpopulated
    # gitlink, which a plain `git worktree add` leaves, doesn't stop Git's remove (review run 5).
    if ($entry.StartsWith('160000 ')) {
        $subGit = Join-Path (Join-Path $worktreePath ($entryPath -replace '/', '\')) '.git'
        if ([System.IO.File]::Exists($subGit) -or [System.IO.Directory]::Exists($subGit)) { $gitlinks.Add($entryPath) }
    }
    [void]$tracked.Add(($entryPath -replace '/', '\'))
}
# Git's own remove refuses a worktree that has submodules: a checked-out gitlink in its index, or a
# `modules` folder in its Git directory, which `git submodule deinit` leaves behind (Git's
# validate_no_submodules in builtin/worktree.c; review run 4 on PR #821). Refuse on the same
# condition here, before any link is cut, so a refusal by Git never comes after the cut.
$modulesDir = (& $GitExe -c core.fsmonitor=false -C $worktreePath rev-parse --path-format=absolute --git-path modules)
if ($LASTEXITCODE -ne 0 -or -not $modulesDir) { throw "Could not read the worktree's Git directory, so nothing was removed: $worktreePath" }
if ($gitlinks.Count -gt 0 -or [System.IO.Directory]::Exists(([string]$modulesDir).Trim())) {
    $named = if ($gitlinks.Count -gt 0) { " ($($gitlinks -join ', '))" } else { '' }
    # One line, path last, like the refusals above.
    [Console]::Error.WriteLine(
        "Not removed: the worktree has Git submodules$named, and Git doesn't remove a worktree with submodules, " +
        "so nothing was removed or cut. Save any work in them, cut any links in the folder first (cmd /c rmdir on each), " +
        "then delete the folder and run git worktree prune. Worktree: $worktreePath")
    exit 3
}
$rootFull = [System.IO.Path]::GetFullPath($worktreePath).TrimEnd('\', '/')
$links = New-Object 'System.Collections.Generic.List[System.IO.FileSystemInfo]'
$nestedRepos = New-Object 'System.Collections.Generic.List[string]'
try {
    $pending = New-Object 'System.Collections.Generic.Stack[System.IO.DirectoryInfo]'
    $pending.Push((New-Object System.IO.DirectoryInfo $rootFull))
    while ($pending.Count -gt 0) {
        foreach ($item in $pending.Pop().GetFileSystemInfos()) {
            $relative = $item.FullName.Substring($rootFull.Length).TrimStart('\', '/')
            if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                if (-not $tracked.Contains($relative)) { $links.Add($item) }
            } elseif ($item -is [System.IO.DirectoryInfo] -and $relative -ne '.git') {
                # A folder with its own `.git` is a submodule Git checked out, or another repository.
                # The parent's ls-files lists none of its files, so its tracked links would look
                # untracked here: refuse below, before anything is cut (Codex's P2 on 8dcbc61).
                $innerGit = Join-Path $item.FullName '.git'
                if ([System.IO.File]::Exists($innerGit) -or [System.IO.Directory]::Exists($innerGit)) { $nestedRepos.Add($relative) }
                else { $pending.Push($item) }
            }
        }
    }
} catch {
    throw "Could not check the worktree for links, so nothing was removed: $worktreePath ($($_.Exception.Message))"
}
if ($nestedRepos.Count -gt 0) {
    # One line, path last, like the refusal above. A folder with its own `.git` that is no submodule
    # (an ignored clone) is refused as well: its links can't be told apart from its tracked files.
    [Console]::Error.WriteLine(
        "Not removed: the worktree has another repository inside it ($($nestedRepos -join ', ')), " +
        "so nothing was removed or cut. Move that folder out of the worktree, then remove the worktree again. Worktree: $worktreePath")
    exit 3
}
if ($IgnoredDigest) {
    # The ignored paths again, in Git's order, as app/agent-remove.js read them (readStatus): read as
    # UTF-8, so a non-ASCII name hashes the same. A difference refuses, never deletes.
    $previousEncoding = [Console]::OutputEncoding
    # If UTF-8 can't be set (no console), a non-ASCII name hashes differently and the check below
    # refuses: never a deletion. The refusal then says the encoding could not be set.
    $encodingNote = ''
    try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false }
    catch { $encodingNote = " (PowerShell could not read Git's output as UTF-8, so a name with non-English letters may differ only in how it was read: $($_.Exception.Message))" }
    try {
        $ignoredLines = @(& $GitExe -c core.fsmonitor=false -C $worktreePath status --porcelain=v1 -z --untracked-files=all --ignored=matching --ignore-submodules=all)
        $ignoredExit = $LASTEXITCODE
    } finally {
        # Putting the old encoding back can fail the same way; the script ends soon after either way.
        try { [Console]::OutputEncoding = $previousEncoding } catch { }
    }
    if ($ignoredExit -ne 0) { throw "Could not check the worktree for files Git ignores, so nothing was removed: $worktreePath" }
    # PowerShell splits native output into lines, so a newline in a name is put back with -join.
    $ignoredPaths = @((($ignoredLines -join "`n") -split "`0") | Where-Object { $_.StartsWith('!! ') } | ForEach-Object { $_.Substring(3) })
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes(($ignoredPaths -join "`n"))) } finally { $sha.Dispose() }
    $seenDigest = -join ($hash | ForEach-Object { $_.ToString('x2') })
    if ($seenDigest -cne $IgnoredDigest) {
        # One line, path last, like the refusals above.
        # What the script sees, so a late save can be told from a difference in reading the names.
        $shown = @($ignoredPaths | Select-Object -First 3) -join ', '
        if ($ignoredPaths.Count -gt 3) { $shown += ", and $($ignoredPaths.Count - 3) more" }
        if (-not $shown) { $shown = 'none' }
        $sawText = if ($IgnoredCount -ge 0) { "Mako saw $IgnoredCount" } else { 'Mako did not say how many it saw' }
        [Console]::Error.WriteLine(
            "Not removed: the files Git ignores in the worktree changed while Mako checked it, so nothing was removed or cut. " +
            "$sawText; this check sees $($ignoredPaths.Count): $shown.$encodingNote " +
            "If nothing was saved there and this repeats, remove the folder by hand. Worktree: $worktreePath")
        exit 3
    }
}
# Each link's kind and target, read before any cut, so a failed Git remove can put it back as it
# was (worker E's queue, 2026-12-24: "put the packages link back when Git fails after cutting it").
# Get-Item's LinkType and Target work in Windows PowerShell 5.1 and PowerShell 7 (Target is a list in
# 5.1, one string in 7). A link whose kind or target can't be read is cut all the same, and is named
# as still cut if Git's remove fails.
$linkKinds = @{}
foreach ($link in $links) {
    $kind = $null
    $target = $null
    try {
        $item = Get-Item -LiteralPath $link.FullName -Force -ErrorAction Stop
        $kind = [string]$item.LinkType
        $target = [string](@($item.Target) | Where-Object { $_ } | Select-Object -First 1)
    } catch { }
    $linkKinds[$link.FullName] = @{ Kind = $kind; Target = $target; IsDirectory = ($link -is [System.IO.DirectoryInfo]) }
}
$cut = New-Object 'System.Collections.Generic.List[string]'
foreach ($link in $links) {
    try {
        # Deleting a link deletes the link alone: a directory link with a non-recursive delete (Windows
        # RemoveDirectory on the link), a file link with a file delete. Neither reads the target.
        if ($link -is [System.IO.DirectoryInfo]) { [System.IO.Directory]::Delete($link.FullName, $false) }
        else { [System.IO.File]::Delete($link.FullName) }
    } catch {
        $done = if ($cut.Count -gt 0) { " These links were already cut: $($cut -join ', ')." } else { '' }
        throw ("Could not cut the link $($link.FullName), so Git's remove did not run.$done " +
            "Remove that link with: cmd /c rmdir `"$($link.FullName)`" (or del for a file link), then run this again. " +
            "($($_.Exception.Message))")
    }
    $cut.Add($link.FullName)
}

& $GitExe -c core.fsmonitor=false worktree remove $worktreePath
if ($LASTEXITCODE -ne 0) {
    # Git drops its record of a worktree even when deleting its files fails part way, so links are put
    # back only while Git still lists the folder and the folder is there, as the new path does
    # (app/agent-remove.js, cutAndRemove). Otherwise nothing is made inside a half-deleted folder.
    $listed = $null
    $listing = @(& $GitExe -C $repoRoot worktree list --porcelain)
    if ($LASTEXITCODE -eq 0) {
        $listed = @($listing | Where-Object { "$_".StartsWith('worktree ') } | ForEach-Object {
            try { [System.IO.Path]::GetFullPath("$_".Substring(9)).TrimEnd('\', '/') } catch { "$_".Substring(9) }
        }) -contains $rootFull
    }
    if ($listed -ne $true -or -not [System.IO.Directory]::Exists($rootFull)) {
        $record = if ($null -eq $listed) { 'Git''s list of worktrees could not be read' } elseif ($listed) { 'Git still lists it' } else { 'Git no longer lists it' }
        $files = if ([System.IO.Directory]::Exists($rootFull)) { 'the folder is still there' } else { 'the folder is gone' }
        $cutText = if ($cut.Count -gt 0) { " No link was put back; these links are cut: $($cut -join ', ')." } else { '' }
        throw "Could not remove the worktree, and Git may have removed part of it: $record, and $files. Close what holds it, then check the folder and ""git worktree list"" by hand.$cutText Worktree: $worktreePath"
    }
    # Git refused and the folder stays, so each link cut above is put back as it was: same kind
    # (junction or symbolic link), same target, read again after it is made. One that can't be made,
    # or reads back different, is named as still cut; a wrong one is cut again first, and one that
    # can't be cut again is named for a check by hand. Nothing is ever made where something already is.
    $putBack = New-Object 'System.Collections.Generic.List[string]'
    $stillCut = New-Object 'System.Collections.Generic.List[string]'
    $checkByHand = New-Object 'System.Collections.Generic.List[string]'
    foreach ($path in $cut) {
        $was = $linkKinds[$path]
        if (-not $was -or -not $was.Target -or ($was.Kind -ne 'Junction' -and $was.Kind -ne 'SymbolicLink')) { $stillCut.Add($path); continue }
        if (Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue) { $stillCut.Add($path); continue }
        $made = $false
        try {
            [void](New-Item -ItemType $was.Kind -Path $path -Target $was.Target -ErrorAction Stop)
            $made = $true
            $now = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            $nowTarget = [string](@($now.Target) | Where-Object { $_ } | Select-Object -First 1)
            if (([string]$now.LinkType -eq $was.Kind) -and ($nowTarget -eq $was.Target)) { $putBack.Add($path); continue }
        } catch { }
        if (-not $made) { $stillCut.Add($path); continue }
        try {
            if ($was.IsDirectory) { [System.IO.Directory]::Delete($path, $false) } else { [System.IO.File]::Delete($path) }
            $stillCut.Add($path)
        } catch { $checkByHand.Add($path) }
    }
    $done = ''
    if ($putBack.Count -gt 0) { $done += " Its links were put back as they were: $($putBack -join ', ')." }
    if ($stillCut.Count -gt 0) { $done += " These links are still cut, so recreate any you still need: $($stillCut -join ', ')." }
    if ($checkByHand.Count -gt 0) { $done += " These links came back different and could not be cut again, so check them by hand: $($checkByHand -join ', ')." }
    throw "Could not remove the worktree.$done"
}
foreach ($path in $cut) { Write-Host "Cut the link $path (its target was left alone)" }

Write-Host "Removed worktree: $worktreePath (files Git ignores, such as build output, were deleted with it)" -ForegroundColor Green
Write-Host "Branch agent/$Task still exists. When you're sure it's merged, delete it with:" -ForegroundColor Yellow
Write-Host "  git branch -d agent/$Task"
} finally {
    # Only for a run by hand. Mako's run (it passes -IgnoredDigest) has a console of its own that ends with
    # it, and an error thrown above is written after this, so it must still go out as UTF-8.
    if ($consoleEncoding -and -not $IgnoredDigest) {
        try { [Console]::OutputEncoding = $consoleEncoding }
        catch { Write-Warning "This console stays on UTF-8: $($_.Exception.Message)" }
    }
}
