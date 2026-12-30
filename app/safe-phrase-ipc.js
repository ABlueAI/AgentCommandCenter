'use strict';
// S79: the safe phrase's IPC channels (docs/COMPOSER-V1.md "The safe phrase"). The Settings box
// (status, first set, reset after Windows Hello) and the app's own phrase window (approve one lane).
//
// PURE (no Electron import): main.js injects the trusted-sender gate and the safe phrase
// (composer/safe-phrase.js), so this is unit-testable in plain node (safe-phrase-ipc.test.js).
// Every channel runs the sender gate first, so only Mako's own entry document can reach it (never
// a pane, a frame or a web page). Nothing typed is ever logged or sent back: an answer is the core's
// fixed code and reason, and a refusal here is fixed text.
//
//   safe-phrase-status          -> { ok, state, set, usable, reason, lockedUntil, triesLeft }
//   safe-phrase-set   (p, c)    -> the first phrase; refused once one is set (needs Hello)
//   safe-phrase-reset (p, c)    -> a new phrase after Windows Hello
//   safe-phrase-approve (scope, p) -> one lane's approval: scope { kind: 'start', plan_id, lane_id }
//                                  or { kind: 'restart', task_id, lane_id }, or for a failed
//                                  lane's re-brief { kind: 'rebrief', plan_id, lane_id, brief_id },
//                                  only while that text is the one the lane waits with; briefApproved
//                                  then has the app send it

const MAX_INPUT_CHARS = 1024;

function createSafePhraseIpc(deps) {
  const d = deps || {};
  for (const name of ['assessSender', 'getSafePhrase', 'logRefusal', 'briefWaits', 'briefApproved']) {
    if (typeof d[name] !== 'function') throw new Error(`safe-phrase-ipc: ${name} must be a function.`);
  }

  function refuse(what, reason) {
    d.logRefusal(`[safe-phrase] ${what} refused: ${reason}`);
    return { ok: false, code: 'refused', reason };
  }
  const isText = (v) => typeof v === 'string' && v.length <= MAX_INPUT_CHARS;

  function core(what) {
    try {
      const s = d.getSafePhrase();
      if (!s) return { refusal: refuse(what, 'the safe phrase is not ready yet (Mako is still starting)') };
      return { s };
    } catch (e) {
      // A bounded reason only (an error code or a fixed phrase from main.js), never an error message.
      const why = e && typeof e.reason === 'string' && /^[A-Za-z0-9 _-]{1,40}$/.test(e.reason) ? ` (${e.reason})` : '';
      return { refusal: refuse(what, `the safe phrase could not be opened at start-up${why}; restart Mako, and see Logs`) };
    }
  }

  // The core never throws on a typed value; anything it does throw is turned into a fixed refusal,
  // so no error message (which might quote input) reaches the renderer or the log.
  async function guarded(what, fn) {
    try { return await fn(); } catch { return refuse(what, 'the safe-phrase check failed'); }
  }

  function handleStatus(event) {
    const g = d.assessSender(event);
    if (!g.ok) return refuse('status', g.reason);
    const c = core('status');
    if (c.refusal) return c.refusal;
    try { return { ok: true, ...c.s.status() }; } catch { return refuse('status', 'the safe-phrase status could not be read'); }
  }

  async function handleSet(event, phrase, confirm) {
    const g = d.assessSender(event);
    if (!g.ok) return refuse('set', g.reason);
    if (!isText(phrase) || !isText(confirm)) return refuse('set', 'the phrase must be text');
    const c = core('set');
    if (c.refusal) return c.refusal;
    return guarded('set', () => c.s.setPhrase(phrase, confirm));
  }

  async function handleReset(event, phrase, confirm) {
    const g = d.assessSender(event);
    if (!g.ok) return refuse('reset', g.reason);
    if (!isText(phrase) || !isText(confirm)) return refuse('reset', 'the phrase must be text');
    const c = core('reset');
    if (c.refusal) return c.refusal;
    return guarded('reset', () => c.s.resetWithHello(phrase, confirm));
  }

  async function handleApprove(event, scope, phrase) {
    const g = d.assessSender(event);
    if (!g.ok) return refuse('approval', g.reason);
    if (!isText(phrase)) return refuse('approval', 'the phrase must be text');
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return refuse('approval', 'the approval must name one lane');
    // Only the scope's own fields go on: a renderer can't add anything the core would read.
    const clean = { kind: scope.kind, plan_id: scope.plan_id, task_id: scope.task_id, lane_id: scope.lane_id, brief_id: scope.brief_id };
    const c = core('approval');
    if (c.refusal) return c.refusal;
    return guarded('approval', async () => {
      if (clean.kind !== 'rebrief') return c.s.approve(clean, phrase);
      // The Composer may write another brief before or while the phrase is checked (scrypt is slow).
      const changed = () => ({ ...refuse('approval', 'the brief that waits is not the one that was shown'), code: 'brief_changed' });
      if (d.briefWaits(clean) !== true) return changed();
      const r = await c.s.approve(clean, phrase);
      if (!r.ok) return r;
      if (d.briefWaits(clean) === true) { d.briefApproved({ plan_id: clean.plan_id, lane_id: clean.lane_id, brief_id: clean.brief_id }); return r; }
      c.s.use(clean);
      return changed();
    });
  }

  return { handleStatus, handleSet, handleReset, handleApprove };
}

module.exports = { createSafePhraseIpc, MAX_INPUT_CHARS };
