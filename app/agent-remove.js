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
//   3. no uncommitted or untracked file (files Git ignores are not counted, as in Git's own check);
//   4. every commit on its HEAD is held by a merged PR: on the remote's default branch, or in the
//      history of a merged PR's head commit.
//
// Then every link or junction inside the folder that Git doesn't track is unlinked on its own,
// never followed (some agents' node_modules is a junction to the main copy), and Git's own
// `git worktree remove` runs without its force flag, so Git refuses too if the folder changed
// after the checks. The branch is never deleted.
//
// Every Git call runs with app/git-hardening.js's environment (issue #366): main's environment cut
// to what Git needs, hooks and the file-system monitor off, and every filter and diff command the
// worktree's config names emptied, so no program an agent named runs as Mako's main process. Dependencies are injected so every rule is tested in plain node (agent-remove.test.js).

const nodePath = require('path');
const nodeFs = require('fs');
const gitHardening = require('./git-hardening');

const MAX_UNMERGED_COMMITS = 1000;   // commits on HEAD not yet on the default branch that are read
const MAX_WALK_ENTRIES = 500000;     // entries the link walk reads before it refuses

class Refusal extends Error {}
function refuse(message) { throw new Refusal(message); }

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

/** Unlink one link or junction itself; the folder it points to is never touched. */
function unlinkOnly(abs, { fsImpl = nodeFs, platform = process.platform } = {}) {
  const st = fsImpl.lstatSync(abs);
  if (!st.isSymbolicLink()) refuse(`Not removed: ${abs} stopped being a link during removal, so Mako stopped.`);
  try { fsImpl.unlinkSync(abs); }
  catch (e) {
    // On Windows a junction or a folder symlink is removed with rmdir, which removes the link only.
    if (platform === 'win32' && e && (e.code === 'EPERM' || e.code === 'EISDIR')) fsImpl.rmdirSync(abs);
    else throw e;
  }
}

/**
 * Remove a recorded agent's worktree.
 * deps: { id, repoDir, records, root, git(args, cwd) -> Promise<stdout>, listWorktrees(repoDir) -> [{path}],
 *         mergedHeads: string[] | null, folderKey(p), realpath(p), fsImpl, pathImpl, platform }
 * Returns { ok: true, worktree } or { ok: false, error } (never throws for a refusal).
 */
async function removeRecordedAgent(deps) {
  const progress = { unlinked: [] };
  try { return await run(deps, progress); }
  catch (e) {
    let text = e instanceof Refusal ? e.message : `Not removed: ${errorText(e)}`;
    // Links already unlinked are said, so "Not removed" never hides a change to the folder.
    if (progress.unlinked.length) {
      const shown = progress.unlinked.slice(0, 5).join(', ') + (progress.unlinked.length > 5 ? `, and ${progress.unlinked.length - 5} more` : '');
      text += ` Mako had already unlinked these links in the folder (their targets untouched): ${shown}.`;
    }
    return { ok: false, error: text };
  }
}

// A failed Git call's own words (runHelper keeps its stderr on stderrExcerpt), else the error's first line.
function errorText(e) {
  const pick = (t) => String(t || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  const git = pick(e && e.stderrExcerpt);
  const line = git ? `Git said: ${git}` : pick((e && e.message) || e);
  return line.slice(0, 300);
}

async function run({
  id, repoDir, records, root, git: rawGit, listWorktrees, mergedHeads, folderKey, realpath,
  fsImpl = nodeFs, pathImpl = nodePath, platform = process.platform, env = process.env,
}, progress = { unlinked: [] }) {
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

  // 2. Registered with this repository's Git, and its Git directory is the repository's own.
  const registered = (listWorktrees(repoDir) || []).some((w) => {
    try { return folderKey(realpath(w.path)) === folderKey(worktree); } catch { return false; }
  });
  if (!registered) refuse(`Not removed: ${worktree} is not a worktree of this repository.`);
  // The worktree's config, read with the base hardening, so each program it names can be emptied.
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

  // 3. No submodule: Git would run in its folder under that folder's own config, outside the
  // hardening above, and its files would be lost with the folder. Refused before any status call.
  const stage = await inTree(['ls-files', '--stage', '-z']);
  const gitlinks = stage.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1));
  if (gitlinks.length) {
    const shown = gitlinks.slice(0, 3).join(', ') + (gitlinks.length > 3 ? `, and ${gitlinks.length - 3} more` : '');
    refuse(`Not removed: the worktree has a submodule (${shown}), and Mako won't run Git inside it. Remove this agent's folder by hand. Worktree: ${worktree}`);
  }

  // 4. No uncommitted or untracked file. (--ignore-submodules=all: never a Git run in a submodule.)
  const status = await inTree(['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=all']);
  const dirty = status.split(/\r?\n/).filter((l) => l !== '').length;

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
  if (!Array.isArray(mergedHeads)) {
    refuse('Not removed: GitHub PR data is unavailable (see Logs), so Mako can\'t check that every commit is held by a merged PR.');
  }
  const unmergedText = await inTree(['rev-list', `--max-count=${MAX_UNMERGED_COMMITS + 1}`, 'HEAD', '--not', defaultRef]);
  const unmerged = unmergedText.split(/\r?\n/).filter((l) => /^[0-9a-f]{40}$/.test(l));
  if (unmerged.length > MAX_UNMERGED_COMMITS) refuse(`Not removed: the worktree has more than ${MAX_UNMERGED_COMMITS} commits that are not on the default branch.`);
  let unheld = unmerged.length;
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
    refuse(`Not removed: the worktree has ${files} and ${commits}. Commit it, push it and merge its PR, then remove it again. Worktree: ${worktree}`);
  }

  // 6. Unlink every link Git doesn't track, without following it; then Git's own remove, never forced.
  const links = await findLinks(worktree, { fsImpl, pathImpl });
  if (links.length) {
    const tracked = new Set((await inTree(['ls-files', '-z'])).split('\0').filter(Boolean));
    for (const rel of links) {
      if (tracked.has(rel)) continue;   // Git made it, and Git removes it as a link
      unlinkOnly(pathImpl.join(worktree, ...rel.split('/')), { fsImpl, platform });
      progress.unlinked.push(rel);
    }
  }
  await git(['-c', 'core.fsmonitor=false', 'worktree', 'remove', worktree], repoDir);
  return { ok: true, worktree };
}

module.exports = {
  MAX_UNMERGED_COMMITS, MAX_WALK_ENTRIES,
  removeRecordedAgent, findLinks, isStrictlyInside, checkNoLinkBetween, unlinkOnly,
};
