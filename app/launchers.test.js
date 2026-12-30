'use strict';
// Run: node app/launchers.test.js
// Plain Node.js — no framework. P12 launcher hardening. Proves:
//   * normalizeLauncherDir refuses cmd metacharacters / control chars / relative / traversal / junk;
//   * the helper resolver selects executables deterministically from main-owned
//     env (never a shell, never cmd.exe / .cmd / PowerShell);
//   * the production VS Code spec is Code.exe with the path as a single discrete argv element;
//   * shell:false passes a metacharacter path to a child LITERALLY (the general property); and
//   * (Windows positive control) the HISTORICAL cmd.exe form actually EXECUTES an injected command
//     from a metacharacter path — i.e. exactly the class the fix removes by dropping cmd.exe.

const { spawnSync } = require('child_process');
const { createHelperPrograms } = require('./helper-programs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  IS_WIN,
  isNetworkOrDevicePath,
  TERMINAL_FORBIDDEN_DIR_CHARS,
  normalizeLauncherDir,
  checkTerminalDir,
  openVscodeSpec,
  openTerminalSpec,
} = require('./launchers');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

// --- normalizeLauncherDir: accepts a plain absolute path unchanged ------------------------------
{
  const ok = normalizeLauncherDir(IS_WIN ? 'C:\\Workspace\\repo' : '/home/blue/repo');
  assert(ok.ok === true && ok.dir === (IS_WIN ? 'C:\\Workspace\\repo' : '/home/blue/repo'),
    'a clean absolute path passes unchanged');
}

// --- normalizeLauncherDir: every forbidden cmd metacharacter / quote is refused -----------------
for (const ch of ['%', '&', '|', '^', '<', '>', '(', ')', '"', "'", '`', '[', ']']) {
  const r = normalizeLauncherDir(`C:\\Workspace\\re${ch}po`);
  assert(r.ok === false && r.reason === 'forbidden-char', `refuses metacharacter ${JSON.stringify(ch)} (forbidden-char)`);
}

// --- Open Terminal's extra check (#281 L7) -------------------------------------------------------
// Each shell-significant character is refused there, naming its code point, while
// normalizeLauncherDir (pane cwd, new-agent, review diff, fenced sandbox) still accepts it, except
// `[` and `]`, which it refuses for every launch (issue #1272). Windows
// drive letters, separators, spaces and ordinary Unicode names stay usable in both.
const launcherRoot = IS_WIN ? 'X:\\Projects\\' : '/projects/';
const terminalChars = ['!', '$', ';', '#', '@', '{', '}', '[', ']', '*', '?', ',', '=',
  '\u2018', '\u2019', '\u201a', '\u201b', '\u201c', '\u201d', '\u201e'];
assert(JSON.stringify(TERMINAL_FORBIDDEN_DIR_CHARS) === JSON.stringify(terminalChars),
  'the Open Terminal list is exactly the 20 #281 L7 characters');
for (const ch of terminalChars) {
  const dir = `${launcherRoot}a${ch}b`;
  const cp = ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
  const result = checkTerminalDir(dir);
  assert(result.ok === false && result.reason === `terminal-forbidden-char U+${cp}`,
    `Open Terminal refuses ${JSON.stringify(ch)} and names U+${cp}`);
  const norm = normalizeLauncherDir(dir);
  if (ch === '[' || ch === ']') continue; // refused above, in the metacharacter list
  assert(norm.ok === true && norm.dir === dir,
    `normalizeLauncherDir still accepts ${JSON.stringify(ch)} (pane cwd and repo checks unchanged)`);
}
const ordinaryDir = `${launcherRoot}Project caf\u00e9 2.0`;
assert(normalizeLauncherDir(ordinaryDir).dir === ordinaryDir,
  'preserves a folder with spaces, dots and ordinary Unicode letters');
assert(checkTerminalDir(ordinaryDir).ok === true && checkTerminalDir(ordinaryDir).dir === ordinaryDir,
  'Open Terminal accepts a folder with spaces, dots and ordinary Unicode letters');
const makoNames = `${launcherRoot}my_repo-task-2024-01-01T00-00-00-AbC123~1+x`;
assert(normalizeLauncherDir(makoNames).dir === makoNames && checkTerminalDir(makoNames).ok === true,
  "Mako's own worktree and sandbox names (- _ ~ + digits) pass both checks");
assert(checkTerminalDir(undefined).reason === 'not-a-string', 'the Open Terminal check refuses a non-string');

// --- normalizeLauncherDir: control chars, quotes-only, whitespace, type, relative, traversal ----
{
  assert(normalizeLauncherDir('C:\\repox').reason === 'control-char', 'refuses a control character');
  assert(normalizeLauncherDir('C:\\repo\tx').reason === 'control-char', 'refuses an embedded tab (control char)');
  assert(normalizeLauncherDir('   ').reason === 'blank', 'refuses whitespace-only input (blank)');
  assert(normalizeLauncherDir('').reason === 'not-a-string', 'refuses empty string');
  assert(normalizeLauncherDir(null).reason === 'not-a-string', 'refuses null');
  assert(normalizeLauncherDir(42).reason === 'not-a-string', 'refuses a non-string type');
  assert(normalizeLauncherDir('relative\\path').reason === 'not-absolute', 'refuses a relative path');
  assert(normalizeLauncherDir(IS_WIN ? 'X:\\Repo\\..\\Other' : '/repo/../other').reason === 'traversal', 'refuses a `..` traversal segment');
  assert(normalizeLauncherDir('C:\\' + 'x'.repeat(5000)).reason === 'too-long', 'refuses an over-length path');
}

// --- normalizeLauncherDir: network and device paths are refused before any file system call (#394) --
{
  // Backslash forms are only absolute (and only network paths) on Windows.
  const network = IS_WIN
    ? ['\\\\host\\share\\repo', '//host/share/repo', '\\/host\\share', '/\\host/share', '\\\\?\\C:\\Workspace\\repo',
      '\\\\?\\UNC\\host\\share\\repo', '\\\\.\\C:\\Workspace\\repo', '\\\\host\\share', '\\??\\UNC\\host\\share\\repo', '/??/UNC/host/share']
    : ['//host/share/repo', '//host'];
  for (const p of network) {
    assert(normalizeLauncherDir(p).reason === 'network-path', `refuses ${JSON.stringify(p)} (network-path)`);
    assert(isNetworkOrDevicePath(p) === true, `isNetworkOrDevicePath(${JSON.stringify(p)}) is true`);
  }
  assert(isNetworkOrDevicePath('\\??\\UNC\\host\\share', true) === true && isNetworkOrDevicePath('/??/x', false) === false,
    'the NT-path prefix counts only on Windows');
  assert(isNetworkOrDevicePath(undefined) === false && isNetworkOrDevicePath('C:\\repo', true) === false,
    'a non-string or a drive-letter path is not a network path');
  if (IS_WIN) {
    assert(normalizeLauncherDir('\\Workspace\\repo').reason === 'not-absolute', 'a root-relative "\\foo" (current drive) is refused (not-absolute)');
    assert(normalizeLauncherDir('/Workspace/repo').reason === 'not-absolute', 'a root-relative "/foo" is refused on Windows (not-absolute)');
  }
  const local = normalizeLauncherDir(IS_WIN ? 'D:\\Workspace\\repo' : '/home/blue/repo');
  assert(local.ok === true, 'a local absolute path still passes');
  if (!IS_WIN) assert(normalizeLauncherDir('/srv//repo').ok === true, 'a doubled separator after the root is not a network path');
  else assert(normalizeLauncherDir('D:\\\\Workspace\\repo').ok === true, 'a doubled separator after the drive is not a network path');
}

// --- Windows launcher installs are resolved in order and fail visibly ----------------------
{
  const pf = 'X:\\Programs', pf86 = 'X:\\Programs86', local = 'Y:\\Local';
  const env = { ProgramFiles: pf, 'ProgramFiles(x86)': pf86, LOCALAPPDATA: local };
  const firefox = (root) => path.win32.join(root, 'Mozilla Firefox', 'firefox.exe');
  const userCode = path.win32.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe');
  const systemCode = path.win32.join(pf, 'Microsoft VS Code', 'Code.exe');
  const wt = path.win32.join(local, 'Microsoft', 'WindowsApps', 'wt.exe');
  const resolve = (name, isExecutable, roots = env) =>
    createHelperPrograms({ platform: 'win32', env: roots, isExecutable }).resolve(name);

  assert(resolve('firefox', () => true).exe === firefox(pf), 'Firefox resolves Program Files first');
  assert(resolve('firefox', (p) => p === firefox(pf86) || p === firefox(local)).exe === firefox(pf86),
    'Firefox tries Program Files (x86) before LOCALAPPDATA');
  assert(resolve('firefox', (p) => p === firefox(local)).exe === firefox(local), 'Firefox accepts a LOCALAPPDATA install');
  const seen = [];
  const localFirefox = resolve('firefox', (p) => { seen.push(p); return true; },
    { ProgramFiles: 'relative', 'ProgramFiles(x86)': '', LOCALAPPDATA: local });
  assert(localFirefox.exe === firefox(local) && seen.length === 1, 'Firefox skips invalid install roots without probing');
  assert(resolve('firefox', () => { throw new Error('EACCES'); }).reason === 'firefox-executable-unreadable',
    'Firefox reports an unreadable installation');
  assert(resolve('firefox', () => false).reason === 'firefox-not-found', 'Firefox reports a missing installation');
  assert(resolve('firefox', () => true, {}).reason === 'firefox-not-found', 'Firefox refuses with no install roots');

  assert(resolve('code', (p) => p === userCode || p === systemCode).exe === userCode, 'Code resolves the per-user install first');
  assert(resolve('code', (p) => p === systemCode).exe === systemCode, 'Code then tries the system install');
  assert(resolve('code', () => false).reason === 'code-not-found', 'Code reports a missing installation');
  assert(resolve('wt', (p) => p === wt).exe === wt, 'Terminal resolves its absolute App Execution Alias');
  assert(resolve('wt', () => false).reason === 'wt-not-found', 'Terminal reports a missing installation');
  const unix = createHelperPrograms({ platform: 'linux', isExecutable: (p) => p === '/usr/bin/code' });
  assert(unix.resolve('code').exe === '/usr/bin/code', 'off Windows Code resolves to an absolute executable');
}

// --- the specs: path is a single discrete argv element; cmd is the resolved exe -----------------
{
  const DIR = 'C:\\Workspace\\proj-with-dash'; // metachar-free (metachars are refused upstream now)
  const vs = openVscodeSpec('C:\\VSCode\\Code.exe', DIR);
  assert(vs.cmd === 'C:\\VSCode\\Code.exe', 'open-vscode spec spawns the resolved Code.exe');
  assert(vs.args.length === 1 && vs.args[0] === DIR, 'open-vscode passes the dir as the ONLY, discrete argv element');
  assert(!/cmd\.exe$/i.test(vs.cmd) && !/\.cmd$/i.test(vs.cmd), 'open-vscode spec never selects cmd.exe or a .cmd');

  const term = openTerminalSpec('C:\\U\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', DIR);
  assert(/wt\.exe$/i.test(term.cmd), 'open-terminal spec spawns the resolved wt.exe');
  assert(term.args[term.args.length - 1] === DIR && term.args[term.args.length - 2] === '-d',
    'open-terminal passes the dir as a discrete element following -d');
  assert(term.args.join(' ') === `-w 0 nt -d ${DIR}`, 'open-terminal argv is the expected discrete sequence');
}

// --- shell:false passes a metacharacter argv to the child LITERALLY (general property) ----------
{
  const raw = 'a $(whoami) `id` & echo x | dir'; // never touched by a shell -> byte-identical echo-back
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', raw], { shell: false });
  assert(!r.error && r.status === 0, 'shell:false spawn of a metacharacter argv runs cleanly (no split)');
  assert(r.stdout.toString() === raw, 'the child received the argument BYTE-FOR-BYTE — no shell interpretation');
}

// --- WINDOWS POSITIVE CONTROL: cmd.exe re-parse is a real code-execution primitive --------------
// Demonstrates WHY cmd.exe must stay out of the launch path, and that the new spec never puts it
// there. Confined entirely to a disposable %TEMP% fixture with a harmless sentinel; no VS Code / wt /
// network needed.
//
// Runtime nuance (measured, and captured in the handoff): the HISTORICAL form spawned cmd.exe with the
// directory as a DISCRETE arg (`cmd.exe /d /s /c code <dir>`). On the pinned Node v24, libuv's post-
// CVE-2024-27980 quoting escapes cmd metacharacters in discrete args, so that specific form no longer
// injects on THIS runtime — the discrete-arg case below writes no file. The re-parse primitive is
// nonetheless real whenever a value reaches cmd.exe as part of a command LINE (modelled with
// windowsVerbatimArguments, the "value concatenated into a command string" anti-pattern). The P12 fix
// removes cmd.exe entirely, so it depends on NEITHER libuv's escaping NOR string-building discipline.
if (IS_WIN) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p12-'));
  try {
    // (1) THE DANGER IS REAL: a `&` reaching cmd.exe in a command line re-parses into a 2nd command.
    const sentinel = path.join(tmp, 'sentinel.txt');
    spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'echo ok&echo INJECTED>sentinel.txt'],
      { shell: false, cwd: tmp, windowsHide: true, windowsVerbatimArguments: true });
    assert(fs.existsSync(sentinel),
      'POSITIVE CONTROL: cmd.exe re-parses a command-line `&` and EXECUTES an injected command (sentinel written) — why cmd.exe must stay out of the launch path');

    // (2) On the pinned runtime the discrete-arg form is escaped by libuv (documents the nuance; a
    // harmless `echo` token so nothing external launches). No injection -> no file.
    const discrete = path.join(tmp, 'discrete.txt');
    spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'echo', 'Z:\\nope&echo INJECTED>discrete.txt'],
      { shell: false, cwd: tmp, windowsHide: true });
    assert(!fs.existsSync(discrete),
      'the historical discrete-arg cmd.exe form does NOT inject on the pinned Node (libuv escapes metacharacters) — the fix removes reliance on that behavior');

    // (3) THE FIX: the P12 spec spawns Code.exe directly (no cmd.exe), and such a string never reaches
    // spawning anyway — normalizeLauncherDir refuses the `&` upstream.
    const hostile = 'Z:\\nope&echo INJECTED';
    const vs = openVscodeSpec('C:\\VSCode\\Code.exe', hostile);
    assert(!/cmd\.exe$/i.test(vs.cmd) && !/\.cmd$/i.test(vs.cmd) && !/powershell/i.test(vs.cmd),
      'the P12 spec spawns Code.exe directly — no cmd.exe in the launch path, so no re-parse is possible');
    assert(normalizeLauncherDir(hostile).reason === 'forbidden-char',
      'the hostile `&` string is refused by normalizeLauncherDir before any launch');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  }
} else {
  process.stdout.write('  · (positive-control cmd.exe test is Windows-only — skipped on this platform)\n');
}

{
  // main's #332 cases, on the helper resolver that replaced `resolveVscodeExe` (PR #323).
  const base = path.win32.join('X:\\', 'mako-launcher-fixture');
  const exe = path.win32.join(base, 'Microsoft VS Code', 'Code.exe');
  const result = createHelperPrograms({
    platform: 'win32',
    env: { 'ProgramFiles(x86)': base },
    isExecutable: (candidate) => candidate === exe,
  }).resolve('code');
  assert(result.ok && result.exe === exe, 'VS Code resolves an x86 installation when earlier locations are absent');
  const missing = createHelperPrograms({ platform: 'win32', env: {}, isExecutable: () => true }).resolve('code');
  assert(missing.ok === false && missing.reason === 'code-not-found',
    'an empty Windows install environment returns a visible refusal');
}

// Issue #526: normalizeLauncherDir's doc comment sits directly above it (not above
// isNetworkOrDevicePath) and lists every check in the order the function runs them.
{
  const src = fs.readFileSync(path.join(__dirname, 'launchers.js'), 'utf8').replace(/\r\n/g, '\n');
  const fnAt = src.indexOf('\nfunction normalizeLauncherDir(');
  const docAt = src.lastIndexOf('\n// Pure pre-filter for a renderer-supplied launcher directory string.', fnAt);
  const between = docAt === -1 ? null : src.slice(docAt + 1, fnAt + 1);
  assert(fnAt !== -1 && between !== null && between.split('\n').filter(Boolean).every((l) => l.startsWith('//')),
    "normalizeLauncherDir's doc comment sits directly above it, with no code between (#526)");
  const order = between ? between.replace(/\n\/\/ ?/g, ' ') : '';
  const steps = ['type/empty', 'blank', 'length', 'control chars', 'forbidden metacharacters', 'absolute',
    'not a network or device path', 'drive-letter path', 'no `..` traversal segment'];
  let at = order.indexOf('Order:');
  const inOrder = at !== -1 && steps.every((s) => { const i = order.indexOf(s, at); if (i === -1) return false; at = i; return true; });
  assert(inOrder, "the doc comment's order list names every check in order, the Windows drive-letter step included (#526)");
}

process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
