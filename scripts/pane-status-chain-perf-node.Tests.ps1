<#
.SYNOPSIS
  Pester wrapper that runs the real Node suite for pane-status-chain-perf.js inside the standing gate.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\pane-status-chain-perf-node.Tests.ps1

  Same K5 anti-orphan form as gemini-followup-node.Tests.ps1, which app/test-reachability.test.js
  recognises: run-pester.ps1 only discovers *.Tests.ps1, so without this wrapper the Node suite
  would be orphaned. It fails Pester whenever the suite's exit code is nonzero.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$suite = Join-Path $here 'pane-status-chain-perf.test.js'

Describe 'pane-status-chain-perf Node suite' {
    It 'runs the benchmark status regression tests' {
        # cmd /c merges stderr natively (no NativeCommandError records on PS 5.1); %ERRORLEVEL%
        # reaches $LASTEXITCODE.
        $output = cmd /c "node `"$suite`" 2>&1"
        $exit = $LASTEXITCODE
        if ($exit -ne 0) { throw ($output | Out-String) }
    }
}
