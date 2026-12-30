'use strict';
// Issue #817, item 5: commits an agent made while its folder was on no branch (a detached HEAD), then
// left behind by going back to a branch. Only that folder's own HEAD log still names them, and Git
// deletes that log with the folder, so Remove would lose them without a word.
//
// Remove doesn't refuse for them: it keeps each one under refs/mako/kept/, in the repository, before
// anything is deleted. Git never deletes a commit a ref names, no branch list shows these refs, and an
// ordinary push doesn't send them. `git branch <name> <commit>` brings one back.
//
// Git writes "checkout: moving from <full commit id> to ..." in the HEAD log exactly when HEAD was on no
// branch, and the branch's short name otherwise, so those lines name each commit a checkout or switch
// left. Not covered: a commit thrown away on purpose while on no branch (git reset), one left by a rebase
// of another branch started from there or made during a rebase that was aborted (Git words those lines
// otherwise, and the same for every ordinary rebase of a branch), and a HEAD log that is off.

const KEPT_PREFIX = 'refs/mako/kept/';
const LEFT = /^checkout: moving from ([0-9a-f]{40}|[0-9a-f]{64}) to /;
const MAX_KEPT = 1000;  // each mark is its own Git call: above this, Remove stops and says so
const PER_CALL = 200;   // commit ids on one command line (Windows allows about 32,000 characters)

/**
 * Keeps every commit left behind on no branch that no ref reaches. `inTree(args)` runs Git in the agent's
 * folder and `inRepo(args)` in the repository, both hardened (git-hardening.js). Returns the commit ids
 * kept now. Throws when Git can't be asked or can't write a ref, so Remove stops before it deletes anything;
 * the error's `kept` lists the ones it had already kept.
 */
async function keepDetachedCommits(inTree, inRepo) {
  // --no-show-signature: the folder's config can turn a signature check on, and that runs a program.
  const log = await inTree(['log', '--walk-reflogs', '--no-show-signature', '--no-patch', '--no-color', '--format=%gs', 'HEAD', '--']);
  const left = [...new Set(log.split(/\r?\n/).map((l) => LEFT.exec(l)).filter(Boolean).map((m) => m[1]))];
  const lost = [];
  for (let i = 0; i < left.length; i += PER_CALL) {
    const some = left.slice(i, i + PER_CALL);
    // Asked of every ref in the repository, and of no HEAD: --all would count another agent's folder that is
    // on the same commit, and, asked in the agent's folder, refs Git deletes with it (a bisect).
    // --ignore-missing: a commit Git has already cleaned up can't be kept.
    const out = new Set((await inRepo(['rev-list', '--ignore-missing', ...some, '--not', '--glob=refs/*', '--'])).split(/\r?\n/));
    lost.push(...some.filter((sha) => out.has(sha)));
  }
  if (lost.length > MAX_KEPT) throw new Error(`there are ${lost.length} of them, more than the ${MAX_KEPT} Mako keeps`);
  const kept = [];
  try {
    for (const sha of lost) {
      // In the agent's folder, whose config the hardening was made from; the ref is the whole repository's.
      // --no-deref: never writes through a planted symbolic ref.
      await inTree(['update-ref', '--no-deref', `${KEPT_PREFIX}${sha}`, sha]);
      kept.push(sha);
    }
  } catch (e) { e.kept = kept; throw e; }   // the ones already marked are still named in Logs
  return kept;
}

module.exports = { keepDetachedCommits, KEPT_PREFIX, MAX_KEPT };
