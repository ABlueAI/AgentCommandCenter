<#
.SYNOPSIS
  Download a video/link with yt-dlp and feed it straight to the Gemini CLI.
.DESCRIPTION
  One command to turn a URL into agent context. Pick a mode:
    transcript  (default) - grabs auto-subtitles as .srt  (cheapest; text only)
    audio                  - extracts .mp3                  (tone/speech matters)
    video                  - downloads the .mp4 <=720p      (visuals matter)
  Files land in D:\Gemini_Video_Review\downloads (or override with -OutDir) with
  --restrict-filenames so the names are space-free and safe to pass to Gemini's
  @file references. Unless -NoFeed is set,
  the downloaded file is then handed to `gemini -p` with a default (or -Prompt) brief.
.EXAMPLE
  .\feed-gemini.ps1 "https://youtu.be/XYZ"
.EXAMPLE
  .\feed-gemini.ps1 "https://youtu.be/XYZ" -Mode video -Prompt "What UI patterns appear?"
.EXAMPLE
  .\feed-gemini.ps1 "https://youtu.be/XYZ" -Mode audio -NoFeed   # just download
.EXAMPLE
  .\feed-gemini.ps1 "https://youtu.be/XYZ" -VideoScout -Model gemini-2.5-pro -MediaResolution HIGH
.EXAMPLE
  .\feed-gemini.ps1 "https://youtu.be/XYZ" -VideoScout -Mode transcript   # cheap text-only pass
#>
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Url,
    [ValidateSet('transcript', 'audio', 'video')][string]$Mode = 'transcript',
    [string]$Prompt,
    [string]$OutDir = 'D:\Gemini_Video_Review\downloads',
    [string]$Lang = 'en',
    # Gemini CLI model (`-m`). Default is the cheapest vision-capable tier. See
    # lib/get-gemini-launch-config.ps1 for the full model/resolution-vs-download-resolution note.
    [string]$Model = 'gemini-2.5-flash-lite',
    # Intended per-request token-cost tier for image/video frames (LOW/MEDIUM/HIGH). NOTE: the
    # installed Gemini CLI has no flag or settings.json key for this on the -p path yet, so this
    # is currently logged (and validated) but not sent to the CLI -- see the warning printed at
    # launch and lib/get-gemini-launch-config.ps1 for why, and the closest available alternatives.
    [ValidateSet('LOW', 'MEDIUM', 'HIGH')][string]$MediaResolution = 'MEDIUM',
    # Optional slice bounds in whole seconds, SDK (YouTube) route only: analyze just
    # [StartOffset, EndOffset] of the video. Billing scales to the slice (proven ~81% cheaper for
    # 2min of a 10min video). Both must be given together, EndOffset strictly after StartOffset, and
    # the run must resolve to the SDK route; ANY violation REFUSES the run (throws) rather than
    # silently analyzing (and billing for) the whole video. The New-Agent modal exposes these via a
    # range picker (app/renderer) that validates first; this script re-enforces independently since
    # it is a documented standalone entry point.
    [ValidateRange(0, 86400)][int]$StartOffset = -1,
    [ValidateRange(0, 86400)][int]$EndOffset = -1,
    # V4 bounded multi-slice, SDK (YouTube) route only: a JSON array of 2-8 exact
    # {startOffset, endOffset} objects analyzed as ONE request carrying N ordered media parts.
    # Bounded at 2048 UTF-16 units and fully re-validated here (shape, exact keys, count, integer
    # bounds, chronological non-overlap, FIXED 1800s aggregate cap) via
    # lib/get-video-scout-slice-ranges.ps1 -- this script is a documented standalone entry point, so
    # it never assumes the app validated first. MUTUALLY EXCLUSIVE with -StartOffset/-EndOffset, and
    # -MaxDurationSeconds may not accompany it (the aggregate cap is fixed). ANY violation REFUSES
    # the run (throws) rather than silently analyzing (and billing for) a different scope.
    [string]$SliceRangesJson,
    # (?) Explicit override of the mode-aware duration limit, in whole seconds. No silent bypass: when
    # provided it REPLACES the applicable limit (the source cap, or the range-slice cap) and is logged
    # at run time. ValidateRange starts at 1 so an EXPLICIT `-MaxDurationSeconds 0` is rejected at bind
    # time (0 is not a meaningful cap -- it would refuse everything); the unbound DEFAULT stays 0,
    # which validation does not touch, and means "unset -> use the per-mode defaults in
    # lib/get-duration-guard.ps1". (Reviewer finding 5: kill the ambiguous explicit-0 sentinel.)
    # P13: ceiling lowered 86400 -> 14400 (four hours, matching the largest per-mode default). An
    # override is a per-run bump, not a way to point the paid pipeline at a day-long source;
    # anything above 4h is rejected at bind time, before any probe or provider operation.
    [ValidateRange(1, 14400)][int]$MaxDurationSeconds = 0,
    # V5b1: MAIN-issued run ID for an app launch. When passed, the run directory is created from this
    # exact validated ID as a direct child of the fixed downloads root (never generated here, never
    # derived from terminal output). When omitted (direct standalone script use outside the app), the
    # existing PowerShell-generated fallback applies -- byte-compatible shape, unchanged behavior. The
    # renderer never supplies this: main.js generates it and passes it as this discrete argument.
    [string]$RunId,
    # V3a: optional pre-analysis focus/instructions. AUGMENTS (never replaces) the mode's default brief
    # and never creates a second provider request or bypasses a cost/duration guard. Re-validated here
    # INDEPENDENTLY (this is a documented standalone entry point) via lib/get-analysis-focus.ps1:
    # normalized (CRLF/CR/LF/tab -> space, trimmed), max 2000 chars (never truncated), C0/DEL rejected;
    # blank/absent leaves the default brief unchanged. The app passes it as ONE discrete argument, so
    # shell-metacharacter-shaped content stays literal prompt DATA (nothing builds a shell string).
    [string]$AnalysisFocus,
    [switch]$NoFeed,
    [switch]$VideoScout
)
$ErrorActionPreference = "Stop"

foreach ($value in @{ Url = $Url; OutDir = $OutDir; Model = $Model; Lang = $Lang; Prompt = $Prompt }.GetEnumerator()) {
    if ($value.Value -and ([string]$value.Value).TrimStart().StartsWith('-')) {
        throw "Video Scout -$($value.Key) must not start with a dash. Launch refused."
    }
}
# Standalone callers cross the same video-link boundary as the Mako launch dialog. Keep this list
# equal to app/main.js VIDEO_HOSTS (app/renderer/video-url-check.test.js checks it). \A and \z, not
# ^ and $: .NET's $ also matches before a trailing newline.
$videoHosts = @('youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be',
    'vimeo.com', 'www.vimeo.com', 'player.vimeo.com',
    'x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com')
$parsedUrl = $null
if ($Url.Length -gt 2048 -or $Url -cnotmatch '\Ahttps?://[^\s"\\$\x00-\x1f\x60\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+\z' -or
    -not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$parsedUrl) -or
    $parsedUrl.AbsoluteUri.Length -gt 2048 -or $parsedUrl.UserInfo -or -not $parsedUrl.IsDefaultPort -or $parsedUrl.IdnHost -notin $videoHosts) {
    throw 'Video Scout -Url must be a public YouTube, Vimeo or X link without credentials or a custom port.'
}
if ($Model -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\z') {
    throw 'Video Scout -Model must be a valid model ID.'
}
if ($Lang -notmatch '\A[^\s\x00-\x1f\x7f-\x9f]{1,128}\z') {
    throw 'Video Scout -Lang must be a nonempty subtitle language selector.'
}
if ($PSBoundParameters.ContainsKey('RunId')) {
    . (Join-Path $PSScriptRoot 'lib/get-video-scout-run-dir.ps1')
    if (-not (Test-VideoScoutRunId -RunId $RunId)) { throw 'Video Scout -RunId is invalid.' }
}
$MediaResolution = $MediaResolution.ToUpperInvariant()
$OutDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)

# --- section-scoping offset validation: REFUSE, never silently downgrade ------------------------
# Invariant (mirrors app/video-scout-args.js and the main-process refusal in app/main.js): a caller
# who asked for a [StartOffset, EndOffset] slice must NEVER be silently downgraded to -- and billed
# for -- a whole-video analysis. Offsets ride videoMetadata into generateContent, which exists only
# on the SDK/YouTube route, so they require -VideoScout and are re-checked against the resolved
# route below (the route backstop). These pairing/order/entry-point checks are route-independent,
# so they run first and fail fast. feed-gemini.ps1 is a documented standalone entry point, so this
# must hold on its own -- not only when the app validated first.
$haveStart = $PSBoundParameters.ContainsKey('StartOffset')
$haveEnd   = $PSBoundParameters.ContainsKey('EndOffset')
if ($haveStart -xor $haveEnd) {
    throw "Both -StartOffset and -EndOffset are required to analyze a slice; a lone offset is refused (the whole video is NOT analyzed as a fallback). Pass both, or neither."
}
if ($haveStart -and ($EndOffset -le $StartOffset)) {
    throw "-EndOffset ($EndOffset s) must be strictly greater than -StartOffset ($StartOffset s)."
}
if ($haveStart -and -not $VideoScout) {
    throw "A time range (-StartOffset/-EndOffset) is only valid with -VideoScout on the SDK/YouTube route. Remove the offsets, or add -VideoScout with a YouTube URL in video mode."
}

# --- V4 bounded multi-slice: validate INDEPENDENTLY, before any spend ----------------------------
# Route-independent checks run here with the other free validations (nothing has been downloaded,
# probed, or submitted yet). The full contract -- 2048-unit bound before parsing, JSON array shape,
# exact per-entry keys, 2-8 count, integer 0..86400 offsets, end > start, chronological
# non-overlap in the GIVEN order, and the fixed 1800s aggregate -- lives in the pure helper, which
# THROWS a bounded message on any violation. $sliceSet stays $null when no slices were requested,
# which leaves every existing whole-video / single-slice path byte-for-byte unchanged.
. (Join-Path $PSScriptRoot 'lib\get-video-scout-slice-ranges.ps1')
$haveSlices = $PSBoundParameters.ContainsKey('SliceRangesJson')
if ($haveSlices -and $haveStart) {
    throw "-SliceRangesJson and -StartOffset/-EndOffset are mutually exclusive: pass a multi-slice set OR a single range, never both."
}
if ($haveSlices -and -not $VideoScout) {
    throw "Time slices (-SliceRangesJson) are only valid with -VideoScout on the SDK/YouTube route. Remove the slices, or add -VideoScout with a YouTube URL in video mode."
}
if ($haveSlices) {
    # An override may not raise or obscure the fixed multi-slice aggregate cap -- refuse visibly
    # rather than silently ignoring a value the caller believes is in force.
    Assert-MultiSliceOverrideAllowed -MaxDurationSeconds $MaxDurationSeconds
}
$sliceSet = Get-VideoScoutSliceRangeSet -SliceRangesJson $SliceRangesJson -Provided:$haveSlices

# --- V3a pre-analysis focus: normalize + validate INDEPENDENTLY, before any spend ----------------
# Route-independent, so it runs here with the other free validations (throws on an explicit invalid
# value: too long, or a forbidden control character). $normalizedFocus is $null when the focus is
# absent/blank, which leaves every default brief below unchanged. Only a character COUNT is ever
# logged at the compose sites; the focus text is never written to the run log.
. (Join-Path $PSScriptRoot 'lib\get-analysis-focus.ps1')
$normalizedFocus = Get-NormalizedAnalysisFocus -Focus $AnalysisFocus

# --- pre-flight duration guard machinery ---------------------------------------------------------
# ORDERING (load-bearing): the probe/guard functions are dot-sourced here but INVOKED only later, at
# the call sites tagged "Duration guard" -- and every one of those sites runs AFTER the offset
# validation just above (and, on the SDK route, after the route backstop). The probe must never be
# the first thing to touch unvalidated offsets, or it would become the code path that first trusts
# raw input. The IO (Get-YtDlpPath / Invoke-DurationProbe / Assert-DurationGuard) lives in
# lib/invoke-duration-probe.ps1 -- extracted so it is loadable + unit-testable without running this
# script (see invoke-duration-probe.Tests.ps1); it dot-sources the pure decision logic in
# lib/get-duration-guard.ps1, so Resolve-DurationGuard / Resolve-NoFileMessage are available here too.
# P13: Assert-DurationGuard takes -ProbeTimeoutSec and -MaxDurationSeconds as EXPLICIT parameters;
# both call sites below pass them (no ambient caller-scope reads remain).
. (Join-Path $PSScriptRoot 'lib\invoke-duration-probe.ps1')
$ProbeTimeoutSec = 60   # (?) hard cap on the metadata probe; a hung/slow probe REFUSES, never proceeds.

# Resolve + log the model/media-resolution launch config first, before any download happens, so
# every run records what tier it used at the top of the Logs tab output.
. (Join-Path $PSScriptRoot 'lib\get-gemini-launch-config.ps1')
. (Join-Path $PSScriptRoot 'lib\get-node-cli-arg.ps1')
# V5a per-run manifest: every ACCEPTED launch (past the free validations above) creates its run
# directory with a versioned manifest.json inside, updated atomically at every terminal path.
. (Join-Path $PSScriptRoot 'lib\write-video-scout-manifest.ps1')
# V5c1: the shared media-ownership recorder. A downloaded artifact is recorded (state='present') into
# the run's schema-v2 manifest BEFORE analysis, from the run's OWN resolved output file only. This
# module deletes/moves/repairs nothing (V5c1 is non-destructive; deletion is the separate V5c2).
. (Join-Path $PSScriptRoot 'lib\record-video-scout-media.ps1')
# V5b1 report artifacts: the bounded streaming collector (get-bounded-report.ps1) captures provider
# stdout without ever accumulating the whole stream, and the create-only atomic writer
# (write-video-scout-report.ps1) persists analysis-output.txt BEFORE the manifest is completed.
. (Join-Path $PSScriptRoot 'lib\get-bounded-report.ps1')
. (Join-Path $PSScriptRoot 'lib\write-video-scout-report.ps1')
# The fixed, repository-owned policy denies model tools on both Gemini CLI launch paths.
. (Join-Path $PSScriptRoot 'lib\get-video-scout-gemini-policy.ps1')
# Whether the Gemini CLI asks the model Blue chose: checked by version first, then in its own record.
. (Join-Path $PSScriptRoot 'lib\get-gemini-answer-model.ps1')
# V5c2a: automatic successful-run media cleanup. ONLY after a run is durably completed with a persisted
# report does this delete that run's OWN manifest-owned media (from the validated manifest, never a
# scan). It is TOTAL (never throws) and non-destructive to reports/manifests/directories/history.
. (Join-Path $PSScriptRoot 'lib\cleanup-video-scout-media.ps1')
# The Gemini CLI's file limits: captions fitted into the 2,000 lines it reads of a file, and the
# 20 MB it attaches, checked before the paid call (lib/compact-captions.ps1).
. (Join-Path $PSScriptRoot 'lib\compact-captions.ps1')
# Whether the Gemini CLI sent the file it was given, read from its own record after the run.
. (Join-Path $PSScriptRoot 'lib\get-gemini-attachment-state.ps1')
# V5b1 content acceptance (FAIL 2): PS 5.1 decodes a native process's stdout bytes using
# [Console]::OutputEncoding, which in the app PTY is the legacy OEM code page -- so UTF-8 provider
# output (en/em dashes, etc.) arrived mojibaked. This helper is the single source of truth for the
# UTF-8 (no BOM) encoding scoped around each native capture below (see get-native-output-encoding.ps1).
. (Join-Path $PSScriptRoot 'lib\get-native-output-encoding.ps1')
# Manifest truth: record the mode the caller EXPLICITLY requested separately from the mode actually
# applied -- bare -VideoScout defaults $Mode to 'video' below, and the manifest must not claim the
# caller asked for what a default chose. $null = -Mode was not passed.
$RequestedModeForManifest = if ($PSBoundParameters.ContainsKey('Mode')) { $Mode } else { $null }

# --- V4Q effective model resolution --------------------------------------------------------------
# An EXPLICIT -Model always wins exactly as given. With -Model omitted, a BOUNDED SLICE SCOPE
# (scalar range or multipart set) defaults to Pro; everything else -- whole video, transcript,
# audio -- keeps the economy default. $haveStart/$haveSlices/$sliceSet were all resolved above in
# the free-validation block, so this runs BEFORE the launch-config log line, the run directory, the
# manifest, the endpoint, the request body, and the usage line: all of them read one resolved value
# and structurally cannot disagree.
#
# Route safety: slices/offsets already require -VideoScout (refused above) and are refused again on
# any non-SDK route at the backstop below, BEFORE anything is downloaded or submitted. So this can
# never select Pro for a CLI download path.
#
# The app never relies on this default: app/video-scout-args.js serializes every validated model
# selection explicitly, including gemini-2.5-flash-lite, so an explicit Lite choice can never be
# re-read here as "omitted" and silently upgraded to Pro. Omitted-model resolution exists for direct
# PowerShell/SDK callers only.
$ModelWasExplicit = $PSBoundParameters.ContainsKey('Model')
$V4QEffectiveSliceCount = if ($haveSlices) { $sliceSet.Count } elseif ($haveStart) { 1 } else { 0 }
if (-not $ModelWasExplicit -and $V4QEffectiveSliceCount -ge 1) {
    $Model = 'gemini-2.5-pro'
    Write-Host "Model policy: bounded sliced video defaults to $Model (no -Model was supplied)." -ForegroundColor DarkCyan
}

# V4Q: the independent PowerShell-side verification of a rejected-response diagnostic, plus the
# PowerShell copies of the diagnostic bounds and the closed quality-failure-code allowlist. The
# parent process never trusts node's self-reported artifact metadata.
. (Join-Path $PSScriptRoot 'lib\get-video-scout-diagnostic-artifact.ps1')

$launchConfig = Resolve-GeminiLaunchConfig -Model $Model -MediaResolution $MediaResolution
Write-Host $launchConfig.LogLine -ForegroundColor DarkCyan
Write-Warning $launchConfig.Warning

# Video-scout: default to full video mode, but respect an explicitly passed -Mode so the app's
# launcher (or a CLI caller) can choose a cheaper transcript/audio-only pass. Bare `-VideoScout`
# with no -Mode keeps the historical behavior (full visual analysis) so existing invocations are
# unchanged. The forensic-analyst brief from prompts/video-scout-analysis.md only applies in video
# mode -- it instructs analyzing the visual stream and on-screen text, which don't exist in an
# .srt/.mp3, so transcript/audio runs fall through to the per-mode default briefs below instead.
if ($VideoScout) {
    if (-not $PSBoundParameters.ContainsKey('Mode')) { $Mode = 'video' }
    Write-Host "Video-scout analysis mode: $Mode $(if ($Mode -eq 'video') { '(full visual analysis -- highest token cost)' } else { '(no visual tokens -- cheaper pass)' })" -ForegroundColor DarkCyan

    # --- route: SDK (YouTube direct) vs CLI (yt-dlp download + attach) ----------------------
    # YouTube URLs in video mode skip the download entirely: the Gemini API ingests the URL as a
    # fileData.fileUri part. This dodges the CLI's 20MB inline-attach cap (which every real 720p
    # video exceeds -- the CLI then silently sends the prompt WITHOUT the video) and makes
    # -MediaResolution actually take effect. Everything else falls through to the CLI path below,
    # which is unchanged. See lib/get-video-source-route.ps1 for the exact rules.
    . (Join-Path $PSScriptRoot 'lib\get-video-source-route.ps1')
    $sourceRoute = Resolve-VideoSourceRoute -Url $Url -Mode $Mode -NoFeed:$NoFeed
    Write-Host "Video-scout route: $($sourceRoute.Route.ToUpper()) -- $($sourceRoute.Reason)" -ForegroundColor DarkCyan

    # Route backstop: offsets are only honorable on the SDK route (they ride videoMetadata into
    # generateContent). On any other resolved route they cannot be applied, so REFUSE rather than
    # download + analyze the whole file and bill for a slice the caller won't get. This closes the
    # drift hole where the renderer's predictVideoRoute and the script's Resolve-VideoSourceRoute
    # could disagree -- enforced here, at the layer that actually spends tokens.
    if ($haveStart -and $sourceRoute.Route -ne 'sdk') {
        throw "A time range only works on the SDK/YouTube route (it is sent to the Gemini API as videoMetadata). This run resolved to the '$($sourceRoute.Route)' route ($($sourceRoute.Reason)), which downloads and analyzes the whole file and cannot apply a range. Remove the offsets, or use a YouTube URL in video mode."
    }
    # V4: the same route backstop for a multi-slice request. Slices ride per-part videoMetadata into
    # generateContent, which exists only on the SDK route -- REFUSE rather than download and analyze
    # the whole file while billing for slices the caller will not get.
    if ($haveSlices -and $sourceRoute.Route -ne 'sdk') {
        throw "Time slices only work on the SDK/YouTube route (they are sent to the Gemini API as per-part videoMetadata). This run resolved to the '$($sourceRoute.Route)' route ($($sourceRoute.Reason)), which downloads and analyzes the whole file and cannot apply slices. Remove -SliceRangesJson, or use a YouTube URL in video mode."
    }

    if ($sourceRoute.Route -eq 'sdk') {
        # Route-definitive media-resolution log: on THIS route -MediaResolution is a real
        # generationConfig field, sent and enforced by the API -- the opposite of the CLI-oriented
        # warning Resolve-GeminiLaunchConfig printed up top. Log what ACTUALLY happens (finding 6).
        Write-Host (Resolve-MediaResolutionLog -MediaResolution $MediaResolution -Route 'sdk') -ForegroundColor DarkCyan

        # V5a manifest: the launch is ACCEPTED (offsets + route validated above; nothing spent yet),
        # so create the run directory + initial manifest BEFORE the duration guard -- a guard
        # refusal is then durably recorded as outcome='refused'. This mirrors the CLI path below,
        # which has always created its run dir before its guard call. MediaResolutionApplied equals
        # the requested value here because the SDK route sends and enforces it (see the log above).
        # V4: a multi-slice run records its REQUESTED, guard-validated scope as schema-v3
        # requestedSliceRanges (scalar offsets stay null). Whole-video and single-slice runs remain
        # schema v2 with the existing scalar fields -- unchanged.
        $sdkRun = Initialize-VideoScoutRun -BaseDir $OutDir -Url $Url `
            -RequestedMode $RequestedModeForManifest -AppliedMode $Mode -Route 'sdk' -Model $Model `
            -MediaResolutionRequested $MediaResolution -MediaResolutionApplied $MediaResolution `
            -VideoScout $true `
            -StartOffset $(if ($haveStart) { $StartOffset } else { $null }) `
            -EndOffset $(if ($haveStart) { $EndOffset } else { $null }) `
            -SliceRanges $(if ($haveSlices) { $sliceSet.Ranges } else { $null }) `
            -RunId $RunId
        $sdkManifest = $sdkRun.Manifest
        try {
            # Duration guard (SDK route): the URL goes STRAIGHT to the paid API with no yt-dlp download, so
            # this pre-flight probe is the ONLY guard on this path (there is no download-time backstop --
            # nothing downloads). Runs after the offset validation and the route backstop above. This route
            # is video mode by definition; $haveStart marks a range run (gated on slice length).
            # V4: a multi-slice run gates on the AGGREGATE of its validated slices against the FIXED
            # 1800s cap (an accompanying -MaxDurationSeconds was already refused above). The probe
            # still runs and still fails closed on a live/unknown-duration source.
            [void](Assert-DurationGuard -Url $Url -GuardMode 'video' -HasRange:$haveStart -RangeStart $StartOffset -RangeEnd $EndOffset `
                -HasMultiSlice:$haveSlices `
                -SliceCount $(if ($haveSlices) { $sliceSet.Count } else { 0 }) `
                -AggregateSeconds $(if ($haveSlices) { $sliceSet.AggregateSeconds } else { 0 }) `
                -ProbeTimeoutSec $ProbeTimeoutSec -MaxDurationSeconds $MaxDurationSeconds -WorkingDirectory $sdkRun.RunDir)

            $sdkScript = Join-Path $PSScriptRoot 'gemini-video-sdk.js'
            $sdkArgs = @('--url', $Url, '--model', $Model, '--media-resolution', $MediaResolution)
            if ($normalizedFocus) {
                # V3a focus present: compose it onto the base brief (an explicit -Prompt if the caller
                # supplied one, else the DEFAULT forensic video brief loaded from disk) and send the
                # composed text through the SAME correctly-escaped --prompt-text path the explicit
                # -Prompt case already uses. This changes only the prompt TEXT: same URL, model, media
                # resolution, offsets, retry behavior, duration guard, and single call count.
                if ($Prompt) {
                    $sdkBasePrompt = $Prompt
                }
                else {
                    . (Join-Path $PSScriptRoot 'lib\get-video-scout-prompt.ps1')
                    $sdkBasePrompt = Get-VideoScoutPrompt
                }
                $sdkComposedPrompt = Add-AnalysisFocusToPrompt -BasePrompt $sdkBasePrompt -Focus $normalizedFocus
                Write-Host "Analysis focus applied (chars=$($normalizedFocus.Length))" -ForegroundColor DarkCyan
                $sdkArgs += @('--prompt-text', (ConvertTo-NodeCliArg -Arg $sdkComposedPrompt))
            }
            elseif ($Prompt) {
                # Explicit -Prompt override (no focus): cross the PS 5.1 -> node boundary with the same
                # CommandLineToArgvW-correct escaping the CLI path uses (see lib/get-node-cli-arg.ps1).
                $sdkArgs += @('--prompt-text', (ConvertTo-NodeCliArg -Arg $Prompt))
            }
            else {
                # Default forensic brief, no focus: hand node the FILE, not the text -- no argument-
                # boundary escaping and no newline flattening needed; the brief arrives with full
                # fidelity. This path is byte-for-byte the pre-V3a behavior.
                $sdkArgs += @('--prompt-file', (Join-Path (Split-Path $PSScriptRoot -Parent) 'prompts\video-scout-analysis.md'))
            }
            # Pairing, strict order, and route were all validated above (refuse-not-downgrade), so by
            # here $haveStart implies a valid $haveEnd pair on the SDK route -- just pass them through.
            if ($haveStart) {
                $sdkArgs += @('--start-offset', $StartOffset, '--end-offset', $EndOffset)
            }
            # V4: hand node the CANONICAL re-serialization of the VALIDATED slice set (never the
            # caller's original string), as ONE discrete argument. The SDK re-validates the entire
            # contract again on its side and composes the slice-scope prompt instruction there, so
            # the same wording is produced whether the run starts here or at a direct node call.
            #
            # V4R (transport repair -- this is what the first human acceptance attempt hit): Windows
            # PowerShell 5.1 has no PSNativeCommandArgumentPassing, so when it serializes a native
            # argument it does NOT escape the value's own interior double quotes. node's
            # CommandLineToArgvW parsing then reads every " as a quote toggle and STRIPS it, so the
            # raw canonical JSON arrived as `[{startOffset:60,endOffset:90},...]` -- not JSON --
            # and resolveSliceRanges refused (correctly, and before any provider submission).
            # ConvertTo-NodeCliArg applies the CommandLineToArgvW-correct escaping ONCE, here at the
            # final `& node` boundary, exactly as the -p/--prompt-text values above already do. The
            # SDK therefore receives the ORIGINAL canonical JSON, byte for byte. Deliberately
            # ordered AFTER all validation: everything upstream (this script's own re-validation,
            # the duration guard, the manifest) works on the canonical value; the escaped form is a
            # delivery-layer representation only and is never validated, logged, or persisted.
            if ($haveSlices) {
                $sliceRangesCanonicalJson = ConvertTo-VideoScoutSliceRangesJson -Ranges $sliceSet.Ranges
                $sdkArgs += @('--slice-ranges-json', (ConvertTo-NodeCliArg -Arg $sliceRangesCanonicalJson))
                # Bounded metadata only -- the serialized payload (canonical OR escaped) is never logged.
                Write-Host "Multi-slice analysis: $($sliceSet.Count) slices, aggregate $($sliceSet.AggregateSeconds)s (ONE request with $($sliceSet.Count) media parts)" -ForegroundColor DarkCyan
            }
            # V4Q: the MANDATORY diagnostic directory, supplied by THIS process as the already-created
            # run directory. The app user cannot supply or override it -- it is not a passthrough of
            # any caller value. node refuses BEFORE submitting if it is missing or not an existing
            # absolute directory, so a run that could not preserve a rejected response never spends
            # money discovering that. Escaped at the same PS 5.1 -> node boundary as every other
            # value-bearing argument (a run directory can contain spaces).
            $sdkArgs += @('--diagnostic-dir', (ConvertTo-NodeCliArg -Arg $sdkRun.RunDir))
            # Stream the entire SDK output to the pane. Reserve the bounded report collector
            # for analysis and capture the usage and quality lines separately for the manifest.
            $reportCollector = New-BoundedReportCollector
            $usageLine = $null
            # V4Q: the ONE machine-readable quality-gate line, captured bounded (one line) exactly
            # like the usage line. Its presence is what distinguishes a locally REJECTED response
            # from every other nonzero exit (refusal, network, exhausted retry).
            $qualityLine = $null
            # V5b1 content acceptance (FAIL 2): scope the native-stdout DECODE to UTF-8 (no BOM) ONLY
            # around this capture so UTF-8 provider output is not mangled through the PTY's legacy OEM
            # code page, then restore the previous value in finally (covers throws AND nonzero exits;
            # never a process-wide change). The same corrected decode is what streams live to the pane.
            $prevOutputEncoding = [Console]::OutputEncoding
            try {
                [Console]::OutputEncoding = New-NativeOutputEncoding
                & node $sdkScript @sdkArgs | ForEach-Object {
                    $line = [string]$_
                    if ($line -match '^\[video-scout usage\]') { $usageLine = $line }
                    elseif ($line -match '^\[video-scout quality\]') { $qualityLine = $line }
                    elseif ($line -notmatch '^\[video-scout sdk\]') {
                        Add-BoundedReportLine -Collector $reportCollector -Line $line
                    }
                    $line
                }
                $sdkExit = $LASTEXITCODE
            }
            finally {
                [Console]::OutputEncoding = $prevOutputEncoding
            }
            # V4Q: a LOCAL quality rejection is a distinct terminal class from every other nonzero
            # exit. The response arrived and was paid for, was found non-compliant by the
            # deterministic gate, and was preserved as evidence -- it is never a report, never enters
            # the Library, and never authorizes a retry (no repair, fallback, or continuation exists
            # anywhere on this path). The parent process re-derives the artifact's identity itself
            # rather than trusting node's self-reported bytes/hash.
            $qualityVerdict = ConvertFrom-VideoScoutQualityLine -Line $qualityLine
            if ($sdkExit -ne 0 -and $null -ne $qualityVerdict) {
                $qualityUsage = ConvertFrom-VideoScoutUsageLine -Lines $usageLine
                $qualityCode = $qualityVerdict.Code
                $diagnosticEntry = $null
                if ($qualityCode -ne 'diagnostic-write-failed') {
                    try {
                        # Independent verification: containment, fixed leaf, ordinary file, no reparse
                        # point, strict UTF-8, byte count, decoded characters, and our OWN SHA-256.
                        $verified = Get-VideoScoutDiagnosticArtifact -RunDir $sdkRun.RunDir
                        if ([int64]$verified.bytes -ne [int64]$qualityVerdict.Bytes -or $verified.sha256 -cne $qualityVerdict.Sha256) {
                            throw "the preserved artifact does not match the identity the SDK reported (independently measured $($verified.bytes) bytes / $($verified.sha256))."
                        }
                        $diagnosticEntry = $verified
                    }
                    catch {
                        # Visible, never silent: we could not stand behind the artifact, so we record
                        # the write-failure class and leave diagnosticArtifacts EMPTY rather than
                        # publishing metadata we did not verify. The provider is never re-called.
                        Write-Warning "Video-scout quality rejection recorded, but the preserved diagnostic could not be verified: $($_.Exception.Message)"
                        $qualityCode = 'diagnostic-write-failed'
                        $diagnosticEntry = $null
                    }
                }
                $qualityReason = if ($null -ne $diagnosticEntry) {
                    "[quality:$qualityCode] The provider response failed the local Video Scout quality gate and was NOT saved as a report. The exact response is preserved for inspection as $($diagnosticEntry.fileName) in this run directory."
                }
                else {
                    "[quality:$qualityCode] The provider response failed the local Video Scout quality gate and was NOT saved as a report; the response could not be preserved as a diagnostic."
                }
                # Usage is preserved either way so the manifest records what the rejected run cost.
                Complete-VideoScoutRunManifest -RunDir $sdkRun.RunDir -Manifest $sdkManifest -Outcome 'error' `
                    -Reason $qualityReason -Usage $qualityUsage -DiagnosticArtifact $diagnosticEntry
            }
            elseif ($sdkExit -ne 0) {
                # Nonzero exit (incl. exhausted K5 retry, empty-response, network): NO report file,
                # reportFile stays null -- partial streamed output is never a saved report.
                # V4R: attribution-neutral on purpose. A nonzero exit ALSO covers the SDK refusing
                # LOCALLY before it ever submits anything (a bad --slice-ranges-json, a missing key,
                # an offset problem). The old text asserted "upstream API/network error", which this
                # parent process cannot prove and which actively misdirected the diagnosis of the
                # transport defect above. State the exit code and point at the visible output --
                # never invent an attribution the caller has no evidence for. Matches the CLI path's
                # existing wording (see the gemini-CLI branch below).
                Complete-VideoScoutRunManifest -RunDir $sdkRun.RunDir -Manifest $sdkManifest -Outcome 'error' `
                    -Reason "gemini-video-sdk.js exited with code $sdkExit; see the run output above."
            }
            else {
                # Clean exit only past here -- the sole signal that permits outcome='completed' + a
                # persisted report. Atomic ordering: finalize the bounded text, write + rename the
                # report file, and ONLY THEN complete the manifest pointing at it.
                $report = Complete-BoundedReport -Collector $reportCollector
                if ([string]::IsNullOrWhiteSpace($report.Text)) {
                    # Clean exit but no meaningful output is NOT a successful analysis artifact.
                    Complete-VideoScoutRunManifest -RunDir $sdkRun.RunDir -Manifest $sdkManifest -Outcome 'error' `
                        -Reason 'The provider exited cleanly but produced no analysis output; no report was persisted.' `
                        -Usage (ConvertFrom-VideoScoutUsageLine -Lines $usageLine)
                }
                else {
                    if ($report.Truncated) {
                        Write-Warning "Report truncated: persisted $($report.PersistedChars) of $($report.TotalChars) characters (kept the beginning; the full analysis streamed above)."
                    }
                    $reportName = Write-VideoScoutReportFile -RunDir $sdkRun.RunDir -Text $report.Text
                    Complete-VideoScoutRunManifest -RunDir $sdkRun.RunDir -Manifest $sdkManifest -Outcome 'completed' `
                        -Usage (ConvertFrom-VideoScoutUsageLine -Lines $usageLine) -ReportFile $reportName
                }
            }
            if ($sdkManifest.outcome -eq 'error') { throw $sdkManifest.reason }
            return
        }
        catch {
            # Finalize failures that have no outcome yet, then propagate the original error.
            if ($null -eq $sdkManifest.outcome) {
                Complete-VideoScoutRunManifest -RunDir $sdkRun.RunDir -Manifest $sdkManifest `
                    -Outcome (Resolve-ManifestFailureClass -Message $_.Exception.Message) `
                    -Reason $_.Exception.Message
            }
            throw
        }
    }

    if (-not $Prompt -and $Mode -eq 'video') {
        . (Join-Path $PSScriptRoot 'lib\get-video-scout-prompt.ps1')
        $Prompt = Get-VideoScoutPrompt
    }
}

# --- locate tools (PATH may be stale right after install / inside the app) -----
$ytdlp = Get-YtDlpPath

# One path only: a folder holding both gemini.exe and gemini.ps1 (npm's layout) would otherwise
# return both, and every later path operation would act on the pair.
$gemini = Get-Command gemini -CommandType Application,ExternalScript -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty Source
if (-not $gemini -and $env:APPDATA) {
    $fallback = Join-Path $env:APPDATA "npm\gemini.cmd"
    if (Test-Path $fallback) { $gemini = $fallback }
}

# --- prepare output folder -----------------------------------------------------
# Download into a fresh per-run subdirectory, not $OutDir directly: this is what makes the file
# selection below immune to picking up a leftover file from a prior, unrelated run (see
# lib/get-video-scout-run-dir.ps1 for the bug this fixes). Initialize-VideoScoutRun wraps that
# same New-VideoScoutRunDir call (reused, not rebuilt) and adds the V5a manifest: the launch is
# accepted at this point, so the dir is born WITH its manifest.json. MediaResolutionApplied is
# $null here because on the CLI route the value is requested-but-NOT-applied (see the honest log
# at the feed step below) -- the manifest records what actually happens, not what was asked for.
. (Join-Path $PSScriptRoot 'lib\get-run-output-file.ps1')
$cliRun = Initialize-VideoScoutRun -BaseDir $OutDir -Url $Url `
    -RequestedMode $RequestedModeForManifest -AppliedMode $Mode -Route 'cli' -Model $Model `
    -MediaResolutionRequested $MediaResolution -MediaResolutionApplied $null `
    -VideoScout ([bool]$VideoScout) `
    -RunId $RunId
$runDir = $cliRun.RunDir
$cliManifest = $cliRun.Manifest
$outTemplate = Join-Path $runDir "%(title)s.%(ext)s"

# Everything below is a terminal path of an accepted run, so it runs inside one try/catch whose
# only job is manifest truth: our own guard refusals finalize as 'refused', everything else as
# 'error', and the original exception is ALWAYS rethrown unchanged (the manifest never softens a
# failure into a silent continue).
try {
    if (-not $NoFeed) { $policyPath = Get-VideoScoutGeminiPolicyPath }
    if ($gemini -and -not $NoFeed) { Assert-GeminiCliKeepsModel -Gemini $gemini -Model $Model }
    # --- Duration guard (download/CLI path) ----------------------------------------
    # Reached only for transcript / audio / non-YouTube video / -NoFeed (the SDK route returned above).
    # A range NEVER reaches here (it always routes to SDK), so HasRange:$false. This runs BEFORE the
    # download and yields the resolved per-mode limit that the subordinate --match-filter uses below.
    $guardResult = Assert-DurationGuard -Url $Url -GuardMode $Mode -HasRange:$false `
        -ProbeTimeoutSec $ProbeTimeoutSec -MaxDurationSeconds $MaxDurationSeconds -WorkingDirectory $runDir

    # --- safety caps (shared across modes) -----------------------------------------
    # A single URL should never pull a whole playlist, an oversized file, or a multi-hour VOD.
    # These bound disk + cost and shrink the attack surface of a pasted link. Tune (?) as needed.
    $MaxFileSize = '600M'                       # (?) hard cap per download
    $ytCommon = @(
        '--no-playlist',                        # one item only, even if the URL is a playlist
        '--max-filesize', $MaxFileSize,
        # SUBORDINATE backstop to the pre-flight probe above (Assert-DurationGuard). It reuses the SAME
        # resolved limit the probe just enforced ($guardResult.Limit) plus !is_live. A trailing '?' is
        # deliberately omitted because that suffix is BELIEVED to be the fail-OPEN one -- i.e. its
        # absence is believed to also reject a MISSING/unknown duration (fail-closed). That belief is
        # UNVERIFIED against a live yt-dlp and is NOT load-bearing: the pre-flight probe already REFUSES a
        # null/unknown duration before anything downloads (Resolve-DurationGuard step 3), so by the time
        # this filter runs the duration is known and this clause can only ever RE-REJECT -- a source that
        # changed between probe and download (TOCTOU, expected and fine). It must NEVER permit what the
        # probe would refuse; if the two ever diverge, tighten HERE, never loosen the probe to match.
        '--match-filter', "duration <= $($guardResult.Limit) & !is_live"
    )

    # yt-dlp receives argv under a fresh per-run working directory with no provider credentials.
    Write-Host "Downloading ($Mode): $Url" -ForegroundColor Cyan
    switch ($Mode) {
        'transcript' {
            $modeArgs = @('--skip-download', '--write-auto-subs', '--write-subs', '--sub-lang', $Lang, '--convert-subs', 'srt')
            $pattern = '*.srt'
        }
        'audio' {
            # Mako worker D, item 0 (c): speech-sized audio, so a longer video fits under the Gemini
            # CLI's 20 MB attach limit (Assert-GeminiCliFileSize below). yt-dlp's default MP3 (quality
            # 5, about 130 kbps stereo) fills 20 MB in about 20 minutes; 32 kbps mono at 16 kHz fills it
            # in about 87 (20 MiB x 8 / 32,000 bits a second = 5,243 seconds). Gemini mixes audio down
            # to one channel at 16 kbps anyway (builder's reading of Google's audio docs, not measured
            # in a real run), so the smaller file loses nothing it would use.
            $modeArgs = @('-x', '--audio-format', 'mp3', '--audio-quality', '32K',
                '--postprocessor-args', 'ExtractAudio:-ac 1 -ar 16000')
            $pattern = '*.mp3'
        }
        'video' {
            $modeArgs = @('-f', 'bv*+ba/b', '-S', 'res:720', '--merge-output-format', 'mp4')
            $pattern = '*.mp4'
        }
    }
    $downloadArgs = $ytCommon + $modeArgs + @('--restrict-filenames', '-o', $outTemplate, '--', $Url)
    $downloadExit = 0
    Invoke-VideoScoutDownload -Executable $ytdlp -WorkingDirectory $runDir -Arguments $downloadArgs `
        -ExitCode ([ref]$downloadExit) | Tee-Object -Variable ytStdout
    if ($downloadExit -ne 0) { throw "Video Scout download failed: yt-dlp exited with code $downloadExit." }
    $ytStdoutText = ($ytStdout | Out-String)

    # --- find what THIS run produced (scoped to $runDir -- never a prior run's leftover) -----------
    $file = Get-RunOutputFile -RunDir $runDir -Pattern $pattern
    if (-not $file) {
        # Accurate message: our own duration/live backstop declining the download ("does not pass filter")
        # is NOT an upstream failure. Distinguish that from a transcript-with-no-captions result and from a
        # genuine upstream download failure. See lib/get-duration-guard.ps1 (Resolve-NoFileMessage).
        # The catch below classifies the backstop case as 'refused' (message starts 'Refused by') and
        # the other two as 'error' before rethrowing.
        throw (Resolve-NoFileMessage -Mode $Mode -Pattern $pattern -RunDir $runDir -YtDlpStdout $ytStdoutText -Limit $guardResult.Limit)
    }

    Write-Host ""
    Write-Host "Saved: $($file.FullName)" -ForegroundColor Green

    # V5c1: record this run's downloaded artifact in the manifest BEFORE the paid Gemini call (and
    # before the NoFeed completion). Ownership comes ONLY from $file -- the run's own run-scoped output
    # (Get-RunOutputFile above), never a scan of the directory and never a caller-provided name. (Issue
    # #650: the only other file this run records is the marked copy of the captions, which
    # New-SpotlightedTranscript writes below from this same $file.) The
    # recorder validates provenance (direct child, ordinary file, no reparse, extension==mode/kind,
    # exists, real on-disk size, no duplicate) and updates the manifest ATOMICALLY. If it fails, the
    # manifest claims NO ownership, the paid request is NOT made, the downloaded file is left untouched
    # (never deleted/moved/repaired), and the terminal-truth catch below finalizes outcome=error.
    [void](Add-VideoScoutMediaArtifact -RunDir $runDir -File $file -Kind $Mode -Manifest $cliManifest)

    # Issue #650 (S94 Spotlighting): the captions are untrusted text (anyone can write a video's
    # captions), so Gemini reads a marked copy, never the .srt as it came: hidden characters stripped
    # and counted, prose datamarked, inside one block with a random tag. The copy is recorded in the
    # manifest like the captions, so the run's media cleanup removes it too. A marking failure throws,
    # and the catch below finalizes the run as an error: the captions are never sent unmarked.
    # Audio and video are media, not prompt text, and go as they are.
    $feedFile = $file
    $captionsPromptLine = $null
    $captionsCoverage = $null
    if ($Mode -eq 'transcript') {
        . (Join-Path $PSScriptRoot 'lib\spotlight-transcript.ps1')
        # -Compact: one caption on one line, so the Gemini CLI (which reads only the first 2,000 lines
        # of a file) reads them all; captions that still don't fit are refused before any paid call.
        $spotlit = New-SpotlightedTranscript -File $file -Compact
        [void](Add-VideoScoutMediaArtifact -RunDir $runDir -File $spotlit.File -Kind 'transcript' -Manifest $cliManifest)
        $feedFile = $spotlit.File
        $captionsPromptLine = $spotlit.PromptLine
        foreach ($notice in $spotlit.Notices) { Write-Host "Spotlighting: $notice" -ForegroundColor Yellow }
        Write-Host "Captions marked as untrusted text for Gemini: $($spotlit.Hidden) hidden character(s) removed ($($feedFile.Name))" -ForegroundColor DarkCyan
        $captionsCoverage = $spotlit.Coverage.CoverageLine
        Write-Host $captionsCoverage -ForegroundColor DarkCyan
    }

    # Best-effort title for the manifest: yt-dlp named this file from the video title under
    # --restrict-filenames, so the base name is the closest sanitized title the CLI route has.
    # (The SDK route has no downloaded file and records videoTitle=null today.) Untrusted either
    # way -- Complete-VideoScoutRunManifest sanitizes it again before it enters the manifest.
    $videoTitle = $file.BaseName

    # --- default briefs per mode ---------------------------------------------------
    if (-not $Prompt) {
        $Prompt = switch ($Mode) {
            'transcript' {
                # 9c: the default transcript brief demands caption-derived timestamps (key points
                # with citations, a chronological map, whole-second range suggestions) and forbids
                # invented ones. Loaded from prompts/transcript-analysis.md via its own tested
                # helper, same pattern as the -VideoScout brief. An explicit -Prompt never reaches
                # this branch -- it remains a complete caller override.
                . (Join-Path $PSScriptRoot 'lib\get-transcript-prompt.ps1')
                Write-Host "Timestamped transcript brief requested (default prompt)" -ForegroundColor Cyan
                Get-TranscriptPrompt
            }
            'audio'      { "Summarize what is said in this audio, and note the tone." }
            'video'      { "Describe what happens in this video and summarize the key points." }
        }
    }

    # --- flatten the prompt to a single line before it becomes a CLI argument ------
    # Newline flattening keeps the multi-line -VideoScout brief (loaded from
    # prompts/video-scout-analysis.md) on one physical line. This is one of two delivery concerns on
    # the Windows PowerShell 5.1 -> node.exe argument boundary; the other -- embedded double quotes --
    # is handled separately by ConvertTo-NodeCliArg at the actual `& node` invocation below (quotes
    # can't be flattened away because they're semantically meaningful in the brief). See
    # lib/get-cli-safe-prompt.ps1 and lib/get-node-cli-arg.ps1 for the full mechanism.
    # V3a: compose the optional focus onto the resolved base prompt (the per-mode default brief, the
    # -VideoScout video brief, or an explicit -Prompt) BEFORE flattening/escaping. This grows only the
    # prompt TEXT — it adds no second analysis request and changes no download/guard/model/mode/range
    # behavior. The subsequent Get-CliSafePrompt + ConvertTo-NodeCliArg handle the composed value the
    # same way they handle any brief, so metacharacter-shaped focus content stays literal.
    if ($normalizedFocus) {
        $Prompt = Add-AnalysisFocusToPrompt -BasePrompt $Prompt -Focus $normalizedFocus
        Write-Host "Analysis focus applied (chars=$($normalizedFocus.Length))" -ForegroundColor DarkCyan
    }
    # Issue #650: Mako's own trusted line naming the captions' block tag goes after the brief (and
    # any focus), so the brief Blue chose comes first and the file it points at is said to be data.
    if ($captionsPromptLine) { $Prompt = "$Prompt`n$captionsPromptLine" }
    . (Join-Path $PSScriptRoot 'lib\get-cli-safe-prompt.ps1')
    $Prompt = Get-CliSafePrompt -Prompt $Prompt

    if ($NoFeed) {
        Write-Host ""
        # $file.DirectoryName, not $OutDir: the file now lives in a per-run subdirectory, not
        # directly in $OutDir -- see the run-dir isolation note above.
        Write-Host "Skipped feeding (-NoFeed). To send it to Gemini later, run from $($file.DirectoryName):" -ForegroundColor Cyan
        # V3a privacy: the deferred `gemini -p` command embeds the composed prompt, which with a focus
        # present contains the user's -AnalysisFocus text. Terminal output must NEVER echo that focus, so
        # OMIT the command in that case and print a metadata-safe instruction instead. With no focus the
        # prior deferred-command output is preserved byte-for-byte.
        if ($normalizedFocus) {
            Write-Host "  [deferred 'gemini' command omitted: it embeds your -AnalysisFocus text, which is never printed. Re-run this feed-gemini command with the SAME -AnalysisFocus (and without -NoFeed) to analyze the saved file.]" -ForegroundColor DarkYellow
        }
        else {
            Write-Host "  gemini -m $Model -p `"$Prompt @$($feedFile.Name)`""
        }
        # -NoFeed asked only for the download, and the download succeeded: that IS this run's
        # completed terminal state (no analysis was requested, so none is missing).
        Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $cliManifest -Outcome 'completed' -VideoTitle $videoTitle
        return
    }

    if (-not $gemini) {
        Write-Host ""
        Write-Host "Gemini CLI not found. File is saved above. Install the Gemini CLI and set GEMINI_API_KEY (Mako key setup), then run from $($file.DirectoryName):" -ForegroundColor Yellow
        # V3a privacy: same rule as the -NoFeed branch — with a focus present the deferred `gemini -p`
        # command contains the user's -AnalysisFocus text, so OMIT it and print a metadata-safe
        # instruction. This branch is reachable from an app-launched run when the Gemini CLI is missing.
        # With no focus the prior deferred-command output is preserved byte-for-byte.
        if ($normalizedFocus) {
            Write-Host "  [deferred 'gemini' command omitted: it embeds your -AnalysisFocus text, which is never printed. Install the Gemini CLI and set GEMINI_API_KEY (Mako key setup), then re-run this feed-gemini command with the SAME -AnalysisFocus.]" -ForegroundColor DarkYellow
        }
        else {
            Write-Host "  gemini -m $Model -p `"$Prompt @$($feedFile.Name)`""
        }
        # The requested analysis did NOT happen. The console message is friendly, but the manifest
        # must record the truth: this run terminated without its analysis -- an error, not success.
        Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $cliManifest -Outcome 'error' `
            -Reason 'Gemini CLI not found: the downloaded file was saved but never analyzed.' -VideoTitle $videoTitle
        throw $cliManifest.reason
    }

    # The isolated Gemini profile below can't reach a cached Google sign-in, and the tracked settings
    # enforce API-key auth, so refuse here, visibly, rather than let the CLI fail on auth.
    if (-not $env:GEMINI_API_KEY) {
        throw 'Video Scout Gemini CLI needs GEMINI_API_KEY (set it in Mako key setup). CLI launch refused.'
    }

    # The CLI attaches files only up to 20 MB and otherwise sends the prompt without the file, so a
    # bigger download is refused here, before the paid call, instead of being saved as a completed run.
    [void](Assert-GeminiCliFileSize -File $feedFile)

    # Use the npm bundle with native Node when available. The fallback must itself
    # be a native executable because shell shims can re-parse the argument vector.
    $geminiDir = Split-Path $gemini -Parent
    $geminiJs = Join-Path $geminiDir 'node_modules\@google\gemini-cli\bundle\gemini.js'
    $nodeExe = Join-Path $geminiDir 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
        $nodeExe = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    }
    $geminiArgs = @('-m', $Model, '--policy', $policyPath, '--extensions', 'none', '-p', "$Prompt @$($feedFile.Name)")
    if (Test-Path -LiteralPath $geminiJs -PathType Leaf) {
        if (-not $nodeExe) { throw 'Video Scout could not find native Node for the Gemini CLI bundle. Launch refused.' }
        $geminiExe = $nodeExe
        $geminiArgs = @($geminiJs) + $geminiArgs
    }
    else {
        $geminiExe = if ([IO.Path]::GetExtension($gemini) -eq '.exe') { $gemini }
            else { Get-Command gemini.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source }
        if (-not $geminiExe) {
            throw 'Video Scout Gemini CLI requires an npm bundle or native Gemini executable. Launch refused.'
        }
        Write-Warning 'Gemini CLI bundle unavailable. Using the native Gemini executable.'
    }

    # Isolate the Gemini profile and keep its cache and temporary files in this run.
    # The tracked settings keep hooks, usage reporting, and update checks disabled.
    $settingsPath = Join-Path $PSScriptRoot 'config\video-scout-gemini-settings.json'
    $settings = [IO.File]::ReadAllText($settingsPath) | ConvertFrom-Json
    if (-not $settings) { throw 'Video Scout Gemini settings are empty. CLI launch refused.' }
    $geminiHome = Join-Path $runDir '.gemini-home'
    New-Item -ItemType Directory -Path $geminiHome | Out-Null
    # Newer Gemini CLIs (0.68 and later seen) skip the settings file named by GEMINI_CLI_SYSTEM_SETTINGS_PATH
    # when no administrator owns its folder, as in a checkout. Without it they have no sign-in type and exit.
    # So this run's own profile gets the same settings; older CLIs still read the named file first.
    $profileSettings = Join-Path $geminiHome '.gemini'
    New-Item -ItemType Directory -Path $profileSettings | Out-Null
    Copy-Item -LiteralPath $settingsPath -Destination (Join-Path $profileSettings 'settings.json') -ErrorAction Stop
    $geminiEnv = Get-VideoScoutProcessEnvironment $runDir
    foreach ($key in @('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'GEMINI_CLI_HOME')) {
        $geminiEnv[$key] = $geminiHome
    }
    $geminiEnv.GEMINI_CLI_SYSTEM_SETTINGS_PATH = $settingsPath
    $geminiEnv.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = $settingsPath
    # The isolated profile has no trustedFolders.json, and headless Gemini refuses an untrusted folder.
    # Trust only this run's own folder, which holds just this run's manifest and downloaded media.
    $geminiEnv.GEMINI_CLI_TRUST_WORKSPACE = 'true'
    if ($env:GEMINI_API_KEY) { $geminiEnv.GEMINI_API_KEY = $env:GEMINI_API_KEY }

    Write-Host 'Feeding to Gemini...' -ForegroundColor Cyan
    Write-Host (Resolve-MediaResolutionLog -MediaResolution $MediaResolution -Route 'cli') -ForegroundColor Yellow
    # Room is kept for the covered-range line the report opens with, so the saved report stays
    # within the collector's limit (the Library refuses a longer one).
    # 200 more characters are kept for the line that says the attachment couldn't be checked.
    $reportCollector = New-BoundedReportCollector -Limit ($script:BoundedReportDefaultLimit - "$captionsCoverage".Length - 200)
    $feedExit = 0
    $stderrTail = ''
    Invoke-VideoScoutProcess -Executable $geminiExe -Arguments $geminiArgs -WorkingDirectory $runDir `
        -Environment $geminiEnv -ExitCode ([ref]$feedExit) -DiscardStandardError -StandardErrorTail ([ref]$stderrTail) `
        -GeminiNoticeSeconds 30 |
        ForEach-Object {
            $line = ConvertTo-VideoScoutPaneText ([string]$_)
            Add-BoundedReportLine -Collector $reportCollector -Line $line
            $line
        }

    $diagnostic = ConvertTo-VideoScoutPaneText $stderrTail
    # Labelled, so it can't be read as report text; it arrives once the CLI has exited.
    if (-not [string]::IsNullOrWhiteSpace($diagnostic)) { Write-Host "Gemini CLI stderr: $diagnostic" }

    # The pane sees the sanitized diagnostic and exit code. This route has no machine-readable usage.
    if ($feedExit -ne 0) {
        # Keep partial output out of the report and surface the exit to the pane.
        throw "gemini CLI exited with code $feedExit (see the run output above)."
    }
    else {
        # A clean exit doesn't mean Gemini got the file: some CLI versions leave a sound out without a
        # word, and the answer is then about nothing. Such an answer is never saved as a report.
        $attachment = Get-GeminiAttachmentState -GeminiHome $geminiHome -Mode $Mode -FileName $feedFile.Name
        if ($attachment -eq 'left-out') {
            $advice = if ($Mode -eq 'audio') { ' Gemini CLI 0.70 and later do this with sound. Use transcript mode, or the Claude Code provider.' } else { '' }
            throw "The Gemini CLI left the $Mode file out of its request, so its answer above is not about this video. No report was saved.$advice"
        }
        # No proof either way. For sound, which newer CLIs are known to drop, that is a refusal too. For
        # captions and pictures, which no version seen drops, the report is kept and says so itself.
        $unchecked = $null
        if ($attachment -ne 'sent') {
            $unchecked = "Mako could not check that the Gemini CLI sent the $Mode file, so this answer may not be about the video."
            if ($Mode -eq 'audio') { throw "$unchecked No report was saved. Use transcript mode, or the Claude Code provider." }
            Write-Host $unchecked -ForegroundColor Yellow
        }
        # Clean exit only past here: finalize the bounded text, write + rename the report, and ONLY
        # THEN complete the manifest pointing at it (atomic report-before-manifest ordering).
        # An answer by another model than the chosen one is refused here, never saved as a report.
        $modelNote = Assert-GeminiAnswerModel -GeminiHome $geminiHome -Model $Model
        if ($modelNote) { Write-Host $modelNote -ForegroundColor Yellow }
        $report = Complete-ModelCheckedReport -Collector $reportCollector -Note $modelNote
        if ([string]::IsNullOrWhiteSpace($report.Text)) {
            Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $cliManifest -Outcome 'error' `
                -Reason 'The Gemini CLI exited cleanly but produced no analysis output; no report was persisted.' -VideoTitle $videoTitle
            throw $cliManifest.reason
        }
        else {
            if ($report.Truncated) {
                Write-Warning "Report truncated: persisted $($report.PersistedChars) of $($report.TotalChars) characters (kept the beginning; the full analysis streamed above)."
            }
            # A transcript pass's report opens with the time range its captions cover, so a reader can
            # see the whole video was read.
            $reportText = if ($captionsCoverage) { "$captionsCoverage`n`n$($report.Text)" } else { $report.Text }
            if ($unchecked) { $reportText = "$unchecked`n`n$reportText" }
            $reportName = Write-VideoScoutReportFile -RunDir $runDir -Text $reportText
            Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $cliManifest -Outcome 'completed' `
                -VideoTitle $videoTitle -ReportFile $reportName
            # V5c2a: the analysis is now durably completed with a persisted report -- the ONE point in
            # the lifecycle where automatic media cleanup is eligible. It reloads + re-validates the
            # manifest from disk and deletes only THIS run's own, manifest-owned media (any CLI mode
            # that reached this branch: transcript/audio/video). It is TOTAL (never throws); a cleanup
            # failure surfaces a bounded warning but must NEVER rewrite this successful analysis into a
            # failure, so the call is additionally guarded here. $OutDir is the fixed, main-owned
            # downloads root; $runDir is its direct child. (NoFeed / error / refused / SDK routes never
            # reach here and retain their media; SDK owns no local media anyway.)
            try {
                [void](Invoke-VideoScoutSuccessMediaCleanup -RunDir $runDir -DownloadsRoot $OutDir)
            }
            catch {
                Write-Warning "Video-scout media cleanup could not run; the analysis completed successfully and its report is saved."
            }
        }
    }
}
catch {
    # As on the SDK route, finalize failures that have no outcome yet and propagate the original error.
    if ($null -eq $cliManifest.outcome) {
        Complete-VideoScoutRunManifest -RunDir $runDir -Manifest $cliManifest `
            -Outcome (Resolve-ManifestFailureClass -Message $_.Exception.Message) `
            -Reason $_.Exception.Message
    }
    throw
}
