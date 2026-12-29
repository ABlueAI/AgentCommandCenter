<#
.SYNOPSIS
  Video Scout's Gemini CLI route: did the Gemini CLI really send the file Mako attached?
.DESCRIPTION
  From version 0.70.0 on, the Gemini CLI leaves an audio file named with @ out of its request, says
  nothing and exits 0, so its answer is about a sound it never got (seen with 0.73.0 and 0.74.1;
  0.49.0 and 0.68.0 send it). Mako would then save that answer as a report.

  The CLI keeps a record of its conversation in its own profile, one JSON object a line. The profile is
  new for every run (feed-gemini.ps1), so a record in it is this run's. In the user's message there,
  the attached file stands between the two markers below. Only what is found there proves it was sent:
  the file's bytes for audio and video, the captions' block tag (UNTRUSTED-...) for a transcript.
  Mako's own prompt without any marker means the CLI never looked at the file: left out too. Anything
  else is 'unknown', never 'sent'.

  The lines are searched as raw text, not parsed: one holds the whole file, up to 27 MB. That is safe,
  because inside a JSON string every quote is escaped, so no caption or answer can hold these patterns.
#>
function Get-GeminiAttachmentState {
    # 'left-out' | 'sent' | 'unknown' (no record, or none that proves either)
    param(
        [Parameter(Mandatory)][string]$GeminiHome,
        [Parameter(Mandatory)][ValidateSet('transcript', 'audio', 'video')][string]$Mode,
        [Parameter(Mandatory)][string]$FileName
    )
    $ordinal = [StringComparison]::Ordinal
    $proof = if ($Mode -eq 'transcript') { 'UNTRUSTED-' } else { '"inlineData":{' }
    try {
        $chats = Join-Path $GeminiHome '.gemini\tmp'
        if (-not (Test-Path -LiteralPath $chats -PathType Container)) { return 'unknown' }
        $state = 'unknown'
        foreach ($file in @(Get-ChildItem -LiteralPath $chats -Recurse -File -Filter 'session-*.jsonl' -ErrorAction Stop)) {
            foreach ($line in [IO.File]::ReadLines($file.FullName)) {
                $from = $line.IndexOf('--- Content from referenced files ---', $ordinal)
                $user = $line.IndexOf('"type":"user"', $ordinal)
                if ($from -lt 0) {
                    if ($user -ge 0 -and $state -eq 'unknown' -and $line.IndexOf("@$FileName", $user, $ordinal) -ge 0) { $state = 'left-out' }
                    continue
                }
                if ($user -lt 0 -or $user -gt $from) { continue }
                if ($line.IndexOf('"text":"No files matching the criteria were found or all were skipped."', $from, $ordinal) -ge 0) { return 'left-out' }
                $to = $line.IndexOf('--- End of content ---', $from, $ordinal)
                if ($to -lt 0) { continue }
                if ($line.IndexOf($proof, $from, $to - $from, $ordinal) -ge 0) { $state = 'sent' }
                elseif ($state -eq 'left-out') { $state = 'unknown' }
            }
        }
        return $state
    }
    catch {
        # A record that can't be read proves nothing. The caller says so to Blue.
        return 'unknown'
    }
}
