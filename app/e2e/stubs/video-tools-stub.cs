// Issue #388 (BLUE-CHECKLIST.md step 73): a stand-in for `claude`, `yt-dlp`, `ffprobe` and `ffmpeg`
// in the `video-scout-close-cleans-up` cut check (app/e2e/cut-check-scenarios.js). Claude Video Scout
// finds its helper programs only at fixed .exe paths (app/helper-programs.js), so a script on PATH
// can't stand in for them: the scenario compiles this file once with Windows PowerShell's Add-Type
// and copies the .exe under each name into the scenario's own profile folders.
//
// What each name does, from its own file name:
//   claude   `--version` prints a made-up version, which must stay at or above MIN_PANE_VERSION
//            (app/claude-switch-check.js); `auth status --json` prints a Claude.ai subscription
//            sign-in; anything else exits 1.
//   yt-dlp   `--simulate` (the video lookup) prints a 20-second, not-live video; the download
//            writes a partial file in its folder and then waits until it is killed.
//   others   exit 1 (the run never gets past the download).
// Every start appends one tab-separated line (name, process ID, folder, arguments) to
// video-stub.log beside the .exe, because Video Scout passes the tools a minimal environment.
// It reads nothing else and talks to no network.
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

public static class MakoE2eVideoToolsStub
{
    public static int Main(string[] args)
    {
        string self = Process.GetCurrentProcess().MainModule.FileName;
        string name = Path.GetFileNameWithoutExtension(self).ToLowerInvariant();
        string log = Path.Combine(Path.GetDirectoryName(self), "video-stub.log");
        string line = name + "\t" + Process.GetCurrentProcess().Id + "\t" + Environment.CurrentDirectory + "\t" + String.Join(" ", args);
        File.AppendAllText(log, line + Environment.NewLine);
        if (name == "claude")
        {
            if (args.Length == 1 && args[0] == "--version")
            {
                Console.Out.Write("2.1.358 (Claude Code)");
                return 0;
            }
            if (Array.IndexOf(args, "auth") < 0) return 1;
            Console.Out.Write("{\"loggedIn\":true,\"authMethod\":\"claude.ai\",\"apiProvider\":\"firstParty\",\"subscriptionType\":\"max\"}");
            return 0;
        }
        if (name == "yt-dlp")
        {
            if (Array.IndexOf(args, "--simulate") >= 0)
            {
                Console.Out.Write("{\"duration\":20,\"live_status\":\"not_live\",\"is_live\":false,\"is_upcoming\":false}");
                return 0;
            }
            File.WriteAllText(Path.Combine(Environment.CurrentDirectory, "video.mp4.part"), "mako-e2e partial download");
            Thread.Sleep(Timeout.Infinite);
            return 0;
        }
        return 1;
    }
}
