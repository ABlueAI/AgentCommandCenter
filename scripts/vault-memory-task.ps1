#Requires -Version 5.1
<#
.SYNOPSIS
  What the "Mako vault tidy", "Mako vault check" and "Mako vault sync" scheduled tasks run (S48,
  docs/VAULT-MEMORY.md).
.DESCRIPTION
  Runs `node scripts\vault-memory.js tidy` (or `check`, or `sync`) and, if it fails or Node can't
  be found, shows a toast with fixed text (scripts\vault-memory-toast.ps1). The 15-minute sync
  toasts only when it starts failing (a marker file next to the log remembers that), not on every
  failed run while the PC is offline. Each run's output is appended to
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

# Returns the exit code. $RunNode and $Notify are injectable for the Pester tests.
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
        }
    )
    $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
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
        if ($Mode -eq 'Sync' -and (Test-Path -LiteralPath $marker)) {
            $lines += '    sync still failing (toast already shown)'
        }
        else {
            $shown = & $Notify $kind
            $lines += "    toast $kind exit $shown"
            # Remember a shown sync toast only: if it couldn't be shown, the next run tries again.
            if ($Mode -eq 'Sync' -and $shown -eq 0) {
                $dir = Split-Path -Parent $marker
                if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
                Set-Content -LiteralPath $marker -Value $stamp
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
