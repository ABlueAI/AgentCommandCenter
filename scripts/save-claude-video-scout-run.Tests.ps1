<#
.SYNOPSIS
  Pester tests for item 3e (2026-12-25): a Claude Video Scout run saved as a Video Scout run
  (scripts/save-claude-video-scout-run.ps1) and the manifest schema's route 'claude'.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\save-claude-video-scout-run.Tests.ps1
  Every run is made up and written to a fresh temporary run root; nothing calls Claude or Gemini.
  The script is run as a child Windows PowerShell with its JSON on stdin, as app/main.js runs it,
  and the Library's own reader (video-scout-library-core.ps1) then lists and reads the result.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'lib\video-scout-manifest-schema.ps1')
. (Join-Path $here 'lib\video-scout-library-core.ps1')
$script:SaveScript = Join-Path $here 'save-claude-video-scout-run.ps1'
$script:PowerShellExe = Join-Path $PSHOME 'powershell.exe'

function New-TestRunRoot {
    $root = Join-Path $env:TEMP ('claude-run-save-test-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root | Out-Null
    return $root
}

function New-TestRunId {
    'run-20261225-101500-{0:D3}-4242-{1}' -f (Get-Random -Minimum 0 -Maximum 999), ([guid]::NewGuid().ToString('N').Substring(0, 8))
}

# Starts the script as main does: a child process whose stdin gets the JSON as raw UTF-8 bytes
# (no PowerShell pipeline, which would re-encode it in $OutputEncoding).
function Invoke-SaveScript {
    param([string]$RunRoot, [string]$RunId, [string]$Json, [byte[]]$Bytes = $null)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $script:PowerShellExe
    $psi.Arguments = ('-NoProfile -ExecutionPolicy Bypass -File "{0}" -RunRoot "{1}" -RunId "{2}"' -f $script:SaveScript, $RunRoot, $RunId)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    if ($null -eq $Bytes) { $Bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes($Json) }
    $proc.StandardInput.BaseStream.Write($Bytes, 0, $Bytes.Length)
    $proc.StandardInput.Close()
    $text = $proc.StandardOutput.ReadToEnd()
    $proc.WaitForExit()
    [pscustomobject]@{ Code = $proc.ExitCode; Text = $text; Result = ($text | ConvertFrom-Json) }
}

function ConvertTo-RunJson {
    param([hashtable]$Run)
    $base = [ordered]@{
        url = 'https://example.invalid/watch?v=fixture'; title = 'Made-up title'
        startedAt = '2026-12-25T10:15:00.123Z'; outcome = 'completed'; report = 'Made-up report text.'; reason = $null
    }
    foreach ($k in $Run.Keys) { $base[$k] = $Run[$k] }
    return (ConvertTo-Json -InputObject $base -Compress)
}

Describe 'Manifest schema: route claude (item 3e)' {
    It 'builds a valid schema-2 video manifest with no media and no Gemini-only field' {
        $m = New-VideoScoutClaudeManifest -RunId 'run-20261225-101500-123-4242-abcdef01' -Url 'https://example.invalid/v' -StartedAt '2026-12-25T10:15:00.123Z'
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Not Throw
        $m.schemaVersion | Should Be 2
        $m.route | Should Be 'claude'
        $m.appliedMode | Should Be 'video'
        $m.startedAt | Should Be '2026-12-25T10:15:00.123Z'
        @($m.mediaArtifacts).Count | Should Be 0
        $m.mediaResolutionRequested | Should BeNullOrEmpty
    }

    It 'refuses a start time that is not the exact UTC form' {
        { New-VideoScoutClaudeManifest -RunId 'r' -Url 'u' -StartedAt '2026-12-25 10:15' } | Should Throw
    }

    It 'refuses a claude manifest that owns media (it could then authorize a retention delete)' {
        $m = New-VideoScoutClaudeManifest -RunId 'r' -Url 'u' -StartedAt '2026-12-25T10:15:00.123Z'
        $m.mediaArtifacts = @([ordered]@{ fileName = 'v.mp4'; kind = 'video'; sizeBytes = 1; recordedAt = '2026-12-25T10:15:00.123Z'; state = 'present'; deletedAt = $null; deletionReason = $null })
        $message = $null
        try { Assert-VideoScoutManifestValid -Manifest $m } catch { $message = $_.Exception.Message }
        $message | Should Match 'mediaArtifacts'
    }

    It 'refuses a claude manifest carrying a Gemini media resolution or an offset' {
        $m = New-VideoScoutClaudeManifest -RunId 'r' -Url 'u' -StartedAt '2026-12-25T10:15:00.123Z'
        $m.mediaResolutionRequested = 'LOW'
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Throw 'mediaResolutionRequested must be null'
        $m.mediaResolutionRequested = $null
        $m.startOffsetSeconds = 5
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Throw 'startOffsetSeconds must be null'
    }

    It 'refuses a claude manifest in another mode' {
        $m = New-VideoScoutClaudeManifest -RunId 'r' -Url 'u' -StartedAt '2026-12-25T10:15:00.123Z'
        $m.appliedMode = 'transcript'
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Throw "appliedMode must be 'video'"
    }

    It 'still requires a media resolution on the Gemini CLI route' {
        $m = New-VideoScoutLiveManifest -RunId 'r' -Url 'u' -AppliedMode 'transcript' -Route 'cli' -Model 'm' -MediaResolutionRequested 'LOW'
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Not Throw
        $m.mediaResolutionRequested = $null
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Throw 'mediaResolutionRequested is required'
    }

    It 'still refuses an unknown route' {
        $m = New-VideoScoutClaudeManifest -RunId 'r' -Url 'u' -StartedAt '2026-12-25T10:15:00.123Z'
        $m.route = 'other'
        { Assert-VideoScoutManifestValid -Manifest $m } | Should Throw 'route must be sdk, cli or claude'
    }
}

Describe 'save-claude-video-scout-run.ps1 (item 3e)' {
    It 'saves a finished run that the Library lists and opens' {
        $root = New-TestRunRoot; $id = New-TestRunId
        $r = Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{})
        $r.Code | Should Be 0
        $r.Result.ok | Should Be $true
        $r.Result.runId | Should Be $id
        $manifest = Get-Content -LiteralPath (Join-Path $root "$id\manifest.json") -Raw | ConvertFrom-Json
        $manifest.route | Should Be 'claude'
        $manifest.outcome | Should Be 'completed'
        $manifest.reportFile | Should Be 'analysis-output.txt'
        $manifest.videoTitle | Should Be 'Made-up title'
        $manifest.startedAt | Should Be '2026-12-25T10:15:00.123Z'
        ($manifest.finishedAt -match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') | Should Be $true
        $list = Invoke-VideoScoutLibraryList -RunRoot $root
        @($list.entries).Count | Should Be 1
        $list.entries[0].route | Should Be 'claude'
        $list.entries[0].reportStatus | Should Be 'available'
        $read = Invoke-VideoScoutLibraryRead -RunRoot $root -RunId $id
        $read.ok | Should Be $true
        $read.text | Should Be 'Made-up report text.'
    }

    It 'saves a failed run as an error with its reason and no report' {
        $root = New-TestRunRoot; $id = New-TestRunId
        $r = Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{ outcome = 'error'; report = $null; reason = 'Claude Code refused part 3.' })
        $r.Code | Should Be 0
        $manifest = Get-Content -LiteralPath (Join-Path $root "$id\manifest.json") -Raw | ConvertFrom-Json
        $manifest.outcome | Should Be 'error'
        $manifest.reason | Should Be 'Claude Code refused part 3.'
        $manifest.reportFile | Should BeNullOrEmpty
        (Test-Path -LiteralPath (Join-Path $root "$id\analysis-output.txt")) | Should Be $false
        (Invoke-VideoScoutLibraryList -RunRoot $root).entries[0].reportStatus | Should Be 'incomplete'
    }

    It 'keeps a title and report outside ASCII exactly as sent (UTF-8 bytes on stdin, as main sends them)' {
        $root = New-TestRunRoot; $id = New-TestRunId
        # Built from code points so this file stays ASCII: an em dash, e acute, curly quotes, an emoji.
        $title = 'Caf' + [char]0x00E9 + ' ' + [char]0x2014 + ' ' + [char]0x201C + 'demo' + [char]0x201D
        $report = 'Summary ' + [char]0x2014 + ' ' + [char]::ConvertFromUtf32(0x1F3A5) + ' na' + [char]0x00EF + 've'
        $r = Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{ title = $title; report = $report })
        $r.Code | Should Be 0
        $manifest = [System.IO.File]::ReadAllText((Join-Path $root "$id\manifest.json"), [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        $manifest.videoTitle | Should BeExactly $title
        (Invoke-VideoScoutLibraryRead -RunRoot $root -RunId $id).text | Should BeExactly $report
    }

    It 'refuses input that is not UTF-8' {
        $root = New-TestRunRoot; $id = New-TestRunId
        $r = Invoke-SaveScript -RunRoot $root -RunId $id -Bytes ([byte[]](0x7B, 0xFF, 0xFE, 0x7D))
        $r.Code | Should Be 1
        $r.Result.reason | Should Be 'input-not-utf8'
    }

    It 'saves a run with no title' {
        $root = New-TestRunRoot; $id = New-TestRunId
        (Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{ title = $null })).Code | Should Be 0
    }

    It 'refuses a bad run ID before touching the disk' {
        $root = New-TestRunRoot
        $r = Invoke-SaveScript -RunRoot $root -RunId '..\escape' -Json (ConvertTo-RunJson @{})
        $r.Code | Should Be 1
        $r.Result.reason | Should Be 'invalid-run-id'
        @(Get-ChildItem -LiteralPath $root -Force).Count | Should Be 0
    }

    It 'refuses an existing run directory rather than overwrite it' {
        $root = New-TestRunRoot; $id = New-TestRunId
        (Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{})).Code | Should Be 0
        $again = Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{ report = 'Other text.' })
        $again.Code | Should Be 1
        $again.Result.reason | Should Be 'run-dir-exists'
        (Get-Content -LiteralPath (Join-Path $root "$id\analysis-output.txt") -Raw) | Should Be 'Made-up report text.'
    }

    $cases = @(
        @{ Name = 'no input'; Json = ''; Reason = 'no-input' }
        @{ Name = 'not JSON'; Json = 'not json'; Reason = 'invalid-input' }
        @{ Name = 'an unknown field'; Json = (ConvertTo-RunJson @{ extra = 1 }); Reason = 'invalid-input' }
        @{ Name = 'no URL'; Json = (ConvertTo-RunJson @{ url = '' }); Reason = 'invalid-url' }
        @{ Name = 'a bad start time'; Json = (ConvertTo-RunJson @{ startedAt = 'yesterday' }); Reason = 'invalid-started-at' }
        @{ Name = 'a title that is not text'; Json = (ConvertTo-RunJson @{ title = 5 }); Reason = 'invalid-title' }
        @{ Name = 'an unknown outcome'; Json = (ConvertTo-RunJson @{ outcome = 'refused' }); Reason = 'invalid-outcome' }
        @{ Name = 'a finished run with no report'; Json = (ConvertTo-RunJson @{ report = ' ' }); Reason = 'completed-without-report' }
        @{ Name = 'a finished run with a reason'; Json = (ConvertTo-RunJson @{ reason = 'x' }); Reason = 'completed-with-reason' }
        @{ Name = 'a failed run with no reason'; Json = (ConvertTo-RunJson @{ outcome = 'error'; report = $null }); Reason = 'error-without-reason' }
        @{ Name = 'a failed run with a report'; Json = (ConvertTo-RunJson @{ outcome = 'error'; reason = 'x' }); Reason = 'error-with-report' }
    )
    foreach ($case in $cases) {
        It ("refuses {0} and writes nothing" -f $case.Name) {
            $root = New-TestRunRoot; $id = New-TestRunId
            $r = Invoke-SaveScript -RunRoot $root -RunId $id -Json $case.Json
            $r.Code | Should Be 1
            $r.Result.reason | Should Be $case.Reason
            (Test-Path -LiteralPath (Join-Path $root $id)) | Should Be $false
        }
    }

    It 'refuses a report larger than the Library reads (4 MiB)' {
        $root = New-TestRunRoot; $id = New-TestRunId
        $r = Invoke-SaveScript -RunRoot $root -RunId $id -Json (ConvertTo-RunJson @{ report = ('a' * 4194305) })
        $r.Code | Should Be 1
        $r.Result.reason | Should Be 'report-too-large'
    }
}
