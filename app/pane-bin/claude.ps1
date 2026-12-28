# Mako's claude wrapper for a pane (row S96, issue #756; app/claude-wrapper.js). For PowerShell.
# Starts the real Claude Code, the first one on PATH after this folder, with --strict-mcp-config.
# If it can't, it says so and starts nothing. No param() block: PowerShell must not read
# Claude Code's own options as this script's.

$makoFirst = if ($args.Count) { [string]$args[0] } else { '' }
$makoRefusal = $null
if (@('daemon', 'respawn') -ccontains $makoFirst) {
  $makoRefusal = "'claude $makoFirst' can start sessions without Mako's settings. Use a terminal outside Mako for it."
}

$makoSelf = $PSScriptRoot.TrimEnd('\', '/')
$makoPast = $false
$makoReal = $null
foreach ($makoDir in ([string]$env:PATH).Split([IO.Path]::PathSeparator)) {
  $makoDir = $makoDir.Trim().Trim('"')
  # A relative entry would run a claude out of the project's own folder.
  if ($makoDir -notmatch '^([A-Za-z]:[\\/]|[\\/])') { continue }
  if ($makoDir.TrimEnd('\', '/') -eq $makoSelf) { $makoPast = $true; $makoReal = $null; continue }
  if (-not $makoPast -or $makoReal) { continue }
  foreach ($makoName in 'claude.exe', 'claude.ps1', 'claude.cmd') {
    $makoFile = $makoDir.TrimEnd('\', '/') + '\' + $makoName
    if (Test-Path -LiteralPath $makoFile -PathType Leaf -ErrorAction SilentlyContinue) { $makoReal = $makoFile; break }
  }
}
if (-not $makoRefusal -and -not $makoPast) {
  $makoRefusal = "Mako's claude wrapper is not on this pane's PATH. Close the pane and open a new one."
} elseif (-not $makoRefusal -and -not $makoReal) {
  $makoRefusal = "Claude Code was not found on this pane's PATH. Install it, then restart Mako."
}
if ($makoRefusal) {
  [Console]::Error.WriteLine("Mako: claude was not started. $makoRefusal")
  exit 1
}

# These act on a background session that already runs; Claude Code reads the flag before them as a chat.
$makoArgs = @()
if (@('attach', 'logs', 'stop', 'kill', 'rm') -cnotcontains $makoFirst) { $makoArgs += '--strict-mcp-config' }
# PowerShell hands a script `a,b` as a list; a program started directly gets it as one text.
foreach ($makoArg in $args) { $makoArgs += $(if ($makoArg -is [array]) { $makoArg -join ',' } else { $makoArg }) }

if ($MyInvocation.ExpectingInput) { $input | & $makoReal @makoArgs } else { & $makoReal @makoArgs }
exit $LASTEXITCODE
