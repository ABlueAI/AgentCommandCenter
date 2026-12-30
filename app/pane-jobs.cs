// Which programs came from which pane, kept by Windows itself (issue #1244). Compiled and run by
// Windows PowerShell for app/pane-jobs.js; C# 5 only, which is what PowerShell 5.1 compiles.
//
// Each pane's shell is put in a Windows Job Object of its own. Everything started under it is in the
// job too, whoever has ended since, which the parent links taskkill /T follows can't tell. The job
// limits nothing and ends nothing by itself: if this helper stops, every program goes on.
//
// Reads one command per line, answers one tab-separated line for each:
//   track <id> <pid>   ->  tracked <id> <programs in the job>  |  refused <id> <why>
//   end <id>           ->  ended <id> <names ended> <names left>  |  refused <id> <why>
// and ends when its input closes (Mako has gone).
//
// What `end` ends: console programs (a dev server, a test run). What it leaves, and names:
//   - a program with windows of its own (Windows' "GUI" kind: VS Code, a browser) and all it started;
//   - a program whose starter has ended and that is younger than such a program: it may be VS Code's;
//   - a program it can't look at.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class MakoPaneJobs {
  const uint TERMINATE = 0x0001, SET_QUOTA = 0x0100, QUERY_LIMITED = 0x1000, SYNCHRONIZE = 0x00100000;
  const uint LIMIT_BREAKAWAY_OK = 0x800;
  const int ERROR_INVALID_PARAMETER = 87, ERROR_MORE_DATA = 234;
  static readonly IntPtr INVALID = new IntPtr(-1);

  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  // Windows takes the break-away setting only in this longer form.
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public BasicLimits Basic;
    public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct ProcessEntry {
    public uint dwSize, cntUsage, th32ProcessID;
    public UIntPtr th32DefaultHeapID;
    public uint th32ModuleID, cntThreads, th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, int size, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder name, ref uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);

  class Program {
    public uint Pid, Parent;
    public string Name = "unknown";
    public long Created;
    public IntPtr Handle = IntPtr.Zero;
    public bool Readable, Windowed, Console; // Console: Windows' own conhost, which goes with its programs
  }

  static bool letBreakAway = true;
  static readonly Dictionary<int, IntPtr> jobs = new Dictionary<int, IntPtr>();

  static Exception Failed(string what) { return new Exception(what + " (Windows error " + Marshal.GetLastWin32Error() + ")"); }

  static Dictionary<uint, ProcessEntry> Snapshot() {
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap == INVALID) throw Failed("the process list can't be read");
    try {
      var all = new Dictionary<uint, ProcessEntry>();
      var e = new ProcessEntry();
      e.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry));
      for (bool more = Process32FirstW(snap, ref e); more; more = Process32NextW(snap, ref e)) all[e.th32ProcessID] = e;
      if (all.Count == 0) throw new Exception("the process list is empty");
      return all;
    } finally { CloseHandle(snap); }
  }

  static long CreatedAt(IntPtr process) {
    long created, exited, kernel, user;
    if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) throw Failed("a program's start time can't be read");
    return created;
  }

  static uint[] Members(IntPtr job) {
    for (int room = 256; ; room *= 4) {
      int size = 8 + room * IntPtr.Size;
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        if (QueryInformationJobObject(job, 3, buffer, size, IntPtr.Zero)) {
          var pids = new uint[Marshal.ReadInt32(buffer, 4)];
          for (int i = 0; i < pids.Length; i++) pids[i] = (uint)Marshal.ReadIntPtr(buffer, 8 + i * IntPtr.Size).ToInt64();
          return pids;
        }
        if (Marshal.GetLastWin32Error() != ERROR_MORE_DATA || room > 65536) throw Failed("the pane's programs can't be listed");
      } finally { Marshal.FreeHGlobal(buffer); }
    }
  }

  // The "subsystem" in a program file's header: 2 for one with windows, 3 for a console program.
  static int Subsystem(string file) {
    using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
    using (var reader = new BinaryReader(stream)) {
      if (reader.ReadUInt16() != 0x5A4D) throw new Exception("not a program file");
      stream.Position = 0x3C;
      long header = reader.ReadUInt32();
      stream.Position = header;
      if (reader.ReadUInt32() != 0x4550) throw new Exception("not a program file");
      stream.Position = header + 24 + 68;
      return reader.ReadUInt16();
    }
  }

  static string Track(int id, uint pid) {
    if (jobs.ContainsKey(id)) throw new Exception("this pane is tracked already");
    var all = Snapshot();
    uint self = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    // Only a shell that Mako itself started: this helper and the shell have the same parent.
    if (!all.ContainsKey(pid) || all[pid].th32ParentProcessID != all[self].th32ParentProcessID) throw new Exception("not a running shell of Mako's");
    IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw Failed("no job could be made");
    bool kept = false;
    try {
      // Without this, a program that asks to leave its job (some installers and browsers do) can't start.
      var limits = new ExtendedLimits();
      limits.Basic.LimitFlags = letBreakAway ? LIMIT_BREAKAWAY_OK : 0;
      if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits)))) throw Failed("the job could not be set up");
      long since = Assign(job, pid);
      if (since < 0) throw Failed("the pane's shell could not be put in its job");
      // The first pane's shell may have started its agent before this helper was up.
      for (int pass = 0; pass < 2; pass++) {
        var under = new Dictionary<uint, long>();
        under[pid] = since;
        all = Snapshot();
        for (bool found = true; found; ) {
          found = false;
          foreach (var e in all.Values) {
            if (under.ContainsKey(e.th32ProcessID) || !under.ContainsKey(e.th32ParentProcessID)) continue;
            long created = AssignUnder(job, e.th32ProcessID, under[e.th32ParentProcessID]);
            if (created < 0) { under[e.th32ProcessID] = long.MaxValue; continue; }
            under[e.th32ProcessID] = created;
            found = true;
          }
        }
      }
      jobs[id] = job;
      kept = true;
      return "tracked\t" + id + "\t" + Members(job).Length;
    } finally { if (!kept) CloseHandle(job); }
  }

  static long Assign(IntPtr job, uint pid) { return AssignUnder(job, pid, long.MinValue); }

  // Puts one program in the job: its start time, or -1. A program older than its supposed parent only
  // carries a freed process ID and is left alone.
  static long AssignUnder(IntPtr job, uint pid, long parentCreated) {
    IntPtr h = OpenProcess(TERMINATE | SET_QUOTA | QUERY_LIMITED, false, pid);
    if (h == IntPtr.Zero) return -1;
    try {
      long created = CreatedAt(h);
      if (created < parentCreated) return -1;
      bool inside;
      if (IsProcessInJob(h, job, out inside) && inside) return created;
      return AssignProcessToJobObject(job, h) ? created : -1;
    } finally { CloseHandle(h); }
  }

  static List<Program> Look(IntPtr job) {
    var all = Snapshot();
    var list = new List<Program>();
    foreach (uint pid in Members(job)) {
      var p = new Program();
      p.Pid = pid;
      if (all.ContainsKey(pid)) { p.Parent = all[pid].th32ParentProcessID; p.Name = all[pid].szExeFile; }
      p.Handle = OpenProcess(TERMINATE | QUERY_LIMITED | SYNCHRONIZE, false, pid);
      if (p.Handle == IntPtr.Zero) {
        if (Marshal.GetLastWin32Error() != ERROR_INVALID_PARAMETER) list.Add(p); // else it has just ended
        continue;
      }
      bool inside;
      // The ID may have been freed and given to another program since the list was made.
      if (!IsProcessInJob(p.Handle, job, out inside) || !inside || WaitForSingleObject(p.Handle, 0) == 0) { CloseHandle(p.Handle); continue; }
      try {
        p.Created = CreatedAt(p.Handle);
        var file = new StringBuilder(32768);
        uint size = (uint)file.Capacity;
        if (!QueryFullProcessImageNameW(p.Handle, 0, file, ref size)) throw Failed("no program file");
        p.Name = Path.GetFileName(file.ToString());
        p.Console = p.Name.Equals("conhost.exe", StringComparison.OrdinalIgnoreCase) || p.Name.Equals("OpenConsole.exe", StringComparison.OrdinalIgnoreCase);
        int kind = p.Console ? 3 : Subsystem(file.ToString());
        p.Windowed = kind == 2;
        p.Readable = kind == 2 || kind == 3;
      } catch (Exception) { p.Readable = false; } // left running and named: never ended on a guess
      list.Add(p);
    }
    return list;
  }

  static bool Spared(Program p, List<Program> list) {
    var at = p;
    for (int depth = 0; depth < 256; depth++) {
      if (!at.Readable || at.Windowed) return true;
      Program parent = null;
      foreach (var q in list) if (q != at && q.Pid == at.Parent && q.Created <= at.Created) parent = q;
      if (parent == null) {
        foreach (var q in list) if (q.Windowed && q.Created <= at.Created) return true;
        return false;
      }
      at = parent;
    }
    return true;
  }

  static string Names(SortedDictionary<string, int> names) {
    var words = new List<string>();
    foreach (var n in names) {
      var clean = new StringBuilder();
      foreach (char c in n.Key) if (clean.Length < 60) clean.Append(c > ' ' && c < 127 && c != ',' ? c : '_');
      words.Add(n.Value > 1 ? clean + " x" + n.Value : clean.ToString());
      if (words.Count == 12) { words.Add("and more"); break; }
    }
    return string.Join(", ", words.ToArray());
  }
  static void Count(SortedDictionary<string, int> names, string name) {
    int n;
    names.TryGetValue(name, out n);
    names[name] = n + 1;
  }

  static string End(int id) {
    IntPtr job;
    if (!jobs.TryGetValue(id, out job)) throw new Exception("this pane isn't tracked");
    jobs.Remove(id);
    var ended = new SortedDictionary<string, int>();
    var left = new SortedDictionary<string, int>();
    try {
      // Again while something was ended: a program can start another just before its own end.
      for (int pass = 0; pass < 6; pass++) {
        var list = Look(job);
        bool any = false;
        left.Clear();
        try {
          var end = new List<Program>();
          foreach (var p in list) {
            if (p.Console) continue;
            if (Spared(p, list)) Count(left, p.Name); else end.Add(p);
          }
          foreach (var p in end) {
            if (TerminateProcess(p.Handle, 1)) { any = true; Count(ended, p.Name); }
            else if (WaitForSingleObject(p.Handle, 0) != 0) Count(left, p.Name);
          }
          foreach (var p in end) WaitForSingleObject(p.Handle, 1000);
        } finally { foreach (var p in list) if (p.Handle != IntPtr.Zero) CloseHandle(p.Handle); }
        if (!any) break;
      }
      return "ended\t" + id + "\t" + Names(ended) + "\t" + Names(left);
    } finally { CloseHandle(job); }
  }

  public static void Run() { Run(true); }
  public static void Run(bool breakAway) {
    letBreakAway = breakAway;
    var output = new StreamWriter(System.Console.OpenStandardOutput(), new UTF8Encoding(false));
    output.AutoFlush = true;
    var input = new StreamReader(System.Console.OpenStandardInput(), new UTF8Encoding(false));
    output.WriteLine("ready");
    for (string line = input.ReadLine(); line != null; line = input.ReadLine()) {
      string[] words = line.Split(' ');
      int id = 0;
      try {
        if (words.Length < 2 || !int.TryParse(words[1], out id)) throw new Exception("unknown command");
        uint pid;
        if (words[0] == "track" && words.Length == 3 && uint.TryParse(words[2], out pid) && pid > 0) output.WriteLine(Track(id, pid));
        else if (words[0] == "end" && words.Length == 2) output.WriteLine(End(id));
        else throw new Exception("unknown command");
      } catch (IOException) { throw; } catch (Exception e) {
        output.WriteLine("refused\t" + id + "\t" + e.Message.Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' '));
      }
    }
  }
}
