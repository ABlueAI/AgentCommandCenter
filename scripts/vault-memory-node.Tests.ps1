<#
.SYNOPSIS
  Pester wrapper that runs the real Node suite for scripts/vault-memory.js (S48) inside the gate.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\vault-memory-node.Tests.ps1

  Same pattern as gemini-followup-node.Tests.ps1: run-pester.ps1 discovers only *.Tests.ps1, and
  app/run-tests.js only walks app/, so without this wrapper scripts/vault-memory.test.js would be
  orphaned. The suite uses temporary Git repositories as the vault and a fake GitHub: no network,
  no credentials, nothing outside %TEMP%.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$suite = Join-Path $here 'vault-memory.test.js'

Describe 'vault-memory Node suite (S48 wrapper)' {

    # cmd /c merges the suite's stderr natively so PS 5.1 never wraps FAIL lines in
    # NativeCommandError records; %ERRORLEVEL% propagates to $LASTEXITCODE.
    $output = cmd /c "node `"$suite`" 2>&1"
    $exit = $LASTEXITCODE
    $text = ($output | Out-String)

    It 'exists next to this wrapper (the wrapper must never silently test nothing)' {
        Test-Path -LiteralPath $suite | Should Be $true
    }

    It 'runs the real Node suite green (exit code 0)' {
        $exit | Should Be 0
    }

    It 'reports zero failed assertions in its own summary, with at least 25 passing' {
        $text | Should Match '\d+ passed, 0 failed'
        $m = [regex]::Match($text, '(\d+) passed, 0 failed')
        ([int]$m.Groups[1].Value -ge 25) | Should Be $true
    }

    It 'contains no FAIL lines' {
        $text.Contains([char]0x2717 + ' FAIL:') | Should Be $false
    }
}
