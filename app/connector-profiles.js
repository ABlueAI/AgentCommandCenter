'use strict';

// Which connected apps a project may use (S99; docs/CONNECTED-APPS.md, section 1).
//
// Ported from gsong/ccmcp src/selection-cache.ts (MIT), pinned at
// d95db761fc769f2a7efa97babd2a041a6bab465f; licence in LICENSES/MIT-ccmcp.txt and
// THIRD-PARTY-NOTICES.md. What changed from upstream, and why:
// - getProjectDir takes the project path instead of using the process's folder, runs git with
//   git through Mako's helper-programs boundary with -C on that folder (no PATH, no shell, no cwd), and returns the real path, so a project's worktrees
//   share one choice and two folders with the same name don't. Its fallback is the project's own
//   real path, not process.cwd(), and only when git says the folder is not in a repository. Any
//   other git failure (git missing, a timeout, a safe.directory refusal, a failed worktree list)
//   throws instead of quietly keying the project somewhere else, where a choice to turn apps off
//   could miss the real profile.
// - The store is a folder the caller passes (Mako's user data), never a cache folder this module
//   picks, and never a folder inside the project's repository. That replaces getCacheDir.
// - The key is the project only (ccmcp's config folder is gone) and is the full sha256.
// - A damaged, missing or unknown file means no apps, with a notice for the caller to show,
//   instead of a silent empty set. The profile also holds the Drive folder id Blue chooses.
// - Writes go through a temporary file and a rename, so a crash never leaves half a file.

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const helperPrograms = require('./helper-programs');

const PROFILE_FILE_PREFIX = 'profile-';
const PROFILE_FILE_EXTENSION = '.json';
const PROFILE_VERSION = 1;
const APP_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const DRIVE_FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;
const MAX_APPS = 50;
const MAX_FILE_BYTES = 64 * 1024;

const NOTICES = Object.freeze({
  none: 'No connected apps are chosen for this project yet.',
  damaged: "This project's connected-apps choice was damaged, so no apps are on. Choose them again.",
  'unknown-version':
    "This project's connected-apps choice was saved by a different Mako version, so no apps are on. Choose them again.",
  'other-project':
    "This project's connected-apps file belongs to a different folder, so no apps are on. Choose them again.",
  unreadable: "Mako couldn't read this project's connected-apps choice, so no apps are on.",
});

function realPathOf(target) {
  return fs.realpathSync.native(path.resolve(target));
}

// git starts through Mako's shared process boundary (app/helper-programs.js): its path comes from
// fixed install folders, never PATH or the project folder, with no shell. It runs with -C and no
// cwd of its own, as app/branch-status.js does. A git that can't be found throws, which
// getProjectDir reports as a git failure.
function defaultExecutor(dir) {
  return (command, args) =>
    helperPrograms.execFileSync(helperPrograms.path(command), ['-C', dir, ...args], {
      // English messages, so "not a git repository" is recognised whatever git's language is.
      env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 10000,
    });
}

/**
 * The project's key folder: the real path of the repository's main working tree, so every
 * worktree of one repository shares a choice. A folder outside git is keyed by its own real path.
 * `executor(command, args)` is for tests; by default git runs in `projectPath`.
 */
function getProjectDir(projectPath, executor) {
  if (typeof projectPath !== 'string' || !projectPath || !path.isAbsolute(projectPath)) {
    throw new TypeError('The project path must be an absolute path.');
  }
  const fallback = realPathOf(projectPath);
  const run = executor || defaultExecutor(fallback);
  let currentRoot;
  try {
    currentRoot = String(run('git', ['rev-parse', '--show-toplevel'])).trim();
  } catch (error) {
    if (isNotARepository(error)) return fallback;
    throw new GitError(`Mako couldn't ask git which repository this project is in (${describe(error)}).`);
  }
  if (!currentRoot) throw new GitError('Git named no repository folder for this project.');
  let chosen = currentRoot;
  // The first entry of the porcelain worktree list is always the main worktree.
  let worktreeList;
  try {
    worktreeList = String(run('git', ['worktree', 'list', '--porcelain']));
  } catch (error) {
    throw new GitError(`Mako couldn't list this repository's worktrees (${describe(error)}).`);
  }
  const firstWorktreeLine = worktreeList.split(/\r?\n/).find((line) => line.startsWith('worktree '));
  if (firstWorktreeLine) chosen = firstWorktreeLine.substring(9).trim();
  if (!path.isAbsolute(chosen)) throw new GitError('Git named a repository folder that is not an absolute path.');
  try {
    return realPathOf(chosen);
  } catch {
    // A path git reports that doesn't exist here (as in tests with a fake executor).
    return path.resolve(chosen);
  }
}

class GitError extends Error {}

// Git's own answer for a folder outside any repository: exit 128 and "not a git repository".
function isNotARepository(error) {
  const stderr = error && error.stderr ? String(error.stderr) : '';
  return Boolean(error) && error.status === 128 && /not a git repository/i.test(stderr);
}

function describe(error) {
  if (!error) return 'unknown error';
  if (error.code) return String(error.code);
  if (typeof error.status === 'number') return `exit ${error.status}`;
  return String(error.message || error).split('\n')[0].slice(0, 120);
}

function keyOf(projectDir) {
  const normal = process.platform === 'win32' ? projectDir.toLowerCase() : projectDir;
  return crypto.createHash('sha256').update(normal, 'utf8').digest('hex');
}

function checkStoreDir(storeDir) {
  if (typeof storeDir !== 'string' || !storeDir || !path.isAbsolute(storeDir)) {
    throw new TypeError('The connected-apps store must be an absolute folder path.');
  }
  return path.resolve(storeDir);
}

function profileFilePath(storeDir, projectDir) {
  return path.join(storeDir, `${PROFILE_FILE_PREFIX}${keyOf(projectDir)}${PROFILE_FILE_EXTENSION}`);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function emptyProfile(state) {
  return { apps: [], driveFolderId: null, state, notice: NOTICES[state] };
}

function validApps(apps) {
  if (!Array.isArray(apps) || apps.length > MAX_APPS) return false;
  const seen = new Set();
  for (const id of apps) {
    if (typeof id !== 'string' || !APP_ID_PATTERN.test(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function validFolderId(value) {
  return value === null || (typeof value === 'string' && DRIVE_FOLDER_ID_PATTERN.test(value));
}

/** Reads a project's choice. Never throws for a bad file: anything but 'ok' means no apps. */
async function loadProfile({ storeDir, projectPath, executor } = {}) {
  const store = checkStoreDir(storeDir);
  let projectDir;
  try {
    projectDir = getProjectDir(projectPath, executor);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return { ...emptyProfile('unreadable'), notice: `${NOTICES.unreadable} ${error.message}` };
  }
  const filePath = profileFilePath(store, projectDir);
  let content;
  try {
    const stat = await fsp.lstat(filePath);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return emptyProfile('damaged');
    content = await fsp.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptyProfile('none');
    return { ...emptyProfile('unreadable'), notice: `${NOTICES.unreadable} (${describe(error)})` };
  }
  let cache;
  try {
    cache = JSON.parse(content);
  } catch {
    return emptyProfile('damaged');
  }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return emptyProfile('damaged');
  if (cache.version !== PROFILE_VERSION) return emptyProfile('unknown-version');
  if (typeof cache.projectDir !== 'string' || !samePath(cache.projectDir, projectDir)) {
    return emptyProfile('other-project');
  }
  if (!validApps(cache.apps) || !validFolderId(cache.driveFolderId ?? null)) {
    return emptyProfile('damaged');
  }
  return { apps: [...cache.apps], driveFolderId: cache.driveFolderId ?? null, state: 'ok', notice: null };
}

/** Saves a project's choice. Bad input throws; no apps and no folder deletes the file. */
async function saveProfile({ storeDir, projectPath, apps, driveFolderId = null, executor } = {}) {
  const store = checkStoreDir(storeDir);
  if (!validApps(apps)) {
    throw new TypeError('Apps must be a list of distinct app ids (lower-case letters, digits and dashes).');
  }
  if (!validFolderId(driveFolderId)) throw new TypeError('The Drive folder id is not valid.');
  const projectDir = getProjectDir(projectPath, executor);
  let realStore = store;
  try {
    realStore = realPathOf(store);
  } catch {
    // Not created yet: the resolved path is checked instead.
  }
  if (isInside(realStore, projectDir) || isInside(realStore, realPathOf(projectPath))) {
    throw new Error("The connected-apps store can't be inside the project's repository.");
  }
  const filePath = profileFilePath(store, projectDir);
  if (apps.length === 0 && driveFolderId === null) {
    await fsp.rm(filePath, { force: true });
    return;
  }
  await fsp.mkdir(store, { recursive: true });
  const cache = {
    version: PROFILE_VERSION,
    projectDir,
    lastModified: new Date().toISOString(),
    apps: [...apps],
    driveFolderId,
  };
  const temp = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(temp, JSON.stringify(cache, null, 2), { encoding: 'utf8', flag: 'wx' });
    await fsp.rename(temp, filePath);
  } catch (error) {
    // The write or rename error below is the one that matters; a leftover .tmp file is harmless
    // (clearProfiles and the loader ignore it), so a failed cleanup is not reported over it.
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Removes only this module's profile files from the store. A missing store is not an error. */
async function clearProfiles({ storeDir } = {}) {
  const store = checkStoreDir(storeDir);
  let files;
  try {
    files = await fsp.readdir(store);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  const ours = files.filter(
    (file) => file.startsWith(PROFILE_FILE_PREFIX) && file.endsWith(PROFILE_FILE_EXTENSION),
  );
  await Promise.all(ours.map((file) => fsp.rm(path.join(store, file), { force: true })));
}

module.exports = {
  GitError,
  APP_ID_PATTERN,
  DRIVE_FOLDER_ID_PATTERN,
  NOTICES,
  PROFILE_FILE_EXTENSION,
  PROFILE_FILE_PREFIX,
  PROFILE_VERSION,
  clearProfiles,
  getProjectDir,
  loadProfile,
  profileFilePath,
  saveProfile,
};
