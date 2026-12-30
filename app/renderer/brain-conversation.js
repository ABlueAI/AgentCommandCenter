'use strict';
// S81: the brain tab's drawn conversation and plan card (docs/COMPOSER-V1.md "V2", "V3", "V3a",
// "V4a", "V4d"; the shark's states, "S2").
//
// What this module owns:
//   * reading Mako's own event log (S75's record format, contracts.js EventRecord) into the
//     conversation's entries: Blue's messages, the Composer's replies, worker updates, receipts,
//     refusals and Pause all / Resume all lines. A record this module can't read is counted and
//     shown as one "couldn't be read" line, never dropped silently;
//   * the per-pane marks the stage shows on a node: "receipt unreadable", "no receipt" (V4a) and
//     "long run" (V4d: working for 90 minutes or more; a warning, it stops nothing) and "5 failed
//     tries" (V7: tool calls failing inside one turn, which the stage's own stall check can't see; it
//     does show a usage stop, from the usage figures, so that gets no mark here);
//   * the plan card model from propose_plan's call and answer (V3): one row per lane, the lane
//     check, the agent count, "runs after" notes, and Blocked lanes with their reason;
//   * what the card's buttons ask for: start and start all become start_pane calls (never more
//     than 3 agents at once, never a lane before the lanes it runs after, never two lanes that
//     write the same files at once); Edit becomes a new propose_plan call, so the server checks
//     the edited plan again; Why? shows the split's reason, or the question to ask Mako;
//   * the shark's state from the log and the voice keys (Idle, Listening, Thinking, Speaking);
//   * isBlueClick(): a card's start, start all and permission answers act only on Blue's own
//     click (the browser's isTrusted), never on a synthetic event or a call from code (S51
//     details, S81: "a dispatch call, an ask answer, an IPC message or a synthetic event can't
//     answer it").
//
// Every value shown (titles, lane text, files, messages) is untrusted text, so it reaches the DOM
// only through textContent and setAttribute on fixed attribute names, never as HTML.
//
// This file decides nothing the dispatch server decides (tiers, the model rule, the lane check's
// final word): it only refuses early so a button never asks for what the card itself shows can't
// happen. The server (S75's stand-in now, S77 later) checks every call again.
//
// Dual browser-<script> / CommonJS module; tested in plain node (brain-conversation.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccBrainConversation = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  // Kept equal to app/composer/contracts.js (brain-conversation.test.js checks both lists), so a
  // new record kind or pane state can't reach the brain tab unread.
  const CONTRACT_VERSION = 1;
  const EVENT_KINDS = Object.freeze(['intent', 'state', 'receipt', 'refusal', 'message', 'pause', 'resume', 'drop', 'lane_pr']);
  const PANE_STATES = Object.freeze(['starting', 'working', 'needs_you', 'turn_ended', 'paused', 'stalled', 'waiting_for_reset', 'gone']);
  const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
  const MAX_LANES = 8;
  const MAX_FILES_PER_LANE = 50;
  const MAX_ASSUMPTIONS = 10; // contracts.js MAX_ASSUMPTIONS: propose_plan's assumptions (S80, D-161)
  const ASSUMPTION_MAX = 300;

  const MAX_AGENTS = 3; // V3 "Fan-out": at most 3 agents at once per task
  const LONG_RUN_MS = 90 * 60 * 1000; // V4d
  const MAX_ENTRIES = 200; // the conversation shows the newest 200; the raw terminal has the rest
  const SHARK_STATES = Object.freeze(['idle', 'listening', 'thinking', 'speaking']);

  const STATE_WORDS = Object.freeze({
    starting: 'Starting', working: 'Working', needs_you: 'Needs you', turn_ended: 'Turn ended',
    paused: 'Paused', stalled: 'Stalled', waiting_for_reset: 'Waiting for the usage reset', gone: 'Gone',
  });
  const INTENT_WORDS = Object.freeze({ start: 'Starting', send: 'Brief sent to', resume: 'Resuming', interrupt: 'Interrupted (Esc)' });

  // Editable lane fields and their checks (the server checks them again with contracts.js).
  const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
  const TEXT_FIELDS = Object.freeze({ does: 300, model_reason: 200, check: 300, context: 600 });

  function str(value, max) {
    if (value === undefined || value === null) return '';
    const s = String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isId(v) { return typeof v === 'string' && ID_RE.test(v); }
  function timeOf(at) { const t = typeof at === 'string' ? Date.parse(at) : NaN; return Number.isFinite(t) ? t : null; }

  // A relative path inside the repository, as contracts.js RepoPath says (shape only).
  function isRepoPath(p) {
    if (typeof p !== 'string' || p.length < 1 || p.length > 260) return false;
    if (/[\u0000-\u001F\u007F]/.test(p) || p.includes(':') || /^[\\/]/.test(p)) return false;
    return p.split(/[\\/]/).every((part) => part === '.' || !(part === '..' || /[. ]$/.test(part)));
  }

  /**
   * Check each log record's shape enough to draw it: version, a strictly increasing seq, a known
   * kind, a time. Returns { events, unreadable } where unreadable counts the records left out.
   */
  function readEvents(records) {
    const events = [];
    let unreadable = 0;
    let lastSeq = 0;
    for (const r of Array.isArray(records) ? records : []) {
      const ok = isObj(r) && r.v === CONTRACT_VERSION && Number.isInteger(r.seq) && r.seq > lastSeq
        && EVENT_KINDS.includes(r.kind) && timeOf(r.at) !== null;
      if (!ok) { unreadable++; continue; }
      lastSeq = r.seq;
      events.push(r);
    }
    return { events, unreadable };
  }

  function entryFor(e) {
    const base = { seq: e.seq, at: e.at };
    switch (e.kind) {
      case 'message':
        if ((e.from !== 'blue' && e.from !== 'composer') || typeof e.text !== 'string' || !e.text) return null;
        return Object.assign(base, { type: 'message', from: e.from, text: str(e.text, 8000) });
      case 'intent': {
        if (!INTENT_WORDS[e.action] || !isId(e.task_id) || !isId(e.lane_id)) return null;
        const who = e.action === 'start' ? e.lane_id : (isId(e.pane_id) ? e.pane_id : e.lane_id);
        const model = e.action === 'interrupt' ? '' : ` on ${str(e.model, 64)} ${str(e.effort, 10)}, Tier ${str(e.tier, 1)}`;
        return Object.assign(base, { type: 'worker', task_id: e.task_id, lane_id: e.lane_id, pane_id: isId(e.pane_id) ? e.pane_id : null, text: `${INTENT_WORDS[e.action]} ${who}${model}` });
      }
      case 'state': {
        if (!isId(e.pane_id) || !PANE_STATES.includes(e.to)) return null;
        const reason = e.reason ? `: ${str(e.reason, 300)}` : '';
        return Object.assign(base, { type: 'worker', task_id: isId(e.task_id) ? e.task_id : null, pane_id: e.pane_id, state: e.to, text: `${e.pane_id}: ${STATE_WORDS[e.to]}${reason}` });
      }
      case 'receipt': {
        if (!isId(e.pane_id) || !['ok', 'unreadable', 'none'].includes(e.receipt_state)) return null;
        if (e.receipt_state === 'unreadable') return Object.assign(base, { type: 'receipt', pane_id: e.pane_id, receipt_state: 'unreadable', text: `${e.pane_id}: receipt unreadable (${str(e.reason || 'no reason given', 300)})` });
        if (e.receipt_state === 'none') return Object.assign(base, { type: 'receipt', pane_id: e.pane_id, receipt_state: 'none', text: `${e.pane_id}: no receipt` });
        const r = isObj(e.receipt) ? e.receipt : null;
        if (!r || (r.outcome !== 'done' && r.outcome !== 'failed')) return null;
        const files = Array.isArray(r.files_changed) ? r.files_changed.length : 0;
        const tests = Array.isArray(r.tests) ? r.tests : [];
        const failing = tests.filter((t) => isObj(t) && t.result === 'fail').length;
        const claims = (Array.isArray(r.claims) ? r.claims : []).filter((c) => isObj(c) && typeof c.text === 'string')
          // V4b: certainty labels are passed on as the worker gave them, never upgraded.
          .map((c) => ({ text: str(c.text, 500), certainty: str(c.certainty, 20) }));
        const questions = (Array.isArray(r.open_questions) ? r.open_questions : []).map((q) => str(q, 500));
        return Object.assign(base, {
          type: 'receipt', pane_id: e.pane_id, receipt_state: 'ok', outcome: r.outcome, claims, questions,
          text: `${e.pane_id}: ${r.outcome === 'done' ? 'done' : 'failed'} · ${files} file${files === 1 ? '' : 's'} changed · ${tests.length} test${tests.length === 1 ? '' : 's'}${failing ? `, ${failing} failing` : ''}${r.brain === 'fallback' ? ' · a short-brief command failed' : ''}`,
        });
      }
      case 'refusal':
        if (typeof e.code !== 'string' || !e.code) return null;
        return Object.assign(base, { type: 'refusal', tool: str(e.tool, 40), code: str(e.code, 60), pane_id: isId(e.pane_id) ? e.pane_id : null, text: `Refused ${str(e.tool, 40)} (${str(e.code, 60)}): ${str(e.message, 500)}` });
      case 'pause':
      case 'resume':
        return Object.assign(base, { type: 'line', text: `${e.kind === 'pause' ? 'Pause all on' : 'Resume all'} (${e.by === 'phrase' ? 'by phrase' : 'button'})` });
      case 'drop':
        if (!isId(e.task_id) || !isId(e.lane_id)) return null;
        return Object.assign(base, { type: 'line', text: `You dropped ${e.lane_id} of ${e.task_id}` });
      case 'lane_pr':
        if (!isId(e.task_id) || !isId(e.lane_id) || !Number.isInteger(e.number) || e.number < 1) return null;
        return Object.assign(base, { type: 'line', text: `${e.lane_id} of ${e.task_id} opened PR #${e.number}` });
      default:
        return null;
    }
  }

  /**
   * The drawn conversation (V2) from the event log, oldest first, the newest MAX_ENTRIES only.
   * Records that can't be drawn, and lines the reader couldn't parse (linesUnreadable), are
   * counted in one "unreadable" entry at the end, so a log with problems never looks like a quiet one.
   */
  function conversation(records, linesUnreadable) {
    const { events, unreadable } = readEvents(records);
    const entries = [];
    // linesUnreadable: log lines the reader (log-ipc.js, parseLogText) couldn't turn into records.
    let skipped = unreadable + (Number.isInteger(linesUnreadable) && linesUnreadable > 0 ? linesUnreadable : 0);
    for (const e of events) {
      const entry = entryFor(e);
      if (entry) entries.push(entry); else skipped++;
    }
    const shown = entries.slice(-MAX_ENTRIES);
    if (entries.length > shown.length) shown.unshift({ type: 'line', seq: 0, at: null, text: `${entries.length - shown.length} earlier entries are in the vault note and the raw terminal.` });
    if (skipped) shown.push({ type: 'unreadable', seq: 0, at: null, count: skipped, text: `${skipped} log record${skipped === 1 ? '' : 's'} couldn't be read; open the raw terminal for the full turn.` });
    return shown;
  }

  /**
   * The marks a node shows for a pane, from the log: the last receipt's state ("receipt
   * unreadable", "no receipt"; V4a) and "long run" when its last state is working and began 90
   * minutes or more ago (V4d). Returns Map(pane_id -> { receipt, longRun, workingSince }).
   */
  function paneMarks(records, now, since) {
    const { events } = readEvents(records);
    // Worker C item 6 (2): with `since` (the time this Mako started), only this run's records mark
    // a pane: pane ids restart with every launch, so an earlier run's mark is not this pane's.
    const thisRun = (e) => typeof since !== 'number' || timeOf(e.at) >= since;
    const isFlag = (state) => state === 'stalled' || state === 'waiting_for_reset';
    const marks = new Map();
    const get = (id) => { if (!marks.has(id)) marks.set(id, { receipt: null, longRun: false, workingSince: null, flag: null }); return marks.get(id); };
    for (const e of events) {
      if (!isId(e.pane_id) || !thisRun(e)) continue;
      if (e.kind === 'receipt' && ['ok', 'unreadable', 'none'].includes(e.receipt_state)) {
        const m = get(e.pane_id);
        m.receipt = e.receipt_state;
        if (e.receipt_state !== 'none') m.flag = null; // 'none' is also what a read in mid-turn finds
      }
      if (e.kind === 'state' && PANE_STATES.includes(e.to)) {
        const m = get(e.pane_id);
        m.flag = isFlag(e.to) ? e.to : null;
        // V7: neither a stall nor a usage stop, nor getting past one, ends or starts a working run.
        if (isFlag(e.to) || (e.to === 'working' && isFlag(e.from))) continue;
        if (e.to === 'starting') m.receipt = null; // a pane that starts has no mark yet
        // A new turn starts: the last turn's receipt no longer describes this one.
        if (e.to === 'working' && m.workingSince === null) m.receipt = null;
        m.workingSince = e.to === 'working' ? (m.workingSince === null ? timeOf(e.at) : m.workingSince) : null;
      }
    }
    const t = typeof now === 'number' ? now : Date.now();
    for (const m of marks.values()) m.longRun = m.workingSince !== null && m.flag !== 'waiting_for_reset' && t - m.workingSince >= LONG_RUN_MS;
    return marks;
  }

  // The words a node shows for its marks, in order of weight.
  function markWords(mark) {
    if (!mark) return [];
    const out = [];
    if (mark.flag === 'stalled') out.push('5 failed tries');
    if (mark.receipt === 'unreadable') out.push('Receipt unreadable');
    if (mark.receipt === 'none') out.push('No receipt');
    if (mark.longRun) out.push('Long run');
    return out;
  }

  // ---- The plan card (V3) ------------------------------------------------------------------------

  function refuse(reason) { return { ok: false, reason }; }

  function laneProblem(l) {
    if (!isObj(l) || !isId(l.lane_id)) return 'a lane without an id';
    for (const [k, max] of Object.entries(TEXT_FIELDS)) if (typeof l[k] !== 'string' || !l[k] || l[k].length > max) return `${l.lane_id}: ${k} is missing or too long`;
    if (l.provider !== 'claude' && l.provider !== 'codex') return `${l.lane_id}: unknown provider`;
    if (typeof l.model !== 'string' || !MODEL_RE.test(l.model)) return `${l.lane_id}: model is not a model id`;
    if (!EFFORTS.includes(l.effort)) return `${l.lane_id}: unknown effort`;
    if (![1, 2, 3].includes(l.tier)) return `${l.lane_id}: tier must be 1, 2 or 3`;
    if (!Array.isArray(l.files) || l.files.length > MAX_FILES_PER_LANE || !l.files.every(isRepoPath)) return `${l.lane_id}: files are not paths inside the repository`;
    if (l.after !== undefined && (!Array.isArray(l.after) || !l.after.every(isId))) return `${l.lane_id}: "after" is not a list of lane ids`;
    return null;
  }

  /**
   * Build the card from propose_plan's arguments (`input`) and its answer (`output`). A plan the
   * card can't draw whole is refused with its reason (the card then shows Blocked, never a part).
   */
  function planCard(input, output) {
    if (!isObj(input) || !isObj(output)) return refuse('plan-missing');
    if (!isId(output.plan_id) || !isId(input.task_id) || output.task_id !== input.task_id) return refuse('plan-ids-mismatch');
    if (!Array.isArray(input.lanes) || input.lanes.length < 1 || input.lanes.length > MAX_LANES) return refuse('plan-lanes-count');
    for (const l of input.lanes) { const p = laneProblem(l); if (p) return refuse(`plan-lane: ${p}`); }
    const ids = input.lanes.map((l) => l.lane_id);
    if (new Set(ids).size !== ids.length) return refuse('plan-lane: two lanes share an id');
    for (const l of input.lanes) for (const a of l.after || []) if (!ids.includes(a) || a === l.lane_id) return refuse(`plan-lane: ${l.lane_id} runs after an unknown lane`);
    // S80 (D-161): the plan's assumptions, optional; a malformed list refuses the card, never a part.
    const asm = input.assumptions;
    if (asm !== undefined && (!Array.isArray(asm) || asm.length > MAX_ASSUMPTIONS
      || !asm.every((a) => typeof a === 'string' && a.trim() && a.length <= ASSUMPTION_MAX))) return refuse('plan-assumptions');
    const lc = isObj(output.lane_check) ? output.lane_check : null;
    if (!lc || typeof lc.ok !== 'boolean' || !Array.isArray(lc.conflicts)) return refuse('plan-lane-check-missing');

    // Two lanes writing the same file must be ordered by "after", directly or through others.
    const afterOf = new Map(input.lanes.map((l) => [l.lane_id, l.after || []]));
    const before = (a, b) => { // does a run (transitively) after b?
      const seen = new Set(); const stack = [...(afterOf.get(a) || [])];
      while (stack.length) { const x = stack.pop(); if (x === b) return true; if (seen.has(x)) continue; seen.add(x); stack.push(...(afterOf.get(x) || [])); }
      return false;
    };
    for (const id of ids) if (before(id, id)) return refuse(`plan-lane: ${id} runs after itself`);
    const blocked = new Map();
    const notes = [];
    for (let i = 0; i < input.lanes.length; i++) {
      for (let j = i + 1; j < input.lanes.length; j++) {
        const a = input.lanes[i]; const b = input.lanes[j];
        const shared = a.files.filter((f) => b.files.some((g) => g.replace(/\\/g, '/').toLowerCase() === f.replace(/\\/g, '/').toLowerCase()));
        if (!shared.length) continue;
        if (before(a.lane_id, b.lane_id) || before(b.lane_id, a.lane_id)) {
          notes.push(`${a.lane_id} and ${b.lane_id} write the same files, so they run one after another.`);
        } else {
          const files = `${shared.slice(0, 3).join(', ')}${shared.length > 3 ? ' and more' : ''}`;
          if (!blocked.has(a.lane_id)) blocked.set(a.lane_id, `Writes ${files} as ${b.lane_id} does, with no order between them.`);
          if (!blocked.has(b.lane_id)) blocked.set(b.lane_id, `Writes ${files} as ${a.lane_id} does, with no order between them.`);
        }
      }
    }
    // The server's own lane check is shown as it says, even where the card found nothing.
    for (const c of lc.conflicts) {
      if (!isObj(c) || !Array.isArray(c.lanes)) continue;
      for (const id of c.lanes) if (ids.includes(id) && !blocked.has(id)) blocked.set(id, `The lane check found a conflict in ${(Array.isArray(c.files) ? c.files : []).slice(0, 3).map((f) => str(f, 260)).join(', ') || 'its files'}.`);
    }
    if (!lc.ok && !blocked.size) notes.push('The lane check did not pass; nothing starts until the plan is edited.');

    const rows = input.lanes.map((l) => ({
      lane_id: l.lane_id,
      does: str(l.does, 300),
      provider: l.provider,
      model: l.model,
      effort: l.effort,
      model_reason: str(l.model_reason, 200),
      files: l.files.map((f) => str(f, 260)),
      check: str(l.check, 300),
      tier: l.tier,
      context: str(l.context, 600),
      after: (l.after || []).slice(),
      blocked: blocked.get(l.lane_id) || null,
    }));
    return {
      ok: true,
      card: {
        plan_id: output.plan_id,
        task_id: input.task_id,
        title: str(input.title, 200),
        repo: str(input.repo, 100),
        why: typeof input.why === 'string' && input.why ? str(input.why, 1000) : null,
        assumptions: Array.isArray(asm) ? asm.map((a) => str(a, ASSUMPTION_MAX)) : [],
        agent_count: Number.isInteger(output.agent_count) ? output.agent_count : rows.length,
        lane_check_ok: lc.ok && !blocked.size,
        notes,
        rows,
      },
    };
  }

  // started: Map or object lane_id -> state ('running' | 'done' | 'failed'), from the log or the
  // card's own start calls. A lane that is running counts toward the 3 agents.
  function stateOf(started, id) {
    if (!started) return null;
    if (started instanceof Map) return started.get(id) || null;
    return Object.prototype.hasOwnProperty.call(started, id) ? started[id] : null;
  }

  function laneReady(card, row, started) {
    if (stateOf(started, row.lane_id)) return 'already-started';
    if (row.blocked) return 'lane-conflict';
    if (!card.lane_check_ok) return 'lane-check-failed';
    for (const a of row.after) if (stateOf(started, a) !== 'done') return 'waits-for-lane';
    return null;
  }

  function running(card, started) { return card.rows.filter((r) => stateOf(started, r.lane_id) === 'running').length; }

  /** "start" on one lane: the start_pane call, or why the card won't ask for it. */
  function startCall(card, laneId, started) {
    if (!card || !Array.isArray(card.rows)) return refuse('no-card');
    const row = card.rows.find((r) => r.lane_id === laneId);
    if (!row) return refuse('unknown-lane');
    const why = laneReady(card, row, started);
    if (why) return refuse(why);
    if (running(card, started) >= MAX_AGENTS) return refuse('agent-cap');
    return { ok: true, calls: [{ tool: 'start_pane', args: { plan_id: card.plan_id, lane_id: row.lane_id } }] };
  }

  /** "start all": every lane that can start now, in card order, up to 3 agents at once. */
  function startAllCalls(card, started) {
    if (!card || !Array.isArray(card.rows)) return refuse('no-card');
    if (!card.lane_check_ok) return refuse('lane-check-failed');
    const room = MAX_AGENTS - running(card, started);
    if (room <= 0) return refuse('agent-cap');
    const ready = card.rows.filter((r) => !laneReady(card, r, started)).slice(0, room);
    if (!ready.length) return refuse('nothing-to-start');
    const waiting = card.rows.filter((r) => !stateOf(started, r.lane_id) && !ready.includes(r)).map((r) => r.lane_id);
    return { ok: true, calls: ready.map((r) => ({ tool: 'start_pane', args: { plan_id: card.plan_id, lane_id: r.lane_id } })), waiting };
  }

  /**
   * Edit one field of one lane before it starts. The answer is a new propose_plan call with the
   * edited plan, so the server checks it again; the card never changes a plan by itself.
   */
  function editCall(input, laneId, field, value, started) {
    if (!isObj(input) || !Array.isArray(input.lanes)) return refuse('plan-missing');
    const idx = input.lanes.findIndex((l) => isObj(l) && l.lane_id === laneId);
    if (idx < 0) return refuse('unknown-lane');
    if (stateOf(started, laneId)) return refuse('already-started');
    let v = value;
    if (Object.prototype.hasOwnProperty.call(TEXT_FIELDS, field)) {
      v = typeof value === 'string' ? value.trim() : '';
      if (!v || v.length > TEXT_FIELDS[field] || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)) return refuse('bad-value');
    } else if (field === 'model') {
      if (typeof value !== 'string' || !MODEL_RE.test(value)) return refuse('bad-value');
    } else if (field === 'effort') {
      if (!EFFORTS.includes(value)) return refuse('bad-value');
    } else if (field === 'tier') {
      v = Number(value);
      if (![1, 2, 3].includes(v)) return refuse('bad-value');
    } else if (field === 'files') {
      v = Array.isArray(value) ? value.map((f) => String(f).trim()).filter(Boolean) : String(value || '').split(/[\n,]/).map((f) => f.trim()).filter(Boolean);
      if (v.length > MAX_FILES_PER_LANE || !v.every(isRepoPath)) return refuse('bad-value');
    } else {
      return refuse('not-editable');
    }
    const args = JSON.parse(JSON.stringify(input));
    args.lanes[idx][field] = v;
    return { ok: true, call: { tool: 'propose_plan', args } };
  }

  /** "Why?": the split's reason when Mako gave one; otherwise the question to send to Mako. */
  function whyAnswer(card) {
    if (!card) return refuse('no-card');
    if (card.why) return { ok: true, show: card.why };
    return { ok: true, ask: `Why did you split "${card.title}" into ${card.rows.length} lane${card.rows.length === 1 ? '' : 's'} this way?` };
  }

  // ---- The shark's state (S2) --------------------------------------------------------------------

  /**
   * Idle, Listening (Ctrl Space held), Thinking (Blue's newest message has no reply yet) or
   * Speaking (Mako's voice is playing). Only these four (S2); a task's state never shows here (S3).
   * With `live.since` (the time this Mako started), a message from before it never counts: Mako
   * isn't thinking about a message it was sent before a restart (#1171).
   */
  function sharkState(records, live) {
    const l = isObj(live) ? live : {};
    if (l.listening === true) return 'listening';
    if (l.speaking === true) return 'speaking';
    const { events } = readEvents(records);
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.kind !== 'message') continue;
      if (typeof l.since === 'number' && timeOf(e.at) < l.since) return 'idle';
      return e.from === 'blue' ? 'thinking' : 'idle';
    }
    return 'idle';
  }

  /** Only Blue's own click counts: a real input event (isTrusted), never a synthetic one or code. */
  function isBlueClick(e) {
    return !!e && e.isTrusted === true && e.type === 'click'; // #714: an event with no type is refused
  }

  // ---- DOM ----------------------------------------------------------------------------------------

  function h(doc, tag, className, content, attrs) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (content !== undefined && content !== null) n.textContent = String(content);
    for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
    return n;
  }

  const REFUSAL_WORDS = Object.freeze({
    'already-started': 'This lane has already started.',
    'lane-conflict': 'This lane writes the same files as another with no order between them; edit the plan first.',
    'lane-check-failed': 'The lane check did not pass; edit the plan first.',
    'waits-for-lane': 'This lane runs after another that hasn\'t finished.',
    'agent-cap': 'Three agents are already running for this task.',
    'nothing-to-start': 'No lane can start now.',
    'not-blue': 'Only your own click acts on this card.',
    'not-wired': 'Not done: this button isn\'t connected to Mako yet (not-wired).',
    'handler-failed': 'Not done: Mako could not take it (handler-failed).',
  });

  function refusalWords(reason) { return REFUSAL_WORDS[reason] || `Not started (${str(reason, 80)}).`; }

  /**
   * Draw a plan card. handlers: onStart(laneId), onStartAll(), onEdit(laneId), onWhy(). Every
   * button (Start, Start all, Edit, Why?) acts only on Blue's own click (isBlueClick); a synthetic
   * click shows why it did nothing. A handler that isn't wired says "not-wired" on the card, and a
   * handler's refusal ({ ok: false, reason }) or rejection is shown on the card too.
   * started: lane_id -> state, as for startCall.
   */
  function renderPlanCard(doc, card, handlers, started) {
    const hd = handlers || {};
    const el = h(doc, 'article', 'mk-card mk-plan-card', null, { 'data-kind': 'plan', 'data-plan': card.plan_id, 'data-task': card.task_id });
    const head = h(doc, 'div', 'mk-card-head');
    head.appendChild(h(doc, 'span', 'mk-chip mk-chip-plan', 'Plan'));
    head.appendChild(h(doc, 'span', 'mk-meta', `${card.repo || 'No repo'} · ${card.rows.length} lane${card.rows.length === 1 ? '' : 's'} · ${card.agent_count} agent${card.agent_count === 1 ? '' : 's'}`));
    el.appendChild(head);
    el.appendChild(h(doc, 'h3', 'mk-card-title', card.title));
    // The plan's assumptions (S80, D-161): each one on its own line, or one line saying there are none,
    // never an empty section.
    const asmList = Array.isArray(card.assumptions) ? card.assumptions : [];
    const asmBox = h(doc, 'section', 'mk-plan-assumptions', null, { 'data-assumptions': String(asmList.length) });
    asmBox.appendChild(h(doc, 'p', 'mk-meta mk-plan-assumptions-head', asmList.length ? 'Assumptions:' : 'No assumptions given.'));
    if (asmList.length) {
      const ul = h(doc, 'ul', 'mk-plan-assumption-list');
      for (const a of asmList) ul.appendChild(h(doc, 'li', 'mk-meta mk-plan-assumption', a));
      asmBox.appendChild(ul);
    }
    el.appendChild(asmBox);
    const status = h(doc, 'p', 'mk-meta mk-plan-status', '', { 'aria-live': 'polite', 'data-plan-status': '' });
    const say = (t) => { status.textContent = t; };
    // Call a wired handler and show its refusal or rejection on the card; say so when it isn't wired.
    const callHandler = (name, args, onMissing) => {
      if (typeof hd[name] !== 'function') { onMissing(refusalWords('not-wired')); return false; }
      let out;
      try { out = hd[name](...args); } catch (err) { onMissing(refusalWords('handler-failed')); return false; }
      Promise.resolve(out).then(
        (r) => { if (r && r.ok === false) onMissing(refusalWords(typeof r.reason === 'string' ? r.reason : 'refused')); },
        () => { onMissing(refusalWords('handler-failed')); },
      );
      return true;
    };
    const list = h(doc, 'ol', 'mk-plan-lanes');
    for (const r of card.rows) {
      const st = stateOf(started, r.lane_id);
      const li = h(doc, 'li', `mk-plan-lane${r.blocked ? ' mk-plan-lane-blocked' : ''}`, null, { 'data-lane': r.lane_id, 'data-state': st || (r.blocked ? 'blocked' : 'proposed') });
      li.appendChild(h(doc, 'p', 'mk-plan-does', r.does));
      li.appendChild(h(doc, 'p', 'mk-meta', `${r.provider === 'codex' ? 'Codex' : 'Claude'} ${r.model} ${r.effort} · Tier ${r.tier} · ${r.model_reason}`));
      li.appendChild(h(doc, 'p', 'mk-mono mk-plan-files', r.files.length ? `Writes: ${r.files.join(', ')}` : 'Writes nothing (read-only)'));
      li.appendChild(h(doc, 'p', 'mk-meta', `Checked by: ${r.check}`));
      li.appendChild(h(doc, 'p', 'mk-meta', `Gets: ${r.context}`));
      if (r.after.length) li.appendChild(h(doc, 'p', 'mk-meta', `Runs after ${r.after.join(', ')}`));
      if (r.blocked) li.appendChild(h(doc, 'p', 'mk-meta mk-plan-blocked', `Blocked: ${r.blocked}`, { 'data-blocked': 'true' }));
      li.appendChild(h(doc, 'p', 'mk-meta mk-plan-state', st ? `State: ${st}` : (r.blocked ? 'State: blocked' : 'State: proposed')));
      const acts = h(doc, 'div', 'mk-card-actions');
      if (!st) {
        const start = h(doc, 'button', 'mk-btn mk-btn-primary', 'Start', { type: 'button', 'data-action': 'start', 'data-lane': r.lane_id });
        start.addEventListener('click', (e) => {
          if (!isBlueClick(e)) { say(refusalWords('not-blue')); return; }
          const res = startCall(card, r.lane_id, started);
          if (!res.ok) { say(refusalWords(res.reason)); return; }
          callHandler('onStart', [r.lane_id, res.calls], say);
        });
        acts.appendChild(start);
        const edit = h(doc, 'button', 'mk-btn', 'Edit', { type: 'button', 'data-action': 'edit', 'data-lane': r.lane_id });
        edit.addEventListener('click', (e) => {
          if (!isBlueClick(e)) { say(refusalWords('not-blue')); return; }
          callHandler('onEdit', [r.lane_id], say);
        });
        acts.appendChild(edit);
      }
      li.appendChild(acts);
      list.appendChild(li);
    }
    el.appendChild(list);
    for (const n of card.notes) el.appendChild(h(doc, 'p', 'mk-meta mk-plan-note', n));
    el.appendChild(h(doc, 'p', 'mk-meta', card.lane_check_ok ? 'Lane check: passed.' : 'Lane check: not passed. Nothing starts until the plan is edited.', { 'data-lane-check': card.lane_check_ok ? 'ok' : 'failed' }));
    const actions = h(doc, 'div', 'mk-card-actions');
    const all = h(doc, 'button', 'mk-btn mk-btn-primary', 'Start all', { type: 'button', 'data-action': 'startAll' });
    all.addEventListener('click', (e) => {
      if (!isBlueClick(e)) { say(refusalWords('not-blue')); return; }
      const res = startAllCalls(card, started);
      if (!res.ok) { say(refusalWords(res.reason)); return; }
      if (!callHandler('onStartAll', [res.calls], say)) return;
      if (res.waiting.length) say(`Starting ${res.calls.length}; ${res.waiting.join(', ')} wait${res.waiting.length === 1 ? 's' : ''} for their turn.`);
    });
    actions.appendChild(all);
    const why = h(doc, 'button', 'mk-btn', 'Why?', { type: 'button', 'data-action': 'why' });
    const whyLine = h(doc, 'p', 'mk-meta mk-plan-why', '', { 'data-why': '' });
    why.addEventListener('click', (e) => {
      if (!isBlueClick(e)) { say(refusalWords('not-blue')); return; }
      const res = whyAnswer(card);
      if (res.show) { whyLine.textContent = res.show; return; }
      const showWhy = (t) => { whyLine.textContent = t; };
      if (callHandler('onWhy', [res.ask], showWhy)) whyLine.textContent = 'Asking Mako why…';
    });
    actions.appendChild(why);
    el.appendChild(actions);
    el.appendChild(whyLine);
    el.appendChild(status);
    return el;
  }

  /** Draw the conversation's entries (from conversation()) as messages, small cards and lines. */
  function renderEntries(doc, entries) {
    const frag = h(doc, 'div', 'mk-convo-log', null, { role: 'log', 'aria-label': 'Conversation with Mako' });
    for (const e of Array.isArray(entries) ? entries : []) {
      if (e.type === 'message') {
        const m = h(doc, 'div', `mk-msg mk-msg-${e.from === 'blue' ? 'blue' : 'mako'}`, null, { 'data-entry': 'message', 'data-from': e.from });
        m.appendChild(h(doc, 'p', 'mk-overline', e.from === 'blue' ? 'You' : 'Mako'));
        m.appendChild(h(doc, 'p', 'mk-msg-text', e.text));
        frag.appendChild(m);
      } else if (e.type === 'worker' || e.type === 'receipt' || e.type === 'refusal') {
        const red = e.type === 'refusal' || (e.type === 'receipt' && e.receipt_state !== 'ok') || e.state === 'needs_you' || e.state === 'stalled';
        const c = h(doc, 'div', `mk-card mk-card-small${red ? ' mk-card-alert' : ''}`, null, { 'data-entry': e.type });
        c.appendChild(h(doc, 'p', 'mk-meta', e.text));
        if (e.type === 'receipt' && e.receipt_state === 'ok') {
          for (const cl of e.claims) c.appendChild(h(doc, 'p', 'mk-meta mk-claim', `${cl.text} (${cl.certainty.replace(/_/g, ' ')})`, { 'data-certainty': cl.certainty }));
          for (const q of e.questions) c.appendChild(h(doc, 'p', 'mk-meta mk-claim-question', `Asks: ${q}`));
        }
        frag.appendChild(c);
      } else {
        frag.appendChild(h(doc, 'p', `mk-meta mk-convo-line${e.type === 'unreadable' ? ' mk-shark-error' : ''}`, e.text, { 'data-entry': e.type }));
      }
    }
    return frag;
  }

  // ---- A worker's question (V2b, S80 part 2c (d)) --------------------------------------------------
  // A worker asks Blue through its one tool, "ask" (composer/worker-server.js). Main answers
  // composer-questions-read with { state, reason, questions }; each question becomes a card whose
  // buttons (or text box) answer it, on Blue's own click only. The question is the worker's text.

  const QUESTION_ID_RE = /^[0-9a-z_-]{1,64}$/; // composer-app.js answerQuestion takes only this
  const ANSWER_MAX = 1000; // worker-server.js answer()
  const LISTENER_STATES = Object.freeze(['not_started', 'stopped', 'starting', 'listening', 'failed']); // worker-wiring.js, composer-app.js
  const MOVE_GUARD_MS = 500; // a click this soon after a card came or went may have been meant for another
  const QUESTION_WORDS = Object.freeze({
    late: 'The worker had already stopped waiting, so your answer did not reach it.',
    expired: 'The worker stopped waiting for an answer.',
    ended: 'This question closed before you answered it: its worker ended or was replaced.',
    cut: 'This question closed before you answered it: Mako\'s connection to its workers stopped.',
    moved: 'The cards had just moved, so nothing was sent. Click again.',
  });

  /** Main's answer -> { ok, questions, unreadable, down } or { ok: false, reason }. */
  function readQuestions(res) {
    if (!isObj(res) || !Array.isArray(res.questions) || !LISTENER_STATES.includes(res.state)) return refuse('questions-malformed');
    const questions = [];
    let unreadable = 0;
    for (const q of res.questions) {
      const opts = isObj(q) ? q.options : undefined;
      const good = isObj(q) && typeof q.question_id === 'string' && QUESTION_ID_RE.test(q.question_id)
        && !questions.some((x) => x.question_id === q.question_id)
        && typeof q.question === 'string' && !!q.question.trim() && typeof q.waiting === 'boolean'
        && (opts === null || opts === undefined || (Array.isArray(opts) && opts.length > 0 && opts.every((o) => typeof o === 'string' && o.trim())));
      if (!good) { unreadable++; continue; }
      questions.push({ question_id: q.question_id, question: q.question, options: opts || null, waiting: q.waiting, who: isId(q.lane_id) ? q.lane_id : (isId(q.pane_id) ? q.pane_id : 'A worker') });
    }
    // Only a listener that failed is said: before the Composer starts there is no worker to ask.
    const down = res.state === 'failed' ? (str(res.reason, 200) || 'no reason given') : null;
    return { ok: true, questions, unreadable, down };
  }

  /**
   * The question cards under `host`. deps: answer(questionId, text) -> Promise of main's answer
   * ({ ok, delivered, reason }); log(reason, error?) for a failed send; now() (optional). show(readQuestions' answer) adds and
   * updates cards and never redraws one that stands, so what Blue is typing survives a refresh. A
   * card leaves by itself only once its answer has reached the worker; one that ended another way
   * says so and stays until Blue closes it.
   */
  function createQuestionCards(doc, host, deps) {
    const cards = new Map(); // question_id -> card
    const now = typeof deps.now === 'function' ? deps.now : () => performance.now(); // never set back, as the PC's clock can be
    let movedAt = -Infinity;
    const justMoved = () => now() - movedAt < MOVE_GUARD_MS;
    const line = h(doc, 'p', 'mk-meta mk-shark-error', '', { 'data-questions-note': '' });
    let lineOn = false;
    const note = (text) => {
      if (line.textContent !== text) line.textContent = text;
      if (!!text === lineOn) return;
      if (text) host.appendChild(line); else line.remove();
      lineOn = !!text;
      movedAt = now();
    };

    function make(q) {
      const el = h(doc, 'article', 'mk-card mk-card-alert', null, { 'data-kind': 'worker-question', 'data-question': q.question_id, 'aria-label': `Question from ${q.who}` });
      const head = h(doc, 'div', 'mk-card-head');
      head.appendChild(h(doc, 'span', 'mk-chip', 'Question'));
      head.appendChild(h(doc, 'span', 'mk-meta', `${q.who} (a worker) asks:`));
      el.appendChild(head);
      el.appendChild(h(doc, 'p', 'mk-question mk-msg-text', str(q.question, 1000)));
      const status = h(doc, 'p', 'mk-meta', '', { 'aria-live': 'polite', 'data-question-status': '' });
      const acts = h(doc, 'div', 'mk-card-actions');
      const controls = [];
      const c = { el, state: 'open', busy: false, box: null };
      const lock = (on) => { for (const x of controls) x.disabled = on; };

      // It can't be answered any more: the buttons go, the reason and Close stay.
      c.settle = (state, words) => {
        c.state = state;
        acts.replaceChildren();
        if (c.box) c.box.readOnly = true; // what Blue typed stays, so he can copy it
        status.textContent = words;
        if (state === 'sent') return;
        movedAt = now(); // Close takes the place of an answer button
        const close = h(doc, 'button', 'mk-btn', 'Close', { type: 'button', 'data-action': 'closeQuestion' });
        close.addEventListener('click', (e) => {
          if (!isBlueClick(e)) { status.textContent = refusalWords('not-blue'); return; }
          if (justMoved()) return; // the second half of a double click: the reason stays, to be read
          if (c.state !== 'expired') { drop(q.question_id); return; }
          // Main keeps an expired question until it is answered (and at most 3 per worker), so
          // closing it sends an answer main drops: a worker that stopped waiting never gets one.
          if (c.busy) return;
          c.busy = true;
          close.disabled = true;
          Promise.resolve().then(() => deps.answer(q.question_id, q.options ? q.options[0] : 'closed')).then((r) => {
            if (r && (r.ok === true || r.delivered === false || r.reason === 'no such question waiting')) { drop(q.question_id); return; }
            c.busy = false;
            close.disabled = false;
            status.textContent = `Not closed: ${str(r && r.reason, 200) || 'Mako gave no reason'}. Try again.`;
            deps.log('close-refused');
          }).catch((err) => { c.busy = false; close.disabled = false; status.textContent = 'Not closed: Mako did not answer. Try again.'; deps.log('close-failed', err); });
        });
        acts.appendChild(close);
      };

      const send = (e, text) => {
        if (!isBlueClick(e)) { status.textContent = refusalWords('not-blue'); return; }
        if (c.busy || c.state !== 'open') return;
        if (justMoved()) { status.textContent = QUESTION_WORDS.moved; return; }
        if (!text.trim()) { status.textContent = 'Type an answer first.'; return; }
        c.busy = true;
        lock(true);
        status.textContent = 'Sending…';
        Promise.resolve().then(() => deps.answer(q.question_id, text)).then((r) => {
          c.busy = false;
          if (r && r.ok === true && r.delivered === true) { c.settle('sent', `Sent to ${q.who}: ${str(text, 80)}`); return; }
          if (r && r.delivered === false) { c.settle('late', QUESTION_WORDS.late); return; }
          lock(false);
          status.textContent = `Not sent: ${str(r && r.reason, 200) || 'Mako gave no reason'}. Try again.`;
          deps.log('answer-refused');
        }).catch((err) => {
          c.busy = false;
          lock(false);
          status.textContent = 'Not sent: Mako did not answer. Try again.';
          deps.log('answer-failed', err);
        });
      };

      if (q.options) {
        for (const o of q.options) {
          const b = h(doc, 'button', 'mk-btn', str(o, 80), { type: 'button', 'data-action': 'answer' });
          b.addEventListener('click', (e) => send(e, o));
          controls.push(b);
          acts.appendChild(b);
        }
      } else {
        const wrap = h(doc, 'div', 'mk-message-box');
        c.box = h(doc, 'textarea', 'mk-message-input', null, { rows: '2', maxlength: String(ANSWER_MAX), placeholder: 'Your answer', 'aria-label': `Your answer to ${q.who}` });
        wrap.appendChild(c.box);
        el.appendChild(wrap);
        const b = h(doc, 'button', 'mk-btn mk-btn-primary', 'Answer', { type: 'button', 'data-action': 'answer' });
        b.addEventListener('click', (e) => send(e, c.box.value));
        controls.push(b, c.box);
        acts.appendChild(b);
      }
      el.appendChild(acts);
      el.appendChild(status);
      return c;
    }

    function drop(id) {
      const c = cards.get(id);
      if (c) { c.el.remove(); cards.delete(id); movedAt = now(); }
    }

    function show(res) {
      if (!res || res.ok !== true) { note(`Workers' questions can't be read (${str(res && res.reason, 60) || 'read-failed'}).`); return; }
      const listed = new Map(res.questions.map((q) => [q.question_id, q]));
      for (const [id, c] of [...cards]) {
        const q = listed.get(id);
        if (c.busy) continue; // its own answer says how it ended
        if (c.state === 'sent') { if (!q) drop(id); continue; }
        if (!q && (c.state === 'open' || c.state === 'expired')) c.settle('ended', res.down ? QUESTION_WORDS.cut : QUESTION_WORDS.ended);
        else if (q && !q.waiting && c.state === 'open') c.settle('expired', QUESTION_WORDS.expired);
      }
      let failed = null; // one card that can't be drawn doesn't keep the others from Blue
      for (const [id, q] of listed) {
        if (cards.has(id)) continue;
        try {
          const c = make(q);
          if (!q.waiting) c.settle('expired', QUESTION_WORDS.expired);
          host.appendChild(c.el);
          cards.set(id, c);
          movedAt = now();
        } catch (err) { failed = err; }
      }
      const say = [];
      if (res.down) say.push(`Workers can't ask you anything: ${res.down}. Restart Mako.`);
      if (res.unreadable) say.push(`${res.unreadable} worker question${res.unreadable === 1 ? '' : 's'} couldn't be read.`);
      note(say.join(' '));
      if (failed) throw failed;
    }

    return { show, size: () => cards.size };
  }

  return {
    CONTRACT_VERSION, EVENT_KINDS, PANE_STATES, EFFORTS, MAX_LANES, MAX_AGENTS, LONG_RUN_MS, MAX_ENTRIES, SHARK_STATES,
    readEvents, conversation, paneMarks, markWords, planCard, startCall, startAllCalls, editCall, whyAnswer,
    sharkState, isBlueClick, refusalWords, renderPlanCard, renderEntries,
    readQuestions, createQuestionCards,
  };
});
