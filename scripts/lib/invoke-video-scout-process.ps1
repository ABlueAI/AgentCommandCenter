. (Join-Path $PSScriptRoot 'get-node-cli-arg.ps1')

function Get-VideoScoutProcessEnvironment {
    param([string]$WorkingDirectory)
    $environment = @{ TEMP = $WorkingDirectory; TMP = $WorkingDirectory; TMPDIR = $WorkingDirectory }
    $windows = [System.Environment]::GetFolderPath('Windows')
    if ($windows) { $environment.SystemRoot = $windows }
    return $environment
}

# The last $Max characters of a child's drained stderr: enough to tell why yt-dlp failed, never
# more. Pure, so its bound is tested without starting a process.
function Get-VideoScoutStandardErrorTail {
    param([AllowNull()][AllowEmptyString()][string]$Text, [int]$Max = 4000)
    if (-not $Text) { return '' }
    if ($Text.Length -gt $Max) { return $Text.Substring($Text.Length - $Max) }
    return $Text
}

# What the pane is given for a child's stderr: its tail, saying so when the start was cut, or a fixed
# note when the read didn't finish, so neither reads as "nothing went wrong". Pure, like the above.
function Format-VideoScoutStandardErrorTail {
    param([AllowNull()][AllowEmptyString()][string]$Text, [bool]$ReadFinished, [int]$Max = 4000)
    $tail = Get-VideoScoutStandardErrorTail -Text $Text -Max $Max
    if (-not $ReadFinished) {
        if (-not $tail) { return '(its stderr could not be read within 2 seconds of exit)' }
        return "(its stderr was still open 2 seconds after exit; the last of what came) $tail"
    }
    if ($Text -and $tail.Length -lt $Text.Length) { return "(stderr cut to its last $($tail.Length) characters) $tail" }
    return $tail
}

# One line of the Gemini CLI's stderr as a plain sentence for the pane, when it says a try failed, else
# ''. Only the try's number and the status are taken from it, never its words. The forms are the CLI's
# own (retryWithBackoff and logRetryAttempt in 0.49.0 and 0.73.0). "Attempt N failed: <words>" is its
# request-limit form; those words can run over more lines, so whether it tries again isn't known here.
function Get-GeminiRetryNotice {
    param([AllowNull()][AllowEmptyString()][string]$Line)
    if ($Line -cmatch 'Max attempts reached') { return '' }
    if ($Line -cmatch '^Attempt ([0-9]{1,3}) failed: ') {
        return "Google's Gemini service turned down try $($Matches[1]), often because of a limit on requests."
    }
    if ($Line -cnotmatch '^Attempt ([0-9]{1,3}) failed(?: with (?:status ([0-9]{3})|(429|5xx) error[^.]*))?\. Retrying') { return '' }
    $try = $Matches[1]
    $status = "$($Matches[2])$($Matches[3])"
    $why = if (-not $status) { "No answer from Google's Gemini service (if this goes on, check the internet connection)" }
        elseif ($status -eq '429') { 'Google is limiting requests to Gemini (status 429)' }
        elseif ($status -eq '503') { "Google's Gemini service is busy (status 503)" }
        else { "Google's Gemini service answered with an error (status $status)" }
    return "$why on try $try. The Gemini CLI waits and tries again by itself."
}

# Passes a child's stdout on as it comes and collects its stderr in $StandardError, while the pane is
# told what a quiet child is doing: each failed try, and every $QuietSeconds in which nothing came.
# The notices go to the host, never to the output, so they can't get into a saved report.
function Read-VideoScoutProcessWithNotices {
    param([System.Diagnostics.Process]$Process, [System.Text.StringBuilder]$StandardError, [ref]$ReadFinished, [double]$QuietSeconds)
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $quietSince = 0.0
    # GetResult, not .Result: a read that failed then throws, where PowerShell would give $null for the
    # property, which reads as the end of the output.
    $output = $Process.StandardOutput.ReadLineAsync()
    $errors = $Process.StandardError.ReadLineAsync()
    while ($null -ne $output) {
        $wait = [int][Math]::Max(0, ($quietSince + $QuietSeconds - $clock.Elapsed.TotalSeconds) * 1000)
        $tasks = [System.Threading.Tasks.Task[]]@(@($output, $errors) | Where-Object { $null -ne $_ })
        if ([System.Threading.Tasks.Task]::WaitAny($tasks, $wait) -lt 0) {
            $quietSince = $clock.Elapsed.TotalSeconds
            Write-Host "Still waiting for Gemini ($([int]$quietSince) seconds so far)." -ForegroundColor DarkCyan
            continue
        }
        if ($null -ne $errors -and $errors.IsCompleted) {
            $line = $errors.GetAwaiter().GetResult()
            if ($null -eq $line) { $errors = $null }
            else {
                [void]$StandardError.AppendLine($line)
                $notice = Get-GeminiRetryNotice -Line $line
                if ($notice) {
                    Write-Host $notice -ForegroundColor Yellow
                    $quietSince = $clock.Elapsed.TotalSeconds
                }
                $errors = $Process.StandardError.ReadLineAsync()
            }
        }
        if ($output.IsCompleted) {
            $line = $output.GetAwaiter().GetResult()
            if ($null -eq $line) { $output = $null }
            else {
                Write-Output $line
                $quietSince = $clock.Elapsed.TotalSeconds
                $output = $Process.StandardOutput.ReadLineAsync()
            }
        }
    }
    # stdout has ended: take the rest of stderr until it ends, at most 2 seconds past the child's exit,
    # so a helper of the child that keeps the pipe open can't hold the pane.
    $exited = $null
    while ($null -ne $errors) {
        if ($null -eq $exited -and $Process.HasExited) { $exited = $clock.Elapsed.TotalSeconds }
        if ($null -ne $exited -and $clock.Elapsed.TotalSeconds - $exited -gt 2) { break }
        if (-not $errors.Wait(100)) { continue }
        $line = $errors.GetAwaiter().GetResult()
        if ($null -eq $line) { $errors = $null }
        else {
            [void]$StandardError.AppendLine($line)
            $errors = $Process.StandardError.ReadLineAsync()
        }
    }
    $ReadFinished.Value = $null -eq $errors
}

function Invoke-VideoScoutProcess {
    param(
        [string]$Executable,
        [string[]]$Arguments,
        [string]$WorkingDirectory,
        [hashtable]$Environment,
        [ref]$ExitCode,
        [datetime]$Deadline = [datetime]::MaxValue,
        # Drain and drop the child's stderr instead of inheriting it. The metadata probe needs this:
        # inside a Windows PowerShell 5.1 background job, any stderr the child writes fails the
        # whole job ("The background process reported an error"), as `2>$null` used to prevent.
        [switch]$DiscardStandardError,
        # With -DiscardStandardError only: receives the last 4,000 characters of the drained stderr
        # once the child has exited, so the caller can tell why it failed. Never printed as is.
        [ref]$StandardErrorTail,
        # With -DiscardStandardError only, for the Gemini CLI: tell the pane every this many seconds that
        # it is still waiting, and each time Google's service makes the CLI try again. 0 says nothing.
        [double]$GeminiNoticeSeconds = 0
    )
    if (-not [System.IO.Path]::IsPathRooted($Executable) -or [IO.Path]::GetExtension($Executable) -ne '.exe') {
        throw 'Video Scout requires a native executable for this step. Launch refused.'
    }
    $withNotices = $GeminiNoticeSeconds -gt 0
    if ($withNotices -and (-not $DiscardStandardError -or $Deadline -ne [datetime]::MaxValue)) {
        throw 'Video Scout: -GeminiNoticeSeconds needs -DiscardStandardError and takes no deadline. Launch refused.'
    }
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $Executable
    $start.WorkingDirectory = $WorkingDirectory
    $start.UseShellExecute = $false
    # Every child gets its own stdin pipe, closed right after it starts (below), never the caller's.
    # Inside the duration probe's background job the inherited stdin is the job's own pipe, which
    # never closes: real yt-dlp.exe then printed nothing until the deadline (Blue's PC, 2026-12-02).
    # No caller sends input: yt-dlp and the Gemini CLI take everything from their arguments.
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    if ($DiscardStandardError) {
        $start.RedirectStandardError = $true
        $start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    }
    $start.EnvironmentVariables.Clear()
    foreach ($entry in $Environment.GetEnumerator()) { $start.EnvironmentVariables[$entry.Key] = $entry.Value }

    if ($start.PSObject.Properties['ArgumentList']) {
        foreach ($argument in $Arguments) { $start.ArgumentList.Add($argument) }
    }
    else {
        # .NET Framework exposes only the Windows process argument string. Quote each
        # argv element using the native CRT convention and pass it directly to CreateProcess.
        $start.Arguments = ($Arguments | ForEach-Object { '"' + (ConvertTo-NodeCliArg -Arg $_) + '"' }) -join ' '
    }
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $start
    $started = $false
    try {
        $started = $process.Start()
        if (-not $started) { throw 'Video Scout could not start its child process.' }
        # Nothing is ever written: closing the pipe gives the child end-of-file at once.
        $process.StandardInput.Close()
        # Read stderr asynchronously so a full stderr pipe can never block the child.
        $stderrRead = $null
        if ($withNotices) {
            $stderrLines = New-Object System.Text.StringBuilder
            $stderrFinished = $false
            Read-VideoScoutProcessWithNotices -Process $process -StandardError $stderrLines `
                -ReadFinished ([ref]$stderrFinished) -QuietSeconds $GeminiNoticeSeconds
            $process.WaitForExit()
        }
        elseif ($DiscardStandardError) { $stderrRead = $process.StandardError.ReadToEndAsync() }
        if ($withNotices) { <# read above #> }
        elseif ($Deadline -eq [datetime]::MaxValue) {
            while ($null -ne ($line = $process.StandardOutput.ReadLine())) { Write-Output $line }
            $process.WaitForExit()
        }
        else {
            while ($true) {
                $read = $process.StandardOutput.ReadLineAsync()
                $remaining = [Math]::Max(0, [int]($Deadline - [datetime]::UtcNow).TotalMilliseconds)
                if (-not $read.Wait($remaining)) { throw 'Video Scout metadata lookup timed out.' }
                if ($null -eq $read.Result) { break }
                Write-Output $read.Result
            }
            $remaining = [Math]::Max(0, [int]($Deadline - [datetime]::UtcNow).TotalMilliseconds)
            if (-not $process.WaitForExit($remaining)) { throw 'Video Scout metadata lookup timed out.' }
        }
        $ExitCode.Value = $process.ExitCode
        # The child has exited, so its stderr pipe is closed and the read finishes; the wait is a bound.
        if ($null -ne $StandardErrorTail -and $withNotices) {
            $StandardErrorTail.Value = Format-VideoScoutStandardErrorTail -Text $stderrLines.ToString() -ReadFinished $stderrFinished
        }
        elseif ($null -ne $StandardErrorTail -and $null -ne $stderrRead) {
            $readFinished = $stderrRead.Wait(2000)
            $stderrText = if ($readFinished) { [string]$stderrRead.Result } else { '' }
            $StandardErrorTail.Value = Format-VideoScoutStandardErrorTail -Text $stderrText -ReadFinished $readFinished
        }
    }
    finally {
        try {
            if ($started -and -not $process.HasExited) { $process.Kill() }
        }
        finally { $process.Dispose() }
    }
}
