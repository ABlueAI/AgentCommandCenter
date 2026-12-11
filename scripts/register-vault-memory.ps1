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
  never runs twice at once. Run it again to change them; -Unregister removes all three and leaves
  the config and the vault alone. Writes no credentials and reads none.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-vault-memory.ps1 -Vault D:\Vault
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-vault-memory.ps1 -Vault D:\Vault -Tasks Sync
#>
param(
    [string]$Vault,
    [string]$TidyAt = '02:17',
    [string]$CheckAt = '07:43',
    [string[]]$HarvestRepo = @('ABlueAI/AgentCommandCenter'),
    [ValidateSet('Tidy', 'Check', 'Sync')][string[]]$Tasks = @('Tidy', 'Check'),
    [switch]$ConfigOnly,
    [switch]$Unregister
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
    param([Parameter(Mandatory = $true)][string]$VaultPath, [string[]]$Repos)
    foreach ($r in $Repos) {
        if ($r -notmatch '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$') { throw "Not an owner/name repository: '$r'." }
    }
    $obj = [ordered]@{ vault = $VaultPath; harvestRepos = @($Repos) }
    return ($obj | ConvertTo-Json -Depth 3)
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
    if (-not $Tasks -or @($Tasks).Count -eq 0) { throw 'Give at least one of Tidy, Check, Sync with -Tasks.' }
    return @($all | Where-Object { $Tasks -contains $_.Mode })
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
        $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun:($d.Wake) -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName $d.Name -TaskPath $script:MvTaskFolder -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
        Write-Output ("registered: {0}{1} {2}" -f $script:MvTaskFolder, $d.Name, $when)
    }
}

function Unregister-MvTasks {
    foreach ($name in @($script:MvTidyName, $script:MvCheckName, $script:MvSyncName)) {
        $task = Get-ScheduledTask -TaskName $name -TaskPath $script:MvTaskFolder -ErrorAction SilentlyContinue
        if ($task) {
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
        [string]$ConfigPath = (Get-MvConfigPath)
    )
    if ($Unregister) { Unregister-MvTasks; return }
    if ([string]::IsNullOrWhiteSpace($Vault)) { throw 'Give the vault clone with -Vault.' }
    $full = Assert-MvVaultClone -Path $Vault -RepoRoot $RepoRoot
    $defs = Get-MvTaskDefinitions -ScriptsDir (Join-Path $RepoRoot 'scripts') -TidyAt $TidyAt -CheckAt $CheckAt -Tasks $Tasks
    $json = Get-MvConfigJson -VaultPath $full -Repos $HarvestRepo
    $dir = Split-Path -Parent $ConfigPath
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    [System.IO.File]::WriteAllText($ConfigPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Output "config: $ConfigPath"
    if (-not $ConfigOnly) { Register-MvTasks -Definitions $defs }
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    Invoke-MvRegister -Vault $Vault -TidyAt $TidyAt -CheckAt $CheckAt -HarvestRepo $HarvestRepo -Tasks $Tasks `
        -ConfigOnly:$ConfigOnly -Unregister:$Unregister -RepoRoot (Split-Path -Parent $PSScriptRoot)
}
