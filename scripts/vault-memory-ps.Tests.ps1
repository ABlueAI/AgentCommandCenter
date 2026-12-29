<#
.SYNOPSIS
  Pester (3.4) tests for S48's PowerShell pieces: scripts/register-vault-memory.ps1,
  scripts/vault-memory-task.ps1 and scripts/vault-memory-toast.ps1 (docs/VAULT-MEMORY.md).
.DESCRIPTION
  Run with: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-pester.ps1
  Task Scheduler is mocked: nothing is registered. Vault clones are temporary Git repositories under
  %TEMP%, removed afterwards. No toast is shown (the toast script runs with -PrintOnly, and the task
  wrapper's notifier is injected).
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:MvRepoRoot = Split-Path -Parent $here
. (Join-Path $here 'register-vault-memory.ps1')
. (Join-Path $here 'vault-memory-task.ps1')
. (Join-Path $here 'vault-memory-toast.ps1')
$ErrorActionPreference = 'Continue'

function New-MvTestRoot {
    $p = Join-Path ([System.IO.Path]::GetTempPath()) ('mako-vm-test-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $p -Force | Out-Null
    return $p
}

function New-MvTestClone {
    param([string]$Root, [string]$RemoteUrl = 'git@example.invalid:owner/private-vault.git')
    $v = Join-Path $Root 'vault'
    New-Item -ItemType Directory -Path $v -Force | Out-Null
    & git -C $v init --quiet 2>$null | Out-Null
    & git -C $v remote add origin $RemoteUrl 2>$null | Out-Null
    return $v
}

Describe 'register-vault-memory: the vault clone it accepts' {
    It 'accepts the top of a Git clone with a private remote and returns its full path' {
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root
            (Assert-MvVaultClone -Path $v -RepoRoot $script:MvRepoRoot) | Should Be (Get-MakoVaultFullPath $v)
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'refuses a missing folder, a plain folder, a sub-folder of a clone and a clone without a remote' {
        $root = New-MvTestRoot
        try {
            { Assert-MvVaultClone -Path (Join-Path $root 'nope') -RepoRoot $script:MvRepoRoot } | Should Throw "doesn't exist"
            $plain = Join-Path $root 'plain'
            New-Item -ItemType Directory -Path $plain | Out-Null
            { Assert-MvVaultClone -Path $plain -RepoRoot $script:MvRepoRoot } | Should Throw 'not a Git clone'
            $v = New-MvTestClone -Root $root
            $sub = Join-Path $v 'sub'
            New-Item -ItemType Directory -Path $sub | Out-Null
            { Assert-MvVaultClone -Path $sub -RepoRoot $script:MvRepoRoot } | Should Throw 'top folder'
            & git -C $v remote remove origin 2>$null | Out-Null
            { Assert-MvVaultClone -Path $v -RepoRoot $script:MvRepoRoot } | Should Throw "no 'origin' remote"
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'refuses the public repository itself and a clone whose remote is it' {
        { Assert-MvVaultClone -Path $script:MvRepoRoot -RepoRoot $script:MvRepoRoot } | Should Throw 'inside the public repository'
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root -RemoteUrl 'https://github.com/ABlueAI/AgentCommandCenter.git'
            { Assert-MvVaultClone -Path $v -RepoRoot $script:MvRepoRoot } | Should Throw 'public Mako repository'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'register-vault-memory: config and task definitions' {
    It 'writes the vault and the harvest repositories as JSON the Node script reads' {
        $json = Get-MvConfigJson -VaultPath 'D:\Vault' -Repos @('ABlueAI/AgentCommandCenter')
        $o = $json | ConvertFrom-Json
        $o.vault | Should Be 'D:\Vault'
        @($o.harvestRepos).Count | Should Be 1
        @($o.harvestRepos)[0] | Should Be 'ABlueAI/AgentCommandCenter'
        { Get-MvConfigJson -VaultPath 'D:\Vault' -Repos @('not a repo') } | Should Throw 'owner/name'
    }

    It 'defines the tidy and the check with the task wrapper and the given times' {
        $d = @(Get-MvTaskDefinitions -ScriptsDir 'C:\Mako\scripts' -TidyAt '02:17' -CheckAt '07:43')
        $d.Count | Should Be 2
        $d[0].Name | Should Be 'Mako vault tidy'
        $d[0].At | Should Be '02:17'
        $d[0].Wake | Should Be $true
        $d[0].Argument | Should Be '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\Mako\scripts\vault-memory-task.ps1" -Mode Tidy'
        $d[1].Name | Should Be 'Mako vault check'
        $d[1].Argument.EndsWith('-Mode Check') | Should Be $true
        $d[1].Wake | Should Be $false
    }

    It 'defines the 15-minute sync only when asked, and refuses an empty list' {
        $d = @(Get-MvTaskDefinitions -ScriptsDir 'C:\Mako\scripts' -TidyAt '02:17' -CheckAt '07:43' -Tasks @('Sync'))
        $d.Count | Should Be 1
        $d[0].Name | Should Be 'Mako vault sync'
        $d[0].Every | Should Be 15
        $d[0].Argument.EndsWith('-Mode Sync') | Should Be $true
        { Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '02:17' -CheckAt '07:43' -Tasks @() } | Should Throw 'at least one'
    }

    It 'takes -Tasks as a list, also as one comma-separated string as -File passes it, and refuses an unknown task' {
        $d = @(Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '02:17' -CheckAt '07:43' -Tasks @('Sync,check'))
        $d.Count | Should Be 2
        ($d | ForEach-Object { $_.Mode }) -join ',' | Should Be 'Check,Sync'
        @(Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '02:17' -CheckAt '07:43' -Tasks @('Check')).Count | Should Be 1
        { Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '02:17' -CheckAt '07:43' -Tasks @('Sync,Nope') } | Should Throw 'Not a task'
    }

    It 'lets every task start and keep running on battery' {
        $s = Get-MvTaskSettings -Wake $false
        $s.DisallowStartIfOnBatteries | Should Be $false
        $s.StopIfGoingOnBatteries | Should Be $false
        $s.StartWhenAvailable | Should Be $true
    }

    It 'refuses a time that is not HH:mm' {
        { Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '2am' -CheckAt '07:43' } | Should Throw 'HH:mm'
        { Get-MvTaskDefinitions -ScriptsDir 'C:\x' -TidyAt '02:17' -CheckAt '25:00' } | Should Throw 'HH:mm'
    }
}

Describe 'register-vault-memory: registering (Task Scheduler mocked)' {
    # Only the registration is mocked: the New-ScheduledTask* cmdlets build objects in memory and
    # register nothing, so the assertions read the real objects handed to Register-ScheduledTask.
    Mock Register-ScheduledTask { $script:MvRegistered += , @{ Name = $TaskName; Path = $TaskPath; Action = $Action; Trigger = $Trigger; Settings = $Settings; Principal = $Principal } }

    It 'writes the config and registers both tasks in \Mako\, interactive and without a stored password' {
        $root = New-MvTestRoot
        $script:MvRegistered = @()
        try {
            $v = New-MvTestClone -Root $root
            $cfg = Join-Path $root 'cfg\vault-memory.json'
            $out = @(Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('ABlueAI/AgentCommandCenter') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg)
            ((Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json).vault | Should Be (Get-MakoVaultFullPath $v)
            ($out -join "`n") | Should Match 'registered: \\Mako\\Mako vault tidy daily at 02:17'
            $script:MvRegistered.Count | Should Be 2
            $tidy = $script:MvRegistered[0]
            $check = $script:MvRegistered[1]
            $tidy.Name | Should Be 'Mako vault tidy'
            $check.Name | Should Be 'Mako vault check'
            $tidy.Path | Should Be '\Mako\'
            @($tidy.Action)[0].Execute | Should Be 'powershell.exe'
            @($tidy.Action)[0].Arguments | Should Match '-File ".*\\scripts\\vault-memory-task\.ps1" -Mode Tidy$'
            @($check.Action)[0].Arguments | Should Match '-Mode Check$'
            @('Interactive', '3') -contains [string]$tidy.Principal.LogonType | Should Be $true
            @('Limited', '0') -contains [string]$tidy.Principal.RunLevel | Should Be $true
            $tidy.Settings.WakeToRun | Should Be $true
            $check.Settings.WakeToRun | Should Be $false
            $tidy.Settings.StartWhenAvailable | Should Be $true
            $tidy.Settings.DisallowStartIfOnBatteries | Should Be $false
            $tidy.Settings.StopIfGoingOnBatteries | Should Be $false
            $check.Settings.DisallowStartIfOnBatteries | Should Be $false
            $tidy.Settings.ExecutionTimeLimit | Should Be 'PT30M'
            ([datetime]@($tidy.Trigger)[0].StartBoundary).ToString('HH:mm') | Should Be '02:17'
            ([datetime]@($check.Trigger)[0].StartBoundary).ToString('HH:mm') | Should Be '07:43'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'registers the sync on the editing PC to repeat every 15 minutes and at sign-in' {
        $root = New-MvTestRoot
        $script:MvRegistered = @()
        try {
            $v = New-MvTestClone -Root $root
            $out = @(Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('ABlueAI/AgentCommandCenter') -Tasks @('Sync') -RepoRoot $script:MvRepoRoot -ConfigPath (Join-Path $root 'c.json'))
            ($out -join "`n") | Should Match 'Mako vault sync every 15 minutes and at sign-in'
            $script:MvRegistered.Count | Should Be 1
            $triggers = @($script:MvRegistered[0].Trigger)
            $triggers.Count | Should Be 2
            $triggers[0].Repetition.Interval | Should Be 'PT15M'
            [string]::IsNullOrEmpty([string]$triggers[0].Repetition.Duration) | Should Be $true
            $triggers[1].CimClass.CimClassName | Should Be 'MSFT_TaskLogonTrigger'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'with -ConfigOnly writes the config and registers nothing' {
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root
            $cfg = Join-Path $root 'vault-memory.json'
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('ABlueAI/AgentCommandCenter') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            Test-Path -LiteralPath $cfg | Should Be $true
            Assert-MockCalled Register-ScheduledTask -Times 0 -Exactly -Scope It
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'keeps the saved harvest repositories when run again without -HarvestRepo, and takes a new list when given' {
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root
            $cfg = Join-Path $root 'vault-memory.json'
            # A first set-up with no -HarvestRepo harvests Mako's own repository.
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            $c = (Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json
            @($c.harvestRepos) -join ',' | Should Be 'ABlueAI/AgentCommandCenter'
            # A list saved earlier (made-up names) survives a second run without -HarvestRepo.
            Set-Content -LiteralPath $cfg -Value '{"vault":"D:\\Old","harvestRepos":["made-up/one","made-up/two"]}'
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            $c = (Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json
            @($c.harvestRepos) -join ',' | Should Be 'made-up/one,made-up/two'
            # -HarvestRepo replaces it.
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('made-up/three') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            $c = (Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json
            @($c.harvestRepos) -join ',' | Should Be 'made-up/three'
            # A saved entry that isn't a list of names (an object, null, a bare string) is refused and left as it was.
            foreach ($saved in @('[{"x":1}]', 'null', '"made-up/one"')) {
                $text = '{"vault":"D:\\Old","harvestRepos":' + $saved + '}'
                Set-Content -LiteralPath $cfg -Value $text
                { Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly } | Should Throw "isn't a list of owner/name"
                (Get-Content -LiteralPath $cfg -Raw).Trim() | Should Be $text
            }
            # A saved empty list stays empty; a config with no harvestRepos gets the default.
            Set-Content -LiteralPath $cfg -Value '{"vault":"D:\\Old","harvestRepos":[]}'
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            @(((Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json).harvestRepos).Count | Should Be 0
            Set-Content -LiteralPath $cfg -Value '{"vault":"D:\\Old"}'
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            @(((Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json).harvestRepos) -join ',' | Should Be 'ABlueAI/AgentCommandCenter'
            # -WhatIf shows the kept list and writes nothing.
            Set-Content -LiteralPath $cfg -Value '{"vault":"D:\\Old","harvestRepos":["made-up/one"]}'
            $out = @(Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly -DryRun) -join "`n"
            $out | Should Match 'made-up/one'
            (Get-Content -LiteralPath $cfg -Raw).Trim() | Should Be '{"vault":"D:\\Old","harvestRepos":["made-up/one"]}'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'keeps the projects map when run again, and refuses to overwrite a config it cannot read' {
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root
            $cfg = Join-Path $root 'vault-memory.json'
            Set-Content -LiteralPath $cfg -Value '{"vault":"D:\\Old","harvestRepos":[],"projects":{"ABlueAI/AgentCommandCenter":"Mako"}}'
            Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('ABlueAI/AgentCommandCenter') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly | Out-Null
            $c = (Get-Content -LiteralPath $cfg -Raw) | ConvertFrom-Json
            $c.projects.'ABlueAI/AgentCommandCenter' | Should Be 'Mako'
            $c.vault | Should Be (Get-MakoVaultFullPath $v)
            Set-Content -LiteralPath $cfg -Value '{ not json'
            { Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('a/b') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -ConfigOnly } | Should Throw "can't be read"
            (Get-Content -LiteralPath $cfg -Raw).Trim() | Should Be '{ not json'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'with -WhatIf (DryRun) prints what it would do, and writes and registers nothing' {
        $root = New-MvTestRoot
        try {
            $v = New-MvTestClone -Root $root
            $cfg = Join-Path $root 'vault-memory.json'
            $out = @(Invoke-MvRegister -Vault $v -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('ABlueAI/AgentCommandCenter') -Tasks @('Sync,Check') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg -DryRun)
            ($out -join "`n") | Should Match 'what if: would register \\Mako\\Mako vault check daily at 07:43'
            ($out -join "`n") | Should Match 'what if: would register \\Mako\\Mako vault sync every 15 minutes'
            ($out -join "`n") | Should Match 'nothing was written or registered'
            Test-Path -LiteralPath $cfg | Should Be $false
            Assert-MockCalled Register-ScheduledTask -Times 0 -Exactly -Scope It
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'writes nothing and registers nothing when the vault is refused' {
        $root = New-MvTestRoot
        try {
            $cfg = Join-Path $root 'vault-memory.json'
            { Invoke-MvRegister -Vault (Join-Path $root 'nope') -TidyAt '02:17' -CheckAt '07:43' -HarvestRepo @('a/b') -RepoRoot $script:MvRepoRoot -ConfigPath $cfg } | Should Throw
            Test-Path -LiteralPath $cfg | Should Be $false
            Assert-MockCalled Register-ScheduledTask -Times 0 -Exactly -Scope It
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'vault-memory-task: the scheduled task wrapper' {
    It 'runs the tidy, logs the output and shows no toast when it passes' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $code = Invoke-MvVaultTask -Mode Tidy -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } `
                -RunNode { param($n, $s, $c) $script:ran = "$n|$s|$c"; @{ Code = 0; Output = @('Nightly tidy: ok') } } `
                -Notify { param($k) $script:notified += $k; 0 }
            $code | Should Be 0
            $script:ran | Should Be 'node.exe|C:\s\vault-memory.js|tidy'
            $script:notified.Count | Should Be 0
            (Get-Content -LiteralPath $log -Raw) | Should Match 'Tidy exit 0'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'toasts and passes the exit code on when the tidy or the check fails' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $fail = { param($n, $s, $c) @{ Code = 1; Output = @('problem: x') } }
            $notify = { param($k) $script:notified += $k; 0 }
            (Invoke-MvVaultTask -Mode Tidy -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify $notify) | Should Be 1
            (Invoke-MvVaultTask -Mode Check -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify $notify) | Should Be 1
            ($script:notified -join ',') | Should Be 'tidy-failed,check-failed'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'toasts "couldn''t check", not "missing or failed", when the check exits 4 (no network)' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $unreachable = { param($n, $s, $c) @{ Code = 4; Output = @("Vault memory check: COULDN'T CHECK: x") } }
            $notify = { param($k) $script:notified += $k; 0 }
            (Invoke-MvVaultTask -Mode Check -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $unreachable -Notify $notify) | Should Be 4
            ($script:notified -join ',') | Should Be 'check-unreachable'
            # Exit 4 means "couldn't check" only for the check: a tidy or sync exiting 4 keeps its own toast.
            (Invoke-MvVaultTask -Mode Tidy -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $unreachable -Notify $notify) | Should Be 4
            ($script:notified -join ',') | Should Be 'check-unreachable,tidy-failed'
            (Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $unreachable -Notify $notify) | Should Be 4
            ($script:notified -join ',') | Should Be 'check-unreachable,tidy-failed,sync-failed'
            # Node's own exit 4 (no COULDN'T CHECK line) from the check keeps the missing-or-failed toast.
            $nodeFour = { param($n, $s, $c) @{ Code = 4; Output = @('internal error') } }
            (Invoke-MvVaultTask -Mode Check -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $nodeFour -Notify $notify) | Should Be 4
            ($script:notified -join ',') | Should Be 'check-unreachable,tidy-failed,sync-failed,check-failed'
            (Get-Content -LiteralPath $log -Raw) | Should Match 'toast check-unreachable exit 0'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'toasts for the sync only when it starts failing, and again after it has worked' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $notify = { param($k) $script:notified += $k; 0 }
            $fail = { param($n, $s, $c) @{ Code = 1; Output = @('push failed') } }
            $ok = { param($n, $s, $c) @{ Code = 0; Output = @('ok') } }
            foreach ($run in @($fail, $fail, $fail)) { Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $run -Notify $notify | Out-Null }
            $script:notified.Count | Should Be 1
            (Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $ok -Notify $notify) | Should Be 0
            Test-Path -LiteralPath (Join-Path $root 'vault-sync-failing') | Should Be $false
            Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify $notify | Out-Null
            ($script:notified -join ',') | Should Be 'sync-failed,sync-failed'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'toasts for the sync again on the next run when the toast could not be shown' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $notify = { param($k) $script:notified += $k; 1 }
            $fail = { param($n, $s, $c) @{ Code = 1; Output = @('push failed') } }
            foreach ($i in 1..2) { Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify $notify | Out-Null }
            $script:notified.Count | Should Be 2
            Test-Path -LiteralPath (Join-Path $root 'vault-sync-failing') | Should Be $false
            (Get-Content -LiteralPath $log -Raw) | Should Match 'toast sync-failed exit 1'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'tells Blue again when a stuck sync changes its kind of failure, and once a day while it stays the same' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $marker = Join-Path $root 'vault-sync-failing'
            $script:notified = @()
            $notify = { param($k) $script:notified += $k; 0 }
            $pull = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: FAILED: git pull failed', 'vault-memory: failure kind: pull') } }
            $push = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: FAILED: git push refused', 'vault-memory: failure kind: push') } }
            $lock = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: FAILED: Another vault memory run is in progress', 'vault-memory: failure kind: lock') } }
            $day1 = { [datetime]'2026-12-03 09:00:00' }
            $day1later = { [datetime]'2026-12-03 21:45:00' }
            $day2 = { [datetime]'2026-12-04 08:00:00' }
            $go = { param($run, $now) Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $run -Notify $notify -Now $now | Out-Null }
            & $go $pull $day1
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "pull`t2026-12-03 09:00:00`t2026-12-03 09:00:00"
            & $go $pull $day1later
            & $go $lock $day1later
            $script:notified.Count | Should Be 1
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "pull`t2026-12-03 09:00:00`t2026-12-03 09:00:00"
            & $go $push $day1later
            $script:notified.Count | Should Be 2
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "push`t2026-12-03 09:00:00`t2026-12-03 21:45:00"
            & $go $push $day2
            $script:notified.Count | Should Be 3
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "push`t2026-12-03 09:00:00`t2026-12-04 08:00:00"
            & $go $push $day2
            $script:notified.Count | Should Be 3
            (Get-Content -LiteralPath $log -Raw) | Should Match 'sync still failing \(push since 2026-12-03 09:00:00; toast already shown today\)'
            ($script:notified | Select-Object -Unique) | Should Be 'sync-failed'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'reads a marker from before the kind was kept as unknown, and tells Blue once more' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $marker = Join-Path $root 'vault-sync-failing'
            Set-Content -LiteralPath $marker -Value '2026-12-03 09:00:00'
            (Read-MvSyncMarker -Path $marker).Kind | Should Be 'unknown'
            Read-MvSyncMarker -Path (Join-Path $root 'none') | Should Be $null
            $script:notified = @()
            $fail = { param($n, $s, $c) @{ Code = 1; Output = @('push failed') } }
            Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify { param($k) $script:notified += $k; 0 } -Now { [datetime]'2026-12-03 11:00:00' } | Out-Null
            $script:notified.Count | Should Be 1
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "other`t2026-12-03 09:00:00`t2026-12-03 11:00:00"
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'waits an hour after a toast before a new kind toasts, so a flaky network toasts once' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $script:notified = @()
            $pull = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: failure kind: pull') } }
            $push = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: failure kind: push') } }
            $runs = @(@($pull, '2026-12-03 09:00:00'), @($push, '2026-12-03 09:15:00'), @($pull, '2026-12-03 09:30:00'), @($push, '2026-12-03 10:05:00'))
            foreach ($r in $runs) {
                $at = [datetime]$r[1]
                $nowBlock = { $at }.GetNewClosure()
                Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $r[0] -Notify { param($k) $script:notified += $k; 0 } -Now $nowBlock | Out-Null
            }
            $script:notified.Count | Should Be 2
            (Get-Content -LiteralPath (Join-Path $root 'vault-sync-failing') -Raw).Trim() | Should Be "push`t2026-12-03 09:00:00`t2026-12-03 10:05:00"
            (Get-Content -LiteralPath $log -Raw) | Should Match 'now push; toast shown under an hour ago'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'lets a marker begun by a busy lock take the next real kind without a new toast' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            $marker = Join-Path $root 'vault-sync-failing'
            $script:notified = @()
            $lock = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: failure kind: lock') } }
            $pull = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: failure kind: pull') } }
            $at = { [datetime]'2026-12-03 09:00:00' }
            foreach ($run in @($lock, $pull)) { Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $run -Notify { param($k) $script:notified += $k; 0 } -Now $at | Out-Null }
            $script:notified.Count | Should Be 1
            (Get-Content -LiteralPath $marker -Raw).Trim() | Should Be "pull`t2026-12-03 09:00:00`t2026-12-03 09:00:00"
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'still toasts, logs and returns the exit code when the marker is a folder it cannot read or write' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 'task.log'
            New-Item -ItemType Directory -Path (Join-Path $root 'vault-sync-failing') -Force | Out-Null
            $script:notified = @()
            $fail = { param($n, $s, $c) @{ Code = 1; Output = @('vault-memory: failure kind: push') } }
            (Invoke-MvVaultTask -Mode Sync -ScriptsDir 'C:\s' -LogPath $log -FindNode { 'node.exe' } -RunNode $fail -Notify { param($k) $script:notified += $k; 0 }) | Should Be 1
            $script:notified.Count | Should Be 1
            (Get-Content -LiteralPath $log -Raw) | Should Match 'sync marker (unreadable|not written)'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'names the kind from the exit code or the failure kind line, else other' {
        Get-MvSyncFailureKind -Code 3 -Output @('not set up') | Should Be 'not-set-up'
        Get-MvSyncFailureKind -Code 2 -Output @() | Should Be 'usage'
        Get-MvSyncFailureKind -Code 1 -Output @('x', 'vault-memory: failure kind: secret ') | Should Be 'secret'
        Get-MvSyncFailureKind -Code 1 -Output @('vault-memory: failure kind: Bad;kind') | Should Be 'other'
        Get-MvSyncFailureKind -Code $null -Output @('killed') | Should Be 'other'
    }

    It 'counts a run with no exit code as failed' {
        $root = New-MvTestRoot
        try {
            $script:notified = @()
            $none = { param($n, $s, $c) @{ Output = @('killed') } }
            (Invoke-MvVaultTask -Mode Tidy -ScriptsDir 'C:\s' -LogPath (Join-Path $root 'task.log') -FindNode { 'node.exe' } -RunNode $none -Notify { param($k) $script:notified += $k; 0 }) | Should Be 1
            ($script:notified -join ',') | Should Be 'tidy-failed'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'toasts and fails when Node cannot be found' {
        $root = New-MvTestRoot
        try {
            $script:notified = @()
            $code = Invoke-MvVaultTask -Mode Tidy -ScriptsDir 'C:\s' -LogPath (Join-Path $root 't.log') -FindNode { $null } `
                -RunNode { throw 'must not run' } -Notify { param($k) $script:notified += $k; 0 }
            $code | Should Be 1
            ($script:notified -join ',') | Should Be 'node-missing'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'keeps only the last 500 log lines' {
        $root = New-MvTestRoot
        try {
            $log = Join-Path $root 't.log'
            Add-MvTaskLog -LogPath $log -Lines (1..600 | ForEach-Object { "line $_" })
            $lines = @(Get-Content -LiteralPath $log)
            $lines.Count | Should Be 500
            $lines[-1] | Should Be 'line 600'
        }
        finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'runs the real Node script end to end through the wrapper (not set up: exit 3, toast)' {
        $root = New-MvTestRoot
        $saved = $env:MAKO_VAULT_MEMORY_CONFIG
        try {
            $env:MAKO_VAULT_MEMORY_CONFIG = Join-Path $root 'missing.json'
            $script:notified = @()
            $code = Invoke-MvVaultTask -Mode Check -ScriptsDir $here -LogPath (Join-Path $root 't.log') -Notify { param($k) $script:notified += $k; 0 }
            $code | Should Be 3
            ($script:notified -join ',') | Should Be 'check-failed'
            (Get-Content -LiteralPath (Join-Path $root 't.log') -Raw) | Should Match 'not set up on this PC'
        }
        finally {
            $env:MAKO_VAULT_MEMORY_CONFIG = $saved
            Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

Describe 'vault-memory-toast: fixed text only' {
    It 'has a title and a line for each kind, with no path or placeholder in them' {
        foreach ($k in @('tidy-failed', 'check-failed', 'check-unreachable', 'sync-failed', 'note-failed', 'node-missing')) {
            $t = @(Get-MvToastText -Kind $k)
            $t.Count | Should Be 2
            ($t -join ' ') | Should Match '^Mako vault memory'
            ($t -join ' ') | Should Not Match '[A-Za-z]:\\|\{|\$'
        }
    }

    It 'refuses an unknown kind' {
        { Get-MvToastText -Kind 'something' } | Should Throw 'Unknown toast kind'
    }

    It 'runs as a script with -PrintOnly and exits 0, or 1 for an unknown kind' {
        $script = Join-Path $here 'vault-memory-toast.ps1'
        $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Kind note-failed -PrintOnly
        $LASTEXITCODE | Should Be 0
        ($out -join ' ') | Should Match 'a task note failed'
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Kind nope -PrintOnly 2>$null | Out-Null
        $LASTEXITCODE | Should Be 1
    }
}
