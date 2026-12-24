'use strict';

// S80 part 2, step 3b (second piece): the fields pty-start gets for a Composer lane.
//
// lane-launch.js keeps a lane's launch request in main and hands its fields to pty-start once, with
// claim(). Those fields are in the dispatch contract's words (docs/COMPOSER-CONTRACTS.md): a model is
// "opus-5.5" or "sonnet-5.5" and a repository is a name on the rail. pty-start speaks the launcher's
// words: `ptyLaunchInputRefusal` (app/main.js) refuses any model outside VALID_MODELS as
// `invalid-launch-model`, and it needs an absolute working folder. This module is the one place that
// translates, and it refuses what it can't translate instead of guessing:
//
//   const r = lanePtyOpts(fields, { repoDir, validRoles, fencedRoles, worktrees });
//   r.ok  -> { opts, sessionId, resume, tier }   opts: { agent: 'claude', role, model, effort, cwd }
//   !r.ok -> { reason }                     a bounded constant, never a path or a request field
//
// `opts` holds only fields pty-start already accepts from a pane (PTY_LAUNCH_FIELDS in main.js), so
// every one of pty-start's checks runs on it unchanged. The lane's session id is NOT put in `opts`:
// it is returned beside it, for pty-start to use in place of the id it would mint (S08), or for a
// resume (S09). That use is the next wiring step (#839's TLDR); nothing here starts a process.
//
// Pure: no Electron, filesystem or process. `repoDir(name)` is main's own lookup of a repository on
// the rail and answers an absolute path or null.

const path = require('node:path');
const { schemas } = require('./contracts');

// The contract's model names and the launcher's. Opus 5.5 and Sonnet 5.5 only (AGENTS.md "Who does
// what": never Haiku unless Blue asks, never Fable), so any other name is refused, not mapped.
const MODEL_TO_PTY = Object.freeze({ 'opus-5.5': 'opus', 'sonnet-5.5': 'sonnet' });
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const DEFAULT_ROLE = 'builder';

const REASON = Object.freeze({
  BAD_FIELDS: 'lane-fields-malformed',
  PROVIDER: 'lane-provider-not-wired',
  MODEL: 'lane-model-not-launchable',
  EFFORT: 'lane-effort-not-launchable',
  ROLE: 'lane-role-unknown',
  FENCED: 'lane-role-fenced',
  REPO: 'lane-repo-not-on-rail',
  REPO_LOOKUP: 'lane-repo-lookup-failed',
  SESSION: 'lane-session-malformed',
  TIER: 'lane-tier-malformed',
  WORKTREE: 'lane-worktree-not-wired',
});

function lanePtyOpts(fields, deps) {
  const d = deps || {};
  if (typeof d.repoDir !== 'function') throw new TypeError('lanePtyOpts needs repoDir');
  if (!(d.validRoles instanceof Set) || !(d.fencedRoles instanceof Set)) throw new TypeError('lanePtyOpts needs validRoles and fencedRoles');
  const refuse = (reason) => ({ ok: false, reason });

  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return refuse(REASON.BAD_FIELDS);
  if (fields.provider !== 'claude') return refuse(REASON.PROVIDER);
  if (!Object.prototype.hasOwnProperty.call(MODEL_TO_PTY, fields.model)) return refuse(REASON.MODEL);
  if (!EFFORTS.has(fields.effort)) return refuse(REASON.EFFORT);

  const role = fields.role === null || fields.role === undefined ? DEFAULT_ROLE : fields.role;
  if (typeof role !== 'string' || !d.validRoles.has(role)) return refuse(REASON.ROLE);
  // A fenced role starts only in a sandbox this session prepared for it (ensure-output-dir), which a
  // Composer lane never has. Refused here by name, before pty-start would refuse it as a bad folder.
  if (d.fencedRoles.has(role)) return refuse(REASON.FENCED);

  if (!schemas.RepoName.safeParse(fields.repo).success) return refuse(REASON.REPO);
  let cwd;
  try { cwd = d.repoDir(fields.repo); } catch { return refuse(REASON.REPO_LOOKUP); }
  if (cwd === null || cwd === undefined) return refuse(REASON.REPO);
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || /[\x00-\x1f\x7f]/.test(cwd)) return refuse(REASON.REPO_LOOKUP);

  const resume = fields.resume === true;
  const sessionId = fields.session_id === undefined ? null : fields.session_id;
  if (sessionId !== null && !schemas.SessionId.safeParse(sessionId).success) return refuse(REASON.SESSION);
  if (resume && sessionId === null) return refuse(REASON.SESSION);
  // The lane's tier picks the deny rules its worker's settings carry (dispatch-policy.js
  // workerDenyRules), so a lane with no valid tier never starts.
  if (fields.tier !== 1 && fields.tier !== 2 && fields.tier !== 3) return refuse(REASON.TIER);
  // Each agent works in its own git worktree. A caller that can't make one per lane passes
  // `worktrees: false`, and every lane is refused here by name, never started in the repository's
  // shared checkout, where one lane's checkout or reset could destroy another's work. main.js makes
  // one (S80 part 2b): lane-pty-start.js then replaces `cwd` with the lane's new worktree.
  if (d.worktrees === false) return refuse(REASON.WORKTREE);

  return {
    ok: true,
    opts: { agent: 'claude', role, model: MODEL_TO_PTY[fields.model], effort: fields.effort, cwd },
    sessionId,
    resume,
    tier: fields.tier,
  };
}

module.exports = { lanePtyOpts, MODEL_TO_PTY, REASON, DEFAULT_ROLE };
