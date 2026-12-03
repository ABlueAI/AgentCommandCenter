'use strict';
// S73: where Mako puts the worktree of a NEW agent, and the short id that names its folder and branch.
//
//   Windows:     %LOCALAPPDATA%\<appDirName>\worktrees\<repo-key>\<id>
//                (appDirName is "Mako", or "Mako-dev" for the S07 dev copy, so the two copies never
//                share a folder, the same way they keep separate userData folders)
//   other OSes:  <Electron userData>/agent-worktrees-non-windows/<repo-key>/<id>  (tests and dev only)
//
// <repo-key> is the repo folder's name plus a short hash of its full path, so two repos with the same
// folder name never share a folder. <id> is 8 lowercase base32 characters, the first a letter.
//
// The root is REFUSED, never quietly moved, when it is (or is inside, or contains) the temp folder or
// the projects root: temp is emptied by Windows clean-up, and the projects root is the workspace whose
// folders the repo rail lists. A missing or relative LOCALAPPDATA on Windows is refused too.
//
// Pure: no Electron, no filesystem. Paths go through the injected `path` flavour (path.win32 in the
// tests), randomness and hashing are injectable, so every rule here is unit-tested in plain node.

const nodePath = require('path');
const nodeCrypto = require('crypto');

const ID_LENGTH = 8;
const ID_RE = /^[a-z][a-z2-7]{7}$/;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const NON_WINDOWS_DIR = 'agent-worktrees-non-windows';
const REPO_NAME_MAX = 16; // short, to leave room under Windows' 260-character path limit; the hash keeps it unique
const REPO_HASH_LEN = 8;

const REASON = Object.freeze({
  LOCALAPPDATA_MISSING: 'worktree-root-localappdata-missing',
  LOCALAPPDATA_RELATIVE: 'worktree-root-localappdata-not-absolute',
  USERDATA_MISSING: 'worktree-root-userdata-missing',
  IN_TEMP: 'worktree-root-in-temp-folder',
  IN_PROJECTS: 'worktree-root-overlaps-projects-root',
  BAD_APP_DIR: 'worktree-root-bad-app-folder-name',
  BAD_REPO: 'worktree-root-bad-repo-path',
  BAD_ID: 'worktree-root-bad-id',
});

// A user-facing sentence for each refusal (shown in the Logs tab and the create dialog's alert).
const REASON_TEXT = Object.freeze({
  [REASON.LOCALAPPDATA_MISSING]: 'LOCALAPPDATA is not set, so Mako has no folder for agent worktrees.',
  [REASON.LOCALAPPDATA_RELATIVE]: 'LOCALAPPDATA is not an absolute path, so Mako will not put agent worktrees there.',
  [REASON.USERDATA_MISSING]: 'Mako could not find its settings folder for agent worktrees.',
  [REASON.IN_TEMP]: 'The agent worktree folder would be inside the temp folder (or contain it), which Windows clean-up may empty.',
  [REASON.IN_PROJECTS]: 'The agent worktree folder would overlap the projects folder, so worktrees would show up as repositories.',
  [REASON.BAD_APP_DIR]: 'Internal error: bad Mako folder name for agent worktrees.',
  [REASON.BAD_REPO]: 'The repository path is not an absolute folder path.',
  [REASON.BAD_ID]: 'Internal error: the generated agent id is malformed.',
});

/**
 * A new agent id: 8 chars of lowercase base32, the first a letter. No modulo bias: each later char is
 * `byte & 31` over the 32-char alphabet (exact), and the first char is drawn from the 26 letters by
 * rejection sampling on `byte & 31` (0..25 is kept as a letter; 26..31 is drawn again). `randomBytes(n)` is injectable for tests.
 */
function makeAgentId(randomBytes) {
  const rb = typeof randomBytes === 'function' ? randomBytes : nodeCrypto.randomBytes;
  const draw = (n) => {
    const bytes = rb(n);
    if (!bytes || bytes.length < n) throw new Error('agent-storage: randomBytes returned too few bytes');
    return bytes;
  };
  let first = null;
  for (let tries = 0; first === null; tries += 1) {
    if (tries >= 64) throw new Error('agent-storage: randomBytes kept returning out-of-range bytes');
    const v = draw(1)[0] & 31;
    if (v < LETTERS.length) first = LETTERS[v];
  }
  const rest = draw(ID_LENGTH - 1);
  let id = first;
  for (let i = 0; i < ID_LENGTH - 1; i += 1) id += BASE32[rest[i] & 31];
  return id;
}

function isAgentId(v) { return typeof v === 'string' && ID_RE.test(v); }

function isWinFlavour(p) { return p === nodePath.win32 || p.sep === '\\'; }

// Case-fold on Windows, then compare segment-wise: is `child` equal to or inside `parent`?
function isSameOrInside(child, parent, p) {
  const win = isWinFlavour(p);
  const fold = (x) => { const r = p.resolve(x); return win ? r.toLowerCase() : r; };
  const c = fold(child);
  const par = fold(parent);
  if (c === par) return true;
  const rel = p.relative(par, c);
  return !!rel && !rel.startsWith('..') && !p.isAbsolute(rel);
}

/** "<folder name, safe chars, max 16>-<8 hex of sha256(full path, case-folded on Windows)>". */
function repoKey(repoPath, deps) {
  const d = deps || {};
  const p = d.path || nodePath;
  if (typeof repoPath !== 'string' || !repoPath || !p.isAbsolute(repoPath)) return null;
  const resolved = p.resolve(repoPath);
  const folded = isWinFlavour(p) ? resolved.toLowerCase() : resolved;
  const hash = (d.hash || ((s) => nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex')))(folded);
  const base = p.basename(resolved).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, REPO_NAME_MAX) || 'repo';
  return `${base}-${String(hash).slice(0, REPO_HASH_LEN)}`;
}

/**
 * resolveWorktreeRoot({ platform, env, userDataDir, tmpDir, projectsRoot, appDirName, path })
 *   -> { ok: true, root } | { ok: false, reason }
 */
function resolveWorktreeRoot(opts) {
  const o = opts || {};
  const p = o.path || nodePath;
  const appDirName = o.appDirName;
  if (typeof appDirName !== 'string' || !/^[A-Za-z0-9-]{1,32}$/.test(appDirName)) return { ok: false, reason: REASON.BAD_APP_DIR };
  let root;
  if (o.platform === 'win32') {
    const lad = o.env && o.env.LOCALAPPDATA;
    if (typeof lad !== 'string' || lad.length === 0) return { ok: false, reason: REASON.LOCALAPPDATA_MISSING };
    // Absolute means a drive-letter path (C:\...) or a UNC path; "\foo" (current drive) is not enough.
    if (!p.isAbsolute(lad) || !/^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(lad)) return { ok: false, reason: REASON.LOCALAPPDATA_RELATIVE };
    root = p.join(lad, appDirName, 'worktrees');
  } else {
    if (typeof o.userDataDir !== 'string' || !o.userDataDir || !p.isAbsolute(o.userDataDir)) return { ok: false, reason: REASON.USERDATA_MISSING };
    root = p.join(o.userDataDir, NON_WINDOWS_DIR);
  }
  for (const tmp of [o.tmpDir].concat(o.extraTempDirs || [])) {
    if (typeof tmp === 'string' && tmp && p.isAbsolute(tmp) && (isSameOrInside(root, tmp, p) || isSameOrInside(tmp, root, p))) {
      return { ok: false, reason: REASON.IN_TEMP };
    }
  }
  const pr = o.projectsRoot;
  if (typeof pr === 'string' && pr && p.isAbsolute(pr) && (isSameOrInside(root, pr, p) || isSameOrInside(pr, root, p))) {
    return { ok: false, reason: REASON.IN_PROJECTS };
  }
  return { ok: true, root };
}

/** The worktree folder for agent `id` of `repoPath` under `root`. */
function worktreePathFor(root, repoPath, id, deps) {
  const d = deps || {};
  const p = d.path || nodePath;
  if (!isAgentId(id)) return { ok: false, reason: REASON.BAD_ID };
  const key = repoKey(repoPath, d);
  if (!key) return { ok: false, reason: REASON.BAD_REPO };
  return { ok: true, repoKey: key, dir: p.join(root, key, id), branch: `agent/${id}` };
}

/**
 * folderKey(p, { realpath?, path? }) -> the key two names of one folder share.
 * With `realpath` (main passes fs.realpathSync.native), the folder's real path: on Windows that
 * expands 8.3 short names (C:\PROGRA~1 -> C:\Program Files), which `git worktree list`
 * never prints, and resolves links. A folder that doesn't exist (or can't be read) falls back to the
 * resolved path. Without `realpath`, the resolved path only (no file-system call): for paths already
 * stored in real form, such as agent records. Case-folded on Windows.
 */
function folderKey(p, d = {}) {
  const pathMod = d.path || nodePath;
  if (typeof p !== 'string' || !p) return '';
  let r;
  if (typeof d.realpath === 'function') {
    try { r = pathMod.resolve(d.realpath(p)); } catch { r = pathMod.resolve(p); }
  } else {
    r = pathMod.resolve(p);
  }
  return isWinFlavour(pathMod) ? r.toLowerCase() : r;
}

module.exports = {
  ID_LENGTH, ID_RE, NON_WINDOWS_DIR, REASON, REASON_TEXT,
  makeAgentId, isAgentId, repoKey, resolveWorktreeRoot, worktreePathFor, isSameOrInside, folderKey,
};
