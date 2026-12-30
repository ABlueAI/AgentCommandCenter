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
//     { ok: false, reason, text }     nothing starts; `text` is the sentence for the card
//
// pty-start still checks the resume itself (session-resume.js checkResume) and the folder
// (launcher-authz.js). This only finds the folder, and refuses with a reason Blue can act on. The folder
// must be one git lists now as a worktree of this very project, and not its first, shared one.
//
// deps (each the app's; the tests pass the real store and a real git):
//   offer()             session-memory's resumeOffer()
//   running()           Set of the session ids that run in a pane now
//   worktrees(repoDir)  the folders of `git worktree list`, the shared one first; may be a promise
//   sameFolder(a, b)    main's path comparison
//   exists(dir)         whether the folder is there now

const path = require('node:path');
const { schemas } = require('./contracts');

const DEFAULT_ROLE = 'builder'; // as lane-pty-opts.js: a lane that names no role runs the builder's

const TEXT = Object.freeze({
  'lane-resume-malformed': 'its record can\'t be used to open it again',
  'lane-resume-record-unreadable': 'Mako\'s list of earlier sessions can\'t be read now',
  'lane-resume-running': 'its session already runs in another pane',
  'lane-resume-not-offered': 'Mako no longer has its session to resume: it ended by itself, a later stop came after it, or it was dismissed in the Resume list',
  'lane-resume-other-pane': 'the session on record is not this kind of worker',
  'lane-resume-shared-folder': 'its session ran in the project\'s shared folder, where a worker never runs',
  'lane-resume-git-unreadable': 'git could not list the project\'s worktrees',
  'lane-resume-folder-gone': 'the folder it worked in is gone',
  'lane-resume-folder-foreign': 'the folder it worked in is not a worktree of this project any more',
});
const refuse = (reason) => ({ ok: false, reason, text: TEXT[reason] });
const isDir = (v) => typeof v === 'string' && path.isAbsolute(v) && !/[\x00-\x1f\x7f]/.test(v);

async function laneResumeFolder(input, deps) {
  const d = deps || {};
  for (const n of ['offer', 'running', 'worktrees', 'sameFolder', 'exists']) if (typeof d[n] !== 'function') throw new TypeError(`lane resume needs ${n}`);
  const a = input && typeof input === 'object' ? input : {};
  if (!schemas.SessionId.safeParse(a.session_id).success || !isDir(a.repo_dir)) return refuse('lane-resume-malformed');

  // Asked first: a session that runs again has left the offer, and "no longer has it" would be untrue.
  let running;
  try { running = d.running(); } catch { running = null; }
  if (!(running instanceof Set)) return refuse('lane-resume-record-unreadable');
  if (running.has(a.session_id)) return refuse('lane-resume-running');
  let offer;
  try { offer = d.offer(); } catch { offer = null; }
  if (!offer || offer.ok !== true || !Array.isArray(offer.records)) return refuse('lane-resume-record-unreadable');
  const rec = offer.records.find((r) => r && r.sessionId === a.session_id);
  if (!rec) return refuse('lane-resume-not-offered');
  if (rec.cli !== 'claude' || rec.role !== (a.role || DEFAULT_ROLE)) return refuse('lane-resume-other-pane');
  if (!isDir(rec.worktree)) return refuse('lane-resume-malformed');

  let list;
  try { list = await d.worktrees(a.repo_dir); } catch { list = null; }
  if (!Array.isArray(list) || !list.length || !list.every((x) => typeof x === 'string' && x)) return refuse('lane-resume-git-unreadable');
  const same = (x, y) => { try { return d.sameFolder(x, y) === true; } catch { return false; } };
  if (same(rec.worktree, a.repo_dir) || same(rec.worktree, list[0])) return refuse('lane-resume-shared-folder');
  let there = false;
  try { there = d.exists(rec.worktree) === true; } catch { there = false; }
  if (!there) return refuse('lane-resume-folder-gone'); // git goes on listing a deleted folder until it prunes
  if (!list.slice(1).some((x) => same(x, rec.worktree))) return refuse('lane-resume-folder-foreign');
  return { ok: true, dir: rec.worktree };
}

module.exports = { laneResumeFolder, TEXT };
