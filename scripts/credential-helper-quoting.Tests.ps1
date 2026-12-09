<#
.SYNOPSIS
  Checks BLUE-CHECKLIST.md step 80's credential.helper line on Windows PowerShell 5.1 (PR #412).
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\credential-helper-quoting.Tests.ps1

  Step 80 empties the commander clone's credential helper with
  cmd /c 'git config --local credential.helper ""', so a failed fetch on H1 can't ask for a GitHub
  sign-in. Windows PowerShell 5.1 drops an empty "" argument to a native command, so the unquoted
  form (cmd /c git config --local credential.helper "") sets nothing. This suite runs both forms in
  throwaway repositories under the temp folder and reads them back with `git config --local --list`,
  the check step 80 gives Blue. No network, no GitHub, no global git config is changed.
#>
Describe 'checklist step 80: emptying the credential helper' {

    $base = Join-Path ([IO.Path]::GetTempPath()) ('mako-cred-' + [guid]::NewGuid().ToString('N'))
    $quoted = Join-Path $base 'quoted'
    $unquoted = Join-Path $base 'unquoted'
    New-Item -ItemType Directory -Path $quoted -Force | Out-Null
    New-Item -ItemType Directory -Path $unquoted -Force | Out-Null

    # cmd /c keeps git's stderr (hints) out of PowerShell's error stream on 5.1.
    Push-Location -LiteralPath $quoted
    try {
        cmd /c "git -c init.defaultBranch=main init -q 2>&1" | Out-Null
        $quotedInit = $LASTEXITCODE
        cmd /c 'git config --local credential.helper ""'
        $quotedExit = $LASTEXITCODE
        $quotedList = @(cmd /c "git config --local --list 2>&1")
    } finally { Pop-Location }

    Push-Location -LiteralPath $unquoted
    try {
        cmd /c "git -c init.defaultBranch=main init -q 2>&1" | Out-Null
        $unquotedInit = $LASTEXITCODE
        cmd /c git config --local credential.helper ""
        $unquotedList = @(cmd /c "git config --local --list 2>&1")
    } finally { Pop-Location }

    Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue

    It 'creates both throwaway repositories (the suite must never silently test nothing)' {
        $quotedInit | Should Be 0
        $unquotedInit | Should Be 0
        ($quotedList.Count -gt 0) | Should Be $true
    }

    It 'the quoted form exits 0' {
        $quotedExit | Should Be 0
    }

    It 'the quoted form sets the empty helper, shown as the line step 80 asks for' {
        ($quotedList -contains 'credential.helper=') | Should Be $true
    }

    It 'on Windows PowerShell 5.1 the unquoted form sets nothing (why step 80 quotes it)' {
        if ($PSVersionTable.PSVersion.Major -ne 5) { return }
        ($unquotedList -contains 'credential.helper=') | Should Be $false
    }
}
