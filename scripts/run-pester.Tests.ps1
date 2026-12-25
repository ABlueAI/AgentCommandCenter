#Requires -Version 5.1

function Invoke-PesterRunnerFixture {
    param([string]$Suite)

    $fixture = Join-Path ([IO.Path]::GetTempPath()) ('mako-pester-runner-' + [guid]::NewGuid())
    New-Item -Path $fixture -ItemType Directory -ErrorAction Stop | Out-Null
    try {
        $runner = Join-Path $fixture 'run-pester.ps1'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'run-pester.ps1') -Destination $runner -ErrorAction Stop
        Set-Content -LiteralPath (Join-Path $fixture 'fixture.Tests.ps1') -Value $Suite -Encoding UTF8 -ErrorAction Stop

        # Windows PowerShell can surface redirected native stderr as a non-terminating error.
        $ErrorActionPreference = 'Continue'
        $shell = (Get-Process -Id $PID).Path
        # Since #372 the runner imports Pester by -PesterModulePath; hand it the copy running these
        # tests (in CI, the SHA-256-checked one) rather than any Pester 3.4.0 found by name.
        $pester = Join-Path (Get-Module Pester | Select-Object -First 1).ModuleBase 'Pester.psd1'
        $output = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $runner -PesterModulePath $pester 2>&1
        $exitCode = $LASTEXITCODE
        [pscustomobject]@{ ExitCode = $exitCode; Output = ($output | Out-String) }
    }
    finally {
        Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop
    }
}

Describe 'run-pester.ps1 CI summary and exit status' {
    It 'reports every category, including pending and inconclusive on Pester 3.4' {
        $run = Invoke-PesterRunnerFixture @'
Describe 'fixture' {
    It 'passes' { $true | Should Be $true }
    It 'fails' { $true | Should Be $false }
    It 'skips' -Skip { throw 'must not run' }
    It 'is pending' -Pending { throw 'must not run' }
    It 'is inconclusive' { Set-TestInconclusive -Message 'fixture unavailable' }
}
'@
        $run.ExitCode | Should Be 1
        $run.Output | Should Match 'run-pester: 1 passed, 1 failed, 1 skipped, 1 pending, 1 inconclusive \(of 5\)'
    }

    It 'fails when suite discovery finds a file but Pester runs zero cases' {
        $run = Invoke-PesterRunnerFixture '# no test cases'
        $run.ExitCode | Should Be 1
        $run.Output | Should Match 'run-pester: no test cases ran'
    }

    It 'fails with a passing case and a <Kind> case' -TestCases @(
        @{ Kind = 'skipped'; Code = "It 'skips' -Skip { throw 'must not run' }" }
        @{ Kind = 'pending'; Code = "It 'is pending' -Pending { throw 'must not run' }" }
        @{ Kind = 'inconclusive'; Code = "It 'is inconclusive' { Set-TestInconclusive -Message 'fixture unavailable' }" }
    ) {
        param($Kind, $Code)
        $run = Invoke-PesterRunnerFixture "Describe 'fixture' { It 'passes' { 1 | Should Be 1 }; $Code }"
        $run.ExitCode | Should Be 1
        $run.Output | Should Match "1 $Kind"
    }

    It 'exits zero when all cases pass' {
        $run = Invoke-PesterRunnerFixture "Describe 'fixture' { It 'passes' { 1 | Should Be 1 } }"
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'run-pester: 1 passed'
    }
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$runner = Join-Path $here 'run-pester.ps1'
# Each staged runner imports the Pester copy that is running these tests (in CI, the SHA-256-checked
# one), by its manifest, rather than loading another Pester 3.4.0 by name while this one runs.
$loadedPester = Join-Path (Get-Module Pester | Select-Object -First 1).ModuleBase 'Pester.psd1'

Describe 'run-pester entry point' {
    It 'propagates a failing suite result as exit 1' {
        # Stage just the runner and a disposable fixture. Shadow the nested suite invocation
        # so this test never starts the full Pester gate from inside itself.
        $copy = Join-Path $TestDrive 'run-pester.ps1'
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        $nested = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'nested') -ErrorAction Stop
        Set-Content -LiteralPath (Join-Path $nested.FullName 'fixture.Tests.ps1') -Value '# fixture' -ErrorAction Stop
        $invocations = New-Object 'System.Collections.Generic.List[string]'
        $previousExitCode = $global:LASTEXITCODE
        function Invoke-Pester {
            param([string]$Path, [switch]$PassThru)
            $invocations.Add("$Path|$PassThru")
            [pscustomobject]@{ PassedCount = 0; FailedCount = 1; SkippedCount = 0; TotalCount = 1 }
        }

        try {
            $output = & $copy -PesterModulePath $loadedPester 6>&1
            $LASTEXITCODE | Should Be 1
            # One Invoke-Pester call per discovered suite (PR #372), so the path is the suite's own file.
            ($invocations -join ', ') | Should Be "$(Join-Path $nested.FullName 'fixture.Tests.ps1')|True"
            ($output -join "`n") | Should Match 'discovered 1 suite'
            ($output -join "`n") | Should Match '1 failed'
        }
        finally {
            $global:LASTEXITCODE = $previousExitCode
        }
    }

    It 'refuses with a visible error when it finds no suites' {
        # A runner whose folder holds no *.Tests.ps1 must not report a green run of zero suites.
        $empty = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'empty') -ErrorAction Stop
        $copy = Join-Path $empty.FullName 'run-pester.ps1'
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        $invocations = New-Object 'System.Collections.Generic.List[string]'
        $previousExitCode = $global:LASTEXITCODE
        function Invoke-Pester {
            param([string]$Path, [switch]$PassThru)
            $invocations.Add("$Path|$PassThru")
            [pscustomobject]@{ PassedCount = 0; FailedCount = 0; SkippedCount = 0; TotalCount = 0 }
        }

        try {
            { & $copy -PesterModulePath $loadedPester 6>&1 | Out-Null } | Should Throw 'No *.Tests.ps1 suites found'
            $invocations.Count | Should Be 0
        }
        finally {
            $global:LASTEXITCODE = $previousExitCode
        }
    }

    It 'exits 0 when every suite passes' {
        $passing = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'passing') -ErrorAction Stop
        $copy = Join-Path $passing.FullName 'run-pester.ps1'
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        Set-Content -LiteralPath (Join-Path $passing.FullName 'fixture.Tests.ps1') -Value '# fixture' -ErrorAction Stop
        $invocations = New-Object 'System.Collections.Generic.List[string]'
        $previousExitCode = $global:LASTEXITCODE
        function Invoke-Pester {
            param([string]$Path, [switch]$PassThru)
            $invocations.Add("$Path|$PassThru")
            [pscustomobject]@{ PassedCount = 3; FailedCount = 0; SkippedCount = 0; TotalCount = 3 }
        }

        try {
            $output = & $copy -PesterModulePath $loadedPester 6>&1
            $LASTEXITCODE | Should Be 0
            ($invocations -join ', ') | Should Be "$(Join-Path $passing.FullName 'fixture.Tests.ps1')|True"
            ($output -join "`n") | Should Match '3 passed, 0 failed'
        }
        finally {
            $global:LASTEXITCODE = $previousExitCode
        }
    }

    It 'adds up every suite, so a failure in an earlier suite still fails the run' {
        # Two suites: the first (alphabetically) fails one test, the second passes two. Only the summed
        # counts give "2 passed, 1 failed" and exit 1; counting the last suite alone would exit 0.
        $multi = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'multi') -ErrorAction Stop
        $copy = Join-Path $multi.FullName 'run-pester.ps1'
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        $first = Join-Path $multi.FullName 'a-first.Tests.ps1'
        $second = Join-Path $multi.FullName 'b-second.Tests.ps1'
        Set-Content -LiteralPath $first -Value '# fixture' -ErrorAction Stop
        Set-Content -LiteralPath $second -Value '# fixture' -ErrorAction Stop
        $invocations = New-Object 'System.Collections.Generic.List[string]'
        $previousExitCode = $global:LASTEXITCODE
        function Invoke-Pester {
            param([string]$Path, [switch]$PassThru)
            $invocations.Add("$Path|$PassThru")
            if ($Path -like '*a-first.Tests.ps1') {
                [pscustomobject]@{ PassedCount = 0; FailedCount = 1; SkippedCount = 0; TotalCount = 1 }
            } else {
                [pscustomobject]@{ PassedCount = 2; FailedCount = 0; SkippedCount = 0; TotalCount = 2 }
            }
        }

        try {
            $output = & $copy -PesterModulePath $loadedPester 6>&1
            $LASTEXITCODE | Should Be 1
            ($invocations -join ', ') | Should Be "$first|True, $second|True"
            ($output -join "`n") | Should Match 'discovered 2 suite'
            ($output -join "`n") | Should Match '2 passed, 1 failed, 0 skipped, 0 pending, 0 inconclusive \(of 3\)'
            ($output -join "`n") | Should Match 'a-first\.Tests\.ps1 took [0-9.]+ s'
            ($output -join "`n") | Should Match 'b-second\.Tests\.ps1 took [0-9.]+ s'
        }
        finally {
            $global:LASTEXITCODE = $previousExitCode
        }
    }

    It 'refuses visibly when the given Pester manifest cannot be imported' {
        # A missing or wrong -PesterModulePath must stop the gate, never fall back to another Pester.
        $badDir = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'bad-pester') -ErrorAction Stop
        $copy = Join-Path $badDir.FullName 'run-pester.ps1'
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        Set-Content -LiteralPath (Join-Path $badDir.FullName 'fixture.Tests.ps1') -Value '# fixture' -ErrorAction Stop
        $missing = Join-Path $TestDrive 'no-such-pester\Pester.psd1'
        $invocations = New-Object 'System.Collections.Generic.List[string]'
        $previousExitCode = $global:LASTEXITCODE
        function Invoke-Pester {
            param([string]$Path, [switch]$PassThru)
            $invocations.Add("$Path|$PassThru")
            [pscustomobject]@{ PassedCount = 1; FailedCount = 0; SkippedCount = 0; TotalCount = 1 }
        }

        try {
            { & $copy -PesterModulePath $missing 6>&1 | Out-Null } | Should Throw 'Pester 3.4.0 is required'
            $invocations.Count | Should Be 0
        }
        finally {
            $global:LASTEXITCODE = $previousExitCode
        }
    }
}

# Parallel mode (issue #509): -ThrottleLimit above 1 runs each suite in its own process. These run the
# real runner on real fixture suites, so the counts cross a real process boundary.
function Invoke-ParallelRunnerFixture {
    param([hashtable]$Suites, [int]$ThrottleLimit, [int]$NoteSeconds = 60)

    # A space in the folder name, so every path the runner hands its suite processes needs its quotes.
    $fixture = Join-Path ([IO.Path]::GetTempPath()) ('mako pester parallel-' + [guid]::NewGuid())
    New-Item -Path $fixture -ItemType Directory -ErrorAction Stop | Out-Null
    try {
        $runner = Join-Path $fixture 'run-pester.ps1'
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'run-pester.ps1') -Destination $runner -ErrorAction Stop
        foreach ($name in $Suites.Keys) {
            Set-Content -LiteralPath (Join-Path $fixture $name) -Value $Suites[$name] -Encoding UTF8 -ErrorAction Stop
        }
        $ErrorActionPreference = 'Continue'
        $shell = (Get-Process -Id $PID).Path
        $pester = Join-Path (Get-Module Pester | Select-Object -First 1).ModuleBase 'Pester.psd1'
        $output = & $shell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $runner `
            -PesterModulePath $pester -ThrottleLimit $ThrottleLimit -NoteSeconds $NoteSeconds 2>&1
        $exitCode = $LASTEXITCODE
        [pscustomobject]@{ ExitCode = $exitCode; Output = ($output | Out-String) }
    }
    finally {
        Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction Stop
    }
}

Describe 'run-pester.ps1 -ThrottleLimit (suites in parallel processes)' {
    It 'adds up every category across suites, so one failing suite fails the run' {
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -Suites @{
            'a-first.Tests.ps1'  = "Describe 'first' { It 'passes' { 1 | Should Be 1 }; It 'fails' { 1 | Should Be 2 } }"
            'b-second.Tests.ps1' = @'
Describe 'second' {
    It 'passes' { 1 | Should Be 1 }
    It 'skips' -Skip { throw 'must not run' }
    It 'is pending' -Pending { throw 'must not run' }
    It 'is inconclusive' { Set-TestInconclusive -Message 'fixture unavailable' }
}
'@
        }
        $run.ExitCode | Should Be 1
        $run.Output | Should Match 'running up to 2 suites at once'
        $run.Output | Should Match 'run-pester: 2 passed, 1 failed, 1 skipped, 1 pending, 1 inconclusive \(of 6\)'
        $run.Output | Should Match 'a-first\.Tests\.ps1 took [0-9.]+ s'
        $run.Output | Should Match 'b-second\.Tests\.ps1 took [0-9.]+ s'
        # Each suite's own Pester output reaches the log.
        $run.Output | Should Match 'output of a-first\.Tests\.ps1'
        $run.Output | Should Match '\[-\] fails'
    }

    It 'exits zero when every suite passes' {
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 3 -Suites @{
            'a.Tests.ps1' = "Describe 'a' { It 'passes' { 1 | Should Be 1 } }"
            'b.Tests.ps1' = "Describe 'b' { It 'passes' { 1 | Should Be 1 } }"
            'c.Tests.ps1' = "Describe 'c' { It 'passes' { 1 | Should Be 1 }; It 'passes again' { 2 | Should Be 2 } }"
        }
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'run-pester: 4 passed, 0 failed, 0 skipped, 0 pending, 0 inconclusive \(of 4\)'
        $run.Output | Should Not Match 'ended without a result'
    }

    It 'fails the run, naming the suite, when a suite''s process ends without its counts' {
        # [Environment]::Exit ends the suite's whole process mid-run, as a crash would.
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -Suites @{
            'crash.Tests.ps1' = "Describe 'crash' { It 'ends the process' { [Environment]::Exit(3) } }"
            'fine.Tests.ps1'  = "Describe 'fine' { It 'passes' { 1 | Should Be 1 } }"
        }
        $run.ExitCode | Should Be 1
        $run.Output | Should Match 'crash\.Tests\.ps1 ended without a result: its process exited with code 3'
        $run.Output | Should Match 'run-pester: 1 suite\(s\) ended without a result: crash\.Tests\.ps1'
        $run.Output | Should Match 'run-pester: 1 passed, 0 failed'
    }

    It 'fails the run when a suite''s process exits cleanly without its counts, though the rest pass' {
        # The passing suite keeps the run's "no test cases ran" floor out of it: only the missing counts fail it.
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -Suites @{
            'crash.Tests.ps1' = "Describe 'crash' { It 'ends the process' { [Environment]::Exit(0) } }"
            'fine.Tests.ps1'  = "Describe 'fine' { It 'passes' { 1 | Should Be 1 } }"
        }
        $run.ExitCode | Should Be 1
        $run.Output | Should Match 'crash\.Tests\.ps1 ended without a result: its process wrote no counts'
        $run.Output | Should Match 'run-pester: 1 passed, 0 failed'
    }

    It 'fails the run when a suite''s counts are <Kind>' -TestCases @(
        @{ Kind = 'not JSON'; Counts = '{'; Message = 'its counts could not be read' }
        @{ Kind = 'missing a number'; Counts = '{"Passed":1}'; Message = 'its counts have no whole number for Failed' }
        @{ Kind = 'not whole numbers'; Counts = '{"Passed":1,"Failed":0.5,"Skipped":0,"Pending":0,"Inconclusive":0,"Total":1}'; Message = 'its counts have no whole number for Failed' }
    ) {
        param($Kind, $Counts, $Message)
        # The suite writes its own counts file (the path its process was given) and ends cleanly, so the
        # runner's own write never happens and the runner reads exactly these counts.
        $suite = @'
Describe 'bad' {
    It 'writes its counts and ends' {
        $argv = [Environment]::GetCommandLineArgs()
        [IO.File]::WriteAllText($argv[[Array]::IndexOf($argv, '-ResultPath') + 1], 'COUNTS')
        [Environment]::Exit(0)
    }
}
'@
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -Suites @{
            'bad.Tests.ps1'  = $suite.Replace('COUNTS', $Counts)
            'fine.Tests.ps1' = "Describe 'fine' { It 'passes' { 1 | Should Be 1 } }"
        }
        $run.ExitCode | Should Be 1
        $run.Output | Should Match ('bad\.Tests\.ps1 ended without a result: ' + [regex]::Escape($Message))
        $run.Output | Should Match 'run-pester: 1 passed, 0 failed'
    }

    It 'runs a suite that asks to run alone with nothing beside it, then the rest together' {
        # Each suite records when it ran. The marker line is built here, so this file never asks for itself.
        $sync = Join-Path ([IO.Path]::GetTempPath()) ('mako-pester-alone-' + [guid]::NewGuid())
        New-Item -Path $sync -ItemType Directory -ErrorAction Stop | Out-Null
        $saved = $env:MAKO_RUN_PESTER_SYNC
        $env:MAKO_RUN_PESTER_SYNC = $sync
        # The pooled pair wait (up to 60 s) for each other's start mark, so they overlap however slowly
        # each process starts; the alone suite only sleeps.
        $timed = @'
Describe 'NAME' {
    It 'records when it ran' {
        $start = [datetime]::UtcNow.Ticks
        New-Item -ItemType File -Path (Join-Path $env:MAKO_RUN_PESTER_SYNC 'NAME.started') | Out-Null
        $other = Join-Path $env:MAKO_RUN_PESTER_SYNC 'OTHER.started'
        $deadline = [datetime]::UtcNow.AddSeconds(60)
        while ('OTHER' -ne 'none' -and -not (Test-Path -LiteralPath $other) -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
        Start-Sleep -Seconds 1
        Set-Content -LiteralPath (Join-Path $env:MAKO_RUN_PESTER_SYNC 'NAME') -Value "$start $([datetime]::UtcNow.Ticks)"
    }
}
'@
        $marker = '# run-pester: ' + 'run alone'
        try {
            $run = Invoke-ParallelRunnerFixture -ThrottleLimit 3 -Suites @{
                'b-pooled.Tests.ps1' = $timed.Replace('NAME', 'b').Replace('OTHER', 'c')
                'c-pooled.Tests.ps1' = $timed.Replace('NAME', 'c').Replace('OTHER', 'b')
                'z-alone.Tests.ps1'  = $marker + "`r`n" + $timed.Replace('NAME', 'z').Replace('OTHER', 'none')
            }
            $times = @{}
            foreach ($name in 'b', 'c', 'z') {
                $pair = (Get-Content -LiteralPath (Join-Path $sync $name) -Raw).Trim() -split ' '
                $times[$name] = @{ Start = [long]$pair[0]; End = [long]$pair[1] }
            }
        }
        finally {
            $env:MAKO_RUN_PESTER_SYNC = $saved
            Remove-Item -LiteralPath $sync -Recurse -Force -ErrorAction Stop
        }
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'starting z-alone\.Tests\.ps1, alone'
        # Sorted last by name, it still runs first, and ends before either other suite starts.
        ($times.z.End -lt $times.b.Start -and $times.z.End -lt $times.c.Start) | Should Be $true
        # The other two still run side by side.
        ($times.b.Start -lt $times.c.End -and $times.c.Start -lt $times.b.End) | Should Be $true
    }

    It 'keeps the account-guard suite, whose Node checks are timed, running alone' {
        $guard = Get-Content -LiteralPath (Join-Path $here 'account-guard-node.Tests.ps1') -Raw
        $guard | Should Match ('(?m)^\s*#\s*run-pester:\s*' + 'run alone\b')
    }

    It 'keeps the Video Scout process suite, whose probe start-ups are timed, running alone (issue #911)' {
        $probe = Get-Content -LiteralPath (Join-Path (Join-Path $here 'lib') 'invoke-video-scout-process.Tests.ps1') -Raw
        $probe | Should Match ('(?m)^\s*#\s*run-pester:\s*' + 'run alone\b')
    }

    It 'names a suite still running, with the last lines it printed' {
        $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -NoteSeconds 1 -Suites @{
            'slow.Tests.ps1' = "Describe 'slow' { It 'prints, then waits' { Write-Host 'marker-before-the-wait'; Start-Sleep -Seconds 4; 1 | Should Be 1 } }"
        }
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'still running after [0-9]+ s: slow\.Tests\.ps1'
        $run.Output | Should Match 'last lines of slow\.Tests\.ps1:'
        $run.Output | Should Match '    \| marker-before-the-wait'
    }

    It 'really runs suites at the same time' {
        # Each suite marks that it started, then waits for the other's mark. Run one after another,
        # the first would wait out its 60 seconds and fail; run together, both see each other at once.
        $sync = Join-Path ([IO.Path]::GetTempPath()) ('mako-pester-sync-' + [guid]::NewGuid())
        New-Item -Path $sync -ItemType Directory -ErrorAction Stop | Out-Null
        $saved = $env:MAKO_RUN_PESTER_SYNC
        $env:MAKO_RUN_PESTER_SYNC = $sync
        $suite = @'
Describe '{0}' {{
    It 'sees the other suite running' {{
        New-Item -ItemType File -Path (Join-Path $env:MAKO_RUN_PESTER_SYNC '{0}') | Out-Null
        $other = Join-Path $env:MAKO_RUN_PESTER_SYNC '{1}'
        $deadline = [datetime]::UtcNow.AddSeconds(60)
        while (-not (Test-Path -LiteralPath $other) -and [datetime]::UtcNow -lt $deadline) {{ Start-Sleep -Milliseconds 100 }}
        (Test-Path -LiteralPath $other) | Should Be $true
    }}
}}
'@
        try {
            $run = Invoke-ParallelRunnerFixture -ThrottleLimit 2 -Suites @{
                'left.Tests.ps1'  = ($suite -f 'left', 'right')
                'right.Tests.ps1' = ($suite -f 'right', 'left')
            }
        }
        finally {
            $env:MAKO_RUN_PESTER_SYNC = $saved
            Remove-Item -LiteralPath $sync -Recurse -Force -ErrorAction Stop
        }
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'run-pester: 2 passed, 0 failed'
    }
}

Describe 'run-pester.ps1 default -ThrottleLimit' {
    # On GitHub Actions the gate defaults to four suites at a time (issue #509); inside a suite's own
    # process, and everywhere else, it defaults to one at a time in-process.
    function Invoke-DefaultRunnerFixture {
        param([string]$GitHubActions, [string]$SuiteMarker)
        $saved = @{ GITHUB_ACTIONS = $env:GITHUB_ACTIONS; MAKO_RUN_PESTER_SUITE_PROCESS = $env:MAKO_RUN_PESTER_SUITE_PROCESS }
        try {
            $env:GITHUB_ACTIONS = $GitHubActions
            $env:MAKO_RUN_PESTER_SUITE_PROCESS = $SuiteMarker
            Invoke-PesterRunnerFixture "Describe 'fixture' { It 'passes' { 1 | Should Be 1 } }"
        }
        finally {
            $env:GITHUB_ACTIONS = $saved.GITHUB_ACTIONS
            $env:MAKO_RUN_PESTER_SUITE_PROCESS = $saved.MAKO_RUN_PESTER_SUITE_PROCESS
        }
    }

    It 'runs four at a time on GitHub Actions' {
        $run = Invoke-DefaultRunnerFixture -GitHubActions 'true' -SuiteMarker ''
        $run.ExitCode | Should Be 0
        $run.Output | Should Match 'running up to 4 suites at once'
        $run.Output | Should Match 'run-pester: 1 passed, 0 failed'
    }

    It 'runs in-process inside a suite''s own process, even on GitHub Actions' {
        $run = Invoke-DefaultRunnerFixture -GitHubActions 'true' -SuiteMarker '1'
        $run.ExitCode | Should Be 0
        $run.Output | Should Not Match 'suites at once'
        $run.Output | Should Match 'run-pester: 1 passed, 0 failed'
    }

    It 'runs in-process off GitHub Actions' {
        $run = Invoke-DefaultRunnerFixture -GitHubActions '' -SuiteMarker ''
        $run.ExitCode | Should Be 0
        $run.Output | Should Not Match 'suites at once'
    }

    It 'leaves the suite marker as it found it after a parallel run in-process' {
        $copy = Join-Path $TestDrive 'marker\run-pester.ps1'
        New-Item -ItemType Directory -Path (Split-Path $copy) -ErrorAction Stop | Out-Null
        Copy-Item -LiteralPath $runner -Destination $copy -ErrorAction Stop
        Set-Content -LiteralPath (Join-Path (Split-Path $copy) 'fixture.Tests.ps1') `
            -Value "Describe 'fixture' { It 'passes' { 1 | Should Be 1 } }" -ErrorAction Stop
        $saved = $env:MAKO_RUN_PESTER_SUITE_PROCESS
        $previousExitCode = $global:LASTEXITCODE
        try {
            $env:MAKO_RUN_PESTER_SUITE_PROCESS = 'before'
            & $copy -PesterModulePath $loadedPester -ThrottleLimit 2 6>&1 | Out-Null
            $LASTEXITCODE | Should Be 0
            $env:MAKO_RUN_PESTER_SUITE_PROCESS | Should BeExactly 'before'
        }
        finally {
            $env:MAKO_RUN_PESTER_SUITE_PROCESS = $saved
            $global:LASTEXITCODE = $previousExitCode
        }
    }
}
