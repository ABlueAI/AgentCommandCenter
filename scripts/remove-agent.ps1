<#
.SYNOPSIS
  Remove an agent's worktree once its work is merged.
.DESCRIPTION
  Removes the sibling worktree and preserves its branch. Use -Check to list local
  work first. To remove a worktree with local work, review that output and pass
  its state with -Force -ExpectedState.
.EXAMPLE
  .\remove-agent.ps1 -Task search-bar
#>
param(
    [Parameter(Mandatory = $true)][string]$Task,
    [switch]$Check,
    [switch]$Force,
    [ValidatePattern('^[0-9a-f]{64}$')][string]$ExpectedState,
    [string]$GitExe = "git"
)
$ErrorActionPreference = "Stop"

# Settings that stop the repository's own config from running commands during this script.
# The repository (and any agent working in it) controls its config; Mako's removal must not
# run a command it put there. Remotes are reached by URL so remote.<name>.* settings don't apply.
$script:HooksOff = Join-Path ([IO.Path]::GetTempPath()) ("mako-no-hooks-" + [Guid]::NewGuid().ToString('N'))
# A stalled https transfer (under 1 KB/s for 30 s) fails instead of hanging the removal.
$script:SafeGitConfig = @('-c', 'core.fsmonitor=false', '-c', "core.hooksPath=$script:HooksOff",
    '-c', 'protocol.ext.allow=never', '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=30')

function Invoke-CheckedGit {
    param([string]$Directory, [string[]]$Arguments)
    # No stdin: Windows PowerShell 5.1 adds a byte-order mark and CRLF to text piped into git.
    & $GitExe --no-replace-objects @script:SafeGitConfig -C $Directory @Arguments
    if ($LASTEXITCODE -ne 0) {
        $subcommand = $null
        for ($n = 0; $n -lt $Arguments.Count -and -not $subcommand; $n++) {
            if ($Arguments[$n] -eq '-c') { $n++ } elseif ($Arguments[$n] -notlike '-*') { $subcommand = $Arguments[$n] }
        }
        throw "Git $subcommand failed (exit $LASTEXITCODE) in $Directory."
    }
}

# Object IDs go on the command line in chunks, well under Windows' 32K command-line limit.
$script:ChunkSize = 200
function Get-Chunk {
    param([string[]]$Items, [int]$Start)
    $last = [Math]::Min($Start + $script:ChunkSize, $Items.Count) - 1
    return , [string[]]@($Items[$Start..$last])
}

# Repository config keys that can run a command, or send a login somewhere, during the check or
# the removal. They have no safe override, so the script refuses and names them. Git LFS's own
# filter settings are allowed.
$script:RiskyConfig = '^(credential\..*|core\.(askpass|sshcommand|gitproxy|alternaterefscommand|alternaterefsprefixes)|' +
    'ssh\..*|url\..*\.(insteadof|pushinsteadof)|remote\..*\.(uploadpack|receivepack|vcs|proxy|proxyauthmethod)|' +
    'http\..*|protocol\..*|include\..*|includeif\..*|filter\..*|hook\..*|lfs\.extension\..*)$'
# Only the exact values "git lfs install" writes; anything appended to them would run in a shell.
$script:StandardLfs = @{
    clean    = '^git-lfs clean -- %f$'
    smudge   = '^git-lfs smudge( --skip)? -- %f$'
    process  = '^git-lfs filter-process( --skip)?$'
    required = '^true$'
}
function Assert-SafeRepositoryConfig {
    param([string]$Directory)
    # One listing with scopes: "git config --worktree" fails when a repository has more than one
    # worktree and extensions.worktreeConfig is off. Names only, one per line, includes followed.
    $found = @(
        foreach ($entry in @(Invoke-CheckedGit $Directory @('config', '--list', '--show-scope', '--name-only', '--includes'))) {
            $scope, $key = $entry -split "`t", 2
            if ($scope -notin @('local', 'worktree') -or $key -notmatch $script:RiskyConfig) { continue }
            if ($key -match '^filter\.lfs\.(clean|smudge|process|required)$') {
                $standard = $script:StandardLfs[$Matches[1]]
                $values = @(Invoke-CheckedGit $Directory @('config', '--includes', '--get-all', $key))
                if (@($values | Where-Object { $_ -cnotmatch $standard }).Count -eq 0) { continue }
            }
            $key
        }
    ) | Sort-Object -Unique
    if ($found) {
        throw ("The repository config sets $($found -join ', '), which could run a command or send a login " +
            "during removal. Remove it (git config --unset), or remove the worktree by hand from a terminal.")
    }
    # A submodule has its own config, which this check doesn't read, and git status runs inside it.
    if (@(Invoke-CheckedGit $Directory @('ls-files', '--stage') | Where-Object { $_ -like '160000 *' }).Count) {
        throw 'The worktree has submodules, which Mako does not check. Remove the worktree by hand from a terminal.'
    }
}

function Get-Sha256Hex {
    param([Security.Cryptography.SHA256]$Sha, $Data)
    return [BitConverter]::ToString($Sha.ComputeHash($Data)).Replace('-', '').ToLowerInvariant()
}

# Size and time of every file under an ignored or untracked folder that status lists as one line.
# Links are named, not followed: Windows PowerShell 5.1 would loop on a junction that points up.
function Get-FolderEntries {
    param([string]$Path)
    $pending = New-Object 'System.Collections.Generic.Stack[string]'
    $pending.Push($Path)
    while ($pending.Count) {
        foreach ($entry in (New-Object IO.DirectoryInfo $pending.Pop()).GetFileSystemInfos()) {
            $isFolder = ($entry.Attributes -band [IO.FileAttributes]::Directory) -ne 0
            $isLink = ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
            if ($isFolder -and -not $isLink) { $pending.Push($entry.FullName) }
            elseif ($isFolder) { "$($entry.FullName)`tlink" }
            else { "$($entry.FullName)`t$($entry.Length)`t$($entry.LastWriteTimeUtc.Ticks)" }
        }
    }
}

# What the state token covers beyond the status lines. A file that is already modified or
# untracked keeps its status line when it is edited again, so the token also takes the content
# of every file status lists (and the size and time of files under a folder it lists as one line).
function Get-WorkFingerprint {
    param([string]$Directory, [string[]]$StatusLines)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        $entries = [string[]]@(
            foreach ($line in $StatusLines) {
                $name = $line.Substring(3)
                # Git puts a name with a space in double quotes, and escapes with a backslash only
                # characters a Windows file name cannot hold. A rename reads "old -> new".
                if ($name.Contains('\')) {
                    throw 'A changed file has a name Mako cannot check. Remove the worktree by hand from a terminal.'
                }
                if ($name.EndsWith('"')) {
                    $open = $name.LastIndexOf('"', $name.Length - 2)
                    $name = $name.Substring($open + 1, $name.Length - $open - 2)
                } elseif ($line.Substring(0, 2) -match '[RC]') {
                    $arrow = $name.LastIndexOf(' -> ')
                    if ($arrow -ge 0) { $name = $name.Substring($arrow + 4) }
                }
                $full = [IO.Path]::Combine($Directory, $name.Replace('/', [IO.Path]::DirectorySeparatorChar))
                if ([IO.File]::Exists($full)) {
                    $stream = [IO.File]::Open($full, [IO.FileMode]::Open, [IO.FileAccess]::Read,
                        ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
                    try { "$line`t$(Get-Sha256Hex $sha256 $stream)" } finally { $stream.Dispose() }
                } elseif ([IO.Directory]::Exists($full)) {
                    $line
                    $inside = [string[]]@(Get-FolderEntries $full)
                    [Array]::Sort($inside, [StringComparer]::Ordinal)
                    $inside
                } else {
                    "$line`tmissing"
                }
            }
        )
        return Get-Sha256Hex $sha256 ([Text.Encoding]::UTF8.GetBytes($entries -join "`n"))
    } finally {
        $sha256.Dispose()
    }
}

$previousConsoleEncoding = [Console]::OutputEncoding
$previousTerminalPrompt = $env:GIT_TERMINAL_PROMPT
$previousCredentialPrompt = $env:GCM_INTERACTIVE
$previousGitAskPass = $env:GIT_ASKPASS
$previousSshAskPass = $env:SSH_ASKPASS
try {
    [Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $env:GIT_TERMINAL_PROMPT = '0'
    $env:GCM_INTERACTIVE = 'never'
    $env:GIT_ASKPASS = $null
    $env:SSH_ASKPASS = $null

    $repoRoot     = Invoke-CheckedGit (Get-Location).ProviderPath @('rev-parse', '--show-toplevel')
    $repoName     = Split-Path $repoRoot -Leaf
    $worktreePath = Join-Path (Split-Path $repoRoot -Parent) "$repoName-$Task"

    if (-not (Test-Path -LiteralPath $worktreePath -PathType Container)) { throw "No worktree found at: $worktreePath" }
    $worktreeRoot = Invoke-CheckedGit $worktreePath @('rev-parse', '--show-toplevel')
    $commonDirArgs = @('rev-parse', '--path-format=absolute', '--git-common-dir')
    if ([IO.Path]::GetFullPath($worktreeRoot) -ne [IO.Path]::GetFullPath($worktreePath) -or
        (Invoke-CheckedGit $worktreePath $commonDirArgs) -ne (Invoke-CheckedGit $repoRoot $commonDirArgs)) {
        throw 'The agent directory is not a worktree of the selected repository.'
    }
    Assert-SafeRepositoryConfig $worktreePath

    # Use live branch tips. A cached tracking ref can outlive a deleted remote branch.
    $remoteTips = @(
        foreach ($remote in @(Invoke-CheckedGit $worktreePath @('remote'))) {
            $url = @(Invoke-CheckedGit $worktreePath @('remote', 'get-url', '--', $remote))[0]
            if (-not $url -or $url.StartsWith('-')) { throw "Remote $remote has no usable URL." }
            $tips = [string[]]@(@(
                foreach ($line in @(Invoke-CheckedGit $worktreePath @('ls-remote', '--heads', '--', $url))) {
                    if ($line -notmatch '^([0-9a-f]{40}|[0-9a-f]{64})\trefs/heads/.+$') {
                        throw 'Git returned an invalid remote branch entry.'
                    }
                    $Matches[1]
                }
            ) | Sort-Object -Unique)
            if ($tips.Count -eq 0) { continue }

            # Fetch missing objects by ID without writing tracking refs or FETCH_HEAD.
            for ($i = 0; $i -lt $tips.Count; $i += $script:ChunkSize) {
                $chunk = Get-Chunk $tips $i
                $present = @(Invoke-CheckedGit $worktreePath (@('rev-list', '--no-walk', '--ignore-missing') + $chunk))
                $missing = @($chunk | Where-Object { $present -notcontains $_ })
                if ($missing.Count) {
                    Invoke-CheckedGit $worktreePath (@('fetch', '--quiet', '--no-auto-gc', '--no-tags',
                        '--no-write-fetch-head', '--no-recurse-submodules', '--refmap=', '--', $url) + $missing) | Out-Null
                }
            }
            $tips
        }
    )

    $head = @(Invoke-CheckedGit $worktreePath @('rev-parse', '--verify', 'HEAD'))[0]
    # Commits on HEAD that no live remote tip reaches: the intersection over every chunk of tips.
    $logArgs = @('log', '--no-show-signature', '--format=%H%x20%h%x20%s', $head)
    $allTips = [string[]]@($remoteTips | Where-Object { $_ })
    $unpublished = $null
    $i = 0
    do {
        $gitArgs = $logArgs
        if ($allTips.Count) { $gitArgs = $logArgs + @('--not') + (Get-Chunk $allTips $i) }
        $lines = @(Invoke-CheckedGit $worktreePath $gitArgs)
        if ($null -eq $unpublished) {
            $unpublished = $lines
        } else {
            $keep = @{}
            foreach ($line in $lines) { $keep[$line.Split(' ')[0]] = $true }
            $unpublished = @($unpublished | Where-Object { $keep.ContainsKey($_.Split(' ')[0]) })
        }
        $i += $script:ChunkSize
    } while ($i -lt $allTips.Count)
    $commits = @($unpublished | ForEach-Object { $_.Substring($_.IndexOf(' ') + 1) })
    Assert-SafeRepositoryConfig $worktreePath  # again, in case it changed during the network calls
    $changes = @(Invoke-CheckedGit $worktreePath @('--no-optional-locks', '-c', 'core.quotePath=false', 'status',
        '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'))

    # The index too: restaging different content can leave a status line as it was.
    $index = @(Invoke-CheckedGit $worktreePath @('ls-files', '--stage')) -join "`n"
    $work = Get-WorkFingerprint $worktreePath $changes

    $snapshot = [ordered]@{ head = $head; changes = $changes; commits = $commits; index = $index; work = $work } |
        ConvertTo-Json -Compress
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        $state = [BitConverter]::ToString($sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($snapshot))).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha256.Dispose()
    }

    if ($Check) {
        @{ changes = $changes; commits = $commits; state = $state } | ConvertTo-Json -Compress
        return
    }
    if ($ExpectedState -and $ExpectedState -ne $state) {
        throw 'The worktree changed after it was checked. Review it again before removing it.'
    }
    if (($changes.Count -or $commits.Count) -and (-not $Force -or -not $ExpectedState)) {
        throw 'The worktree has local work. Use -Check and review its output before forcing removal.'
    }

    $removeArgs = @('worktree', 'remove')
    if ($Force -and $changes.Count) { $removeArgs += '--force' }
    Assert-SafeRepositoryConfig $worktreePath  # git worktree remove runs its own status check
    Invoke-CheckedGit $repoRoot ($removeArgs + @('--', $worktreePath))

    Write-Host "Removed worktree: $worktreePath" -ForegroundColor Green
    Write-Host "Branch agent/$Task still exists. When you're sure it's merged, delete it with:" -ForegroundColor Yellow
    Write-Host "  git branch -d agent/$Task"
} finally {
    [Console]::OutputEncoding = $previousConsoleEncoding
    $env:GIT_TERMINAL_PROMPT = $previousTerminalPrompt
    $env:GCM_INTERACTIVE = $previousCredentialPrompt
    $env:GIT_ASKPASS = $previousGitAskPass
    $env:SSH_ASKPASS = $previousSshAskPass
}
