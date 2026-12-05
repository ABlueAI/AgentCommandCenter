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
            Calls = New-Object 'System.Collections.Generic.List[string]'
        }
        $worktree = Join-Path $TestDrive "$repoName-sample-task"

        # Shadow the native command. Every expected call is recorded, and any other call throws.
        # remove-agent.ps1 calls Git through Invoke-CheckedGit, which puts --no-replace-objects,
        # its -c safe-config pairs and -C <dir> first; the mock records the directory apart and
        # matches on the rest, so each case still lists the exact Git commands it expects.
        function git {
            $rest = @($args)
            $directory = $null
            while ($rest.Count) {
                if ($rest[0] -ceq '--no-replace-objects') { $rest = @($rest | Select-Object -Skip 1) }
                elseif ($rest[0] -ceq '-c') { $rest = @($rest | Select-Object -Skip 2) }
                elseif ($rest[0] -ceq '-C') { $directory = $rest[1]; $rest = @($rest | Select-Object -Skip 2) }
                else { break }
            }
            $command = $rest -join '|'
            $fixture.Calls.Add($command)
            # A real Git sets the exit code on every call; the scripts check it after each one (PR #323).
            $global:LASTEXITCODE = 0
            switch -Wildcard ($command) {
                'rev-parse|--show-toplevel' {
                    if ($directory -and $directory -eq $worktree) { return $worktree }
                    return $fixture.Root
                }
                'rev-parse|--path-format=absolute|--git-common-dir' { return (Join-Path $fixture.Root '.git') }
                'rev-parse|--verify|HEAD' { return '0123456789abcdef0123456789abcdef01234567' }
                'branch|--list|agent/sample-task' { $global:LASTEXITCODE = $fixture.BranchExit; return $fixture.Branch }
                'worktree|list' { return 'fixture worktree listing' }
                'worktree|add|*' { $global:LASTEXITCODE = $fixture.WorktreeExit }
                'worktree|remove|*' { $global:LASTEXITCODE = $fixture.WorktreeExit }
                # A clean worktree: no risky config, no submodules, no remotes, no commits, no changes.
                'config|--list|--show-scope|--name-only|--includes' { }
                'ls-files|--stage' { }
                'remote' { }
                'log|--no-show-signature|--format=%H%x20%h%x20%s|*' { }
                '--no-optional-locks|-c|core.quotePath=false|status|*' { }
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

    It 'attaches an existing agent branch to the new worktree' {
        $fixture.Branch = 'agent/sample-task'
        & $newAgent -Task 'sample-task' 6>$null
        ($fixture.Calls -join ', ') | Should Be "rev-parse|--show-toplevel, branch|--list|agent/sample-task, worktree|add|${worktree}|agent/sample-task"
    }

    It 'reuses an existing worktree without writing to Git' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        & $newAgent -Task 'sample-task' 6>$null
        ($fixture.Calls -join ', ') | Should Be 'rev-parse|--show-toplevel'
    }

    It 'removes the worktree without force by default and leaves its branch alone' {
        [void](New-Item -ItemType Directory -Path $worktree -ErrorAction Stop)
        & $removeAgent -Task 'sample-task' 6>$null
        $head = '0123456789abcdef0123456789abcdef01234567'
        $configCheck = 'config|--list|--show-scope|--name-only|--includes, ls-files|--stage'
        $status = '--no-optional-locks|-c|core.quotePath=false|status|--porcelain=v1|--untracked-files=all|--ignored=matching|--ignore-submodules=none'
        ($fixture.Calls -join ', ') | Should Be ("rev-parse|--show-toplevel, rev-parse|--show-toplevel, " +
            "rev-parse|--path-format=absolute|--git-common-dir, rev-parse|--path-format=absolute|--git-common-dir, " +
            "$configCheck, remote, rev-parse|--verify|HEAD, log|--no-show-signature|--format=%H%x20%h%x20%s|$head, " +
            "$configCheck, $status, ls-files|--stage, $configCheck, worktree|remove|--|${worktree}")
        @($fixture.Calls | Where-Object { $_ -like '*--force*' }).Count | Should Be 0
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
        { & $removeAgent -Task 'sample-task' 6>$null } | Should Throw 'Git worktree failed (exit 42)'
    }
}
