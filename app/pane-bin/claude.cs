// Mako's `claude` for a pane (row S96, issue #756; app/claude-wrapper.js builds and explains it).
// Starts the real Claude Code, the first one on PATH after this program's own folder, with
// --strict-mcp-config in front. If it can't, it says so and starts nothing.
// A program and not a script: a script makes PowerShell or cmd.exe read the arguments a second time.
// Here the rest of the command line is handed on exactly as it came. C# 5, for Windows' own compiler.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

static class MakoClaude
{
    const string Strict = "--strict-mcp-config";

    static int Main(string[] args)
    {
        string first = args.Length > 0 ? args[0] : "";
        if (first == "daemon" || first == "respawn")
            return Refuse("'claude " + first + "' can start sessions without Mako's settings. Use a terminal outside Mako for it.");

        bool past;
        string real = FindReal(out past);
        if (!past) return Refuse("Mako's claude wrapper is not on this pane's PATH. Close the pane and open a new one.");
        if (real == null) return Refuse("Claude Code was not found on this pane's PATH. Install it, then restart Mako.");

        string rest = AfterFirst(Environment.CommandLine);
        string line;
        // These act on a background session that already runs; Claude Code reads the flag before them as a chat.
        if (Array.IndexOf(new[] { "attach", "logs", "stop", "kill", "rm" }, first) >= 0) line = rest;
        // The agents view takes the flag as its own option too, for the sessions it starts.
        else if (first == "agents") line = Strict + " agents " + Strict + " " + AfterFirst(rest);
        else line = Strict + " " + rest;

        if (real.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) && CmdWouldChange(line))
            return Refuse("The Claude Code on this pane's PATH is a batch file (" + real + "), and cmd.exe would change an argument with & | < > ^ or %. Install Claude Code's own claude.exe.");
        return Run(real, line);
    }

    static int Refuse(string why)
    {
        Console.Error.WriteLine("Mako: claude was not started. " + why);
        return 1;
    }

    static string FindReal(out bool past)
    {
        past = false;
        string own = Assembly.GetExecutingAssembly().Location;
        string self = LongName(own.Substring(0, own.LastIndexOf('\\')));
        string real = null;
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            string dir = entry.Trim().Trim('"').Replace('/', '\\').TrimEnd('\\');
            // A relative entry would run a claude out of the project's own folder.
            bool drive = dir.Length >= 2 && dir[1] == ':' && (dir.Length == 2 || dir[2] == '\\');
            if (!drive && !dir.StartsWith("\\\\", StringComparison.Ordinal)) continue;
            // Another Mako's wrapper before this one has already had its turn, so look only past this one.
            if (string.Equals(dir.IndexOf('~') < 0 ? dir : LongName(dir), self, StringComparison.OrdinalIgnoreCase)) { past = true; real = null; continue; }
            if (!past || real != null) continue;
            real = Existing(dir + "\\claude.exe");
            // npm puts a batch file on PATH; the program it starts is beside it.
            if (real == null && Existing(dir + "\\claude.cmd") != null)
                real = Existing(dir + "\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe") ?? dir + "\\claude.cmd";
        }
        return real;
    }

    // Windows may give one folder two names (C:\PROGRA~1 and C:\Program Files): compare the long one.
    static string LongName(string dir)
    {
        StringBuilder text = new StringBuilder(32768);
        uint length = GetLongPathName(dir, text, (uint)text.Capacity);
        return length > 0 && length < text.Capacity ? text.ToString() : dir;
    }

    static string Existing(string file) { return File.Exists(file) ? file : null; }

    // The text after a command line's first word, as Windows splits it: a quote joins, a space ends.
    static string AfterFirst(string line)
    {
        bool quoted = false;
        int i = 0;
        for (; i < line.Length && (quoted || (line[i] != ' ' && line[i] != '\t')); i++) if (line[i] == '"') quoted = !quoted;
        return line.Substring(i).TrimStart(' ', '\t');
    }

    // cmd.exe acts on & | < > ^ and a line break outside quotes, and on a %pair% anywhere; it knows no \" escape.
    static bool CmdWouldChange(string line)
    {
        bool quoted = false;
        int percents = 0;
        foreach (char c in line)
        {
            if (c == '"') quoted = !quoted;
            else if (c == '%') percents++;
            else if (c == '\r' || c == '\n' || (!quoted && "&|<>^".IndexOf(c) >= 0)) return true;
        }
        return percents > 1;
    }

    static int Run(string real, string line)
    {
        // Ctrl+C and Ctrl+Break reach Claude Code too, and it decides; this program only waits for it.
        Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
        try
        {
            // The same console, input, output, folder and environment: nothing is redirected or set.
            using (Process child = Process.Start(new ProcessStartInfo(real, line) { UseShellExecute = false }))
            {
                EndWithThis(child);
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            return Refuse(real + ": " + error.Message);
        }
    }

    // A tool that starts `claude` and later kills it kills this program; Claude Code must end with it.
    // Only Claude Code itself is tied, not what it starts, as Node's own child processes are tied (libuv).
    static void EndWithThis(Process child)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        ExtendedLimits limits = new ExtendedLimits();
        limits.Basic.LimitFlags = 0x2000 | 0x1000 | 0x0800; // kill on close, silent breakaway, breakaway ok
        bool tied = job != IntPtr.Zero
            && SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits)))
            && AssignProcessToJobObject(job, child.Handle);
        if (!tied && !child.HasExited)
            Console.Error.WriteLine("Mako: if this claude is ended from outside, Claude Code may keep running (Windows error " + Marshal.GetLastWin32Error() + ").");
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern uint GetLongPathName(string shortName, StringBuilder longName, uint length);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
}
