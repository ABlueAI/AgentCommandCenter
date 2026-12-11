'use strict';

// S76: the six-call provider adapter (re-scout item 1; contracts.js "The six-call provider
// adapter"): the Claude half in full, and Codex `start` and `resume` (S83 adds Codex's review lane).
//
// Every call that has a side effect writes its intent to the event log FIRST and does nothing if that
// write fails (docs/COMPOSER-V1.md "V5": intent first). The adapter decides nothing about tiers,
// models, lanes or authority: those are the dispatch server's checks (S77) and the launcher's
// existing guards, which run inside `launch`. It never kills a process: `interrupt` sends Esc only,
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

  async function launchAndRecord(t, req) {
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
  async function resume(target, approval) {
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
    // A Codex task that no pane ever ran (Mako stopped between its intent and its launch, or the
    // launch was refused) has no session id, because Codex makes one only once it starts: it starts
    // fresh, as the recovery card's "start" says. A task whose pane ran but whose session id never
    // arrived is refused: starting it fresh would drop that session's work without saying so.
    const freshCodex = provider === 'codex' && t.ever_ran !== true;
    if (!t.session_id && !freshCodex) throw new AdapterError('launcher_guard_denied', 'no session on record to resume');
    if (!t.repo) throw new AdapterError('unknown_repo', 'no repository on record to resume in');
    // The old pane is checked only if this run started it: an old run's pane id may now belong to
    // another pane.
    if (t.pane_id && book.pane(t.pane_id) === t) {
      const live = deps.status(t.pane_id);
      if (live && live.state !== 'gone') throw new AdapterError('launcher_guard_denied', 'the task\'s pane is still running');
    }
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
    return launchAndRecord(next, { provider, repo: t.repo, model: t.model, effort: t.effort,
      tier: t.tier, role: t.role, task_id: t.task_id, lane_id: t.lane_id, session_id: t.session_id || null, resume: resumeIt });
    });
  }

  return { book, fenced, logOrRefuse, logAfter, launchAndRecord, parseSpec, resume, once };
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
    if (!res || res.ok !== true) throw new AdapterError('unknown_pane', `the write failed: ${(res && res.reason) || 'no answer'}`);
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
      c.logOrRefuse(intentFor(t, 'send', brief ? { brief: text } : {}));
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

    async receipt(paneId) {
      taskFor(paneId);
      // S78: readReceipt (receipt-store.js) reads the worker's Stop-hook record and checks it;
      // without it, lastMessage is the hook's message as text.
      const r = typeof deps.readReceipt === 'function' ? deps.readReceipt(paneId) : parseReceiptMessage(deps.lastMessage(paneId));
      const event = { kind: 'receipt', pane_id: paneId, receipt_state: r.state,
        ...(r.state === 'ok' ? { receipt: r.receipt } : {}), ...(r.state === 'unreadable' ? { reason: sliceWhole(String(r.reason), 300) } : {}) };
      const warnings = [];
      c.logAfter(event, (reason) => warnings.push(`receipt not recorded: ${reason}`));
      return { pane_id: paneId, receipt_state: r.state, ...(r.state === 'ok' ? { receipt: r.receipt } : {}),
        ...(r.state === 'unreadable' ? { reason: r.reason } : {}), ...(r.why ? { why: r.why } : {}), ...(warnings.length ? { warnings } : {}) };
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

/** createCodexAdapter(deps) -> Codex `start` and `resume`; the other four are S83's. */
function createCodexAdapter(deps) {
  const c = common(deps, 'codex');
  const notBuilt = (call) => async () => { throw new AdapterError('not_built', `Codex ${call} is S83's`); };
  const adapter = {
    async start(spec) {
      const s = c.parseSpec(spec);
      // Codex makes its own session id; the launcher reports it when Codex has started.
      return c.once(s, async () => {
        c.logOrRefuse({ kind: 'intent', action: 'start', task_id: s.task_id, lane_id: s.lane_id, provider: 'codex',
          model: s.model, effort: s.effort, tier: s.tier, repo: s.repo, ...(s.role ? { role: s.role } : {}) });
        const t = { ...s, pane_id: null, session_id: null, last_state: null, ever_ran: false };
        c.book.put(t);
        return c.launchAndRecord(t, { ...s, role: s.role || null, session_id: null, resume: false });
      });
    },
    send: notBuilt('send'),
    status: notBuilt('status'),
    receipt: notBuilt('receipt'),
    resume: c.resume,
    interrupt: notBuilt('interrupt'),
  };
  return assertAdapter(adapter, 'Codex adapter');
}

module.exports = { AdapterError, createClaudeAdapter, createCodexAdapter, PASTE_START, PASTE_END, MAX_SEND_CHARS };
