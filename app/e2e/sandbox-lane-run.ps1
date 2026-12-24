#Requires -Version 5.1
<#
.SYNOPSIS
  S74 (b), part 1: what Windows Sandbox runs at logon for Mako's sandboxed test lane.
.DESCRIPTION
  app/e2e/sandbox-lane.js `prepare` copies this file into a lane folder and writes a .wsb whose
  logon command runs it. Inside the sandbox it:
    1. refuses unless it runs as WDAGUtilityAccount, the sandbox's own throwaway user, so it never
       runs on Blue's Windows account or any other real one (no switch turns this check off);
    2. runs S72's first-window smoke on the never-boots fixture WITHOUT --expect-fail: the planted
       failure, which must fail;
    3. runs the first-window smoke on Mako;
    4. runs S74 (a)'s cut-check scenarios;
  and writes each step's exit code to lane-report.json in the out folder, the only folder the
  sandbox may write to. Then it shuts the sandbox down, which discards it. `sandbox-lane.js report`
  reads the results on the host.

  Every step runs even when an earlier one fails, so the report shows all of them; a step that
  throws is recorded with exit code -1, never skipped silently.
.PARAMETER RepoDir
  The read-only checkout inside the sandbox.
.PARAMETER OutDir
  The writable results folder.
.PARAMETER NoShutdown
  Leave the sandbox open at the end (to look at it by hand). Used by the Pester test too.
#>
param(
    [string]$RepoDir = 'C:\lane\repo',
    [string]$OutDir = 'C:\lane\out',
    [string]$NodeDir = 'C:\Program Files\nodejs',
    [string]$GitDir = 'C:\Program Files\Git',
    [switch]$NoShutdown
)

$ErrorActionPreference = 'Stop'
$steps = New-Object System.Collections.ArrayList
$head = ''
$headError = ''

function Write-LaneReport {
    $report = [ordered]@{
        head = $head
        headError = $headError
        user = $env:USERNAME
        finishedAt = (Get-Date).ToUniversalTime().ToString('o')
        steps = @($steps)
    }
    $json = $report | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText((Join-Path $OutDir 'lane-report.json'), $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-LaneStep([string]$Id, [string[]]$NodeArgs) {
    $log = Join-Path $OutDir "$Id.log"
    $exit = -1
    try {
        Push-Location (Join-Path $RepoDir 'app')
        try {
            # cmd /c joins stderr to stdout natively, so Windows PowerShell 5.1 never turns a line on
            # stderr into an error record; the exit code comes back in $LASTEXITCODE.
            $quoted = ($NodeArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '
            cmd /c "node $quoted > `"$log`" 2>&1"
            $exit = $LASTEXITCODE
        } finally { Pop-Location }
    } catch {
        Add-Content -LiteralPath $log -Value ("lane-run: step threw: " + $_.Exception.Message)
        $exit = -1
    }
    [void]$steps.Add([ordered]@{ id = $Id; exit = [int]$exit })
}

if (-not (Test-Path -LiteralPath $OutDir -PathType Container)) {
    [Console]::Error.WriteLine("lane-run: the out folder $OutDir is missing")
    exit 2
}

# 1. The throwaway user, or nothing runs. Both the environment's name and the process's own Windows
# identity must be it: a parent process can set USERNAME, but not the token.
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or $identity -notmatch '\\WDAGUtilityAccount$') {
    [void]$steps.Add([ordered]@{ id = 'sandbox-user'; exit = 3 })
    Write-LaneReport
    [Console]::Error.WriteLine("lane-run: refused: this runs only inside Windows Sandbox as WDAGUtilityAccount, not as " + $identity)
    exit 3
}
[void]$steps.Add([ordered]@{ id = 'sandbox-user'; exit = 0 })

$env:PATH = "$NodeDir;$(Join-Path $GitDir 'cmd');$env:PATH"
$headError = ''
try {
    # The checkout belongs to the host's user, so git needs safe.directory for it (command-line
    # config). cmd /c keeps git's stderr away from PowerShell's error records; its output and exit
    # code are kept in head.log, and a failure goes into the report as headError.
    $headLog = Join-Path $OutDir 'head.log'
    $gitExe = Join-Path $GitDir 'cmd\git.exe'
    cmd /c "`"$gitExe`" -c safe.directory=* -C `"$RepoDir`" rev-parse HEAD > `"$headLog`" 2>&1"
    $gitExit = $LASTEXITCODE
    $gitOut = (Get-Content -LiteralPath $headLog -Raw -ErrorAction SilentlyContinue)
    if ($null -eq $gitOut) { $gitOut = '' }
    if ($gitExit -eq 0 -and $gitOut.Trim() -match '^[0-9a-f]{40}$') { $head = $gitOut.Trim() }
    else { $headError = "git rev-parse HEAD exit $gitExit" + ': ' + ($gitOut.Trim() -split "`r?`n")[0] }

    $planted = Join-Path $OutDir 'planted'
    $smoke = Join-Path $OutDir 'smoke'
    New-Item -ItemType Directory -Force -Path $planted, $smoke | Out-Null

    # 2. The planted failure: S72's never-boots fixture, without --expect-fail, must fail its checks.
    Invoke-LaneStep 'planted-failure' @('e2e/first-window-smoke.js', '--app', 'e2e/fixtures/never-boots', '--artifacts', $planted)
    # 3. The first-window smoke on Mako.
    Invoke-LaneStep 'first-window-smoke' @('e2e/first-window-smoke.js', '--artifacts', $smoke)
    # 4. The cut-check scenarios; their report (cut-checks-report.json) lands in the out folder.
    Invoke-LaneStep 'cut-checks' @('e2e/cut-checks.js', '--artifacts', $OutDir)
} catch {
    # Anything that ends the run early is written down; the report below then lacks the steps
    # that never ran, and the host's report names each as "did not run".
    Add-Content -LiteralPath (Join-Path $OutDir 'lane-run-error.log') -Value ("lane-run: " + $_.Exception.Message)
    if (-not $headError -and -not $head) { $headError = 'lane-run stopped early: ' + $_.Exception.Message }
} finally {
    try { Write-LaneReport } catch {
        Add-Content -LiteralPath (Join-Path $OutDir 'lane-run-error.log') -Value ("lane-run: could not write the report: " + $_.Exception.Message)
    }
    if (-not $NoShutdown) { shutdown.exe /s /t 0 }
}
exit 0
