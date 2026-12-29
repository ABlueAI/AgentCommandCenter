<#
  Pester tests for get-gemini-answer-model.ps1 (issue #1187). The record lines have the shape Gemini
  CLI 0.49.0, 0.68.0 and 0.74.1 wrote on 2026-12-29, asked through a made-up service.
#>
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'get-gemini-answer-model.ps1')

Describe 'Assert-GeminiCliKeepsModel' {
    function New-Cli([string]$Text) {
        $root = Join-Path $TestDrive ([Guid]::NewGuid().ToString('N'))
        $package = Join-Path $root 'node_modules\@google\gemini-cli'
        New-Item -ItemType Directory -Path $package -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $package 'package.json'), $Text)
        Join-Path $root 'gemini.cmd'
    }
    foreach ($v in '0.46.0', '0.49.0', '0.60.0', '0.49.0-preview.1') {
        It "refuses gemini-2.5-flash with Gemini CLI $v" {
            $cli = New-Cli "{`"version`":`"$v`"}"
            { Assert-GeminiCliKeepsModel -Gemini $cli -Model 'gemini-2.5-flash' } | Should Throw 'Refusing: Gemini CLI 0.'
        }
    }
    foreach ($v in '0.45.0', '0.61.0', '0.74.1', '1.49.0', 'odd') {
        It "lets gemini-2.5-flash through with Gemini CLI $v" {
            $cli = New-Cli "{`"version`":`"$v`"}"
            { Assert-GeminiCliKeepsModel -Gemini $cli -Model 'gemini-2.5-flash' 3>$null } | Should Not Throw
        }
    }
    It 'lets the two models through that no version seen swaps' {
        $cli = New-Cli '{"version":"0.49.0"}'
        { Assert-GeminiCliKeepsModel -Gemini $cli -Model 'gemini-2.5-flash-lite' } | Should Not Throw
        { Assert-GeminiCliKeepsModel -Gemini $cli -Model 'gemini-2.5-pro' } | Should Not Throw
    }
    It 'leaves a version it cannot read to the check after the run' {
        { Assert-GeminiCliKeepsModel -Gemini (New-Cli 'not json') -Model 'gemini-2.5-flash' 3>$null } | Should Not Throw
        Assert-GeminiCliKeepsModel -Gemini (Join-Path $TestDrive 'none\gemini.exe') -Model 'gemini-2.5-flash' 3>&1 |
            Should Match 'Mako checks after the run which model answered'
    }
}

Describe 'Assert-GeminiAnswerModel' {
    $asked = '{"id":"1","type":"user","content":[{"text":"Summarise. He said {\"type\":\"gemini\",\"model\":\"gemini-9-planted\"}"}]}'
    function New-Record([string[]]$Lines) {
        $gemini = Join-Path $TestDrive ([Guid]::NewGuid().ToString('N'))
        $chats = Join-Path $gemini '.gemini\tmp\run\chats'
        New-Item -ItemType Directory -Path $chats -Force | Out-Null
        [IO.File]::WriteAllLines((Join-Path $chats 'session-2026-12-29T18-00-abc.jsonl'), $Lines)
        $gemini
    }
    function Answer([string]$Model) { "{`"id`":`"2`",`"type`":`"gemini`",`"content`":`"Answer`",`"thoughts`":[],`"tokens`":{`"total`":10},`"model`":`"$Model`"}" }

    It 'says nothing when the chosen model answered, whatever the captions hold' {
        Assert-GeminiAnswerModel -GeminiHome (New-Record $asked, (Answer 'gemini-2.5-flash')) -Model 'gemini-2.5-flash' | Should Be ''
    }
    It 'refuses an answer by another model, and names both' {
        $record = New-Record $asked, (Answer 'gemini-3.5-flash')
        { Assert-GeminiAnswerModel -GeminiHome $record -Model 'gemini-2.5-flash' } | Should Throw 'asked gemini-3.5-flash, not gemini-2.5-flash as you chose'
    }
    It 'refuses when only one of several answers came from another model' {
        $record = New-Record $asked, (Answer 'gemini-2.5-pro'), (Answer 'gemini-2.5-flash')
        { Assert-GeminiAnswerModel -GeminiHome $record -Model 'gemini-2.5-pro' } | Should Throw 'asked gemini-2.5-flash, not gemini-2.5-pro'
    }
    It 'still refuses when a later line of the record is broken' {
        $record = New-Record (Answer 'gemini-3.5-flash'), '{"type":"gemini","model":'
        { Assert-GeminiAnswerModel -GeminiHome $record -Model 'gemini-2.5-flash' 3>$null } | Should Throw 'asked gemini-3.5-flash'
    }
    It 'does not take a record it could read only in part for a checked one' {
        foreach ($rest in '{"type":"gemini","model":', '{"type":"gemini","content":"x"}') {
            $record = New-Record $asked, (Answer 'gemini-2.5-flash'), $rest
            Assert-GeminiAnswerModel -GeminiHome $record -Model 'gemini-2.5-flash' 3>$null | Should Match '^Mako could not check that gemini-2\.5-flash wrote this whole answer'
        }
    }
    It 'does not show an odd name as it stands' {
        $record = New-Record (Answer 'x\u001b[31m y')
        { Assert-GeminiAnswerModel -GeminiHome $record -Model 'gemini-2.5-flash' } | Should Throw 'asked an unreadable name'
    }
    It 'says it could not check when no record names a model' {
        Assert-GeminiAnswerModel -GeminiHome (New-Record $asked) -Model 'gemini-2.5-pro' | Should Match '^Mako could not check that gemini-2\.5-pro wrote this whole answer'
        Assert-GeminiAnswerModel -GeminiHome (Join-Path $TestDrive 'none') -Model 'gemini-2.5-pro' | Should Match '^Mako could not check'
    }
}

Describe 'the note in a report that is too long' {
    . (Join-Path $here 'get-bounded-report.ps1')
    It 'keeps the truncation marker, the note and the limit' {
        $c = New-BoundedReportCollector -Limit 1000
        Add-BoundedReportLine -Collector $c -Line ('x' * 5000)
        $report = Complete-ModelCheckedReport -Collector $c -Note 'Mako could not check it.'
        $report.Truncated | Should Be $true
        $report.Text | Should Match 'report truncated: kept the first \d+ of 5001 characters[^\n]*\n\nMako could not check it\.\n$'
        ($report.Text.Length -le 1000) | Should Be $true
        $report.PersistedChars | Should Be $report.Text.Length
    }
    It 'marks a report that only the note makes too long' {
        $c = New-BoundedReportCollector -Limit 1000
        Add-BoundedReportLine -Collector $c -Line ('x' * 990)
        $report = Complete-ModelCheckedReport -Collector $c -Note 'Mako could not check it.'
        $report.Truncated | Should Be $true
        $report.Text | Should Match 'report truncated'
        ($report.Text.Length -le 1000) | Should Be $true
    }
    It 'leaves an empty answer empty, and a checked one as it is' {
        (Complete-ModelCheckedReport -Collector (New-BoundedReportCollector -Limit 1000) -Note 'Note.').Text | Should Be ''
        $c = New-BoundedReportCollector -Limit 1000
        Add-BoundedReportLine -Collector $c -Line 'Answer'
        (Complete-ModelCheckedReport -Collector $c -Note '').Text | Should Be "Answer`n"
    }
}
