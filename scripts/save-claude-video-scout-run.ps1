<#
.SYNOPSIS
  Item 3e (2026-12-25): save one finished Claude Video Scout run as a Video Scout run, so the
  Library lists it like a Gemini run.
.DESCRIPTION
  Called by app/claude-video-scout-save.js (createClaudeVideoRunSaver, wired in app/main.js) once a Claude Video Scout run that reached Claude has
  ended. -RunRoot is main's fixed Video Scout run root and -RunId a main-issued run ID (re-validated
  here before any filesystem use). The run's facts come as ONE JSON object on stdin, never on the
  command line:
    { "url": string, "title": string|null, "startedAt": "yyyy-MM-ddTHH:mm:ss.fffZ",
      "outcome": "completed"|"error", "report": string|null, "reason": string|null }
  A completed run must carry a non-empty report and no reason; an error run a reason and no report.
  The manifest goes through the shared schema (video-scout-manifest-schema.ps1, route 'claude') and
  the shared atomic writers, exactly as feed-gemini.ps1's runs do: the run directory is created
  from the ID, the manifest is written first (no directory without a manifest), then the report
  (create-only), then the terminal outcome.

  Output: exactly one JSON object on stdout: { ok = $true; runId } or { ok = $false; reason }, where
  reason is a bounded constant (the real exception text can carry the URL or title, so it is never
  surfaced). Exit 0 on success, 1 on any refusal.
#>
param(
    [Parameter(Mandatory = $true)][string]$RunRoot,
    [Parameter(Mandatory = $true)][string]$RunId
)

$ErrorActionPreference = 'Stop'
# Output is one JSON object of ASCII constants and a run ID, so it reads the same in any code page;
# setting UTF-8 here is only tidiness, and a failure to set it changes nothing main reads.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

# The Library reads at most 4 MiB of report; a bigger one is refused here rather than saved unreadable.
$script:ClaudeRunMaxReportBytes = 4194304
# The whole stdin payload: the report plus small fields, with room for JSON escaping.
$script:ClaudeRunMaxInputChars = 12 * 1024 * 1024

function Write-JsonResult {
    param([Parameter(Mandatory)]$Object)
    [Console]::Out.Write(($Object | ConvertTo-Json -Depth 4 -Compress))
}

function Stop-ClaudeRunSave {
    param([Parameter(Mandatory)][string]$Reason)
    Write-JsonResult @{ ok = $false; reason = $Reason }
    exit 1
}

try {
    . (Join-Path $PSScriptRoot 'lib\video-scout-manifest-schema.ps1')
    . (Join-Path $PSScriptRoot 'lib\get-video-scout-run-dir.ps1')
    . (Join-Path $PSScriptRoot 'lib\write-video-scout-manifest.ps1')
    . (Join-Path $PSScriptRoot 'lib\write-video-scout-report.ps1')

    if (-not (Test-VideoScoutRunId $RunId)) { Stop-ClaudeRunSave 'invalid-run-id' }

    # main writes the JSON as UTF-8 bytes. Decode those bytes as UTF-8 here, whatever the console's
    # code page is ([Console]::In would use it, and garble a title or report outside ASCII).
    # The bytes are read whole, then decoded strictly: .NET Framework's StreamReader replaces bad
    # bytes instead of throwing, whereas UTF8Encoding.GetString with throwOnInvalidBytes throws.
    $stdin = [Console]::OpenStandardInput()
    $buffer = New-Object System.IO.MemoryStream
    try { $stdin.CopyTo($buffer) } finally { $stdin.Dispose() }
    $raw = $null
    try { $raw = (New-Object System.Text.UTF8Encoding($false, $true)).GetString($buffer.ToArray()) } catch { Stop-ClaudeRunSave 'input-not-utf8' }
    # StreamReader used to drop a leading byte-order mark; GetString keeps it, and a writer that adds
    # one (a .NET Framework parent's StandardInput under Windows PowerShell 5.1) would then make
    # every input invalid JSON and an empty one not blank. Drop it here.
    if ($null -ne $raw -and $raw.Length -gt 0 -and $raw[0] -eq [char]0xFEFF) { $raw = $raw.Substring(1) }
    if ([string]::IsNullOrWhiteSpace($raw)) { Stop-ClaudeRunSave 'no-input' }
    if ($raw.Length -gt $script:ClaudeRunMaxInputChars) { Stop-ClaudeRunSave 'input-too-large' }
    $run = $null
    try { $run = $raw | ConvertFrom-Json } catch { Stop-ClaudeRunSave 'invalid-input' }
    # One JSON object only: not an array, a string, a number or null.
    if ($null -eq $run -or $run -is [System.Array] -or $run -is [string] -or $run -is [System.ValueType]) { Stop-ClaudeRunSave 'invalid-input' }
    $known = @('url', 'title', 'startedAt', 'outcome', 'report', 'reason')
    foreach ($name in @($run.PSObject.Properties.Name)) {
        if ($known -notcontains $name) { Stop-ClaudeRunSave 'invalid-input' }
    }

    $url = $run.url
    if ($url -isnot [string] -or [string]::IsNullOrWhiteSpace($url)) { Stop-ClaudeRunSave 'invalid-url' }
    $startedAt = $run.startedAt
    # PowerShell 7's ConvertFrom-Json turns an ISO timestamp into a [datetime] (5.1 keeps the
    # string); put it back in the exact UTC form the schema checks.
    if ($startedAt -is [datetime]) { $startedAt = $startedAt.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
    if ($startedAt -isnot [string] -or $startedAt -notmatch $script:VideoScoutTimestampRe) { Stop-ClaudeRunSave 'invalid-started-at' }
    $title = $run.title
    if ($null -ne $title -and $title -isnot [string]) { Stop-ClaudeRunSave 'invalid-title' }
    $outcome = $run.outcome
    $report = $run.report
    $reason = $run.reason
    if ($outcome -ceq 'completed') {
        if ($report -isnot [string] -or [string]::IsNullOrWhiteSpace($report)) { Stop-ClaudeRunSave 'completed-without-report' }
        if ($null -ne $reason) { Stop-ClaudeRunSave 'completed-with-reason' }
        if ([System.Text.Encoding]::UTF8.GetByteCount($report) -gt $script:ClaudeRunMaxReportBytes) { Stop-ClaudeRunSave 'report-too-large' }
    }
    elseif ($outcome -ceq 'error') {
        if ($reason -isnot [string] -or [string]::IsNullOrWhiteSpace($reason)) { Stop-ClaudeRunSave 'error-without-reason' }
        if ($null -ne $report) { Stop-ClaudeRunSave 'error-with-report' }
    }
    else { Stop-ClaudeRunSave 'invalid-outcome' }

    if (-not (Test-Path -LiteralPath $RunRoot -PathType Container)) {
        New-Item -ItemType Directory -Path $RunRoot | Out-Null
    }
    if (Test-Path -LiteralPath (Join-Path $RunRoot $RunId)) { Stop-ClaudeRunSave 'run-dir-exists' }
    $runDir = $null
    try { $runDir = New-VideoScoutRunDirFromId -BaseDir $RunRoot -RunId $RunId } catch { Stop-ClaudeRunSave 'run-dir-failed' }
    $manifest = New-VideoScoutClaudeManifest -RunId $RunId -Url $url -StartedAt $startedAt
    try {
        [void](Write-VideoScoutManifestFile -RunDir $runDir -Manifest $manifest)
    }
    catch {
        # As Initialize-VideoScoutRun: no run directory without a manifest. The directory is this
        # call's own and still empty, so it is removed (never recursively) before refusing.
        if ((Test-Path -LiteralPath $runDir) -and ($null -eq (Get-ChildItem -LiteralPath $runDir -Force))) {
            Remove-Item -LiteralPath $runDir -Force -ErrorAction SilentlyContinue
        }
        Stop-ClaudeRunSave 'manifest-write-failed'
    }
    if ($outcome -ceq 'completed') {
        $reportName = $null
        try { $reportName = Write-VideoScoutReportFile -RunDir $runDir -Text $report }
        catch {
            # The run stays listed, honestly: an error outcome saying the report could not be written.
            [void](Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $manifest -Outcome 'error' `
                -Reason 'Claude Video Scout finished, but Mako could not write its report file.' -VideoTitle $title)
            Stop-ClaudeRunSave 'report-write-failed'
        }
        try {
            [void](Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $manifest -Outcome 'completed' `
                -VideoTitle $title -ReportFile $reportName)
        }
        catch { Stop-ClaudeRunSave 'outcome-write-failed' }
    }
    else {
        try {
            [void](Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $manifest -Outcome 'error' `
                -Reason $reason -VideoTitle $title)
        }
        catch { Stop-ClaudeRunSave 'outcome-write-failed' }
    }
    Write-JsonResult @{ ok = $true; runId = $RunId }
    exit 0
}
catch {
    try { Write-JsonResult @{ ok = $false; reason = 'internal-error' } } catch { }
    exit 1
}
