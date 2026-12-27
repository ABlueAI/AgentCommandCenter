#Requires -Version 5.1
<#
.SYNOPSIS
  What the "Mako vault tidy", "Mako vault check" and "Mako vault sync" scheduled tasks run (S48,
  docs/VAULT-MEMORY.md).
.DESCRIPTION
  Runs `node scripts\vault-memory.js tidy` (or `check`, or `sync`) and, if it fails or Node can't
  be found, shows a toast with fixed text (scripts\vault-memory-toast.ps1). The 15-minute sync
  toasts when it starts failing, again when the kind of failure changes, and again once a day while
  it keeps failing (a marker file next to the log keeps the kind, since when, and when Blue was last
  told; `vault-memory.js check` reports it too), not on every failed run while the PC is offline. Each run's output is appended to
  %LOCALAPPDATA%\command-center\vault-memory-task.log (last 500 lines kept), which holds no vault
  text beyond the tidy's one-line problem summaries. The exit code is the node script's, so Task
  Scheduler's "Last Run Result" shows a failure too.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\vault-memory-task.ps1 -Mode Tidy
#>
param(
    [ValidateSet('Tidy', 'Check', 'Sync')][string]$Mode = 'Tidy'
)

$script:MvTaskLogLines = 500

function Get-MvNodePath {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
        if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p }
    }
    return $null
}

function Get-MvTaskLogPath {
    $base = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($base)) { $base = [System.IO.Path]::GetTempPath() }
    return (Join-Path (Join-Path $base 'command-center') 'vault-memory-task.log')
}

function Add-MvTaskLog {
    param([string]$LogPath, [string[]]$Lines)
    $dir = Split-Path -Parent $LogPath
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $old = @()
    if (Test-Path -LiteralPath $LogPath) { $old = @(Get-Content -LiteralPath $LogPath -Encoding UTF8) }
    $all = @($old + $Lines)
    if ($all.Count -gt $script:MvTaskLogLines) { $all = $all[($all.Count - $script:MvTaskLogLines)..($all.Count - 1)] }
    [System.IO.File]::WriteAllLines($LogPath, [string[]]$all, (New-Object System.Text.UTF8Encoding($false)))
}

# The kind of a failed sync, for its marker: a usage or set-up exit by its code, else the stage
# the Node script prints on its "failure kind:" line (scripts/vault-memory.js main), else 'other'.
function Get-MvSyncFailureKind {
    param($Code, [object[]]$Output)
    if ($Code -eq 3) { return 'not-set-up' }
    if ($Code -eq 2) { return 'usage' }
    foreach ($line in @($Output)) {
        if ("$line" -match '^\s*vault-memory: failure kind: ([a-z][a-z-]{0,19})\s*$') { return $Matches[1] }
    }
    return 'other'
}

# The sync's marker: "<kind>`t<since>`t<told>", or $null when there is none. A marker from before
# the kind was kept (one time stamp) reads as kind 'unknown', so the next failure tells Blue again.
function Read-MvSyncMarker {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $text = ([string](Get-Content -LiteralPath $Path -Raw -ErrorAction Stop)).Trim()
    $parts = $text -split "`t"
    if ($parts.Count -ge 3 -and $parts[0] -match '^[a-z][a-z-]{0,19}$') {
        return @{ Kind = $parts[0]; Since = $parts[1]; Told = $parts[2] }
    }
    return @{ Kind = 'unknown'; Since = $text; Told = $text }
}

# Returns the exit code. $RunNode, $Notify and $Now are injectable for the Pester tests.
function Invoke-MvVaultTask {
    param(
        [Parameter(Mandatory = $true)][ValidateSet('Tidy', 'Check', 'Sync')][string]$Mode,
        [Parameter(Mandatory = $true)][string]$ScriptsDir,
        [string]$LogPath = (Get-MvTaskLogPath),
        [scriptblock]$FindNode = { Get-MvNodePath },
        [scriptblock]$RunNode = {
            param($Node, $Script, $Command)
            # Windows PowerShell 5.1 turns a native command's stderr into errors under 'Stop'.
            $ErrorActionPreference = 'Continue'
            $out = & $Node $Script $Command 2>&1 | ForEach-Object { "$_" }
            return @{ Code = $LASTEXITCODE; Output = @($out) }
        },
        [scriptblock]$Notify = {
            param($Kind)
            $ErrorActionPreference = 'Continue'
            & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $ScriptsDir 'vault-memory-toast.ps1') -Kind $Kind | Out-Null
            return $LASTEXITCODE
        },
        [scriptblock]$Now = { Get-Date }
    )
    $nowAt = & $Now
    $stamp = $nowAt.ToString('yyyy-MM-dd HH:mm:ss')
    $node = & $FindNode
    if (-not $node) {
        $shown = & $Notify 'node-missing'
        Add-MvTaskLog -LogPath $LogPath -Lines @("$stamp $Mode FAILED: node.exe not found (toast exit $shown)")
        return 1
    }
    $command = $Mode.ToLowerInvariant()
    $r = & $RunNode $node (Join-Path $ScriptsDir 'vault-memory.js') $command
    # No exit code at all (node was killed, or the call itself failed) counts as a failure.
    $code = if ($null -eq $r.Code) { 1 } else { [int]$r.Code }
    $lines = @("$stamp $Mode exit $code") + @($r.Output | ForEach-Object { "    $_" })
    $marker = Join-Path (Split-Path -Parent $LogPath) 'vault-sync-failing'
    if ($code -ne 0) {
        $kind = @{ Tidy = 'tidy-failed'; Check = 'check-failed'; Sync = 'sync-failed' }[$Mode]
        # Exit 4 from the check: the vault repository couldn't be reached for about 2 minutes (a PC
        # that woke before its network), so nothing is known about the night: its own toast. Node's
        # own exit 4 (an internal error) prints no COULDN'T CHECK line, so it keeps check-failed.
        if ($Mode -eq 'Check' -and $code -eq 4 -and (@($r.Output) -match "COULDN'T CHECK").Count -gt 0) { $kind = 'check-unreachable' }
        # The sync tells Blue when it starts failing, again when the kind of failure changes (a busy
        # lock is no new kind), and again once a day while it stays the same.
        $syncKind = $null
        $prev = $null
        if ($Mode -eq 'Sync') {
            $syncKind = Get-MvSyncFailureKind -Code $r.Code -Output $r.Output
            try { $prev = Read-MvSyncMarker -Path $marker }
            catch { $lines += "    sync marker unreadable ($($_.Exception.Message)); telling Blue again"; $prev = $null }
        }
        # A marker that began with a busy lock takes the next real kind without a new toast.
        $sameKind = $prev -and ($prev.Kind -eq $syncKind -or $syncKind -eq 'lock' -or $prev.Kind -eq 'lock')
        # A new kind within an hour of the last toast waits too, so a flaky network that flips
        # between a refused pull and a refused push can't toast every 15 minutes.
        $toldAt = $null
        if ($prev) {
            try { $toldAt = [datetime]::ParseExact([string]$prev.Told, 'yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture) }
            catch { $toldAt = $null }
        }
        $toldToday = $sameKind -and ([string]$prev.Told).StartsWith($nowAt.ToString('yyyy-MM-dd'))
        $toldLately = $prev -and -not $sameKind -and $toldAt -and ($nowAt - $toldAt).TotalMinutes -lt 60
        if ($Mode -eq 'Sync' -and ($toldToday -or $toldLately)) {
            $why = if ($toldToday) { 'toast already shown today' } else { "now $syncKind; toast shown under an hour ago" }
            $lines += "    sync still failing ($($prev.Kind) since $($prev.Since); $why)"
            # A marker begun by a busy lock learns the real kind, quietly.
            if ($prev.Kind -eq 'lock' -and $syncKind -ne 'lock') {
                try { Set-Content -LiteralPath $marker -Value ("{0}`t{1}`t{2}" -f $syncKind, $prev.Since, $prev.Told) -Encoding ASCII -ErrorAction Stop }
                catch { $lines += "    sync marker not written ($($_.Exception.Message))" }
            }
        }
        else {
            $shown = & $Notify $kind
            $lines += "    toast $kind exit $shown"
            if ($Mode -eq 'Sync') { $lines += "    sync failure kind: $syncKind" }
            # Remember a shown sync toast only: if it couldn't be shown, the next run tries again.
            if ($Mode -eq 'Sync' -and $shown -eq 0) {
                $dir = Split-Path -Parent $marker
                if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
                $keptKind = if ($sameKind -and $prev.Kind -ne 'lock') { $prev.Kind } else { $syncKind }
                # Since when the sync has been failing, whatever the kind.
                $since = if ($prev -and $prev.Since) { $prev.Since } else { $stamp }
                try { Set-Content -LiteralPath $marker -Value ("{0}`t{1}`t{2}" -f $keptKind, $since, $stamp) -Encoding ASCII -ErrorAction Stop }
                catch { $lines += "    sync marker not written ($($_.Exception.Message)); the next run tells Blue again" }
            }
        }
    }
    elseif ($Mode -eq 'Sync' -and (Test-Path -LiteralPath $marker)) {
        Remove-Item -LiteralPath $marker -Force
        $lines += '    sync working again'
    }
    Add-MvTaskLog -LogPath $LogPath -Lines $lines
    return $code
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    exit (Invoke-MvVaultTask -Mode $Mode -ScriptsDir $PSScriptRoot)
}
