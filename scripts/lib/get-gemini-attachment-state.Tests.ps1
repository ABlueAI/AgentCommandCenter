<#
.SYNOPSIS
  Pester tests for get-gemini-attachment-state.ps1. The records are the shape Gemini CLI 0.68.0 (the
  file sent) and 0.73.0 (left out) wrote on 2026-12-29, with every id, path and word replaced.
.DESCRIPTION
  Run with: Invoke-Pester -Path scripts\lib\get-gemini-attachment-state.Tests.ps1
  No network. The real CLI is checked by app\e2e\real-gemini-video-scout.js.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'get-gemini-attachment-state.ps1')

$context = '{"id":"1","type":"user","content":[{"text":"<session_context>made up</session_context>"}]}'
$skipped = 'No files matching the criteria were found or all were skipped.'
function New-UserLine {
    param([string]$Parts, [string]$Prompt = 'Summarize. The block tag is UNTRUSTED-0123456789abcdef. @a')
    '{"id":"2","type":"user","content":[{"text":"' + $Prompt + '"},{"text":"\n--- Content from referenced files ---"},' + $Parts + '],"displayContent":[{"text":"' + $Prompt + '"}]}'
}
$end = ',{"text":"\n--- End of content ---"}'
$sound = New-UserLine ('{"inlineData":{"data":"AAAA","mimeType":"audio/mpeg"}}' + $end)
$captions = New-UserLine ('{"text":"\nContent from @a.srt:\n"},{"text":"BEGIN UNTRUSTED-0123456789abcdef"}' + $end)
$leftOut = New-UserLine ('{"text":"' + $skipped + '"}')
$reworded = New-UserLine ('{"text":"The file was skipped."}' + $end)
$quoting = New-UserLine ('{"text":"BEGIN UNTRUSTED-0123456789abcdef she says \"text\":\"' + $skipped + '\""}' + $end)
$answer = '{"id":"3","type":"gemini","content":"--- Content from referenced files --- UNTRUSTED-0 ' + $skipped + ' --- End of content ---"}'

function New-GeminiHome {
    param([string[]]$Lines)
    $profileDir = Join-Path $TestDrive ([Guid]::NewGuid().ToString('N'))
    $chats = Join-Path $profileDir '.gemini\tmp\run\chats'
    New-Item -ItemType Directory -Path $chats -Force | Out-Null
    if ($Lines) { [IO.File]::WriteAllLines((Join-Path $chats 'session-made-up.jsonl'), $Lines) }
    return $profileDir
}

Describe 'Get-GeminiAttachmentState' {
    It 'says left-out when the CLI skipped the file, in every mode' {
        foreach ($mode in 'audio', 'video', 'transcript') {
            Get-GeminiAttachmentState (New-GeminiHome @($context, $leftOut)) $mode 'a.mp3' | Should Be 'left-out'
        }
    }
    It 'says sent only when what was attached is in the message' {
        Get-GeminiAttachmentState (New-GeminiHome @($context, $sound)) 'audio' 'a.mp3' | Should Be 'sent'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $sound)) 'video' 'a.mp3' | Should Be 'sent'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $captions)) 'transcript' 'a.mp3' | Should Be 'sent'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $captions)) 'audio' 'a.mp3' | Should Be 'unknown'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $sound)) 'transcript' 'a.mp3' | Should Be 'unknown'
    }
    It 'says unknown, never sent, when a later CLI words the skip differently' {
        foreach ($mode in 'audio', 'video', 'transcript') {
            Get-GeminiAttachmentState (New-GeminiHome @($context, $reworded)) $mode 'a.mp3' | Should Be 'unknown'
        }
    }
    It 'is not fooled by a caption or an answer that quotes the sentences' {
        Get-GeminiAttachmentState (New-GeminiHome @($context, $quoting)) 'transcript' 'a.mp3' | Should Be 'sent'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $captions, $answer)) 'transcript' 'a.mp3' | Should Be 'sent'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $answer)) 'transcript' 'a.mp3' | Should Be 'unknown'
    }
    It 'says left-out when the message has Mako''s prompt and no attached block at all' {
        $bare = '{"id":"2","type":"user","content":[{"text":"The block tag is UNTRUSTED-0. @a.mp3"}]}'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $bare)) 'transcript' 'a.mp3' | Should Be 'left-out'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $bare)) 'transcript' 'other.srt' | Should Be 'unknown'
        Get-GeminiAttachmentState (New-GeminiHome @($context, $bare, $captions)) 'transcript' 'a.mp3' | Should Be 'sent'
    }
    It 'reads a line that holds a whole file' {
        $big = $sound.Replace('AAAA', ('A' * 27MB))
        Get-GeminiAttachmentState (New-GeminiHome @($context, $big)) 'audio' 'a.mp3' | Should Be 'sent'
    }
    It 'says unknown without a record, or with one it cannot read' {
        Get-GeminiAttachmentState (Join-Path $TestDrive 'nowhere') 'audio' 'a.mp3' | Should Be 'unknown'
        Get-GeminiAttachmentState (New-GeminiHome @()) 'audio' 'a.mp3' | Should Be 'unknown'
        Get-GeminiAttachmentState (New-GeminiHome @($context)) 'audio' 'a.mp3' | Should Be 'unknown'
        $locked = New-GeminiHome @($context, $sound)
        $hold = [IO.File]::Open((Join-Path $locked '.gemini\tmp\run\chats\session-made-up.jsonl'), 'Open', 'ReadWrite', 'None')
        try { Get-GeminiAttachmentState $locked 'audio' 'a.mp3' | Should Be 'unknown' } finally { $hold.Dispose() }
    }
}
