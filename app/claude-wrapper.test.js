'use strict';
// S96, issue #756: a `claude` typed in a Mako pane starts with --strict-mcp-config (claude-wrapper.js
// and pane-bin/claude.cs). On Windows the program is built and run for real here, from PowerShell,
// cmd.exe, Git Bash and by its bare name, against a stand-in Claude Code that writes down its arguments.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { checkClaudeWrapper, withClaudeWrapper } = require('./claude-wrapper');
const { buildPtyEnv } = require('./pty-env');
const { encodeRoleArg } = require('./role-definition-resolver');

let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try { await run(context); passed++; } catch (error) { failed++; throw error; }
  });
}
const WIN = process.platform === 'win32';
const STRICT = '--strict-mcp-config';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-claude-wrapper-'));
after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  process.stdout.write(`claude-wrapper: ${passed} passed, ${failed} failed\n`);
});
const folder = (name) => { const dir = path.join(TMP, name); fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---- the PATH of one pane --------------------------------------------------------------------

test('the wrapper folder goes first on the PATH, once, in every spelling, and the input is untouched', () => {
  const win = { delimiter: ';', windows: true };
  const base = { Path: 'C:\\a;C:\\Mako\\pane-bin\\;;C:\\b', OTHER: 'x' };
  assert.deepEqual(withClaudeWrapper(base, 'C:\\mako\\pane-bin', win), { Path: 'C:\\mako\\pane-bin;C:\\a;C:\\b', OTHER: 'x' });
  assert.equal(base.Path, 'C:\\a;C:\\Mako\\pane-bin\\;;C:\\b');
  assert.deepEqual(withClaudeWrapper({ Path: 'C:\\a', PATH: 'C:\\b' }, 'D:\\w', win), { Path: 'D:\\w;C:\\a', PATH: 'D:\\w;C:\\b' });
  assert.deepEqual(withClaudeWrapper({}, 'D:\\w', win), { PATH: 'D:\\w' });
  assert.throws(() => withClaudeWrapper({}, ''), /claude-wrapper-folder-missing/);
});

test('every pane with a shell gets the wrapper; the apps pane never does', () => {
  const baseEnv = { PATH: ['/a', '/b'].join(path.delimiter) };
  const dir = path.join(TMP, 'wrapper folder');
  const first = (env) => env.PATH.split(path.delimiter)[0];
  for (const args of [{ fencedRole: false }, { fencedRole: true }, { fencedRole: false, videoScout: true, geminiKey: 'g' }, { fencedRole: false, agentGit: true, agentGitToken: 't' }]) {
    assert.equal(first(buildPtyEnv({ baseEnv, paneStatusEnv: {}, claudeWrapperDir: dir, ...args })), dir);
  }
  assert.equal(first(buildPtyEnv({ baseEnv, paneStatusEnv: {}, appsPane: true, claudeWrapperDir: dir })), '/a');
});

test('nothing in Mako\'s own environment changes', () => {
  const before = JSON.stringify(process.env);
  buildPtyEnv({ baseEnv: process.env, paneStatusEnv: {}, claudeWrapperDir: path.join(TMP, 'wrapper folder') });
  assert.equal(JSON.stringify(process.env), before);
});

// ---- building the program ----------------------------------------------------------------------

// A stand-in compiler: it writes `bytes` where /out: says, or fails as asked.
function buildRig(name) {
  const root = folder(name);
  const source = path.join(root, 'claude.cs');
  fs.writeFileSync(source, '// one\n');
  const rig = { source, compiler: { ok: true, exe: 'C:\\csc.exe' }, buildDir: path.join(root, 'build'), calls: 0, answer: { status: 0 }, bytes: 'MZ program' };
  rig.check = (more = {}) => checkClaudeWrapper({
    source, buildDir: rig.buildDir, platform: 'win32', delimiter: ';', env: { SystemRoot: 'C:\\Windows', SECRET: 'x' },
    helpers: { resolve: (name) => { assert.equal(name, 'csc'); return rig.compiler; }, spawnSync: (file, args, opts) => {
      rig.calls++;
      assert.equal(file, 'C:\\csc.exe');
      assert.deepEqual(Object.keys(opts.env), ['SystemRoot', 'TEMP', 'TMP'], 'the compiler gets none of Mako\'s environment');
      assert.ok(fs.statSync(opts.env.TEMP).isDirectory() && opts.env.TEMP !== opts.cwd, 'its own temp folder');
      if (rig.answer.status === 0 && rig.bytes) fs.writeFileSync(args.find((a) => a.startsWith('/out:')).slice(5), rig.bytes);
      return rig.answer;
    } },
    ...more,
  });
  rig.folders = () => (fs.existsSync(rig.buildDir) ? fs.readdirSync(rig.buildDir) : []);
  return rig;
}

test('the program is built once, again when its source changes, and nothing half-built is left', () => {
  const rig = buildRig('build once');
  const first = rig.check();
  assert.ok(first.ok, first.detail);
  assert.deepEqual(fs.readdirSync(first.dir), ['claude.exe']);
  assert.deepEqual([rig.check(), rig.calls], [first, 1], 'a second pane builds nothing');
  fs.writeFileSync(rig.source, '// one\r\n');
  assert.deepEqual([rig.check(), rig.calls], [first, 1], 'line endings are not a change');
  fs.writeFileSync(rig.source, '// two\n');
  const second = rig.check();
  assert.ok(second.ok && second.dir !== first.dir && rig.calls === 2);
  assert.equal(rig.folders().length, 2, 'no work folder is left');
  // Antivirus took the program away: the folder is empty, so it is built again.
  fs.rmSync(path.join(second.dir, 'claude.exe'));
  assert.deepEqual([rig.check(), rig.calls], [second, 3]);
});

test('without a program it can trust, it refuses and says what to do', () => {
  const rig = buildRig('build refused');
  const refuses = (reason, detail, more) => {
    const answer = rig.check(more);
    assert.equal(answer.ok, false);
    assert.equal(answer.reason, reason);
    assert.match(answer.detail, detail);
  };
  refuses('claude-wrapper-needs-windows', /Windows program/, { platform: 'linux' });
  refuses('claude-wrapper-folder-name', /";"/, { buildDir: 'C:\\a;b' });
  rig.answer = { status: 1, stdout: 'claude.cs(3,1): error CS1002: ; expected\r\nmore' };
  refuses('claude-wrapper-not-built', /could not be compiled: claude\.cs\(3,1\): error CS1002: ; expected$/);
  rig.answer = { error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), status: null };
  refuses('claude-wrapper-not-built', /ETIMEDOUT/);
  rig.answer = { status: 0 };
  rig.bytes = null; // antivirus took the program before it was put in place
  refuses('claude-wrapper-not-built', /claude\.exe is not there or is not a program/);
  rig.bytes = 'half';
  refuses('claude-wrapper-not-built', /claude\.exe is not there or is not a program/);
  rig.bytes = 'MZ program';
  assert.deepEqual(rig.folders(), [], 'a failed build leaves nothing behind');
  rig.compiler = { ok: false, reason: 'csc-not-found' };
  refuses('claude-wrapper-not-built', /C# compiler .*csc-not-found/);
  rig.compiler = { ok: true, exe: 'C:\\csc.exe' };
  rig.answer = { status: 0 };
  const { dir } = rig.check();
  fs.writeFileSync(path.join(dir, 'other.dll'), 'x');
  refuses('claude-wrapper-changed', /Delete that folder/);
  fs.rmSync(path.join(dir, 'other.dll'));
  fs.writeFileSync(path.join(dir, 'claude.exe'), 'not a program');
  refuses('claude-wrapper-changed', /Delete that folder/);
  fs.writeFileSync(rig.source, ' ');
  refuses('claude-wrapper-missing', /restore it from git/);
  fs.rmSync(rig.source);
  refuses('claude-wrapper-missing', /ENOENT; restore it from git/);
});

test('main checks the wrapper before a pane starts, refuses without it, and hands its folder to the pane', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = main.indexOf('function startPtyPane(');
  const body = main.slice(start, main.indexOf('pty.spawn(', start));
  const check = body.indexOf('const claudeWrapper = checkClaudeWrapper();');
  assert.ok(check > 0 && check < body.indexOf('prepareAdmissionPaneLaunch({'), 'checked before anything is claimed');
  assert.ok(body.includes("if (!claudeWrapper.ok) return refuseLaunch('Pane launch', claudeWrapper.reason, claudeWrapper.detail);"));
  assert.ok(body.includes('claudeWrapperDir: claudeWrapper.dir,'));
});

// ---- the program, run for real -----------------------------------------------------------------

test('Windows: from every shell the flag is added, and every argument and the exit code pass through', async () => {
  if (!WIN) return process.stdout.write('claude-wrapper: not Windows, the program was not built or run\n');
  // Mako's own source and Windows' own compiler, into a folder of this test.
  const buildDir = folder('built here');
  const wrapper = checkClaudeWrapper({ buildDir });
  assert.ok(wrapper.ok, wrapper.detail);

  const out = path.join(TMP, 'argv.json');
  // The pane's environment, as main builds it, with `dirs` as the machine's own PATH before the system's.
  const paneEnv = (dirs, wrapperDir = wrapper.dir) => {
    const base = { ...process.env };
    const name = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    const system = base[name].split(path.delimiter).filter((d) => d && !['claude', 'claude.cmd', 'claude.ps1', 'claude.exe'].some((f) => fs.existsSync(path.join(d, f))));
    base[name] = [...dirs, ...system].join(path.delimiter);
    return { ...buildPtyEnv({ baseEnv: base, paneStatusEnv: {}, claudeWrapperDir: wrapperDir }), MAKO_TEST_OUT: out };
  };
  const system32 = path.join(process.env.SystemRoot, 'System32');
  const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = path.join(system32, 'cmd.exe');
  const bash = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe');

  const real = folder('win real (x86)');
  const exe = path.join(real, 'claude.exe');
  const source = String.raw`using System; using System.Diagnostics; using System.IO; using System.Linq; using System.Runtime.InteropServices; using System.Text; using System.Threading;
    public static class P {
      [DllImport("kernel32.dll")] static extern bool GenerateConsoleCtrlEvent(uint kind, uint group);
      static string J(string s) { var b = new StringBuilder("\""); foreach (char c in s) b.Append("\\u" + ((int)c).ToString("x4")); return b.Append("\"").ToString(); }
      public static int Main(string[] a) {
        string file = Environment.GetEnvironmentVariable("MAKO_TEST_OUT");
        if (a.Contains("wait")) {
          var p = Process.Start(new ProcessStartInfo("ping.exe", "-n 60 127.0.0.1") { UseShellExecute = false, CreateNoWindow = true });
          File.WriteAllText(file + ".new", "[" + Process.GetCurrentProcess().Id + "," + p.Id + "]"); File.Move(file + ".new", file); Thread.Sleep(60000);
        }
        File.WriteAllText(file, "[" + String.Join(",", a.Select(J)) + "]");
        if (a.Contains("read-stdin")) Console.Write(Console.In.ReadToEnd());
        if (a.Contains("ctrl-c")) { Console.CancelKeyPress += (s, e) => { e.Cancel = true; }; GenerateConsoleCtrlEvent(0, 0); Thread.Sleep(1000); }
        return 7; } }`;
  const src = path.join(TMP, 'claude-stand-in.cs');
  fs.writeFileSync(src, source);
  const q = (p) => `'${p.replace(/'/g, "''")}'`;
  const built = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'; Add-Type -Path ${q(src)} -ReferencedAssemblies System.Core -OutputAssembly ${q(exe)} -OutputType ConsoleApplication`], { encoding: 'utf8', timeout: 120000 });
  assert.equal(built.status, 0, built.stderr);

  const argvOf = (file, args, env, opts) => {
    fs.rmSync(out, { force: true });
    const r = spawnSync(file, args, { env, encoding: 'utf8', timeout: 60000, ...opts });
    return { argv: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '')) : null, status: r.status, stdout: String(r.stdout), stderr: String(r.stderr) + (r.error ? ` ${r.error}` : '') };
  };
  // Windows' strictest script setting: the wrapper is no script, so it works there too.
  const ps = (line, env = paneEnv([real]), opts = {}) => argvOf(powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Restricted', '-Command', `${line}; exit $LASTEXITCODE`], env, opts);
  const bat = (line, env = paneEnv([real]), opts = {}) => argvOf(cmd, ['/d', '/s', '/c', `"${line}"`], env, { windowsVerbatimArguments: true, ...opts });
  const sh = (line, env = paneEnv([real]), opts = {}) => argvOf(bash, ['-c', line], env, opts);
  // A tool that starts `claude` by its bare name, with no shell in between.
  const tool = (args, env = paneEnv([real]), opts = {}) => argvOf('claude', args, env, opts);
  const refused = (r, why, name) => assert.ok(r.argv === null && r.status === 1 && /Mako: claude was not started\./.test(r.stderr) && why.test(r.stderr), `${name}: ${r.status} ${r.stderr}`);

  // Every part runs even when one before it fails: this suite's Windows half runs only on CI.
  const failures = [];
  const part = async (name, run) => { try { await run(); } catch (error) { failures.push(`${name}: ${error.message}`); } };
  const settings = encodeRoleArg({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\hook.js" & | % ^' }] }] } });
  const planted = path.join(TMP, 'planted.txt');
  const hostile = [`x" & echo no>"${planted}" & "`, '%PATH%', 'a^b|c<d>e', '', 'ends in \\', 'two\nlines', '--'];

  await part('PowerShell', async () => {
    // PowerShell: each line reaches Claude Code exactly as it does without the wrapper, plus the one flag.
    // The settings one has the shape of Mako's own launch lines, with a real encoded --settings.
    const { CLI_DENIED_TOOLS } = require('./role-fence-policy');
    const phrase = require('./composer/safe-phrase').phraseDenyList();
    const lines = [
      'claude', 'claude -p "two words" --model opus', 'claude --allowedTools Read,Edit --effort high',
      "claude --disallowedTools 'Read(//c/x y/**),Edit(//c/x y/**)' --agent builder \"Read the plan\" --settings $env:MAKO_LAUNCH_ROLE_SETTINGS --session-id 123e4567-e89b-42d3-a456-426614174000",
      // A fenced role's denials, as Mako's own launch line gives them.
      `claude --agent web-scout --disallowedTools ${CLI_DENIED_TOOLS.join(' ')} ${phrase} --allowedTools 'WebFetch(domain:example.com)' "Read it" --strict-mcp-config --agents $env:MAKO_LAUNCH_ROLE_SETTINGS --settings $env:MAKO_LAUNCH_ROLE_SETTINGS`,
      'claude mcp add x --scope local -- cmd /c npx -y pkg --browser chromium', 'claude --opt:value -x:y --k=v', "claude 'a & b | c ^ %PATH%'",
    ];
    for (const line of lines) {
      const env = { ...paneEnv([real]), MAKO_LAUNCH_ROLE_SETTINGS: settings };
      const direct = ps(line.replace(/^claude/, `& ${q(exe)}`), env);
      const wrapped = ps(line, env);
      assert.ok(Array.isArray(direct.argv), direct.stderr);
      assert.deepEqual([wrapped.argv, wrapped.status], [[STRICT, ...direct.argv], 7], `${line}\n${wrapped.stderr}`);
      if (line.includes('--settings')) assert.equal(JSON.parse(wrapped.argv.find((a) => a.startsWith('{'))).disableAllHooks, false, 'the settings arrive as JSON');
    }
    assert.equal(ps("'piped' | claude read-stdin").stdout.trim(), 'piped');
  });
  await part('cmd.exe and Git Bash', async () => {
    let r;
    // cmd.exe and Git Bash.
    assert.deepEqual(bat('claude').argv, [STRICT]);
    r = bat('claude -p "fix a & b (now)" --model opus');
    assert.deepEqual([r.argv, r.status], [[STRICT, '-p', 'fix a & b (now)', '--model', 'opus'], 7], r.stderr);
    assert.deepEqual(bat('claude a^&b mcp add x -- cmd -y').argv, [STRICT, 'a&b', 'mcp', 'add', 'x', '--', 'cmd', '-y'], 'read once by cmd.exe, not twice');
    assert.deepEqual(bat('claude x', paneEnv([`"${real}"`])).argv, [STRICT, 'x'], 'a quoted PATH entry');
    assert.ok(fs.existsSync(bash) || !process.env.CI, 'CI has Git Bash');
    if (fs.existsSync(bash)) {
      r = sh(`claude -p 'two words "q" $x *' '' --model opus`);
      assert.deepEqual([r.argv, r.status], [[STRICT, '-p', 'two words "q" $x *', '', '--model', 'opus'], 7], r.stderr);
      assert.equal(sh('printf piped | claude read-stdin').stdout, 'piped');
    } else process.stdout.write('claude-wrapper: Git Bash not installed, not tried from it\n');
  });
  await part('by its bare name', async () => {
    let r;
    // By its bare name, text with every character a shell acts on arrives as it was sent, and runs nothing.
    r = tool(hostile);
    assert.deepEqual([r.argv, r.status, fs.existsSync(planted)], [[STRICT, ...hostile], 7, false], r.stderr);
  });
  await part('commands with a rule of their own', async () => {
    // The commands that would leave Mako's settings behind, and those that take no flag.
    assert.deepEqual(tool(['agents', '--json']).argv, [STRICT, 'agents', STRICT, '--json']);
    for (const word of ['attach', 'logs', 'stop', 'kill', 'rm']) assert.deepEqual(tool([word, 'abc']).argv, [word, 'abc']);
    assert.deepEqual(tool(['-p', 'logs']).argv, [STRICT, '-p', 'logs'], 'only a first word is a command');
    for (const word of ['daemon', 'respawn']) refused(tool([word, 'x']), /outside Mako/, word);
    refused(bat('claude "daemon" x'), /outside Mako/, 'quoted daemon');
  });
  await part('refusals', async () => {
    // No Claude Code, one only in a project folder, one that can't start, and a wrapper that is not on PATH.
    refused(ps('claude', paneEnv([])), /not found on this pane's PATH/, 'missing');
    refused(tool([], paneEnv(['win real (x86)']), { cwd: TMP }), /not found/, 'a relative PATH entry');
    const bad = folder('bad');
    fs.writeFileSync(path.join(bad, 'claude.exe'), 'not a program');
    refused(ps('cmd /c exit 0; claude', paneEnv([bad])), /claude\.exe: /, 'broken');
    refused(argvOf(path.join(wrapper.dir, 'claude.exe'), [], paneEnv([real], folder('elsewhere'))), /not on this pane's PATH/, 'not on PATH');
  });
  await part('npm and batch files', async () => {
    let r;
    // npm's install: the batch file on PATH stands for the program beside it.
    const npm = folder('npm');
    fs.writeFileSync(path.join(npm, 'claude.cmd'), '@exit /b 3\r\n');
    const inside = folder(path.join('npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin'));
    fs.copyFileSync(exe, path.join(inside, 'claude.exe'));
    assert.deepEqual(tool(hostile, paneEnv([npm])).argv, [STRICT, ...hostile]);
    // Any other batch file: used, but never with an argument cmd.exe would act on.
    const batch = folder('batch only');
    fs.writeFileSync(path.join(batch, 'claude.cmd'), `@"${exe}" %*\r\n`);
    r = tool(['x', 'a & b', settings], paneEnv([batch]));
    assert.deepEqual([r.argv, r.status], [[STRICT, 'x', 'a & b', settings], 7], r.stderr);
    for (const text of [hostile[0], '%PATH%', 'a^b', 'two\nlines']) refused(tool([text], paneEnv([batch])), /is a batch file/, text);
    assert.equal(fs.existsSync(planted), false);
  });
  await part('two Makos', async () => {
    let r;
    // Two Makos (one started from the other's pane): each looks only past itself, no loop.
    const second = folder('second mako');
    fs.copyFileSync(path.join(wrapper.dir, 'claude.exe'), path.join(second, 'claude.exe'));
    r = tool(['x'], paneEnv([second, real]));
    assert.deepEqual([r.argv, r.status], [[STRICT, STRICT, 'x'], 7], r.stderr);
  });
  await part('Ctrl+C', async () => {
    // Ctrl+C belongs to Claude Code: the wrapper stays until it ends, and gives its exit code.
    // windowsHide gives the two a console of their own, so the key press reaches nothing else.
    assert.equal(tool(['ctrl-c'], paneEnv([real]), { windowsHide: true }).status, 7);
  });
  await part('ending the wrapper', async () => {
    // A tool that ends `claude` ends Claude Code too, but not what Claude Code started.
    fs.rmSync(out, { force: true });
    const running = spawn('claude', ['wait'], { env: paneEnv([real]), stdio: 'ignore', windowsHide: true });
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const until = async (done) => { for (let i = 0; i < 100 && !done(); i++) await new Promise((next) => setTimeout(next, 100)); return done(); };
    assert.ok(await until(() => fs.existsSync(out)), 'the stand-in started');
    const [claudePid, helperPid] = JSON.parse(fs.readFileSync(out, 'utf8'));
    try {
      assert.ok(alive(claudePid) && alive(helperPid));
      running.kill();
      assert.ok(await until(() => !alive(claudePid)), 'Claude Code ended with the wrapper');
      assert.ok(alive(helperPid), 'what it started keeps running');
    } finally {
      for (const pid of [claudePid, helperPid]) if (alive(pid)) process.kill(pid);
    }
  });
  await part('a folder with a short name', async () => {
    const long = folder('a wrapper folder with a long name');
    fs.copyFileSync(path.join(wrapper.dir, 'claude.exe'), path.join(long, 'claude.exe'));
    const asked = spawnSync(cmd, ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { encoding: 'utf8', windowsVerbatimArguments: true });
    const short = asked.stdout.trim();
    if (!short.includes('~')) return process.stdout.write('claude-wrapper: this drive has no short names, not tried\n');
    let r = tool(['x'], paneEnv([real], short));
    assert.deepEqual(r.argv, [STRICT, 'x'], `short on PATH: ${r.stderr}`);
    r = argvOf(path.join(short, 'claude.exe'), ['x'], paneEnv([real], long));
    assert.deepEqual(r.argv, [STRICT, 'x'], `started by its short name: ${r.stderr}`);
  });
  assert.deepEqual(failures, []);
});
