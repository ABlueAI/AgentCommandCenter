'use strict';
// Issue #817, item 1. On Windows, Remove (agent-remove.js checkNotHeld) renames an agent's folder aside
// and back at once, to see whether a program holds it. When the way back fails, or Mako closes between the
// two renames, the agent's work sits under the other name. These functions bring it back.

const path = require('path');

const ASIDE_SUFFIX = '.mako-remove-check';
const RETRY_MS = 2000;
const STEP_MS = 250;
const codeOf = (e) => (e && e.code) || 'error';

/**
 * Renames, trying again for `retryMs` while Windows says a program is in the way (a virus scan of the
 * folder that was just renamed). Returns null, or the error code it gave up on.
 */
async function renameWithRetry(from, to, {
  fsImpl, retryMs = RETRY_MS, stepMs = STEP_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const until = Date.now() + retryMs;
  for (;;) {
    try { fsImpl.renameSync(from, to); return null; }
    catch (e) {
      const code = codeOf(e);
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(code) || Date.now() >= until) return code;
    }
    await sleep(stepMs);
  }
}

const there = (p, fsImpl) => { try { return fsImpl.lstatSync(p); } catch { return null; } };

/** Names the folder back from its other name. Returns null once it is back, else the refusal's words. */
async function nameBack(dir, { fsImpl, ...retry }) {
  const code = await renameWithRetry(dir + ASIDE_SUFFIX, dir, { fsImpl, ...retry });
  if (code === null) return null;
  if (code !== 'ENOENT') return asideText(dir, code);
  // Someone moved it while Mako waited. Back under its own name is what was wanted.
  const st = there(dir, fsImpl);
  if (st && st.isDirectory()) return null;
  return `Not removed: the agent's folder is under neither of its names, ${dir} and ${dir}${ASIDE_SUFFIX}: something moved or deleted it while Mako checked it. If you moved it, move it back to ${dir}, then press Remove again.`;
}

/** The refusal when the folder is still under the other name: where it is, and the way out. */
function asideText(dir, code) {
  return `Not removed: the agent's folder is still under the name Mako gave it for a moment, ${dir}${ASIDE_SUFFIX}, and could not be named back (${code}). Nothing in it is lost. Close any program that has it open, then press Remove again: Mako names it back first. Or rename it back to ${dir} by hand. Don't run "git worktree prune" before that: it would cut the folder off from Git.`;
}

/**
 * Names the agent's folder back when an earlier Remove left it aside. Returns true when it did, false when
 * there was nothing to do (the folder is there, or neither name is). Throws with the reason when the other
 * name can't be read, isn't a real folder, or can't be named back. Every check Remove makes still runs after it.
 */
async function takeBackAside(dir, { fsImpl, platform = process.platform, before = () => {}, ...retry } = {}) {
  if (platform !== 'win32') return false;
  const aside = dir + ASIDE_SUFFIX;
  let present = true;
  try { fsImpl.lstatSync(dir); } catch (e) { if (codeOf(e) === 'ENOENT') present = false; else return false; } // the caller's own checks say it
  if (present) {
    // A program that was using the folder made it anew, while the work sits under the other name.
    if (there(path.join(dir, '.git'), fsImpl) || !there(path.join(aside, '.git'), fsImpl)) return false;
    throw new Error(`Not removed: the agent's work is in ${aside}, where an earlier Remove left it, but something has made a new folder at ${dir}. Move that new folder away, then press Remove again: Mako names the work back first. Don't run "git worktree prune" before that: it would cut the work off from Git.`);
  }
  let st;
  try { st = fsImpl.lstatSync(aside); }
  catch (e) {
    if (codeOf(e) === 'ENOENT') return false;
    throw new Error(`Not removed: ${dir} is not there, and ${aside}, where an earlier Remove may have left it, could not be read (${codeOf(e)}).`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`Not removed: ${dir} is not there, and ${aside} is not a folder Mako can name back.`);
  before(); // the caller's own refusal, thrown before anything is renamed
  const notBack = await nameBack(dir, { fsImpl, ...retry });
  if (notBack !== null) throw new Error(notBack);
  return true;
}

module.exports = { ASIDE_SUFFIX, nameBack, takeBackAside };
