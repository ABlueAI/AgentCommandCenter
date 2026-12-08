#Requires -Version 5.1
<#
.SYNOPSIS
  Run EVERY PowerShell (Pester) suite under scripts/ and exit non-zero if the run is incomplete or fails.
.DESCRIPTION
  The PowerShell-side equivalent of `npm test` in app/. Orphaned-test rot has bitten this repo twice
  (a suite existed but nothing ran it, so a regression shipped green); this is the single gate that
  runs them all. It discovers all *.Tests.ps1 under scripts/ (this file's directory, recursively),
  times each suite, prints a summary, and sets a non-zero exit code on ANY failure so CI / a
  pre-commit check can rely on it.
.PARAMETER PesterModulePath
  Optional path to the provisioned Pester 3.4.0 manifest. Locally, import Pester 3.4.0 by name.
.PARAMETER ThrottleLimit
  How many suites run at once. 1 runs them one after another in this process. More runs each suite
  in its own Windows PowerShell process, up to this many at a time, and adds up their counts the
  same way. The default is 1, except on GitHub Actions, where it is 4 (issue #509: run one after
  another, the suites took longer than the PowerShell job's 30 minutes on its slower runners). The
  CI default lives here, not in .github/workflows/ci.yml, because the agent account's token can't
  change workflow files. Inside a suite's own process the default is always 1, so a suite that
  starts this runner again (run-pester.Tests.ps1) gets the in-process run it expects.
.PARAMETER Suite
  Internal: set only by a run with -ThrottleLimit above 1, on each process it starts. Runs just this
  suite and writes its counts to -ResultPath, which the starting run reads and adds up.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-pester.ps1
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-pester.ps1 -ThrottleLimit 4
.EXAMPLE
  pwsh -File scripts/run-pester.ps1            # exit code 0 = all green, non-zero = failures
#>
param(
    [ValidateNotNullOrEmpty()][string]$PesterModulePath = 'Pester',
    [ValidateRange(1, 32)][int]$ThrottleLimit =
        $(if ($env:GITHUB_ACTIONS -eq 'true' -and $env:MAKO_RUN_PESTER_SUITE_PROCESS -ne '1') { 4 } else { 1 }),
    [string]$Suite,
    [string]$ResultPath
)
$ErrorActionPreference = 'Stop'

$pesterVersion = '3.4.0'
try {
    Import-Module -Name $PesterModulePath -RequiredVersion $pesterVersion -ErrorAction Stop
} catch {
    throw "Pester $pesterVersion is required. Install it locally with Install-Module Pester -RequiredVersion $pesterVersion -Scope CurrentUser. $($_.Exception.Message)"
}

# One suite's counts, the same way for a run in this process and for one in its own process.
function Invoke-RunPesterSuite {
    param([string]$Path)
    $result = Invoke-Pester -Path $Path -PassThru
    [pscustomobject]@{
        Passed       = [int]$result.PassedCount
        Failed       = [int]$result.FailedCount
        Skipped      = [int]$result.SkippedCount
        Pending      = [int]$result.PendingCount
        # Pester 3.4's PassThru object omits InconclusiveCount, but retains the individual results.
        Inconclusive = @($result.TestResult | Where-Object { $_.Result -eq 'Inconclusive' }).Count
        Total        = [int]$result.TotalCount
    }
}

$countNames = @('Passed', 'Failed', 'Skipped', 'Pending', 'Inconclusive', 'Total')

if ($Suite) {
    # A process started by a parallel run: run the one suite and hand its counts back in a file.
    if (-not $ResultPath) { throw 'run-pester: -Suite needs -ResultPath.' }
    $counts = Invoke-RunPesterSuite -Path $Suite
    [System.IO.File]::WriteAllText($ResultPath, ($counts | ConvertTo-Json -Compress))
    exit 0
}

$root = $PSScriptRoot
$suites = @(Get-ChildItem -Path $root -Recurse -Filter '*.Tests.ps1' | Sort-Object FullName)
if ($suites.Count -eq 0) { Write-Error "No *.Tests.ps1 suites found under $root"; exit 2 }

Write-Host "run-pester: discovered $($suites.Count) suite(s) under $root" -ForegroundColor Cyan

$totals = @{}
foreach ($name in $countNames) { $totals[$name] = 0 }
function Add-RunPesterCounts {
    param($Counts)
    foreach ($name in $countNames) { $totals[$name] += [int]$Counts.$name }
}

# Suites whose process ended without handing back its counts: each fails the run, by name.
$broken = New-Object 'System.Collections.Generic.List[string]'

if ($ThrottleLimit -eq 1) {
    foreach ($suiteFile in $suites) {
        $relativePath = $suiteFile.FullName.Substring($root.Length + 1)
        Write-Host "run-pester: starting $relativePath" -ForegroundColor Cyan
        $timer = [System.Diagnostics.Stopwatch]::StartNew()
        try {
            Add-RunPesterCounts (Invoke-RunPesterSuite -Path $suiteFile.FullName)
        } finally {
            Write-Host ('run-pester: {0} took {1:F2} s' -f $relativePath, $timer.Elapsed.TotalSeconds)
        }
    }
}
else {
    Write-Host ("run-pester: running up to {0} suites at once, each in its own process ({1} processors)" -f `
        $ThrottleLimit, [Environment]::ProcessorCount) -ForegroundColor Cyan
    $shell = (Get-Process -Id $PID).Path
    $work = Join-Path ([System.IO.Path]::GetTempPath()) ('mako-run-pester-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
    $queue = New-Object 'System.Collections.Generic.Queue[object]'
    foreach ($suiteFile in $suites) { $queue.Enqueue($suiteFile) }
    $running = New-Object 'System.Collections.Generic.List[object]'
    $runTimer = [System.Diagnostics.Stopwatch]::StartNew()
    $nextNote = 60
    $index = 0
    # Each suite's process inherits this, so a runner started inside a suite defaults to 1 (above).
    # Put back at the end (finally, below), for a shell that ran this script in-process.
    $savedSuiteMarker = $env:MAKO_RUN_PESTER_SUITE_PROCESS
    $env:MAKO_RUN_PESTER_SUITE_PROCESS = '1'
    try {
        while ($queue.Count -gt 0 -or $running.Count -gt 0) {
            while ($queue.Count -gt 0 -and $running.Count -lt $ThrottleLimit) {
                $suiteFile = $queue.Dequeue()
                $index++
                $relativePath = $suiteFile.FullName.Substring($root.Length + 1)
                $base = Join-Path $work ('{0:D3}' -f $index)
                Write-Host "run-pester: starting $relativePath" -ForegroundColor Cyan
                # Windows paths can't hold a double quote, so quoting each one is enough here.
                $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                    '-File', "`"$PSCommandPath`"", '-PesterModulePath', "`"$PesterModulePath`"",
                    '-Suite', "`"$($suiteFile.FullName)`"", '-ResultPath', "`"$base.json`"")
                $process = Start-Process -FilePath $shell -ArgumentList $arguments -NoNewWindow -PassThru `
                    -RedirectStandardOutput "$base.out" -RedirectStandardError "$base.err"
                # Windows PowerShell gives no ExitCode later unless the handle was taken at the start.
                $null = $process.Handle
                $running.Add([pscustomobject]@{
                    Process = $process; Path = $relativePath; Base = $base
                    Timer = [System.Diagnostics.Stopwatch]::StartNew()
                })
            }

            $finished = @($running | Where-Object { $_.Process.HasExited })
            if ($finished.Count -eq 0) {
                # Name what is still running now and then, so a suite that hangs is named in the log.
                if ($runTimer.Elapsed.TotalSeconds -ge $nextNote) {
                    Write-Host ('run-pester: still running after {0:F0} s: {1}' -f $runTimer.Elapsed.TotalSeconds,
                        (($running | ForEach-Object { $_.Path }) -join ', '))
                    $nextNote += 60
                }
                Start-Sleep -Milliseconds 200
                continue
            }

            foreach ($job in $finished) {
                [void]$running.Remove($job)
                $job.Process.WaitForExit()
                $exitCode = $job.Process.ExitCode
                # Each suite's output is printed whole once it ends, so parallel suites never interleave.
                Write-Host "run-pester: output of $($job.Path)" -ForegroundColor Cyan
                foreach ($stream in @("$($job.Base).out", "$($job.Base).err")) {
                    if (Test-Path -LiteralPath $stream) {
                        $text = Get-Content -LiteralPath $stream -Raw
                        if ($text) { Write-Host $text.TrimEnd() }
                    }
                }
                $counts = $null
                $problem = $null
                if ($exitCode -ne 0) {
                    $problem = "its process exited with code $exitCode"
                }
                elseif (-not (Test-Path -LiteralPath "$($job.Base).json")) {
                    $problem = 'its process wrote no counts'
                }
                else {
                    try { $counts = Get-Content -LiteralPath "$($job.Base).json" -Raw | ConvertFrom-Json }
                    catch { $problem = "its counts could not be read: $($_.Exception.Message)" }
                    if (-not $problem) {
                        foreach ($name in $countNames) {
                            if (-not ($counts.$name -is [int] -and $counts.$name -ge 0)) {
                                $problem = "its counts have no whole number for $name"
                                break
                            }
                        }
                    }
                }
                if ($problem) {
                    Write-Host "run-pester: $($job.Path) ended without a result: $problem" -ForegroundColor Red
                    $broken.Add($job.Path)
                }
                else {
                    Add-RunPesterCounts $counts
                }
                Write-Host ('run-pester: {0} took {1:F2} s' -f $job.Path, $job.Timer.Elapsed.TotalSeconds)
            }
        }
    }
    finally {
        $env:MAKO_RUN_PESTER_SUITE_PROCESS = $savedSuiteMarker
        if ($running.Count -eq 0) {
            # Only scratch files are left; a failure to delete them doesn't fail the run, but is shown.
            try { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction Stop }
            catch { Write-Host "run-pester: could not delete $work ($($_.Exception.Message))" -ForegroundColor Yellow }
        }
        else {
            Write-Host ("run-pester: stopped with {0} still running; their output is in {1}" -f `
                (($running | ForEach-Object { $_.Path }) -join ', '), $work) -ForegroundColor Red
        }
    }
}

$passed = $totals.Passed; $failed = $totals.Failed; $skipped = $totals.Skipped
$pending = $totals.Pending; $inconclusive = $totals.Inconclusive; $total = $totals.Total
$executed = $passed + $failed + $inconclusive
$runFailed = $executed -eq 0 -or $failed -gt 0 -or $skipped -gt 0 -or $pending -gt 0 -or $inconclusive -gt 0 -or
    $broken.Count -gt 0

Write-Host ""
Write-Host ("run-pester: {0} passed, {1} failed, {2} skipped, {3} pending, {4} inconclusive (of {5})" -f `
    $passed, $failed, $skipped, $pending, $inconclusive, $total) `
    -ForegroundColor $(if ($runFailed) { 'Red' } else { 'Green' })

if ($broken.Count -gt 0) {
    Write-Host ("run-pester: {0} suite(s) ended without a result: {1}" -f $broken.Count, ($broken -join ', ')) `
        -ForegroundColor Red
}
if ($executed -eq 0) { Write-Host 'run-pester: no test cases ran' -ForegroundColor Red }
if ($runFailed) { exit 1 }
exit 0
