<#
.SYNOPSIS
  The IO half of the mode-aware duration guard: locate yt-dlp, run a metadata-only probe (no
  download), and turn the probe + the pure Resolve-DurationGuard decision into an allow/throw.
.DESCRIPTION
  These functions were extracted OUT of feed-gemini.ps1 so they can be dot-sourced and unit-tested
  WITHOUT executing the whole script (Reviewer finding 1: the SDK-route enforcement was previously
  untested). The pure decision logic lives next door in get-duration-guard.ps1, which this file
  dot-sources; see invoke-duration-probe.Tests.ps1 for the probe-parsing / timeout / fault / override
  tests and feed-gemini.Tests.ps1 for the end-to-end SDK-route refusal proof.

  P13: Assert-DurationGuard no longer reads ANYTHING from its caller's scope. -ProbeTimeoutSec and
  -MaxDurationSeconds are explicit parameters (with fail-safe defaults: 60s probe timeout, 0 = no
  override); because they are declared parameters, PowerShell's dynamic scoping can never fall
  through to a similarly named caller variable -- the local always exists. Every caller passes both
  explicitly; invoke-duration-probe.Tests.ps1 proves ambient variables are ignored.
#>

. (Join-Path $PSScriptRoot 'get-duration-guard.ps1')
. (Join-Path $PSScriptRoot 'invoke-video-scout-process.ps1')

# yt-dlp's own words when a video needs a signed-in account. Its extractors call
# raise_login_required, which appends a hint naming --cookies (yt-dlp 2026.12.06,
# yt_dlp/extractor/common.py _login_hint); its X extractor also words two cases itself
# ("NSFW tweet requires authentication", "You are not authorized to view this protected tweet").
# Video Scout never passes cookies or credentials, so such a video is refused, not retried.
# YouTube's bot check also names --cookies, but there the fix is updating yt-dlp (the Claude route
# says so, claude-video-scout.js ytDlpRefusal), so it is not reported as a sign-in.
function Test-YtDlpSignInRequired {
    param([AllowNull()][AllowEmptyString()][string]$StandardError)
    if (-not $StandardError) { return $false }
    if ($StandardError -match '(?i)confirm you.?re not a bot') { return $false }
    return ($StandardError -match '(?i)--cookies|requires authentication|not authorized to view')
}

# The one line the probe job prints instead of throwing when yt-dlp says the video needs a sign-in.
function Get-VideoScoutSignInMarker { 'MAKO-PROBE:SIGN-IN-REQUIRED' }

function Get-SignInRefusalMessage {
    "Refusing: this video can only be watched when signed in (for example an X post marked as " +
    "sensitive, or one from a protected account). Video Scout never signs in or passes cookies, so " +
    "it cannot read it. Use a video anyone can watch without signing in."
}

# Get-Command gives every match on PATH. Without "-First 1" a program installed twice became two paths
# joined by a space, which Windows can't start (found by app\e2e\real-gemini-video-scout.js).
function Get-YtDlpPath {
    $p = Get-Command yt-dlp -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if (-not $p) { throw "yt-dlp not found on PATH. Restart your terminal after install, or run: winget install yt-dlp.yt-dlp" }
    return $p
}

# Match the normal download environment for the metadata-only child as well.
function Invoke-VideoScoutDownload {
    param([string]$Executable, [string]$WorkingDirectory, [string[]]$Arguments, [ref]$ExitCode,
        [datetime]$Deadline = [datetime]::MaxValue, [switch]$DiscardStandardError, [ref]$StandardErrorTail)
    $flags = @('--ignore-config', '--no-plugin-dirs', '--no-cache-dir')
    $deno = Get-Command deno.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if ($deno) { $flags += @('--js-runtimes', "deno:$deno") }
    $ffmpeg = Get-Command ffmpeg.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    if ($ffmpeg) { $flags += @('--ffmpeg-location', $ffmpeg) }
    # Passed on only when given: a [ref] parameter can't be bound to $null.
    $tail = @{}
    if ($null -ne $StandardErrorTail) { $tail.StandardErrorTail = $StandardErrorTail }
    Invoke-VideoScoutProcess -Executable $Executable -WorkingDirectory $WorkingDirectory `
        -Arguments ($flags + $Arguments) -Environment (Get-VideoScoutProcessEnvironment $WorkingDirectory) -ExitCode $ExitCode -Deadline $Deadline `
        -DiscardStandardError:$DiscardStandardError @tail
}

# Metadata-only probe (NO download): returns duration (int or $null) + is_live, bounded by a hard
# timeout. Runs yt-dlp in a background job so the timeout is enforceable. Fail-closed in three ways:
#   - a timeout               -> TimedOut=$true, Duration=$null
#   - any PS-level fault       -> Duration=$null (structured, never a raw error; Reviewer finding 3)
#   - a fractional duration    -> ceil to the next whole second (Reviewer finding 4)
#   - a non-positive/garbage   -> Duration=$null i.e. UNKNOWN, so a "0" can never pass the size gate
# `--` precedes the URL so a URL beginning with '-' can't be parsed as a yt-dlp flag (finding 7).
function Invoke-DurationProbe {
    param([string]$YtDlp, [string]$Url, [int]$TimeoutSec, [string]$WorkingDirectory)
    try {
        $probeLibrary = Join-Path $PSScriptRoot 'invoke-duration-probe.ps1'
        $deadline = [datetime]::UtcNow.AddSeconds($TimeoutSec)
        $job = Start-Job -ScriptBlock {
            param($library, $exe, $u, $cwd, $deadline)
            $ErrorActionPreference = 'Stop'
            . $library
            $code = 0
            $stderrTail = ''
            $probeArgs = @('--no-playlist', '--simulate', '--no-warnings', '--print', '%(duration)s|%(is_live)s', '--', $u)
            Invoke-VideoScoutDownload -Executable $exe -WorkingDirectory $cwd -Arguments $probeArgs -ExitCode ([ref]$code) -Deadline $deadline -DiscardStandardError -StandardErrorTail ([ref]$stderrTail)
            if ($code -ne 0) {
                # A video that needs a sign-in gets its own refusal; yt-dlp's text itself is never shown.
                if (Test-YtDlpSignInRequired $stderrTail) { Get-VideoScoutSignInMarker; return }
                throw "yt-dlp metadata lookup exited with code $code."
            }
        } -ArgumentList $probeLibrary, $YtDlp, $Url, $WorkingDirectory, $deadline
        $finished = Wait-Job $job -Timeout $TimeoutSec
        if (-not $finished) {
            try { Stop-Job $job -ErrorAction Stop }
            finally { Remove-Job $job -Force -ErrorAction Stop }
            return [PSCustomObject]@{ TimedOut = $true; Duration = $null; IsLive = $false; SignInRequired = $false }
        }
        try { $out = Receive-Job $job -ErrorAction Stop }
        finally { Remove-Job $job -Force }
        $signIn = @($out | Where-Object { [string]$_ -eq (Get-VideoScoutSignInMarker) }).Count -gt 0
        $line = ($out | Where-Object { $_ -match '\|' } | Select-Object -First 1)
        $dur = $null; $isLive = $false
        if ($line) {
            $parts = ([string]$line) -split '\|'
            # Accept an integer OR decimal ('%(duration)s' can print e.g. 212.0); ceil to whole
            # seconds, then treat <= 0 (and any non-numeric) as UNKNOWN -> $null. This closes the one
            # real fail-open seam: a reported 0 would otherwise satisfy the `-gt limit` check.
            if ($parts[0] -match '^\d+(\.\d+)?$') {
                $ceiled = [int][math]::Ceiling([double]::Parse($parts[0], [Globalization.CultureInfo]::InvariantCulture))
                if ($ceiled -gt 0) { $dur = $ceiled }
            }
            $isLive = ($parts.Count -gt 1 -and $parts[1].Trim() -eq 'True')
        }
        return [PSCustomObject]@{ TimedOut = $false; Duration = $dur; IsLive = $isLive; SignInRequired = $signIn }
    }
    catch {
        # ANY probe fault (job spawn failure, Receive-Job error, an unexpected parse throw) surfaces
        # as the guard's own "could not determine the duration" refusal downstream -- never a raw PS
        # error and never a silent pass. Fail closed: Duration=$null => Resolve => unknown-duration.
        # P13: no longer SILENT -- one bounded diagnostic line first, so "the probe itself broke" is
        # distinguishable from "the source is private/unavailable". Sanitized (control chars
        # collapsed so a crafted message cannot forge extra lines) and length-capped; only the
        # exception MESSAGE -- never a stack trace, command line, environment, or response body.
        $reason = ('' + $_.Exception.Message) -replace '[\x00-\x1f\x7f]+', ' '
        if ($reason.Length -gt 200) { $reason = $reason.Substring(0, 200) + '...(truncated)' }
        Write-Host "Duration guard: the duration probe itself failed (refusing fail-closed): $reason" -ForegroundColor Yellow
        return [PSCustomObject]@{ TimedOut = $false; Duration = $null; IsLive = $false; SignInRequired = $false }
    }
}

# Probe + decide + (on refusal) throw. Returns the guard result so the caller can hand the resolved
# limit to the SUBORDINATE --match-filter backstop on the download path. Fails closed on any probe
# problem. P13: -ProbeTimeoutSec and -MaxDurationSeconds (0 = unset) are EXPLICIT parameters --
# declared locals mean dynamic scoping can never silently pick up caller variables of the same name.
function Assert-DurationGuard {
    param([Parameter(Mandatory)][string]$Url, [Parameter(Mandatory)][string]$GuardMode,
        [int]$ProbeTimeoutSec = 60, [int]$MaxDurationSeconds = 0, [string]$WorkingDirectory,
        [switch]$HasRange, [int]$RangeStart = 0, [int]$RangeEnd = 0,
        # V4: a multi-slice run gates on the AGGREGATE of its already-validated slice set against a
        # FIXED cap. Passed through to the pure decision layer, which owns the cost decision (and
        # refuses an accompanying override outright rather than applying or silently ignoring it).
        [switch]$HasMultiSlice, [int]$SliceCount = 0, [int]$AggregateSeconds = 0)
    $ytdlpProbe = Get-YtDlpPath
    Write-Host "Duration guard: probing metadata (timeout ${ProbeTimeoutSec}s)..." -ForegroundColor DarkCyan
    $probe = Invoke-DurationProbe -YtDlp $ytdlpProbe -Url $Url -TimeoutSec $ProbeTimeoutSec -WorkingDirectory $WorkingDirectory
    # Before the duration decision: "unknown duration" would be true but would not say why.
    if ($probe.PSObject.Properties['SignInRequired'] -and $probe.SignInRequired) {
        Write-Host 'Duration guard: yt-dlp says this video needs a signed-in account -> REFUSED' -ForegroundColor DarkCyan
        throw (Get-SignInRefusalMessage)
    }
    $override = if ($MaxDurationSeconds -gt 0) { [Nullable[int]]$MaxDurationSeconds } else { $null }
    $guard = Resolve-DurationGuard -Mode $GuardMode -HasRange:$HasRange -StartOffset $RangeStart -EndOffset $RangeEnd `
        -DurationSeconds $probe.Duration -IsLive:$probe.IsLive -ProbeTimedOut:$probe.TimedOut -MaxDurationOverride $override `
        -HasMultiSlice:$HasMultiSlice -SliceCount $SliceCount -AggregateSeconds $AggregateSeconds
    if ($guard.OverrideUsed) {
        Write-Host "Duration guard: -MaxDurationSeconds=$MaxDurationSeconds override applied (mode=$GuardMode, gate=$($guard.MeasuredKind), limit=$($guard.Limit)s)." -ForegroundColor Yellow
    }
    Write-Host ("Duration guard: mode={0} gate={1} measured={2} limit={3}s -> {4}" -f $GuardMode, $guard.MeasuredKind, $guard.Measured, $guard.Limit, $(if ($guard.Allowed) { 'OK' } else { 'REFUSED' })) -ForegroundColor DarkCyan
    if (-not $guard.Allowed) { throw $guard.Message }
    return $guard
}
