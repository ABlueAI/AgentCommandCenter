'use strict';
// Shell-free argument builders + deterministic executable/directory pre-validation for the one-click
// launchers (open-vscode / open-terminal).
//
const path = require('path');

const IS_WIN = process.platform === 'win32';

// cmd.exe metacharacters plus shell-significant quoting characters. A launcher directory string
// carrying any of these is REFUSED before any spawn. The production path no longer uses cmd.exe, so
// these are no longer *executable* there — this is defense in depth and a canary (refuse-don't-
// downgrade, the same posture the historical '%' refusal used), and it keeps the off-Windows `code`/
// `wt` spawns safe too. NOTE: this means an otherwise-authorized directory whose REAL name contains
// one of these characters (e.g. a repo placed under "...\Program Files (x86)\...") is refused by
// design; the actionable fix is to rename/relocate it. Blue's repos live under a metacharacter-free
// projects root, so this does not fire in normal use.
// `[` and `]` are here for another reason (issue #1272): Windows PowerShell 5.1 reads them in the folder
// it is started in as wildcards, finds no such folder and opens in its own system folder without a word,
// so a pane, or the script behind New agent, would work in the wrong place.
const FORBIDDEN_DIR_CHARS = ['%', '&', '|', '^', '<', '>', '(', ')', '"', "'", '`', '[', ']'];

// Open Terminal only (#281 L7). Windows Terminal reads `;` as its own subcommand separator even inside
// one argv element, and the rest are shell, wildcard or quote syntax in the shell a new tab opens. The
// Open Terminal launcher refuses a folder whose canonical path carries any of them. Only that
// launcher: normalizeLauncherDir (and so pane working folders, new-agent repos, review worktrees and
// the fenced sandbox) keeps FORBIDDEN_DIR_CHARS alone, because node-pty and Code.exe take the folder
// as a cwd option or one argv element, and real folder names such as "OneDrive - Contoso, Inc." must
// keep working there.
const TERMINAL_FORBIDDEN_DIR_CHARS = [
  '!', '$', ';', '#', '@', '{', '}', '[', ']', '*', '?', ',', '=',
  '\u2018', '\u2019', '\u201a', '\u201b', '\u201c', '\u201d', '\u201e',
];
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MAX_DIR_LEN = 4096; // generous absolute ceiling; a real Windows path is far shorter

// Issue #394: true for a path that names another machine or a device rather than a local folder: two
// leading separators (a network share "\\host\share" or "//host/share", a device path "\\?\..." or
// "\\.\...") or, on Windows, an NT path "\??\...". Mako's repositories, worktrees and sandboxes are
// local folders, so none of them has such a path.
function isNetworkOrDevicePath(p, isWin = IS_WIN) {
  if (typeof p !== 'string') return false;
  if (/^[\\/]{2}/.test(p)) return true;
  return isWin && /^[\\/]\?\?[\\/]/.test(p);
}

// Pure pre-filter for a renderer-supplied launcher directory string. Returns { ok:true, dir } with the
// string UNCHANGED (canonicalization + set-membership is launcher-authz.js's job, against real fs), or
// { ok:false, reason } — a bounded reason CONSTANT, never the offending value, so a refusal log line
// can never become an injection/spoofing sink. Order: type/empty -> blank -> length -> control chars
// -> forbidden metacharacters -> absolute -> not a network or device path -> (Windows only) a
// drive-letter path -> no `..` traversal segment.
function normalizeLauncherDir(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, reason: 'not-a-string' };
  if (raw.trim().length === 0) return { ok: false, reason: 'blank' };
  if (raw.length > MAX_DIR_LEN) return { ok: false, reason: 'too-long' };
  if (CONTROL_CHAR_RE.test(raw)) return { ok: false, reason: 'control-char' };
  for (const ch of FORBIDDEN_DIR_CHARS) {
    if (raw.indexOf(ch) !== -1) return { ok: false, reason: 'forbidden-char' };
  }
  // Absolute-path requirement. path.isAbsolute rejects any relative path; on Windows it also accepts a
  // UNC or device path and a root-relative "\foo", which the two checks below refuse.
  if (!path.isAbsolute(raw)) return { ok: false, reason: 'not-absolute' };
  // Issue #394: a network or device path is refused here, before the authorizer resolves it, so this
  // string never reaches the file system. A local-looking path whose real path is a network path (a
  // mapped network drive, or a link to a share) is refused by the same check on the canonical path,
  // after realpath has resolved it.
  if (isNetworkOrDevicePath(raw)) return { ok: false, reason: 'network-path' };
  // On Windows only a drive-letter path ("C:\...") names a local folder; "\foo" depends on the
  // current drive.
  if (IS_WIN && !/^[A-Za-z]:[\\/]/.test(raw)) return { ok: false, reason: 'not-absolute' };
  // A launcher directory must never contain a `..` traversal segment. Canonicalization would resolve
  // it later, but refuse it early and visibly rather than silently normalize an attacker's path.
  const segs = raw.split(/[\\/]+/);
  if (segs.some((s) => s === '..')) return { ok: false, reason: 'traversal' };
  return { ok: true, dir: raw };
}

// Extra check for the Open Terminal launcher, run on the already-authorized canonical directory.
// Returns { ok:true, dir } or { ok:false, reason }, where the reason names the refused character by
// its code point (taken from the fixed list above, never from the path), so Blue knows what to rename.
function checkTerminalDir(dir) {
  if (typeof dir !== 'string' || dir.length === 0) return { ok: false, reason: 'not-a-string' };
  for (const ch of TERMINAL_FORBIDDEN_DIR_CHARS) {
    if (dir.indexOf(ch) !== -1) {
      const cp = ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
      return { ok: false, reason: `terminal-forbidden-char U+${cp}` };
    }
  }
  return { ok: true, dir };
}

// argv builders. The directory is ALWAYS a discrete argv element — never concatenated into, nor quoted
// for, a shell string — and every caller spawns with shell:false, so the path reaches the child as a
// literal argument. `Code.exe <dir>` opens that folder as a VS Code workspace; `wt -w 0 nt -d <dir>`
// opens a new tab in window 0 at that directory.
function openVscodeSpec(exe, dir) { return { cmd: exe, args: [dir] }; }
function openTerminalSpec(exe, dir) { return { cmd: exe, args: ['-w', '0', 'nt', '-d', dir] }; }

module.exports = {
  IS_WIN,
  FORBIDDEN_DIR_CHARS,
  isNetworkOrDevicePath,
  TERMINAL_FORBIDDEN_DIR_CHARS,
  normalizeLauncherDir,
  checkTerminalDir,
  openVscodeSpec,
  openTerminalSpec,
};
