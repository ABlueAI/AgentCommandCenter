$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$listAgents = Join-Path $here 'list-agents.ps1'
$newAgent = Join-Path $here 'new-agent.ps1'
$removeAgent = Join-Path $here 'remove-agent.ps1'

Describe 'PowerShell agent worktree commands' {
    BeforeEach {
        $repoName = 'example-repo-' + [guid]::NewGuid().ToString('N')
        $fixture = @{
            Root = Join-Path $TestDrive $repoName
            Branch = $null
            WorktreeExit = 0
            BranchExit = 0
            Status = @()
            StatusExit = 0
            Unpushed = '0'
            Tracked = @()
            LsFilesExit = 0
            ModulesDir = $null
            ModulesExit = 0
            Link = $null
            LinkAtRemove = $null
            OnRemove = $null
            WorktreeCommon = $null
            RepoCommon = $null
            Listing = @()
            ListExit = 0
            Calls = New-Object 'System.Collections.Generic.List[string]'
        }
        $worktree = Join-Path $TestDrive "$repoName-sample-task"

        # Shadow the native command. Every expected call is recorded, and any other call throws.
        function git {
            $command = $args -join '|'
            $fixture.Calls.Add($command)
            # A real Git sets the exit code on every call; the scripts check it after each one (PR #323).
            $global:LASTEXITCODE = 0
            switch -Wildcard -CaseSensitive ($command) {
                'rev-parse|--show-toplevel' { return $fixture.Root }
                'branch|--list|agent/*' { $global:LASTEXITCODE = $fixture.BranchExit; return $fixture.Branch }
                'worktree|list' { return 'fixture worktree listing' }
                '-C|*|worktree|list|--porcelain' { $global:LASTEXITCODE = $fixture.ListExit; return $fixture.Listing }
                'worktree|add|*' { $global:LASTEXITCODE = $fixture.WorktreeExit }
                'worktree|remove|*' { $global:LASTEXITCODE = $fixture.WorktreeExit }
                '-c|core.fsmonitor=false|worktree|remove|*' {
                    # Whether a planted link was still there when Git's remove ran (issue #810).
                    if ($fixture.Link) { $fixture.LinkAtRemove = Test-Path -LiteralPath $fixture.Link }
                    if ($fixture.OnRemove) { & $fixture.OnRemove }
                    $global:LASTEXITCODE = $fixture.WorktreeExit
                }
                '-C|*|rev-parse|--path-format=absolute|--git-common-dir' {
                    if ($fixture.RepoCommon) { return $fixture.RepoCommon }
                    return (Join-Path $fixture.Root '.git')
                }
                '-c|core.fsmonitor=false|-C|*|rev-parse|--path-format=absolute|--git-common-dir' {
                    if ($fixture.WorktreeCommon) { return $fixture.WorktreeCommon }
                    return (Join-Path $fixture.Root '.git')
                }
                '-c|core.fsmonitor=false|-C|*|status|--porcelain=v1|--untracked-files=all' {
                    $global:LASTEXITCODE = $fixture.StatusExit
                    return $fixture.Status
                }
                '-c|core.fsmonitor=false|-C|*|rev-list|--count|HEAD|--not|--remotes' { return $fixture.Unpushed }
                '-c|core.fsmonitor=false|-C|*|ls-files|-s|-z' { $global:LASTEXITCODE = $fixture.LsFilesExit; return $fixture.Tracked }
                '-c|core.fsmonitor=false|-C|*|rev-parse|--path-format=absolute|--git-path|modules' {
                    $global:LASTEXITCODE = $fixture.ModulesExit
                    if ($fixture.ModulesDir) { return $fixture.ModulesDir }
                    return (Join-Path $TestDrive 'no-modules-folder-here')
                }
                default { throw "Unexpected git call: $command" }
            }
        }

        $previousExitCode = $global:LASTEXITCODE
    }

    AfterEach {
        $global:LASTEXITCODE = $previousExitCode
    }

    It 'lists the worktrees for the resolved repository' {
        & $listAgents 6>$null | Should Be 'fixture worktree listing'
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel, worktree|list'
    }

    It 'refuses to list worktrees outside a repository' {
        $fixture.Root = $null
        { & $listAgents } | Should Throw 'Not inside a git repository'
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel'
    }

    It 'creates an agent branch and worktree from the requested base' {
        & $newAgent -Task 'sample-task' -Base 'develop' 6>$null
        ($fixture.Calls -join ', ') | Should Be "rev-parse|--show-toplevel, branch|--list|agent/sample-task, worktree|add|-b|agent/sample-task|${worktree}|develop"
    }

    It 'creates the worktree in the folder -WorktreePath names (S73)' {
        $custom = Join-Path $TestDrive 'mako worktrees\repo-key\abcdefgh'
        & $newAgent -Task 'sample-task' -WorktreePath $custom 6>$null
        ($fixture.Calls -join ', ') | Should Be "rev-parse|--show-toplevel, branch|--list|agent/sample-task, worktree|add|-b|agent/sample-task|${custom}|main"
    }

    It 'attaches an existing agent branch to the new worktree' {
        $fixture.Branch = 'agent/sample-task'
        & $newAgent -Task 'sample-task' 6>$null
        ($fixture.Calls -join ', ') | Should Be "rev-parse|--show-toplevel, branch|--list|agent/sample-task, worktree|add|${worktree}|agent/sample-task"
    }

    It 'reuses an existing worktree that Git lists on the agent branch, without writing to Git' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        # Git for Windows lists paths with forward slashes; the script compares full paths.
        $fixture.Listing = @("worktree $($fixture.Root)", 'HEAD 1111111', 'branch refs/heads/main', '',
            "worktree $($worktree.Replace('\', '/'))", 'HEAD 2222222', 'branch refs/heads/agent/sample-task', '')
        $output = (& $newAgent -Task 'sample-task' 6>&1 | Out-String)
        $output | Should Match 'reusing'
        ($fixture.Calls -join ', ') | Should Be "rev-parse|--show-toplevel, -C|$($fixture.Root)|worktree|list|--porcelain"
    }

    It 'refuses to reuse a folder that is <Scenario>' -TestCases @(
        @{ Scenario = 'not a worktree of the repository'; Extra = @() }
        @{ Scenario = 'a worktree on another branch'; Extra = @('worktree {worktree}', 'HEAD 2222222', 'branch refs/heads/agent/other-task', '') }
        @{ Scenario = 'a plain folder while the agent branch is checked out elsewhere'
           Extra = @('worktree {elsewhere}', 'HEAD 3333333', 'branch refs/heads/agent/sample-task', '') }
        @{ Scenario = 'listed by Git as prunable'
           Extra = @('worktree {worktree}', 'HEAD 4444444', 'branch refs/heads/agent/sample-task', 'prunable gitdir file points to non-existent location', '') }
    ) {
        param($Scenario, $Extra)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Listing = @("worktree $($fixture.Root)", 'HEAD 1111111', 'branch refs/heads/main', '')
        $fixture.Listing += @($Extra | ForEach-Object {
            $_.Replace('{worktree}', $worktree).Replace('{elsewhere}', (Join-Path $TestDrive 'elsewhere'))
        })
        { & $newAgent -Task 'sample-task' 6>$null } | Should Throw 'is not a worktree of this repository on branch agent/sample-task'
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|add'
    }

    It 'refuses to reuse a path that is a file' {
        Set-Content -LiteralPath $worktree -Value 'not a folder'
        { & $newAgent -Task 'sample-task' 6>$null } | Should Throw 'is not a folder'
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel'
    }

    It 'refuses to reuse a folder when Git cannot list the worktrees' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.ListExit = 128
        { & $newAgent -Task 'sample-task' 6>$null } | Should Throw 'Could not list'
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|add'
    }

    It '<Script> refuses the task name <Name> before running Git' -TestCases @(
        @{ Script = 'new-agent'; Name = 'Upper' }
        @{ Script = 'new-agent'; Name = '../escape' }
        @{ Script = 'new-agent'; Name = '-flag' }
        @{ Script = 'new-agent'; Name = 'two words' }
        @{ Script = 'new-agent'; Name = ('a' * 65) }
        @{ Script = 'new-agent'; Name = "sample-task`n" }
        @{ Script = 'remove-agent'; Name = "sample-task`n" }
        @{ Script = 'remove-agent'; Name = '..' }
        @{ Script = 'remove-agent'; Name = 'nested/task' }
        @{ Script = 'remove-agent'; Name = 'Sample-Task' }
    ) {
        param($Script, $Name)
        $target = if ($Script -eq 'new-agent') { $newAgent } else { $removeAgent }
        { & $target -Task $Name 6>$null } | Should Throw 'Task name may contain only'
        $fixture.Calls.Count | Should Be 0
    }

    It '<Script> refuses the Windows device name <Name> before running Git' -TestCases @(
        @{ Script = 'new-agent'; Name = 'con' }
        @{ Script = 'new-agent'; Name = 'lpt1' }
        @{ Script = 'remove-agent'; Name = 'nul' }
    ) {
        param($Script, $Name)
        $target = if ($Script -eq 'new-agent') { $newAgent } else { $removeAgent }
        { & $target -Task $Name 6>$null } | Should Throw 'Windows reserved device name'
        $fixture.Calls.Count | Should Be 0
    }

    It 'new-agent accepts a 64-character task name' {
        $long = 'a' * 64
        & $newAgent -Task $long 6>$null
        ($fixture.Calls -join ', ') | Should Match "worktree\|add\|-b\|agent/$long\|"
    }

    It 'new-agent refuses the base <Base> before running Git' -TestCases @(
        @{ Base = '--upload-pack=evil' }
        @{ Base = '-b' }
        @{ Base = 'main extra' }
        @{ Base = '' }
        @{ Base = "main`t" }
    ) {
        param($Base)
        { & $newAgent -Task 'sample-task' -Base $Base 6>$null } | Should Throw 'Base must be'
        $fixture.Calls.Count | Should Be 0
    }

    It 'checks the worktree, then removes it without force and leaves its branch alone' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        & $removeAgent -Task 'sample-task' 6>$null
        $noMonitor = '-c|core.fsmonitor=false'
        ($fixture.Calls -join ', ') | Should Be ("rev-parse|--show-toplevel, " +
            "-C|$($fixture.Root)|rev-parse|--path-format=absolute|--git-common-dir, " +
            "$noMonitor|-C|${worktree}|rev-parse|--path-format=absolute|--git-common-dir, " +
            "$noMonitor|-C|${worktree}|status|--porcelain=v1|--untracked-files=all, " +
            "$noMonitor|-C|${worktree}|rev-list|--count|HEAD|--not|--remotes, " +
            "$noMonitor|-C|${worktree}|ls-files|-s|-z, " +
            "$noMonitor|-C|${worktree}|rev-parse|--path-format=absolute|--git-path|modules, $noMonitor|worktree|remove|${worktree}")
    }

    It 'cuts an untracked junction inside the worktree before Git''s remove, and leaves its target alone (issue #810)' {
        $packages = Join-Path $TestDrive 'main-copy-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $packages 'keep.txt') -Value 'main copy'
        $nested = Join-Path $worktree 'app'
        [void](New-Item -ItemType Directory -Path $nested -ErrorAction Stop)
        $fixture.Link = Join-Path $nested 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        # A junction inside the target: the walk must never go through the link and cut it.
        $deeper = Join-Path $TestDrive 'main-copy-deeper'
        [void](New-Item -ItemType Directory -Path $deeper -ErrorAction Stop)
        $inner = Join-Path $packages 'inner-link'
        [void](New-Item -ItemType Junction -Path $inner -Target $deeper -ErrorAction Stop)
        & $removeAgent -Task 'sample-task' 6>$null
        $fixture.LinkAtRemove | Should Be $false
        Test-Path -LiteralPath (Join-Path $packages 'keep.txt') | Should Be $true
        Test-Path -LiteralPath $inner | Should Be $true
    }

    It 'puts the packages junction back, same target, when Git''s remove fails after the cut' {
        # Its own name: Pester 3 keeps TestDrive's files for the whole Describe.
        $packages = Join-Path $TestDrive 'cut-then-fail-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $packages 'keep.txt') -Value 'main copy'
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        $fixture.Listing = @("worktree $($fixture.Root)", '', "worktree $worktree", '')
        $fixture.WorktreeExit = 42
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        $fixture.LinkAtRemove | Should Be $false
        $message | Should Match 'Could not remove the worktree\. Its links were put back as they were'
        $message.Contains($fixture.Link) | Should Be $true
        $message | Should Not Match 'still cut'
        $back = Get-Item -LiteralPath $fixture.Link -Force
        [string]$back.LinkType | Should Be 'Junction'
        [string](@($back.Target) | Select-Object -First 1) | Should Be $packages
        Test-Path -LiteralPath (Join-Path $fixture.Link 'keep.txt') | Should Be $true
    }

    It 'names a link it could not put back as still cut when Git''s remove fails' {
        $packages = Join-Path $TestDrive 'cut-then-gone-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        # The target is gone by the time Git fails, so the junction can't be made again.
        $fixture.OnRemove = { Remove-Item -LiteralPath $packages -Recurse -Force }.GetNewClosure()
        $fixture.Listing = @("worktree $($fixture.Root)", '', "worktree $worktree", '')
        $fixture.WorktreeExit = 42
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        $message | Should Match 'Could not remove the worktree\. These links are still cut, so recreate any you still need'
        $message.Contains($fixture.Link) | Should Be $true
        $message | Should Not Match 'put back as they were'
        [bool](Get-Item -LiteralPath $fixture.Link -Force -ErrorAction SilentlyContinue) | Should Be $false
    }

    It 'puts nothing back when Git no longer lists the worktree after its remove failed (Git removed part of it)' {
        $packages = Join-Path $TestDrive 'cut-then-unlisted-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        # Git's list holds only the main folder: Git dropped its record of this worktree.
        $fixture.Listing = @("worktree $($fixture.Root)", '')
        $fixture.WorktreeExit = 42
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        $message | Should Match 'Could not remove the worktree, and Git may have removed part of it: Git no longer lists it, and the folder is still there'
        $message | Should Match 'No link was put back; these links are cut'
        $message.Contains($fixture.Link) | Should Be $true
        $message | Should Not Match 'put back as they were'
        [bool](Get-Item -LiteralPath $fixture.Link -Force -ErrorAction SilentlyContinue) | Should Be $false
    }

    It 'puts nothing back when Git''s list of worktrees can''t be read after its remove failed' {
        $packages = Join-Path $TestDrive 'cut-then-nolist-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        $fixture.ListExit = 128
        $fixture.WorktreeExit = 42
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        $message | Should Match 'Git''s list of worktrees could not be read'
        [bool](Get-Item -LiteralPath $fixture.Link -Force -ErrorAction SilentlyContinue) | Should Be $false
    }

    It 'makes nothing where something already is at the link path when Git''s remove fails' {
        $packages = Join-Path $TestDrive 'cut-then-taken-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        $link = $fixture.Link
        # While Git runs, a real folder with a file takes the link's place.
        $fixture.OnRemove = { [void](New-Item -ItemType Directory -Path $link -ErrorAction Stop); Set-Content -LiteralPath (Join-Path $link 'new.txt') -Value 'new' }.GetNewClosure()
        $fixture.Listing = @("worktree $($fixture.Root)", '', "worktree $worktree", '')
        $fixture.WorktreeExit = 42
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        $message | Should Match 'These links are still cut'
        $message | Should Not Match 'put back as they were'
        $kept = Get-Item -LiteralPath $link -Force
        [string]$kept.LinkType | Should Be ''
        Test-Path -LiteralPath (Join-Path $link 'new.txt') | Should Be $true
    }

    It 'cuts a put-back link again, without touching its target, when it comes back different' {
        $packages = Join-Path $TestDrive 'cut-then-different-packages'
        $other = Join-Path $TestDrive 'cut-then-different-other'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $other -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $other 'other.txt') -Value 'other'
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $packages -ErrorAction Stop)
        $fixture.Listing = @("worktree $($fixture.Root)", '', "worktree $worktree", '')
        $fixture.WorktreeExit = 42
        # Shadow New-Item for the script's put-back only: it makes the junction to another folder.
        function New-Item {
            param($ItemType, $Path, $Target, $ErrorAction)
            Microsoft.PowerShell.Management\New-Item -ItemType Junction -Path $Path -Target $other -ErrorAction Stop
        }
        $message = $null
        try { & $removeAgent -Task 'sample-task' 6>$null } catch { $message = $_.Exception.Message }
        Remove-Item Function:\New-Item
        $message | Should Match 'These links are still cut'
        $message | Should Not Match 'put back as they were|check them by hand'
        [bool](Get-Item -LiteralPath $fixture.Link -Force -ErrorAction SilentlyContinue) | Should Be $false
        Test-Path -LiteralPath (Join-Path $other 'other.txt') | Should Be $true
    }

    It 'leaves a link Git tracks to Git''s own remove' {
        $target = Join-Path $TestDrive 'tracked-target'
        [void](New-Item -ItemType Directory -Path $target -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        # In a subfolder, so Git's forward slashes must match the folder's backslashes.
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'docs') -ErrorAction Stop)
        $fixture.Link = Join-Path $worktree 'docs\link'
        [void](New-Item -ItemType Junction -Path $fixture.Link -Target $target -ErrorAction Stop)
        $fixture.Tracked = @("100644 1111111111111111111111111111111111111111 0`tREADME.md`0120000 2222222222222222222222222222222222222222 0`tdocs/link`0")
        & $removeAgent -Task 'sample-task' 6>$null
        $fixture.LinkAtRemove | Should Be $true
    }

    It 'refuses, cutting nothing, when a folder inside the worktree has its own .git (Codex P2 on 8dcbc61)' {
        $packages = Join-Path $TestDrive 'submodule-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        $sub = Join-Path $worktree 'vendor\lib'
        [void](New-Item -ItemType Directory -Path $sub -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $sub '.git') -Value 'gitdir: ../../.git/modules/lib'
        # A link inside the submodule, which the parent's ls-files doesn't list.
        $inner = Join-Path $sub 'linked'
        [void](New-Item -ItemType Junction -Path $inner -Target $packages -ErrorAction Stop)
        # And an untracked link outside it, so the refusal is shown to come before any cut.
        $outer = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $outer -Target $packages -ErrorAction Stop)
        & $removeAgent -Task 'sample-task' 2>$null 6>$null
        $LASTEXITCODE | Should Be 3
        Test-Path -LiteralPath $inner | Should Be $true
        Test-Path -LiteralPath $outer | Should Be $true
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'refuses, cutting nothing, when the index has a submodule (a gitlink), as Git''s own remove would (review run 4 on PR #821)' {
        $packages = Join-Path $TestDrive 'gitlink-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $outer = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $outer -Target $packages -ErrorAction Stop)
        $fixture.Tracked = @("100644 1111111111111111111111111111111111111111 0`t.gitmodules`0160000 3333333333333333333333333333333333333333 0`tlib`0")
        # Checked out: the submodule's folder has its `.git` file.
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'lib') -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $worktree 'lib\.git') -Value 'gitdir: ../.git/modules/lib'
        & $removeAgent -Task 'sample-task' 2>$null 6>$null
        $LASTEXITCODE | Should Be 3
        Test-Path -LiteralPath $outer | Should Be $true
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'removes a worktree whose submodule was never checked out, as Git does (review run 5 on PR #821)' {
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'lib') -ErrorAction Stop)
        $fixture.Tracked = @("100644 1111111111111111111111111111111111111111 0`t.gitmodules`0160000 3333333333333333333333333333333333333333 0`tlib`0")
        & $removeAgent -Task 'sample-task' 6>$null
        ($fixture.Calls -join ', ') | Should Match 'worktree\|remove'
    }

    It 'refuses, cutting nothing, when the worktree''s Git folder keeps a modules folder (left by git submodule deinit)' {
        $packages = Join-Path $TestDrive 'modules-packages'
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $outer = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $outer -Target $packages -ErrorAction Stop)
        $fixture.ModulesDir = Join-Path $TestDrive 'kept-modules'
        [void](New-Item -ItemType Directory -Path $fixture.ModulesDir -ErrorAction Stop)
        & $removeAgent -Task 'sample-task' 2>$null 6>$null
        $LASTEXITCODE | Should Be 3
        Test-Path -LiteralPath $outer | Should Be $true
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'refuses, removing nothing, when the modules folder cannot be read' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.ModulesExit = 128
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'nothing was removed'
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'refuses, running no Git in it, when the agent folder is itself a junction' {
        $elsewhere = Join-Path $TestDrive 'folder-link-target'
        [void](New-Item -ItemType Directory -Path $elsewhere -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $elsewhere 'keep.txt') -Value 'not the worktree'
        [void](New-Item -ItemType Junction -Path $worktree -Target $elsewhere -ErrorAction Stop)
        try {
            { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'is itself a junction or link'
            ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel'
            Test-Path -LiteralPath (Join-Path $elsewhere 'keep.txt') | Should Be $true
        } finally {
            # The junction alone, never its target, so later tests can make the folder again.
            [System.IO.Directory]::Delete($worktree, $false)
        }
    }

    It 'refuses, removing nothing, when the tracked files cannot be listed' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.LsFilesExit = 128
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'nothing was removed'
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'remove-agent has no force switch' {
        (Get-Command $removeAgent).Parameters.ContainsKey('Force') | Should Be $false
        (Get-Content -Raw $removeAgent) | Should Not Match '--force'
    }

    It 'remove-agent refuses a worktree with uncommitted files and never calls worktree remove' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Status = @(' M app.js', '?? notes.txt')
        & $removeAgent -Task 'sample-task' 2>$null 6>$null
        $LASTEXITCODE | Should Be 3
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'remove-agent refuses a worktree with unpushed commits and never calls worktree remove' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Unpushed = '2'
        & $removeAgent -Task 'sample-task' 2>$null 6>$null
        $LASTEXITCODE | Should Be 3
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'remove-agent refuses, removing nothing, when git status fails' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.StatusExit = 128
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'nothing was removed'
        ($fixture.Calls -join ', ') | Should Not Match 'rev-list|worktree\|remove'
    }

    It 'remove-agent refuses a worktree whose Git directory is not the repository''s own' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.WorktreeCommon = Join-Path $TestDrive 'planted-gitdir'
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'not a worktree of this repository'
        ($fixture.Calls -join ', ') | Should Not Match 'status|rev-list|worktree\|remove'
    }

    It 'remove-agent refuses a Git directory whose path is almost the repository''s own (<What>)' -TestCases @(
        @{ What = 'a soft hyphen inside'; GitName = ('.g' + [char]0xAD + 'it') }
        @{ What = 'a no-break space at the end'; GitName = ('.git' + [char]0xA0) }
        @{ What = 'a wide space at the end'; GitName = ('.git' + [char]0x3000) }
        @{ What = 'a next-line sign at the end'; GitName = ('.git' + [char]0x85) }
        @{ What = 'a zero-width space at the end'; GitName = ('.git' + [char]0x200B) }
        @{ What = 'a dot at the end'; GitName = '.git.' }
        @{ What = 'a space at the end'; GitName = '.git ' }
        @{ What = 'dots and spaces at the end'; GitName = '.git. .' }
        @{ What = 'a slash at the end'; GitName = '.git/' }
        @{ What = 'a stream name'; GitName = '.git::$INDEX_ALLOCATION' }
    ) {
        param($What, $GitName)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.WorktreeCommon = "$($fixture.Root)\$GitName"
        Push-Location $TestDrive
        try { { & $removeAgent -Task sample-task } | Should Throw 'is not a worktree of this repository' } finally { Pop-Location }
        ($fixture.Calls -join ', ') | Should Not Match 'status|worktree\|remove'
    }

    It 'remove-agent refuses when Git''s answer about its directory cannot be read (<What>)' -TestCases @(
        @{ What = 'a letter that cannot be read, in both answers'; Common = "C:\r$([char]0xFFFD)po\.git"; Repo = "C:\r$([char]0xFFFD)po\.git" }
        @{ What = 'two lines'; Common = @('C:\repo', '.git'); Repo = 'C:\repo .git' }
    ) {
        param($What, $Common, $Repo)
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.WorktreeCommon = $Common
        $fixture.RepoCommon = $Repo
        { & $removeAgent -Task sample-task } | Should Throw 'Could not read where'
        ($fixture.Calls -join ', ') | Should Not Match 'status|worktree\|remove'
    }

    It 'remove-agent accepts a Git directory that differs only by slashes and letter case' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.WorktreeCommon = (Join-Path $fixture.Root '.git').ToUpperInvariant().Replace('\', '/')
        & $removeAgent -Task sample-task 6>$null
        ($fixture.Calls -join ', ') | Should Match 'worktree\|remove'
    }

    It 'remove-agent finds a folder with [ and ] in its path' {
        $fixture.Root = Join-Path $TestDrive "[x] $repoName"
        [void][System.IO.Directory]::CreateDirectory("$($fixture.Root)-sample-task")
        & $removeAgent -Task sample-task 6>$null
        ($fixture.Calls -join ', ') | Should Match 'worktree\|remove'
    }

    It 'remove-agent refuses, removing nothing, when the unpushed count cannot be read' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.Unpushed = 'not a number'
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'nothing was removed'
        ($fixture.Calls -join ', ') | Should Not Match 'worktree\|remove'
    }

    It 'refuses to call Git worktree remove when its target is missing' {
        { & $removeAgent -Task 'sample-task' } | Should Throw 'No worktree found'
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel'
    }

    It 'new-agent passes on Git''s exit code when Git cannot add the worktree' {
        $fixture.WorktreeExit = 42
        $output = (& $newAgent -Task 'sample-task' 6>&1 | Out-String)
        $LASTEXITCODE | Should Be 42
        $output | Should Not Match 'Agent worktree ready'
    }

    It 'new-agent refuses when Git cannot check the branch' {
        $fixture.BranchExit = 42
        { & $newAgent -Task 'sample-task' } | Should Throw 'Could not check the worktree branch'
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel, branch|--list|agent/sample-task'
    }

    It 'remove-agent refuses when Git cannot remove the worktree' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        $fixture.WorktreeExit = 42
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'Could not remove the worktree'
    }
}

# Real Git, real worktrees: the script is run the way app/main.js runs it (a child PowerShell with
# -File), so its exit code and its stderr reason are what the app sees.
Describe 'remove-agent.ps1 against real Git worktrees' {
    BeforeEach {
        $gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
        $psExe = (Get-Process -Id $PID).Path
        function Invoke-TestGit {
            $previous = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            $out = & $gitExe -c user.name=mako-test -c user.email=mako-test@invalid -c init.defaultBranch=main @args 2>&1
            $code = $LASTEXITCODE
            $ErrorActionPreference = $previous
            if ($code -ne 0) { throw "git $($args -join ' ') failed: $($out | Out-String)" }
            return $out
        }
        function Invoke-Remove {
            param([string]$Digest = '')
            # Started the way app/main.js starts it, with stderr kept apart (main.js shows stderr
            # only, as stderrExcerpt). Start-Process writes the raw bytes; PowerShell's own 2> would
            # format and wrap them.
            $id = [guid]::NewGuid().ToString('N')
            $errFile = Join-Path $TestDrive "$id.err"
            $outFile = Join-Path $TestDrive "$id.out"
            $argLine = "-NoProfile -ExecutionPolicy Bypass -File `"$removeAgent`" -Task sample-task -GitExe `"$gitExe`""
            if ($Digest) { $argLine += " -IgnoredDigest $Digest" }
            $p = Start-Process -FilePath $psExe -ArgumentList $argLine -WorkingDirectory $repo -NoNewWindow -Wait -PassThru `
                -RedirectStandardError $errFile -RedirectStandardOutput $outFile
            $text = if (Test-Path -LiteralPath $errFile) { [string](Get-Content -Raw -LiteralPath $errFile) } else { '' }
            $outText = if (Test-Path -LiteralPath $outFile) { [string](Get-Content -Raw -LiteralPath $outFile) } else { '' }
            return @{ Exit = $p.ExitCode; Text = ($text -replace '\s+', ' '); Out = ($outText -replace '\s+', ' ') }
        }

        $name = 'real-repo-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
        $origin = Join-Path $TestDrive "$name-origin.git"
        $repo = Join-Path $TestDrive $name
        Invoke-TestGit init --bare $origin | Out-Null
        Invoke-TestGit init $repo | Out-Null
        # The worktree path is built the way remove-agent.ps1 builds it, from Git's own view of the
        # repository root, so a short (8.3) temp path on a Windows runner cannot make them differ.
        $top = (Invoke-TestGit -C $repo rev-parse --show-toplevel | Out-String).Trim()
        $worktree = Join-Path (Split-Path $top -Parent) "$name-sample-task"
        Set-Content -LiteralPath (Join-Path $repo 'README.md') -Value 'fixture'
        Invoke-TestGit -C $repo add README.md | Out-Null
        Invoke-TestGit -C $repo commit -m 'first' | Out-Null
        Invoke-TestGit -C $repo remote add origin $origin | Out-Null
        Invoke-TestGit -C $repo push -u origin main | Out-Null
        Invoke-TestGit -C $repo worktree add -b agent/sample-task $worktree main | Out-Null
    }

    It 'removes a clean worktree with every commit on a remote branch, and keeps its branch' {
        $r = Invoke-Remove
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
        (Invoke-TestGit -C $repo branch --list agent/sample-task | Out-String).Trim() | Should Be 'agent/sample-task'
    }

    # A project's name is part of an old agent's folder name. This file is ASCII, so the accent is built.
    It 'refuses, then removes, an agent whose project folder is named with <What>' -TestCases @(
        @{ What = 'signs'; Odd = 'neu $HOME; a, b=c + ~x!' }
        @{ What = 'an accent'; Odd = ('Caf' + [char]0xE9 + ' M' + [char]0xFC + 'ller') }
        @{ What = 'Japanese letters'; Odd = ([string][char]0x65E5 + [char]0x672C) }
    ) {
        param($What, $Odd)
        $base = Split-Path $top -Parent
        $oddRepo = Join-Path $base "$Odd $name"
        $oddTree = Join-Path $base "$Odd $name-sample-task"
        Invoke-TestGit clone $origin $oddRepo | Out-Null
        Invoke-TestGit -C $oddRepo worktree add -b agent/sample-task $oddTree origin/main | Out-Null
        $stray = Join-Path $oddTree 'stray.txt'
        [System.IO.File]::WriteAllText($stray, 'x')
        # As app/main.js runs it: the folder as the working directory, stderr read as UTF-8, the digest of no
        # ignored paths, and no window, which gives the child a console of its own in Windows' own code page,
        # whatever another suite set on the shared one.
        $run = {
            param([string]$ArgLine)
            $info = New-Object System.Diagnostics.ProcessStartInfo $psExe, "-NoProfile -ExecutionPolicy Bypass $ArgLine"
            $info.CreateNoWindow = $true
            $info.WorkingDirectory = $oddRepo
            $info.UseShellExecute = $false
            $info.RedirectStandardError = $true
            $info.StandardErrorEncoding = New-Object System.Text.UTF8Encoding $false
            $p = [System.Diagnostics.Process]::Start($info)
            $text = $p.StandardError.ReadToEnd()
            $p.WaitForExit()
            return @{ Exit = $p.ExitCode; Text = $text }
        }
        # Without this the accent would prove nothing: the child must not start on UTF-8.
        (& $run '-Command "exit [int]([Console]::OutputEncoding.CodePage -eq 65001)"').Exit | Should Be 0
        $script = "-File `"$removeAgent`" -Task sample-task -GitExe `"$gitExe`" -IgnoredDigest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        # A thrown refusal (exit 1) names the folder unspoiled too.
        $dotGit = Join-Path $oddTree '.git'
        $own = [System.IO.File]::ReadAllText($dotGit)
        (Get-Item -LiteralPath $dotGit -Force).Attributes = 'Normal'
        [System.IO.File]::WriteAllText($dotGit, "gitdir: $($origin.Replace('\', '/'))")
        $r = & $run $script
        $r.Exit | Should Be 1
        ($r.Text -replace '\s', '') | Should Match 'isnotaworktreeofthisrepository'
        ($r.Text -replace '\s', '').Contains(("$Odd $name-sample-task" -replace '\s', '')) | Should Be $true
        [System.IO.File]::WriteAllText($dotGit, $own)
        $r = & $run $script
        $r.Text | Should Match '1 uncommitted or untracked file'
        $r.Text.Contains("$Odd $name-sample-task") | Should Be $true
        $r.Exit | Should Be 3
        Test-Path -LiteralPath $stray | Should Be $true
        [System.IO.File]::Delete($stray)
        $r = & $run $script
        $r.Text | Should Be ''
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $oddTree | Should Be $false
        Test-Path -LiteralPath $oddRepo | Should Be $true
    }

    It 'refuses a worktree with an uncommitted change and an untracked file, and removes nothing' {
        Set-Content -LiteralPath (Join-Path $worktree 'README.md') -Value 'edited'
        Set-Content -LiteralPath (Join-Path $worktree 'notes.txt') -Value 'new'
        $r = Invoke-Remove
        $r.Exit | Should Be 3
        $r.Text | Should Match 'Not removed: the worktree has 2 uncommitted or untracked files and 0 commits not on any remote branch'
        Test-Path -LiteralPath (Join-Path $worktree 'notes.txt') | Should Be $true
        (Get-Content -Raw -LiteralPath (Join-Path $worktree 'README.md')).Trim() | Should Be 'edited'
    }

    It 'refuses a worktree with a commit on no remote branch, then removes it once the branch is pushed' {
        Set-Content -LiteralPath (Join-Path $worktree 'work.txt') -Value 'work'
        Invoke-TestGit -C $worktree add work.txt | Out-Null
        Invoke-TestGit -C $worktree commit -m 'agent work' | Out-Null
        $r = Invoke-Remove
        $r.Exit | Should Be 3
        $r.Text | Should Match 'Not removed: the worktree has 0 uncommitted or untracked files and 1 commit not on any remote branch'
        Test-Path -LiteralPath (Join-Path $worktree 'work.txt') | Should Be $true

        Invoke-TestGit -C $worktree push origin agent/sample-task | Out-Null
        $r = Invoke-Remove
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
        (Invoke-TestGit -C $repo branch --list agent/sample-task | Out-String).Trim() | Should Be 'agent/sample-task'
    }

    It 'refuses every worktree of a repository with no remote, since no commit is on a remote branch' {
        Invoke-TestGit -C $repo remote remove origin | Out-Null
        $r = Invoke-Remove
        $r.Exit | Should Be 3
        $r.Text | Should Match 'and 1 commit not on any remote branch'
        Test-Path -LiteralPath $worktree | Should Be $true
    }

    # -IgnoredDigest: the SHA-256 app/agent-remove.js gives (ignoredDigest), worked out there with
    # Node: of no paths, e3b0c442...; of "node_modules/", f1a9a09b.... A match here shows the script
    # hashes Git's ignored paths the way Mako does.
    It 'removes a worktree when -IgnoredDigest matches the ignored paths Mako saw (none)' {
        $r = Invoke-Remove -Digest 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
    }

    It 'removes a worktree when -IgnoredDigest matches an ignored node_modules folder' {
        Add-Content -LiteralPath (Join-Path $repo '.git\info\exclude') -Value "node_modules/`n.env"
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'node_modules') -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $worktree 'node_modules\pkg.js') -Value 'x'
        $r = Invoke-Remove -Digest 'f1a9a09b226cf8e98a4286200c5d9ebd5c28924707ac3317947f8ecf06ab167b'
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
    }

    It 'refuses, cutting and removing nothing, when an ignored file appeared after Mako''s check' {
        Add-Content -LiteralPath (Join-Path $repo '.git\info\exclude') -Value "node_modules/`n.env"
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'node_modules') -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $worktree 'node_modules\pkg.js') -Value 'x'
        Set-Content -LiteralPath (Join-Path $worktree '.env') -Value 'SECRET=1'
        $r = Invoke-Remove -Digest 'f1a9a09b226cf8e98a4286200c5d9ebd5c28924707ac3317947f8ecf06ab167b'
        $r.Exit | Should Be 3
        $r.Text | Should Match 'Not removed: the files Git ignores in the worktree changed while Mako checked it'
        $r.Text | Should Match 'this check sees 2: \.env, node_modules/'
        Test-Path -LiteralPath (Join-Path $worktree '.env') | Should Be $true
        Test-Path -LiteralPath (Join-Path $worktree 'node_modules\pkg.js') | Should Be $true
    }

    It 'refuses a malformed -IgnoredDigest, removing nothing' {
        $r = Invoke-Remove -Digest 'NOT-A-DIGEST'
        $r.Exit | Should Not Be 0
        $r.Text | Should Match 'IgnoredDigest must be 64 lowercase hex characters'
        Test-Path -LiteralPath $worktree | Should Be $true
    }

    It 'cuts ignored junctions inside the worktree, nested ones too, and keeps the files they lead to (issue #810)' {
        # Ignored for every worktree of the repository, as a packages junction is in Mako's agents.
        Add-Content -LiteralPath (Join-Path $repo '.git\info\exclude') -Value "node_modules`nbuild/"
        $packages = Join-Path $TestDrive "$name-packages"
        $cache = Join-Path $TestDrive "$name-cache"
        foreach ($dir in @($packages, $cache)) {
            [void](New-Item -ItemType Directory -Path $dir -ErrorAction Stop)
            Set-Content -LiteralPath (Join-Path $dir 'keep.txt') -Value 'main copy'
        }
        [void](New-Item -ItemType Junction -Path (Join-Path $worktree 'node_modules') -Target $packages -ErrorAction Stop)
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'build') -ErrorAction Stop)
        [void](New-Item -ItemType Junction -Path (Join-Path $worktree 'build\cache') -Target $cache -ErrorAction Stop)
        $r = Invoke-Remove
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
        $r.Out | Should Match 'Cut the link .*node_modules'
        $r.Out | Should Match 'Cut the link .*cache'
        Test-Path -LiteralPath (Join-Path $packages 'keep.txt') | Should Be $true
        Test-Path -LiteralPath (Join-Path $cache 'keep.txt') | Should Be $true
    }

    It 'refuses a worktree with a checked-out submodule, and changes nothing in it (Codex P2 on 8dcbc61)' {
        $libRepo = Join-Path $TestDrive "$name-lib"
        Invoke-TestGit init $libRepo | Out-Null
        Set-Content -LiteralPath (Join-Path $libRepo 'lib.txt') -Value 'lib'
        Invoke-TestGit -C $libRepo add lib.txt | Out-Null
        Invoke-TestGit -C $libRepo commit -m 'lib' | Out-Null
        Invoke-TestGit -C $worktree -c protocol.file.allow=always submodule add ($libRepo -replace '\\', '/') lib | Out-Null
        Invoke-TestGit -C $worktree commit -m 'add lib' | Out-Null
        Invoke-TestGit -C $worktree push origin agent/sample-task | Out-Null
        $r = Invoke-Remove
        $r.Exit | Should Be 3
        $r.Text | Should Match 'Not removed: the worktree has Git submodules \(lib\)'
        $r.Text | Should Not Match 'deinit'
        Test-Path -LiteralPath (Join-Path $worktree 'lib\lib.txt') | Should Be $true
        (Invoke-TestGit -C $worktree status --porcelain | Out-String).Trim() | Should Be ''
    }

    It 'removes a worktree whose submodule was never checked out (review run 5 on PR #821)' {
        $libRepo = Join-Path $TestDrive "$name-unpopulated-lib"
        Invoke-TestGit init $libRepo | Out-Null
        Set-Content -LiteralPath (Join-Path $libRepo 'lib.txt') -Value 'lib'
        Invoke-TestGit -C $libRepo add lib.txt | Out-Null
        Invoke-TestGit -C $libRepo commit -m 'lib' | Out-Null
        $libHead = ([string](Invoke-TestGit -C $libRepo rev-parse HEAD)).Trim()
        # A gitlink in the index with no checked-out folder, as a plain `git worktree add` leaves one.
        Invoke-TestGit -C $worktree update-index --add --cacheinfo "160000,$libHead,lib" | Out-Null
        Invoke-TestGit -C $worktree commit -m 'add an unpopulated lib' | Out-Null
        # The empty folder a plain `git worktree add` makes for it (no folder at all reads as deleted).
        [void](New-Item -ItemType Directory -Path (Join-Path $worktree 'lib') -ErrorAction Stop)
        Invoke-TestGit -C $worktree push origin agent/sample-task | Out-Null
        $r = Invoke-Remove
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $worktree | Should Be $false
    }

    It 'still refuses after git submodule deinit, and keeps an ignored junction (review run 4 on PR #821)' {
        $libRepo = Join-Path $TestDrive "$name-deinit-lib"
        Invoke-TestGit init $libRepo | Out-Null
        Set-Content -LiteralPath (Join-Path $libRepo 'lib.txt') -Value 'lib'
        Invoke-TestGit -C $libRepo add lib.txt | Out-Null
        Invoke-TestGit -C $libRepo commit -m 'lib' | Out-Null
        Invoke-TestGit -C $worktree -c protocol.file.allow=always submodule add ($libRepo -replace '\\', '/') lib | Out-Null
        Invoke-TestGit -C $worktree commit -m 'add lib' | Out-Null
        Invoke-TestGit -C $worktree push origin agent/sample-task | Out-Null
        Invoke-TestGit -C $worktree submodule deinit -f lib | Out-Null
        Add-Content -LiteralPath (Join-Path $repo '.git\info\exclude') -Value 'node_modules'
        $packages = Join-Path $TestDrive "$name-deinit-packages"
        [void](New-Item -ItemType Directory -Path $packages -ErrorAction Stop)
        Set-Content -LiteralPath (Join-Path $packages 'keep.txt') -Value 'main copy'
        $junction = Join-Path $worktree 'node_modules'
        [void](New-Item -ItemType Junction -Path $junction -Target $packages -ErrorAction Stop)
        $r = Invoke-Remove
        $r.Exit | Should Be 3
        $r.Text | Should Match 'Not removed: the worktree has Git submodules, and Git'
        Test-Path -LiteralPath $junction | Should Be $true
        Test-Path -LiteralPath (Join-Path $packages 'keep.txt') | Should Be $true
        Test-Path -LiteralPath $worktree | Should Be $true
    }

    It 'never runs a file-system monitor hook configured for the repository' {
        $marker = Join-Path $TestDrive 'fsmonitor-ran.txt'
        $hook = Join-Path $TestDrive 'fsmonitor-hook.sh'
        # Git for Windows runs the hook through its own sh: LF line endings, forward slashes.
        [System.IO.File]::WriteAllText($hook, "#!/bin/sh`necho ran > '$($marker -replace '\\', '/')'`n")
        Invoke-TestGit -C $repo config core.fsmonitor ($hook -replace '\\', '/') | Out-Null
        # Positive control: a plain `git status` in the worktree does run the hook.
        Invoke-TestGit -C $worktree status | Out-Null
        Test-Path -LiteralPath $marker | Should Be $true
        Remove-Item -LiteralPath $marker
        $r = Invoke-Remove
        $r.Exit | Should Be 0
        Test-Path -LiteralPath $marker | Should Be $false
    }
}
