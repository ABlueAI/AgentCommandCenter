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
    if (-not $ReadFinished) { return '(its stderr could not be read within 2 seconds of exit)' }
    $tail = Get-VideoScoutStandardErrorTail -Text $Text -Max $Max
    if ($Text -and $tail.Length -lt $Text.Length) { return "(stderr cut to its last $($tail.Length) characters) $tail" }
    return $tail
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
        [ref]$StandardErrorTail
    )
    if (-not [System.IO.Path]::IsPathRooted($Executable) -or [IO.Path]::GetExtension($Executable) -ne '.exe') {
        throw 'Video Scout requires a native executable for this step. Launch refused.'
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
        if ($DiscardStandardError) { $stderrRead = $process.StandardError.ReadToEndAsync() }
        if ($Deadline -eq [datetime]::MaxValue) {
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
        if ($null -ne $StandardErrorTail -and $null -ne $stderrRead) {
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
