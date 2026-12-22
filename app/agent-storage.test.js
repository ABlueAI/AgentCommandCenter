'use strict';
// Run: node app/agent-storage.test.js
// S73: where a new agent's worktree goes, and its id. Windows rules are tested with path.win32.

const path = require('path');
const s = require('./agent-storage');
const { validateTask } = require('./task-name');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const W = path.win32;
const P = path.posix;

process.stdout.write('\nids\n');
{
  const ids = new Set();
  for (let i = 0; i < 2000; i++) ids.add(s.makeAgentId());
  const all = [...ids];
  assert(all.every((id) => /^[a-z][a-z2-7]{7}$/.test(id)), 'every id is 8 lowercase base32 chars and starts with a letter');
  assert(all.every((id) => validateTask(id).ok), 'every id passes validateTask (the IPC boundary check main runs on it)');
  assert(ids.size === 2000, 'no repeats in 2000 ids');
  // Rejection sampling: a first byte whose low 5 bits are 26..31 is never folded onto a letter.
  const feed = [[31], [26], [3], [0, 1, 2, 3, 4, 5, 31]];
  const id = s.makeAgentId((n) => Buffer.from(feed.shift().slice(0, n)));
  assert(id === 'dabcdef7', `out-of-range first bytes are drawn again, not reduced modulo 26 (got ${id})`);
  // Every letter is reachable as the first char and every base32 char later, each from exactly one
  // low-5-bit value: no value is reduced onto another, so there is no modulo bias.
  const firsts = new Map();
  for (let v = 0; v < 32; v++) {
    const q = [[v], [0, 0, 0, 0, 0, 0, 0]];
    let got;
    try { got = s.makeAgentId((n) => Buffer.from(q.length ? q.shift().slice(0, n) : [0])); } catch { got = null; }
    if (v < 26) firsts.set(got[0], (firsts.get(got[0]) || 0) + 1);
  }
  assert(firsts.size === 26 && [...firsts.values()].every((c) => c === 1), 'each of the 26 letters comes from exactly one value of the first byte');
  let threw = false;
  try { s.makeAgentId(() => Buffer.from([31])); } catch { threw = true; }
  assert(threw, 'a random source that never gives an in-range byte is refused, not looped on forever');
  assert(!s.isAgentId('Abcdefgh') && !s.isAgentId('1bcdefgh') && !s.isAgentId('abcdefg') && !s.isAgentId('abcdefg8'), 'isAgentId refuses uppercase, a leading digit, a short id and a non-base32 char');
}

process.stdout.write('\nthe root folder\n');
const win = (over) => s.resolveWorktreeRoot(Object.assign({
  platform: 'win32', path: W, env: { LOCALAPPDATA: 'C:\\Users\\sampleuser\\AppData\\Local' },
  tmpDir: 'C:\\Users\\sampleuser\\AppData\\Local\\Temp', projectsRoot: 'D:\\Workspace', appDirName: 'Mako',
}, over));
{
  const r = win();
  assert(r.ok && r.root === 'C:\\Users\\sampleuser\\AppData\\Local\\Mako\\worktrees', `Windows: %LOCALAPPDATA%\\Mako\\worktrees (got ${r.root})`);
  assert(win({ appDirName: 'Mako-dev' }).root === 'C:\\Users\\sampleuser\\AppData\\Local\\Mako-dev\\worktrees', 'the dev copy has its own folder');
  assert(win({ env: {} }).reason === s.REASON.LOCALAPPDATA_MISSING, 'a missing LOCALAPPDATA is refused');
  assert(win({ env: { LOCALAPPDATA: '' } }).reason === s.REASON.LOCALAPPDATA_MISSING, 'an empty LOCALAPPDATA is refused');
  assert(win({ env: { LOCALAPPDATA: 'AppData\\Local' } }).reason === s.REASON.LOCALAPPDATA_RELATIVE, 'a relative LOCALAPPDATA is refused');
  assert(win({ env: { LOCALAPPDATA: '\\Users\\sampleuser\\AppData\\Local' } }).reason === s.REASON.LOCALAPPDATA_RELATIVE, 'a drive-relative LOCALAPPDATA (starting with a backslash, no drive) is refused');
  assert(win({ env: { LOCALAPPDATA: '\\\\server\\share\\Local' } }).ok, 'a UNC LOCALAPPDATA is absolute');
  // Never temp.
  assert(win({ tmpDir: 'C:\\Users\\sampleuser\\AppData\\Local' }).reason === s.REASON.IN_TEMP, 'refused when the root is inside the temp folder');
  assert(win({ tmpDir: 'c:\\users\\SAMPLEUSER\\appdata\\local\\mako' }).reason === s.REASON.IN_TEMP, 'refused when the root is inside temp, compared without case on Windows');
  assert(win({ tmpDir: 'C:\\Users\\sampleuser\\AppData\\Local\\Mako\\worktrees\\tmp' }).reason === s.REASON.IN_TEMP, 'refused when temp is inside the root');
  assert(win({ extraTempDirs: ['C:\\Users\\sampleuser\\AppData\\Local\\Mako'] }).reason === s.REASON.IN_TEMP, 'TEMP and TMP are checked as well as os.tmpdir()');
  assert(win({ env: { LOCALAPPDATA: 'C:\\Users\\sampleuser\\AppData\\Local\\Temp' } }).reason === s.REASON.IN_TEMP, 'a LOCALAPPDATA pointing at temp is refused, not used');
  // Never inside the workspace.
  assert(win({ projectsRoot: 'C:\\Users\\sampleuser\\AppData\\Local' }).reason === s.REASON.IN_PROJECTS, 'refused when the root is inside the projects folder');
  assert(win({ projectsRoot: 'C:\\Users\\sampleuser\\AppData\\Local\\Mako\\worktrees\\x' }).reason === s.REASON.IN_PROJECTS, 'refused when the projects folder is inside the root');
  assert(win({ projectsRoot: 'C:\\Users\\sampleuser\\AppData\\Local\\Makoworktrees' }).ok, 'a sibling folder whose name merely starts the same is not "inside"');
  assert(win({ appDirName: '..\\x' }).reason === s.REASON.BAD_APP_DIR, 'the app folder name is a fixed safe word');
  // Other OSes: under userData, clearly named.
  const nix = s.resolveWorktreeRoot({ platform: 'linux', path: P, userDataDir: '/home/sampleuser/.config/command-center', tmpDir: '/tmp', projectsRoot: '/home/sampleuser/src', appDirName: 'Mako' });
  assert(nix.ok && nix.root === '/home/sampleuser/.config/command-center/agent-worktrees-non-windows', 'non-Windows: a clearly named folder under userData');
  assert(s.resolveWorktreeRoot({ platform: 'linux', path: P, userDataDir: '/tmp/x', tmpDir: '/tmp', appDirName: 'Mako' }).reason === s.REASON.IN_TEMP, 'non-Windows: a userData inside temp is refused too');
  assert(s.resolveWorktreeRoot({ platform: 'linux', path: P, userDataDir: '', appDirName: 'Mako' }).reason === s.REASON.USERDATA_MISSING, 'non-Windows: a missing userData is refused');
  for (const reason of Object.values(s.REASON)) assert(typeof s.REASON_TEXT[reason] === 'string', `${reason} has a user-facing sentence`);
}

process.stdout.write('\nfolder keys: one key for every name of a folder\n');
{
  // Windows 8.3 short names: the runner's temp folder is an 8.3 short path, git prints the
  // long form. The injected realpath stands in for fs.realpathSync.native, so this runs on every OS.
  const longOf = { 'c:\\progra~1\\temp\\x': 'C:\\Program Files\\Temp\\x' };
  let calls = 0;
  const realpath = (p) => {
    calls += 1;
    const hit = longOf[W.resolve(p).toLowerCase()];
    if (hit) return hit;
    if (W.resolve(p).toLowerCase().startsWith('c:\\gone')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return W.resolve(p);
  };
  const k = (p) => s.folderKey(p, { realpath, path: W });
  assert(k('C:\\PROGRA~1\\Temp\\x') === k('C:/Program Files/Temp/x'),
    'a short (8.3) path and the long form git prints get the same key');
  assert(k('C:\\PROGRA~1\\Temp\\x') === 'c:\\program files\\temp\\x', 'the key is the real path, case-folded on Windows');
  calls = 0;
  assert(k('C:\\gone\\y') === 'c:\\gone\\y' && calls === 1, 'a folder that does not exist falls back to the resolved path, with one file-system call');
  assert(s.folderKey('C:/Stored/Real/Path', { path: W }) === 'c:\\stored\\real\\path', 'without realpath: the resolved path only (stored records), no file-system call');
  assert(s.folderKey('/home/x/Repo', { realpath: (p) => p, path: P }) === '/home/x/Repo', 'no case-folding elsewhere');
  assert(s.folderKey('', { path: W }) === '' && s.folderKey(null, { path: W }) === '', 'no path: an empty key');
}

process.stdout.write('\nrepo keys and worktree paths\n');
{
  const a = s.repoKey('D:\\Workspace\\AgentCommandCenter', { path: W });
  const b = s.repoKey('E:\\Other\\AgentCommandCenter', { path: W });
  assert(/^agentcommandcent-[0-9a-f]{8}$/.test(a), `repo key is the folder name, cut to 16 characters, plus a short hash (got ${a})`);
  assert(a.length === 16 + 1 + 8, 'the key is at most 25 characters, leaving room under the 260-character Windows path limit');
  assert(/^short-[0-9a-f]{8}$/.test(s.repoKey('D:\\W\\short', { path: W })), 'a short folder name is kept whole');
  const c = s.repoKey('D:\\W\\AgentCommandCenterTwo', { path: W });
  assert(c.startsWith('agentcommandcent-') && c !== a, 'two names that agree in their first 16 characters still get different keys');
  assert(a !== b, 'two repos with the same folder name get different keys (no collision)');
  assert(s.repoKey('d:\\workspace\\agentcommandcenter', { path: W }) === a, 'the same repo written in another case gets the same key on Windows');
  assert(s.repoKey('D:\\Workspace\\AgentCommandCenter\\', { path: W }) === a, 'a trailing slash does not change the key');
  assert(/^my-repo-x-[0-9a-f]{8}$/.test(s.repoKey('D:\\W\\My Repo (x)', { path: W })), 'unsafe characters in the folder name become dashes');
  assert(s.repoKey('relative\\repo', { path: W }) === null && s.repoKey('', { path: W }) === null, 'a relative or empty repo path has no key');
  const root = 'C:\\Users\\sampleuser\\AppData\\Local\\Mako\\worktrees';
  const t = s.worktreePathFor(root, 'D:\\Workspace\\AgentCommandCenter', 'abcdefgh', { path: W });
  assert(t.ok && t.dir === `${root}\\${a}\\abcdefgh` && t.branch === 'agent/abcdefgh', `the worktree is <root>\\<repo-key>\\<id> on branch agent/<id> (got ${t.dir})`);
  assert(!t.dir.toLowerCase().startsWith('d:\\workspace'), 'the worktree is never inside the workspace');
  assert(s.worktreePathFor(root, 'D:\\W\\r', 'ABC', { path: W }).reason === s.REASON.BAD_ID, 'a malformed id is refused');
  assert(s.worktreePathFor(root, 'r', 'abcdefgh', { path: W }).reason === s.REASON.BAD_REPO, 'a relative repo is refused');
}

process.stdout.write(`\nagent-storage: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
