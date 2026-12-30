'use strict';

// S80 (docs/COMPOSER-V1.md "V5": "Panes resume with Claude Code's resume"): where a worker that a stop of
// Mako cut off may be opened again. Nothing calls this yet: lane-pty-start.js refuses every lane's
// resume until lanes have their own worktrees (PR #917).
//
// Claude Code finds a session only from the folder it ran in, and each lane works in a worktree of its
// own. So Restart must open the very folder the lane had, never a new one and never the project's
// shared folder. Mako's session record (session-memory.js) kept that folder when the lane started.
//
//   const found = await laneResumeFolder({ session_id, role, repo_dir }, deps)
//     { ok: true, dir }               open the lane there, with `resumeSessionId` in pty-start's opts
//     { ok: false, reason, text, cause? }   nothing starts; `text` is the sentence for the card, and
//                                     `cause` (a code, never a path or a message) is for Logs
//
// pty-start still checks the resume itself (session-resume.js checkResume) and the folder
// (launcher-authz.js). This only finds the folder, and refuses with a reason Blue can act on. The folder
// must be one git lists now as a worktree of this very project, and not its first, shared one.
//
// deps (each the app's; the tests pass the real store and a real git):
//   offer()             session-memory's resumeOffer()
//   running()           Set of the session ids that run in a pane now
//   worktrees(repoDir)  the paths of `git worktree list`, the shared one first, without the entries git
//                       calls prunable (as main.js listGitWorktrees leaves them out); may be a promise
//   sameFolder(a, b)    main's path comparison
//   exists(dir)         whether the folder is there now: false only when it is not, a throw when it
//                       could not be looked at (a denied folder, a drive that is away)

const path = require('node:path');
const { schemas } = require('./contracts');

const DEFAULT_ROLE = 'builder'; // as lane-pty-opts.js: a lane that names no role runs the builder's

const TEXT = Object.freeze({
  'lane-resume-malformed': 'its record can\'t be used to open it again',
  'lane-resume-project-folder': 'the project\'s own folder could not be worked out',
  'lane-resume-panes-unreadable': 'Mako could not tell which sessions run now',
  'lane-resume-record-unreadable': 'Mako\'s list of earlier sessions can\'t be read or updated now',
  'lane-resume-running': 'its session already runs in another pane',
  'lane-resume-not-offered': 'Mako no longer has its session to resume: it ended or its pane was closed, Mako stopped again since, or it was dismissed in the Resume list',
  'lane-resume-other-pane': 'the session on record is not this kind of worker',
  'lane-resume-shared-folder': 'its session ran in the project\'s shared folder, where a worker never runs',
  'lane-resume-git-unreadable': 'git could not list the project\'s worktrees',
  'lane-resume-folder-unchecked': 'Mako could not look at the folder it worked in; the folder may still be there',
  'lane-resume-folder-gone': 'the folder it worked in is gone',
  'lane-resume-folder-foreign': 'the folder it worked in is not a worktree of this project any more',
});
const CODE = /^[A-Za-z0-9_-]{1,64}$/;
const refuse = (reason, from) => {
  const cause = [from && from.reason, from && from.code, from && from.name].find((c) => typeof c === 'string' && CODE.test(c));
  return { ok: false, reason, text: TEXT[reason], ...(cause ? { cause } : {}) };
};
const isDir = (v) => typeof v === 'string' && path.isAbsolute(v) && !/[\x00-\x1f\x7f]/.test(v);

async function laneResumeFolder(input, deps) {
  const d = deps || {};
  for (const n of ['offer', 'running', 'worktrees', 'sameFolder', 'exists']) if (typeof d[n] !== 'function') throw new TypeError(`lane resume needs ${n}`);
  const a = input && typeof input === 'object' ? input : {};
  if (!schemas.SessionId.safeParse(a.session_id).success) return refuse('lane-resume-malformed');
  if (!isDir(a.repo_dir)) return refuse('lane-resume-project-folder');

  // Asked first: a session that runs again has left the offer, and "no longer has it" would be untrue.
  let running;
  try { running = d.running(); } catch (e) { return refuse('lane-resume-panes-unreadable', e); }
  if (!(running instanceof Set)) return refuse('lane-resume-panes-unreadable');
  if (running.has(a.session_id)) return refuse('lane-resume-running');
  let offer;
  try { offer = d.offer(); } catch (e) { return refuse('lane-resume-record-unreadable', e); }
  if (!offer || offer.ok !== true || !Array.isArray(offer.records)) return refuse('lane-resume-record-unreadable', offer);
  const rec = offer.records.find((r) => r && r.sessionId === a.session_id);
  if (!rec) return refuse('lane-resume-not-offered');
  if (rec.cli !== 'claude' || rec.role !== (a.role || DEFAULT_ROLE)) return refuse('lane-resume-other-pane');
  if (!isDir(rec.worktree)) return refuse('lane-resume-malformed');

  let list;
  try { list = await d.worktrees(a.repo_dir); } catch (e) { return refuse('lane-resume-git-unreadable', e); }
  if (!Array.isArray(list) || !list.length || !list.every((x) => typeof x === 'string' && x)) return refuse('lane-resume-git-unreadable');
  // A check that throws says nothing about the folder, so it is never reported as gone or as another's.
  try {
    const same = (x) => d.sameFolder(x, rec.worktree) === true;
    if (same(a.repo_dir) || same(list[0])) return refuse('lane-resume-shared-folder');
    if (d.exists(rec.worktree) !== true) return refuse('lane-resume-folder-gone');
    if (!list.slice(1).some(same)) return refuse('lane-resume-folder-foreign');
  } catch (e) { return refuse('lane-resume-folder-unchecked', e); }
  return { ok: true, dir: rec.worktree };
}

module.exports = { laneResumeFolder, TEXT };
