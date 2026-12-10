$scriptPath = Join-Path $PSScriptRoot 'new-agent.ps1'
$powerShell = (Get-Process -Id $PID).Path

Describe 'new-agent worktree creation' {
    BeforeEach {
        $repo = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        git init --quiet --initial-branch=main $repo
        if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the test repository.' }
        git -C $repo -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgSign=false `
            -c "core.hooksPath=$(Join-Path $repo 'no-hooks')" commit --quiet --allow-empty -m fixture
        if ($LASTEXITCODE -ne 0) { throw 'Could not commit to the test repository.' }
    }

    It 'propagates Git failure <Scenario> without printing a success banner' -TestCases @(
        @{ Scenario = 'when the base is missing'; Base = 'missing-base'; Existing = $false }
        @{ Scenario = 'when the existing branch is already checked out'; Base = 'main'; Existing = $true }
    ) {
        param($Scenario, $Base, $Existing)
        $ErrorActionPreference = 'Continue'
        if ($Existing) {
            git -C $repo worktree add --quiet -b agent/fixture "$repo-other" main
            if ($LASTEXITCODE -ne 0) { throw 'Could not check out the fixture branch in a second worktree.' }
            $null = git -C $repo worktree add "$repo-fixture" agent/fixture 2>&1
        } else {
            $null = git -C $repo worktree add -b agent/fixture "$repo-fixture" $Base 2>&1
        }
        $expectedExit = $LASTEXITCODE
        $expectedExit | Should Not Be 0

        Push-Location -LiteralPath $repo
        try {
            $output = & $powerShell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Task fixture -Base $Base 2>&1
            $actualExit = $LASTEXITCODE
        } finally { Pop-Location }

        ($output | Out-String) | Should Match 'fatal:'
        ($output | Out-String) | Should Not Match 'Agent worktree ready'
        $actualExit | Should Be $expectedExit
        Test-Path -LiteralPath "$repo-fixture" | Should Be $false
    }

    It 'reports a created worktree on success' {
        $ErrorActionPreference = 'Continue'
        Push-Location -LiteralPath $repo
        try {
            $output = & $powerShell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Task fixture 2>&1
            $actualExit = $LASTEXITCODE
        } finally { Pop-Location }

        $actualExit | Should Be 0
        ($output | Out-String) | Should Match 'Agent worktree ready'
        Test-Path -LiteralPath "$repo-fixture" -PathType Container | Should Be $true
    }

    It 'creates the worktree at -WorktreePath outside the repository folder, in a path with spaces (S73)' {
        $ErrorActionPreference = 'Continue'
        $target = Join-Path $TestDrive ('store dir with spaces\' + [guid]::NewGuid().ToString('N') + '\abcdefgh')
        Push-Location -LiteralPath $repo
        try {
            $output = & $powerShell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Task abcdefgh -WorktreePath $target 2>&1
            $actualExit = $LASTEXITCODE
        } finally { Pop-Location }

        $actualExit | Should Be 0
        ($output | Out-String) | Should Match 'Agent worktree ready'
        Test-Path -LiteralPath $target -PathType Container | Should Be $true
        Test-Path -LiteralPath "$repo-abcdefgh" | Should Be $false
        (git -C $target rev-parse --abbrev-ref HEAD) | Should Be 'agent/abcdefgh'
    }

    It 'reuses its own worktree on a second run, and refuses a plain folder at the worktree path' {
        $ErrorActionPreference = 'Continue'
        Push-Location -LiteralPath $repo
        try {
            $null = & $powerShell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Task fixture 2>&1
            $firstExit = $LASTEXITCODE
            $again = & $powerShell -NoProfile -ExecutionPolicy Bypass -File $scriptPath -Task fixture 2>&1
            $againExit = $LASTEXITCODE
            # A folder that Git doesn't list as a worktree, where the next task's worktree would go.
            $top = (git -C $repo rev-parse --show-toplevel | Out-String).Trim()
            $plain = Join-Path (Split-Path $top -Parent) ((Split-Path $top -Leaf) + '-planted')
            [void](New-Item -ItemType Directory -Path $plain -ErrorAction Stop)
            # Raw stderr through Start-Process, as remove-agent's real-Git tests do: PowerShell's own
            # 2> would format and wrap a long error line.
            $errFile = Join-Path $TestDrive 'planted.err'
            $p = Start-Process -FilePath $powerShell -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Task planted" `
                -WorkingDirectory $repo -NoNewWindow -Wait -PassThru -RedirectStandardError $errFile `
                -RedirectStandardOutput (Join-Path $TestDrive 'planted.out')
            $refusedExit = $p.ExitCode
            $refused = ([string](Get-Content -Raw -LiteralPath $errFile)) -replace '\s+', ' '
        } finally { Pop-Location }

        $firstExit | Should Be 0
        $againExit | Should Be 0
        ($again | Out-String) | Should Match 'reusing'
        $refusedExit | Should Not Be 0
        $refused | Should Match 'is not a worktree of this repository on branch agent/planted'
        (git -C $repo branch --list agent/planted | Out-String).Trim() | Should Be ''
    }
}
