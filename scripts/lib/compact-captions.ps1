<#
.SYNOPSIS
  Video Scout's Gemini CLI route: fit a captions file into what the Gemini CLI reads of one file,
  and check a file's size before the paid call.
.DESCRIPTION
  The Gemini CLI reads an @file attachment through its file reader, which keeps only the first 2,000
  lines of a text file, cuts any line past 2,000 characters, and refuses a file over 20 MB
  (gemini-cli packages/core/src/utils/constants.ts at 65067659: DEFAULT_MAX_LINES_TEXT_FILE = 2000,
  MAX_LINE_LENGTH_TEXT_FILE = 2000, MAX_FILE_SIZE_MB = 20; fileUtils.ts compares
  stats.size / (1024 * 1024) > 20). An .srt file spends four lines on each caption (number, time
  line, text, blank), so a one-hour captions file stopped at 00:24:57 and the run was still saved
  as complete.

  ConvertTo-CompactCaptions writes one caption on one line, "[HH:MM:SS-HH:MM:SS] text". If that is
  still more lines than the CLI reads, it puts several captions on one line, up to the line length
  the CLI keeps; if even that doesn't fit, it refuses in plain words. A caption too long for one line
  is split over several lines, each with the caption's times. It returns the time range the captions
  cover, which the run writes into its report.

  Assert-GeminiCliFileSize refuses, in plain words, a file the CLI would not attach.
  Everything here refuses visibly (throws); nothing is silently cut.
#>

# The Gemini CLI's own limits (see above). The budgets below leave room for the five lines and the
# characters the Spotlighting block adds around the captions (spotlight-transcript.ps1).
$script:GeminiCliMaxLines = 2000
$script:GeminiCliMaxLineChars = 2000
$script:GeminiCliMaxFileBytes = 20 * 1024 * 1024
$script:CompactCaptionsMaxLines = 1990
$script:CompactCaptionsMaxLineChars = 1900

# Leading space or invisible format characters (zero-width, U+FEFF) are allowed before the times:
# they are stripped later, and must not hide a cue.
$script:CaptionTimeLine = '^[\s\p{Cf}]*(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{1,3})\s*-->\s*(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{1,3})'

function Format-CaptionTime {
    param([Parameter(Mandatory)][int]$Seconds)
    $h = [Math]::Floor($Seconds / 3600)
    $m = [Math]::Floor(($Seconds % 3600) / 60)
    $s = $Seconds % 60
    '{0:00}:{1:00}:{2:00}' -f $h, $m, $s
}

function Split-CaptionText {
    # Splits one caption's text into pieces of at most $Max characters, at spaces where it can.
    param([Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)][int]$Max)
    $pieces = New-Object System.Collections.Generic.List[string]
    $rest = $Text
    while ($rest.Length -gt $Max) {
        $cut = $rest.LastIndexOf(' ', $Max)
        if ($cut -le 0) { $cut = $Max }
        # Never cut between the two halves of a surrogate pair.
        if ([char]::IsHighSurrogate($rest[$cut - 1])) { $cut-- }
        $pieces.Add($rest.Substring(0, $cut).TrimEnd())
        $rest = $rest.Substring($cut).TrimStart()
    }
    if ($rest.Length) { $pieces.Add($rest) }
    , $pieces.ToArray()
}

function ConvertTo-CompactCaptions {
    <#
      Pure: the captions as compact lines. Returns Text, Lines, Captions, Packed, FirstStart, LastEnd
      and CoverageLine. Throws on captions it can't read or can't fit.
    #>
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [int]$MaxLines = $script:CompactCaptionsMaxLines,
        [int]$MaxLineChars = $script:CompactCaptionsMaxLineChars
    )
    if ($MaxLines -lt 1 -or $MaxLineChars -lt 40) { throw 'ConvertTo-CompactCaptions: the line budget is too small.' }
    $norm = ($Text -replace "`r`n", "`n") -replace "`r", "`n"

    # Each time line starts a cue, and every other line with words joins the cue above it, so a blank
    # or space-only line inside a cue (YouTube's auto-captions have them) never splits it. A caption
    # number just before a time line is dropped. Only words before the first time line refuse.
    $entries = New-Object System.Collections.Generic.List[object]
    $current = $null
    $pending = $null
    $lineNo = 0
    foreach ($raw in ($norm -split "`n")) {
        $lineNo++
        if ($raw -match $script:CaptionTimeLine) {
            if ($current) { $entries.Add($current) }
            $start = [int]$Matches[1] * 3600 + [int]$Matches[2] * 60 + [int]$Matches[3]
            $end = [int]$Matches[5] * 3600 + [int]$Matches[6] * 60 + [int]$Matches[7]
            $current = [pscustomobject]@{ Start = $start; End = $end; Words = New-Object System.Collections.Generic.List[string] }
            $pending = $null
            continue
        }
        $line = $raw.Trim()
        if (-not $line) { continue }
        # A bare number may be the next caption's number: hold it until the next line says.
        if ($null -ne $pending) {
            if ($current) { $current.Words.Add($pending) }
            else { throw "Video Scout could not read the captions: line $lineNo comes before any time line (such as `"00:00:01,000 --> 00:00:04,000`"). The captions were not sent to Gemini." }
            $pending = $null
        }
        if ($line -match '^\d+$') { $pending = $line; continue }
        if (-not $current) {
            throw "Video Scout could not read the captions: line $lineNo comes before any time line (such as `"00:00:01,000 --> 00:00:04,000`"). The captions were not sent to Gemini."
        }
        $current.Words.Add($line)
    }
    if ($current) {
        if ($null -ne $pending) { $current.Words.Add($pending) }
        $entries.Add($current)
    }
    $kept = New-Object System.Collections.Generic.List[object]
    foreach ($c in $entries) {
        $words = [regex]::Replace(($c.Words -join ' ').Trim(), '[ \t]+', ' ')
        if ($words) { $kept.Add([pscustomobject]@{ Start = $c.Start; End = $c.End; Text = $words }) }
    }
    $entries = $kept
    if ($entries.Count -eq 0) {
        throw 'Video Scout found no captions with words in the captions file. The captions were not sent to Gemini.'
    }

    # One caption on one line; a caption too long for one line goes over several, each with its times.
    $cues = New-Object System.Collections.Generic.List[string]
    foreach ($e in $entries) {
        $stamp = "[$(Format-CaptionTime $e.Start)-$(Format-CaptionTime $e.End)] "
        foreach ($piece in (Split-CaptionText -Text $e.Text -Max ($MaxLineChars - $stamp.Length))) {
            $cues.Add($stamp + $piece)
        }
    }

    $packed = $false
    $out = $cues
    if ($cues.Count -gt $MaxLines) {
        # Too many lines for the CLI: several captions on one line, in order, up to the line length.
        $packed = $true
        $out = New-Object System.Collections.Generic.List[string]
        $line = ''
        foreach ($cue in $cues) {
            if ($line -and ($line.Length + 1 + $cue.Length) -gt $MaxLineChars) { $out.Add($line); $line = '' }
            $line = if ($line) { "$line $cue" } else { $cue }
        }
        if ($line) { $out.Add($line) }
    }

    $first = Format-CaptionTime $entries[0].Start
    $last = Format-CaptionTime (($entries | Measure-Object -Property End -Maximum).Maximum)
    if ($out.Count -gt $MaxLines) {
        # The cut-off point: the last caption on the last line the CLI would read.
        $stop = [regex]::Matches($out[$MaxLines - 1], '\[\d{2,3}:\d{2}:\d{2}-(\d{2,3}:\d{2}:\d{2})\]')
        $stopAt = if ($stop.Count) { $stop[$stop.Count - 1].Groups[1].Value } else { 'an unknown point' }
        throw "Refusing: these captions are too long for the Gemini CLI to read whole. Even with several captions on each line they take $($out.Count) lines, and it reads only the first $($script:GeminiCliMaxLines) lines of a file, so the analysis would stop at $stopAt of a video that runs to $last. Pick a shorter video. The captions were not sent to Gemini."
    }

    $count = $entries.Count
    $noun = if ($count -eq 1) { 'caption' } else { 'captions' }
    $how = if ($packed) { 'several on each line, so the Gemini CLI reads them all' } else { 'one on each line' }
    [pscustomobject]@{
        Text         = ($out -join "`n")
        Lines        = $out.Count
        Captions     = $count
        Packed       = $packed
        FirstStart   = $first
        LastEnd      = $last
        CoverageLine = "Captions covered: $first to $last ($count $noun, $how)."
    }
}

function Assert-GeminiCliFileSize {
    <#
      Refuses, in plain words, a file the Gemini CLI would not attach (it then sends the prompt without
      it). Call it before the paid call. Returns the size in bytes.
    #>
    param([Parameter(Mandatory)][System.IO.FileInfo]$File)
    $File.Refresh()
    if (-not $File.Exists) { throw "Video Scout could not find '$($File.Name)' to check its size. Nothing was sent to Gemini." }
    $bytes = [int64]$File.Length
    if ($bytes -gt $script:GeminiCliMaxFileBytes) {
        # Rounded up, so a file just over the limit never reads as "20 MB".
        $mb = [Math]::Ceiling($bytes / 1MB * 10) / 10
        throw "Refusing: '$($File.Name)' is $mb MB, and the Gemini CLI attaches files only up to 20 MB (it would send the request without the file). Nothing was sent to Gemini. Use a shorter video, a transcript pass, or a YouTube link in video mode, which goes to Gemini without a download."
    }
    $bytes
}
