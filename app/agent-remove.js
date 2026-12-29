'use strict';
// Issue #405: Remove for an agent Mako created in its own worktrees folder (S73, #402).
//
// The renderer sends only the agent's short id; every path here comes from main: the agent's
// record (agent-records.js), the worktrees root (agent-storage.js) and the repository's own
// `git worktree list`. Nothing is removed unless every check below passes, and each refusal says
// why in plain words:
//
//   1. the record exists, for this repository, and its folder is a real folder strictly inside
//      Mako's worktrees root, with no link or junction anywhere between the root and the folder;
//   2. the folder is registered in the repository's `git worktree list`, and its Git directory is
//      the repository's own (an agent can't repoint its `.git` file at a Git directory it wrote);
//   3. no submodule, and Git has not locked the worktree;
//   4. no uncommitted or untracked file, and no file Git ignores other than packages, caches and log
//      files (a .env, media/, out/, dist/, build/, logs/ or a nested worktree would be lost without a
//      word: Git names an ignored folder once and nobody looks inside it);
//   5. every commit on its HEAD is held by a merged PR: on the remote's default branch, or in the
//      history of a merged PR's head commit;
//   6. no Mako pane is open in the folder (main says so), no link sits at a path Git tracks (on
//      Windows), and on Windows no other program holds the folder: it is renamed and named back,
//      which Windows refuses while a program has it or a file in it open (tried again for about two
//      seconds, so a Git call Mako itself started a moment before has time to end).
//
// Then the link walk and the status check run once more (a file saved during the first walk over
// node_modules is caught), main notes the remove as in progress (in its own store, never in a file
// an agent can write), and every link or junction inside
// the folder that Git doesn't track is unlinked on its own, never followed (some agents'
// node_modules is a junction to the main copy), and Git's own
// `git worktree remove` runs without its force flag, so Git refuses too if the folder changed
// after the checks (each link's own target is read before its cut, and followed only to see whether
// it leads to a folder or a file, never when it names a network path). If Git fails, the links are put back when Git kept the folder's record, each
// with its own target and kind (folder or file) and read again after, and one that can't be put
// back exactly stays unlinked and is named as such (issue #818); what is really left is said: "Partly removed" with the folder's path when Git dropped its record
// or some of the files. The note is cleared at the end unless the folder was left part removed; a
// note found on a later click means a remove was interrupted (Mako closed, the PC restarted). The
// checks still run when Git still has the folder, and any refusal says the counts may include files
// that remove deleted; when Git's link to the folder is gone, the refusal says it is half deleted,
// with the steps to finish by hand. The branch is never deleted.
//
// Inside Electron, `fs` treats a .asar file as a folder and keeps it open after reading it, so a
// folder holding one (any `npm ci` of Electron has default_app.asar) could never be removed: Electron's
// `original-fs`, the plain Node file system, is used there instead.
//
// Every Git call runs with app/git-hardening.js's environment (issue #366): main's environment cut
// to what Git needs, hooks and the file-system monitor off, and every filter and diff command the
// worktree's config names emptied, so no program an agent named runs as Mako's main process. Dependencies are injected so every rule is tested in plain node (agent-remove.test.js).

const nodePath = require('path');
// Electron's patched fs opens .asar files as folders and holds them open (see above); original-fs
// is the plain one. Off Electron (plain node, the tests) there is only `fs`.
const nodeFs = (process.versions && process.versions.electron) ? require('original-fs') : require('fs');
const gitHardening = require('./git-hardening');

const MAX_UNMERGED_COMMITS = 1000;   // commits on HEAD not yet on the default branch that are read
const MAX_WALK_ENTRIES = 500000;     // entries the link walk reads before it refuses
const SHOWN = 3;                      // names a refusal lists before "and N more"
// Ignored folders Remove may delete: packages and tool caches, by the folder's own name. Git names an
// ignored folder once ("!! out/") and never lists what is inside it, so a folder that can hold a
// report, an export or an .env (logs, dist, build, out, coverage) is not here: it is refused by name
// like media/. A log file is disposable by its own name (*.log). Anything else Git ignores is refused.
const DISPOSABLE_IGNORED = new Set([
  'node_modules', '.cache', '.parcel-cache', '.next', '.turbo', '__pycache__', '.pytest_cache', '.nyc_output',
]);
// Added to a refusal when an earlier remove of the folder was interrupted.
const INTERRUPTED_NOTE = ' A remove of this folder was interrupted earlier (Mako closed or the PC restarted), so it may be half deleted and some of what is counted here may be files that remove deleted.';
const HELD_RETRY_MS = 2000;           // how long the "no program holds it" rename is tried again
const HELD_RETRY_STEP_MS = 250;
// Mako's agent list reads merged PRs at most every 5 minutes, and GitHub's own data can lag behind.
const MERGED_LIST_AGE_TEXT = 'Mako\'s list of merged PRs can be up to 20 minutes old: if its PR merged just now, try again later.';

// Added when a remove that stopped before it changed anything could not clear its in-progress note.
const NOTE_LEFT_TEXT = 'Mako could not clear its note that this remove was in progress, so the next Remove of this folder will say an earlier remove was interrupted; every check still runs.';

/**
 * Main's store of removes in progress: one JSON file in Mako's userData ({ version: 1, folders: [] }),
 * read and written whole and synchronously. A read or write failure throws, naming the file's full
 * path, so the remove that needed it refuses visibly (#817, items 7 and 8).
 */
function makeRemovesInProgressStore({ file, fsImpl = nodeFs, pid = process.pid } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('makeRemovesInProgressStore: file is required');
  const read = () => {
    let text;
    try { text = fsImpl.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw new Error(`${file} could not be read (${(e && e.code) || (e && e.message) || 'error'})`);
    }
    let data;
    try { data = JSON.parse(text); }
    catch (e) { throw new Error(`${file} is not valid JSON (${(e && e.message) || 'parse error'})`); }
    if (!data || data.version !== 1 || !Array.isArray(data.folders) || !data.folders.every((f) => typeof f === 'string')) {
      throw new Error(`${file} is not in the expected form`);
    }
    return data.folders;
  };
  const write = (folders) => {
    const tmp = `${file}.${pid}.tmp`;
    try {
      fsImpl.writeFileSync(tmp, JSON.stringify({ version: 1, folders }, null, 2));
      fsImpl.renameSync(tmp, file);
    } catch (e) {
      try { fsImpl.rmSync(tmp, { force: true }); } catch { /* best effort: the error below is what is said */ }
      throw new Error(`${file} could not be written (${(e && e.code) || (e && e.message) || 'error'})`);
    }
  };
  return {
    file,
    has: (key) => read().includes(key),
    mark: (key) => { const f = read(); if (!f.includes(key)) write([...f, key]); },
    clear: (key) => { const f = read(); if (f.includes(key)) write(f.filter((k) => k !== key)); },
  };
}

class Refusal extends Error {}
function refuse(message) { throw new Refusal(message); }
function listed(names) {
  return names.slice(0, SHOWN).join(', ') + (names.length > SHOWN ? `, and ${names.length - SHOWN} more` : '');
}

/**
 * True when Remove may delete this ignored path (relative, "/" separators, a folder ends in "/").
 * Decided by the entry itself: a folder is disposable when its own name is packages or a tool cache
 * (DISPOSABLE_IGNORED); a file when it is a log, or one Mako itself writes in an agent's folder (the
 * Review diff, a goal loop's state). An ignored out/ or dist/ folder is never disposable, because Git
 * names it once and what is inside it (an .env, a report) is never seen.
 */
function isDisposableIgnored(rel) {
  const text = String(rel);
  const isFolder = text.endsWith('/');
  const parts = text.replace(/\/+$/, '').split('/').filter(Boolean);
  if (!parts.length) return false;
  const name = parts[parts.length - 1];
  if (isFolder) return DISPOSABLE_IGNORED.has(name);
  if (name === 'node_modules') return true;   // a node_modules link is listed as a file
  if (/\.log$/i.test(name) || /^npm-debug\.log/i.test(name)) return true;
  if (parts.length === 1 && /^\.agent-review[^/]*\.diff$/.test(name)) return true;
  return parts.length === 2 && parts[0] === '.claude' && /^ralph-loop\.local\.md/.test(name);
}

/**
 * Windows only: refuses while another program holds the folder or a file in it. The folder is
 * renamed beside itself and named back at once; Windows refuses the rename while a program has the
 * folder (a terminal's working folder) or a file in it open without sharing. Off Windows a rename
 * never fails that way, so nothing is checked.
 */
async function checkNotHeld(dir, {
  fsImpl = nodeFs, platform = process.platform, retryMs = HELD_RETRY_MS, stepMs = HELD_RETRY_STEP_MS,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (platform !== 'win32') return;
  const aside = `${dir}.mako-remove-check`;
  let present = true;
  try { fsImpl.lstatSync(aside); } catch (e) { if (e && e.code === 'ENOENT') present = false; else refuse(`Not removed: ${aside} could not be read (${(e && e.code) || 'error'}).`); }
  if (present) refuse(`Not removed: ${aside} is in the way of Mako's check that no program holds the folder. Remove or rename it, then remove the agent again.`);
  // A held folder is tried again for about two seconds: a Git call Mako itself started a moment
  // before (the agent list's branch status) ends in well under that.
  const until = Date.now() + retryMs;
  for (;;) {
    let code = null;
    try { fsImpl.renameSync(dir, aside); }
    catch (e) { code = (e && e.code) || 'error'; }
    if (code === null) break;
    const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(code);
    if (busy && Date.now() < until) { await sleep(stepMs); continue; }
    if (busy) {
      refuse(`Not removed: another program has the folder or a file in it open (Windows said ${code}). Close any terminal, editor or program open in ${dir}, then remove it again.`);
    }
    refuse(`Not removed: Mako could not check that no program holds ${dir} (${code}).`);
  }
  try { fsImpl.renameSync(aside, dir); }
  catch (e) {
    refuse(`Not removed: Mako renamed the folder to ${aside} to check that no program holds it, and could not name it back (${(e && e.code) || 'error'}). Rename it back to ${dir} by hand.`);
  }
}

/** Git's locked worktrees, as real-path keys (`git worktree list --porcelain -z`). */
function lockedWorktrees(text, key) {
  const out = new Set();
  for (const block of String(text || '').split('\0\0')) {
    const fields = block.split('\0').filter(Boolean);
    if (!fields.length || !fields[0].startsWith('worktree ')) continue;
    if (fields.some((f) => f === 'locked' || f.startsWith('locked '))) out.add(key(fields[0].slice(9)));
  }
  return out;
}

/** True when `child` is strictly inside `root` (both absolute and already real paths). */
function isStrictlyInside(root, child, pathImpl = nodePath) {
  const rel = pathImpl.relative(root, child);
  return rel !== '' && !rel.startsWith('..') && !pathImpl.isAbsolute(rel);
}

/** Refuses unless every folder from just below `root` down to `dir` is a real folder, not a link. */
function checkNoLinkBetween(root, dir, { fsImpl = nodeFs, pathImpl = nodePath } = {}) {
  const parts = pathImpl.relative(root, dir).split(pathImpl.sep).filter(Boolean);
  let at = root;
  for (const part of parts) {
    at = pathImpl.join(at, part);
    let st;
    try { st = fsImpl.lstatSync(at); } catch (e) { refuse(`Not removed: the folder ${at} could not be read (${(e && e.code) || 'error'}).`); }
    if (st.isSymbolicLink()) refuse(`Not removed: ${at} is a link or junction, so Mako will not follow it.`);
    if (!st.isDirectory()) refuse(`Not removed: ${at} is not a folder.`);
  }
}

/**
 * Every link or junction inside `dir` (relative paths, with "/" separators), found without ever
 * following one. A folder is entered only when lstat says it is a real folder.
 */
async function findLinks(dir, { fsImpl = nodeFs, pathImpl = nodePath, maxEntries = MAX_WALK_ENTRIES } = {}) {
  // fs.promises, so a large worktree (a real node_modules) doesn't freeze Mako's window while it is read.
  const fsp = fsImpl.promises;
  const links = [];
  const stack = [''];
  let seen = 0;
  while (stack.length) {
    const rel = stack.pop();
    const abs = rel ? pathImpl.join(dir, rel) : dir;
    let entries;
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); }
    catch (e) { refuse(`Not removed: the folder ${abs} could not be read (${(e && e.code) || 'error'}).`); }
    for (const ent of entries) {
      seen += 1;
      if (seen > maxEntries) refuse(`Not removed: the worktree has more than ${maxEntries} files and folders, more than Mako checks for links.`);
      const childRel = rel ? `${rel}/${ent.name}` : ent.name;
      const childAbs = pathImpl.join(dir, ...childRel.split('/'));
      // lstat as well as the directory entry's own type: either one saying "link" is enough.
      let st;
      try { st = await fsp.lstat(childAbs); }
      catch (e) { refuse(`Not removed: ${childAbs} could not be read (${(e && e.code) || 'error'}).`); }
      if (ent.isSymbolicLink() || st.isSymbolicLink()) links.push(childRel);
      else if (st.isDirectory()) stack.push(childRel);
    }
  }
  return links;
}

/** Whether a link target names a network or device path (\\host\share, //host, \\?\UNC\...). */
function isNetworkTarget(t) { return /^[\\/]{2}/.test(String(t)); }

/**
 * What a link or junction points at, read before it is cut, so it can be put back exactly:
 * 'dir', 'file', or null when the target can't be read (dangling, or an error such as EACCES).
 * Issue #818.
 *
 * The target is never followed by the operating system: the path is walked one folder at a time
 * with lstat, and every link on the way (the link itself, a link it leads to, or a linked folder in
 * the middle of its target) is read with readlink and checked before Mako goes on. A link that
 * leads, directly or through another link, to a network or device path, or to another drive than
 * the link's own, is never followed, so Mako never connects to a host to read a kind: its kind stays
 * unknown. So does a chain of more than `maxHops` links.
 */
function linkKind(abs, { fsImpl = nodeFs, pathImpl = nodePath, maxHops = 40 } = {}) {
  const win = pathImpl.sep === '\\';
  const rootOf = (p) => pathImpl.parse(p).root;
  const sameRoot = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
  const partsOf = (p) => p.slice(rootOf(p).length).split(/[\\/]+/).filter(Boolean);
  const start = pathImpl.resolve(String(abs));
  const root = rootOf(start);
  if (isNetworkTarget(root)) return null;
  let rest = partsOf(start);
  let at = root;
  let hops = 0;
  try {
    while (rest.length) {
      const next = pathImpl.join(at, rest.shift());
      const st = fsImpl.lstatSync(next);
      if (st.isSymbolicLink()) {
        hops += 1;
        if (hops > maxHops) return null;
        const t = String(fsImpl.readlinkSync(next));
        if (isNetworkTarget(t)) return null;
        const to = pathImpl.resolve(at, t);   // a relative target is read from the link's own folder
        if (isNetworkTarget(to) || !sameRoot(rootOf(to), root)) return null;
        rest = partsOf(to).concat(rest);
        at = root;
        continue;
      }
      if (!rest.length) return st.isDirectory() ? 'dir' : 'file';
      if (!st.isDirectory()) return null;
      at = next;
    }
  } catch { return null; }
  return null;   // the walk ended on the drive root itself, which no link Mako cuts leads to
}

/**
 * Unlink one link or junction itself; the folder it points to is never touched. Returns what it
 * pointed at, so it can be put back if Git's remove fails.
 */
function unlinkOnly(abs, { fsImpl = nodeFs, platform = process.platform } = {}) {
  const st = fsImpl.lstatSync(abs);
  if (!st.isSymbolicLink()) refuse(`Not removed: ${abs} stopped being a link during removal, so Mako stopped.`);
  let target = null;
  try { target = fsImpl.readlinkSync(abs); } catch { target = null; }   // only needed to put it back
  try { fsImpl.unlinkSync(abs); }
  catch (e) {
    // On Windows a junction or a folder symlink is removed with rmdir, which removes the link only.
    if (platform === 'win32' && e && (e.code === 'EPERM' || e.code === 'EISDIR')) fsImpl.rmdirSync(abs);
    else throw e;
  }
  return target;
}

/**
 * The link type to put a link back with (issue #818). Off Windows the type is ignored, so any link
 * comes back as it was, a dangling one included. On Windows: a link to a file comes back as a file
 * link; a link to a folder as a junction only when its target is a full path (a junction always
 * stores a full path, so a relative target would come back as another one), else as a folder link;
 * null when the kind was never read, so Mako won't guess.
 */
function restoreType(target, kind, { pathImpl = nodePath, platform = process.platform } = {}) {
  if (platform !== 'win32') return kind === 'file' ? 'file' : 'dir';
  if (kind === 'file') return 'file';
  if (kind !== 'dir') return null;
  return platform === 'win32' && pathImpl.isAbsolute(target) ? 'junction' : 'dir';
}

/** Whether a put-back link points where the original did (Windows paths compared as Windows does). */
function sameTarget(now, target, { pathImpl = nodePath, platform = process.platform } = {}) {
  if (now === target) return true;
  if (platform !== 'win32') return false;
  const abs = pathImpl.isAbsolute(now);
  if (abs !== pathImpl.isAbsolute(target)) return false;
  // Windows writes a relative target with "\\" and a junction's with a trailing one, any case.
  const norm = (p) => (abs ? pathImpl.resolve(p) : p.replace(/\//g, '\\')).replace(/[\\/]+$/, '').toLowerCase();
  return norm(now) === norm(target);
}

/**
 * Put back links unlinked before a Git remove that failed; returns the ones that could not be put
 * back exactly, each still unlinked. Each one put back is read again: it must be a link, point at
 * the same target and lead to the same kind of thing (folder or file) as before; one that doesn't
 * is unlinked again (never followed) and counted as not put back. One that can't be unlinked again
 * goes into `stuck` (with why) instead, so the refusal never calls a wrong link unlinked or the old one.
 */
function restoreLinks(worktree, unlinked, { fsImpl = nodeFs, pathImpl = nodePath, platform = process.platform, stuck, why } = {}) {
  // Required: without it a wrong link left in place could not be reported at all.
  if (!Array.isArray(stuck)) throw new TypeError('restoreLinks needs a stuck list');
  const failed = [];
  // Issue #921: each link not put back keeps why, in plain words, when the caller asks for it.
  const fail = (rel, e) => {
    failed.push(rel);
    if (why && typeof why === 'object') why[rel] = notBackReason(e);
  };
  // One that doesn't match is unlinked again, or named in `stuck` when that isn't possible.
  const undo = (rel, abs, e, made) => {
    if (made) {
      let stillLink = false;
      try { stillLink = fsImpl.lstatSync(abs).isSymbolicLink(); }
      catch (e3) {
        if (e3 && e3.code === 'ENOENT') { fail(rel, e); return; }
        // Issue #921: any other error reading it again is named with its code, never as "not a link".
        stuck.push({ rel, why: `${(e && e.message) || 'mismatch'}; reading it again failed: ${(e3 && (e3.code || e3.message)) || 'error'}, so Mako left it alone` });
        return;
      }
      if (!stillLink) {
        stuck.push({ rel, why: `${(e && e.message) || 'mismatch'}; what is there now is not a link Mako can unlink, so Mako left it alone` });
        return;
      }
      try { unlinkOnly(abs, { fsImpl, platform }); }
      catch (e2) {
        stuck.push({ rel, why: `${(e && e.message) || 'mismatch'}; unlinking it again failed: ${(e2 && (e2.code || e2.message)) || 'error'}` });
        return;
      }
    }
    fail(rel, e);
  };
  // First every link is made again, then each one's kind is read: a link that leads through
  // another one (app/node_modules -> ../node_modules, itself a link) resolves only once both are back.
  const back = [];
  for (const { rel, target, kind } of unlinked) {
    const abs = pathImpl.join(worktree, ...rel.split('/'));
    let made = false;
    try {
      if (typeof target !== 'string' || !target) throw new Error('target unknown');
      const type = restoreType(target, kind, { pathImpl, platform });
      if (!type) throw new Error('kind unknown');
      fsImpl.symlinkSync(target, abs, type);
      made = true;
      if (!fsImpl.lstatSync(abs).isSymbolicLink()) throw new Error('not a link');
      if (!sameTarget(fsImpl.readlinkSync(abs), target, { pathImpl, platform })) throw new Error('other target');
      back.push({ rel, abs, kind });
    } catch (e) { undo(rel, abs, e, made); }
  }
  for (const { rel, abs, kind } of back) {
    try { if (linkKind(abs, { fsImpl, pathImpl }) !== kind) throw new Error('other kind'); }
    catch (e) { undo(rel, abs, e, true); }
  }
  return failed;
}

/** Why a link was not put back, in plain words (issue #921). */
function notBackReason(e) {
  const m = e && e.message;
  if (m === 'target unknown') return 'Mako could not read where it led';
  if (m === 'kind unknown') return 'Mako could not tell whether it led to a folder or a file';
  if (m === 'other target') return 'it came back with another target';
  if (m === 'other kind') return 'it came back leading to another kind of thing';
  if (m === 'not a link') return 'it came back as something other than a link';
  return `making it again failed: ${(e && (e.code || m)) || 'error'}`;
}

/** A link's name, with why it was not put back when that is known (issue #921). */
function namedWithWhy(u) {
  return u.why ? `${u.rel} (${u.why})` : u.rel;
}

/** What a failed `git worktree remove` really left: { registered, exists, entries }. */
function whatIsLeft(worktree, want, { listWorktrees, repoDir, folderKey, realpath, fsImpl = nodeFs }) {
  let exists = false;
  let entries = null;
  try { fsImpl.lstatSync(worktree); exists = true; } catch { exists = false; }
  if (exists) { try { entries = fsImpl.readdirSync(worktree).length; } catch { entries = null; } }
  let registered = null;
  try {
    registered = (listWorktrees(repoDir) || []).some((w) => {
      try { return folderKey(realpath(w.path)) === want; } catch { return folderKey(w.path) === want; }
    });
  } catch { registered = null; }
  return { registered, exists, entries };
}

/**
 * Remove a recorded agent's worktree.
 * deps: { id, repoDir, records, root, git(args, cwd, env) -> Promise<stdout>, listWorktrees(repoDir) -> [{path}],
 *         mergedHeads: string[] | null, folderKey(p), realpath(p), paneInFolder(worktree) -> boolean,
 *         fsImpl, pathImpl, platform }
 * Returns { ok: true, worktree } or { ok: false, error, partly? } (never throws for a refusal).
 */
async function removeRecordedAgent(deps) {
  const progress = { unlinked: [] };
  try { return await run(deps, progress); }
  catch (e) {
    if (e instanceof PartlyRemoved) return { ok: false, partly: true, error: e.message };
    let text = e instanceof Refusal ? e.message : `Not removed: ${errorText(e)}`;
    // Links still unlinked are said, so "Not removed" never hides a change to the folder.
    if (progress.unlinked.length) {
      text += ` Mako had already unlinked these links in the folder (their targets untouched): ${listed(progress.unlinked.map(namedWithWhy))}.`;
    }
    if (progress.noteLeft) text += ` ${NOTE_LEFT_TEXT} (${progress.noteLeft})`;
    return { ok: false, error: text };
  }
}

class PartlyRemoved extends Error {}
function unlinkedText(progress) {
  return progress.unlinked.length ? ` Its links were unlinked, their targets untouched: ${listed(progress.unlinked.map((u) => u.rel))}.` : '';
}

// A failed Git call's own words (runHelper keeps its stderr on stderrExcerpt), else the error's first line.
function errorText(e) {
  const pick = (t) => String(t || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  const git = pick(e && e.stderrExcerpt);
  const line = git ? `Git said: ${git}` : pick((e && e.message) || e);
  return line.slice(0, 300);
}

// The steps to remove an agent's folder by hand. Its links go first, each on its own: a link such as
// app/node_modules can lead to the main checkout's packages, and deleting the folder through it
// would delete those. `cmd /c rmdir` removes a junction itself, never what it leads to.
// The folder and the prune come first and the links last, so a cut message keeps the steps.
function byHandSteps(worktree, links, pathImpl = nodePath) {
  const abs = (links || []).map((rel) => pathImpl.join(worktree, ...rel.split('/')));
  if (!abs.length) return `it has no link or junction: check it holds nothing you need, delete the folder ${worktree}, and run "git worktree prune" in the repository.`;
  return `check it holds nothing you need, then remove each link in it first, on its own, with cmd /c rmdir "<link>" (a link can lead to the main checkout's packages, which deleting through it would delete), then delete the folder ${worktree} and run "git worktree prune" in the repository. Its links: ${abs.slice(0, SHOWN).map((a) => `cmd /c rmdir "${a}"`).join(', ')}${abs.length > SHOWN ? `, and ${abs.length - SHOWN} more` : ''}.`;
}

async function linksOrNull(dir, opts) {
  try { return await findLinks(dir, opts); } catch { return null; }
}

/**
 * Status of the worktree: { dirty, kept, ignored } (kept: ignored paths Remove may not delete;
 * ignored: every ignored path Git names, in Git's order).
 */
async function readStatus(inTree) {
  const status = await inTree(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=all']);
  const entries = status.split('\0');
  let dirty = 0;
  const kept = [];
  const ignored = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const code = entry.slice(0, 2);
    const rel = entry.slice(3);
    if (code === '!!') { ignored.push(rel); if (!isDisposableIgnored(rel)) kept.push(rel); continue; }
    dirty += 1;
    if (code[0] === 'R' || code[0] === 'C') i += 1;   // a rename or copy is followed by its old path
  }
  return { dirty, kept, ignored };
}

/**
 * The ignored paths Git names, as one SHA-256 (hex) of the paths in Git's order joined by "\n".
 * scripts/remove-agent.ps1 works out the same digest right before it cuts a link, and refuses when it
 * differs: a file Git ignores saved after Mako's check (an .env, an export) is refused, not deleted.
 */
function ignoredDigest(paths) {
  return require('crypto').createHash('sha256').update((paths || []).join('\n'), 'utf8').digest('hex');
}

// The refusal for ignored files Remove would delete, shared by both remove paths.
function keptText(kept, worktree, note = '') {
  return `Not removed: the worktree has files Git ignores that Remove would delete: ${listed(kept)}. Move them or delete them yourself, then remove it again.${note} Worktree: ${worktree}`;
}

/**
 * The worktree's Git, hardened (app/git-hardening.js, issue #366), and the check that its Git
 * directory is the repository's own. Returns { git, inTree } for every later call.
 */
async function hardenedTreeGit(rawGit, worktree, repoDir, { env, folderKey, realpath }) {
  const listing = await rawGit(['-C', worktree, ...gitHardening.CONFIG_LIST_ARGS], repoDir, gitHardening.gitEnv(env));
  if (!gitHardening.commandScopeApplied(listing)) {
    refuse('Not removed: Git ignored its command-line config, so Mako can\'t run it safely in the agent\'s folder (Git 2.31 or later is needed).');
  }
  const hardenedEnv = gitHardening.worktreeGitEnv(env, listing);
  const git = (args, cwd) => rawGit(args, cwd, hardenedEnv);
  const inTree = (args) => git(['-c', 'core.fsmonitor=false', '-C', worktree, ...args], repoDir);
  const repoCommon = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repoDir);
  const treeCommon = await inTree(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!repoCommon || folderKey(realpath(treeCommon.trim())) !== folderKey(realpath(repoCommon.trim()))) {
    refuse(`Not removed: ${worktree} is not a worktree of this repository (its Git directory is elsewhere).`);
  }
  return { git, inTree };
}

// Locked: Git refuses its remove, so it is refused before any link is touched.
async function refuseIfLocked(git, worktree, repoDir, { folderKey, realpath }) {
  const worktreeList = await git(['worktree', 'list', '--porcelain', '-z'], repoDir);
  const want = folderKey(worktree);
  if (lockedWorktrees(worktreeList, (p) => { try { return folderKey(realpath(p)); } catch { return folderKey(p); } }).has(want)) {
    refuse(`Not removed: Git has locked this worktree. Unlock it with "git worktree unlock ${worktree}" in the repository if nothing still needs it, then remove it again.`);
  }
  return want;
}

// Local edits Git hides from status (skip-worktree "S", assume-unchanged: a lower-case tag):
// `git worktree remove` doesn't see them either, so they are refused by name.
async function refuseIfHidden(inTree, worktree, note = '') {
  const hidden = (await inTree(['ls-files', '-v', '-z'])).split('\0').filter((l) => l.length > 2 && (l[0] === 'S' || /[a-z]/.test(l[0]))).map((l) => l.slice(2));
  if (hidden.length) {
    refuse(`Not removed: Git is told to look away from these tracked files (skip-worktree or assume-unchanged), so their local edits would be lost without a word: ${listed(hidden)}. Run "git update-index --no-skip-worktree --no-assume-unchanged <file>" for each, commit what changed, then remove it again.${note} Worktree: ${worktree}`);
  }
}

function paneRefusal(worktree) {
  return `Not removed: a Mako pane is open in this agent's folder. Close its pane first, then remove it again. Worktree: ${worktree}`;
}

async function run({
  id, repoDir, records, root, git: rawGit, listWorktrees, mergedHeads, folderKey, realpath, paneInFolder,
  fsImpl = nodeFs, pathImpl = nodePath, platform = process.platform, env = process.env, onWorktree, heldOptions, inProgress,
}, progress = { unlinked: [] }) {
  if (typeof paneInFolder !== 'function') refuse('Not removed: Mako could not check whether a pane is open in the folder.');
  // 1. The record, for this repository, and a real folder strictly inside the worktrees root.
  const record = (records || []).find((r) => r && r.id === id);
  if (!record) refuse(`Not removed: agent ${id} is not in Mako's agent records, so Mako won't remove its folder.`);
  if (folderKey(record.repo) !== folderKey(repoDir)) refuse(`Not removed: agent ${id} was made for another repository.`);
  let realRoot;
  try { realRoot = realpath(root); } catch (e) { refuse(`Not removed: Mako's worktrees folder ${root} could not be read (${(e && e.code) || 'error'}).`); }
  // The recorded path itself, before any link is resolved (records store the real path new-agent
  // made): strictly inside the real root as written, and no folder from just below the root down to
  // it, the folder included, may be a link or junction. (folderKey resolves links, so comparing keys
  // can't see one.)
  const recorded = pathImpl.resolve(record.worktree);
  if (!isStrictlyInside(realRoot, recorded, pathImpl)) refuse(`Not removed: ${recorded} is not inside Mako's worktrees folder ${realRoot}.`);
  // A remove of this folder that never ended (Mako closed, the PC restarted), from main's own store:
  // nothing an agent writes can make Remove skip a check or call a folder half deleted.
  if (!inProgress || typeof inProgress.has !== 'function' || typeof inProgress.mark !== 'function' || typeof inProgress.clear !== 'function') {
    refuse('Not removed: Mako could not check whether an earlier remove of this folder was interrupted.');
  }
  const noteKey = folderKey(recorded);
  let interrupted;
  try { interrupted = inProgress.has(noteKey) === true; }
  catch (e) { refuse(`Not removed: Mako's record of removes in progress could not be read (${errorText(e)}). It lists removes that never finished; if it is damaged, move it aside and press Remove again.`); }
  let note = '';
  if (interrupted) {
    let present = true;
    try { fsImpl.lstatSync(recorded); } catch (e) { if (e && e.code === 'ENOENT') present = false; else refuse(`Not removed: the folder ${recorded} could not be read (${(e && e.code) || 'error'}).`); }
    let gitLink = false;
    if (present) { try { fsImpl.lstatSync(pathImpl.join(recorded, '.git')); gitLink = true; } catch { gitLink = false; } }
    let stillListed = null;
    try { stillListed = (listWorktrees(repoDir) || []).some((w) => folderKey(pathImpl.resolve(w.path)) === noteKey); } catch { stillListed = null; }
    if (!present && stillListed === false) {
      // Finished by hand: the folder is gone and Git no longer lists it, so the note goes.
      let clearError = null;
      try { inProgress.clear(noteKey); } catch (e) { clearError = e; }
      refuse(`Not removed: the folder ${recorded} no longer exists and Git no longer lists it, so there is nothing left to remove. (An earlier remove of it was interrupted; ${clearError
        ? `Mako could not clear its note of that (${errorText(clearError)}), so the next Remove of it says this again.`
        : 'Mako has cleared its note of that.'})`);
    }
    if (!present || !gitLink) {
      const links = present ? await linksOrNull(recorded, { fsImpl, pathImpl }) : [];
      const steps = links === null
        ? `check it holds nothing you need, then remove each link or junction in it first, on its own, with cmd /c rmdir "<link>" (app/node_modules can lead to the main checkout's packages), then delete the folder ${recorded} and run "git worktree prune" in the repository.`
        : byHandSteps(recorded, links, pathImpl);
      refuse(`Not removed: a remove was interrupted; this folder is half deleted: ${recorded}. Git's link to it is gone, so Mako can't check it again. Once it is finished by hand, press Remove once more to clear Mako's note. To finish by hand, ${steps}`);
    }
    // Git still has the folder: every check runs, and a refusal says what may have happened.
    note = INTERRUPTED_NOTE;
  }
  try { fsImpl.lstatSync(recorded); }
  catch (e) {
    if (e && e.code === 'ENOENT') refuse(`Not removed: the folder ${recorded} no longer exists. Run "git worktree prune" in the repository to clear it from Git's list.`);
  }
  checkNoLinkBetween(realRoot, recorded, { fsImpl, pathImpl });
  let worktree;
  try { worktree = realpath(record.worktree); }
  catch (e) {
    if (e && e.code === 'ENOENT') refuse(`Not removed: the folder ${record.worktree} no longer exists. Run "git worktree prune" in the repository to clear it from Git's list.`);
    refuse(`Not removed: the folder ${record.worktree} could not be read (${(e && e.code) || 'error'}).`);
  }
  if (pathImpl.relative(worktree, recorded) !== '') refuse(`Not removed: ${record.worktree} leads somewhere else through a link, so Mako will not follow it.`);
  if (!isStrictlyInside(realRoot, worktree, pathImpl)) refuse(`Not removed: ${worktree} is not inside Mako's worktrees folder ${realRoot}.`);
  checkNoLinkBetween(realRoot, worktree, { fsImpl, pathImpl });
  // Main leaves this folder out of its own Git reads (branch status) while it is being removed.
  if (typeof onWorktree === 'function') onWorktree(worktree);

  // 2. Registered with this repository's Git, and its Git directory is the repository's own.
  const registered = (listWorktrees(repoDir) || []).some((w) => {
    try { return folderKey(realpath(w.path)) === folderKey(worktree); } catch { return false; }
  });
  if (!registered) refuse(`Not removed: ${worktree} is not a worktree of this repository.`);
  // The worktree's config, read with the base hardening, so each program it names can be emptied.
  const { git, inTree } = await hardenedTreeGit(rawGit, worktree, repoDir, { env, folderKey, realpath });

  // 3. No submodule: Git would run in its folder under that folder's own config, outside the
  // hardening above, and its files would be lost with the folder. Refused before any status call.
  const stage = await inTree(['ls-files', '--stage', '-z']);
  const gitlinks = stage.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
  if (gitlinks.length) {
    const shown = gitlinks.slice(0, 3).join(', ') + (gitlinks.length > 3 ? `, and ${gitlinks.length - 3} more` : '');
    const links = await linksOrNull(worktree, { fsImpl, pathImpl });
    const steps = links === null ? `check it holds nothing you need, then remove each link or junction in it first, on its own, with cmd /c rmdir "<link>" (app/node_modules can lead to the main checkout's packages), then delete the folder ${worktree} and run "git worktree prune" in the repository.` : byHandSteps(worktree, links, pathImpl);
    refuse(`Not removed: the worktree has a submodule (${shown}), and Mako won't run Git inside it. To remove this agent's folder by hand, ${steps}`);
  }
  // Locked: Git refuses its remove, so it is refused here, before any link is touched.
  const want = await refuseIfLocked(git, worktree, repoDir, { folderKey, realpath });

  // 4. No uncommitted or untracked file (--ignore-submodules=all: never a Git run in a submodule),
  // nor a file Git ignores apart from packages, caches and log files. --ignored=matching names a
  // folder an ignore pattern matches once, without listing inside it (a real node_modules stays
  // quick), so an ignored folder is allowed only by its own name (DISPOSABLE_IGNORED).
  const { dirty, kept } = await readStatus(inTree);
  if (kept.length) refuse(keptText(kept, worktree, note));
  await refuseIfHidden(inTree, worktree, note);

  // 5. Every commit on HEAD held by a merged PR or the remote's default branch.
  let defaultRef;
  try { defaultRef = (await git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/HEAD'], repoDir)).trim(); }
  catch (e) {
    // `--quiet` exits 1 with no output when the ref is missing; any other failure keeps Git's words.
    if (e && e.code === 1 && !String(e.stderrExcerpt || '').trim()) defaultRef = '';
    else throw e;
  }
  if (!/^[0-9a-f]{40}$/.test(defaultRef)) {
    refuse('Not removed: Mako could not find the remote\'s default branch (origin/HEAD), so it can\'t check that every commit is merged. Run "git remote set-head origin --auto" in the repository, then remove it again.');
  }
  const unmergedText = await inTree(['rev-list', `--max-count=${MAX_UNMERGED_COMMITS + 1}`, 'HEAD', '--not', defaultRef]);
  const unmerged = unmergedText.split(/\r?\n/).filter((l) => /^[0-9a-f]{40}$/.test(l));
  if (unmerged.length > MAX_UNMERGED_COMMITS) refuse(`Not removed: the worktree has more than ${MAX_UNMERGED_COMMITS} commits that are not on the default branch.`);
  let unheld = unmerged.length;
  // PR data is needed only for commits that are not on the default branch.
  if (unheld > 0 && !Array.isArray(mergedHeads)) {
    refuse('Not removed: GitHub PR data is unavailable (see Logs), so Mako can\'t check that every commit is held by a merged PR.');
  }
  if (unheld > 0) {
    // A merged PR's head that is one of these commits holds it and every commit below it. (A merged
    // head elsewhere that holds some of them is not counted, so the count can only be too high.)
    const onHead = new Set(unmerged);
    const heads = mergedHeads.filter((sha) => onHead.has(sha));
    if (heads.length) {
      const left = await inTree(['rev-list', '--count', 'HEAD', '--not', defaultRef, ...heads]);
      unheld = Number.parseInt(left.trim(), 10);
      if (!Number.isInteger(unheld)) refuse('Not removed: Mako could not read the count of commits no merged PR holds.');
    }
  }
  if (dirty > 0 || unheld > 0) {
    const files = dirty === 1 ? '1 uncommitted or untracked file' : `${dirty} uncommitted or untracked files`;
    const commits = unheld === 1 ? '1 commit no merged PR holds' : `${unheld} commits no merged PR holds`;
    const age = unheld > 0 ? ` ${MERGED_LIST_AGE_TEXT}` : '';
    refuse(`Not removed: the worktree has ${files} and ${commits}. Commit it, push it and merge its PR, then remove it again.${age}${note} Worktree: ${worktree}`);
  }

  // 6. Not in use: no Mako pane open in the folder, no link at a tracked path (Windows), and no
  // other program holding the folder (Windows). All before any link is cut.
  if (paneInFolder(worktree)) refuse(paneRefusal(worktree));
  // The links, and which of them Git tracks (or reads through as a tracked folder: Git for Windows
  // sees a junction's files as tracked paths under it, as CI showed). Either way Git would be handed it.
  const walk = async () => {
    const found = await findLinks(worktree, { fsImpl, pathImpl });
    const tracked = found.length ? new Set((await inTree(['ls-files', '-z'])).split('\0').filter(Boolean)) : new Set();
    const trackedDirs = new Set();
    for (const t of tracked) { for (let i = t.indexOf('/'); i > 0; i = t.indexOf('/', i + 1)) trackedDirs.add(t.slice(0, i)); }
    const trackedLinks = found.filter((rel) => tracked.has(rel) || trackedDirs.has(rel));
    if (platform === 'win32' && trackedLinks.length) {
      refuse(`Not removed: a link or junction sits at a path Git tracks (${listed(trackedLinks)}), and Mako won't hand it to Git. To remove this agent's folder by hand, ${byHandSteps(worktree, found, pathImpl)}`);
    }
    return { links: found, tracked };
  };
  await walk();
  await checkNotHeld(worktree, Object.assign({ fsImpl, platform }, heldOptions || {}));
  // Once more, right before the first link is cut: the first walk over a real node_modules can take
  // a while, and a file saved meanwhile (an .env, an export) must be refused, not deleted.
  const { links, tracked } = await walk();
  const again = await readStatus(inTree);
  if (again.kept.length) refuse(keptText(again.kept, worktree, note));
  if (again.dirty > 0) {
    const files = again.dirty === 1 ? '1 uncommitted or untracked file' : `${again.dirty} uncommitted or untracked files`;
    refuse(`Not removed: the worktree has ${files}, saved while Mako checked it. Commit it, push it and merge its PR, then remove it again.${note} Worktree: ${worktree}`);
  }

  // 7. The note that a remove is in progress, then unlink every link Git doesn't track, without
  // following it; then Git's own remove, never forced. The note stays only when the folder is left
  // part removed.
  try { inProgress.mark(noteKey); }
  catch (e) { refuse(`Not removed: Mako could not note that the remove started (${errorText(e)}).`); }
  // Returns null once cleared, else the store's reason (its file and error code), so it is said.
  const clearNote = () => { try { inProgress.clear(noteKey); return null; } catch (e) { return errorText(e) || 'error'; } };
  try { await cutAndRemove(); }
  catch (e) {
    // A note that can't be cleared is said, so the next click's "interrupted" isn't a surprise (#817, item 6).
    if (!(e instanceof PartlyRemoved)) { const why = clearNote(); if (why) progress.noteLeft = why; }
    throw e;
  }
  const why = clearNote();
  if (why) return { ok: true, worktree, note: `Mako could not clear its note that this remove was in progress (${why}).` };
  return { ok: true, worktree };

  async function cutAndRemove() {
    // Every kind is read before any cut: what each leads to, to put it back exactly. A link that
    // leads through another one (app/node_modules -> ../node_modules) can't be read once that is cut.
    const toCut = [];
    for (const rel of links) {
      if (tracked.has(rel)) continue;   // off Windows only: Git made it, and Git removes it as a link
      const abs = pathImpl.join(worktree, ...rel.split('/'));
      toCut.push({ rel, abs, kind: linkKind(abs, { fsImpl, pathImpl }) });
    }
    for (const { rel, abs, kind } of toCut) {
      const target = unlinkOnly(abs, { fsImpl, platform });
      progress.unlinked.push({ rel, target, kind });
    }
    try {
      await git(['-c', 'core.fsmonitor=false', 'worktree', 'remove', worktree], repoDir);
    } catch (e) {
      // What is really left: Git drops its record even when deleting the files fails part way.
      const left = whatIsLeft(worktree, want, { listWorktrees, repoDir, folderKey, realpath, fsImpl });
      const said = errorText(e);
      if (left.registered === true && left.exists) {
        // Git kept the folder's record: put the links back, so the folder is as it was.
        const stuck = [];
        const why = {};
        const notBack = restoreLinks(worktree, progress.unlinked, { fsImpl, pathImpl, platform, stuck, why });
        const stuckRels = stuck.map((x) => x.rel);
        const back = progress.unlinked.filter((u) => !notBack.includes(u.rel) && !stuckRels.includes(u.rel)).map((u) => u.rel);
        progress.unlinked = progress.unlinked.filter((u) => notBack.includes(u.rel)).map((u) => (why[u.rel] ? Object.assign({}, u, { why: why[u.rel] }) : u));
        const wrong = stuck.length ? ` Mako's put-back of these links did not match the old ones and Mako could not undo it, so check them by hand: ${stuck.map((x) => `${x.rel} (${x.why})`).join('; ')}.` : '';
        refuse(`Not removed: ${said}${back.length ? ` Mako put back the links it had unlinked (${listed(back)}).` : ''}${wrong}`);
      }
      // The path first: main cuts a long reason at 400 characters, and Git's own words go last.
      if (left.registered === null) {
        throw new PartlyRemoved(`Partly removed, maybe: ${worktree}. Git failed, and Mako could not read Git's list to see what is left: check the folder and "git worktree list" in the repository.${unlinkedText(progress)} ${said}`);
      }
      const files = left.exists ? `the folder is still there${left.entries === null ? '' : ` with ${left.entries} ${left.entries === 1 ? 'entry' : 'entries'}`}` : 'the folder is gone';
      const record = left.registered ? 'Git still lists it' : 'Git no longer lists it';
      throw new PartlyRemoved(`Partly removed: ${worktree}. Git failed part way: ${record}, and ${files}. Close what holds it, then delete what is left by hand.${unlinkedText(progress)} ${said}`);
    }
  }
}

/**
 * The old path: an agent made before S73, in the sibling folder `<repo>-<task>` beside the
 * repository, which scripts/remove-agent.ps1 removes. Main runs this first, so the old path gets the
 * new path's refusals before the script cuts a link or runs Git's remove: a file Git ignores other
 * than packages, caches and logs (named), a hidden local edit, a lock, an open Mako pane, on Windows
 * another program holding the folder (checkNotHeld, as the new path), and a
 * folder that is a link, missing, or not a worktree of this repository (its Git directory checked as
 * the new path does). The script's own checks (uncommitted files, commits on no remote branch,
 * submodules, links) still follow. Returns { ok: true, worktree, ignoredDigest, ignoredCount } (both go to
 * the script, which refuses if Git's ignored paths changed before it cuts) or { ok: false, error }.
 * deps: { repoDir, task, git(args, cwd, env), listWorktrees(repoDir), folderKey, realpath,
 *         paneInFolder(worktree), fsImpl, pathImpl, env, platform, heldOptions }
 */
async function checkOldAgentFolder(deps) {
  try { return await checkOld(deps); }
  catch (e) { return { ok: false, error: e instanceof Refusal ? e.message : `Not removed: ${errorText(e)}` }; }
}

async function checkOld({
  repoDir, task, git: rawGit, listWorktrees, folderKey, realpath, paneInFolder,
  fsImpl = nodeFs, pathImpl = nodePath, env = process.env, platform = process.platform, heldOptions,
}) {
  if (typeof paneInFolder !== 'function') refuse('Not removed: Mako could not check whether a pane is open in the folder.');
  if (typeof task !== 'string' || !task || /[\\/]/.test(task) || task.startsWith('.')) refuse('Not removed: the agent\'s task name is not one Mako removes.');
  // Built the way remove-agent.ps1 builds it: beside the repository, named <repo>-<task>.
  const worktree = pathImpl.join(pathImpl.dirname(repoDir), `${pathImpl.basename(repoDir)}-${task}`);
  let st;
  try { st = fsImpl.lstatSync(worktree); }
  catch (e) {
    if (e && e.code === 'ENOENT') refuse(`Not removed: no worktree found at ${worktree}.`);
    refuse(`Not removed: the folder ${worktree} could not be read (${(e && e.code) || 'error'}).`);
  }
  if (st.isSymbolicLink()) refuse(`Not removed: ${worktree} is itself a link or junction, not a worktree folder, so Mako will not follow it.`);
  if (!st.isDirectory()) refuse(`Not removed: ${worktree} is not a folder.`);
  const registered = (listWorktrees(repoDir) || []).some((w) => {
    try { return folderKey(realpath(w.path)) === folderKey(worktree); } catch { return false; }
  });
  if (!registered) refuse(`Not removed: ${worktree} is not a worktree of this repository.`);
  const { git, inTree } = await hardenedTreeGit(rawGit, worktree, repoDir, { env, folderKey, realpath });
  await refuseIfLocked(git, worktree, repoDir, { folderKey, realpath });
  const { kept, ignored } = await readStatus(inTree);
  if (kept.length) refuse(keptText(kept, worktree));
  await refuseIfHidden(inTree, worktree);
  if (paneInFolder(worktree)) refuse(paneRefusal(worktree));
  // The new path's last check before anything is cut (worker E's queue, 2026-12-24): on Windows no
  // other program (a terminal, an editor) holds the folder or a file in it. Last, so every refusal
  // above comes first and the rename is tried only on a folder Remove would otherwise take.
  await checkNotHeld(worktree, Object.assign({ fsImpl, platform }, heldOptions || {}));
  return { ok: true, worktree, ignoredDigest: ignoredDigest(ignored), ignoredCount: ignored.length };
}

module.exports = {
  MAX_UNMERGED_COMMITS, MAX_WALK_ENTRIES, MERGED_LIST_AGE_TEXT, INTERRUPTED_NOTE, NOTE_LEFT_TEXT, makeRemovesInProgressStore,
  removeRecordedAgent, findLinks, isStrictlyInside, checkNoLinkBetween, unlinkOnly, restoreLinks,
  checkNotHeld, isDisposableIgnored, lockedWorktrees, byHandSteps, checkOldAgentFolder, ignoredDigest,
};
// Issue #818's put-back helpers, for the tests.
Object.assign(module.exports, { linkKind, restoreType, sameTarget });
