#Requires -Version 5.1
<#
.SYNOPSIS
  Show a Windows toast for a vault memory failure (S48, docs/VAULT-MEMORY.md).
.DESCRIPTION
  Fixed text only: never a path, a task title or vault text, so nothing private shows on screen or
  in Windows' notification history. Uses Windows PowerShell's own app ID, which every Windows 10
  and 11 PC has registered, so the toast doesn't depend on Mako's shortcut. Exits 1 if the toast
  can't be shown (the caller reports that; the nightly report and the morning check still say it).
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\vault-memory-toast.ps1 -Kind tidy-failed
#>
param(
    [string]$Kind,
    [switch]$PrintOnly
)

$script:MvToastAppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'

function Get-MvToastText {
    param([Parameter(Mandatory = $true)][string]$Kind)
    switch ($Kind) {
        'tidy-failed' { return @('Mako vault memory: nightly tidy failed', "Read tonight's note in the vault's Mako/System/Nightly folder.") }
        'check-failed' { return @('Mako vault memory: last night''s tidy is missing or failed', 'Read the newest note in the vault''s Mako/System/Nightly folder.') }
        'check-unreachable' { return @('Mako vault memory: couldn''t check last night''s tidy', 'The vault repository couldn''t be reached, so nothing is known about the night. Once online, read the newest note in Mako/System/Nightly.') }
        'sync-failed' { return @('Mako vault memory: the vault sync is failing', 'Your edits stay on this PC until it works. See the vault memory task log.') }
        'note-failed' { return @('Mako vault memory: a task note failed', 'The agent''s message says why; the next nightly note lists it.') }
        'node-missing' { return @('Mako vault memory could not start', 'Node.js was not found for the scheduled task. See docs/VAULT-MEMORY.md.') }
        default { throw "Unknown toast kind: '$Kind'." }
    }
}

function ConvertTo-MvXmlText {
    param([string]$Text)
    return [System.Security.SecurityElement]::Escape($Text)
}

function Show-MvToast {
    param([Parameter(Mandatory = $true)][string]$Kind)
    $t = Get-MvToastText -Kind $Kind
    $xmlText = "<toast><visual><binding template='ToastGeneric'><text>$(ConvertTo-MvXmlText $t[0])</text><text>$(ConvertTo-MvXmlText $t[1])</text></binding></visual></toast>"
    [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    [void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($xmlText)
    $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($script:MvToastAppId).Show($toast)
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    try {
        $text = Get-MvToastText -Kind $Kind
        Write-Output ('{0}: {1}' -f $text[0], $text[1])
        if (-not $PrintOnly) { Show-MvToast -Kind $Kind }
        exit 0
    }
    catch {
        [Console]::Error.WriteLine("vault-memory-toast: $($_.Exception.Message)")
        exit 1
    }
}
