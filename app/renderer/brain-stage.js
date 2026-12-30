'use strict';
// S18: the brain tab's task-node stage, conversation cards and right panel
// (docs/DESIGN-BRIEF-1.1.md section 4). It sits in S66's brain frame (`#makoPanel-brain`).
//
// What this module owns:
//   * the task model: one task per live pane, its state from pane status (S06/S07's hook view),
//     the stall watch (20 minutes of silence or 5 failed tries in a row; a usage stop is never
//     "stalled"),
//     and the urgency order (needs you on top, oldest first; then held, working, queued, ended);
//   * the stage layout: up to 8 nodes, then groups by repo (default), by kind, or none; a click on
//     a group fans its tasks out;
//   * Ctrl+F: find a node by title or content, focus it on the stage, opening its group;
//   * the prompt reader: a numbered menu in a pane's last lines ("Do you want to proceed?" with
//     "1. Yes"), turned into a permission or question card;
//   * the keys a card answer sends: only a digit that the menu on screen offered, or Esc. Nothing
//     from a pane's output is ever written back into a pane (the answer is a key, never text);
//   * the DOM: the stage, the work-flow strip, the conversation column with question and
//     permission cards, the message box shell and the right panel (Right now or In focus).
//
// The shark itself is drawn by shark-renderer.js into this stage's `sharkHost`. Not here yet:
// "What Mako knows" (question 3). The conductor's own content (replies, plan cards, briefs) is S51's.
//
// Every value shown (titles, repos, branches, pane output) is untrusted text, so it reaches the DOM
// only through textContent and setAttribute on fixed attribute names, never as HTML.
//
// Dual browser-<script> / CommonJS module; tested in plain node (brain-stage.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccBrainStage = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  // Node states, most urgent first (brief 3.2 and 4.2). The word goes with the colour, always.
  const STATE_ORDER = Object.freeze(['needs', 'held', 'working', 'idle', 'ended']);
  const STATE_INFO = Object.freeze({
    needs: Object.freeze({ token: 'status-needs', word: 'Needs you' }),
    held: Object.freeze({ token: 'status-held', word: 'Held by Blue' }),
    working: Object.freeze({ token: 'status-working', word: 'Working' }),
    idle: Object.freeze({ token: 'status-idle', word: 'Queued' }),
    ended: Object.freeze({ token: 'status-ended', word: 'Turn ended' }),
  });
  const MAX_NODES = 8;
  const STALL_SILENCE_MS = 20 * 60 * 1000;
  // Issue #463: 5 failed tries in a row (stall-watch.js counts them: a `failed` pane status, back to
  // 0 on `turn ended` or `idle`) stall a pane too, as the control room's header says.
  const STALL_FAILED_TRIES = 5;
  const GROUP_MODES = Object.freeze(['repo', 'kind', 'none']);
  const MAX_PROMPT_LINES = 40;
  const MAX_OPTIONS = 6; // the In-focus card shows 6 answers; a longer menu is answered in the pane

  // Pane status (pane-status-protocol.js STATES) -> node state. `exited` leaves the stage (it stays
  // in the history and in Ctrl+F); `unknown` is shown as queued with its own word, never as working.
  const FROM_PANE_STATUS = Object.freeze({
    attention: 'needs', failed: 'needs', working: 'working', idle: 'idle', 'turn ended': 'ended', unknown: 'idle', exited: 'exited',
  });

  function str(value, max) {
    if (value === undefined || value === null) return '';
    const s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ');
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }
  function num(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
  function minutes(ms) { return ms > 0 ? Math.floor(ms / 60000) : 0; }
  function clock(ms) {
    const d = new Date(ms);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  /**
   * Read the prompt a pane is showing from its last output lines (ANSI already stripped).
   * Claude Code draws a permission request as a question line ("Do you want to proceed?") over a
   * numbered menu ("❯ 1. Yes", "2. Yes, and don't ask again ...", "3. No, and tell Claude ...").
   * The last numbered menu that counts up from 1 wins. Returns null when there is none.
   * kind is 'permission' for ANY menu with an approving choice ("Yes", "Allow", "Proceed" ...;
   * approves()) or a question asking for permission, whatever its wording (so the brain tab never
   * approves anything, #410); anything else with a menu is a 'question'.
   */
  function readPrompt(lines, opts) {
    if (!Array.isArray(lines) || lines.length === 0) return null;
    // Older lines were dropped (by the app's buffer or by this window): a header above them can't
    // be seen, so the request can't be shown whole (see `complete` below).
    const truncated = !!(opts && opts.truncated) || lines.length > MAX_PROMPT_LINES;
    const recent = lines.slice(-MAX_PROMPT_LINES).map((l) => String(l == null ? '' : l));
    const OPTION = /^[\s│|]*(?:[❯›>]\s*)?([1-9])[.)]\s+(.+?)[\s│|]*$/;
    // Walk up from the bottom: collect the last block of consecutive option lines.
    let end = -1;
    for (let i = recent.length - 1; i >= 0; i--) { if (OPTION.test(recent[i])) { end = i; break; } }
    if (end < 0) return null;
    // A live menu is at the bottom of the screen: at most 3 lines after its last option, none of
    // them another reply (a numbered list further up in the agent's answer is not a menu).
    if (recent.length - 1 - end > 3) return null;
    // Only consecutive option lines count. A menu split by a wrapped line no longer counts up from
    // 1 and is refused below: the card then offers only "Open pane", never a guessed key.
    let start = end;
    while (start - 1 >= 0 && OPTION.test(recent[start - 1])) start--;
    const options = [];
    for (let i = start; i <= end; i++) {
      const m = OPTION.exec(recent[i]);
      options.push({ n: Number(m[1]), label: str(m[2].trim(), 80) });
    }
    // The menu must count 1, 2, 3 ... with no gaps, or it isn't a menu we can answer.
    if (options.length < 2 || options.length > MAX_OPTIONS) return null;
    // ... and it has a cursor (❯) on one of its options, which a plain list never has.
    let cursor = false;
    for (let i = start; i <= end; i++) if (/^[\s│|]*[❯›]/.test(recent[i])) cursor = true;
    if (!cursor) return null;
    for (let i = 0; i < options.length; i++) if (options[i].n !== i + 1) return null;
    const clean = (l) => l.replace(/^[\s│|╭╰─]+|[\s│|╮╯─]+$/g, '');
    let question = '';
    let qAt = -1;
    for (let i = start - 1; i >= 0 && i >= start - 6; i--) {
      const t = clean(recent[i]);
      if (t) { question = str(t, 200); qAt = i; break; }
    }
    // What the request is about: the lines above the question, back to the tool's header (Claude
    // Code draws "Bash command" or "● Bash(...)" and then the command). All of it is shown on the
    // card and is part of the signature, so two requests that differ only in their command differ.
    // `complete` says the header was found and nothing older was dropped.
    // Every line above the question is read, back to the start of what the app holds for this
    // pane (it forgets a pane's lines each time the pane starts working again), with no stop at a
    // blank line. The TOPMOST header wins, so a command or description line that looks like a
    // header can only add lines to the card, never hide any. If older lines were dropped, a real
    // header may be among them, so the request is marked incomplete.
    const block = [];
    for (let i = 0; i < qAt; i++) { const t = clean(recent[i]); if (t) block.push(t); }
    let top = -1;
    for (let k = 0; k < block.length; k++) if (TOOL_HEADER.test(block[k])) { top = k; break; }
    const complete = top >= 0 && !truncated;
    const detail = (top >= 0 ? block.slice(top) : block.slice(-12)).map((t) => str(t, 200));
    // Any menu that offers an approving choice ("Yes", "Allow", "Approve", "Proceed" ...) anywhere,
    // or asks "Do you want to ...", is treated as a permission request, whatever else the line above
    // it says (a wrapped question can hide "Do you want to"), so the brain tab never approves
    // anything (#410: an approval menu not worded "Yes" was a question with answer buttons).
    const permission = options.some((o) => approves(o.label)) || ASKS_PERMISSION.test(question);
    return { kind: permission ? 'permission' : 'question', question, detail, complete, options };
  }

  /**
   * A pane's last output lines, read from its terminal screen (xterm's buffer, which the pane already
   * keeps with a bounded scrollback) instead of a second parser of the PTY stream (#235: ordinary
   * panes keep no parsed copy of their output). rows: the buffer rows to read, top to bottom, each
   * { text, wrapped } where `wrapped` means the row continues the row above it. A wrapped row is
   * joined to its line; each line loses a leading or trailing │ border, as the old terminal parser
   * did, and screen noise (blank lines, borders, spinners, "esc to interrupt") is dropped with that
   * parser's own isChrome. At most `max` lines are kept (the newest); truncated says that older
   * lines were left out, here or by the caller (cutAbove), so readPrompt marks a request incomplete.
   */
  function screenLines(rows, opts) {
    const o = opts || {};
    if (typeof o.isChrome !== 'function') throw refusal('chrome-filter-missing');
    const max = Number.isInteger(o.max) && o.max > 0 ? o.max : MAX_PROMPT_LINES;
    const joined = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const text = row && typeof row.text === 'string' ? row.text : '';
      if (row && row.wrapped === true && joined.length) joined[joined.length - 1] += text;
      else joined.push(text);
    }
    const lines = [];
    for (const raw of joined) {
      const text = raw.replace(/^[│┃]\s?|\s?[│┃]$/g, '').trimEnd();
      if (!o.isChrome(text)) lines.push(text);
    }
    const truncated = o.cutAbove === true || lines.length > max;
    return { lines: lines.length > max ? lines.slice(-max) : lines, truncated };
  }

  // S18 (brief 4.4): Peek, on the In-focus card of a working pane, shows its last lines as they are on
  // its screen (screenLines' output: noise already dropped), read only, without opening the pane.
  // input: a pane's input as readPane gives it ({ lines, linesTruncated }), or null for a closed pane.
  // Returns { lines, cut } (each line at most PEEK_LINE_CHARS, cut with "…"; blank lines at either
  // end dropped; cut says older lines were left out), or null when there is no pane to read.
  const PEEK_LINES = 12;
  const PEEK_LINE_CHARS = 200;
  function peekLines(input) {
    if (!input || typeof input !== 'object') return null;
    const all = (Array.isArray(input.lines) ? input.lines : []).map((l) => {
      const t = typeof l === 'string' ? l.trimEnd() : '';
      return t.length > PEEK_LINE_CHARS ? `${t.slice(0, PEEK_LINE_CHARS - 1)}…` : t;
    });
    while (all.length && !all[all.length - 1].trim()) all.pop();
    let start = Math.max(0, all.length - PEEK_LINES);
    const cut = input.linesTruncated === true || start > 0;
    while (start < all.length && !all[start].trim()) start += 1;
    return { lines: all.slice(start), cut };
  }

  // A stable signature of a prompt, so a click is checked against the prompt still on screen.
  function promptSignature(prompt) {
    if (!prompt) return '';
    return JSON.stringify([prompt.kind, prompt.detail || [], prompt.complete === true, prompt.question, prompt.options.map((o) => [o.n, o.label])]);
  }

  // The first line of a tool request in Claude Code's permission prompt.
  // A whole line, case-sensitive, so a command or description line that merely starts with one
  // of these words doesn't count.
  const TOOL_HEADER = /^(● [A-Z][\w-]*\(.*|Bash command|Edit file|Create file|Write file|Read file|Fetch|Web search|Tool use|MCP tool)$/;

  // An option that widens what the agent may do beyond this one request. The brain tab never
  // offers one as a button; Blue picks it in the pane if he wants it.
  const WIDENING = /don'?t ask|always|\ball\b|session|auto-?accept|bypass/i;
  function widens(label) { return WIDENING.test(String(label || '')); }
  // A choice that approves or goes ahead with something, whatever its wording (#410). The brain tab
  // never sends one; Blue picks it in the pane. Its first word decides, so "No, don't proceed"
  // stays a choice a card may send.
  const APPROVING = /^(?:yes|y|yeah|yep|sure|ok(?:ay)?|allow|approve|accept|agree|proceed|continue|go(?:\s+ahead)?|run|execute|apply|confirm|trust|grant|permit|enable|install|overwrite|replace|delete|remove|commit|push|merge|deploy|send|submit)\b/i;
  // Leading symbols, brackets and quotes ("✔ Allow", "(Recommended) Allow", "\"Yes\"") are skipped
  // first, so they can't hide the word. A label is read twice and approves if either reading does
  // (#780): once skipping only symbols and round brackets (so "[ok]" still reads "ok"), and once
  // also skipping tags in square, curly or angle brackets and a leading "Word:" or "Word -"
  // ("[Recommended] Allow", "{default} Yes", "<b>Yes</b>", "Recommended: Proceed"). A dash counts
  // only after a space, so a hyphenated first word ("Re-run the tests") stays one word.
  const LEAD_SYMBOLS = /^(?:\([^)]*\)|[^A-Za-z])+/;
  const LEAD_TAGS = /^(?:\([^)]*\)|\[[^\]]*\]|\{[^}]*\}|<[^>]*>|[A-Za-z]+(?:\s*:|\s+[\-\u2013\u2014])|[^A-Za-z])+/;
  function approves(label) {
    const s = String(label || '');
    return APPROVING.test(s.replace(LEAD_SYMBOLS, '')) || APPROVING.test(s.replace(LEAD_TAGS, ''));
  }
  // A question line that asks for permission, however its choices are worded.
  const ASKS_PERMISSION = /\bdo you want (?:me )?to\b|\b(?:allow|approve|permission|permit|trust)\b/i;
  // Kept for the follow-up that brings Allow once back (nothing calls it in this PR): it allows
  // only when the whole request is shown (header to question) and the menu has a plain "Yes".
  function allowOnceOption(prompt) {
    if (!prompt || prompt.kind !== 'permission') return null;
    if (!Array.isArray(prompt.detail) || prompt.detail.length === 0 || prompt.complete !== true) return null;
    // Only a plain "Yes" (with at most a bracketed hint), never "Yes, and ...".
    const o = prompt.options.find((x) => /^Yes\.?(\s*\([^)]*\))?$/i.test(x.label) && !widens(x.label));
    return o ? o.n : null;
  }

  /**
   * The keys a card action sends to the pane, or a refusal. The only keys this module ever
   * produces are one digit the menu on screen offered, or Esc.
   * action: 'allowOnce' | 'deny' | 'answer' | 'interrupt'; answerId: 'opt-<n>' for 'answer'.
   * clickedSignature: the prompt the card showed; current: the prompt on screen now.
   */
  function keysForAction(action, task, clickedSignature, answerId) {
    if (!task) return { ok: false, reason: 'task-gone' };
    if (action === 'interrupt') {
      // A pane stalled on failed tries while its status is `failed` has no turn running: no Esc (#772).
      return task.state === 'working' || (task.stalled && task.status !== 'failed') ? { ok: true, keys: '\u001b' } : { ok: false, reason: 'not-working' };
    }
    if (task.state !== 'needs' || !task.prompt) return { ok: false, reason: 'no-prompt' };
    if (promptSignature(task.prompt) !== clickedSignature) return { ok: false, reason: 'prompt-changed' };
    if (action === 'deny') return task.prompt.kind === 'permission' ? { ok: true, keys: '\u001b' } : { ok: false, reason: 'not-permission' };
    // Allow once is answered in the pane for now: the pane output Mako reads can miss a line of
    // the command (screenLines drops some lines as screen noise), so the brain tab never
    // approves a command. allowOnceOption stays for the follow-up that brings it back once the
    // real prompt layout is checked (BLUE-CHECKLIST.md step 86).
    if (action === 'allowOnce') return { ok: false, reason: 'allow-in-pane' };
    if (action === 'answer') {
      const m = /^opt-([1-9])$/.exec(String(answerId || ''));
      if (!m) return { ok: false, reason: 'bad-answer' };
      const n = Number(m[1]);
      const opt = task.prompt.options.find((o) => o.n === n);
      if (!opt) return { ok: false, reason: 'bad-answer' };
      if (task.prompt.kind === 'permission' || approves(opt.label)) return { ok: false, reason: 'allow-in-pane' };
      if (widens(opt.label)) return { ok: false, reason: 'widening-option' };
      return { ok: true, keys: String(n) };
    }
    return { ok: false, reason: 'unknown-action' };
  }

  /**
   * Build one task from what the app knows about a pane.
   * input: { id, title, repo, branch, role, model, authority, holder, status, statusSince,
   *          lastOutputAt, usageResetAt, held, lines, staleFrom, failedTries, recovered }
   * staleFrom: 'working' when the pane's status aged from working into a stale unknown.
   * failedTries: the stall watch's count of failed tries in a row (stall-watch.js), 0 if absent.
   * recovered: true when the stall watch saw the pane's new turn clearly work since its last failed
   *   try (stall-watch.js, RECOVERED_MS): a pane still working is then not stalled by its tries.
   * receiptOutcome: S80 (D-161 follow-up 1): the checked `outcome` of the worker's receipt for the
   *   turn that just ended ('done' or 'failed', contracts.js ReceiptSchema), or absent. A turn that
   *   ended with a `failed` receipt shows "Failed", never "Turn ended"; any other value, or a pane
   *   whose turn hasn't ended, keeps the pane status's own word, so a receipt from an earlier turn
   *   can't mark a pane that is working again.
   * Returns null for an exited pane (it leaves the stage) or input without an id.
   */
  function buildTask(input, now) {
    const p = input || {};
    if (typeof p.id !== 'string' || !p.id) return null;
    const t = num(now) || Date.now();
    // A status that only aged out of working (no hook event for about 2 minutes on a long command)
    // keeps its last trusted state, as the control room does (control-focus.js noteView): the node
    // says Working and its Interrupt sends Esc, never "Status unknown" and "That pane isn't working".
    const staleWorking = p.status === 'unknown' && p.staleFrom === 'working';
    const status = staleWorking ? 'working' : p.status;
    const mapped = FROM_PANE_STATUS[status] || 'idle';
    const since = num(p.statusSince);
    const task = {
      id: p.id,
      title: str(p.title, 120) || 'Untitled task',
      holder: str(p.holder, 40) || (p.role ? str(p.role, 40) : 'agent'),
      repo: str(p.repo, 80),
      branch: str(p.branch, 120),
      role: str(p.role, 40),
      model: str(p.model, 40),
      authority: str(p.authority, 20),
      kind: str(p.role, 40) || 'shell',
      status: typeof status === 'string' ? status : 'unknown',
      since,
      waitingMin: since === null ? 0 : minutes(t - since),
      state: mapped,
      word: STATE_INFO[mapped] ? STATE_INFO[mapped].word : '',
      stalled: false,
      silent: false, // stalled by the silence rule (not by failed tries), for the Activity list's time
      prompt: null,
      latest: '',
      lastOutputAt: num(p.lastOutputAt),
    };
    if (mapped === 'exited') { task.word = 'Exited'; return task; }
    if (status === 'unknown' || !Object.prototype.hasOwnProperty.call(FROM_PANE_STATUS, status)) task.word = 'Status unknown';
    if (p.status === 'failed') task.word = 'Failed';
    if (mapped === 'ended' && p.receiptOutcome === 'failed') { task.word = 'Failed'; task.receiptFailed = true; }
    if (p.held === true && mapped !== 'needs') { task.state = 'held'; task.word = STATE_INFO.held.word; }
    const lines = Array.isArray(p.lines) ? p.lines : [];
    for (let i = lines.length - 1; i >= 0; i--) { const l = str(lines[i], 200).trim(); if (l) { task.latest = l; break; } }
    if (task.state === 'needs' && p.status === 'attention') task.prompt = readPrompt(lines, { truncated: p.linesTruncated === true });
    // Stall watch (V7): a usage stop is never stalled; otherwise 5 failed tries in a row (while
    // failed, or still working until the new turn has clearly worked), or 20 minutes of silence.
    const reset = num(p.usageResetAt);
    const tries = num(p.failedTries) || 0;
    const workingNow = task.state === 'working' || staleWorking;
    if (reset !== null && reset > t) {
      task.word = `Waiting for reset at ${clock(reset)}`;
    } else if (tries >= STALL_FAILED_TRIES && ((workingNow && p.recovered !== true) || p.status === 'failed')) {
      task.state = 'needs'; task.stalled = true; task.word = 'Stalled';
    } else if (workingNow) {
      // A hung pane sends no hook events, so pane status ages its `working` into `unknown` (reason
      // stale) after about 2 minutes; the app passes staleFrom 'working' so the watch still runs.
      const last = num(p.lastOutputAt);
      const silent = last !== null && t - last >= STALL_SILENCE_MS;
      if (silent) { task.state = 'needs'; task.stalled = true; task.silent = true; task.word = 'Stalled'; }
    }
    return task;
  }

  // S18 (docs/DESIGN-BRIEF-1.1.md 4.1, item 7): the right panel's Activity list, "an Activity list
  // with times". Kept in memory only (a restart starts it again), at most ACTIVITY_KEPT entries.
  const ACTIVITY_KEPT = 200;
  const ACTIVITY_SHOWN = 8;

  // A silence stall is worked out only when the panes are read, so its line takes the time the silence
  // passed the limit (last output + STALL_SILENCE_MS), not the read's; every other change, the read's.
  // Never before the last note (notedAt), which still saw the pane not stalled (a usage wait, say).
  function changedAt(task, t, notedAt) {
    const silentAt = task.silent === true && typeof task.lastOutputAt === 'number' ? task.lastOutputAt + STALL_SILENCE_MS : null;
    return silentAt !== null && silentAt <= t ? Math.max(silentAt, num(notedAt) || 0) : t;
  }
  /**
   * The changes between the last note of each task and this one, for the Activity list: a
   * task that appears, or comes back after it closed ("New"), whose state word changes (Working,
   * Needs you, Stalled, Turn ended, Failed, ...), or that is gone ("Closed"). A task still exited,
   * or still closed, adds nothing, and neither does a quiet working pane's stale aging.
   * prev: Map(id -> task), what was last noted; built: the tasks now (from buildTask); t: the time in
   * ms. A new pane whose status isn't known yet is just "New". Returns [{ at, id, title, word }]. Pure.
   */
  function activityChanges(prev, built, t) {
    const out = [];
    const seen = new Set();
    const before = prev instanceof Map ? prev : new Map();
    for (const b of Array.isArray(built) ? built : []) {
      if (!b || typeof b.id !== 'string') continue;
      seen.add(b.id);
      const old = before.get(b.id);
      // A pane that comes back after it was closed is new again.
      if (!old || (old.state === 'exited' && b.state !== 'exited')) out.push({ at: t, id: b.id, title: b.title, word: b.state === 'exited' ? b.word : b.word === 'Status unknown' ? 'New' : `New, ${b.word}` });
      else if (old.word !== b.word) out.push({ at: changedAt(b, t, old.at), id: b.id, title: b.title, word: b.word });
    }
    for (const [id, old] of before) if (!seen.has(id) && old.state !== 'exited') out.push({ at: t, id, title: old.title, word: 'Closed' });
    return out;
  }

  /**
   * When a pane is waiting for its usage window to reset, that reset time in ms; otherwise null.
   * It uses the control room's own rule (stall-watch.js, passed in as `sw`): a 5-hour or weekly
   * window full and not yet reset, and the pane working and silent for a minute, or failed. A
   * status that aged from working into a stale unknown counts as working, as the stall check does.
   * p: { status, staleFrom, lastOutputAt }; usage: S11's usage read (or null).
   */
  function usageResetAt(p, usage, now, sw) {
    if (!p || !sw || typeof sw.usageResetMs !== 'function' || typeof sw.classify !== 'function') return null;
    const t = num(now) || Date.now();
    const resetMs = sw.usageResetMs(usage, t);
    if (resetMs === null || resetMs === undefined) return null;
    const state = p.status === 'unknown' && p.staleFrom === 'working' ? 'working' : p.status;
    const last = num(p.lastOutputAt);
    const shown = sw.classify({ state, lastOutputMs: last === null ? undefined : last, failedTries: 0 }, t, resetMs);
    return shown && shown.kind === 'usage-wait' ? resetMs : null;
  }

  /**
   * The brain tab's stored status for a pane after a pane-status view arrives, or null when nothing
   * changed. prev: the stored { state, reason, staleFrom } (or null); view: { state, reason }.
   * A stale unknown remembers that the pane was working, so the stall watch keeps running on it
   * (pane status ages a silent working pane into unknown after about 2 minutes). For an unknown
   * state the reason counts too: a stale unknown that becomes another unknown (status reporting
   * removed, for example) is a new status and forgets the working history, so the pane is never
   * called Stalled once reporting is off.
   */
  function nextStatus(prev, view) {
    const state = view && typeof view.state === 'string' ? view.state : 'unknown';
    const reason = state === 'unknown' && view && typeof view.reason === 'string' ? view.reason : '';
    if (prev && prev.state === state && (prev.reason || '') === reason) return null;
    const staleFrom = state === 'unknown' && reason === 'stale' && prev
      ? (prev.state === 'working' ? 'working' : (prev.staleFrom || '')) : '';
    return { state, reason, staleFrom };
  }

  // Most urgent first: by state, then oldest first (the longest wait on top).
  function orderTasks(tasks) {
    const live = (Array.isArray(tasks) ? tasks : []).filter((x) => x && x.state !== 'exited');
    return live.slice().sort((a, b) => {
      const d = STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state);
      if (d !== 0) return d;
      const sa = a.since === null ? Infinity : a.since;
      const sb = b.since === null ? Infinity : b.since;
      if (sa !== sb) return sa - sb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  function mostUrgent(tasks) { return orderTasks(tasks)[0] || null; }

  /**
   * What the stage draws: nodes (single tasks) and groups (a repo or kind with a count, coloured
   * by its most urgent task). Groups appear only past 8 tasks; mode 'none' never groups.
   * expanded: the group key whose tasks are fanned out (its tasks become nodes again).
   */
  function stageItems(tasks, mode, expanded) {
    const ordered = orderTasks(tasks);
    const m = GROUP_MODES.includes(mode) ? mode : 'repo';
    if (ordered.length <= MAX_NODES || m === 'none') return ordered.map((t) => ({ type: 'task', task: t }));
    const groups = new Map();
    for (const t of ordered) {
      const key = m === 'repo' ? (t.repo || 'No repo') : (t.kind || 'shell');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    const items = [];
    for (const [key, list] of groups) {
      if (key === expanded) for (const t of list) items.push({ type: 'task', task: t, group: key });
      else items.push({ type: 'group', key, mode: m, count: list.length, state: list[0].state, top: list[0], ids: list.map((t) => t.id) });
    }
    // Keep the urgency order across groups and fanned-out tasks.
    const rank = (it) => STATE_ORDER.indexOf(it.type === 'task' ? it.task.state : it.state);
    const since = (it) => { const s = it.type === 'task' ? it.task.since : it.top.since; return s === null ? Infinity : s; };
    return items.sort((a, b) => (rank(a) - rank(b)) || (since(a) - since(b)));
  }

  /**
   * Where each item sits, as fractions of the stage (x, y in 0..1). Higher = more urgent: one row
   * per state present, in urgency order; left and right only spread the row out, they carry no
   * meaning. The middle column is left for the shark.
   */
  function layoutItems(items) {
    const list = Array.isArray(items) ? items : [];
    const rows = [];
    for (const it of list) {
      const s = it.type === 'task' ? it.task.state : it.state;
      let row = rows.find((r) => r.state === s);
      if (!row) { row = { state: s, items: [] }; rows.push(row); }
      row.items.push(it);
    }
    const out = [];
    rows.forEach((row, r) => {
      const y = rows.length === 1 ? 0.2 : 0.12 + (0.76 * r) / (rows.length - 1);
      const n = row.items.length;
      row.items.forEach((it, i) => {
        // Spread across the width, skipping the shark's middle fifth.
        const slots = [];
        for (let k = 0; k < n; k++) {
          const f = n === 1 ? 0.25 : (k / (n - 1));
          slots.push(f < 0.5 ? 0.06 + f * 0.68 : 0.62 + (f - 0.5) * 0.64);
        }
        out.push({ item: it, x: Math.min(0.94, slots[i]), y });
      });
    });
    return out;
  }

  /**
   * Issue #873: where each node of one row sits, in pixels. Centred on its point, as the stage always
   * drew it, a node near the stage's edge reached past the frame and was cut off (at x 0.06 on a
   * 526-pixel stage, a 176-pixel node started 56 pixels left of it). packRow keeps the centred
   * places and moves a node only as far as it must: a pass from the left pushes each node right of
   * the edge and of its left neighbour (with a gap), and a pass from the right pulls each one left of
   * the edge and of its right neighbour. Nodes that fitted apart stay apart, so no node covers
   * another's label or catches its clicks (Codex on #883). Only a row whose nodes are wider than the
   * stage altogether still overlaps, each step scaled to its node's width so each node shows part of
   * itself, and even then every node stays inside the stage.
   * items: [{ c, w }] in left-to-right order (centre and width, pixels). Returns each one's left.
   */
  function packRow(items, width, gap) {
    const list = Array.isArray(items) ? items : [];
    const W = num(width) !== null && width > 0 ? width : 0;
    const g0 = num(gap) !== null && gap > 0 ? gap : 0;
    const w = list.map((it) => Math.min(W, Math.max(0, num(it && it.w) || 0)));
    const n = list.length;
    const total = w.reduce((a, b) => a + b, 0);
    // Nodes wider than the stage altogether (review runs 3 and 4 on #883): each step to the next
    // node is its own width scaled down by one factor, so every step is above zero whatever the
    // widths, every node stays inside the stage, and no node lies wholly under another.
    const head = total - (n ? w[n - 1] : 0);
    if (n > 1 && total > W && head > 0) {
      // The factor is the smallest that keeps every node's right edge inside the stage, so no clamp
      // ever moves a node back over the one before it (review run 5 on #883).
      let scale = Infinity;
      let prefix = 0;
      for (let i = 1; i < n; i++) { prefix += w[i - 1]; if (prefix > 0) scale = Math.min(scale, (W - w[i]) / prefix); }
      let at = 0;
      return w.map((wi) => { const l = at; at += wi * scale; return Math.max(0, l); });
    }
    // Nodes that fit only with a smaller gap: shrink it (never below zero here).
    const g = n > 1 ? Math.min(g0, Math.max(0, (W - total) / (n - 1))) : g0;
    const left = list.map((it, i) => (num(it && it.c) !== null ? it.c : W / 2) - w[i] / 2);
    for (let i = 0; i < left.length; i++) left[i] = Math.max(left[i], 0, i ? left[i - 1] + w[i - 1] + g : 0);
    for (let i = left.length - 1; i >= 0; i--) left[i] = Math.min(left[i], W - w[i], i < left.length - 1 ? left[i + 1] - g - w[i] : Infinity);
    return left.map((l, i) => Math.min(Math.max(0, l), W - w[i]));
  }
  const NODE_GAP = 8;

  /**
   * Issue #873: the widest each of n nodes may be so that the row, gaps included, fits a stage W
   * pixels wide (whole pixels, rounded down; never below zero).
   */
  function fitWidth(n, width, gap) {
    const k = Math.max(1, Math.floor(num(n) || 1));
    const W = num(width) !== null && width > 0 ? width : 0;
    const g = num(gap) !== null && gap > 0 ? gap : 0;
    return Math.max(0, Math.floor((W - (k - 1) * g) / k));
  }

  /**
   * Ctrl+F: tasks whose title or content matches every word of the query, title matches first.
   * Content is the repo, branch, holder, latest line and the prompt's question. Exited tasks are
   * found too (nothing disappears).
   */
  function findTasks(tasks, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length) return [];
    const scored = [];
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t) continue;
      const title = t.title.toLowerCase();
      const content = [t.repo, t.branch, t.holder, t.latest, t.prompt ? t.prompt.question : ''].join(' ').toLowerCase();
      if (!words.every((w) => title.includes(w) || content.includes(w))) continue;
      const score = words.filter((w) => title.includes(w)).length;
      scored.push({ t, score });
    }
    return scored.sort((a, b) => b.score - a.score).map((x) => x.t);
  }

  // The work-flow strip's three boxes (brief 4.1 item 4) and the node states each one holds:
  // the same split the strip counted before it became links (queued; waiting on Blue or working;
  // finished).
  const FLOW_BOXES = Object.freeze({
    inbox: Object.freeze({ label: 'Inbox', states: Object.freeze(['idle']), what: 'Panes queued or not started yet.', empty: 'No queued panes right now.' }),
    running: Object.freeze({ label: 'Running', states: Object.freeze(['needs', 'held', 'working']), what: 'Panes working, and panes waiting on you.', empty: 'No pane is working or waiting on you.' }),
    output: Object.freeze({ label: 'Output', states: Object.freeze(['ended']), what: 'Panes whose turn has finished.', empty: 'No finished panes right now.' }),
  });

  // The counts line and the work-flow strip (brief 4.1).
  function counts(tasks) {
    const live = orderTasks(tasks);
    return {
      waiting: live.filter((t) => t.state === 'needs' || t.state === 'held').length,
      onAgents: live.filter((t) => t.state === 'working').length,
      ready: live.filter((t) => t.state === 'ended').length,
      queued: live.filter((t) => t.state === 'idle').length,
    };
  }

  // The In-focus card's state for a task (in-focus-card.js STATES).
  function focusState(task) {
    if (!task) return null;
    // A stalled task that is still running keeps Interrupt (Esc), the thing Blue wants then; one
    // stalled on failed tries whose turn ended on an error (status `failed`) needs him instead.
    if (task.stalled && task.status !== 'failed') return 'working';
    if (task.state === 'needs') return task.prompt && task.prompt.kind === 'permission' ? 'permission' : 'question';
    if (task.state === 'ended' || task.state === 'exited') return 'finished';
    return 'working';
  }

  // The In-focus card's task object (in-focus-card.js buildInFocusCard).
  function focusTask(task, now) {
    const t = num(now) || Date.now();
    const state = focusState(task);
    // #872: a queued or status-unknown pane (node state idle) is not working: its chip carries the
    // node's own word (Queued, Status unknown, Waiting for reset at ...), never "Working".
    const queued = state === 'working' && task.state === 'idle';
    return {
      state,
      queued,
      word: queued ? task.word : '',
      title: task.title,
      // No answer is marked recommended: the pane's own order is not Mako's advice.
      answers: task.prompt && task.prompt.kind === 'question' ? task.prompt.options.filter((o) => !widens(o.label) && !approves(o.label)).map((o) => ({ id: `opt-${o.n}`, label: o.label })) : [],
      heldBy: task.holder, repo: task.repo, role: task.role, model: task.model, authority: task.authority, branch: task.branch,
      elapsed: task.since === null ? '' : `${minutes(t - task.since)} min`,
      latest: task.prompt && task.prompt.detail && task.prompt.detail.length ? task.prompt.detail.join(' · ') : task.latest,
    };
  }

  // The one-line hover text (brief 4.2): "Review #174 · waiting 6 min · asks adapter or port".
  function hoverLine(task) {
    const parts = [task.title, `${task.word.toLowerCase()} · waiting ${task.waitingMin} min`];
    if (task.prompt && task.prompt.question) parts.push(`asks ${task.prompt.question}`);
    return str(parts.join(' · '), 200);
  }

  // ---- DOM ----------------------------------------------------------------------------------------

  function h(doc, tag, className, content, attrs) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (content !== undefined && content !== null) n.textContent = content;
    if (attrs) for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]);
    return n;
  }

  /**
   * Mount the brain tab into S66's frame.
   * deps: { doc, host (the frame's main area), log(line), now(), inFocus (ccInFocusCard),
   *         onKeys(paneId, keys) -> Promise<{ok, reason?}> (the only path to a pane),
   *         readPane(paneId) -> the pane's input for buildTask now (checked at every click),
   *         onOpenPr(paneId) -> Promise<{ok, reason?, number?}> (optional: the finished card's Open PR),
   *         onOpenPane(paneId), onViewPaused(paused), onShark(event) (S82: opens "What Mako knows"),
   *         onSpeak(text) and onStopSpeak() (S18: the brief's Read it aloud and its Stop; either may
   *         throw a plain reason, onSpeak may return a promise; setVoice() then hears the voice's status),
   *         sharkView (the saved SHARK_VIEWS value), onSharkView(value) (Blue picked another one),
   *         onOpenReadyPr(number) (optional: a "Ready to merge" row opens that PR on GitHub) }
   * Returns { update(inputs), find(query), focusFind(), focusTask(id), state() }.
   */
  function refusal(kind) { const e = new Error(`brain-stage: ${kind}`); e.kind = kind; return e; }

  // What the stage behind the nodes shows (Blue, 2026-12-19 and 2026-12-23: "i need the ability to
  // hid the shark"): the shark with its stars and glow, the stars and glow alone, or the stars alone.
  // Each is shark-renderer.js's setLook({ show }) switch set; saved as uiSharkView.
  const SHARK_VIEWS = Object.freeze([
    Object.freeze({ value: 'shark', label: 'Shark, stars and glow', show: Object.freeze({ shark: true, glow: true, stars: true }) }),
    Object.freeze({ value: 'glow', label: 'Stars and glow', show: Object.freeze({ shark: false, glow: true, stars: true }) }),
    Object.freeze({ value: 'stars', label: 'Stars only', show: Object.freeze({ shark: false, glow: false, stars: true }) }),
  ]);
  const DEFAULT_SHARK_VIEW = 'shark';
  // A stored value, checked: anything not on the list falls back to the shark, and says so.
  function normalizeSharkView(value) {
    if (value === undefined || value === null) return { view: DEFAULT_SHARK_VIEW, fellBack: false };
    if (SHARK_VIEWS.some((v) => v.value === value)) return { view: value, fellBack: false };
    return { view: DEFAULT_SHARK_VIEW, fellBack: true };
  }
  function sharkViewShow(view) {
    const v = SHARK_VIEWS.find((x) => x.value === view);
    return v ? { ...v.show } : null;
  }

  // What each refusal means, in words.
  const REFUSAL_TEXT = Object.freeze({
    'prompt-changed': 'The pane\'s prompt is not what the card showed; open the pane.',
    'no-prompt': 'The pane is no longer showing that prompt; open the pane.',
    'task-gone': 'That pane is closed.',
    'already-answered': 'This prompt was already answered from here; open the pane to check it.',
    'not-working': 'That pane isn\'t working, so there is nothing to interrupt.',
    'not-permission': 'That is a question, not a permission request.',
    'allow-in-pane': 'Approve it in the pane: the brain tab only denies or opens it.',
    'widening-option': 'That choice widens what the agent may do; pick it in the pane if you want it.',
    'bad-answer': 'That isn\'t one of the choices on screen.',
    'unknown-action': 'Open the pane.',
    'not-blue': 'Only your own click answers a card (S81); click the answer yourself, or open the pane.',
  });

  /** S81: only Blue's own click (a real input event, isTrusted, of type "click") answers a card,
   *  permission or question (#716); a synthetic event, an event with no type (#714) or a call from
   *  code never does. Same check as brain-conversation.js isBlueClick. */
  function isBlueClick(e) {
    return !!e && e.isTrusted === true && e.type === 'click';
  }

  // S18: the finished card's Open PR (docs/DESIGN-BRIEF-1.1.md 4.4). Which PR a pane's work is in,
  // from what the control room's agent list already read: the selected project's worktree list
  // (each agent's folder and branch) and its PR list (main.js agent-prs: gh, or git and GitHub's
  // public API). Nothing new is fetched. The PR is the one on the pane's own branch: an open one
  // first, then a merged one, then the newest; a fork's PR never counts. -> { ok: true, url, number }
  // or { ok: false, reason, at? } with a reason from OPEN_PR_TEXT; `at` is the local time (HH:MM)
  // the lists were read, which the words name ({at}) so a stale list is never read as the truth.
  const OPEN_PR_TEXT = Object.freeze({
    'pane-closed': 'The pane has closed.',
    'no-folder': 'This pane has no folder of its own, so it has no PR.',
    'no-repo-selected': 'No project is selected at the top, so its PRs are not read.',
    'main-folder': 'This pane runs in the project\'s own folder, not on an agent\'s branch, so it has no PR of its own.',
    'not-agent-folder': 'This pane\'s folder is not in the selected project\'s agent list read{at}: it may run in its own folder (a role pane, the Reviewer) or belong to another project.',
    'worktrees-not-listed': 'Git could not list the selected project\'s folders (see Logs), so this pane\'s branch is unknown.',
    'no-branch': 'This pane\'s folder is on no branch (detached), so no PR can be matched.',
    'agents-not-read': 'The agent list could not be read for this project (see Logs), so the pane\'s branch is unknown.',
    'prs-not-read': 'This project\'s agent list and PRs have not been read (yet, or at all: see Logs and the agent list\'s note).',
    'no-pr': 'This pane\'s branch has no PR in the PR list Mako last got{at}, which can be up to about 20 minutes behind GitHub; check GitHub if you expect one.',
    'prs-incomplete': 'The PR list is incomplete (see the agent list\'s note), so this pane\'s PR may be missing from it.',
    'no-github-link': 'The project\'s GitHub link (its origin remote) has not been read or is not a GitHub repository, so the PR cannot be opened.',
    'open-failed': 'The browser could not be opened (see Logs).',
    'failed': 'Open PR failed inside Mako (see Logs).',
    'not-blue': 'Only your own click opens a PR; click Open PR yourself.',
    'view-paused': 'Resume the view, then open the PR.',
  });
  const GITHUB_REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
  function folderKey(p) {
    if (typeof p !== 'string' || !p) return '';
    let s = p.replace(/\\/g, '/').replace(/\/+$/, '');
    if (/^[A-Za-z]:\//.test(s) || s.startsWith('//')) s = s.toLowerCase();
    return s;
  }
  function readClock(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const t = new Date(ms);
    return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  }
  function prLinkFor(input) {
    const { worktree, repo, worktrees, worktreesListed, prs, prsNote, readAt, githubUrl } = input || {};
    const key = folderKey(worktree);
    if (!key) return { ok: false, reason: 'no-folder' };
    if (!folderKey(repo)) return { ok: false, reason: 'no-repo-selected' };
    if (key === folderKey(repo)) return { ok: false, reason: 'main-folder' };
    const at = readClock(readAt);
    // The PR list is asked for only after this project's worktree list was read (app.js
    // refreshAgents), so until it is here the worktree list may be unread too: say so first.
    if (!Array.isArray(prs)) return { ok: false, reason: 'prs-not-read' };
    // The PR list is read even when git listed nothing; git always lists the project's own folder,
    // so an empty answer means git failed (main logs why): say that, not that the pane is elsewhere.
    if (worktreesListed === false) return { ok: false, reason: 'worktrees-not-listed' };
    const wt = (Array.isArray(worktrees) ? worktrees : []).find((w) => w && folderKey(w.path) === key);
    if (!wt) return { ok: false, reason: 'not-agent-folder', at };
    if (typeof wt.branch !== 'string' || !wt.branch || wt.branch === '(detached)') return { ok: false, reason: 'no-branch' };
    const mine = prs.filter((pr) => pr && pr.headRefName === wt.branch && pr.isCrossRepository !== true
      && Number.isInteger(pr.number) && pr.number > 0).sort((a, b) => b.number - a.number);
    const pr = mine.find((x) => x.state === 'OPEN') || mine.find((x) => x.state === 'MERGED') || mine[0];
    // main notes when the list is short (signed out of gh and GitHub's public API not read): then a
    // missing PR is "may be missing", never "none opened".
    if (!pr) return typeof prsNote === 'string' && prsNote ? { ok: false, reason: 'prs-incomplete' } : { ok: false, reason: 'no-pr', at };
    const base = typeof githubUrl === 'string' ? githubUrl.trim().replace(/\/+$/, '') : '';
    if (!GITHUB_REPO_URL.test(base)) return { ok: false, reason: 'no-github-link' };
    return { ok: true, url: `${base}/pull/${pr.number}`, number: pr.number };
  }

  // S18: the right panel's helpers.
  const MERGES_SHOWN = 5;
  const READY_SHOWN = MERGES_SHOWN; // S18: the marked-ready list shows as many before "Show all"
  // S18: what the brief's read-aloud line says for each voice state (tts.js setStatus).
  const VOICE_WORDS = {
    starting: 'Starting the voice.',
    loading: 'Loading the voice model; the first read can take a while.',
    ready: 'Voice model loaded.',
    synthesizing: 'Preparing the voice.',
    speaking: 'Reading aloud.',
  };
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad2 = (n) => String(n).padStart(2, '0');
  function localDay(ms) { const t = new Date(ms); return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`; }
  function shortDay(iso) { const t = new Date(iso); return Number.isFinite(t.getTime()) ? `${DAYS[t.getDay()]} ${t.getDate()}` : 'date unknown'; }
  function shortTime(iso) { const t = new Date(iso); return Number.isFinite(t.getTime()) ? `${pad2(t.getHours())}:${pad2(t.getMinutes())}` : 'at an unknown time'; }
  const textOk = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const linesOk = (v, max) => Array.isArray(v) && v.length <= max && v.every((l) => textOk(l, 400));
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const RAN_AT_RE = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/;
  const RUNNER_QUIET_MS = 2 * 60 * 60 * 1000; // no agent push for 2 hours: the workers may have stopped
  const BRIEF_AT_MIN = 7 * 60 + 30; // daily-notes.js writes the brief at 7:30, local time
  // "7:30 AM", the way Blue reads a clock.
  function clock12(h, m) { return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`; }
  // A local "YYYY-MM-DD HH:MM" -> ms.
  function localMs(stamp) {
    const [y, mo, dd, hh, mm] = stamp.split(/[- :]/).map(Number);
    return new Date(y, mo - 1, dd, hh, mm).getTime();
  }

  // S18 (brief 4.1 item 7): Right now's usage bars, from S11's usage read (main's `usage-read`, the
  // same figures as the top bar's chip, usage-view.js). Pure: the read and the time -> what the
  // section shows, { rows: [{ key, label, pct, text, warn }], note, error }. pct is 0 to 100, or
  // null when there is no bar to draw (no figures, or the window has reset). Nothing is guessed:
  // a failed or odd read is one error line with its reason, never an empty bar.
  const USAGE_WARN_PERCENT = 90; // as usage-view.js WARN_PERCENT: the top bar warns at the same point
  const USAGE_STALE_MS = 15 * 60 * 1000; // as usage-view.js STALE_MS
  function resetWords(ms, nowMs) {
    const d = new Date(ms);
    const n = new Date(nowMs);
    const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    if (sameDay) return clock(ms);
    // Six days or more away, the weekday alone could read as today: add the date.
    const opts = ms - nowMs >= 6 * 86400000 ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'short' };
    return `${d.toLocaleDateString([], opts)} ${clock(ms)}`;
  }
  function usageRows(result, nowMs) {
    const t = num(nowMs) || Date.now();
    const reasonOf = (r) => (typeof r === 'string' && /^[a-z0-9-]{1,64}$/.test(r) ? r : 'unknown-error');
    if (!result || typeof result !== 'object') return { rows: [], note: 'Usage: not read yet.', error: false };
    if (result.ok !== true) return { rows: [], note: `Usage could not be read (${reasonOf(result.reason)}).`, error: true };
    if (result.state === 'not-set-up') {
      // The same three wordings as the top bar's chip (usage-view.js summarize).
      if (typeof result.setupLine === 'string') return { rows: [], note: 'No usage yet: set up (step 41) or wait for a Claude reply.', error: false };
      if (result.setupUnavailable !== undefined) return { rows: [], note: `No usage yet: Set up unavailable (${reasonOf(result.setupUnavailable)}; see Logs).`, error: false };
      return { rows: [], note: 'No usage yet (dev copy: set up from your usual copy).', error: false };
    }
    if (result.state !== undefined && result.state !== 'ok') return { rows: [], note: 'Usage could not be read (usage-state-unknown).', error: true };
    const one = (key, label, win) => {
      if (win === undefined || win === null) return { key, label, pct: null, text: `${label}: no figures`, warn: false };
      const used = num(win.usedPercentage);
      const resets = num(win.resetsAt);
      if (used === null || resets === null) return { key, label, pct: null, text: `${label}: figures unreadable (usage-malformed)`, warn: false, error: true };
      const resetMs = resets * 1000;
      if (resetMs <= t) return { key, label, pct: null, text: `${label}: reset; new figures come with the next Claude reply`, warn: false };
      const pct = Math.max(0, Math.min(100, Math.round(used)));
      // The words keep the real figure, as the chip does; only the bar is capped at full.
      return { key, label, pct, text: `${label}: ${Math.round(used)}% used · resets ${resetWords(resetMs, t)}`, warn: used >= USAGE_WARN_PERCENT };
    };
    const rows = [one('five', '5-hour window', result.fiveHour), one('week', 'Week', result.sevenDay)];
    const captured = num(result.capturedAt);
    let note = '';
    if (rows.some((r) => r.warn)) note = `${USAGE_WARN_PERCENT}% or more used: pause the runner from the top bar's usage chip.`;
    else if (captured !== null && t - captured > USAGE_STALE_MS) note = `As of ${minutes(t - captured)} min ago (figures come with each Claude reply).`;
    return { rows, note, error: rows.some((r) => r.error === true) };
  }

  // S18: "PRs merged, last 7 days" with a small trend line (docs/DESIGN-BRIEF-1.1.md 4.1 item 7):
  // the merges of each local calendar day, today and the 6 days before, from the week's listed
  // merges. The week (brain-right.js) is the last 7 x 24 hours, so a merge on the day before those 7
  // is counted in the total but not on the line. -> { days: [{ day, label, count }], max, partial,
  // unread, outside }: `partial` when the store counted more than it listed (brain-right.js MAX_MERGES), so
  // the oldest days may be short; `unread`, items whose time could not be read; `outside`, items
  // whose time falls on none of the 7 days.
  const TREND_DAYS = 7;
  function mergeTrend(items, total, nowMs) {
    const t = new Date(nowMs);
    const days = [];
    for (let i = TREND_DAYS - 1; i >= 0; i -= 1) {
      const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() - i);
      days.push({ day: localDay(d.getTime()), label: i === 0 ? 'today' : `${DAYS[d.getDay()]} ${d.getDate()}`, count: 0 });
    }
    const index = new Map(days.map((x, i) => [x.day, i]));
    const list = Array.isArray(items) ? items : [];
    let unread = 0, outside = 0;
    for (const it of list) {
      const ms = Date.parse(it && it.mergedAt);
      if (!Number.isFinite(ms)) { unread += 1; continue; }
      const i = index.get(localDay(ms));
      if (i !== undefined) days[i].count += 1;
      else outside += 1; // the day before the 7, or a time after today (a clock ahead): said in words
    }
    return { days, max: Math.max(0, ...days.map((x) => x.count)), partial: Number.isInteger(total) && total > list.length, unread, outside };
  }
  // The trend's words, for the line under it and for a screen reader: "Sat 20 to today: 3, 0, 5".
  function trendWords(trend) {
    let words = `Per day, ${trend.days[0].label} to today: ${trend.days.map((x) => x.count).join(', ')}`;
    if (trend.partial) words += ' (from the newest listed merges only; the oldest days may be short)';
    if (trend.unread) words += ` (${trend.unread} with a time that could not be read, not counted)`;
    if (trend.outside) words += ` (${trend.outside} not on these days: before ${trend.days[0].label} or after today)`;
    return words;
  }

  // The shape brain-right.js read() answers, checked field by field. -> the model, or null.
  // One daily note's answer (the brief or the evening summary, brain-right.js readDaily), or null.
  function dailyModel(b) {
    if (!b) return null;
    let brief;
    if (b.state === 'ok' && DATE_RE.test(b.date) && linesOk(b.head, 10) && linesOk(b.rest, 200) && Number.isInteger(b.cut) && b.cut >= 0) {
      brief = { state: 'ok', date: b.date, head: b.head.slice(), rest: b.rest.slice(), cut: b.cut };
      if (b.ranAt !== undefined) {
        if (typeof b.ranAt !== 'string' || !RAN_AT_RE.test(b.ranAt) || b.ranAt.slice(0, 10) !== b.date) return null;
        brief.ranAt = b.ranAt;
      }
    } else if (b.state === 'none' && Number.isInteger(b.days)) {
      brief = { state: 'none', days: b.days };
    } else if (b.state === 'error' && textOk(b.reason, 80) && (b.detail === undefined || typeof b.detail === 'string')) {
      brief = { state: 'error', reason: b.reason, detail: String(b.detail || '').slice(0, 200) };
      if (DATE_RE.test(b.date || '')) brief.date = b.date;
    } else return null;
    return brief;
  }

  function rightModel(data) {
    if (!data || data.ok !== true || !data.brief || !data.merges) return null;
    const brief = dailyModel(data.brief);
    if (!brief) return null;
    // S18: the evening summary (design brief 4.1 item 5). An answer without one says it wasn't read;
    // a malformed one refuses the whole answer, as a malformed brief does.
    let summary = { state: 'error', reason: 'summary-not-read', detail: '' };
    if (data.summary !== undefined) { summary = dailyModel(data.summary); if (!summary) return null; }
    const m = data.merges;
    const sources = {};
    for (const key of ['git', 'github']) {
      const s = m.sources && m.sources[key];
      if (!s) continue;
      if (s.ok !== null && typeof s.ok !== 'boolean') return null;
      if (s.at !== null && typeof s.at !== 'string') return null;
      if (s.reason !== null && !textOk(s.reason, 200)) return null;
      sources[key] = { ok: s.ok, at: s.at, reason: s.reason };
    }
    if (typeof m.ok !== 'boolean' || !Number.isInteger(m.total) || m.total < 0 || !Array.isArray(m.items) || m.items.length > 500) return null;
    const items = [];
    for (const it of m.items) {
      if (!it || !Number.isInteger(it.number) || it.number <= 0 || typeof it.mergedAt !== 'string' || (it.title !== null && !textOk(it.title, 400))) return null;
      items.push({ number: it.number, title: it.title, mergedAt: it.mergedAt });
    }
    const merges = { ok: m.ok, total: m.total, items, sources };
    if (!m.ok) merges.reason = textOk(m.reason, 80) ? m.reason : 'merges-not-read';
    // The PRs ready to merge (brain-ready.js), when main sent them; a malformed list refuses the
    // whole answer, as a malformed brief or merge list does.
    let ready = null;
    if (data.ready !== undefined) {
      const r = data.ready;
      if (!r || typeof r.ok !== 'boolean' || !Number.isInteger(r.total) || r.total < 0 || !Array.isArray(r.items) || r.items.length > 100 || r.items.length > r.total) return null;
      if (r.at !== null && typeof r.at !== 'string') return null;
      if (r.ok && typeof r.at !== 'string') return null; // a good read always says when
      const rItems = [];
      for (const it of r.items) {
        if (!it || !Number.isInteger(it.number) || it.number <= 0 || !textOk(it.title, 400)) return null;
        rItems.push({ number: it.number, title: it.title });
      }
      ready = { ok: r.ok, at: r.at, total: r.total, items: rItems };
      if (!r.ok) ready.reason = textOk(r.reason, 80) ? r.reason : 'ready-not-read';
    }
    // A malformed plan is named in the Inbox only: the brief and merges it came with still show.
    // An answer with no plan at all that is app.js's own refusal (the same error in the brief and
    // the merges) carries that error to the Inbox, so a failed read never looks like "not read yet".
    let plan = planModel(data.plan);
    if (plan === null) plan = { ok: false, total: 0, items: [], reason: 'plan-malformed' };
    else if (data.plan === undefined && brief.state === 'error' && !merges.ok && brief.reason === merges.reason) plan.reason = merges.reason;
    // The Runner line (brain-right.js fromActivity). Absent is "not read yet"; malformed refuses all.
    let runner = null;
    if (data.runner !== undefined) {
      runner = runnerModel(data.runner);
      if (!runner) return null;
    }
    return { brief, summary, merges, ready, plan, runner };
  }

  // S18: the plan's READY rows for the work-flow strip's Inbox (brain-right.js fromPlan). An answer
  // without them (an older main process, or the page's own refusal) is "not read", never 0.
  const PLAN_ID_RE = /^S\d{2,3}$/;
  const PLAN_SHOWN = 6; // row IDs named under the Inbox count; the rest are "and N more"
  function planModel(p) {
    if (p === undefined) return { ok: false, total: 0, items: [], reason: 'plan-not-read' };
    if (!p || typeof p.ok !== 'boolean' || !Number.isInteger(p.total) || p.total < 0 || !Array.isArray(p.items) || p.items.length > 200) return null;
    if (!p.ok) return { ok: false, total: 0, items: [], reason: textOk(p.reason, 200) ? p.reason : 'plan-reason-unreadable' };
    if (p.items.length > p.total || (p.at !== null && typeof p.at !== 'string')) return null;
    if (p.asOf !== undefined && p.asOf !== null && !isoOk(p.asOf)) return null;
    const items = [];
    for (const it of p.items) {
      if (!it || typeof it.id !== 'string' || !PLAN_ID_RE.test(it.id) || !textOk(it.title, 200)) return null;
      items.push({ id: it.id, title: it.title });
    }
    return { ok: true, total: p.total, items, at: p.at, asOf: p.asOf || null };
  }

  // How old the plan may be: Mako reads it from this PC's copy of main, whose newest change is dated
  // here (when it was fetched isn't known). -> { words, old }.
  const PLAN_OLD_MS = 24 * 60 * 60 * 1000;
  function planAge(plan, nowMs) {
    if (!plan.asOf) return { words: 'When this copy of the plan is from could not be read.', old: false };
    const age = nowMs - Date.parse(plan.asOf);
    return { words: `Read from this PC's copy of main, whose newest change is from ${agoWords(age)} (${shortDay(plan.asOf)} ${shortTime(plan.asOf)}).`, old: age > PLAN_OLD_MS };
  }

  // The words under the Inbox count. -> { count, note, error, title }.
  function inboxWords(plan, nowMs) {
    if (!plan || !plan.ok) {
      return { count: '–', note: `Plan not read${plan && plan.reason && plan.reason !== 'plan-not-read' ? ` (${plan.reason})` : ''}`, error: !!(plan && plan.reason !== 'plan-not-read'), title: '' };
    }
    const age = planAge(plan, nowMs);
    const from = age.old ? ` (this PC's newest change on main: ${agoWords(nowMs - Date.parse(plan.asOf))})` : '';
    if (plan.total === 0) return { count: '0', note: `No plan row is ready to start${from}`, error: false, title: age.words };
    const ids = plan.items.slice(0, PLAN_SHOWN).map((it) => it.id);
    const more = plan.total - ids.length;
    const note = `Ready to start: ${ids.join(', ')}${more > 0 ? ` and ${more} more` : ''}${from}`;
    const title = `${age.words}\n` + plan.items.map((it) => `${it.id}: ${it.title}`).join('\n') + (plan.total > plan.items.length ? `\nand ${plan.total - plan.items.length} more` : '');
    return { count: String(plan.total), note, error: false, title };
  }

  // S81 (design brief 4.1 item 6): the suggestion chips above the message box, from what the right
  // panel already read. Only what a click can do now is offered: a note that was not read, a voice
  // that isn't connected or a Send that is off gives no chip, never a dead one. The plan's row is
  // the first one its own order gives. -> [{ id, label, title, text? }]
  function suggestions(right, can) {
    const r = right || {};
    const c = can || {};
    const out = [];
    const row = c.send && r.plan && r.plan.ok ? r.plan.items[0] : null;
    if (row) out.push({ id: 'start', label: `Start ${row.id}`, title: `Writes "Start ${row.id}: ${row.title}" in the box. Nothing is sent until you press Send.`, text: `Start ${row.id}: ${row.title}` });
    if (r.summary && r.summary.state === 'ok') out.push({ id: 'summary', label: 'Evening summary', title: `Shows the evening summary of ${r.summary.date} in the right panel.` });
    if (c.reading) out.push({ id: 'aloud', label: 'Stop reading', stop: true, title: 'Stops reading the morning brief aloud.' });
    else if (c.speak && r.brief && r.brief.state === 'ok') out.push({ id: 'aloud', label: 'Read the brief aloud', title: `Reads the morning brief of ${r.brief.date} aloud.` });
    return out;
  }

  const isoOk = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
  function runnerModel(r) {
    if (!r || typeof r !== 'object') return null;
    if (r.ok !== null && typeof r.ok !== 'boolean') return null;
    if (r.at !== null && !isoOk(r.at)) return null;
    if (r.reason !== null && !textOk(r.reason, 200)) return null;
    const out = { ok: r.ok, at: r.at, reason: r.reason };
    if (r.pushesLastHour === undefined) return r.ok === true ? null : out; // a good read always carries its numbers
    if (!Number.isInteger(r.pushesLastHour) || r.pushesLastHour < 0 || r.pushesLastHour > 100) return null;
    if (typeof r.hourCounted !== 'boolean') return null;
    if (r.wholePage !== undefined && typeof r.wholePage !== 'boolean') return null;
    if (r.lastPushAt !== null && !isoOk(r.lastPushAt)) return null;
    if (r.lastPushBranch !== null && !textOk(r.lastPushBranch, 200)) return null;
    if (r.lookedBackTo !== null && !isoOk(r.lookedBackTo)) return null;
    return Object.assign(out, { lastPushAt: r.lastPushAt, lastPushBranch: r.lastPushBranch, pushesLastHour: r.pushesLastHour, hourCounted: r.hourCounted, wholePage: r.wholePage === true, lookedBackTo: r.lookedBackTo });
  }

  // How long ago, in Blue's words: "just now", "12 minutes ago", "3 hours ago".
  function agoWords(ms) {
    const min = Math.max(0, Math.floor(ms / 60000));
    if (min < 1) return 'just now';
    if (min < 120) return `${min} minute${min === 1 ? '' : 's'} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 48) return `${hr} hours ago`;
    return `${Math.floor(hr / 24)} days ago`;
  }

  // The Runner line's words. -> [{ text, error, key }]. A push older than RUNNER_QUIET_MS is said in
  // the error colour (the workers may be paused or out of usage), and so is no push on a page that
  // reaches that far back or holds the whole day; a page that reaches less far says only how far.
  // Judged at the read's own time: a push since then can't be known, so waiting never turns it red.
  // After a failed read the numbers are the last good read's, said "as of" its time, and the read's
  // failure is the only cause given.
  function runnerWords(r, nowMs) {
    if (!r) return [{ text: 'Runner: not read yet.', error: false, key: 'state' }];
    const lines = [];
    if (r.pushesLastHour !== undefined) {
      const stale = r.ok === false;
      const asOf = stale && r.at ? ` (as of the last read, ${shortTime(r.at)})` : '';
      if (r.lastPushAt) {
        const age = nowMs - Date.parse(r.lastPushAt);
        const quiet = !stale && Date.parse(r.at) - Date.parse(r.lastPushAt) > RUNNER_QUIET_MS;
        lines.push({ text: `Last agent push ${agoWords(age)}${r.lastPushBranch ? ` (${r.lastPushBranch})` : ''}${quiet ? ': the workers may be paused or out of usage.' : asOf}`, error: quiet, key: 'last' });
      } else {
        const back = r.lookedBackTo ? ` since ${shortDay(r.lookedBackTo)} ${shortTime(r.lookedBackTo)}` : '';
        const farEnough = r.wholePage === true || (r.lookedBackTo !== null && Date.parse(r.at) - Date.parse(r.lookedBackTo) >= RUNNER_QUIET_MS);
        const quiet = !stale && farEnough;
        lines.push({ text: `No agent push in GitHub's activity list${back}${quiet ? ': the workers may be paused or out of usage.' : (stale ? asOf : ' (the page reaches only that far)')}`, error: quiet, key: 'last' });
      }
      lines.push({ text: `${r.pushesLastHour}${r.hourCounted ? '' : ' or more'} agent push${r.pushesLastHour === 1 ? '' : 'es'} in the last hour${stale ? asOf : ''}`, error: false, key: 'hour' });
    }
    if (r.ok === false) lines.push({ text: `GitHub: not read (${r.reason})${r.at ? `; last read ${shortTime(r.at)}` : ''}`, error: true, key: 'source' });
    else if (r.ok === true) lines.push({ text: `GitHub: read ${shortTime(r.at)}`, error: false, key: 'source' });
    else lines.push({ text: 'Runner: not read yet.', error: false, key: 'state' });
    return lines;
  }

  function createBrainStage(deps) {
    const d = deps || {};
    const doc = d.doc;
    const log = typeof d.log === 'function' ? d.log : () => {};
    const now = typeof d.now === 'function' ? d.now : () => Date.now();
    if (!doc || !d.host) throw refusal('mount-missing');
    if (!d.inFocus || typeof d.inFocus.buildInFocusCard !== 'function') throw refusal('in-focus-card-missing');
    if (typeof d.onKeys !== 'function' || typeof d.onOpenPane !== 'function') throw refusal('pane-bridge-missing');

    const st = {
      placed: [], // issue #873: the nodes drawn and their points, for fitNodes
      tasks: [], history: new Map(), mode: 'repo', expanded: null, focusId: null, paused: false,
      updatedAt: null, frozenAt: null, findQuery: '', findHits: [], findKey: '', notice: '', spent: new Map(),
      marks: new Map(), // S81: pane id -> the words its node shows from the Composer log (V4a, V4d)
      daily: null, // S84: the brief's and summary's state lines, [{ text, error }] (setDaily)
      right: null, // S18: the brief's and the evening summary's words, this week's merges, the PRs marked ready, the plan's ready rows and the Runner line (setRight, from brain-right.js)
      usage: null, // S18: Right now's usage bars, usageRows' answer (setUsage, from S11's usage read)
      briefOpen: false, mergesOpen: false, summaryOpen: false, readyOpen: false, // S18: the "show the rest" toggles, kept across redraws
      // S18: the Activity list's entries (activityChanges), and what was last noted of each pane (null
      // until the first note). Its own record, not the stage's: it runs while the tab is hidden too.
      activity: [], noted: null, activityOpen: false,
      flowView: null, // S18: the work-flow strip box whose tasks the right panel lists (FLOW_BOXES)
      // S18: the brief's "Read it aloud": the latest click's number, whether its read is live, the
      // voice's state for it, and why it failed (until the next click).
      aloud: { seq: 0, live: false, state: 'idle', error: null, announce: false },
      // S18: Peek (drawPeek): the task it shows, its last read, its log-once flag, and "show the newest line".
      peekId: null, peekAt: null, peekLogged: false, peekPin: false,
    };

    const root = h(doc, 'div', 'mk-brain', null, { id: 'makoBrain' });
    const left = h(doc, 'div', 'mk-brain-main');
    const right = h(doc, 'aside', 'mk-brain-right', null, { id: 'makoBrainRight', 'aria-label': 'Right panel' });

    // Stage
    const stage = h(doc, 'section', 'mk-stage', null, { id: 'makoStage', 'aria-label': 'Task stage' });
    const stageTop = h(doc, 'div', 'mk-stage-top');
    const liveLine = h(doc, 'span', 'mk-meta mk-stage-live', '', { id: 'makoStageLive', 'aria-live': 'polite' });
    const pauseBtn = h(doc, 'button', 'mk-btn', 'Pause', { type: 'button', id: 'makoStagePause', title: 'Freeze this view (the agents keep working)' });
    const groupSel = h(doc, 'select', 'mk-select', null, { id: 'makoStageGroup', 'aria-label': 'Group tasks' });
    for (const [v, label] of [['repo', 'Group by repo'], ['kind', 'Group by kind'], ['none', 'No grouping']]) {
      const o = h(doc, 'option', null, label); o.value = v; groupSel.appendChild(o);
    }
    const findBox = h(doc, 'input', 'mk-input mk-stage-find', null, { id: 'makoStageFind', type: 'search', placeholder: 'Find a task (Ctrl F)', 'aria-label': 'Find a task', 'aria-keyshortcuts': 'Control+F' });
    // What the stage shows behind the nodes: the shark, or only its stars and glow (SHARK_VIEWS).
    const viewChoice = normalizeSharkView(d.sharkView);
    if (viewChoice.fellBack) log('[brain] stored shark view not recognised; showing the shark\n');
    const viewSel = h(doc, 'select', 'mk-select', null, { id: 'makoStageLook', 'aria-label': 'What the stage shows', title: 'Hide the shark and keep its stars and glow, or only its stars. Remembered after a restart.' });
    for (const v of SHARK_VIEWS) { const o = h(doc, 'option', null, v.label); o.value = v.value; viewSel.appendChild(o); }
    viewSel.value = viewChoice.view;
    st.sharkView = viewChoice.view;
    root.setAttribute('data-shark-view', viewChoice.view);
    stageTop.appendChild(liveLine);
    stageTop.appendChild(findBox);
    stageTop.appendChild(groupSel);
    stageTop.appendChild(viewSel);
    stageTop.appendChild(pauseBtn);
    const field = h(doc, 'div', 'mk-stage-field', null, { id: 'makoStageField', role: 'group', 'aria-label': 'Task nodes, most urgent at the top' });
    // The lines from the shark to the nodes, in the stage's own 0..100 coordinates.
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = (tag, attrs) => {
      const n = typeof doc.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
      for (const k of Object.keys(attrs || {})) n.setAttribute(k, attrs[k]);
      return n;
    };
    const lines = svg('svg', { class: 'mk-stage-lines', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', id: 'makoStageLines' });
    field.appendChild(lines);
    // The shark renderer (shark-renderer.js) draws into this box, behind the nodes.
    const sharkHost = h(doc, 'div', 'mk-shark-host', null, { id: 'makoSharkHost' });
    field.appendChild(sharkHost);
    const shark = h(doc, 'button', 'mk-shark-slot', null, { type: 'button', id: 'makoShark', 'aria-label': 'Mako, the conductor', title: '"What Mako knows" opens here in a later step of S18 (pending Blue\'s visual check).' });
    shark.appendChild(h(doc, 'span', 'mk-shark-mark', 'Mako'));
    const sharkState = h(doc, 'span', 'mk-meta', 'Idle', { id: 'makoSharkState' });
    shark.appendChild(sharkState);
    const sharkNote = h(doc, 'span', 'mk-meta mk-shark-note', 'Loading the shark\'s shape', { id: 'makoSharkNote', role: 'status' });
    shark.appendChild(sharkNote);
    shark.disabled = true;
    // S82: with an onShark handler, the shark opens "What Mako knows" (V9), on Blue's own click only:
    // the Mako button (the keyboard way) and a click on the shark's body in the canvas, which
    // shark-renderer.js hands to sharkClicked below. Both go through the same isBlueClick check.
    // A refused click (one from code, or an event that isn't a click) says so and is logged, like
    // the cards' refusals (#779), instead of doing nothing silently.
    const sharkClicked = (e) => {
      if (typeof d.onShark !== 'function') return false;
      if (!isBlueClick(e)) {
        notice('"What Mako knows" did not open (not-blue): only your own click opens it.');
        log('[brain] REFUSED: "What Mako knows" opens only on Blue\'s own click (not-blue)\n');
        return false;
      }
      try { d.onShark(e); } catch { log('[brain] REFUSED: "What Mako knows" did not open (knows-open-failed)\n'); return false; }
      return true;
    };
    if (typeof d.onShark === 'function') {
      shark.disabled = false;
      shark.setAttribute('title', 'What Mako knows');
      shark.setAttribute('aria-controls', 'makoKnows');
      shark.addEventListener('click', sharkClicked);
    }
    field.appendChild(shark);
    const countsLine = h(doc, 'p', 'mk-meta mk-stage-counts', '', { id: 'makoStageCounts' });
    const voiceLine = h(doc, 'p', 'mk-meta mk-stage-voice', 'Hold Ctrl Space to talk. The mic is off until you do.');
    const findStatus = h(doc, 'p', 'mk-meta', '', { id: 'makoStageFindStatus', 'aria-live': 'polite' });
    stage.appendChild(stageTop);
    stage.appendChild(field);
    stage.appendChild(countsLine);
    stage.appendChild(voiceLine);
    stage.appendChild(findStatus);

    // Work-flow strip
    const strip = h(doc, 'nav', 'mk-flow-strip', null, { id: 'makoFlowStrip', 'aria-label': 'Work flow' });
    const flow = {};
    const flowBtn = {};
    // S18 (brief 4.1 item 4): each box is a link: a click lists its tasks in the right panel, a
    // second click (or Back to Right now) goes back. The counts and the lists come from the same
    // filter (FLOW_BOXES), so a box never counts a task its list leaves out. The Inbox counts the
    // plan's rows ready to start (inboxWords); its list names those rows, then the queued panes.
    for (const id of Object.keys(FLOW_BOXES)) {
      const b = h(doc, 'button', 'mk-flow-item', null, { type: 'button', 'data-flow': id, 'aria-pressed': 'false', 'aria-controls': 'makoBrainRight' });
      b.appendChild(h(doc, 'span', 'mk-overline', FLOW_BOXES[id].label));
      flow[id] = h(doc, 'span', 'mk-numeral', '0');
      b.appendChild(flow[id]);
      // An open box whose list an In-focus card covers counts as closed: a click brings the list back.
      b.addEventListener('click', () => { st.flowView = flowShown() === id ? null : id; st.focusId = null; render(); });
      flowBtn[id] = b;
      strip.appendChild(b);
    }
    // S18: Inbox is the plan's rows ready to start (brief 4.1 item 4), named under the count.
    const inboxNote = h(doc, 'span', 'mk-meta mk-flow-note', 'Plan not read', { id: 'makoInboxNote' });
    flowBtn.inbox.appendChild(inboxNote);

    // Conversation and message box
    const convo = h(doc, 'section', 'mk-convo', null, { id: 'makoConvo', 'aria-label': 'Conversation' });
    // S81: the drawn conversation from the Composer's event log (brain-conversation.js renderEntries).
    const convoLogHost = h(doc, 'div', 'mk-convo-history', null, { id: 'makoConvoLog' });
    const cards = h(doc, 'div', 'mk-convo-cards', null, { id: 'makoConvoCards' });
    const convoNote = h(doc, 'p', 'mk-meta', 'Mako\'s own replies and plan cards come with the conductor (S51); the morning brief is in the right panel. Questions and permission requests from your panes show here now.');
    const box = h(doc, 'form', 'mk-message-box', null, { id: 'makoMessageBox', 'aria-label': 'Message box' });
    const chips = h(doc, 'div', 'mk-chips');
    for (const label of ['Repo: auto', 'Tier: auto', 'Model: auto']) chips.appendChild(h(doc, 'span', 'mk-chip mk-chip-mode', label));
    const input = h(doc, 'textarea', 'mk-message-input', null, { id: 'makoMessageInput', rows: '2', placeholder: 'Talk to Mako, or give it a job', 'aria-label': 'Message to Mako' });
    const send = h(doc, 'button', 'mk-btn mk-btn-primary', 'Send', { type: 'submit', id: 'makoMessageSend' });
    send.disabled = true;
    send.setAttribute('title', 'Mako, the conductor, answers here once S51 is built. Until then answer a card, or type in the pane.');
    const sendNote = h(doc, 'p', 'mk-meta', 'Sending waits for the conductor (S51). Answer a card above, or open the pane.', { id: 'makoMessageNote' });
    box.appendChild(chips);
    box.appendChild(input);
    box.appendChild(send);
    box.appendChild(sendNote);
    box.addEventListener('submit', (e) => { e.preventDefault(); });
    convo.appendChild(convoLogHost);
    convo.appendChild(cards);
    convo.appendChild(convoNote);
    // S81: the suggestion chips (suggestions). The three buttons stay the same elements, shown or
    // hidden, so a redraw never moves the keyboard off one.
    const suggestRow = h(doc, 'div', 'mk-chips mk-suggest', null, { id: 'makoSuggest', role: 'group', 'aria-label': 'Suggestions' });
    const suggestBtn = {};
    for (const id of ['start', 'summary', 'aloud']) {
      const b = h(doc, 'button', 'mk-btn mk-suggest-chip', '', { type: 'button', 'data-suggest': id });
      b.hidden = true;
      b.addEventListener('click', () => takeSuggestion(id));
      suggestBtn[id] = b;
      suggestRow.appendChild(b);
    }
    // Why a read didn't start or stop, where Blue clicked: the panel's own line may be out of view.
    const suggestNote = h(doc, 'span', 'mk-meta mk-shark-error', '', { id: 'makoSuggestNote' });
    suggestRow.appendChild(suggestNote);
    suggestRow.hidden = true;
    convo.appendChild(suggestRow);
    convo.appendChild(box);

    left.appendChild(stage);
    left.appendChild(strip);
    left.appendChild(convo);
    root.appendChild(left);
    root.appendChild(right);
    // S82: "What Mako knows" opens over the right side (V9); app.js fills it (knows-panel.js).
    const knowsHost = h(doc, 'aside', 'mk-knows', null, { id: 'makoKnows', 'aria-label': 'What Mako knows' });
    knowsHost.hidden = true;
    root.appendChild(knowsHost);
    d.host.appendChild(root);

    function notice(text) {
      st.notice = str(text, 200);
      findStatus.textContent = st.notice;
      log(`[brain] ${st.notice}\n`);
    }

    function taskById(id) { return st.tasks.find((t) => t.id === id) || null; }
    // The box whose list the right panel shows now: none while an In-focus card covers it.
    function flowShown() { return st.flowView && FLOW_BOXES[st.flowView] && !(st.focusId && taskById(st.focusId)) ? st.flowView : null; }

    // The one path from a card to a pane: checked against the prompt on screen at click time,
    // and only a digit the menu offered or Esc goes out.
    // The check is against the pane as it is now (deps.readPane), not the stage's last snapshot,
    // and nothing is sent while the view is paused (its cards may be out of date).
    // #888 review: an Interrupt answers no card, so its refusal says Interrupt, in the notice and the log.
    function refuseNotBlue(what) {
      if (what === 'interrupt') {
        notice('Not sent: not-blue. Only your own click sends Interrupt (Esc); click it yourself, or open the pane.');
        log('[brain] REFUSED: an Interrupt that was not Blue\'s own click (not-blue)\n');
      } else {
        notice(`Not sent: not-blue. ${REFUSAL_TEXT['not-blue']}`);
        log('[brain] REFUSED: a card answer that was not Blue\'s own click (not-blue)\n');
      }
      return Promise.resolve({ ok: false, reason: 'not-blue' });
    }

    function act(action, id, signature, answerId) {
      if (st.paused) { notice('Not sent: view-paused. Resume the view, then answer.'); return Promise.resolve({ ok: false, reason: 'view-paused' }); }
      let task = taskById(id);
      if (typeof d.readPane === 'function') {
        let fresh = null;
        try { fresh = d.readPane(id); } catch { fresh = null; }
        task = fresh ? buildTask(fresh, now()) : null;
      }
      let res = keysForAction(action, task, signature, answerId);
      // One answer per prompt: a second click on the same prompt, before the pane's status moves
      // on, is refused (it would answer a prompt Blue hasn't seen yet).
      const spent = st.spent.get(id);
      if (res.ok && action !== 'interrupt' && spent && task && spent.sig === signature && spent.since === task.since) res = { ok: false, reason: 'already-answered' };
      if (!res.ok) { notice(`Not sent: ${res.reason}. ${REFUSAL_TEXT[res.reason] || 'Open the pane.'}`); render(); return Promise.resolve(res); }
      if (action !== 'interrupt') st.spent.set(id, { sig: signature, since: task.since });
      return Promise.resolve()
        .then(() => d.onKeys(id, res.keys))
        .then((r) => {
          if (!r || r.ok !== true) { st.spent.delete(id); notice(`Not sent: ${(r && r.reason) || 'write-failed'}.`); return { ok: false, reason: (r && r.reason) || 'write-failed' }; }
          // ptyWrite is one-way: main can still refuse it (a protected pane, an exited process),
          // so this says what happened, not that the pane moved on.
          notice(`Key sent to ${task.title}; check that it moved on.`);
          return { ok: true };
        }, () => { st.spent.delete(id); notice('Not sent: write-failed.'); return { ok: false, reason: 'write-failed' }; });
    }

    // S18: Open PR, on Blue's own click only. The app opens the link through its vetted
    // open-external path; this says which PR opened, or why none did, on the find line and in Logs.
    function openPr(id, e) {
      const title = (taskById(id) || { title: 'the task' }).title;
      const refuse = (reason, at) => {
        const when = typeof at === 'string' && /^\d{2}:\d{2}$/.test(at) ? ` at ${at}` : '';
        notice(`Not opened: ${reason}. ${(OPEN_PR_TEXT[reason] || 'Open the pane.').replace('{at}', when)}`);
        return { ok: false, reason };
      };
      if (!isBlueClick(e)) return Promise.resolve(refuse('not-blue'));
      if (st.paused) return Promise.resolve(refuse('view-paused'));
      return Promise.resolve()
        .then(() => d.onOpenPr(id))
        .then((r) => {
          if (r && r.ok === true && Number.isInteger(r.number)) { notice(`Opening PR #${r.number} for ${title} in your browser.`); return { ok: true, number: r.number }; }
          const reason = r && typeof r.reason === 'string' && Object.prototype.hasOwnProperty.call(OPEN_PR_TEXT, r.reason) ? r.reason : 'open-failed';
          return refuse(reason, r && r.at);
        }, (e) => { log(`[brain] REFUSED: Open PR failed (${str(e && e.message ? e.message : e, 120)})\n`); return refuse('failed'); });
    }

    function openPane(id) {
      try { d.onOpenPane(id); } catch (e) { notice(`Could not open the pane: ${e && typeof e.kind === 'string' && /^[a-z0-9-]{1,40}$/.test(e.kind) ? e.kind : 'open-failed'}.`); }
    }

    function nodeButton(item) {
      if (item.type === 'group') {
        const label = item.key;
        const b = h(doc, 'button', `mk-node mk-node-group mk-node-${item.state}`, null, { type: 'button', 'data-group': label, 'data-state': item.state, title: `${label}: ${item.count} tasks; most urgent ${STATE_INFO[item.state].word.toLowerCase()}` });
        b.appendChild(h(doc, 'span', 'mk-node-dot', null, { 'aria-hidden': 'true' }));
        b.appendChild(h(doc, 'span', 'mk-node-label', `${str(label, 40)} · ${item.count}`));
        b.appendChild(h(doc, 'span', 'mk-node-sub', STATE_INFO[item.state].word));
        // S81 (V8, zoom web): a folded level keeps a short preview, its most urgent task's title,
        // so nothing in it is out of sight before it is fanned out.
        if (item.top && item.top.title) b.appendChild(h(doc, 'span', 'mk-node-preview', `Top: ${str(item.top.title, 60)}`, { 'data-preview': item.top.id }));
        // A folded group still says that a task inside it carries a mark, so none is hidden.
        const marked = (item.ids || []).filter((id) => (st.marks.get(id) || []).length).length;
        if (marked) b.appendChild(h(doc, 'span', 'mk-node-mark', `${marked} marked`, { 'data-marks': String(marked) }));
        b.addEventListener('click', () => { st.expanded = st.expanded === label ? null : label; if (st.mode === 'kind') st.flowView = null; render(); });
        return b;
      }
      const t = item.task;
      const cls = `mk-node mk-node-${t.state}${t.stalled ? ' mk-node-stalled' : ''}${st.findHits.includes(t.id) ? ' mk-node-hit' : ''}${st.focusId === t.id ? ' mk-node-focus' : ''}`;
      const b = h(doc, 'button', cls, null, { type: 'button', 'data-task': t.id, 'data-state': t.state, title: hoverLine(t) });
      b.appendChild(h(doc, 'span', 'mk-node-dot', null, { 'aria-hidden': 'true' }));
      b.appendChild(h(doc, 'span', 'mk-node-label', `${t.title} · ${t.holder}`));
      b.appendChild(h(doc, 'span', 'mk-node-sub', `${t.word} · waiting ${t.waitingMin} min`));
      const words = st.marks.get(t.id) || [];
      if (words.length) b.appendChild(h(doc, 'span', 'mk-node-mark', words.join(' · '), { 'data-marks': String(words.length) }));
      b.addEventListener('click', () => { st.focusId = t.id; render(); });
      return b;
    }

    function promptCard(t) {
      const sig = promptSignature(t.prompt);
      const permission = t.prompt.kind === 'permission';
      const card = h(doc, 'article', permission ? 'mk-card mk-card-permission' : 'mk-card', null, { 'data-task': t.id, 'data-kind': t.prompt.kind });
      const head = h(doc, 'div', 'mk-card-head');
      head.appendChild(h(doc, 'span', `mk-chip mk-chip-${permission ? 'permission' : 'question'}`, permission ? 'Permission' : 'Needs you'));
      head.appendChild(h(doc, 'span', 'mk-meta', `${t.repo || 'No repo'} · waiting ${t.waitingMin} min`));
      card.appendChild(head);
      card.appendChild(h(doc, 'h3', 'mk-card-title', t.title));
      for (const line of t.prompt.detail || []) card.appendChild(h(doc, 'p', 'mk-mono mk-prompt-detail', line));
      if (permission && t.prompt.complete !== true) card.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', 'Mako can\'t show this whole request here (it may be cut off); open the pane to read it.', { 'data-incomplete': 'true' }));
      card.appendChild(h(doc, 'p', 'mk-question', t.prompt.question || 'The pane is asking you to choose.'));
      if (permission) card.appendChild(h(doc, 'p', 'mk-meta mk-permission-line', d.inFocus.PERMISSION_LINE));
      const actions = h(doc, 'div', 'mk-card-actions');
      const btn = (label, primary, fn, attrs) => {
        const b = h(doc, 'button', primary ? 'mk-btn mk-btn-primary' : 'mk-btn', label, Object.assign({ type: 'button' }, attrs || {}));
        b.addEventListener('click', fn);
        actions.appendChild(b);
        return b;
      };
      if (permission) {
        // No Allow once here (see keysForAction): approving happens in the pane.
        btn('Deny', false, (e) => (isBlueClick(e) ? act('deny', t.id, sig) : refuseNotBlue()), { 'data-action': 'deny' });
        actions.appendChild(h(doc, 'span', 'mk-meta', 'To allow it, open the pane.', { 'data-allow': 'in-pane' }));
      } else {
        for (const o of t.prompt.options) {
          if (widens(o.label) || approves(o.label)) { actions.appendChild(h(doc, 'span', 'mk-meta', `${o.n}. ${o.label} (in the pane only)`, { 'data-widening': `opt-${o.n}` })); continue; }
          btn(o.label, false, (e) => (isBlueClick(e) ? act('answer', t.id, sig, `opt-${o.n}`) : refuseNotBlue()), { 'data-action': 'answer', 'data-answer': `opt-${o.n}` });
        }
      }
      btn('Open pane', false, () => openPane(t.id), { 'data-action': 'openPane' });
      card.appendChild(actions);
      return card;
    }

    // S18: the Peek box under the In-focus card. It reads the pane when Peek or Read again is
    // clicked (st.peekAt), and on each redraw, and says when; pane text reaches the page as
    // textContent only. A pane that can't be read says so, never an empty box.
    function drawPeek(task) {
      const box = h(doc, 'section', 'mk-card mk-peek', null, { id: 'makoPeek', 'aria-label': 'Peek' });
      box.appendChild(h(doc, 'p', 'mk-overline', 'Peek'));
      let fresh = null;
      let failed = typeof d.readPane !== 'function';
      let kind = 'readPane missing';
      if (!failed) {
        try { fresh = d.readPane(task.id); } catch (e) {
          failed = true;
          // A bounded word for the error, its class name only, never its message.
          kind = e && typeof e.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
        }
      }
      const peek = failed ? null : peekLines(fresh);
      if (failed) {
        box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', 'Mako can\'t read this pane here (peek-failed); open the pane.', { 'data-peek': 'failed' }));
        // Logged once per peek, not on every redraw.
        if (!st.peekLogged) { st.peekLogged = true; log(`[brain] REFUSED: Peek could not read pane ${str(task.id, 60)} (peek-failed: ${kind})\n`); }
      } else if (!peek) {
        box.appendChild(h(doc, 'p', 'mk-meta', 'That pane is closed.', { 'data-peek': 'closed' }));
      } else {
        st.peekAt = now();
        st.peekLogged = false; // a good read ends a failure run: the next failure is logged again
        const at = new Date(st.peekAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
        box.appendChild(h(doc, 'p', 'mk-meta', `The pane's last lines, read at ${at}${peek.cut ? '; older lines are in the pane' : ''}. Read only: nothing is sent to it.`, { 'data-peek': 'read' }));
        if (peek.lines.length) {
          const pre = h(doc, 'div', 'mk-peek-lines', null, { id: 'makoPeekLines' });
          for (const line of peek.lines) pre.appendChild(h(doc, 'p', 'mk-mono mk-prompt-detail', line || ' '));
          box.appendChild(pre);
          peekEl = pre;
        } else {
          box.appendChild(h(doc, 'p', 'mk-meta', 'Nothing on its screen yet since this turn started.', { 'data-peek': 'empty' }));
        }
      }
      const actions = h(doc, 'div', 'mk-card-actions');
      const again = h(doc, 'button', 'mk-btn', 'Read again', { type: 'button', 'data-action': 'peekAgain' });
      again.addEventListener('click', () => { st.peekPin = true; render(); });
      const hide = h(doc, 'button', 'mk-btn', 'Hide peek', { type: 'button', 'data-action': 'peekHide' });
      hide.addEventListener('click', () => { st.peekId = null; render(); });
      actions.appendChild(again);
      actions.appendChild(hide);
      box.appendChild(actions);
      return box;
    }

    // S18 (Codex P2 on b507ce0): the stage redraws every few seconds, so the panel's and the open
    // brief's and the open evening summary's scroll positions are kept across a redraw.
    let briefRestEl = null;
    let briefRestScroll = 0;
    let summaryRestEl = null;
    let summaryRestScroll = 0;
    // S18: the Peek box keeps Blue's scroll across a redraw too; it opens, and Read again shows, at
    // the newest line (st.peekPin), and a box scrolled to its end stays at the end as lines arrive.
    let peekEl = null;
    function renderRight() {
      const panelScroll = right.scrollTop || 0;
      briefRestScroll = briefRestEl ? (briefRestEl.scrollTop || 0) : 0;
      summaryRestScroll = summaryRestEl ? (summaryRestEl.scrollTop || 0) : 0;
      briefRestEl = null;
      summaryRestEl = null;
      const peekWas = peekEl ? { top: peekEl.scrollTop || 0, atEnd: (peekEl.scrollTop || 0) + (peekEl.clientHeight || 0) >= (peekEl.scrollHeight || 0) - 2 } : null;
      peekEl = null;
      while (right.firstChild) right.removeChild(right.firstChild);
      try { drawRight(); } finally {
        right.scrollTop = panelScroll;
        if (briefRestEl) briefRestEl.scrollTop = briefRestScroll;
        if (summaryRestEl) summaryRestEl.scrollTop = summaryRestScroll;
        if (peekEl) peekEl.scrollTop = st.peekPin || !peekWas || peekWas.atEnd ? (peekEl.scrollHeight || 0) : peekWas.top;
        st.peekPin = false;
      }
    }
    function drawRight() {
      const task = st.focusId ? taskById(st.focusId) : null;
      // A peek belongs to the task in focus; a new focus (or none) closes it.
      // It belongs to a working pane, as its button does: a pane that now asks or has finished closes it.
      if (st.peekId && (!task || st.peekId !== task.id || focusState(task) !== 'working')) st.peekId = null;
      if (task) {
        const sig = promptSignature(task.prompt);
        let card;
        try {
          card = d.inFocus.buildInFocusCard(doc, focusTask(task, now()), {
            deny: (_t, _a, e) => (isBlueClick(e) ? act('deny', task.id, sig) : refuseNotBlue()),
            answer: (_t, answerId, e) => (isBlueClick(e) ? act('answer', task.id, sig, answerId) : refuseNotBlue()),
            // #836: Interrupt sends Esc, so it takes Blue's own click too, like the control room's (#833).
            interrupt: (_t, _a, e) => (isBlueClick(e) ? act('interrupt', task.id, '') : refuseNotBlue('interrupt')),
            openPane: () => openPane(task.id),
            terminal: () => openPane(task.id),
            backToRightNow: () => { st.focusId = null; st.flowView = null; render(); },
            // S18: Peek reads the pane now (readPane), shows its last lines, and sends nothing.
            peek: () => { st.peekId = st.peekId === task.id ? null : task.id; st.peekLogged = false; st.peekPin = true; render(); },
            // S18: Open PR, only when the app gives the bridge (else the card shows it disabled).
            ...(typeof d.onOpenPr === 'function' ? { openPr: (_t, _a, e) => openPr(task.id, e) } : {}),
          });
        } catch {
          card = h(doc, 'p', 'mk-meta', 'The In-focus card could not be drawn (card-refused). Open the pane from its node.');
          log('[brain] REFUSED: the In-focus card could not be drawn (card-refused)\n');
        }
        right.appendChild(card);
        if (st.peekId === task.id) right.appendChild(drawPeek(task));
        return;
      }
      if (st.focusId && !task) st.focusId = null;
      if (st.flowView && FLOW_BOXES[st.flowView]) { drawFlow(st.flowView); return; }
      if (drawCategory()) return;
      const c = counts(st.tasks);
      right.appendChild(h(doc, 'p', 'mk-overline', 'Right now'));
      const dl = h(doc, 'dl', 'mk-props', null, { id: 'makoRightNow' });
      for (const [k, v] of [['Waiting on you', c.waiting], ['On agents', c.onAgents], ['Ready', c.ready], ['Queued', c.queued]]) {
        dl.appendChild(h(doc, 'dt', 'mk-prop-name', k));
        dl.appendChild(h(doc, 'dd', 'mk-prop-value mk-numeral', String(v)));
      }
      right.appendChild(dl);
      const waiting = orderTasks(st.tasks).filter((t) => t.state === 'needs').slice(0, 6);
      if (waiting.length) {
        right.appendChild(h(doc, 'p', 'mk-overline', 'Waiting on you'));
        for (const t of waiting) {
          const b = h(doc, 'button', 'mk-side-item', `${t.title} · ${t.waitingMin} min`, { type: 'button', 'data-task': t.id });
          b.addEventListener('click', () => { st.focusId = t.id; render(); });
          right.appendChild(b);
        }
      }
      renderReady();
      renderActivity();
      // S84: the morning brief's and evening summary's states (done, late, failed, missed).
      right.appendChild(h(doc, 'p', 'mk-overline', 'Brief and summary'));
      const daily = h(doc, 'ul', 'mk-props', null, { id: 'makoRightNowDaily' });
      const dailyLines = st.daily || [{ text: 'Brief and summary: state not read yet.', error: false }];
      for (const l of dailyLines) daily.appendChild(h(doc, 'li', l.error ? 'mk-meta mk-shark-error' : 'mk-meta', l.text));
      right.appendChild(daily);
      renderBrief();
      renderSummary();
      renderMerges();
      renderRunner();
      renderUsage();
    }

    // S18: the usage bars (usageRows). The bar is a filled track with its words beside it, so the
    // figure is read, never only seen; a warning is drawn in the needs-you colour.
    function renderUsage() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Usage'));
      const box = h(doc, 'div', 'mk-right-usage', null, { id: 'makoRightUsage' });
      right.appendChild(box);
      const u = st.usage || usageRows(null, now());
      for (const r of u.rows) {
        const row = h(doc, 'div', 'mk-usage-row', null, { 'data-window': r.key });
        row.appendChild(h(doc, 'p', r.error || r.warn ? 'mk-meta mk-shark-error' : 'mk-meta', r.text));
        if (r.pct !== null) {
          const track = h(doc, 'div', 'mk-usage-track', null, { role: 'meter', 'aria-label': r.label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(r.pct) });
          const fill = h(doc, 'div', r.warn ? 'mk-usage-fill mk-usage-warn' : 'mk-usage-fill');
          fill.style.width = `${r.pct}%`;
          track.appendChild(fill);
          row.appendChild(track);
        }
        box.appendChild(row);
      }
      const alarm = u.error || u.rows.some((r) => r.warn);
      if (u.note) box.appendChild(h(doc, 'p', alarm ? 'mk-meta mk-shark-error' : 'mk-meta', u.note, { id: 'makoRightUsageNote' }));
    }

    // S18: the latest changes, newest first, each with its local time; a live task's line opens its
    // In-focus card, as the "Waiting on you" list does.
    function renderActivity() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Activity'));
      const list = h(doc, 'ul', 'mk-props', null, { id: 'makoActivity' });
      right.appendChild(list);
      const entries = st.paused && st.frozenActivity ? st.frozenActivity : st.activity;
      if (!entries.length) {
        list.appendChild(h(doc, 'li', 'mk-meta', 'No changes since Mako opened. A pane that starts, waits on you, finishes or closes is listed here with its time.'));
        return;
      }
      const shown = (st.activityOpen ? entries.slice() : entries.slice(-ACTIVITY_SHOWN)).reverse();
      const today = new Date(now()).toDateString();
      // A line from another day names it, so an overnight list doesn't read as today's.
      const dayClock = (ms) => (new Date(ms).toDateString() === today ? clock(ms) : `${new Date(ms).toLocaleDateString([], { weekday: 'short' })} ${clock(ms)}`);
      for (const a of shown) {
        const line = `${dayClock(a.at)} · ${a.title}: ${a.word}`;
        const li = h(doc, 'li', 'mk-activity-item');
        if (st.tasks.some((t) => t.id === a.id)) {
          const b = h(doc, 'button', 'mk-side-item', line, { type: 'button', 'data-task': a.id });
          b.addEventListener('click', () => { st.focusId = a.id; render(); });
          li.appendChild(b);
        } else {
          li.appendChild(h(doc, 'span', 'mk-meta', line, { 'data-task': a.id }));
        }
        list.appendChild(li);
      }
      if (entries.length > ACTIVITY_SHOWN) {
        const more = h(doc, 'button', 'mk-btn mk-right-more', st.activityOpen ? 'Show fewer' : `Show all ${entries.length}`, { type: 'button', id: 'makoActivityMore', 'data-action': 'activityMore', 'aria-expanded': st.activityOpen ? 'true' : 'false', 'aria-controls': 'makoActivity' });
        more.addEventListener('click', () => { st.activityOpen = !st.activityOpen; render(); });
        right.appendChild(more);
        if (st.activityOpen) right.appendChild(h(doc, 'p', 'mk-meta', `Kept until Mako restarts, at most the last ${ACTIVITY_KEPT}.`, { id: 'makoActivityNote' }));
      }
    }

    // S18: a work-flow strip box's tasks, most urgent first, each opening In focus.
    function drawFlow(id) {
      const box = FLOW_BOXES[id];
      const list = orderTasks(st.tasks).filter((t) => box.states.includes(t.state));
      if (id === 'inbox') {
        // The rows the box counts (at most those the read lists; the rest are counted), then the panes.
        const plan = st.right && st.right.plan;
        const words = inboxWords(plan, now());
        right.appendChild(h(doc, 'p', 'mk-overline', `${box.label} · ${words.count}`));
        const rows = plan && plan.ok ? plan.items : [];
        right.appendChild(h(doc, 'p', words.error ? 'mk-meta mk-shark-error' : 'mk-meta', rows.length ? 'Plan rows ready to start.' : words.note));
        if (plan && plan.ok) right.appendChild(h(doc, 'p', 'mk-meta', planAge(plan, now()).words, { id: 'makoPlanAge' }));
        const planList = h(doc, 'div', 'mk-flow-list', null, { id: 'makoFlowPlan' });
        for (const it of rows) planList.appendChild(h(doc, 'p', 'mk-meta', `${it.id}: ${it.title}`, { 'data-row': it.id }));
        if (rows.length && plan.total > rows.length) planList.appendChild(h(doc, 'p', 'mk-meta', `and ${plan.total - rows.length} more`));
        right.appendChild(planList);
      }
      right.appendChild(h(doc, 'p', 'mk-overline', `${id === 'inbox' ? 'Queued panes' : box.label} · ${list.length}`));
      right.appendChild(h(doc, 'p', 'mk-meta', box.what));
      const ul = h(doc, 'div', 'mk-flow-list', null, { id: 'makoFlowList', 'data-flow': id });
      if (!list.length) ul.appendChild(h(doc, 'p', 'mk-meta', box.empty));
      for (const t of list) {
        const b = h(doc, 'button', 'mk-side-item', `${t.title} · ${t.word} · ${t.waitingMin} min`, { type: 'button', 'data-task': t.id, 'data-state': t.state });
        b.addEventListener('click', () => { st.focusId = t.id; render(); });
        ul.appendChild(b);
      }
      right.appendChild(ul);
      const back = h(doc, 'button', 'mk-btn', 'Back to Right now', { type: 'button', 'data-action': 'flowBack' });
      // Keyboard focus goes back to the box that was open, not to the top of the page.
      back.addEventListener('click', () => { const was = st.flowView; st.flowView = null; if (st.mode === 'kind') st.expanded = null; render(); if (flowBtn[was]) flowBtn[was].focus(); });
      right.appendChild(back);
    }

    /**
     * S18 (brief 4.1, item 7): the right panel's Category state. While a "group by kind" group is
     * fanned out on the stage (and no task is in focus), the panel lists that kind's tasks, most
     * urgent first, each with its state dot and word; a click on one opens its In-focus card (the
     * one action), and "Back to Right now" folds the group again. Returns true when it drew.
     */
    function categoryTasks() {
      if (st.mode !== 'kind' || st.expanded === null || st.tasks.length <= MAX_NODES) return null;
      const list = orderTasks(st.tasks).filter((t) => (t.kind || 'shell') === st.expanded);
      return list.length ? list : null;
    }
    function drawCategory() {
      const list = categoryTasks();
      if (!list) return false;
      right.appendChild(h(doc, 'p', 'mk-overline', 'Category'));
      right.appendChild(h(doc, 'h3', 'mk-card-title', `${str(st.expanded, 40)} · ${list.length} task${list.length === 1 ? '' : 's'}`, { id: 'makoCategoryTitle' }));
      const box = h(doc, 'div', 'mk-cat-list', null, { id: 'makoCategory', 'data-kind': str(st.expanded, 40) });
      for (const t of list) {
        const b = h(doc, 'button', `mk-side-item mk-cat-item mk-node-${t.state}`, null, { type: 'button', 'data-task': t.id, 'data-state': t.state, title: hoverLine(t) });
        b.appendChild(h(doc, 'span', 'mk-node-dot', null, { 'aria-hidden': 'true' }));
        b.appendChild(h(doc, 'span', 'mk-cat-text', `${t.title} · ${t.word} · ${t.waitingMin} min`));
        b.addEventListener('click', () => { st.focusId = t.id; render(); });
        box.appendChild(b);
      }
      right.appendChild(box);
      const back = h(doc, 'button', 'mk-btn', 'Back to Right now', { type: 'button', 'data-action': 'categoryBack' });
      back.addEventListener('click', () => { st.expanded = null; render(); });
      right.appendChild(back);
      return true;
    }

    // S18: the morning brief's own first lines, the rest one click away (brain-right.js readBrief).
    function renderBrief() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Morning brief'));
      const box = h(doc, 'div', 'mk-right-brief', null, { id: 'makoRightBrief' });
      right.appendChild(box);
      const b = st.right ? st.right.brief : null;
      if (!b) { box.appendChild(h(doc, 'p', 'mk-meta', 'Morning brief: not read yet.')); return; }
      if (b.state === 'error') {
        box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Morning brief not read (${b.reason}${b.detail ? `: ${b.detail}` : ''})${b.date ? `, ${b.date}` : ''}.`));
        return;
      }
      if (b.state === 'none') {
        missingToday(box);
        box.appendChild(h(doc, 'p', 'mk-meta', `No morning brief in the vault's Mako/Briefs folder in the last ${b.days} days. Mako writes it at 7:30 while it runs.`));
        return;
      }
      const today = localDay(now());
      if (b.date === today) {
        const at = b.ranAt ? b.ranAt.slice(11).split(':').map(Number) : null;
        box.appendChild(h(doc, 'p', 'mk-meta', at ? `Today's brief, as of ${clock12(at[0], at[1])}` : `Today's brief, ${b.date} (its time is not in the note)`, { id: 'makoBriefAsOf' }));
      } else {
        missingToday(box);
        box.appendChild(h(doc, 'p', 'mk-meta', `The latest brief, ${b.date}${pastBriefTime() ? '' : ' (today\'s is written at 7:30)'}`, { id: 'makoBriefAsOf' }));
      }
      // Its advice is as old as the note: a PR it names that has merged since says so, from the
      // merges this panel already reads (Mako main's look on aeea7b4).
      const since = b.ranAt ? localMs(b.ranAt) : localMs(`${b.date} 07:30`);
      const mergedSince = new Map();
      const m = st.right && st.right.merges;
      for (const it of (m && m.items) || []) {
        const t = Date.parse(it.mergedAt);
        if (Number.isFinite(t) && t > since) mergedSince.set(it.number, t);
      }
      const briefLine = (cls, line) => {
        const p = h(doc, 'p', cls, line);
        const named = new Set();
        for (const hit of line.matchAll(/#(\d{1,7})\b/g)) named.add(Number(hit[1]));
        for (const n of named) {
          if (!mergedSince.has(n)) continue;
          const t = new Date(mergedSince.get(n));
          p.appendChild(h(doc, 'span', 'mk-right-merged', ` (#${n} merged since, ${localDay(t.getTime()) === today ? '' : `${shortDay(t.toISOString())} `}${clock12(t.getHours(), t.getMinutes())})`, { 'data-merged': String(n) }));
        }
        return p;
      };
      for (const line of b.head) box.appendChild(briefLine('mk-right-line', line));
      briefAloud(box, b);
      if (!b.rest.length) return;
      const remaining = b.rest.length + b.cut;
      const more = h(doc, 'button', 'mk-btn mk-right-more', st.briefOpen ? 'Show less' : `Show the whole brief (${remaining} more line${remaining === 1 ? '' : 's'})`, { type: 'button', id: 'makoBriefMore', 'data-action': 'briefMore', 'aria-expanded': st.briefOpen ? 'true' : 'false', 'aria-controls': 'makoBriefRest' });
      more.addEventListener('click', () => { st.briefOpen = !st.briefOpen; render(); });
      box.appendChild(more);
      if (!st.briefOpen) return;
      const rest = h(doc, 'div', 'mk-right-rest', null, { id: 'makoBriefRest' });
      for (const line of b.rest) rest.appendChild(briefLine('mk-right-line', line));
      if (b.cut) rest.appendChild(h(doc, 'p', 'mk-meta', `and ${b.cut} more lines in the note itself (Mako/Briefs/${b.date}.md).`));
      box.appendChild(rest);
      briefRestEl = rest;
    }

    // S18 (brief 4.1 item 5): "Saved to your vault · Read it aloud". The button reads the whole brief
    // the panel holds (its first lines and the folded rest, open or not) through the app's one voice
    // path (deps.onSpeak, window.ccTTS.speak); a failure to start is said under it and logged, never
    // dropped. Lines the panel didn't read from the note are named, not guessed.
    function briefAloud(box, b) {
      const row = h(doc, 'p', 'mk-meta mk-right-aloud', `Saved to your vault (Mako/Briefs/${b.date}.md) · `, { id: 'makoBriefSaved' });
      const btn = h(doc, 'button', 'mk-btn mk-right-more', 'Read it aloud', { type: 'button', id: 'makoBriefAloud', 'data-action': 'briefAloud' });
      const a = st.aloud;
      if (typeof d.onSpeak !== 'function') {
        btn.disabled = true;
        btn.setAttribute('title', 'Read aloud isn\'t connected on this screen.');
      } else {
        btn.setAttribute('title', 'Read the morning brief aloud.');
        btn.addEventListener('click', () => startBriefRead(b));
      }
      row.appendChild(btn);
      // While the read this button started runs, say what the voice is doing, with Stop beside it
      // (the voice controls' own Stop is in the control room).
      if (a.live && a.state !== 'idle') {
        row.appendChild(h(doc, 'span', '', ' '));
        const stop = h(doc, 'button', 'mk-btn mk-right-more', 'Stop', { type: 'button', id: 'makoBriefAloudStop', 'data-action': 'briefAloudStop' });
        if (typeof d.onStopSpeak !== 'function') { stop.disabled = true; stop.setAttribute('title', 'Stop isn\'t connected on this screen; use the voice controls.'); }
        else stop.addEventListener('click', stopBriefRead);
        row.appendChild(stop);
      }
      box.appendChild(row);
      if (a.live && a.state !== 'idle') box.appendChild(h(doc, 'p', 'mk-meta', VOICE_WORDS[a.state] || 'Reading aloud.', { id: 'makoBriefAloudState' }));
      if (a.error) {
        // An alert only on the redraw right after the failure, so later redraws don't repeat it.
        const attrs = { id: 'makoBriefAloudNote' };
        if (a.announce) attrs.role = 'alert';
        a.announce = false;
        box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${a.what || 'Not read aloud'} (${a.error}). The log says more.`, attrs));
      }
    }
    // One read and one stop, for the button under the brief and the chip above the message box.
    function startBriefRead(b) {
      const a = st.aloud;
      const words = [`Morning brief, ${b.date}.`, ...b.head, ...b.rest];
      if (b.cut) words.push(`And ${b.cut} more line${b.cut === 1 ? '' : 's'} in the note itself.`);
      // Each click owns the read until the next one: a late answer from an older read is ignored.
      const mine = ++a.seq;
      a.error = null; a.what = 'Not read aloud'; a.live = true; a.state = 'starting';
      const fail = (e) => {
        if (mine !== a.seq) return;
        const reason = refusalOf(e);
        a.error = reason; a.live = false; a.announce = true;
        const raw = e && typeof e.message === 'string' ? e.message : String(e);
        log(`[brain] REFUSED: the brief was not read aloud (${reason})${reason === 'speak-failed' ? `: ${str(raw, 200)}` : ''}\n`);
        render();
      };
      // speak() settles once its read is over. Still live here means no status said so: another
      // read (a pane's) replaced it, and the statuses from now on are that one's.
      const ended = () => { if (mine === a.seq && a.live) { a.live = false; a.state = 'idle'; render(); } };
      try {
        const r = d.onSpeak(words.join('\n\n'));
        if (r && typeof r.then === 'function') r.then(ended, fail);
      } catch (e) { fail(e); return; }
      render();
    }
    function stopBriefRead() {
      const a = st.aloud;
      // A Stop that fails keeps the read live, so Stop stays to try again.
      try { d.onStopSpeak(); a.live = false; a.error = null; } catch (e) {
        a.error = refusalOf(e); a.what = 'The voice did not stop'; a.announce = true;
        log(`[brain] REFUSED: the read-aloud did not stop (${a.error}): ${str(e && typeof e.message === 'string' ? e.message : String(e), 200)}\n`);
      }
      render();
    }
    function refusalOf(e) {
      const m = e && typeof e.message === 'string' ? e.message : '';
      return /^[a-z][a-z0-9-]{0,40}$/.test(m) ? m : 'speak-failed';
    }
    // The voice engine's status (tts.js onStatus, through app.js) for a read this tab started. tts.js
    // reports a failure after the start only here, never by a rejection, so this is how it reaches
    // the button. A status while no read of this tab's is live is not this tab's and is left alone.
    function voiceStatus(v) {
      const a = st.aloud;
      const state = v && typeof v.state === 'string' ? v.state : '';
      if (!a.live || !state) return false;
      if (state === 'error') {
        a.live = false; a.error = 'voice-failed'; a.what = 'Not read aloud'; a.announce = true;
        log(`[brain] REFUSED: the brief was not read aloud (voice-failed): ${str(v.detail, 200)}\n`);
      } else if (state === 'idle') { a.live = false; a.state = 'idle'; }
      else a.state = state;
      render();
      return true;
    }

    // S81: the suggestion chips above the message box.
    const reading = () => st.aloud.live && st.aloud.state !== 'idle';
    function suggestNow() {
      return suggestions(st.right, { send: !send.disabled, speak: typeof d.onSpeak === 'function', reading: reading() && typeof d.onStopSpeak === 'function' });
    }
    function renderSuggest() {
      const list = suggestNow();
      for (const id of Object.keys(suggestBtn)) {
        const s = list.find((x) => x.id === id);
        const b = suggestBtn[id];
        if (s) { b.textContent = s.label; b.setAttribute('title', s.title); }
        else if (doc.activeElement === b) input.focus(); // the chip goes; the keyboard stays beside it
        b.hidden = !s;
      }
      const a = st.aloud;
      const why = a.error ? `${a.what || 'Not read aloud'} (${a.error}). The log says more.` : '';
      if (suggestNote.textContent !== why) suggestNote.textContent = why;
      suggestRow.hidden = list.length === 0 && !why;
    }
    // The right panel's Right now: nothing over it and no card or list in its place.
    function showRightNow() {
      if (!knowsHost.hidden && typeof d.onCloseKnows === 'function') d.onCloseKnows();
      st.focusId = null; st.flowView = null;
      if (categoryTasks()) st.expanded = null; // a "by kind" list; a fanned-out repo stays open
    }
    // Brings a panel section into view and puts the keyboard on its first button, if it has one (a
    // redraw keeps the keyboard on a button, not on plain words).
    function showSection(id, buttonId) {
      const box = Array.from(right.children).find((n) => n.getAttribute('id') === id);
      const btn = Array.from(box ? box.querySelectorAll('.mk-btn') : []).find((n) => n.getAttribute('id') === buttonId);
      if (btn) btn.focus({ preventScroll: true });
      if (box && typeof box.scrollIntoView === 'function') box.scrollIntoView({ block: 'nearest' });
    }
    function takeSuggestion(id) {
      const s = suggestNow().find((x) => x.id === id);
      if (!s) { render(); return; } // it went between the draw and the click
      if (id === 'start') {
        // Written, never sent. Blue's own words stay, with the suggestion on a line of its own.
        const own = String(input.value || '').trimEnd();
        if (!own.split('\n').includes(s.text)) {
          input.value = own ? `${own}\n${s.text}` : s.text;
          // As if typed, so whatever follows the box (a draft, Send's state) sees it.
          if (typeof Event === 'function' && typeof input.dispatchEvent === 'function') input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        input.focus();
        return;
      }
      if (id === 'summary') {
        showRightNow();
        st.summaryOpen = true;
        render();
        showSection('makoRightSummary', 'makoSummaryMore');
        return;
      }
      if (s.stop) { stopBriefRead(); return; }
      startBriefRead(st.right.brief); // the view stays where it is; the chip becomes Stop
    }

    // S18: the evening summary's own first lines, the rest one click away (brain-right.js readSummary).
    // Its done, late or missed state is in "Brief and summary" above (S84), so this shows only its words.
    function renderSummary() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Evening summary'));
      const box = h(doc, 'div', 'mk-right-brief', null, { id: 'makoRightSummary' });
      right.appendChild(box);
      const b = st.right ? st.right.summary : null;
      if (!b) { box.appendChild(h(doc, 'p', 'mk-meta', 'Evening summary: not read yet.')); return; }
      if (b.state === 'error') {
        box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Evening summary not read (${b.reason}${b.detail ? `: ${b.detail}` : ''})${b.date ? `, ${b.date}` : ''}.`));
        return;
      }
      if (b.state === 'none') {
        box.appendChild(h(doc, 'p', 'mk-meta', `No evening summary in the vault's Mako/Summaries folder in the last ${b.days} days. Mako writes it at 10:00 PM while it runs.`));
        return;
      }
      const at = b.ranAt ? b.ranAt.slice(11).split(':').map(Number) : null;
      const when = at ? `, as of ${clock12(at[0], at[1])}` : '';
      const t = new Date(now());
      const yesterday = localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1, 12).getTime());
      const label = b.date === localDay(now()) ? `Tonight's summary${when}` : b.date === yesterday ? `Last night's summary, ${b.date}${when}` : `The latest summary, ${b.date}${when}`;
      box.appendChild(h(doc, 'p', 'mk-meta', label, { id: 'makoSummaryAsOf' }));
      for (const line of b.head) box.appendChild(h(doc, 'p', 'mk-right-line', line));
      if (!b.rest.length) return;
      const remaining = b.rest.length + b.cut;
      const more = h(doc, 'button', 'mk-btn mk-right-more', st.summaryOpen ? 'Show less' : `Show the whole summary (${remaining} more line${remaining === 1 ? '' : 's'})`, { type: 'button', id: 'makoSummaryMore', 'data-action': 'summaryMore', 'aria-expanded': st.summaryOpen ? 'true' : 'false', 'aria-controls': 'makoSummaryRest' });
      more.addEventListener('click', () => { st.summaryOpen = !st.summaryOpen; render(); });
      box.appendChild(more);
      if (!st.summaryOpen) return;
      const rest = h(doc, 'div', 'mk-right-rest', null, { id: 'makoSummaryRest' });
      for (const line of b.rest) rest.appendChild(h(doc, 'p', 'mk-right-line', line));
      if (b.cut) rest.appendChild(h(doc, 'p', 'mk-meta', `and ${b.cut} more lines in the note itself (Mako/Summaries/${b.date}.md).`));
      box.appendChild(rest);
      summaryRestEl = rest;
    }

    // Past 7:30 with no note for today, the brief is missing, not still coming.
    function pastBriefTime() { const t = new Date(now()); return t.getHours() * 60 + t.getMinutes() >= BRIEF_AT_MIN; }
    function missingToday(box) {
      if (!pastBriefTime()) return;
      box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `Today's brief is missing: no note for ${localDay(now())} in Mako/Briefs, and it is past 7:30.`, { id: 'makoBriefMissing' }));
    }

    // S18: the PRs ready to merge, with links (brief 4.1 item 7), from brain-ready.js: PR state and
    // labels only, the same count as the evening summary, so the TLDR's READY TO MERGE line is
    // still the one Blue checks. A failed read keeps the last list, marked with its time and reason.
    function renderReady() {
      // "Marked ready on GitHub", not "Ready to merge": GitHub's ready state is not Mako main's
      // READY TO MERGE verdict. Five rows, then "Show all", as the merges list below it does.
      right.appendChild(h(doc, 'p', 'mk-overline', 'Marked ready on GitHub'));
      const box = h(doc, 'div', 'mk-right-ready', null, { id: 'makoRightReady' });
      right.appendChild(box);
      const r = st.right ? st.right.ready : null;
      if (!r || (!r.ok && r.at === null)) {
        const why = r && r.reason && r.reason !== 'not-read-yet' ? r.reason : null;
        box.appendChild(h(doc, 'p', why ? 'mk-meta mk-shark-error' : 'mk-meta', why ? `The PRs marked ready could not be read from GitHub (${why}).` : 'Marked ready on GitHub: not read yet.'));
        return;
      }
      if (!r.ok) box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `GitHub: not read (${r.reason}); this list is from ${shortTime(r.at)}.`, { 'data-source': 'ready' }));
      if (!r.total) {
        box.appendChild(h(doc, 'p', 'mk-meta', 'No PR is marked ready on GitHub.'));
      } else {
        box.appendChild(h(doc, 'p', 'mk-meta', `${r.total} marked ready on GitHub. Each PR's TLDR says whether it is READY TO MERGE.`));
        const ul = h(doc, 'ul', 'mk-right-list', null, { id: 'makoRightReadyList' });
        const shown = st.readyOpen ? r.items : r.items.slice(0, READY_SHOWN);
        for (const it of shown) {
          const li = h(doc, 'li', 'mk-right-line');
          const label = `#${it.number} ${it.title}`;
          if (typeof d.onOpenReadyPr === 'function') {
            const b = h(doc, 'button', 'mk-side-item', label, { type: 'button', 'data-pr': String(it.number), title: `Open #${it.number} on GitHub` });
            b.addEventListener('click', () => {
              Promise.resolve().then(() => d.onOpenReadyPr(it.number)).then((res) => {
                if (res && res.ok === false) notice(`Could not open #${it.number}: ${typeof res.reason === 'string' && /^[a-z0-9-]{1,40}$/.test(res.reason) ? res.reason : 'open-failed'}.`);
              }, () => notice(`Could not open #${it.number}: open-failed.`));
            });
            li.appendChild(b);
          } else {
            li.textContent = label;
            li.setAttribute('data-pr', String(it.number));
          }
          ul.appendChild(li);
        }
        box.appendChild(ul);
        if (r.total > r.items.length && shown.length === r.items.length) box.appendChild(h(doc, 'p', 'mk-meta', `and ${r.total - r.items.length} more on GitHub`));
        if (r.items.length > READY_SHOWN) {
          const more = h(doc, 'button', 'mk-btn mk-right-more', st.readyOpen ? 'Show fewer' : `Show all ${r.total}`, { type: 'button', id: 'makoReadyMore', 'data-action': 'readyMore', 'aria-expanded': st.readyOpen ? 'true' : 'false', 'aria-controls': 'makoRightReadyList' });
          more.addEventListener('click', () => { st.readyOpen = !st.readyOpen; render(); });
          box.appendChild(more);
        }
      }
      if (r.ok) box.appendChild(h(doc, 'p', 'mk-meta', `GitHub: read ${shortTime(r.at)}`, { 'data-source': 'ready' }));
    }

    // S18: what merged this week, from S62's store (merge-history.js), filled from git and GitHub.
    function renderMerges() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Merged this week'));
      const box = h(doc, 'div', 'mk-right-merges', null, { id: 'makoRightMerges' });
      right.appendChild(box);
      const m = st.right ? st.right.merges : null;
      if (!m) { box.appendChild(h(doc, 'p', 'mk-meta', 'Merged this week: not read yet.')); return; }
      if (!m.ok) box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `This week's merges could not be listed (${m.reason}).`));
      else if (!m.total) {
        const anyRead = Object.values(m.sources || {}).some((x) => x && x.ok === true);
        box.appendChild(h(doc, 'p', anyRead ? 'mk-meta' : 'mk-meta mk-shark-error', anyRead ? 'Nothing merged in the last 7 days.' : 'No merges known: neither source could be read yet.'));
      }
      else {
        box.appendChild(h(doc, 'p', 'mk-meta', `${m.total} merged in the last 7 days, newest first`));
        renderTrend(box, m);
        const shown = st.mergesOpen ? m.items : m.items.slice(0, MERGES_SHOWN);
        const ul = h(doc, 'ul', 'mk-right-list', null, { id: 'makoRightMergeList' });
        for (const it of shown) {
          ul.appendChild(h(doc, 'li', 'mk-right-line', `#${it.number} ${it.title === null ? '(title not known)' : it.title} · ${shortDay(it.mergedAt)}`, { 'data-pr': String(it.number) }));
        }
        box.appendChild(ul);
        if (m.total > m.items.length && st.mergesOpen) box.appendChild(h(doc, 'p', 'mk-meta', `and ${m.total - m.items.length} more`));
        if (m.items.length > MERGES_SHOWN) {
          const more = h(doc, 'button', 'mk-btn mk-right-more', st.mergesOpen ? 'Show fewer' : `Show all ${m.total}`, { type: 'button', id: 'makoMergesMore', 'data-action': 'mergesMore', 'aria-expanded': st.mergesOpen ? 'true' : 'false', 'aria-controls': 'makoRightMergeList' });
          more.addEventListener('click', () => { st.mergesOpen = !st.mergesOpen; render(); });
          box.appendChild(more);
        }
      }
      // Where the list came from, and any source that could not be read, by name and reason.
      for (const [key, name] of [['git', 'This PC\'s copy of main (git)'], ['github', 'GitHub']]) {
        const s = m.sources && m.sources[key];
        if (!s || s.ok === null) continue;
        if (s.ok) box.appendChild(h(doc, 'p', 'mk-meta', `${name}: read ${shortTime(s.at)}`, { 'data-source': key }));
        else box.appendChild(h(doc, 'p', 'mk-meta mk-shark-error', `${name}: not read (${s.reason})${s.at ? `; last read ${shortTime(s.at)}` : ''}`, { 'data-source': key }));
      }
    }

    // S18, brief 4.1 item 7: "Runner", whether the agent account is pushing (brain-right.js fromActivity).
    function renderRunner() {
      right.appendChild(h(doc, 'p', 'mk-overline', 'Runner'));
      const box = h(doc, 'ul', 'mk-right-list', null, { id: 'makoRightRunner' });
      for (const l of runnerWords(st.right ? st.right.runner : null, now())) {
        box.appendChild(h(doc, 'li', l.error ? 'mk-meta mk-shark-error' : 'mk-meta', l.text, { 'data-runner': l.key }));
      }
      right.appendChild(box);
    }

    // S18: the week's merges per day as a small line, its words beside it (never the line alone).
    function renderTrend(box, m) {
      const trend = mergeTrend(m.items, m.total, now());
      const words = trendWords(trend);
      const last = TREND_DAYS - 1;
      const points = trend.days.map((x, i) => `${((i * 100) / last).toFixed(2)},${(trend.max ? 22 - (x.count / trend.max) * 20 : 22).toFixed(2)}`).join(' ');
      const line = svg('svg', { class: 'mk-right-trend', id: 'makoMergeTrend', viewBox: '0 0 100 24', preserveAspectRatio: 'none', role: 'img', 'aria-label': `PRs merged. ${words}` });
      line.appendChild(svg('polyline', { points, 'data-max': String(trend.max) }));
      box.appendChild(line);
      box.appendChild(h(doc, 'p', 'mk-meta mk-right-trend-words', words, { id: 'makoMergeTrendWords', 'aria-hidden': 'true' }));
    }

    // render() rebuilds the nodes, the cards and the right panel, and it runs every few seconds; a
    // control that had keyboard focus goes with them. So it notes which control had focus (by its
    // place and data attributes, and which of its like it was) and focuses the same control after.
    const FOCUS_ATTRS = ['data-task', 'data-group', 'data-action', 'data-answer'];
    function regionOf(el) {
      for (let n = el; n; n = n.parentNode) {
        if (n === field) return 'field';
        if (n === cards) return 'cards';
        if (n === right) return 'right';
      }
      return null;
    }
    function controlKey(el, region) {
      let owner = '';
      for (let n = el.parentNode; n && n !== region; n = n.parentNode) {
        const v = typeof n.getAttribute === 'function' ? n.getAttribute('data-task') : null;
        if (v) { owner = v; break; }
      }
      const cls = String(el.className || '').split(' ')[0];
      return JSON.stringify([String(el.tagName || ''), cls, owner].concat(FOCUS_ATTRS.map((k) => el.getAttribute(k))));
    }
    function controlsIn(region, key) {
      const out = [];
      const walk = (n) => {
        for (const c of Array.from(n.children || [])) {
          if (typeof c.getAttribute === 'function' && typeof c.focus === 'function' && controlKey(c, region) === key) out.push(c);
          walk(c);
        }
      };
      walk(region);
      return out;
    }
    const REGIONS = { field, cards, right };
    function noteFocus() {
      const a = doc.activeElement;
      if (!a || typeof a.getAttribute !== 'function') return null;
      const name = regionOf(a);
      if (!name) return null;
      const key = controlKey(a, REGIONS[name]);
      return { name, key, index: controlsIn(REGIONS[name], key).indexOf(a) };
    }
    function restoreFocus(saved) {
      if (!saved) return;
      const a = doc.activeElement;
      if (a && regionOf(a)) return; // focus is still on a live control
      const like = controlsIn(REGIONS[saved.name], saved.key);
      const target = like[Math.max(0, Math.min(saved.index, like.length - 1))];
      if (target) target.focus();
    }

    function render() {
      const focused = noteFocus();
      try { draw(); } finally { restoreFocus(focused); }
    }

    // Issue #873: once the nodes are drawn, each row is packed inside the stage (packRow) and
    // each node held between the top and bottom edges, in pixels the browser measured, stored as
    // percentages; each line from the shark then ends on its node's centre. Before the stage has a
    // size (the brain tab hidden, or no layout, as in the unit tests) the CSS centring stands, and
    // the ResizeObserver below packs again when the stage gets one or changes size.
    function fitNodes() {
      const W = field.clientWidth;
      const H = field.clientHeight;
      if (!(W > 0 && H > 0)) return;
      const rows = new Map();
      for (const p of st.placed) { if (!rows.has(p.y)) rows.set(p.y, []); rows.get(p.y).push(p); }
      for (const row of rows.values()) {
        row.sort((a, b) => a.x - b.x);
        // Issue #873 (the E2E check on #883): a row wider than the stage never overlaps. Each of its
        // nodes is narrowed to an equal share of the stage (fitWidth; the label is cut with an
        // ellipsis and the full title stays in the tooltip), so each node's centre is its own and a
        // click there reaches it. The narrowing is undone first, so a wider stage gets it back.
        for (const p of row) p.b.style.maxWidth = '';
        const measure = () => row.map((p) => ({ w: p.b.offsetWidth || 0, h: p.b.offsetHeight || 0 }));
        let sizes = measure();
        if (sizes.reduce((a, z) => a + z.w, 0) + (row.length - 1) * NODE_GAP > W) {
          const fit = fitWidth(row.length, W, NODE_GAP);
          for (const p of row) p.b.style.maxWidth = `${fit}px`;
          sizes = measure();
        }
        const lefts = packRow(row.map((p, i) => ({ c: p.x * W, w: sizes[i].w })), W, NODE_GAP);
        row.forEach((p, i) => {
          const { w, h } = sizes[i];
          const top = Math.min(Math.max(0, p.y * H - h / 2), Math.max(0, H - h));
          p.b.style.left = `${((lefts[i] / W) * 100).toFixed(2)}%`;
          p.b.style.top = `${((top / H) * 100).toFixed(2)}%`;
          p.b.style.transform = 'none';
          if (p.line) {
            p.line.setAttribute('x2', ((((lefts[i] + w / 2) / W) * 100).toFixed(2)));
            p.line.setAttribute('y2', ((((top + h / 2) / H) * 100).toFixed(2)));
          }
        });
      }
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitNodes()).observe(field);

    function draw() {
      const t = now();
      // Live line and counts
      if (st.paused) liveLine.textContent = `Paused · last updated ${st.frozenAt ? clock(st.frozenAt) : 'never'}`;
      else liveLine.textContent = st.updatedAt === null ? 'Live · waiting for the first update' : `Live · updated ${Math.max(0, Math.round((t - st.updatedAt) / 1000))} seconds ago`;
      pauseBtn.textContent = st.paused ? 'Resume' : 'Pause';
      pauseBtn.setAttribute('aria-pressed', st.paused ? 'true' : 'false');
      const c = counts(st.tasks);
      countsLine.textContent = `Waiting on you ${c.waiting} · On agents ${c.onAgents} · Ready ${c.ready}`;
      const inbox = inboxWords(st.right && st.right.plan, now());
      flow.inbox.textContent = inbox.count;
      inboxNote.textContent = inbox.note;
      inboxNote.className = inbox.error ? 'mk-meta mk-flow-note mk-shark-error' : 'mk-meta mk-flow-note';
      flowBtn.inbox.setAttribute('title', inbox.title);
      for (const id of Object.keys(FLOW_BOXES)) {
        flowBtn[id].setAttribute('aria-pressed', flowShown() === id ? 'true' : 'false');
        if (id === 'inbox') continue; // its count, note and hover are the plan's, above
        const n = st.tasks.filter((x) => FLOW_BOXES[id].states.includes(x.state)).length;
        flow[id].textContent = String(n);
        flowBtn[id].setAttribute('title', `${FLOW_BOXES[id].label}: ${n} ${n === 1 ? 'task' : 'tasks'}. Click to list ${n === 1 ? 'it' : 'them'} in the right panel.`);
      }

      // Nodes, and the lines from the shark to them (brief 4.2; pending Blue's visual check,
      // question 3): solid faint blue = tracking, dashed red = waiting on Blue, none = queued.
      for (const n of Array.from(field.querySelectorAll('.mk-node'))) n.remove();
      st.placed = [];
      while (lines.firstChild) lines.removeChild(lines.firstChild);
      const items = stageItems(st.tasks, st.mode, st.expanded);
      if (items.length === 0) {
        const empty = h(doc, 'p', 'mk-node mk-node-empty mk-meta', 'No live tasks. Start an agent from the control room.');
        field.appendChild(empty);
      }
      for (const placed of layoutItems(items)) {
        const lineState = placed.item.type === 'task' ? placed.item.task.state : placed.item.state;
        let l = null;
        if (lineState !== 'idle') {
          l = svg('line', { x1: '50', y1: '45', x2: (placed.x * 100).toFixed(2), y2: (placed.y * 100).toFixed(2), class: lineState === 'needs' ? 'mk-line mk-line-waiting' : 'mk-line mk-line-tracking', 'data-line': lineState });
          lines.appendChild(l);
        }
        const b = nodeButton(placed.item);
        b.style.left = `${(placed.x * 100).toFixed(2)}%`;
        b.style.top = `${(placed.y * 100).toFixed(2)}%`;
        b.setAttribute('data-x', placed.x.toFixed(3)); // its point, which fitNodes may move it from
        field.appendChild(b);
        st.placed.push({ b, x: placed.x, y: placed.y, line: l });
      }
      fitNodes();

      // Cards: one per pane waiting on a prompt, most urgent first.
      while (cards.firstChild) cards.removeChild(cards.firstChild);
      for (const task of orderTasks(st.tasks)) {
        if (task.state !== 'needs') continue;
        if (task.prompt) { cards.appendChild(promptCard(task)); continue; }
        if (task.status !== 'attention') continue;
        // Waiting on Blue, but no menu Mako can read: say so, and offer only the pane.
        const c = h(doc, 'article', 'mk-card', null, { 'data-task': task.id, 'data-kind': 'unreadable' });
        c.appendChild(h(doc, 'h3', 'mk-card-title', task.title));
        c.appendChild(h(doc, 'p', 'mk-meta', 'This pane is waiting on you, but Mako couldn\'t read a menu it can answer (prompt-unreadable). Open the pane.'));
        const b = h(doc, 'button', 'mk-btn mk-btn-primary', 'Open pane', { type: 'button', 'data-action': 'openPane' });
        b.addEventListener('click', () => openPane(task.id));
        c.appendChild(b);
        cards.appendChild(c);
      }
      if (st.tasks.length && st.tasks.every((x) => x.status === 'unknown')) {
        cards.appendChild(h(doc, 'p', 'mk-meta mk-status-note', 'Pane status isn\'t reporting, so the stage can\'t show who needs you. Check "Claude status" in the control room\'s terminal bar.', { id: 'makoStatusNote' }));
      }
      const finished = Array.from(st.history.values()).filter((x) => x.state === 'exited');
      if (finished.length) cards.appendChild(h(doc, 'p', 'mk-meta mk-finished-line', `${finished.length} finished: ${finished.slice(-4).map((x) => x.title).join(', ')}`));
      renderRight();
      renderSuggest();
    }

    /**
     * S18: note every pane's state for the Activity list, without drawing anything: the app calls it
     * at each status change and on its timer, whether or not the brain tab is on screen, so a change
     * keeps the time it happened and none in between is lost. inputs: every open pane, as for
     * update(); their lines are not needed. The first note only sets the starting point.
     */
    function noteActivity(inputs) {
      const t = now();
      recordActivity((Array.isArray(inputs) ? inputs : []).map((p) => buildTask(p, t)).filter(Boolean), t);
    }
    function recordActivity(built, t) {
      if (st.noted) {
        const changes = activityChanges(st.noted, built, t);
        if (changes.length) {
          st.activity.push(...changes);
          // A silence stall takes the time its silence passed the limit, which can be before other lines.
          st.activity.sort((a, b) => a.at - b.at);
          if (st.activity.length > ACTIVITY_KEPT) st.activity.splice(0, st.activity.length - ACTIVITY_KEPT);
        }
      } else st.noted = new Map();
      const open = new Set();
      for (const b of built) { open.add(b.id); st.noted.set(b.id, { state: b.state, word: b.word, title: b.title, at: t }); }
      // A closed pane needs no memory: it was listed as closed, and if it comes back it is new.
      for (const id of st.noted.keys()) if (!open.has(id)) st.noted.delete(id);
    }

    function update(inputs) {
      const t = now();
      const built = (Array.isArray(inputs) ? inputs : []).map((p) => buildTask(p, t)).filter(Boolean);
      recordActivity(built, t);
      for (const b of built) st.history.set(b.id, b);
      // A pane that is gone entirely (closed) is finished: it leaves the stage, stays in history.
      const liveIds = new Set(built.map((b) => b.id));
      for (const [id, old] of st.history) if (!liveIds.has(id) && old.state !== 'exited') st.history.set(id, Object.assign({}, old, { state: 'exited', word: 'Closed' }));
      if (st.paused) return false;
      st.tasks = built.filter((b) => b.state !== 'exited');
      st.updatedAt = t;
      // An active find is searched again on every read; when its matches change (a pane that
      // prints the word was read after Blue typed it), the find line says so too (#876).
      // The comparison key holds each match's live state too, so a matching pane that closes
      // changes the line from "showing <title>" even when the matches stay the same.
      if (st.findQuery) {
        const hits = findTasks(Array.from(st.history.values()), st.findQuery);
        // A read refreshes the line and the hits, but moves the In-focus card only when nothing
        // is in focus or the pane in focus has closed: a pane that prints the word never takes
        // the focus from a node Blue clicked, so Interrupt or an answer can't reach the wrong
        // agent. Typing in the box and Enter still move it (find()).
        if (findKey(hits) !== st.findKey) {
          const focusOpen = !!st.focusId && st.tasks.some((t) => t.id === st.focusId);
          showFindHits(hits, !focusOpen);
        }
      }
      render();
      return true;
    }

    // The find line for an active find's hits, and (when moveFocus) the focus on the first live
    // match, with its folded group opened. Returns the live match shown, or null.
    function findKey(hits) {
      return hits.map((x) => `${x.id}:${st.tasks.some((t) => t.id === x.id) ? 'live' : 'gone'}`).join('\n');
    }
    function showFindHits(hits, moveFocus) {
      st.findHits = hits.map((x) => x.id);
      st.findKey = findKey(hits);
      const isLive = (x) => st.tasks.some((t) => t.id === x.id);
      let live = hits.find(isLive) || null;
      if (live && !moveFocus) {
        const onFocus = hits.find((x) => x.id === st.focusId && isLive(x));
        if (!onFocus) {
          // The focus stays where Blue put it, so the line names the match without "showing".
          findStatus.textContent = `${hits.length} found: ${live.title}; press Enter in the box to show it`;
          return live;
        }
        live = onFocus;
      }
      if (live) {
        if (moveFocus) {
          st.focusId = live.id;
          // Open the folded group that holds it.
          if (st.tasks.length > MAX_NODES && st.mode !== 'none') st.expanded = st.mode === 'repo' ? (live.repo || 'No repo') : (live.kind || 'shell');
        }
        findStatus.textContent = `${hits.length} found; showing ${live.title}`;
      } else if (hits.length) {
        findStatus.textContent = `${hits.length} found, all finished: ${hits[0].title}`;
      } else {
        findStatus.textContent = 'No task matches.';
      }
      return live;
    }

    // Typing searches as you go and keeps keyboard focus in the find box; Enter (or a caller passing
    // { focusNode: true }) moves focus to the first live match.
    function find(query, opts) {
      st.findQuery = str(query, 120);
      const hits = findTasks(Array.from(st.history.values()), st.findQuery);
      st.findHits = hits.map((x) => x.id);
      if (!st.findQuery) { st.findKey = ''; findStatus.textContent = ''; render(); return []; }
      const live = showFindHits(hits, true);
      render();
      const node = live ? field.querySelector(`[data-task="${live.id.replace(/[^A-Za-z0-9_-]/g, '')}"]`) : null;
      if (opts && opts.focusNode === true && node && typeof node.focus === 'function') node.focus();
      return hits.map((x) => x.id);
    }

    findBox.addEventListener('input', () => find(findBox.value));
    findBox.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { findBox.value = ''; find(''); }
      else if (e.key === 'Enter') { e.preventDefault(); find(findBox.value, { focusNode: true }); }
    });
    // Another view: the stage marks it (data-shark-view, for the styles and tests) and hands it to
    // app.js, which redraws the shark and saves it. A value not on the list is refused and the
    // select goes back.
    function setSharkView(value) {
      if (!SHARK_VIEWS.some((v) => v.value === value)) {
        viewSel.value = st.sharkView;
        log('[brain] REFUSED: that is not one of the stage views (bad-shark-view)\n');
        return false;
      }
      // app.js takes it first; only once it has does the stage show it, so a refused change leaves
      // the picker, the stage and what a later renderer start reads on the view still in force.
      if (typeof d.onSharkView === 'function') {
        try { d.onSharkView(value); } catch (e) {
          viewSel.value = st.sharkView;
          log(`[brain] REFUSED: the stage view did not change (shark-view-failed): ${str((e && e.message) || String(e), 200)}\n`);
          notice('The stage view did not change (shark-view-failed). Details in Logs.');
          return false;
        }
      }
      st.sharkView = value;
      viewSel.value = value;
      root.setAttribute('data-shark-view', value);
      return true;
    }
    viewSel.addEventListener('change', () => setSharkView(viewSel.value));
    groupSel.addEventListener('change', () => { st.mode = GROUP_MODES.includes(groupSel.value) ? groupSel.value : 'repo'; st.expanded = null; render(); });
    pauseBtn.addEventListener('click', () => {
      st.paused = !st.paused;
      if (st.paused) st.frozenAt = st.updatedAt; else st.frozenAt = null;
      st.frozenActivity = st.paused ? st.activity.slice() : null; // a paused view's list stays as it was
      // Pause freezes this view's motion too (the shark), never the agents.
      if (typeof d.onViewPaused === 'function') { try { d.onViewPaused(st.paused); } catch { log('[brain] the shark did not take the view\'s pause\n'); } }
      render();
    });

    render();
    return {
      update, find, setSharkView,
      sharkView: () => st.sharkView,
      focusFind: () => { findBox.focus(); if (typeof findBox.select === 'function') findBox.select(); },
      focusTask: (id) => { st.focusId = id; render(); },
      // The shark slot's words: Mako's own state (never a task's) and the shape file's load
      // result; an error is shown in the needs-you colour, with its reason.
      setShark: (info) => {
        const i = info || {};
        if (typeof i.state === 'string') sharkState.textContent = str(i.state, 20);
        if (typeof i.note === 'string') sharkNote.textContent = str(i.note, 160);
        sharkNote.className = i.error ? 'mk-meta mk-shark-note mk-shark-error' : 'mk-meta mk-shark-note';
      },
      // S81 (V4a, V4d): the marks each node shows, as Map(pane id -> words) from
      // brain-conversation.js's paneMarks and markWords. Anything else is refused (false) and the
      // marks are cleared, so a stale mark never stays on a node. A paused view keeps them for its
      // next redraw.
      setMarks: (marks) => {
        const next = new Map();
        const okWord = (w) => typeof w === 'string' && w.length > 0 && w.length <= 40;
        const valid = marks instanceof Map && Array.from(marks).every(([id, words]) => typeof id === 'string' && Array.isArray(words) && words.length <= 4 && words.every(okWord));
        if (valid) for (const [id, words] of marks) if (words.length) next.set(id, words.slice());
        const same = (a, b) => JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b));
        // Redraw only on a change: a redraw every refresh would keep moving keyboard focus.
        if (!same(next, st.marks)) { st.marks = next; if (!st.paused) render(); }
        return valid;
      },
      // S84: the job state lines for "Right now", as [{ text, error }] from knows-panel.js's
      // dailyLines. Anything else is refused (false) and shown as an error line, never dropped.
      setDaily: (lines) => {
        const valid = Array.isArray(lines) && lines.length > 0 && lines.length <= 6
          && lines.every((l) => l && typeof l.text === 'string' && l.text.length > 0 && l.text.length <= 400 && typeof l.error === 'boolean');
        const next = valid ? lines.map((l) => ({ text: l.text, error: l.error })) : [{ text: 'Brief and summary: state unreadable (daily-malformed).', error: true }];
        if (JSON.stringify(next) !== JSON.stringify(st.daily)) { st.daily = next; if (!st.paused && !st.focusId) render(); }
        return valid;
      },
      // S18: the right panel's brief, merges and Runner line (brain-right.js read). A malformed answer
      // is refused (false) and shown as an error in every section, never dropped.
      setRight: (data) => {
        const next = rightModel(data);
        const valid = next !== null;
        const shown = valid ? next : {
          brief: { state: 'error', reason: 'right-malformed', detail: '' },
          summary: { state: 'error', reason: 'right-malformed', detail: '' },
          merges: { ok: false, reason: 'right-malformed', total: 0, items: [], sources: {} },
          ready: { ok: false, at: null, total: 0, items: [], reason: 'right-malformed' },
          plan: { ok: false, total: 0, items: [], reason: 'right-malformed' },
          runner: { ok: false, at: null, reason: 'right-malformed' },
        };
        // A failed read with no numbers of its own (app.js's refusal when the read itself failed)
        // keeps the last numbers the Runner line had, with this failure and its time.
        const prev = st.right && st.right.runner;
        if (shown.runner && shown.runner.ok === false && shown.runner.pushesLastHour === undefined && prev && prev.pushesLastHour !== undefined) {
          shown.runner = Object.assign({}, prev, { ok: false, reason: shown.runner.reason, at: prev.at });
        }
        if (JSON.stringify(shown) !== JSON.stringify(st.right)) { st.right = shown; if (!st.paused) { if (st.focusId) renderSuggest(); else render(); } }
        return valid;
      },
      noteActivity,
      // S18: S11's usage read for Right now's bars (usageRows). Redrawn only when what it shows
      // changes (a window passing its reset time counts), so the 30-second read moves no focus.
      setUsage: (result) => {
        const next = usageRows(result === undefined ? { ok: false, reason: 'usage-read-failed' } : result, now());
        if (JSON.stringify(next) !== JSON.stringify(st.usage)) { st.usage = next; if (!st.paused && !st.focusId) render(); }
        return next;
      },
      // S18: the voice engine's status, for the brief's Read it aloud (true when it was this tab's read).
      setVoice: (v) => voiceStatus(v),
      state: () => ({ tasks: st.tasks.slice(), mode: st.mode, expanded: st.expanded, focusId: st.focusId, paused: st.paused, findHits: st.findHits.slice(), notice: st.notice, marks: new Map(st.marks), daily: st.daily ? st.daily.slice() : null, right: st.right, activity: st.activity.map((a) => Object.assign({}, a)), usage: st.usage }),
      root, sharkHost, convoLogHost, knowsHost, sharkClicked,
    };
  }

  // Exactly Ctrl+F: no Shift, Alt or Meta.
  function isFindChord(e) {
    return !!e && e.ctrlKey === true && !e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'f' || e.key === 'F' || e.code === 'KeyF');
  }

  return {
    prLinkFor, OPEN_PR_TEXT,
    STATE_ORDER, STATE_INFO, MAX_NODES, STALL_SILENCE_MS, STALL_FAILED_TRIES, GROUP_MODES, FROM_PANE_STATUS,
    mergeTrend, trendWords, TREND_DAYS,
    readPrompt, screenLines, promptSignature, allowOnceOption, widens, approves, keysForAction, buildTask, usageResetAt, nextStatus, orderTasks, mostUrgent, stageItems, layoutItems, packRow, fitWidth, NODE_GAP,
    findTasks, counts, focusState, focusTask, hoverLine, createBrainStage, isFindChord, rightModel, MERGES_SHOWN,
    SHARK_VIEWS, DEFAULT_SHARK_VIEW, normalizeSharkView, sharkViewShow, peekLines, PEEK_LINES, PEEK_LINE_CHARS, activityChanges, ACTIVITY_KEPT, ACTIVITY_SHOWN,
    usageRows, USAGE_WARN_PERCENT, USAGE_STALE_MS,
    planModel, inboxWords, suggestions,
    runnerWords, RUNNER_QUIET_MS,
    READY_SHOWN,
  };
});
