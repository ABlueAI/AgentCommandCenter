<#
.SYNOPSIS
  Video Scout's Gemini CLI route: is the model Blue chose the one the Gemini CLI really asks?
.DESCRIPTION
  Gemini CLI 0.46.0 to 0.60.0 swap `-m gemini-2.5-flash` for gemini-3.5-flash without a word when they
  sign in with a key (issue #1187). Ten versions in that range were tried and all did it; the ones
  between are taken to do the same. 0.45.0 and six versions from 0.61.0 to 0.74.1 did not.
  The report then says one model and another one wrote it, at another price.

  Two checks. Assert-GeminiCliKeepsModel refuses a version known to do this before anything is
  downloaded or asked. Get-GeminiAnswerModel reads, after a run, which model the CLI says it asked, so
  a swap by any other version is caught too.
#>
# The version both refusals name was tried with Video Scout's own policy: it asks the chosen model, keeps
# the tools out and still sends sound (0.70.0 and later leave sound out).
$script:GeminiCliUpdate = 'npm install -g @google/gemini-cli@0.68.0'

function Assert-GeminiCliKeepsModel {
    # $Gemini is the path feed-gemini.ps1 found. A CLI whose version can't be read is not refused here:
    # the check after the run still covers it.
    param([Parameter(Mandatory)][string]$Gemini, [Parameter(Mandatory)][string]$Model)
    if ($Model -cne 'gemini-2.5-flash') { return }
    $package = Join-Path (Split-Path $Gemini -Parent) 'node_modules\@google\gemini-cli\package.json'
    $later = 'Mako checks after the run which model answered.'
    if (-not (Test-Path -LiteralPath $package -PathType Leaf)) { Write-Warning "Could not find the Gemini CLI's version. $later"; return }
    try { $version = [string]([IO.File]::ReadAllText($package) | ConvertFrom-Json).version }
    catch { Write-Warning "Could not read the Gemini CLI's version: $($_.Exception.Message) $later"; return }
    if ($version -notmatch '\A(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?=\z|[-+])') { Write-Warning "The Gemini CLI's version has an unknown form. $later"; return }
    $number = [version]$Matches[0]
    if ($number -lt [version]'0.46.0' -or $number -ge [version]'0.61.0') { return }
    throw ("Refusing: Gemini CLI $number asks gemini-3.5-flash when $Model is chosen. Nothing was sent. " +
        "Update it with: $script:GeminiCliUpdate, or choose Flash-Lite or Pro.")
}

function Get-GeminiAnswerModel {
    # { Models; Whole }: the models the CLI's own record names for its answers, each once, and whether
    # every answer in it was read and names one.
    # The record is one JSON object a line, in the profile feed-gemini.ps1 makes new for each run.
    # The user's line (up to 27 MB, it holds the file) is never parsed: inside its strings every quote
    # is escaped, so it can't hold the pattern an answer's line is picked by.
    param([Parameter(Mandatory)][string]$GeminiHome)
    $models = New-Object 'System.Collections.Generic.List[string]'
    $whole = $true
    try {
        $chats = Join-Path (Join-Path $GeminiHome '.gemini') 'tmp'
        if (Test-Path -LiteralPath $chats -PathType Container) {
            foreach ($file in @(Get-ChildItem -LiteralPath $chats -Recurse -File -Filter 'session-*.jsonl' -ErrorAction Stop)) {
                # Closed in every case: Windows PowerShell leaves a ReadLines loop's file open after a fault.
                $reader = New-Object System.IO.StreamReader($file.FullName)
                try {
                    while ($null -ne ($line = $reader.ReadLine())) {
                        if ($line.IndexOf('"type":"gemini"', [StringComparison]::Ordinal) -lt 0) { continue }
                        $name = [string]($line | ConvertFrom-Json).model
                        if (-not $name) { $whole = $false }
                        elseif (-not $models.Contains($name)) { $models.Add($name) }
                    }
                }
                finally { $reader.Dispose() }
            }
        }
    }
    catch {
        # What was read before the fault still counts: one other model is enough to refuse the answer.
        $whole = $false
        Write-Warning "Could not read all of the Gemini CLI's own record: $($_.Exception.Message)"
    }
    return [pscustomobject]@{ Models = $models.ToArray(); Whole = ($whole -and $models.Count -gt 0) }
}

function Assert-GeminiAnswerModel {
    # Throws when another model answered. Returns '' when the chosen one did, otherwise the line the
    # pane and the report show because nothing proves it.
    param([Parameter(Mandatory)][string]$GeminiHome, [Parameter(Mandatory)][string]$Model)
    $answered = Get-GeminiAnswerModel -GeminiHome $GeminiHome
    $others = @($answered.Models | Where-Object { $_ -cne $Model })
    if ($others.Count -gt 0) {
        # A name from the record is shown only as a plain model ID.
        $names = @($others | ForEach-Object { if ($_ -cmatch '\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\z') { $_ } else { 'an unreadable name' } }) -join ', '
        throw ("The Gemini CLI asked $names, not $Model as you chose. No report was saved, but the call was made. " +
            "Install a Gemini CLI that was tried with: $script:GeminiCliUpdate, or choose another model.")
    }
    if (-not $answered.Whole) { return "Mako could not check that $Model wrote this whole answer: the Gemini CLI's own record does not show it." }
    return ''
}

function Complete-ModelCheckedReport {
    # Complete-BoundedReport, with the note (if any) as the report's last line. The note's room comes off
    # the collector's limit first, so a report that is cut still says so and stays within the limit.
    param([Parameter(Mandatory)]$Collector, [Parameter(Mandatory)][AllowEmptyString()][string]$Note)
    if (-not $Note) { return Complete-BoundedReport -Collector $Collector }
    $tail = "`n$Note`n"
    $Collector.Limit -= $tail.Length
    if ($Collector.Builder.Length -gt $Collector.Limit) { $Collector.Truncated = $true }
    $report = Complete-BoundedReport -Collector $Collector
    if (-not [string]::IsNullOrWhiteSpace($report.Text)) {
        $report.Text += $tail
        $report.PersistedChars = $report.Text.Length
    }
    return $report
}
