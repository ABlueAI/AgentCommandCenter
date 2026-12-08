'use strict';
// The fenced output sandboxes this Mako session prepared (#330), each usable for one launch (#341),
// and the ones already used (#528). Main owns it: `ensure-output-dir` and `page-reader-prepare`
// prepare a folder for a role, the launcher authorizer lists a role's prepared folders, and pty-start
// spends one when its fence check passes.
//
// `realpath` and `samePath` are injected (main passes fs.realpathSync.native and equalLaunchPaths),
// so the rules are tested here without a file system.

function createPreparedSandboxes({ realpath, samePath } = {}) {
  if (typeof realpath !== 'function' || typeof samePath !== 'function') {
    throw new TypeError('createPreparedSandboxes needs realpath and samePath functions');
  }
  const prepared = new Map(); // folder as prepared -> role
  const spent = []; // { real, role }: the folders a launch has already used, and for which role

  function prepare(dir, role) {
    prepared.set(dir, role);
  }

  // The role a folder was prepared for, or undefined (never prepared, or already spent).
  function roleOf(dir) {
    return prepared.get(dir);
  }

  // Spend a prepared sandbox's one launch. `realDir` is the authorizer's resolved folder; each key is
  // resolved the same way, as the authorizer matched it. Returns false if no key for this role resolves
  // to it (already spent, or never prepared), so the caller refuses.
  function consume(realDir, role) {
    for (const [key, owner] of prepared) {
      if (owner !== role) continue;
      let real;
      // A key that no longer resolves (deleted, unreadable) can't match; the launch then refuses.
      try { real = realpath(key); } catch { continue; }
      if (samePath(real, realDir)) {
        prepared.delete(key);
        spent.push({ real, role });
        return true;
      }
    }
    return false;
  }

  // #528: true only if a launch of this same role already spent this folder (it passed the folder
  // check, whether or not its pane then started), so the refusal can say so.
  // Another role asking for it learns nothing: it gets the ordinary `not-authorized`.
  function wasSpent(realDir, role) {
    return spent.some((s) => s.role === role && samePath(s.real, realDir));
  }

  return { prepare, roleOf, consume, wasSpent };
}

module.exports = { createPreparedSandboxes };
