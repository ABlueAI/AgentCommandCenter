'use strict';
// S96, issue #756: a `claude` typed in a Mako pane starts with --strict-mcp-config (claude-wrapper.js
// and the three scripts in pane-bin). The scripts run for real here, against a stand-in Claude Code:
// PowerShell and cmd.exe on Windows, Git Bash on Windows and sh elsewhere.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { WRAPPER_DIR, WRAPPER_FILES, checkClaudeWrapper, withClaudeWrapper } = require('./claude-wrapper');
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
  const first = (env) => env.PATH.split(path.delimiter)[0];
  for (const args of [{ fencedRole: false }, { fencedRole: true }, { fencedRole: false, videoScout: true, geminiKey: 'g' }, { fencedRole: false, agentGit: true, agentGitToken: 't' }]) {
    assert.equal(first(buildPtyEnv({ baseEnv, paneStatusEnv: {}, claudeWrapperDir: WRAPPER_DIR, ...args })), WRAPPER_DIR);
  }
  assert.equal(first(buildPtyEnv({ baseEnv, paneStatusEnv: {}, appsPane: true, claudeWrapperDir: WRAPPER_DIR })), '/a');
});

test('nothing in Mako\'s own environment changes', () => {
  const before = JSON.stringify(process.env);
  buildPtyEnv({ baseEnv: process.env, paneStatusEnv: {}, claudeWrapperDir: checkClaudeWrapper().dir });
  assert.equal(JSON.stringify(process.env), before);
});

test('a missing, empty or unreadable script, or a folder name PATH can\'t hold, refuses', () => {
  assert.deepEqual(checkClaudeWrapper(), { ok: true, dir: WRAPPER_DIR });
  for (const name of WRAPPER_FILES) {
    const dir = folder(`copy-${name}`);
    for (const file of WRAPPER_FILES) fs.copyFileSync(path.join(WRAPPER_DIR, file), path.join(dir, file));
    assert.equal(checkClaudeWrapper({ dir }).ok, true);
    fs.writeFileSync(path.join(dir, name), '');
    assert.equal(checkClaudeWrapper({ dir }).reason, 'claude-wrapper-missing');
    fs.rmSync(path.join(dir, name));
    assert.equal(checkClaudeWrapper({ dir }).reason, 'claude-wrapper-missing');
  }
  const denied = () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); };
  assert.equal(checkClaudeWrapper({ statSync: denied }).reason, 'claude-wrapper-unreadable');
  assert.equal(checkClaudeWrapper({ dir: `/x${path.delimiter}y` }).reason, 'claude-wrapper-folder-name');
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

// ---- the scripts, run for real ---------------------------------------------------------------

// The pane's environment, as main builds it, with `dirs` as the machine's own PATH after the system's.
function paneEnv(dirs, wrapperDir = WRAPPER_DIR) {
  const base = { ...process.env };
  const name = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const system = base[name].split(path.delimiter).filter((d) => d && !WRAPPER_FILES.concat('claude.exe').some((f) => fs.existsSync(path.join(d, f))));
  base[name] = [...dirs, ...system].join(path.delimiter);
  return { ...buildPtyEnv({ baseEnv: base, paneStatusEnv: {}, claudeWrapperDir: wrapperDir }), MAKO_TEST_OUT: path.join(TMP, 'argv.json') };
}
function argvOf(run) {
  const out = path.join(TMP, 'argv.json');
  fs.rmSync(out, { force: true });
  const result = run();
  const argv = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '')) : null;
  return { argv, status: result.status, stderr: String(result.stderr), stdout: String(result.stdout), error: result.error };
}
const RECORD = 'require("fs").writeFileSync(process.env.MAKO_TEST_OUT, JSON.stringify(process.argv.slice(2)));'
  + 'if (process.argv.includes("read-stdin")) process.stdout.write(require("fs").readFileSync(0, "utf8")); process.exit(7);';

const GIT_BASH = WIN ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : null;
const SH = WIN ? (fs.existsSync(GIT_BASH) ? GIT_BASH : null) : '/bin/sh';
const forward = (p) => p.replace(/\\/g, '/');

test('Git Bash (sh): the flag is added, every argument and the exit code pass through', () => {
  assert.ok(SH || !process.env.CI, 'CI has Git Bash');
  if (!SH) return process.stdout.write('claude-wrapper: Git Bash not installed, its script was not run\n');
  const real = folder('sh real');
  fs.writeFileSync(path.join(real, 'record.js'), RECORD);
  fs.writeFileSync(path.join(real, 'claude'), `#!/bin/sh\nexec "${forward(process.execPath)}" "${forward(path.join(real, 'record.js'))}" "$@"\n`, { mode: 0o755 });
  const go = (line, env = paneEnv([real]), opts = {}) => argvOf(() => spawnSync(SH, ['-c', line], { env, encoding: 'utf8', timeout: 60000, ...opts }));

  let r = go(`claude -p 'two words "q" $x *' '' --model opus`);
  assert.deepEqual([r.argv, r.status], [[STRICT, '-p', 'two words "q" $x *', '', '--model', 'opus'], 7], r.stderr);
  r = go('claude');
  assert.deepEqual(r.argv, [STRICT]);
  assert.deepEqual(go('claude mcp add x -- cmd -y').argv, [STRICT, 'mcp', 'add', 'x', '--', 'cmd', '-y']);
  r = go('printf piped | claude read-stdin');
  assert.equal(r.stdout, 'piped');
  for (const word of ['attach', 'logs', 'stop', 'kill', 'rm']) assert.deepEqual(go(`claude ${word} abc`).argv, [word, 'abc']);
  assert.deepEqual(go('claude agents --json').argv, [STRICT, 'agents', STRICT, '--json'], 'the agents view gets it for the sessions it starts');
  assert.deepEqual(go('claude -p logs').argv, [STRICT, '-p', 'logs'], 'only a first word is a command');
  for (const word of ['daemon', 'respawn']) {
    r = go(`claude ${word} x`);
    assert.ok(r.argv === null && r.status === 1 && /claude was not started/.test(r.stderr), `${word}: ${r.stderr}`);
  }
  r = go('claude', paneEnv([]));
  assert.ok(r.argv === null && r.status === 1 && /not found on this pane's PATH/.test(r.stderr), r.stderr);
  // A `claude` in the project's own folder is not picked up through a relative PATH entry.
  r = go('claude', paneEnv(['.']), { cwd: real });
  assert.ok(r.argv === null && r.status === 1, r.stderr);
  // Two Makos (one started from the other's pane): each wrapper looks only past itself, no loop.
  const second = folder('second mako');
  for (const file of WRAPPER_FILES) fs.copyFileSync(path.join(WRAPPER_DIR, file), path.join(second, file));
  fs.chmodSync(path.join(second, 'claude'), 0o755);
  r = go('claude x', paneEnv([second, real]));
  assert.deepEqual(r.argv, [STRICT, STRICT, 'x'], r.stderr);
});

test('PowerShell and cmd.exe: the flag is added, every argument and the exit code pass through', () => {
  if (!WIN) return process.stdout.write('claude-wrapper: not Windows, the PowerShell and cmd.exe scripts were not run\n');
  const system = path.join(process.env.SystemRoot, 'System32');
  const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = path.join(system, 'cmd.exe');
  const real = folder('win real (x86)');
  const exe = path.join(real, 'claude.exe');
  // A real .exe that writes down its own arguments, so the check covers Windows' argument quoting.
  const source = 'using System; using System.IO; using System.Linq; using System.Text; public static class P { '
    + 'static string J(string s) { var b = new StringBuilder("\\""); foreach (char c in s) b.Append("\\\\u" + ((int)c).ToString("x4")); return b.Append("\\"").ToString(); } '
    + 'public static int Main(string[] a) { File.WriteAllText(Environment.GetEnvironmentVariable("MAKO_TEST_OUT"), "[" + String.Join(",", a.Select(J)) + "]"); '
    + 'if (a.Contains("read-stdin")) Console.Write(Console.In.ReadToEnd()); return 7; } }';
  const src = path.join(TMP, 'claude-stand-in.cs');
  fs.writeFileSync(src, source);
  const q = (p) => `'${p.replace(/'/g, "''")}'`;
  const built = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference = 'Stop'; Add-Type -Path ${q(src)} -ReferencedAssemblies System.Core -OutputAssembly ${q(exe)} -OutputType ConsoleApplication`], { encoding: 'utf8', timeout: 120000 });
  assert.equal(built.status, 0, built.stderr);

  // As main starts a shell pane: no profile, RemoteSigned.
  const ps = (line, env = paneEnv([real]), policy = 'RemoteSigned', opts = {}) => argvOf(() => spawnSync(powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', policy, '-Command', `${line}; exit $LASTEXITCODE`], { env, encoding: 'utf8', timeout: 60000, ...opts }));
  const bat = (line, env = paneEnv([real]), opts = {}) => argvOf(() => spawnSync(cmd, ['/d', '/s', '/c', `"${line}"`],
    { env, encoding: 'utf8', timeout: 60000, windowsVerbatimArguments: true, ...opts }));

  // Each line must reach Claude Code exactly as it does without the wrapper, plus the one flag.
  // The last one has the shape of Mako's own launch lines, with a real encoded --settings.
  const settings = encodeRoleArg({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: '"C:\\Program Files\\nodejs\\node.exe" "C:\\a b\\hook.js" & | % ^' }] }] } });
  const { CLI_DENIED_TOOLS } = require('./role-fence-policy');
  const phrase = require('./composer/safe-phrase').phraseDenyList();
  const lines = [
    'claude', 'claude -p "two words" --model opus', 'claude --allowedTools Read,Edit --effort high',
    "claude --disallowedTools 'Read(//c/x y/**),Edit(//c/x y/**)' --agent builder \"Read the plan\" --settings $env:MAKO_LAUNCH_ROLE_SETTINGS --session-id 123e4567-e89b-42d3-a456-426614174000",
    // A fenced role's denials, as Mako's own launch line gives them.
    `claude --agent web-scout --disallowedTools ${CLI_DENIED_TOOLS.join(' ')} ${phrase} --allowedTools 'WebFetch(domain:example.com)' "Read it" --strict-mcp-config --agents $env:MAKO_LAUNCH_ROLE_SETTINGS --settings $env:MAKO_LAUNCH_ROLE_SETTINGS`,
    "claude mcp add x --scope local '--' cmd /c npx -y pkg --browser chromium", 'claude --opt:value --k=v',
  ];
  for (const line of lines) {
    const env = { ...paneEnv([real]), MAKO_LAUNCH_ROLE_SETTINGS: settings };
    const direct = ps(line.replace(/^claude/, `& ${q(exe)}`), env);
    const wrapped = ps(line, env, 'Bypass');
    assert.ok(Array.isArray(direct.argv), direct.stderr);
    assert.deepEqual([wrapped.argv, wrapped.status], [[STRICT, ...direct.argv], 7], `${line}\n${wrapped.stderr}`);
  }
  assert.equal(JSON.parse(ps(lines[3], { ...paneEnv([real]), MAKO_LAUNCH_ROLE_SETTINGS: settings }).argv.find((a) => a.startsWith('{'))).disableAllHooks, false, 'the settings arrive as JSON');
  assert.equal(ps("'piped' | claude read-stdin").stdout.trim(), 'piped');

  // What PowerShell would change on the way to a script is refused, not passed on changed.
  for (const line of ['claude mcp add x -- cmd /c npx -y pkg', 'claude -x:y']) {
    const lost = ps(line);
    assert.ok(lost.argv === null && lost.status === 1 && /PowerShell would change/.test(lost.stderr), `${line}: ${lost.stderr}`);
  }
  assert.deepEqual(ps("claude a; Write-Output '--'").argv, [STRICT, 'a'], 'only the claude part of the line is judged');
  // A Claude Code that can't start is a failure, also after a command that worked.
  const bad = folder('bad');
  fs.writeFileSync(path.join(bad, 'claude.exe'), 'not a program');
  const broken = ps('cmd /c exit 0; claude', paneEnv([bad]));
  assert.ok(broken.status === 1 && /claude was not started/.test(broken.stderr), broken.stderr);
  // A Claude Code in a project folder is not picked up through a relative PATH entry.
  for (const [name, planted] of [['PowerShell', ps('claude', paneEnv(['win real (x86)']), 'RemoteSigned', { cwd: TMP })],
    ['cmd.exe', bat('claude', paneEnv(['win real (x86)']), { cwd: TMP })]]) {
    assert.ok(planted.argv === null && planted.status === 1, `${name}: ${planted.stderr}`);
  }
  assert.deepEqual(bat('claude').argv, [STRICT]);
  assert.deepEqual(bat('claude "fix a & b (now)"').argv, [STRICT, 'fix a & b (now)']);
  assert.deepEqual(bat('claude mcp add x -- cmd -y').argv, [STRICT, 'mcp', 'add', 'x', '--', 'cmd', '-y']);
  assert.deepEqual(bat('claude x', paneEnv([`"${real}"`])).argv, [STRICT, 'x'], 'a quoted PATH entry');

  let r = bat('claude -p "two & words" --model opus');
  assert.deepEqual([r.argv, r.status], [[STRICT, '-p', 'two & words', '--model', 'opus'], 7], r.stderr);

  // A missing Claude Code, and the commands that would leave Mako's settings behind.
  for (const [name, run] of [['PowerShell', ps], ['cmd.exe', bat]]) {
    assert.deepEqual(run('claude agents --json').argv, name === 'cmd.exe' ? [STRICT, 'agents', '--json', STRICT] : [STRICT, 'agents', STRICT, '--json'], name);
    for (const word of ['attach', 'logs', 'stop', 'kill', 'rm']) assert.deepEqual(run(`claude ${word} abc`).argv, [word, 'abc'], `${name} ${word}`);
    for (const word of ['daemon', 'respawn']) {
      r = run(`claude ${word} x`);
      assert.ok(r.argv === null && r.status === 1 && /claude was not started/.test(r.stderr), `${name} ${word}: ${r.stderr}`);
    }
    r = run('claude', paneEnv([]));
    assert.ok(r.argv === null && r.status === 1 && /not found on this pane's PATH/.test(r.stderr), `${name}: ${r.stderr}`);
  }
  // npm's install has no claude.exe on PATH, only shims; and a second Mako's wrapper folder makes no loop.
  const npm = folder('npm shims');
  fs.writeFileSync(path.join(npm, 'claude.ps1'), `& ${q(exe)} $args\nexit $LASTEXITCODE\n`);
  fs.writeFileSync(path.join(npm, 'claude.cmd'), `@"${exe}" %*\r\n`);
  const second = folder('second mako');
  for (const file of WRAPPER_FILES) fs.copyFileSync(path.join(WRAPPER_DIR, file), path.join(second, file));
  for (const [name, run] of [['PowerShell', ps], ['cmd.exe', bat]]) {
    r = run('claude x', paneEnv([npm]));
    assert.deepEqual([r.argv, r.status], [[STRICT, 'x'], 7], `${name} npm: ${r.stderr}`);
    r = run('claude x', paneEnv([second, real]));
    assert.deepEqual([r.argv, r.status], [[STRICT, STRICT, 'x'], 7], `${name} two Makos: ${r.stderr}`);
  }
});
