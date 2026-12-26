'use strict';

// S80 part 2c (e), first piece: the commit a Composer lane's worktree starts from. A lane never
// starts from the local copy of the default branch, which may be days behind: the remote is asked
// which branch is its default, that branch is fetched now, and the fetched commit's id is the base.
// Any step that fails refuses the lane with its reason; nothing falls back to a local branch or to a
// guessed "main" (AGENTS.md: failures refuse visibly).
//
// `run(args)` runs git with those arguments in the repository's own folder and resolves with its
// standard output, or rejects (main.js passes runHelper, which starts git by its resolved path,
// without a shell, and puts git's error text on the error as `stderrExcerpt`).

const { sliceWhole } = require('../slice-whole');

const REASON = Object.freeze({
  REMOTE_UNREADABLE: 'lane-base-remote-unreadable',
  NO_DEFAULT_BRANCH: 'lane-base-no-default-branch',
  FETCH_FAILED: 'lane-base-fetch-failed',
  BASE_UNREADABLE: 'lane-base-unreadable',
});

const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
function isCommitId(value) {
  return typeof value === 'string' && COMMIT_RE.test(value);
}

// A branch name as `git check-ref-format --branch` would take it, narrowed: letters, digits and
// . _ - /, no part starting with a dash or a dot, no "..", no trailing ".lock" or "/", at most 200.
function isBranchName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return false;
  if (name.includes('..') || name.endsWith('.lock') || name.endsWith('/') || name.startsWith('/')) return false;
  return name.split('/').every((part) => part.length > 0 && !part.startsWith('-') && !part.startsWith('.'));
}

function errorDetail(error) {
  const text = (error && (error.stderrExcerpt || error.message)) || String(error || 'error');
  return sliceWhole(String(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').trim(), 200);
}

async function freshBase(run) {
  if (typeof run !== 'function') return { ok: false, reason: REASON.REMOTE_UNREADABLE, detail: 'no git runner' };
  let listing;
  try { listing = await run(['ls-remote', '--symref', 'origin', 'HEAD']); }
  catch (error) { return { ok: false, reason: REASON.REMOTE_UNREADABLE, detail: errorDetail(error) }; }
  const m = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(String(listing || '').replace(/\r\n/g, '\n'));
  if (!m || !isBranchName(m[1])) return { ok: false, reason: REASON.NO_DEFAULT_BRANCH, detail: 'the remote names no default branch' };
  const branch = m[1];
  const tracking = `refs/remotes/origin/${branch}`;
  try { await run(['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:${tracking}`]); }
  catch (error) { return { ok: false, reason: REASON.FETCH_FAILED, detail: errorDetail(error) }; }
  let out;
  try { out = await run(['rev-parse', '--verify', '--end-of-options', `${tracking}^{commit}`]); }
  catch (error) { return { ok: false, reason: REASON.BASE_UNREADABLE, detail: errorDetail(error) }; }
  const commit = String(out || '').trim();
  if (!isCommitId(commit)) return { ok: false, reason: REASON.BASE_UNREADABLE, detail: 'the fetched branch did not read as one commit id' };
  return { ok: true, branch, commit };
}

module.exports = { freshBase, isCommitId, isBranchName, REASON };
