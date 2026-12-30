<#
.SYNOPSIS
  Pester tests for the Video Scout child-process boundary (invoke-video-scout-process.ps1) and the
  REAL metadata probe job (invoke-duration-probe.ps1), with no job-cmdlet shadows.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\lib\invoke-video-scout-process.Tests.ps1
  The launch refusals are pure checks (no process starts). The probe tests run the real Start-Job,
  Wait-Job and Receive-Job against a native yt-dlp stub (test-fixtures\video-scout-native-stub.ps1),
  so the job's library loading, the native launch, the closed stdin, the nonzero-exit refusal and
  the deadline are all exercised. No network and no real yt-dlp.
#>
# The probe tests below time real job and process start-ups against fixed limits (60 s for the
# closed-stdin case, 25 s for the deadline case). Beside three other suites that start processes of
# their own, each start-up took 35 to 43 s on CI's Windows runner and failed those limits on PRs that
# don't touch Video Scout (issue #911), so when run-pester.ps1 runs suites in parallel this one must
# have the processor to itself, as the account-guard suite does (issue #509).
# run-pester: run alone
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'invoke-duration-probe.ps1')
. (Join-Path (Split-Path -Parent $here) 'test-fixtures\video-scout-native-stub.ps1')

Describe 'Invoke-VideoScoutProcess: launch refusals (no process starts)' {
    $root = Join-Path ([IO.Path]::GetTempPath()) ('vs-proc-' + [Guid]::NewGuid().ToString('N'))
    $refusals = @(
        @{ Name = 'a shell shim (.cmd)'; Exe = (Join-Path $root 'gemini.cmd') },
        @{ Name = 'a PowerShell script (.ps1)'; Exe = (Join-Path $root 'gemini.ps1') },
        @{ Name = 'a relative .exe'; Exe = 'foo.exe' },
        @{ Name = 'a bare command name'; Exe = 'gemini' }
    )
    foreach ($case in $refusals) {
        It "refuses $($case.Name)" {
            $code = 0
            $failure = $null
            try {
                Invoke-VideoScoutProcess -Executable $case.Exe -Arguments @('--version') -WorkingDirectory $root `
                    -Environment @{} -ExitCode ([ref]$code)
            }
            catch { $failure = $_.Exception.Message }
            $failure | Should Match 'native executable'
        }
    }
}

Describe 'Get-GeminiRetryNotice: what the pane is told when Google makes the Gemini CLI try again' {
    # The lines are the real CLI's own, from its source (0.49.0 and 0.73.0, read 2026-12-30).
    $cases = @(
        @{ Line = 'Attempt 2 failed with status 503. Retrying with backoff... _ApiError: {"error":{}}'; Says = "Google's Gemini service is busy (status 503) on try 2. The Gemini CLI waits and tries again by itself." },
        @{ Line = 'Attempt 1 failed with status 429. Retrying with backoff... x'; Says = 'Google is limiting requests to Gemini (status 429) on try 1. The Gemini CLI waits and tries again by itself.' },
        @{ Line = 'Attempt 3 failed with status 500. Retrying with backoff... x'; Says = "Google's Gemini service answered with an error (status 500) on try 3. The Gemini CLI waits and tries again by itself." },
        @{ Line = 'Attempt 1 failed. Retrying with backoff... Error: fetch failed'; Says = "No answer from Google's Gemini service (if this goes on, check the internet connection) on try 1. The Gemini CLI waits and tries again by itself." },
        @{ Line = 'Attempt 4 failed with 429 error (no Retry-After header). Retrying with backoff... x'; Says = 'Google is limiting requests to Gemini (status 429) on try 4. The Gemini CLI waits and tries again by itself.' },
        @{ Line = 'Attempt 5 failed with 5xx error. Retrying with backoff... x'; Says = "Google's Gemini service answered with an error (status 5xx) on try 5. The Gemini CLI waits and tries again by itself." },
        # The rest of this one ("Suggested retry after 60s.. Retrying after 60000ms...") comes on a line of its own.
        @{ Line = 'Attempt 6 failed: You have exhausted your capacity on this model.'; Says = "Google's Gemini service turned down try 6, often because of a limit on requests." }
    )
    foreach ($case in $cases) {
        It "says it plainly for: $($case.Line.Substring(0, 34))" { Get-GeminiRetryNotice -Line $case.Line | Should BeExactly $case.Says }
    }
    foreach ($line in @('', 'Warning: 256-color support not detected.', 'said: Attempt 1 failed with status 503. Retrying', 'Attempt 10 failed with status 503. Giving up', 'Attempt 10 failed: made up. Max attempts reached', 'Attempt 10 failed. Max attempts reached', 'Suggested retry after 60s.. Retrying after 60000ms...')) {
        It "says nothing for: '$line'" { Get-GeminiRetryNotice -Line $line | Should BeNullOrEmpty }
    }
}

# A real child (node, which the app needs anyway) that is quiet, tries again, answers and fails.
Describe 'Invoke-VideoScoutProcess -GeminiNoticeSeconds: a quiet child is explained in the pane, never in the report' {
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    $script = Join-Path ([IO.Path]::GetTempPath()) ('vs-quiet-' + [Guid]::NewGuid().ToString('N') + '.js')
    [IO.File]::WriteAllText($script, @'
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  process.stderr.write('Attempt 1 failed with status 503. Retrying with backoff... PRIVATE-WORDS\n');
  await wait(2500);
  process.stdout.write('line one\nline two\n');
  process.stderr.write('z'.repeat(300000) + '\nlast words');
  process.exitCode = 3;
})();
'@)
    function Invoke-QuietChild([double]$Notice) {
        $code = 0; $tail = ''
        $all = @(Invoke-VideoScoutProcess -Executable $node -Arguments @($script) -WorkingDirectory ([IO.Path]::GetTempPath()) `
            -Environment (Get-VideoScoutProcessEnvironment ([IO.Path]::GetTempPath())) -ExitCode ([ref]$code) `
            -DiscardStandardError -StandardErrorTail ([ref]$tail) -GeminiNoticeSeconds $Notice 6>&1)
        [PSCustomObject]@{
            Out = @($all | Where-Object { $_ -is [string] }); Code = $code; Tail = $tail
            Notices = @($all | Where-Object { $_ -isnot [string] } | ForEach-Object { [string]$_ })
        }
    }

    It 'says that Google is busy and that it still waits, and keeps output, exit code and stderr as they were' {
        $r = Invoke-QuietChild -Notice 1
        @($r.Notices | Where-Object { $_ -match 'busy \(status 503\) on try 1' }).Count | Should Be 1
        @($r.Notices | Where-Object { $_ -match '^Still waiting for Gemini \(\d+ seconds so far\)\.$' }).Count | Should BeGreaterThan 0
        ($r.Notices -join ' ') | Should Not Match 'PRIVATE-WORDS'
        ($r.Out -join '|') | Should BeExactly 'line one|line two'
        $r.Code | Should Be 3
        $r.Tail | Should Match '^\(stderr cut to its last 4000 characters\) z'
        $r.Tail | Should Match 'last words\s*$'
    }

    It 'says nothing when no notices are asked for' {
        $r = Invoke-QuietChild -Notice 0
        $r.Notices.Count | Should Be 0
        ($r.Out -join '|') | Should BeExactly 'line one|line two'
        $r.Code | Should Be 3
    }

    # A helper of the child keeps stderr open for 20 seconds after the child has ended, silent or writing.
    foreach ($helper in 'silent', 'writing') {
        It "is not held by a $helper helper the child leaves behind, and still shows the stderr that came" {
            [IO.File]::WriteAllText($script, @"
if (process.argv[2]) { setInterval(() => { if (process.argv[2] === 'writing') process.stderr.write('.\n'); }, 20); setTimeout(() => process.exit(), 20000); }
else {
  process.stderr.write('the real reason\n');
  require('child_process').spawn(process.execPath, [__filename, '$helper'], { detached: true, stdio: ['ignore', 'ignore', 'inherit'] }).unref();
  console.log('line one'); process.exitCode = 3;
}
"@)
            $clock = [Diagnostics.Stopwatch]::StartNew()
            $r = Invoke-QuietChild -Notice 30
            $clock.Elapsed.TotalSeconds | Should BeLessThan 15
            ($r.Out -join '|') | Should BeExactly 'line one'
            $r.Code | Should Be 3
            $r.Tail | Should Match '^\(its stderr was still open 2 seconds after exit'
            $r.Tail | Should Match 'the real reason'
        }
    }

    It 'refuses notices without the stderr they are read from, before anything starts' {
        $code = 0
        { Invoke-VideoScoutProcess -Executable $node -Arguments @('--version') -WorkingDirectory ([IO.Path]::GetTempPath()) `
            -Environment @{} -ExitCode ([ref]$code) -GeminiNoticeSeconds 1 } | Should Throw 'needs -DiscardStandardError'
    }

    Remove-Item -LiteralPath $script -Force -ErrorAction SilentlyContinue
}

# Pure: each stub launch costs about 20 seconds on CI's runners, so the bound is tested without one.
# The probe test 'turns yt-dlp''s sign-in error into SignInRequired' below shows a real child's
# stderr reaching the job through -StandardErrorTail.
Describe 'Get-VideoScoutStandardErrorTail: only the last 4,000 characters' {
    It 'keeps the last 4,000 characters of a longer stderr, none of its start' {
        $tail = Get-VideoScoutStandardErrorTail (('A' * 1000) + ('B' * 5000) + 'END')
        $tail.Length | Should Be 4000
        $tail.EndsWith('BEND') | Should Be $true
        $tail.Contains('A') | Should Be $false
    }
    It 'keeps a short stderr whole, line breaks included' {
        Get-VideoScoutStandardErrorTail ("ERROR: short`r`n") | Should Be "ERROR: short`r`n"
    }
    It 'gives an empty string for no stderr' {
        Get-VideoScoutStandardErrorTail $null | Should Be ''
        Get-VideoScoutStandardErrorTail '' | Should Be ''
    }
}

Describe 'Format-VideoScoutStandardErrorTail: what the pane is told about stderr' {
    It 'says when the start of a long stderr was cut' {
        $shown = Format-VideoScoutStandardErrorTail -Text (('A' * 1000) + ('B' * 5000) + 'END') -ReadFinished $true
        $shown.StartsWith('(stderr cut to its last 4000 characters) ') | Should Be $true
        $shown.EndsWith('BEND') | Should Be $true
        $shown.Contains('A') | Should Be $false
    }
    It 'keeps a short stderr whole, with no note' {
        Format-VideoScoutStandardErrorTail -Text "ERROR: short" -ReadFinished $true | Should Be 'ERROR: short'
        Format-VideoScoutStandardErrorTail -Text '' -ReadFinished $true | Should Be ''
    }
    It 'gives a fixed note when the read did not finish, never an empty tail' {
        Format-VideoScoutStandardErrorTail -Text '' -ReadFinished $false | Should Be '(its stderr could not be read within 2 seconds of exit)'
    }
}

Describe 'Invoke-DurationProbe: the real probe job against a native yt-dlp stub' {
    It 'runs with the real job cmdlets (no shadow left by another suite)' {
        (Get-Command Start-Job).CommandType | Should Be 'Cmdlet'
        (Get-Command Receive-Job).CommandType | Should Be 'Cmdlet'
    }

    $root = Join-Path ([IO.Path]::GetTempPath()) ('vs-probe-' + [Guid]::NewGuid().ToString('N'))
    $bin = Join-Path $root 'bin'
    $run = Join-Path $root 'run'
    New-Item -ItemType Directory -Path $bin, $run -Force | Out-Null
    # The stub reads fixture-env.json from the parent of its working directory ($root).
    @'
$record = [PSCustomObject]@{ Cwd = (Get-Location).ProviderPath; Temp = $env:TEMP; Argv = $args }
$record | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path (Get-Location).ProviderPath 'probe-launch.json')
switch ($env:VS_PROBE_STUB) {
    'fail' { [Console]::Error.WriteLine('ERROR: fixture failure'); exit 1 }
    # yt-dlp 2026.12.06's words for a sensitive X post (raise_login_required plus its --cookies hint).
    'signin' {
        [Console]::Error.WriteLine('ERROR: [twitter] 1234567890: NSFW tweet requires authentication. Use --cookies-from-browser or --cookies for the authentication.')
        exit 1
    }
    'hang' { Start-Sleep -Seconds 30; '100|NA'; exit 0 }
    # Like real yt-dlp.exe inside a background job: nothing is printed until stdin reaches its end.
    'stdin' {
        $stdin = [Console]::OpenStandardInput()
        $buffer = New-Object byte[] 4096
        while ($stdin.Read($buffer, 0, $buffer.Length) -gt 0) { }
        '100|NA'; exit 0
    }
    default { '100|NA'; exit 0 }
}
'@ | Set-Content -LiteralPath (Join-Path $bin 'yt-dlp.ps1') -Encoding ASCII
    Install-VideoScoutNativeStub (Join-Path $bin 'yt-dlp.ps1')
    $ytdlp = Join-Path $bin 'yt-dlp.exe'
    $url = 'https://youtu.be/aqz-KE-bpKQ'

    function Invoke-StubProbe {
        param([string]$Behavior, [int]$TimeoutSec)
        try {
            ConvertTo-Json -InputObject @{ VS_PROBE_STUB = $Behavior } |
                Set-Content -LiteralPath (Join-Path $root 'fixture-env.json')
            Remove-Item -LiteralPath (Join-Path $run 'probe-launch.json') -ErrorAction SilentlyContinue
            $watch = [Diagnostics.Stopwatch]::StartNew()
            # Keep the probe's own diagnostic line (information stream) so a failure says why.
            $all = @(Invoke-DurationProbe -YtDlp $ytdlp -Url $url -TimeoutSec $TimeoutSec -WorkingDirectory $run 6>&1)
            $result = $all | Where-Object { $_ -is [psobject] -and $_.PSObject.Properties['TimedOut'] } | Select-Object -First 1
            $diagnostic = ($all | Where-Object { -not ($_.PSObject.Properties['TimedOut']) } | ForEach-Object { [string]$_ }) -join ' '
            $watch.Stop()
            $launchFile = Join-Path $run 'probe-launch.json'
            [PSCustomObject]@{
                Result = $result
                Diagnostic = $diagnostic
                Seconds = $watch.Elapsed.TotalSeconds
                Launch = if (Test-Path -LiteralPath $launchFile) { Get-Content -LiteralPath $launchFile -Raw | ConvertFrom-Json }
            }
        }
        finally { Remove-Item -LiteralPath (Join-Path $root 'fixture-env.json') -ErrorAction SilentlyContinue }
    }

    It 'reads the duration the native child prints, from the run directory, with the option terminator' {
        $r = Invoke-StubProbe -Behavior 'ok' -TimeoutSec 120
        $r.Diagnostic | Should BeNullOrEmpty
        $r.Result.TimedOut | Should Be $false
        $r.Result.Duration | Should Be 100
        $r.Launch.Cwd | Should Be $run
        $r.Launch.Temp | Should Be $run
        $argv = @($r.Launch.Argv)
        $argv[-2] | Should Be '--'
        $argv[-1] | Should Be $url
        ($argv -contains '--simulate') | Should Be $true
        ($argv -contains '--ignore-config') | Should Be $true
    }

    It 'turns a nonzero yt-dlp exit into an unknown duration (fail closed), not a pass' {
        $r = Invoke-StubProbe -Behavior 'fail' -TimeoutSec 120
        $r.Result.Duration | Should BeNullOrEmpty
        $r.Diagnostic | Should Match 'exited with code 1'
        $r.Result.TimedOut | Should Be $false
        # Any other failure is not read as a sign-in.
        $r.Result.SignInRequired | Should Be $false
    }

    It 'turns yt-dlp''s sign-in error into SignInRequired, without the "probe itself failed" line' {
        $r = Invoke-StubProbe -Behavior 'signin' -TimeoutSec 120
        $r.Result.SignInRequired | Should Be $true
        $r.Result.Duration | Should BeNullOrEmpty
        $r.Result.TimedOut | Should Be $false
        $r.Diagnostic | Should BeNullOrEmpty
    }

    # Blue's PC, 2026-12-02 (BLUE-CHECKLIST.md step 100): inside the probe's background job the child
    # inherited the job's stdin, a pipe that never closes, and real yt-dlp.exe printed nothing until
    # the 60-second deadline. The child must get a stdin that is already at its end.
    It 'gives the child a closed stdin, so a child that reads stdin to its end still answers at once' {
        $r = Invoke-StubProbe -Behavior 'stdin' -TimeoutSec 120
        $r.Diagnostic | Should BeNullOrEmpty
        $r.Result.TimedOut | Should Be $false
        $r.Result.Duration | Should Be 100
        # Well before the 120-second deadline. Job start-up alone takes 20 to 28 seconds on CI's
        # runners, so the limit leaves room for a slow one.
        $r.Seconds | Should BeLessThan 60
    }

    It 'stops a child that runs past the deadline and returns no duration' {
        $r = Invoke-StubProbe -Behavior 'hang' -TimeoutSec 3
        $r.Result.Duration | Should BeNullOrEmpty
        # Bounded by the deadline, not the stub's 30-second sleep (job start-up included).
        $r.Seconds | Should BeLessThan 25
    }

    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
