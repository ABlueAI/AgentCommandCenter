'use strict';

// S76: the six-call provider adapter (re-scout item 1; contracts.js "The six-call provider
// adapter"): the Claude half in full, and Codex `start`; S83 the rest of Codex's review lane (whose
// restart is a fresh run of the read-only review, #656).
//
// Every call that has a side effect writes its intent to the event log FIRST and does nothing if that
// write fails (docs/COMPOSER-V1.md "V5": intent first). The adapter decides nothing about tiers,
// models, lanes or authority: those are the dispatch server's checks (S77) and the launcher's
// existing guards, which run inside `launch` (except the Codex review lane's own launch-line checks,
// S83: its model, effort and paths, below). It never kills a process: `interrupt` sends Esc only,
// and there is no other call (assertAdapter refuses an adapter with a `kill`).
//
// Its dependencies are passed in, so the tests drive it without Electron or a real pane:
//   log           the event log (event-log.js), already read back
//   records       the read-back's records, to know earlier tasks' panes and sessions after a restart
//   launch(req)   starts a pane through the app's launcher and its guards; resolves
//                 { ok: true, pane_id, session_id? } or { ok: false, reason }.
//                 req: { provider, repo, model, effort, tier, role, task_id, lane_id, session_id,
//                 resume }. For Claude, `session_id` is minted here and passed to `--session-id` (or
//                 `--resume` when `resume` is true), the S08/S09 path.
//   write(pane_id, data)  the PTY write path; returns { ok: true } or { ok: false, reason }
//   status(pane_id)       the pane's PaneStatus from pane-status, or null when no such pane runs
//   lastMessage(pane_id)  the Stop hook's last_assistant_message for the pane, or undefined
//   readReceipt(pane_id)  optional (S78): receipt-store.js read(), already checked; when given it is
//                         used instead of lastMessage
//   claimCheck(pane_id, receipt)  optional (S91, V4c): the receipt against git and CI
//                         (claim-check.js compareReceipt); when given, every "ok" receipt carries its
//                         answer as claim_check. A throw or a malformed answer is "not_checked" with
//                         the reason, never a match.
//   laneTokens(session_id)  optional (S80, V14 "Metrics"): the tokens the lane's session has used so
//                         far, or null when they can't be read; put on the receipt's log record only
//   mintSessionId()       a new lower-case UUID (crypto.randomUUID in the app)
//   fencedRoles           Set of fenced role names (main.js FENCED_ROLES)
//   isPaused()            true while Pause all is on (then nothing is resumed); a throw or any
//                         answer but false counts as paused, so a broken check holds work
//   phraseCheckAvailable() optional: true once S79's safe-phrase check exists and works; missing,
//                         a throw or any answer but true refuses every Tier 3 resume
//   usePhraseApproval({ task_id, lane_id })  S79's: true, once, when Blue typed the phrase for a
//                         restart of this task's lane (used up by this call); missing, a throw or
//                         any answer but true refuses the Tier 3 resume. An approval for a start, or
//                         for another lane, never passes it.

const { sliceWhole } = require('../slice-whole');
const { schemas, describeIssues, parseReceiptMessage, assertAdapter, REFUSAL_CODES } = require('./contracts');
const { foldTasks, restartDecision } = require('./recovery');
const codexReview = require('./codex-review');

const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';
const ESC = '\u001b';
const TYPED_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
const MAX_SEND_CHARS = 8000;

class AdapterError extends Error {
  constructor(code, detail) {
    // The detail leads, so a failure is named by what actually went wrong (a log that can't be
    // written, a failed PTY write), not only by the closed refusal code's generic text.
    const base = REFUSAL_CODES[code] || code;
    super(detail ? `${detail} [${code}: ${base}]` : base);
    this.name = 'AdapterError';
    this.code = code;
    this.detail = detail || null;
  }
}

// Issue #851: a failed PTY write on a pane this adapter started. If the pane has closed (status
// answers nothing, or "gone"), the refusal stays unknown_pane, as before. If it is still open, the
// write itself failed: pty_write_failed, so Blue and the Composer never read a live lane as gone. A
// status that can't be read is not taken as "closed": the refusal is pty_write_failed and says so.
function writeFailure(deps, paneId, res) {
  const why = `the write failed: ${(res && res.reason) || 'no answer'}`;
  let live;
  try { live = deps.status(paneId); } catch (e) {
    return new AdapterError('pty_write_failed', `${why}; the pane's state could not be read either (${e && e.message ? e.message : String(e)})`);
  }
  if (live === null || live === undefined || (typeof live === 'object' && live.state === 'gone')) {
    return new AdapterError('unknown_pane', `${why}; the pane has closed`);
  }
  return new AdapterError('pty_write_failed', why);
}

function need(deps, names) {
  const missing = names.filter((n) => typeof deps[n] !== 'function');
  if (missing.length) throw new TypeError(`adapter dependencies missing: ${missing.join(', ')}`);
}

function createTaskBook(records) {
  // Lanes come from the log's fold (so resume works after a restart) plus everything this adapter
  // starts. Panes come ONLY from launches this adapter instance made: pane ids restart at each Mako
  // launch, so an old run's pane id must never let send or interrupt reach a pane of this run.
  const { tasks } = foldTasks(records || []);
  const byPane = new Map();
  const byLane = new Map();
  for (const t of tasks.values()) byLane.set(`${t.task_id}\u0000${t.lane_id}`, t);
  return {
    pane: (id) => byPane.get(id),
    lane: (taskId, laneId) => byLane.get(`${taskId}\u0000${laneId}`),
    put(t) {
      byLane.set(`${t.task_id}\u0000${t.lane_id}`, t);
      if (t.pane_id) byPane.set(t.pane_id, t);
    },
  };
}

function common(deps, provider) {
  if (!deps || typeof deps !== 'object') throw new TypeError('adapter dependencies missing');
  if (!deps.log || typeof deps.log.append !== 'function') throw new TypeError('adapter needs the event log');
  // status and isPaused are required for both providers: a resume must see whether the old pane
  // still runs and whether Pause all is on, and a missing hook must never read as "no" (fail closed).
  need(deps, ['launch', 'status', 'isPaused']);
  const fenced = deps.fencedRoles instanceof Set ? deps.fencedRoles : new Set();
  const book = createTaskBook(deps.records);

  function logOrRefuse(event) {
    const res = deps.log.append(event);
    if (!res || res.ok !== true) throw new AdapterError('launcher_guard_denied', `nothing was started: the intent could not be recorded in the event log (${(res && res.reason) || 'no answer from the event log'})`);
    return res.record;
  }

  // One start or resume per lane at a time: a second call while the first waits for its launch
  // (a double click on Restart, or Restart and Resume all together) is refused, so two panes never
  // run the same lane or session.
  const inFlight = new Set();
  async function once(t, fn) {
    const key = `${t.task_id}\u0000${t.lane_id}`;
    if (inFlight.has(key)) throw new AdapterError('lane_conflict', 'a start or resume of this lane is already under way');
    inFlight.add(key);
    try { return await fn(); } finally { inFlight.delete(key); }
  }
  // After the side effect, a state record that fails to write is reported but doesn't undo it.
  function logAfter(event, onFail) {
    const res = deps.log.append(event);
    if (!res || res.ok !== true) onFail((res && res.reason) || 'no answer from the event log');
  }

  // A receipt record (worker C item 6): written from the result the Composer gets, after LLM Guard's
  // check (guard.js passes it in as opts.vet), so held words never reach the log; and not written
  // again while it is the same as the last one for that pane (the lane watch reads every 5 seconds),
  // until newTurn(pane) (a brief sent). A failed write is reported and tried again at the next read.
  const lastReceipt = new Map();
  function receiptEvent(paneId, out) {
    return { kind: 'receipt', pane_id: paneId, receipt_state: out.receipt_state,
      ...(out.receipt_state === 'ok' ? { receipt: out.receipt } : {}),
      ...(out.receipt_state === 'unreadable' ? { reason: sliceWhole(String(out.reason), 300) } : {}) };
  }
  function writeReceipt(paneId, key, event, warnings) {
    let res;
    try { res = deps.log.append(event); } catch (e) { res = { ok: false, reason: `the event log threw: ${e && e.message ? e.message : String(e)}` }; }
    if (!res || res.ok !== true) { warnings.push(`receipt not recorded: ${(res && res.reason) || 'no answer from the event log'}`); return; }
    lastReceipt.set(paneId, key);
  }
  // countTokens: optional (V14 "Metrics"), asked only for a record about to be written; null means it
  // can't be told, and the record goes without. While it counts, the record waits in `counting`: the same
  // receipt read again adds nothing, and flushReceipt() writes it at once, uncounted, before anything
  // newer for that pane (a brief, another receipt), so the log keeps its order.
  const counting = new Map();
  const flushReceipt = (paneId) => { const p = counting.get(paneId); if (p) p.write(null); };
  async function logReceipt(paneId, out, warnings, countTokens) {
    const event = receiptEvent(paneId, out);
    const key = JSON.stringify(event);
    if (counting.has(paneId) && counting.get(paneId).key === key) return;
    flushReceipt(paneId);
    if (lastReceipt.get(paneId) === key) return;
    if (!countTokens) { writeReceipt(paneId, key, event, warnings); return; }
    await new Promise((resolve) => {
      const p = { key, write(n) {
        if (counting.get(paneId) !== p) return;
        counting.delete(paneId);
        writeReceipt(paneId, key, n === null ? event : { ...event, tokens: n }, warnings);
        resolve();
      } };
      counting.set(paneId, p);
      const failed = () => { if (counting.get(paneId) === p) warnings.push('the tokens could not be counted'); p.write(null); };
      Promise.resolve().then(countTokens).then((n) => (n === null || (Number.isSafeInteger(n) && n > 0) ? p.write(n) : failed()), failed);
    });
  }
  const newTurn = (paneId) => { lastReceipt.delete(paneId); };
  async function vetted(out, opts) {
    return opts && typeof opts.vet === 'function' ? opts.vet(out) : out;
  }

  // accept(res): optional (S83); a reason when the launcher's answer doesn't confirm what was asked.
  async function launchAndRecord(t, req, accept) {
    let res;
    try { res = await deps.launch(req); }
    catch (e) { res = { ok: false, reason: `the launcher threw: ${e && e.message ? e.message : String(e)}` }; }
    const paneOk = res && schemas.Id.safeParse(res.pane_id).success;
    if (!res || res.ok !== true || !paneOk) {
      // A launcher that said ok but gave no usable pane id may still have started a pane.
      const reason = res && res.ok === true
        ? 'the launcher answered ok without a valid pane id: a pane may be running that Mako does not track; check the open panes'
        : (res && res.reason) || 'the launcher gave no pane';
      let detail = reason;
      logAfter({ kind: 'refusal', tool: 'start_pane', code: 'launcher_guard_denied', message: sliceWhole(`${REFUSAL_CODES.launcher_guard_denied} (${reason})`, 500) },
        (why) => { detail = `${reason}; refusal not recorded: ${why}`; });
      throw new AdapterError('launcher_guard_denied', detail);
    }
    const notAccepted = typeof accept === 'function' ? accept(res) : null;
    if (notAccepted) {
      // A pane runs, but not what was asked: recorded (so recovery and the card see it) and refused.
      Object.assign(t, { pane_id: res.pane_id, session_id: null, last_state: 'starting', ever_ran: true, review: null });
      book.put(t);
      let detail = `pane ${res.pane_id} started, but ${notAccepted}; a pane may be running that is not the read-only review: check the open panes`;
      logAfter({ kind: 'state', task_id: t.task_id, lane_id: t.lane_id, pane_id: res.pane_id, to: 'starting', reason: sliceWhole(notAccepted, 300) },
        (why) => { detail += `; state not recorded: ${why}`; });
      throw new AdapterError('launcher_guard_denied', detail);
    }
    const warnings = [];
    if (res.session_id !== undefined && !schemas.SessionId.safeParse(res.session_id).success) {
      // The pane runs: record it (so recovery and the card see it), but without the bad session id,
      // and refuse visibly. The task can't be resumed until a valid session is on record.
      // The pane ran (recovery's fold says so too, from the state record below), so a later restart
      // is a resume that has no session to name, and is refused rather than started fresh.
      Object.assign(t, { pane_id: res.pane_id, session_id: provider === 'codex' ? null : t.session_id, last_state: 'starting', ever_ran: true });
      book.put(t);
      let detail = `pane ${res.pane_id} started, but the launcher answered a malformed session id; the pane is recorded and can't be resumed`;
      logAfter({ kind: 'state', task_id: t.task_id, lane_id: t.lane_id, pane_id: res.pane_id, to: 'starting', reason: 'malformed session id from the launcher' },
        (why) => { detail += `; state not recorded: ${why}`; });
      throw new AdapterError('launcher_guard_denied', detail);
    }
    const sessionId = res.session_id !== undefined ? res.session_id : (req.session_id || null);
    Object.assign(t, { pane_id: res.pane_id, session_id: sessionId, last_state: 'starting', ever_ran: true });
    book.put(t);
    logAfter({ kind: 'state', task_id: t.task_id, lane_id: t.lane_id, pane_id: res.pane_id, to: 'starting',
      ...(provider === 'codex' && sessionId ? { session_id: sessionId } : {}) },
    (reason) => warnings.push(`state not recorded: ${reason}`));
    return { pane_id: res.pane_id, session_id: sessionId, ...(warnings.length ? { warnings } : {}) };
  }

  function parseSpec(spec) {
    const parsed = schemas.AdapterStartSpec.safeParse(spec);
    if (!parsed.success) throw new AdapterError('invalid_arguments', describeIssues(parsed.error));
    if (parsed.data.provider !== provider) throw new AdapterError('invalid_arguments', `provider is ${parsed.data.provider}, this is the ${provider} adapter`);
    return parsed.data;
  }

  // resume(target, approval): target is { task_id, lane_id } (a recovery card row, for example).
  // approval is { approval: 'start' | 'phrase' | null, paused, auto }: the same tier rules as the
  // recovery card (recovery.js restartDecision) are checked again here. Whether the phrase check
  // exists comes only from deps.phraseCheckAvailable, and Pause all from deps.isPaused; a caller's
  // own `phraseCheck` is ignored.
  // relaunch(t): optional (#656): for a lane whose restart is a fresh run of the same line rather than
  // a session resume (the Codex review lane). Called after the intent is written; it returns
  // { fields, req, accept }: what to keep on the task, the launch request and its accept check.
  // precheck(t): optional, with relaunch: a check that can refuse the restart before Blue's typed
  // safe phrase is used up (a Tier 3 restart refused for another reason leaves it unused). It throws
  // an AdapterError to refuse; relaunch may still refuse later, inside the lane's lock.
  async function resume(target, approval, relaunch, precheck) {
    if (!target || typeof target !== 'object') throw new AdapterError('invalid_arguments', 'resume needs a task_id and lane_id');
    const t = book.lane(target.task_id, target.lane_id);
    if (!t) throw new AdapterError('unknown_plan', 'no such task in the event log');
    if (t.provider !== provider) throw new AdapterError('invalid_arguments', `the task runs on ${t.provider}`);
    if (t.role && fenced.has(t.role)) throw new AdapterError('launcher_guard_denied', `fenced role "${t.role}" is never resumed`);
    const a = approval && typeof approval === 'object' ? approval : {};
    // Whether Pause all is on and whether the safe-phrase check exists come from the app's own hooks,
    // never from the caller. `approval` ('start' or 'phrase') is the caller's word that Blue gave it:
    // S77 and S79 are the ones that check that word; this re-check only stops a caller that skips
    // asking at all.
    let paused;
    try { paused = deps.isPaused() !== false; } catch { paused = true; }
    let phraseCheck = false;
    if (typeof deps.phraseCheckAvailable === 'function') {
      try { phraseCheck = deps.phraseCheckAvailable() === true; } catch { phraseCheck = false; }
    }
    const gate = restartDecision(t, { fencedRoles: fenced, approval: a.approval || null,
      phraseCheck, auto: a.auto === true, paused: paused || a.paused === true });
    if (!gate.ok) throw new AdapterError(gate.code, gate.reason);
    // A lane restarted as a fresh run (relaunch, #656) needs no session. Otherwise a Codex task that no
    // pane ever ran has no session id, because Codex makes one only once it starts: it starts fresh. A
    // task whose pane ran but whose session id never arrived is refused: starting it fresh would drop
    // that session's work without saying so.
    const freshCodex = typeof relaunch === 'function' || (provider === 'codex' && t.ever_ran !== true);
    if (!t.session_id && !freshCodex) throw new AdapterError('launcher_guard_denied', 'no session on record to resume');
    if (!t.repo) throw new AdapterError('unknown_repo', 'no repository on record to resume in');
    // The old pane is checked only if this run started it: an old run's pane id may now belong to
    // another pane.
    if (t.pane_id && book.pane(t.pane_id) === t) {
      const live = deps.status(t.pane_id);
      if (live && live.state !== 'gone') throw new AdapterError('launcher_guard_denied', 'the task\'s pane is still running');
    }
    if (typeof precheck === 'function') precheck(t);
    // S79: "phrase" is the caller's word; the app's own phrase check says whether Blue typed it for
    // a restart of this very lane, and uses that approval up. Checked after the refusals above, so a
    // restart refused for another reason leaves Blue's typed approval unused.
    if (t.tier === 3) {
      let used = false;
      if (typeof deps.usePhraseApproval === 'function') {
        try { used = deps.usePhraseApproval({ task_id: t.task_id, lane_id: t.lane_id }) === true; } catch (e) {
          throw new AdapterError('phrase_check_unavailable', `the safe-phrase check failed${e && typeof e.code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(e.code) ? ` [${e.code}]` : ''}`);
        }
      }
      if (!used) throw new AdapterError('tier_needs_phrase', `lane ${t.lane_id} is Tier 3: a restart waits for the safe phrase, typed for this restart`);
    }
    return once(t, async () => {
    // A session that no pane ever ran (a Claude start killed before its launch) is started with the
    // same id (--session-id), because Claude Code never created it and --resume would fail. A Codex
    // task that never ran starts fresh with no session id: Codex makes its own.
    const resumeIt = t.ever_ran === true;
    logOrRefuse({ kind: 'intent', action: 'resume', task_id: t.task_id, lane_id: t.lane_id,
      // The old pane is named only if this run started it: an earlier run's pane id may be handed
      // out again (to this very resume), and recovery leaves the named pane's records out.
      ...(t.pane_id && book.pane(t.pane_id) === t ? { pane_id: t.pane_id } : {}), provider, model: t.model, effort: t.effort, tier: t.tier,
      ...(t.session_id ? { session_id: t.session_id } : {}), ...(t.role ? { role: t.role } : {}), ...(t.repo ? { repo: t.repo } : {}) });
    const next = { ...t };
    if (typeof relaunch === 'function') {
      const run = await relaunch(t);
      Object.assign(next, run.fields || {});
      const res = await launchAndRecord(next, run.req, run.accept);
      // A notice relaunch gives (the Codex lane's "can't tell" about its last run) goes with the answer.
      if (Array.isArray(run.warnings) && run.warnings.length) res.warnings = [...run.warnings, ...(res.warnings || [])];
      return res;
    }
    return launchAndRecord(next, { provider, repo: t.repo, model: t.model, effort: t.effort,
      tier: t.tier, role: t.role, task_id: t.task_id, lane_id: t.lane_id, session_id: t.session_id || null, resume: resumeIt });
    });
  }

  return { book, fenced, logOrRefuse, logAfter, logReceipt, flushReceipt, newTurn, vetted, launchAndRecord, parseSpec, resume, once };
}

// S91: the claim check's answer for a receipt, checked against its contract. A throw or an answer
// that doesn't fit is "not_checked" with the reason: never read as a match.
async function claimCheckOf(check, paneId, receipt) {
  const notChecked = (why) => ({ state: 'not_checked', mismatches: [], not_checked: [sliceWhole(String(why), 300)] });
  let answer;
  try { answer = await check(paneId, receipt); } catch (e) {
    return notChecked(`claim check failed: ${e && e.message ? e.message : String(e)}`);
  }
  const parsed = schemas.ClaimCheck.safeParse(answer);
  if (!parsed.success) return notChecked(`claim check gave a malformed answer: ${describeIssues(parsed.error)}`);
  return parsed.data;
}

/** createClaudeAdapter(deps) -> the six calls for Claude Code panes. */
function createClaudeAdapter(deps) {
  const c = common(deps, 'claude');
  need(deps, ['write', 'mintSessionId']);
  if (typeof deps.readReceipt !== 'function') need(deps, ['lastMessage']);

  function taskFor(paneId) {
    if (!schemas.Id.safeParse(paneId).success) throw new AdapterError('invalid_arguments', 'not a pane id');
    const t = c.book.pane(paneId);
    if (!t) throw new AdapterError('unknown_pane');
    return t;
  }
  function intentFor(t, action, extra) {
    return { kind: 'intent', action, task_id: t.task_id, lane_id: t.lane_id, pane_id: t.pane_id,
      provider: 'claude', model: t.model, effort: t.effort, tier: t.tier, ...(t.role ? { role: t.role } : {}), ...(extra || {}) };
  }
  function writeOrThrow(paneId, data) {
    let res;
    try { res = deps.write(paneId, data); }
    catch (e) { res = { ok: false, reason: e && e.message ? e.message : String(e) }; }
    if (!res || res.ok !== true) throw writeFailure(deps, paneId, res);
  }

  const adapter = {
    async start(spec) {
      const s = c.parseSpec(spec);
      const sessionId = deps.mintSessionId();
      if (!schemas.SessionId.safeParse(sessionId).success) throw new AdapterError('launcher_guard_denied', 'the minted session id is not a lower-case UUID');
      return c.once(s, async () => {
        c.logOrRefuse({ kind: 'intent', action: 'start', task_id: s.task_id, lane_id: s.lane_id, provider: 'claude',
          model: s.model, effort: s.effort, tier: s.tier, session_id: sessionId, repo: s.repo, ...(s.role ? { role: s.role } : {}) });
        const t = { ...s, pane_id: null, session_id: sessionId, last_state: null, ever_ran: false };
        c.book.put(t);
        return c.launchAndRecord(t, { ...s, role: s.role || null, session_id: sessionId, resume: false });
      });
    },

    // Types text into the pane as one bracketed paste and presses Enter. S77 puts the checked send
    // path on top (refuse while the pane waits on Blue, confirm the submit, retries).
    async send(paneId, text) {
      const t = taskFor(paneId);
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_SEND_CHARS) throw new AdapterError('invalid_arguments', `text must be 1 to ${MAX_SEND_CHARS} characters`);
      if (TYPED_CONTROL.test(text)) throw new AdapterError('invalid_arguments', 'text holds a control character');
      const brief = schemas.EventRecord.safeParse({ v: 1, seq: 1, at: '2026-01-01T00:00:00Z', ...intentFor(t, 'send', { brief: text }) }).success;
      c.flushReceipt(paneId);
      c.logOrRefuse(intentFor(t, 'send', brief ? { brief: text } : {}));
      c.newTurn(paneId);
      writeOrThrow(paneId, PASTE_START + text + PASTE_END + '\r');
      return { pane_id: paneId, delivery: 'delivered' };
    },

    async status(paneId) {
      taskFor(paneId);
      const st = deps.status(paneId);
      if (st === null || st === undefined) {
        // No such pane runs: answer the contract's own "gone" state, never an empty status.
        const t = c.book.pane(paneId);
        return { pane_id: paneId, state: 'gone', since: new Date().toISOString(), model: t.model, effort: t.effort, tier: t.tier, reason: 'no pane with this id is running' };
      }
      const parsed = schemas.PaneStatus.safeParse(st);
      if (!parsed.success) throw new AdapterError('unknown_pane', `the pane status is malformed: ${describeIssues(parsed.error)}`);
      return parsed.data;
    },

    // opts.vet(result): LLM Guard's check (guard.js), run before the record is written.
    async receipt(paneId, opts) {
      const t = taskFor(paneId);
      // S78: readReceipt (receipt-store.js) reads the worker's Stop-hook record and checks it;
      // without it, lastMessage is the hook's message as text.
      const r = typeof deps.readReceipt === 'function' ? deps.readReceipt(paneId) : parseReceiptMessage(deps.lastMessage(paneId));
      const check = r.state === 'ok' && typeof deps.claimCheck === 'function' ? await claimCheckOf(deps.claimCheck, paneId, r.receipt) : null;
      const out = await c.vetted({ pane_id: paneId, receipt_state: r.state, ...(r.state === 'ok' ? { receipt: r.receipt } : {}),
        ...(r.state === 'unreadable' ? { reason: r.reason } : {}), ...(check ? { claim_check: check } : {}),
        ...(r.why ? { why: r.why } : {}) }, opts);
      const warnings = [...((out && out.warnings) || [])];
      await c.logReceipt(paneId, out, warnings,
        typeof deps.laneTokens === 'function' && t.session_id ? () => deps.laneTokens(t.session_id) : null);
      return { ...out, ...(warnings.length ? { warnings } : {}) };
    },

    resume: c.resume,

    // Esc only: the current step stops and the session stays. Never a kill.
    async interrupt(paneId) {
      const t = taskFor(paneId);
      c.logOrRefuse(intentFor(t, 'interrupt'));
      writeOrThrow(paneId, ESC);
      return { pane_id: paneId, sent: 'esc' };
    },
  };
  return assertAdapter(adapter, 'Claude adapter');
}

/** createCodexAdapter(deps) -> the six calls for Codex panes: the read-only review lane (S83). */
// In v1 every Codex lane is the review lane (docs/COMPOSER-V1.md "V6"; dispatch-policy codexLane):
// `codex exec --sandbox read-only --output-last-message <file>`, briefed once when it starts, done
// when the process ends. Besides the common dependencies it takes:
//   write(pane_id, data)   the PTY write path (Esc for interrupt)
//   review                 codex-review.js createReviewFiles({ root }): prepare(), ended(), read(),
//                          lastBrief() (a restart re-runs the lane's last brief, #656)
//   codexVersion()         the installed Codex CLI's version ("0.142.3"), or a promise of it; the
//                          lane is pinned to it, so it is read at each start, never cached
//   launch(req)            as for Claude, and for a review lane it must run req.codex_review.command
//                          and answer codex_review: true; any other answer is refused (fail closed)
//   worktreeState(lane)    #658: the lane's worktree state, claim-check.js readWorktreeState() for
//                          the folder of { repo, task_id, lane_id } (the same identifiers the launch
//                          request carries: a repo name alone can't pick one task's worktree)
//   now()                  optional clock
// `status(pane_id)` here only says whether the pane is still open (null when it is gone): Codex has
// no pane-status hooks, so the state comes from the exit file the launch line writes.
function createCodexAdapter(deps) {
  const c = common(deps, 'codex');
  need(deps, ['write', 'codexVersion', 'worktreeState']);
  const rv = deps.review;
  if (!rv || typeof rv.prepare !== 'function' || typeof rv.ended !== 'function' || typeof rv.read !== 'function'
    || typeof rv.lastBrief !== 'function') {
    throw new TypeError('the Codex adapter needs the review lane\'s files (codex-review.js createReviewFiles)');
  }
  const now = typeof deps.now === 'function' ? deps.now : () => new Date();
  const iso = () => now().toISOString().replace(/\.\d{3}Z$/, 'Z');

  function taskFor(paneId) {
    if (!schemas.Id.safeParse(paneId).success) throw new AdapterError('invalid_arguments', 'not a pane id');
    const t = c.book.pane(paneId);
    if (!t) throw new AdapterError('unknown_pane');
    return t;
  }
  // A refusal after the intent was written: recorded, then thrown, so a start that never launched
  // is in the log with its reason.
  function refuseStart(reason) {
    let detail = reason;
    c.logAfter({ kind: 'refusal', tool: 'start_pane', code: 'launcher_guard_denied', message: sliceWhole(`${REFUSAL_CODES.launcher_guard_denied} (${reason})`, 500) },
      (why) => { detail = `${reason}; refusal not recorded: ${why}`; });
    throw new AdapterError('launcher_guard_denied', detail);
  }
  const err = (e) => sliceWhole(e && e.message ? e.message : String(e), 200);
  // A fresh run of the review: its own run folder with the brief, the launch line, and the check
  // that the launcher ran it. Called after the intent is written; refusals are recorded.
  function reviewRun(s, brief, before) {
    let files;
    let line;
    try { files = rv.prepare({ task_id: s.task_id, lane_id: s.lane_id, brief }); } catch (e) { refuseStart(`the review brief could not be written: ${err(e)}`); }
    try { line = codexReview.reviewCommand({ model: s.model, effort: s.effort, briefFile: files.brief_file, outputFile: files.output_file, exitFile: files.exit_file }); } catch (e) { refuseStart(`the review lane's launch line was refused: ${err(e)}`); }
    return {
      fields: { review: files, worktree_before: before, worktree_check: undefined },
      req: { provider: 'codex', repo: s.repo, model: s.model, effort: s.effort, tier: s.tier, role: s.role || null, task_id: s.task_id, lane_id: s.lane_id,
        session_id: null, resume: false, codex_review: { command: line.command, brief_file: files.brief_file, output_file: files.output_file, exit_file: files.exit_file } },
      accept: (res) => (res.codex_review === true ? null : 'the launcher did not confirm it ran the review lane\'s command'),
    };
  }
  async function pinned() {
    let version;
    try { version = await deps.codexVersion(); } catch (e) { throw new AdapterError('launcher_guard_denied', `the Codex CLI's version could not be read: ${err(e)}`); }
    const pin = codexReview.checkPin(version);
    if (pin) throw new AdapterError('launcher_guard_denied', pin);
  }
  // #658: the worktree's state (claim-check.js readWorktreeState, through deps.worktreeState({ repo,
  // task_id, lane_id }), which the app wires to that lane's own worktree folder) just before the
  // review starts, so receipt() can check that a read-only review left it unchanged. A state that
  // can't be read refuses the start.
  async function worktreeNow(x) {
    let st;
    try { st = await deps.worktreeState({ repo: x.repo, task_id: x.task_id, lane_id: x.lane_id }); } catch (e) { return { reason: err(e) }; }
    if (!st || st.state !== 'ok' || typeof st.fingerprint !== 'string' || typeof st.gitdir !== 'string' || !st.paths || typeof st.paths !== 'object') {
      return { reason: sliceWhole((st && st.reason) || 'no answer', 200) };
    }
    return { state: st };
  }
  const BEFORE_UNREADABLE = 'the worktree\'s state could not be read before the review, so Mako could not check afterwards that the read-only review left it unchanged';
  // The pane is closed: no answer, or a status that says gone.
  const isGone = (live) => live === null || live === undefined || (typeof live === 'object' && live.state === 'gone');

  const adapter = {
    // opts.brief: the review brief (codex-review.js buildReviewBrief), built by the dispatch core
    // from the lane on the plan card. It goes into a file in Mako's review folder; the command line
    // only names that file.
    async start(spec, opts) {
      const s = c.parseSpec(spec);
      const brief = opts && opts.brief;
      if (typeof brief !== 'string' || brief.length === 0 || brief.length > codexReview.MAX_BRIEF_CHARS) {
        throw new AdapterError('invalid_arguments', `a Codex review lane needs its brief (1 to ${codexReview.MAX_BRIEF_CHARS} characters) when it starts`);
      }
      // The lane's lock is taken first, so two overlapping starts can't both pass the version lookup
      // and launch (Codex's review of e1beb8a); the pin (V6) and the launch line's own checks still
      // run before anything is recorded or written.
      return c.once(s, async () => {
        await pinned();
        const before = await worktreeNow(s);
        if (before.reason) throw new AdapterError('launcher_guard_denied', `${BEFORE_UNREADABLE}: ${before.reason}`);
        // The version lookup and the worktree read may wait: Pause all pressed meanwhile stops the start before anything is
        // recorded or launched (the dispatch core checked it before this call; its pane isn't known yet,
        // so Pause all couldn't reach it). A check that throws or gives no clear answer holds it.
        let paused;
        try { paused = deps.isPaused() !== false; } catch { paused = true; }
        if (paused) throw new AdapterError('paused', 'Pause all is on: the Codex review lane was not started');
        c.logOrRefuse({ kind: 'intent', action: 'start', task_id: s.task_id, lane_id: s.lane_id, provider: 'codex',
          model: s.model, effort: s.effort, tier: s.tier, repo: s.repo, ...(s.role ? { role: s.role } : {}) });
        const run = reviewRun(s, brief, before.state);
        const t = { ...s, pane_id: null, session_id: null, last_state: null, ever_ran: false, review: run.fields.review, worktree_before: before.state, since: iso() };
        c.book.put(t);
        return c.launchAndRecord(t, run.req, run.accept);
      });
    },

    // `codex exec` takes its brief when it starts and ends by itself: nothing is typed into it.
    async send(paneId) {
      taskFor(paneId);
      throw new AdapterError('lane_runs_once', 'a Codex review lane runs once with the brief it started with; start a new review lane for another brief');
    },

    // working while Codex runs; turn_ended once its exit file exists (the pane stays open for Blue to
    // read); gone once the pane is closed.
    async status(paneId) {
      const t = taskFor(paneId);
      const base = { pane_id: paneId, model: t.model, effort: t.effort, tier: t.tier };
      let live;
      try { live = deps.status(paneId); } catch (e) { throw new AdapterError('unknown_pane', `the pane's state could not be read: ${err(e)}`); }
      let state;
      let reason;
      if (isGone(live)) { state = 'gone'; reason = 'the pane is closed'; }
      else if (!t.review) { state = 'working'; reason = 'not a confirmed review pane: Mako has no exit file for it, so read the pane'; }
      else {
        let ended;
        try { ended = rv.ended(t.review) === true; } catch (e) { throw new AdapterError('unknown_pane', `the review's exit file could not be checked: ${err(e)}`); }
        state = ended ? 'turn_ended' : 'working';
        if (ended) reason = 'codex exec has ended';
      }
      const warnings = [];
      if (t.last_state !== state) {
        t.last_state = state;
        t.since = iso();
        // The end is recorded, so after a restart recovery folds a finished review as ended, not
        // as running (Codex has no pane-status hooks to record it).
        if (state === 'turn_ended' || state === 'gone') {
          c.logAfter({ kind: 'state', task_id: t.task_id, lane_id: t.lane_id, pane_id: paneId, to: state, ...(reason ? { reason } : {}) },
            (why) => warnings.push(`state not recorded: ${why}`));
        }
      }
      if (warnings.length) reason = sliceWhole(`${reason || state}; ${warnings.join('; ')}`, 300);
      return { ...base, state, since: t.since || iso(), ...(reason ? { reason } : {}) };
    },

    // The output file is the lane's receipt (V6). review_card is the findings card for the brain tab
    // (the dispatch core passes it to Blue and never to the Composer).
    async receipt(paneId, opts) {
      const t = taskFor(paneId);
      let r;
      if (!t.review) {
        r = { receipt_state: 'unreadable', reason: 'no review output on record for this pane (it is not a confirmed review pane); read the pane' };
      } else {
        // Mako's own read failures are never charged to Codex (the lane watch's read_error).
        // The card stays running and the dispatch core reads it again at the next tick.
        let read;
        let live;
        let failed = null;
        try { read = rv.read(t.review); } catch (e) { failed = `the review's files could not be read: ${err(e)}`; }
        if (!failed) { try { live = deps.status(paneId); } catch (e) { failed = `the pane's state could not be read: ${err(e)}`; } }
        if (failed) {
          r = { receipt_state: 'unreadable', reason: failed, why: 'read_error' };
          return { pane_id: paneId, receipt_state: 'unreadable', reason: failed, why: 'read_error',
            review_card: codexReview.reviewCard({ lane_id: t.lane_id, result: r }) };
        }
        r = codexReview.reviewResult(read, { paneGone: isGone(live) });
        // #658: once the review has ended, the worktree must be as it was when it started. Checked
        // once per run; a worktree Mako can't read now is its own read error, read again next tick.
        if (r.receipt_state !== 'none' && r.why !== 'read_error') {
          if (t.worktree_check === undefined) {
            const after = await worktreeNow(t);
            if (after.reason) {
              const reason = `the worktree's state could not be read after the review: ${after.reason}`;
              return { pane_id: paneId, receipt_state: 'unreadable', reason, why: 'read_error',
                review_card: codexReview.reviewCard({ lane_id: t.lane_id, result: { receipt_state: 'unreadable', reason, why: 'read_error' } }) };
            }
            t.worktree_check = codexReview.compareWorktree(t.worktree_before, after.state);
          }
          if (t.worktree_check) {
            // Codex's own failure, if it failed too, stays on the card after the worktree's.
            const reason = r.receipt_state === 'unreadable' && r.reason ? sliceWhole(`${t.worktree_check}; Codex also failed: ${r.reason}`, 300) : t.worktree_check;
            r = { receipt_state: 'unreadable', reason, ...(r.text !== undefined ? { text: r.text } : {}) };
          }
        }
      }
      const out = await c.vetted({ pane_id: paneId, receipt_state: r.receipt_state, ...(r.receipt_state === 'ok' ? { receipt: r.receipt } : {}),
        ...(r.receipt_state === 'unreadable' ? { reason: r.reason } : {}), ...(r.why ? { why: r.why } : {}),
        review_card: codexReview.reviewCard({ lane_id: t.lane_id, result: r }) }, opts);
      const warnings = [...((out && out.warnings) || [])];
      // Mako's own read error isn't a result: it is read again at the next tick, so it is not logged
      // (one record per tick would fill the event log while an error lasts). A review LLM Guard held
      // back is one too (guard.js returns it as read_error): it is logged once the check runs.
      if (out.why !== 'read_error') await c.logReceipt(paneId, out, warnings);
      return { ...out, ...(warnings.length ? { warnings } : {}) };
    },

    // A review lane's restart is a fresh run of the same read-only review (#656): a new run folder
    // with the brief Blue approved (read back from the lane's last run), the same `codex exec
    // --sandbox read-only` line, and the launcher's confirmation. Never `codex resume`, which would
    // be an ordinary Codex session. The restart gates (tier, Pause all, fenced role, a pane still
    // running) are S76's shared ones.
    async resume(target, approval) {
      if (!target || typeof target !== 'object') throw new AdapterError('invalid_arguments', 'resume needs a task_id and lane_id');
      const t = c.book.lane(target.task_id, target.lane_id);
      if (!t) throw new AdapterError('unknown_plan', 'no such task in the event log');
      if (t.provider !== 'codex') throw new AdapterError('invalid_arguments', `the task runs on ${t.provider}`);
      // The pin is checked inside the lane's lock (relaunch runs in it), so two overlapping restarts
      // can't both launch while one waits on the version lookup (Codex's finding on #646).
      return c.resume(target, approval, async (task) => {
        try { await pinned(); } catch (e) { refuseStart(e && e.message ? e.message : String(e)); }
        const before = await worktreeNow(task);
        if (before.reason) refuseStart(`${BEFORE_UNREADABLE}: ${before.reason}`);
        // #786 (final security check run 2): a run whose check was never made (its receipt never
        // read, or Mako closed first) is checked now, against its own baseline, before the restart
        // takes a new one; a change refuses the restart, recorded. With no baseline on record (Mako
        // restarted since: the baseline lives only in memory), the restart goes on and says visibly
        // that Mako can't tell.
        const warnings = [];
        if (task.ever_ran === true && task.worktree_check === undefined) {
          if (task.worktree_before) {
            const prior = codexReview.compareWorktree(task.worktree_before, before.state);
            if (prior) refuseStart(`the last review run's worktree check was never made, and ${prior}; check the worktree, then Drop the lane and start a new review from the plan card`);
          } else {
            warnings.push('Mako can\'t tell whether the last review run left the worktree unchanged: its state before that run is not on record (Mako was restarted since)');
          }
        }
        // The version lookup may wait: Pause all pressed meanwhile stops the restart, as it stops a
        // start (the shared gate read Pause all before the wait; the new pane isn't known yet, so
        // Pause all couldn't reach it). A check that throws or gives no clear answer holds it.
        let paused;
        try { paused = deps.isPaused() !== false; } catch { paused = true; }
        if (paused) {
          const reason = 'Pause all is on: the Codex review lane was not restarted';
          let detail = reason;
          c.logAfter({ kind: 'refusal', tool: 'start_pane', code: 'paused', message: sliceWhole(`${REFUSAL_CODES.paused} (${reason})`, 500) },
            (why) => { detail = `${reason}; refusal not recorded: ${why}`; });
          throw new AdapterError('paused', detail);
        }
        let brief;
        try { brief = rv.lastBrief({ task_id: task.task_id, lane_id: task.lane_id }); } catch (e) { refuseStart(`the review's brief could not be read back: ${err(e)}; Drop it and start a new review from the plan card`); }
        if (brief === null) refuseStart('no review brief on record for this lane; Drop it and start a new review from the plan card');
        return { ...reviewRun(task, brief, before.state), warnings };
      }, (task) => {
        // Before Blue's typed safe phrase is used: a lane with no brief to re-run is refused here, so
        // the phrase stays unused. The brief is read again inside the lock, after the pin.
        let brief;
        try { brief = rv.lastBrief({ task_id: task.task_id, lane_id: task.lane_id }); } catch (e) {
          throw new AdapterError('launcher_guard_denied', `the review's brief could not be read back: ${err(e)}; Drop it and start a new review from the plan card`);
        }
        if (brief === null) throw new AdapterError('launcher_guard_denied', 'no review brief on record for this lane; Drop it and start a new review from the plan card');
      });
    },

    // Esc only, as for Claude. `codex exec` may ignore it (the card says so); Mako never ends it.
    async interrupt(paneId) {
      const t = taskFor(paneId);
      c.logOrRefuse({ kind: 'intent', action: 'interrupt', task_id: t.task_id, lane_id: t.lane_id, pane_id: t.pane_id,
        provider: 'codex', model: t.model, effort: t.effort, tier: t.tier, ...(t.role ? { role: t.role } : {}) });
      let res;
      try { res = deps.write(paneId, ESC); } catch (e) { res = { ok: false, reason: err(e) }; }
      if (!res || res.ok !== true) throw writeFailure(deps, paneId, res);
      return { pane_id: paneId, sent: 'esc' };
    },
  };
  return assertAdapter(adapter, 'Codex adapter');
}

module.exports = { AdapterError, createClaudeAdapter, createCodexAdapter, PASTE_START, PASTE_END, MAX_SEND_CHARS };
