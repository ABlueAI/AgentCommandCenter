<#
.SYNOPSIS
  Behavioral Pester tests for the V5b1 report lifecycle in feed-gemini.ps1 (report artifacts +
  atomic report-before-manifest ordering + main-issued -RunId), exercised end-to-end with stubbed
  node / gemini / yt-dlp on PATH. No network and no paid call anywhere.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\feed-gemini-report-lifecycle.Tests.ps1

  Harness (same seams the other feed-gemini behavioral suites use):
    - node.ps1  : one smart stub. When invoked for gemini-video-sdk.js it plays the SDK route; when
                  invoked for the bundle gemini.js it plays the CLI-direct route. Output/exit are
                  controlled by VS_STUB_* env vars.
    - gemini.ps1: the CLI fallback executable (used when no bundle gemini.js sits beside it).
    - yt-dlp.ps1: writes a fake .srt into the run dir (CLI route); can also drop a blocking
                  analysis-output.txt DIRECTORY to force a report-persistence failure.
    - the duration probe's Start-Job/Receive-Job layer is shadowed with globals feeding a
      deterministic '100|NA' probe line (100s < every per-mode limit -> guard passes), or a huge
      value to force a guard REFUSAL.
  A main-issued -RunId is passed on every app-style launch so the run directory name equals the ID.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$feedGemini = Join-Path $here 'feed-gemini.ps1'
. (Join-Path $here 'test-fixtures\video-scout-native-stub.ps1')
$YT = 'https://youtu.be/aqz-KE-bpKQ'

# --- stub roots -------------------------------------------------------------------------------------
$stubRoot   = Join-Path ([System.IO.Path]::GetTempPath()) ("v5b1-life-" + [Guid]::NewGuid().ToString('N'))
$commonBin  = Join-Path $stubRoot 'common'     # node.ps1 + yt-dlp.ps1 (always on PATH)
$directBin  = Join-Path $stubRoot 'direct'     # gemini.ps1 + bundle gemini.js (CLI-direct)
$fallbackBin= Join-Path $stubRoot 'fallback'   # gemini.ps1 only (CLI-fallback)
foreach ($d in @($commonBin, $directBin, (Join-Path $directBin 'node_modules\@google\gemini-cli\bundle'), $fallbackBin)) {
    New-Item -ItemType Directory -Path $d -Force | Out-Null
}

# node.ps1: SDK route (gemini-video-sdk.js) or CLI-direct (bundle gemini.js).
@'
$first = if ($args.Count -gt 0) { [string]$args[0] } else { '' }
$mode = $env:VS_STUB_MODE
$code = if ($env:VS_STUB_EXIT) { [int]$env:VS_STUB_EXIT } else { 0 }
if ($first -match 'gemini-video-sdk\.js') {
    if ($mode -eq 'retry') { [Console]::Error.WriteLine('[video-scout sdk] HTTP 503 - attempt 1/3; retrying in 1.0s') }
    Write-Output '[video-scout sdk] analyzing fixture'
    if ($mode -eq 'retry') { Write-Output '[video-scout sdk] recovered on attempt 2/3' }
    if ($mode -notin @('empty', 'quality')) {
        Write-Output 'SDK-ANALYSIS-MARKER: TLDR is the first line and most valuable.'
        Write-Output 'A second line of SDK analysis.'
    }
    Write-Output '[video-scout usage] prompt=10 (video=5 audio=2 text=3) output=7 total=17 model=gemini-2.5-flash-lite mediaRes=MEDIUM'
    if ($mode -eq 'quality') { Write-Output '[video-scout quality] rejected code=diagnostic-write-failed' }
    exit $code
}
elseif ($first -match 'gemini\.js') {
    if ($mode -ne 'empty') {
        Write-Output 'CLI-DIRECT-ANALYSIS-MARKER: TLDR first.'
        Write-Output 'More CLI-direct analysis.'
    }
    exit $code
}
exit 0
'@ | Set-Content -LiteralPath (Join-Path $commonBin 'node.ps1') -Encoding ASCII

# yt-dlp.ps1: write a fake .srt into the run dir; optionally block the report file to force a
# persistence failure.
@'
$template = $null
$filter = $null
for ($i = 0; $i -lt $args.Count; $i++) {
    if ($args[$i] -eq '-o') { $template = $args[$i + 1] }
    if ($args[$i] -eq '--match-filter') { $filter = $args[$i + 1] }
}
if (-not $template) { throw 'yt-dlp stub: no -o template argument found' }
if ($env:VS_DOWNLOAD_DURATION) {
    if ($filter -notmatch '^duration (<=?) (\d+) & !is_live$') {
        throw 'yt-dlp stub: unexpected duration/live filter'
    }
    $seconds = [int]$env:VS_DOWNLOAD_DURATION
    $limit = [int]$Matches[2]
    if ($seconds -gt $limit -or ($seconds -eq $limit -and $Matches[1] -eq '<')) {
        Write-Output "[download] Fixture does not pass filter ($filter), skipping"
        exit 0
    }
}
$runDir = Split-Path -Parent $template
if ($env:VS_STUB_LONG_CAPTIONS -eq '1') {
    # 4,000 captions of about 1,000 characters: too long for the Gemini CLI even packed.
    $sb = New-Object System.Text.StringBuilder
    $words = ('word ' * 200).Trim()
    for ($i = 0; $i -lt 4000; $i++) {
        $t = [TimeSpan]::FromSeconds($i * 3)
        $u = [TimeSpan]::FromSeconds($i * 3 + 3)
        [void]$sb.Append(("{0}`r`n{1:00}:{2:00}:{3:00},000 --> {4:00}:{5:00}:{6:00},000`r`n{7}`r`n`r`n" -f ($i + 1), [Math]::Floor($t.TotalHours), $t.Minutes, $t.Seconds, [Math]::Floor($u.TotalHours), $u.Minutes, $u.Seconds, $words))
    }
    [System.IO.File]::WriteAllText((Join-Path $runDir 'Fake_Test_Video.en.srt'), $sb.ToString())
}
else {
    Set-Content -LiteralPath (Join-Path $runDir 'Fake_Test_Video.en.srt') -Value "1`r`n00:00:01,000 --> 00:00:03,500`r`nHello.`r`n" -Encoding ASCII
}
if ($env:VS_STUB_BIG_MEDIA -eq '1') {
    # An audio download one byte over the 20 MB the Gemini CLI attaches (sparse, so it is quick).
    $fs = [System.IO.File]::Create((Join-Path $runDir 'Fake_Test_Video.mp3'))
    try { $fs.SetLength(20MB + 1) } finally { $fs.Dispose() }
}
if ($env:VS_STUB_BLOCK_REPORT -eq '1') {
    New-Item -ItemType Directory -Path (Join-Path $runDir 'analysis-output.txt') -Force | Out-Null
}
"[yt-dlp-stub] wrote srt into $runDir"
'@ | Set-Content -LiteralPath (Join-Path $commonBin 'yt-dlp.ps1') -Encoding ASCII
Install-VideoScoutNativeStub (Join-Path $commonBin 'yt-dlp.ps1')

# gemini.ps1: the CLI fallback executable.
$geminiShim = @'
$mode = $env:VS_STUB_MODE
if ($mode -like 'answered-by:*') {
    # The line a real Gemini CLI writes into its own profile once a model has answered.
    $chats = Join-Path $env:GEMINI_CLI_HOME '.gemini\tmp\run\chats'
    New-Item -ItemType Directory -Path $chats -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $chats 'session-answer.jsonl') -Encoding ASCII -Value ('{"type":"gemini","content":"x","model":"' + $mode.Substring(12) + '"}')
}
$code = if ($env:VS_STUB_EXIT) { [int]$env:VS_STUB_EXIT } else { 0 }
if ($mode -ne 'empty') {
    Write-Output 'CLI-FALLBACK-ANALYSIS-MARKER: TLDR first.'
    Write-Output 'More CLI-fallback analysis.'
}
$record = Join-Path $env:GEMINI_CLI_HOME '.gemini\tmp\run\chats\session-stub.jsonl'
if ($mode -eq 'left-out') {
    # What Gemini CLI 0.73.0 records when it leaves the attached file out (and still exits 0).
    Set-Content -LiteralPath $record -Encoding ASCII -Value '{"type":"user","content":[{"text":"\n--- Content from referenced files ---"},{"text":"No files matching the criteria were found or all were skipped."}]}'
}
if ($mode -eq 'no-record') { Remove-Item -LiteralPath $record }
exit $code
'@
$geminiShim | Set-Content -LiteralPath (Join-Path $directBin 'gemini.ps1') -Encoding ASCII
$geminiShim | Set-Content -LiteralPath (Join-Path $fallbackBin 'gemini.ps1') -Encoding ASCII
Install-VideoScoutNativeStub (Join-Path $fallbackBin 'gemini.ps1')
# A real (non-empty) bundle gemini.js beside the DIRECT shim so feed-gemini takes the node path.
'// stub bundle gemini.js (never executed directly; node.ps1 stub intercepts)' |
    Set-Content -LiteralPath (Join-Path $directBin 'node_modules\@google\gemini-cli\bundle\gemini.js') -Encoding ASCII
Install-VideoScoutNativeStub (Join-Path $directBin 'gemini.ps1')
Copy-Item (Join-Path $commonBin 'node.ps1') $directBin
Install-VideoScoutNativeStub (Join-Path $directBin 'node.ps1')

# --- run helpers ------------------------------------------------------------------------------------
function New-RunId {
    # A well-formed main-issued ID (validated by Test-VideoScoutRunId). Unique per call.
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $hex = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    "run-$stamp-$PID-$hex"
}

function Invoke-Feed {
    param(
        [string[]]$ExtraPathBins = @(),
        [hashtable]$Params,
        [string]$StubMode = 'success',
        [int]$StubExit = 0,
        [string]$ProbeLine = '100|NA',
        [int]$DownloadDuration,
        [switch]$BlockReport,
        [switch]$LongCaptions,
        [switch]$BigMedia
    )
    $outDir = Join-Path $stubRoot ('out-' + [Guid]::NewGuid().ToString('N'))
    # Read the probe line from an env var: a `function global:` shadow does not reliably see the
    # test file's $script: scope, but it always sees the process environment.
    function global:Start-Job   { [PSCustomObject]@{ Id = 1 } }
    function global:Wait-Job    { $true }
    function global:Receive-Job { $env:VS_PROBE_LINE }
    function global:Stop-Job    { }
    function global:Remove-Job  { }
    $savedPath = $env:PATH
    # The CLI route refuses to launch Gemini without a key; a fixture value stands in for it.
    $savedKey = $env:GEMINI_API_KEY
    $env:GEMINI_API_KEY = 'fixture-gemini-key'
    $env:VS_PROBE_LINE = $ProbeLine
    $env:VS_STUB_MODE = $StubMode
    $env:VS_STUB_EXIT = "$StubExit"
    if ($DownloadDuration) { $env:VS_DOWNLOAD_DURATION = "$DownloadDuration" }
    if ($BlockReport) { $env:VS_STUB_BLOCK_REPORT = '1' } else { Remove-Item Env:\VS_STUB_BLOCK_REPORT -ErrorAction SilentlyContinue }
    if ($LongCaptions) { $env:VS_STUB_LONG_CAPTIONS = '1' } else { Remove-Item Env:\VS_STUB_LONG_CAPTIONS -ErrorAction SilentlyContinue }
    if ($BigMedia) { $env:VS_STUB_BIG_MEDIA = '1' } else { Remove-Item Env:\VS_STUB_BIG_MEDIA -ErrorAction SilentlyContinue }
    $env:PATH = (($ExtraPathBins + $commonBin) -join ';') + ';' + $savedPath
    try {
        Write-VideoScoutFixtureEnvironment -OutputRoot $outDir -Names 'VS_STUB_MODE', 'VS_STUB_EXIT', 'VS_STUB_BLOCK_REPORT', 'VS_DOWNLOAD_DURATION', 'VS_STUB_LONG_CAPTIONS', 'VS_STUB_BIG_MEDIA'
        $p = @{ OutDir = $outDir } + $Params
        # feed-gemini's terminal-truth backstop finalizes the manifest (refused/error) and then
        # RETHROWS the original failure. That is correct production behavior; catch it here so the
        # test can still inspect the manifest the run wrote before the rethrow.
        $output = New-Object 'System.Collections.Generic.List[object]'
        $failure = $null
        try { & $feedGemini @p 6>&1 2>&1 | ForEach-Object { $output.Add($_) } }
        catch { $failure = $_.Exception.Message }
        $runDir = Get-ChildItem -Path $outDir -Directory -Filter 'run-*' -ErrorAction SilentlyContinue | Select-Object -First 1
        $manifest = $null
        if ($runDir) {
            $mp = Join-Path $runDir.FullName 'manifest.json'
            if (Test-Path -LiteralPath $mp) { $manifest = Get-Content -LiteralPath $mp -Raw -Encoding UTF8 | ConvertFrom-Json }
        }
        [PSCustomObject]@{
            Output   = ($output | Out-String -Width 32767)
            Failure  = $failure
            RunDir   = if ($runDir) { $runDir.FullName } else { $null }
            Manifest = $manifest
            ReportPath = if ($runDir) { Join-Path $runDir.FullName 'analysis-output.txt' } else { $null }
        }
    }
    finally {
        $env:PATH = $savedPath
        if ($null -eq $savedKey) { Remove-Item Env:\GEMINI_API_KEY -ErrorAction SilentlyContinue }
        else { $env:GEMINI_API_KEY = $savedKey }
        Remove-Item Env:\VS_STUB_MODE, Env:\VS_STUB_EXIT, Env:\VS_STUB_BLOCK_REPORT, Env:\VS_PROBE_LINE, Env:\VS_DOWNLOAD_DURATION, Env:\VS_STUB_LONG_CAPTIONS, Env:\VS_STUB_BIG_MEDIA -ErrorAction SilentlyContinue
        'Start-Job', 'Wait-Job', 'Receive-Job', 'Stop-Job', 'Remove-Job' |
            ForEach-Object { Remove-Item "function:global:$_" -ErrorAction SilentlyContinue }
    }
}

Describe 'V5b1 SDK route report lifecycle' {

    It 'clean success: writes analysis-output.txt AND completes the manifest pointing at it' {
        $rid = New-RunId
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = $rid } -StubMode success -StubExit 0
        (Split-Path -Leaf $r.RunDir) | Should Be $rid                          # run dir name == main-issued ID
        Test-Path -LiteralPath $r.ReportPath | Should Be $true
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match 'SDK-ANALYSIS-MARKER'
        $r.Manifest.outcome | Should Be 'completed'
        $r.Manifest.reportFile | Should Be 'analysis-output.txt'
        $r.Manifest.runId | Should Be $rid
    }

    It 'K5 retry then success: only the final analysis becomes ONE report' {
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = (New-RunId) } -StubMode retry -StubExit 0
        $r.Manifest.outcome | Should Be 'completed'
        $body = Get-Content -LiteralPath $r.ReportPath -Raw
        ([regex]::Matches($body, 'SDK-ANALYSIS-MARKER')).Count | Should Be 1     # exactly one report body
        $body | Should Be "SDK-ANALYSIS-MARKER: TLDR is the first line and most valuable.`nA second line of SDK analysis.`n"
        $r.Output | Should Match 'analyzing fixture'
        $r.Output | Should Match 'recovered on attempt 2/3'
        $r.Output | Should Match '\[video-scout usage\]'
        $r.Manifest.usage.totalTokens | Should Be 17
    }

    It 'K5 exhausted / nonzero exit: surfaces the failure after recording it in the manifest' {
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = (New-RunId) } -StubMode success -StubExit 1
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
        $r.Failure | Should Match 'gemini-video-sdk\.js exited with code 1'
    }

    It 'SDK status and usage alone are an analysis failure even when the child exits cleanly' {
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = (New-RunId) } -StubMode empty
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
        $r.Failure | Should Match 'produced no analysis output'
        $r.Manifest.usage.totalTokens | Should Be 17
        $r.Output | Should Match '\[video-scout usage\]'
    }

    It 'SDK quality rejection surfaces a failure and keeps the recorded usage' {
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = (New-RunId) } -StubMode quality -StubExit 1
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.usage.totalTokens | Should Be 17
        $r.Failure | Should Match '\[quality:diagnostic-write-failed\]'
    }

    It 'guard refusal: outcome refused, no report (duration over the limit)' {
        # A probe duration far over the video-mode limit forces Assert-DurationGuard to refuse before
        # node is ever invoked.
        $r = Invoke-Feed -Params @{ Url = $YT; VideoScout = $true; RunId = (New-RunId) } -StubMode success -StubExit 0 -ProbeLine '999999|NA'
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'refused'
        $r.Manifest.reportFile | Should Be $null
    }
}

Describe 'V5b1 CLI route report lifecycle' {

    It 'CLI fallback (shim) success: report first, then completed manifest pointer' {
        $rid = New-RunId
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = $rid } -StubMode success -StubExit 0
        Test-Path -LiteralPath $r.ReportPath | Should Be $true
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match 'CLI-FALLBACK-ANALYSIS-MARKER'
        $r.Manifest.outcome | Should Be 'completed'
        $r.Manifest.reportFile | Should Be 'analysis-output.txt'
        (Split-Path -Leaf $r.RunDir) | Should Be $rid
    }

    It 'a transcript report opens with the time range its captions cover' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 0
        $r.Manifest.outcome | Should Be 'completed'
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match '^Captions covered: 00:00:01 to 00:00:03 \(1 caption, one on each line\)\.\r?\n\r?\nCLI-FALLBACK-ANALYSIS-MARKER'
    }

    It 'captions too long for the Gemini CLI even packed: refused, no report, Gemini never runs' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 0 -LongCaptions
        $r.Manifest.outcome | Should Be 'refused'
        $r.Failure | Should Match '^Refusing: these captions are too long for the Gemini CLI to read whole'
        $r.Output | Should Not Match 'CLI-FALLBACK-ANALYSIS-MARKER'
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
    }

    It 'an audio download over 20 MB: refused before the Gemini CLI call, no report' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'audio'; RunId = (New-RunId) } -StubMode success -StubExit 0 -BigMedia
        $r.Manifest.outcome | Should Be 'refused'
        $r.Failure | Should Match "^Refusing: 'Fake_Test_Video\.mp3' is 20\.1 MB, and the Gemini CLI attaches files only up to 20 MB"
        $r.Output | Should Not Match 'CLI-FALLBACK-ANALYSIS-MARKER'
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
    }

    It 'the CLI exits cleanly but left the file out: no report, and the pane says so' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode left-out -StubExit 0
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
        $r.Failure | Should Match '^The Gemini CLI left the transcript file out of its request'
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
    }

    It 'no record of what was sent: captions keep their report, which says so first' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode no-record -StubExit 0
        $r.Manifest.outcome | Should Be 'completed'
        $r.Output | Should Match 'Mako could not check that the Gemini CLI sent the transcript file'
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match '^Mako could not check that the Gemini CLI sent the transcript file[^\r\n]*\r?\n\r?\nCaptions covered: '
    }

    It 'a checked report does not carry that line' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 0
        $r.Output | Should Not Match 'could not check that the Gemini CLI sent'
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match '^Captions covered: '
    }

    It 'CLI direct (node gemini.js) success: report first, then completed manifest pointer' {
        $r = Invoke-Feed -ExtraPathBins @($directBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 0
        Test-Path -LiteralPath $r.ReportPath | Should Be $true
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match 'CLI-DIRECT-ANALYSIS-MARKER'
        $r.Manifest.outcome | Should Be 'completed'
        $r.Manifest.reportFile | Should Be 'analysis-output.txt'
    }

    It 'CLI nonzero exit: no report, reportFile null (outcome error)' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 1
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
    }

    It 'CLI empty output surfaces a failure even when the child exits cleanly' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; Mode = 'transcript' } -StubMode empty
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reason | Should Match 'produced no analysis output'
        $r.Failure | Should Match 'produced no analysis output'
    }

    It 'another model than the chosen one answered: no report, and both are named (issue #1187)' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; Model = 'gemini-2.5-flash'; RunId = (New-RunId) } -StubMode 'answered-by:gemini-3.5-flash'
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
        $r.Failure | Should Match '^The Gemini CLI asked gemini-3\.5-flash, not gemini-2\.5-flash as you chose'
        Test-Path -LiteralPath $r.ReportPath | Should Be $false
    }

    It 'the chosen model answered: the report is saved without a note about the model' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; Model = 'gemini-2.5-flash'; RunId = (New-RunId) } -StubMode 'answered-by:gemini-2.5-flash'
        $r.Manifest.outcome | Should Be 'completed'
        $r.Manifest.model | Should Be 'gemini-2.5-flash'
        $r.Output | Should Not Match 'could not check that gemini'
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Not Match 'could not check that gemini'
    }

    It 'nothing shows which model answered: the pane says so, and the report ends with it' {
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; Model = 'gemini-2.5-flash'; RunId = (New-RunId) } -StubMode success
        $r.Manifest.outcome | Should Be 'completed'
        $r.Output | Should Match 'Mako could not check that gemini-2\.5-flash wrote this whole answer'
        (Get-Content -LiteralPath $r.ReportPath -Raw) | Should Match 'analysis\.\r?\n\r?\nMako could not check that gemini-2\.5-flash wrote this whole answer[^\r\n]*\s*$'
    }

    It 'a Gemini CLI version known to swap the model: refused before the download' {
        $oldBin = Join-Path $stubRoot 'old-cli'
        Copy-Item -LiteralPath $directBin -Destination $oldBin -Recurse
        Set-Content -LiteralPath (Join-Path $oldBin 'node_modules\@google\gemini-cli\package.json') -Value '{"version":"0.49.0"}' -Encoding ASCII
        $r = Invoke-Feed -ExtraPathBins @($oldBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; Model = 'gemini-2.5-flash'; RunId = (New-RunId) } -StubMode success
        $r.Manifest.outcome | Should Be 'refused'
        $r.Failure | Should Match '^Refusing: Gemini CLI 0\.49\.0 asks gemini-3\.5-flash when gemini-2\.5-flash is chosen'
        $r.Output | Should Not Match 'ANALYSIS-MARKER'
        Test-Path -LiteralPath (Join-Path $r.RunDir 'Fake_Test_Video.en.srt') | Should Be $false
        # A download without an analysis asks no model, so it still works with that version.
        $r = Invoke-Feed -ExtraPathBins @($oldBin) -Params @{ Url = $YT; Mode = 'transcript'; Model = 'gemini-2.5-flash'; NoFeed = $true }
        $r.Failure | Should Be $null
        $r.Manifest.outcome | Should Be 'completed'
    }

    It 'allows a download exactly at the preflight duration cap' {
        $r = Invoke-Feed -Params @{ Url = $YT; Mode = 'transcript'; MaxDurationSeconds = 100; NoFeed = $true } -DownloadDuration 100
        $r.Manifest.outcome | Should Be 'completed'
        $r.Failure | Should Be $null
    }

    It 'refuses a download that grows past the cap after preflight' {
        $r = Invoke-Feed -Params @{ Url = $YT; Mode = 'transcript'; MaxDurationSeconds = 100; NoFeed = $true } -DownloadDuration 101
        $r.Manifest.outcome | Should Be 'refused'
        $r.Failure | Should Match 'Refused by'
    }

    It 'report persistence failure: manifest is error/never-completed with a null pointer (crash truth)' {
        # yt-dlp stub drops a blocking analysis-output.txt DIRECTORY, so the create-only report writer
        # refuses AFTER a clean gemini exit. The terminal catch must finalize error, reportFile null --
        # never a completed manifest pointing at a temp/partial/missing report.
        $r = Invoke-Feed -ExtraPathBins @($fallbackBin) -Params @{ Url = $YT; VideoScout = $true; Mode = 'transcript'; RunId = (New-RunId) } -StubMode success -StubExit 0 -BlockReport
        $r.Manifest.outcome | Should Be 'error'
        $r.Manifest.reportFile | Should Be $null
        # analysis-output.txt exists only as the blocking directory, never as a completed report file.
        (Test-Path -LiteralPath $r.ReportPath -PathType Leaf) | Should Be $false
    }
}

Describe 'V5b1 atomic ordering (source-scope guard)' {
    $src = Get-Content -LiteralPath $feedGemini -Raw -Encoding UTF8

    It 'writes the report BEFORE completing the manifest on the SDK route' {
        # Within the SDK success branch, Write-VideoScoutReportFile must precede the completed
        # Complete-VideoScoutRunManifest ... -ReportFile call.
        $sdkIdx = $src.IndexOf('$reportName = Write-VideoScoutReportFile -RunDir $sdkRun.RunDir')
        $sdkDone = $src.IndexOf("Complete-VideoScoutRunManifest -RunDir `$sdkRun.RunDir -Manifest `$sdkManifest -Outcome 'completed'", $sdkIdx)
        ($sdkIdx -gt 0 -and $sdkDone -gt $sdkIdx) | Should Be $true
    }
    It 'writes the report BEFORE completing the manifest on the CLI route' {
        $cliIdx = $src.IndexOf('$reportName = Write-VideoScoutReportFile -RunDir $runDir')
        $cliDone = $src.IndexOf("Complete-VideoScoutRunManifest -RunDir `$runDir -Manifest `$cliManifest -Outcome 'completed'", $cliIdx)
        ($cliIdx -gt 0 -and $cliDone -gt $cliIdx) | Should Be $true
    }
    It 'passes -ReportFile only on the completed path (never on error/refused)' {
        # -ReportFile $reportName appears exactly twice (SDK + CLI completed calls), and each is within
        # a completed finalization (the arg rides a continuation line just after -Outcome 'completed').
        ([regex]::Matches($src, '-ReportFile \$reportName')).Count | Should Be 2
        # No error/refused finalization ever carries a -ReportFile (checked over each Complete call's
        # bounded span). Every -ReportFile use is preceded by 'completed' within a short window.
        $ok = [regex]::Matches($src, "(?s)-Outcome 'completed'.{0,120}?-ReportFile \`$reportName")
        $ok.Count | Should Be 2
    }
}

# --- trailing cleanup (Pester 3.4 pattern) ---------------------------------------------------------
Remove-Item -LiteralPath $stubRoot -Recurse -Force -ErrorAction SilentlyContinue
