'use strict';

// S80 part 2, step 3b (first piece): the launch requests the dispatch core's adapter sends to the
// app. Every pane in Mako is opened by the renderer and started through `pty-start`, so the
// adapter's `launch(req)` (adapters.js) can't start a pane from main by itself. This store is the
// main-owned half of that hand-off:
//
//   const lanes = createLaneLauncher({ requestPane, now, setTimer, clearTimer, randomId, ttlMs });
//   lanes.launch(req)            the adapter's launch(req): resolves { ok, pane_id | reason }
//   lanes.claim(requestId)       pty-start's read of a request: its fixed fields, once
//   lanes.live(requestId)        pty-start's check, after an awaited step and before any spawn,
//                                that its claimed request is still open (throws expired otherwise)
//   lanes.started(requestId, paneId)   pty-start's answer once the pane runs
//   lanes.failed(requestId, reason)    pty-start's answer when it refuses or the spawn fails
//   lanes.pending()              how many requests wait (for the status line and the tests)
//
// The renderer only ever sees the request's id and a short label. The fields that decide what runs
// (provider, repo, model, effort, tier, role, task and lane ids, session id, resume) stay in main:
// pty-start reads them with claim(), and builds the command from them, never from launch fields the
// renderer sends (docs/COMPOSER-CONTRACTS.md: the launcher's existing guards run inside `launch`).
// A request is single-use: an unknown, already claimed, answered or expired id is refused with its
// reason, and an expired request answers the adapter { ok: false } so its lane is never left waiting.
//
// Wiring (later steps of part 2, named in #839's TLDR): `requestPane` is main's
// `win.webContents.send('composer-lane-open', { request_id, label })`, and pty-start calls claim(),
// then started() or failed(). Nothing here starts a process.

const crypto = require('node:crypto');
const { schemas } = require('./contracts');
const { sliceWhole } = require('../slice-whole');

const DEFAULT_TTL_MS = 60 * 1000;
const PROVIDERS = new Set(['claude']); // the Codex adapter is not wired in part 2 (composer-core.js)
const REQUEST_ID = /^[0-9a-f]{32}$/;
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;

const REFUSALS = Object.freeze({
  unknown: 'no such launch request',
  claimed: 'this launch request was already used',
  answered: 'this launch request was already answered',
  expired: 'this launch request expired before a pane started',
  not_claimed: 'this launch request was never read by pty-start',
  bad_id: 'not a launch request id',
});

class LaneLaunchError extends Error {
  constructor(code, detail) {
    super(detail ? `${REFUSALS[code] || code}: ${detail}` : (REFUSALS[code] || code));
    this.name = 'LaneLaunchError';
    this.code = code;
  }
}

// The request's fields, checked before anything is stored. A field outside this list is refused,
// so a later change to the adapter's request can't slip a launch field past main unseen.
const FIELDS = ['provider', 'repo', 'model', 'effort', 'tier', 'role', 'task_id', 'lane_id', 'session_id', 'resume'];
function checkRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) return 'the request is not an object';
  const extra = Object.keys(req).filter((k) => !FIELDS.includes(k));
  if (extra.length) return `unknown field ${JSON.stringify(sliceWhole(extra[0], 40))}`;
  if (!PROVIDERS.has(req.provider)) return `provider ${JSON.stringify(sliceWhole(String(req.provider), 20))} is not wired`;
  if (!schemas.RepoName.safeParse(req.repo).success) return 'repo must be a repository name on the rail';
  if (!schemas.Model.safeParse(req.model).success) return 'model must be a model id';
  if (!schemas.Effort.safeParse(req.effort).success) return 'effort must be low, medium, high, xhigh or max';
  if (!schemas.Tier.safeParse(req.tier).success) return 'tier must be 1, 2 or 3';
  if (req.role !== undefined && req.role !== null && (typeof req.role !== 'string' || !ROLE.test(req.role))) return 'role must be a role name';
  if (!schemas.Id.safeParse(req.task_id).success) return 'task_id must be an id';
  if (!schemas.Id.safeParse(req.lane_id).success) return 'lane_id must be an id';
  if (req.session_id !== null && !schemas.SessionId.safeParse(req.session_id).success) return 'session_id must be a lower-case UUID or null';
  if (req.resume === true && req.session_id === null) return 'a resume needs its session id';
  if (req.resume !== undefined && typeof req.resume !== 'boolean') return 'resume must be true or false';
  return null;
}

function createLaneLauncher(deps) {
  const d = deps || {};
  if (typeof d.requestPane !== 'function') throw new TypeError('lane launcher needs requestPane');
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const setTimer = typeof d.setTimer === 'function' ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === 'function' ? d.clearTimer : (t) => clearTimeout(t);
  const randomId = typeof d.randomId === 'function' ? d.randomId : () => crypto.randomBytes(16).toString('hex');
  const ttlMs = Number.isInteger(d.ttlMs) && d.ttlMs > 0 ? d.ttlMs : DEFAULT_TTL_MS;

  // id -> { fields, state: 'waiting' | 'claimed', expires, timer, resolve }
  const open = new Map();
  // ids that were used, answered or expired, so a second use names why instead of "unknown"
  const spent = new Map();
  const SPENT_MAX = 256;

  function spend(id, why) {
    spent.set(id, why);
    if (spent.size > SPENT_MAX) spent.delete(spent.keys().next().value);
  }
  function settle(id, answer, why) {
    const entry = open.get(id);
    if (!entry) return false;
    open.delete(id);
    clearTimer(entry.timer);
    spend(id, why);
    entry.resolve(answer);
    return true;
  }

  function launch(req) {
    const bad = checkRequest(req);
    if (bad) return Promise.resolve({ ok: false, reason: `the launch request was refused: ${bad}` });
    let id;
    try { id = randomId(); } catch (e) { return Promise.resolve({ ok: false, reason: `no launch request id: ${e && e.message ? e.message : String(e)}` }); }
    if (typeof id !== 'string' || !REQUEST_ID.test(id) || open.has(id) || spent.has(id)) {
      return Promise.resolve({ ok: false, reason: 'no fresh launch request id' });
    }
    const fields = Object.freeze({ ...req, role: req.role || null, resume: req.resume === true });
    return new Promise((resolve) => {
      const entry = { fields, state: 'waiting', expires: now() + ttlMs, timer: null, resolve };
      open.set(id, entry);
      entry.timer = setTimer(() => {
        settle(id, { ok: false, reason: `${REFUSALS.expired} (${Math.round(ttlMs / 1000)} s)` }, 'expired');
      }, ttlMs);
      let sent;
      try { sent = d.requestPane({ request_id: id, label: `${fields.task_id} / ${fields.lane_id}` }); } catch (e) { sent = { ok: false, reason: e && e.message ? e.message : String(e) }; }
      // requestPane answers false or { ok: false } when there is no window to open the pane in.
      if (sent === false || (sent && typeof sent === 'object' && sent.ok === false)) {
        const why = sent && sent.reason ? sliceWhole(String(sent.reason), 200) : 'no window to open it in';
        settle(id, { ok: false, reason: `the pane could not be asked for: ${why}` }, 'answered');
      }
    });
  }

  function check(id) {
    if (typeof id !== 'string' || !REQUEST_ID.test(id)) throw new LaneLaunchError('bad_id');
    const entry = open.get(id);
    if (!entry) {
      const why = spent.get(id);
      throw new LaneLaunchError(why || 'unknown');
    }
    if (now() >= entry.expires) {
      settle(id, { ok: false, reason: REFUSALS.expired }, 'expired');
      throw new LaneLaunchError('expired');
    }
    return entry;
  }

  function claim(id) {
    const entry = check(id);
    if (entry.state !== 'waiting') throw new LaneLaunchError('claimed');
    entry.state = 'claimed';
    return entry.fields;
  }

  // A claimed request that is still open, checked again right before the spawn: making a lane's
  // worktree is awaited, and the request may expire meanwhile (Codex, #917). An expired request is
  // settled as expired here and throws, so no pane is started for a launch the adapter already
  // saw fail.
  function live(id) {
    const entry = check(id);
    if (entry.state !== 'claimed') throw new LaneLaunchError('not_claimed');
    return true;
  }

  function started(id, paneId) {
    const entry = check(id);
    if (entry.state !== 'claimed') throw new LaneLaunchError('not_claimed');
    if (!schemas.Id.safeParse(paneId).success) {
      settle(id, { ok: false, reason: 'pty-start answered without a valid pane id: a pane may be running that Mako does not track; check the open panes' }, 'answered');
      return;
    }
    const answer = { ok: true, pane_id: paneId };
    if (entry.fields.session_id) answer.session_id = entry.fields.session_id;
    settle(id, answer, 'answered');
  }

  function failed(id, reason) {
    check(id);
    const why = typeof reason === 'string' && reason ? sliceWhole(reason, 300) : 'pty-start refused the pane';
    settle(id, { ok: false, reason: why }, 'answered');
  }

  return { launch, claim, live, started, failed, pending: () => open.size };
}

module.exports = { createLaneLauncher, LaneLaunchError, REFUSALS, DEFAULT_TTL_MS };
