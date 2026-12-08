$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'invoke-video-scout-process.ps1')

Describe 'Video Scout process start and environment failures' {
    It 'keeps the caller exit code unchanged when the native child cannot start' {
        $missing = Join-Path $TestDrive 'missing-fixture.exe'
        $code = -123
        $tail = 'unchanged'
        $failure = $null
        try {
            Invoke-VideoScoutProcess -Executable $missing -Arguments @('--version') -WorkingDirectory $TestDrive `
                -Environment @{} -ExitCode ([ref]$code) -DiscardStandardError -StandardErrorTail ([ref]$tail)
        }
        catch { $failure = $_ }
        ($null -ne $failure) | Should Be $true
        # A rooted .exe reaches Process.Start and fails there. Keep the assertion independent
        # of the language used by the OS for the file-not-found error.
        $failure.Exception.InnerException.GetType().Name | Should Be 'Win32Exception'
        $code | Should Be -123
        $tail | Should Be 'unchanged'
    }

    It 'uses the run directory for every temp variable and keeps a minimal environment' {
        $runDirectory = [string]$TestDrive
        $environment = Get-VideoScoutProcessEnvironment -WorkingDirectory $runDirectory
        $environment.TEMP | Should Be $runDirectory
        $environment.TMP | Should Be $runDirectory
        $environment.TMPDIR | Should Be $runDirectory
        $windows = [System.Environment]::GetFolderPath('Windows')
        if ($windows) {
            $environment.SystemRoot | Should Be $windows
            $environment.Count | Should Be 4
        }
        else {
            $environment.Count | Should Be 3
        }
    }

    It 'keeps exactly the requested stderr tail length, including a boundary-sized line' {
        Get-VideoScoutStandardErrorTail -Text 'prefix-tail' -Max 4 | Should Be 'tail'
        Get-VideoScoutStandardErrorTail -Text 'tail' -Max 4 | Should Be 'tail'
    }
}
