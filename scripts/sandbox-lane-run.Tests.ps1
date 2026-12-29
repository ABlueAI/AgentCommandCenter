<#
.SYNOPSIS
  S74 (b), part 1: the sandboxed test lane's logon script refuses to run outside Windows Sandbox.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\sandbox-lane-run.Tests.ps1

  app/e2e/sandbox-lane-run.ps1 runs Mako's E2E checks only as WDAGUtilityAccount, Windows Sandbox's
  throwaway user. Here it runs as the CI runner's (or a PC's) own user, which is never that one, so
  it must refuse: exit code 3, a lane-report.json naming only the refused user step, and no E2E
  step started (no step logs). The Node suite app/e2e/sandbox-lane.test.js checks the rest.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path (Split-Path -Parent $here) 'app\e2e\sandbox-lane-run.ps1'

Describe 'sandbox-lane-run.ps1 outside the sandbox (S74 (b))' {

    It 'exists where this test expects it (never silently test nothing)' {
        Test-Path -LiteralPath $script | Should Be $true
    }

    It 'runs as some user other than WDAGUtilityAccount here' {
        $env:USERNAME | Should Not Be 'WDAGUtilityAccount'
    }

    $out = Join-Path $TestDrive 'out'
    New-Item -ItemType Directory -Path $out | Out-Null
    $ps = Join-Path $PSHOME 'powershell.exe'
    $output = cmd /c "`"$ps`" -NoProfile -ExecutionPolicy Bypass -File `"$script`" -OutDir `"$out`" -RepoDir `"$TestDrive`" -NoShutdown 2>&1"
    $exit = $LASTEXITCODE
    $text = ($output | Out-String)

    It 'refuses with exit code 3' {
        $exit | Should Be 3
    }

    It 'says why on stderr' {
        $text | Should Match 'refused: this runs only inside Windows Sandbox as WDAGUtilityAccount'
    }

    It 'writes a report with the refused user step and no other' {
        $reportFile = Join-Path $out 'lane-report.json'
        Test-Path -LiteralPath $reportFile | Should Be $true
        $report = Get-Content -LiteralPath $reportFile -Raw | ConvertFrom-Json
        @($report.steps).Count | Should Be 1
        $report.steps[0].id | Should Be 'sandbox-user'
        $report.steps[0].exit | Should Be 3
    }

    It 'starts no E2E step' {
        @(Get-ChildItem -LiteralPath $out -Filter '*.log').Count | Should Be 0
        Test-Path -LiteralPath (Join-Path $out 'planted') | Should Be $false
    }

    It 'refuses with exit code 2 when the out folder is missing' {
        $missing = Join-Path $TestDrive 'no-such-folder'
        cmd /c "`"$ps`" -NoProfile -ExecutionPolicy Bypass -File `"$script`" -OutDir `"$missing`" -NoShutdown 2>&1" | Out-Null
        $LASTEXITCODE | Should Be 2
    }
}
