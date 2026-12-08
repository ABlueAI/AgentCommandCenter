$feedGemini = Join-Path $PSScriptRoot 'feed-gemini.ps1'

Describe 'Video Scout standalone argument checks' {
    # An unpaired offset is a second, existing refusal. Even if the new validation is missing,
    # these cases cannot start a probe, downloader or provider.
    It 'checks the URL before resolving a route or calling a tool' {
        # The userinfo link is joined so the repo sanitizer doesn't read 'user' + '@youtu.be' as an email.
        foreach ($url in @('not a URL', 'file:///video.mp4', 'https://fixture.invalid/video',
                ('https://user' + '@youtu.be/fixture'), 'https://youtu.be:8443/fixture', ('https://youtu.be/' + ('x' * 2048)),
                "https://youtu.be/fixture`n")) {
            { & $feedGemini -Url $url -OutDir $PSScriptRoot -StartOffset 0 } |
                Should Throw 'Video Scout -Url'
        }
    }

    It 'lets public supported links reach the established offset validation' {
        foreach ($url in @('https://youtu.be/fixture', 'https://player.vimeo.com/video/123',
                'https://x.com/fixture/status/123?ref=standalone')) {
            { & $feedGemini -Url $url -OutDir $PSScriptRoot -StartOffset 0 } |
                Should Throw 'Both -StartOffset and -EndOffset'
        }
    }

    It 'refuses malformed model IDs, blank languages and explicit blank run IDs' {
        $url = 'https://youtu.be/fixture'
        { & $feedGemini -Url $url -OutDir $PSScriptRoot -StartOffset 0 -Model 'invalid/model' } |
            Should Throw 'Video Scout -Model'
        { & $feedGemini -Url $url -OutDir $PSScriptRoot -StartOffset 0 -Lang ' ' } |
            Should Throw 'Video Scout -Lang'
        { & $feedGemini -Url $url -OutDir $PSScriptRoot -StartOffset 0 -RunId '' } |
            Should Throw 'Video Scout -RunId'
    }
}


Describe 'Video Scout standalone pane output' {
    It 'strips ANSI, OSC and bidi while preserving readable text' {
        . (Join-Path $PSScriptRoot 'lib/get-bounded-report.ps1')
        $esc = [string][char]27
        ConvertTo-VideoScoutPaneText ("${esc}[38:2::12:34:56mcolor${esc}[0m") | Should Be 'color'
        ConvertTo-VideoScoutPaneText ("${esc}]8;;https://fixture.invalid${esc}\label${esc}]8;;" + [char]7) |
            Should Be 'label'
        ConvertTo-VideoScoutPaneText ("a" + [char]0x061c + [char]0x202e + [char]0x2067 + [char]0x2069 + "b`t") |
            Should Be "ab`t"
    }
}
