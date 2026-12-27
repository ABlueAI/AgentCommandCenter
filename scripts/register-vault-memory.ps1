#Requires -Version 5.1
<#
.SYNOPSIS
  Turn on S48's vault memory on this PC: write its config and register the nightly tidy and the
  morning check as Windows scheduled tasks (docs/VAULT-MEMORY.md; BLUE-CHECKLIST.md step 56).
.DESCRIPTION
  -Vault is the vault's Git clone (a clone of the private vault repository). The script refuses a
  folder inside this public repository, a folder that isn't the top of a Git clone, and a clone
  whose remote is this repository. It writes %APPDATA%\command-center\vault-memory.json (the
  vault folder and the repositories whose merged pull requests become task notes) and, unless
  -ConfigOnly, registers the -Tasks it is given in Task Scheduler's \Mako\ folder for the
  signed-in user (default Tidy and Check, for H1; Sync for the PC Blue edits the vault on):

    Mako vault tidy    daily at -TidyAt (default 02:17): scripts\vault-memory-task.ps1 -Mode Tidy
    Mako vault check   daily at -CheckAt (default 07:43): scripts\vault-memory-task.ps1 -Mode Check
    Mako vault sync    at sign-in and every 15 minutes:  scripts\vault-memory-task.ps1 -Mode Sync

  They run only while that user is signed in (no stored password), start late if the PC was
  asleep or off (StartWhenAvailable), the tidy wakes the PC, each stops after 30 minutes and
  never runs twice at once; they start and keep running on battery too. Run it again to change
  them (a `projects` map already in the config is kept, and so is its list of harvested
  repositories unless -HarvestRepo gives a new one; a first set-up harvests
  ABlueAI/AgentCommandCenter); -Unregister removes all three and leaves
  the config and the vault alone; -WhatIf prints what it would write and register and changes
  nothing. -Tasks takes a list (-Tasks Sync,Check). Writes no credentials and reads none.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-vault-memory.ps1 -Vault D:\Vault
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-vault-memory.ps1 -Vault D:\Vault -Tasks Sync,Check
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-vault-memory.ps1 -Vault D:\Vault -WhatIf
#>
param(
    [string]$Vault,
    [string]$TidyAt = '02:17',
    [string]$CheckAt = '07:43',
    # No default here: without -HarvestRepo, running the set-up again keeps the saved list
    # (Get-MvHarvestRepos); a first set-up gets ABlueAI/AgentCommandCenter.
    [string[]]$HarvestRepo,
    # Checked by ConvertTo-MvTaskList, not ValidateSet: through -File, "-Tasks Sync,Check" arrives
    # as one string, which ValidateSet refused.
    [string[]]$Tasks = @('Tidy', 'Check'),
    [switch]$ConfigOnly,
    [switch]$Unregister,
    [switch]$WhatIf
)

$script:MvTaskFolder = '\Mako\'
$script:MvTidyName = 'Mako vault tidy'
$script:MvCheckName = 'Mako vault check'
$script:MvSyncName = 'Mako vault sync'

. (Join-Path $PSScriptRoot 'new-mako-vault.ps1')

function Get-MvConfigPath {
    if ([string]::IsNullOrWhiteSpace($env:APPDATA)) { throw 'APPDATA is not set; run this as the signed-in user.' }
    return (Join-Path (Join-Path $env:APPDATA 'command-center') 'vault-memory.json')
}

function Test-MvTime {
    param([string]$Value)
    $t = [datetime]::MinValue
    return [datetime]::TryParseExact($Value, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$t)
}

function Assert-MvVaultClone {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][string]$RepoRoot)
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) { throw "The vault folder doesn't exist: $Path" }
    if (Test-MakoVaultInsideRepo -VaultPath $Path -RepoRoot $RepoRoot) { throw "Refusing '$Path': it is inside the public repository. Use the private vault clone." }
    $full = Get-MakoVaultFullPath $Path
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $top = (& git -C $full rev-parse --show-toplevel 2>$null)
        $topCode = $LASTEXITCODE
        $remote = (& git -C $full remote get-url origin 2>$null)
        $remoteCode = $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $prev }
    if ($topCode -ne 0 -or -not $top) { throw "Refusing '$full': it is not a Git clone. Clone the private vault repository first (BLUE-CHECKLIST.md step 56)." }
    if ((Get-MakoVaultFullPath $top) -ne $full) {
        throw "Refusing '$full': give the top folder of the vault's Git clone ($top)."
    }
    if ($remoteCode -ne 0 -or -not $remote) { throw "Refusing '$full': the clone has no 'origin' remote to sync with." }
    if ($remote -match '(?i)agentcommandcenter') { throw "Refusing '$full': its remote is the public Mako repository." }
    return $full
}

function Get-MvConfigJson {
    param([Parameter(Mandatory = $true)][string]$VaultPath, [string[]]$Repos, $Projects = $null)
    foreach ($r in $Repos) {
        if ($r -notmatch '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$') { throw "Not an owner/name repository: '$r'." }
    }
    $obj = [ordered]@{ vault = $VaultPath; harvestRepos = @($Repos) }
    if ($null -ne $Projects) { $obj.projects = $Projects }
    return ($obj | ConvertTo-Json -Depth 4)
}

# The `projects` map of the config already on this PC (docs/VAULT-MEMORY.md), so running the set-up
# again keeps it; $null when there is no config or no map. A config that can't be read is refused,
# never overwritten.
function Get-MvExistingProjects {
    param([Parameter(Mandatory = $true)][string]$ConfigPath)
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { return $null }
    try { $old = [System.IO.File]::ReadAllText($ConfigPath).TrimStart([char]0xFEFF) | ConvertFrom-Json }
    catch { throw "The config already at $ConfigPath can't be read, so it isn't overwritten: fix it or delete it, then run this again." }
    if ($null -eq $old -or -not ($old.PSObject.Properties.Name -contains 'projects')) { return $null }
    return $old.projects
}

# The repositories to harvest: -HarvestRepo when it is given, else the list the config already on
# this PC saved (so running the set-up again doesn't reset it), else Mako's own repository. A saved
# list that isn't a list of names is refused, never replaced; a config that can't be read is refused
# as Get-MvExistingProjects refuses it.
$script:MvDefaultHarvestRepos = @('ABlueAI/AgentCommandCenter')
function Get-MvHarvestRepos {
    param([string[]]$Given, [Parameter(Mandatory = $true)][string]$ConfigPath)
    if ($null -ne $Given -and @($Given).Count -gt 0) { return , @($Given) }
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { return , @($script:MvDefaultHarvestRepos) }
    try { $old = [System.IO.File]::ReadAllText($ConfigPath).TrimStart([char]0xFEFF) | ConvertFrom-Json }
    catch { throw "The config already at $ConfigPath can't be read, so it isn't overwritten: fix it or delete it, then run this again." }
    if ($null -eq $old -or -not ($old.PSObject.Properties.Name -contains 'harvestRepos')) { return , @($script:MvDefaultHarvestRepos) }
    $saved = $old.harvestRepos
    # null, a bare string or a list with anything but names is refused, as the tidy's own loader
    # (scripts/vault-memory.js, loadConfig) refuses it; an empty list stays empty.
    $bad = "The config at $ConfigPath has a harvestRepos entry that isn't a list of owner/name repositories, so it isn't overwritten: give the list with -HarvestRepo, or fix the config."
    if ($null -eq $saved -or -not ($saved -is [array])) { throw $bad }
    foreach ($r in $saved) {
        if (-not ($r -is [string])) { throw $bad }
    }
    return , @($saved)
}

# -Tasks as a list of Tidy, Check and Sync: each item may itself be a comma-separated list.
function ConvertTo-MvTaskList {
    param([string[]]$Tasks)
    $out = @()
    foreach ($item in @($Tasks)) {
        foreach ($part in ([string]$item).Split(',')) {
            $t = $part.Trim()
            if (-not $t) { continue }
            $known = @('Tidy', 'Check', 'Sync') | Where-Object { $_ -eq $t }
            if (-not $known) { throw "Not a task: '$t'. Give Tidy, Check or Sync with -Tasks." }
            if ($out -notcontains $known) { $out += $known }
        }
    }
    return , $out
}

# The settings every task gets. Windows' defaults keep a task from starting on battery and stop it
# when the PC goes on battery, so a laptop would never sync; both are turned off.
function Get-MvTaskSettings {
    param([bool]$Wake)
    return (New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun:$Wake -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew)
}

function Get-MvTaskDefinitions {
    param([Parameter(Mandatory = $true)][string]$ScriptsDir, [string]$TidyAt, [string]$CheckAt, [string[]]$Tasks = @('Tidy', 'Check'))
    foreach ($t in @($TidyAt, $CheckAt)) { if (-not (Test-MvTime $t)) { throw "Not a 24-hour time (HH:mm): '$t'." } }
    $runner = Join-Path $ScriptsDir 'vault-memory-task.ps1'
    $argFormat = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Mode {1}'
    $all = @(
        [pscustomobject]@{ Mode = 'Tidy'; Name = $script:MvTidyName; At = $TidyAt; Every = 0; Wake = $true; Argument = ($argFormat -f $runner, 'Tidy') },
        [pscustomobject]@{ Mode = 'Check'; Name = $script:MvCheckName; At = $CheckAt; Every = 0; Wake = $false; Argument = ($argFormat -f $runner, 'Check') },
        [pscustomobject]@{ Mode = 'Sync'; Name = $script:MvSyncName; At = $null; Every = 15; Wake = $false; Argument = ($argFormat -f $runner, 'Sync') }
    )
    $list = ConvertTo-MvTaskList $Tasks
    if ($list.Count -eq 0) { throw 'Give at least one of Tidy, Check, Sync with -Tasks.' }
    return @($all | Where-Object { $list -contains $_.Mode })
}

function Register-MvTasks {
    param([Parameter(Mandatory = $true)][object[]]$Definitions)
    $user = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    foreach ($d in $Definitions) {
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $d.Argument
        if ($d.Every -gt 0) {
            # Repeats indefinitely, and once at sign-in. An empty Duration is Task Scheduler's
            # "indefinitely"; it is set explicitly because older Windows builds default to a day.
            $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes $d.Every)
            $repeat.Repetition.Duration = ''
            $trigger = @($repeat, (New-ScheduledTaskTrigger -AtLogOn -User $user))
            $when = "every $($d.Every) minutes and at sign-in"
        }
        else {
            $trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::ParseExact($d.At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture))
            $when = "daily at $($d.At)"
        }
        $settings = Get-MvTaskSettings -Wake ([bool]$d.Wake)
        Register-ScheduledTask -TaskName $d.Name -TaskPath $script:MvTaskFolder -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
        Write-Output ("registered: {0}{1} {2}" -f $script:MvTaskFolder, $d.Name, $when)
    }
}

function Unregister-MvTasks {
    param([switch]$DryRun)
    foreach ($name in @($script:MvTidyName, $script:MvCheckName, $script:MvSyncName)) {
        $task = Get-ScheduledTask -TaskName $name -TaskPath $script:MvTaskFolder -ErrorAction SilentlyContinue
        if ($task -and $DryRun) { Write-Output "what if: would remove $($script:MvTaskFolder)$name" }
        elseif ($task) {
            Unregister-ScheduledTask -TaskName $name -TaskPath $script:MvTaskFolder -Confirm:$false
            Write-Output "removed: $($script:MvTaskFolder)$name"
        }
        else { Write-Output "not registered: $($script:MvTaskFolder)$name" }
    }
}

function Invoke-MvRegister {
    param(
        [string]$Vault, [string]$TidyAt, [string]$CheckAt, [string[]]$HarvestRepo, [string[]]$Tasks = @('Tidy', 'Check'),
        [switch]$ConfigOnly, [switch]$Unregister, [Parameter(Mandatory = $true)][string]$RepoRoot,
        [string]$ConfigPath = (Get-MvConfigPath), [switch]$DryRun
    )
    if ($Unregister) { Unregister-MvTasks -DryRun:$DryRun; return }
    if ([string]::IsNullOrWhiteSpace($Vault)) { throw 'Give the vault clone with -Vault.' }
    $full = Assert-MvVaultClone -Path $Vault -RepoRoot $RepoRoot
    $defs = Get-MvTaskDefinitions -ScriptsDir (Join-Path $RepoRoot 'scripts') -TidyAt $TidyAt -CheckAt $CheckAt -Tasks $Tasks
    $repos = Get-MvHarvestRepos -Given $HarvestRepo -ConfigPath $ConfigPath
    $json = Get-MvConfigJson -VaultPath $full -Repos $repos -Projects (Get-MvExistingProjects -ConfigPath $ConfigPath)
    if ($DryRun) {
        Write-Output "what if: would write config: $ConfigPath"
        foreach ($line in ($json -split "`r?`n")) { Write-Output "    $line" }
        if (-not $ConfigOnly) {
            foreach ($d in $defs) {
                $when = if ($d.Every -gt 0) { "every $($d.Every) minutes and at sign-in" } else { "daily at $($d.At)" }
                Write-Output ("what if: would register {0}{1} {2}" -f $script:MvTaskFolder, $d.Name, $when)
            }
        }
        Write-Output 'what if: nothing was written or registered.'
        return
    }
    $dir = Split-Path -Parent $ConfigPath
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    [System.IO.File]::WriteAllText($ConfigPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Output "config: $ConfigPath"
    if (-not $ConfigOnly) { Register-MvTasks -Definitions $defs }
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    Invoke-MvRegister -Vault $Vault -TidyAt $TidyAt -CheckAt $CheckAt -HarvestRepo $HarvestRepo -Tasks $Tasks `
        -ConfigOnly:$ConfigOnly -Unregister:$Unregister -DryRun:$WhatIf -RepoRoot (Split-Path -Parent $PSScriptRoot)
}
