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
  const MAX_DETAIL_CHARS = 2000; // one line of a request on its card; a wide pane's line passes 200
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
    let questionCut = false;
    let qAt = -1;
    for (let i = start - 1; i >= 0 && i >= start - 6; i--) {
      const t = clean(recent[i]);
      if (t) { question = str(t, MAX_DETAIL_CHARS); questionCut = t.length > MAX_DETAIL_CHARS; qAt = i; break; }
    }
    // What the request is about: the lines above the question, back to the tool's header (Claude
    // Code draws "Bash command" or "● Bash(...)" and then the command). All of it is shown on the
    // card and is part of the signature, so two requests that differ only in their command differ.
    // `complete` says the header was found, nothing older was dropped, the prompt's top isn't cut off
    // and no line is too long for the card. It can't know of a line screenLines dropped as noise.
    // Every line above the question is read, back to the start of what the app holds for this
    // pane (it forgets a pane's lines each time the pane starts working again), with no stop at a
    // blank line. The TOPMOST header wins, so a command or description line that looks like a
    // header can only add lines to the card, never hide any. If older lines were dropped, a real
    // header may be among them, so the request is marked incomplete.
    const block = [];
    for (let i = 0; i < qAt; i++) { const t = clean(recent[i]); if (t) block.push(t); }
    let top = -1;
    for (let k = 0; k < block.length; k++) if (TOOL_HEADER.test(block[k])) { top = k; break; }
    // S74, from a real prompt: in a pane too low for it, Claude Code cuts the prompt's top off and
    // says "↑ 7 more lines" under the menu. The header is then gone, and a line of the command that
    // reads like one must not stand in for it. A line too long for the card is cut, so it counts too.
    const topCut = recent.slice(end + 1).some((l) => /^[\s│|]*↑ \d+ more lines?\b/.test(l));
    const shown = top >= 0 ? block.slice(top) : block.slice(-12);
    const complete = top >= 0 && !truncated && !topCut && !questionCut && shown.every((t) => t.length <= MAX_DETAIL_CHARS);
    const detail = shown.map((t) => str(t, MAX_DETAIL_CHARS));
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
   * A row is never joined onto a rule: the rule above Claude Code's input box fills the pane's whole
   * width, so on Windows xterm marks the row under it as wrapped (Mako main, 2026-12-28).
   * inputAt, only when Claude Code's input box is on screen: the index in lines of its "❯" line.
   */
  function screenLines(rows, opts) {
    const o = opts || {};
    if (typeof o.isChrome !== 'function') throw refusal('chrome-filter-missing');
    const max = Number.isInteger(o.max) && o.max > 0 ? o.max : MAX_PROMPT_LINES;
    const joined = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const text = row && typeof row.text === 'string' ? row.text : '';
      if (row && row.wrapped === true && joined.length && !CLAUDE_RULE.test(joined[joined.length - 1])) joined[joined.length - 1] += text;
      else joined.push(text);
    }
    const box = claudeInputBox(joined);
    let inputAt = -1;
    const lines = [];
    for (let i = 0; i < joined.length; i++) {
      const text = joined[i].replace(/^[│┃]\s?|\s?[│┃]$/g, '').trimEnd();
      if (i === box) inputAt = lines.length;
      if (!o.isChrome(text)) lines.push(text);
    }
    const truncated = o.cutAbove === true || lines.length > max;
    const cut = Math.max(0, lines.length - max);
    const out = { lines: cut ? lines.slice(cut) : lines, truncated };
    if (inputAt >= cut) out.inputAt = inputAt - cut;
    return out;
  }
  // Claude Code draws the line Blue types in as a box: a full-width rule, "❯" at the left edge with
  // whatever is in it (nothing, a grey hint or suggestion, typed words, over one row or more), and
  // a second rule, with its footer or a list of any length under that. A renamed session's name sits in the upper
  // rule ("──── my-task ─"). A question or permission request REPLACES the box with its menu, whose
  // "❯" is indented. Returns the row of the last box's "❯", or -1: none, or something that came
  // after it (another "❯", a reply, "esc to cancel") shows it is an old copy.
  const CLAUDE_RULE = /^─{2,}(?:.*─)?\s*$/;
  const AFTER_BOX = /^[\s│|]*[❯›]|^[●⏺]|\besc to cancel\b/i;
  function claudeInputBox(rows) {
    let close = -1; // the nearest rule below
    for (let i = rows.length - 1; i > 0; i--) {
      if (CLAUDE_RULE.test(rows[i])) { close = i; continue; }
      if (close >= 0 && /^❯/.test(rows[i]) && CLAUDE_RULE.test(rows[i - 1])) return i;
      if (AFTER_BOX.test(rows[i])) return -1;
    }
    return -1;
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

  // What a waiting pane asks, for Snooze only (never for sending an answer): the prompt readPrompt
  // read, or, for a menu it refuses (Claude's real question menu has a description line under each
  // choice), every line above its choice 1 (two requests that differ only in their command differ, as
  // in readPrompt's detail) and the choices, without the cursor, which Blue may move. A running
  // tool's clock ("· 12s", "(1m 4s") and Claude's spinner line are left out: they change by themselves.
  // '' when there is no numbered menu either; the snooze then holds for the pane's one wait.
  function waitKey(prompt, lines) {
    if (prompt) return promptSignature(prompt);
    const all = Array.isArray(lines) ? lines.map((l) => String(l == null ? '' : l)) : [];
    const choice = (l) => { const m = /^[\s│|]*(?:[❯›>]\s*)?([1-9])[.)]\s+(.+?)[\s│|]*$/.exec(l); return m ? [Number(m[1]), m[2]] : null; };
    let first = -1;
    for (let i = all.length - 1; i >= 0; i--) { const c = choice(all[i]); if (c && c[0] === 1) { first = i; break; } }
    if (first < 0) return '';
    const still = (l) => l.trim().replace(/([·(]\s*)(?:\d+[hm] ?)*\d+s\b/g, '$1');
    const above = all.slice(0, first).filter((l) => l.trim() && !/^[✻✶✳✢✽·*]\s/.test(l)).map(still);
    // The choices and everything under them (their descriptions), without the cursor.
    const menu = all.slice(first).filter((l) => l.trim()).map((l) => still(l.replace(/^[\s│|]*[❯›>]?\s*/, '')));
    return JSON.stringify([above, menu]);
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
    // approves a command. allowOnceOption stays for a follow-up; bringing it back is Blue's decision
    // (issue #320), and needs those dropped lines solved first.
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

  // Audit fix (b): a real Claude pane's last lines are its own frame, not what the agent said: the
  // input box (screenLines' inputAt) with the footer under it, and above it the spinner line
  // ("✻ Working… (7s", "✻ Churned for 0s · done"), with a tip or a to-do list under that. Claude
  // indents everything it says or draws "●" first, so a spinner glyph at the left edge is its frame.
  const CLAUDE_STATUS = /^[✻✶✳✢✽·*]\s+(?:[^…]*…(?:\s|$)|\S+ for \d)/;
  const CLAUDE_BULLET = /^[●⏺]\s+/;
  const CLAUDE_KEY_HINT = /^\s+\(ctrl\+/; // "(ctrl+b twice to run in background)" under a running command
  const CLAUDE_SIDE_HINT = /^\s{16,}\S/; // a hint set to the right just above the box ("◐ medium · /effort")
  /**
   * The pane's latest line, as the stage and Ctrl+F show it: the last line with text. In a Claude
   * pane (inputAt: where screenLines found its input box) it is the last line above that frame,
   * without the reply's "●", so it is what the agent said.
   */
  function latestLine(lines, inputAt) {
    const all = Array.isArray(lines) ? lines.map((l) => (typeof l === 'string' ? l : '')) : [];
    const claude = Number.isInteger(inputAt) && inputAt >= 0 && inputAt < all.length;
    let i = claude ? inputAt - 1 : all.length - 1;
    // The spinner line of this turn: the first one going up, before any reply or prompt of Blue's.
    if (claude) for (let k = i; k >= 0 && !/^[●⏺❯]/.test(all[k]); k--) if (CLAUDE_STATUS.test(all[k])) { i = k - 1; break; }
    // With no spinner line under the reply, a hint set to the right may sit just above the box's rule.
    if (claude && i === inputAt - 1) {
      while (i >= 0 && (!all[i].trim() || CLAUDE_RULE.test(all[i]))) i--;
      if (i >= 0 && CLAUDE_SIDE_HINT.test(all[i])) i--;
    }
    for (; i >= 0; i--) {
      if (claude && (CLAUDE_RULE.test(all[i]) || CLAUDE_STATUS.test(all[i]) || CLAUDE_KEY_HINT.test(all[i]))) continue;
      const l = str(all[i], 200).trim();
      if (l) return claude ? l.replace(CLAUDE_BULLET, '') : l;
    }
    return '';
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
   * afterEnd, afterEndFrom: nextStatus's mark that this attention came straight after a turn
   *   ended (or on an idle pane). With no menu read and Claude's input box on screen (inputAt,
   *   from screenLines), it is Claude Code's idle reminder: the pane keeps "Turn ended" (or "Queued"), and
   *   afterEndSince (the turn's end, when the app knows it) as its time, never "Needs you".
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
    const lines = Array.isArray(p.lines) ? p.lines : [];
    task.latest = latestLine(lines, p.inputAt);
    let state = mapped;
    if (mapped === 'needs' && p.status === 'attention') {
      // With Claude's input box on screen no menu is live, so none is read: a numbered list typed in
      // the box, or in a message Blue already sent, is never one.
      const boxed = Number.isInteger(p.inputAt);
      task.prompt = boxed ? null : readPrompt(lines, { truncated: p.linesTruncated === true });
      // A real question or permission prompt replaces Claude's input box with its menu, so any
      // screen without the box (a menu readPrompt refuses, a shell, nothing read) still needs
      // Blue. What is in the box doesn't matter: a grey hint, suggested text or typed words.
      if (boxed && p.afterEnd === true) {
        state = p.afterEndFrom === 'idle' ? 'idle' : 'ended';
        task.state = state; task.word = STATE_INFO[state].word;
        if (state === 'ended' && p.receiptOutcome === 'failed') { task.word = 'Failed'; task.receiptFailed = true; }
        const endedAt = num(p.afterEndSince);
        if (endedAt !== null) { task.since = endedAt; task.waitingMin = minutes(t - endedAt); }
      }
    }
    if (p.held === true && state !== 'needs') { task.state = 'held'; task.word = STATE_INFO.held.word; }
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
    if (task.state === 'needs') task.waitKey = `${task.status} ${p.status === 'attention' ? waitKey(task.prompt, lines) : ''}`;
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
    const next = { state, reason, staleFrom };
    // Audit fix (b): Claude Code sends its `Notification` hook about a minute after a turn ends
    // with no input, and the status protocol can't tell that idle reminder from a question
    // (docs/NEEDS-YOU-ALERTS.md). An attention that comes straight after a turn ended (or on a new
    // pane nobody has typed to) is marked, so buildTask can check the screen for a real menu.
    if (state === 'attention' && prev && (prev.state === 'turn ended' || prev.state === 'idle')) {
      next.afterEnd = true;
      next.afterEndFrom = prev.state;
    }
    return next;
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

  // S81 (docs/COMPOSER-V1.md V7): a node that turns red pulses once. The stage draws its nodes anew
  // at every read, so the start of each pulse is kept here (pane id -> time) and a node drawn in the
  // middle of one goes on from there; an entry lives as long as its pane stays red (a status Mako
  // can't read for a while ends no wait), so a red node never pulses twice for the same wait. PULSE_MS is the length in styles.css (mk-node-pulse).
  const PULSE_MS = 1200;
  function startPulses(pulses, tasks, t) {
    for (const x of tasks) if (x.state === 'needs' && !pulses.has(x.id)) pulses.set(x.id, t);
  }
  function endPulses(pulses, tasks) {
    const waits = new Set(tasks.filter((x) => x.state === 'needs' || x.status === 'unknown').map((x) => x.id));
    for (const id of pulses.keys()) if (!waits.has(id)) pulses.delete(id);
  }
  // How far into its pulse a node is, in ms: the newest of its panes (a folded group has several),
  // or null when none is pulsing.
  function pulseAge(pulses, ids, t) {
    const ages = ids.filter((id) => pulses.has(id)).map((id) => t - pulses.get(id)).filter((a) => a >= 0 && a < PULSE_MS);
    return ages.length ? Math.min(...ages) : null;
  }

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
   *         verdict(paneId) -> string (optional: the finished card's line about its PR; '' for none),
   *         onOpenPane(paneId), onViewPaused(paused), onShark(event) (S82: opens "What Mako knows"),
   *         sharkView (the saved SHARK_VIEWS value), onSharkView(value) (Blue picked another one),
   *         onOpenReadyPr(number) (optional: a "Ready to merge" row opens that PR on GitHub) }
   * Returns { update(inputs, { onScreen }), find(query), focusFind(), focusTask(id), state() }.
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
  // The PR of a pane's own branch: { ok: true, pr, wt, at } or { ok: false, reason, at? }.
  function panePr(input) {
    const { worktree, repo, worktrees, worktreesListed, prs, prsNote, readAt } = input || {};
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
    return { ok: true, pr, wt, at };
  }
  function prLinkFor(input) {
    const found = panePr(input);
    if (!found.ok) return found;
    const { pr } = found;
    const { githubUrl } = input;
    const base = typeof githubUrl === 'string' ? githubUrl.trim().replace(/\/+$/, '') : '';
    if (!GITHUB_REPO_URL.test(base)) return { ok: false, reason: 'no-github-link' };
    return { ok: true, url: `${base}/pull/${pr.number}`, number: pr.number };
  }

  // S18 (brief 4.4): the finished card's READY TO MERGE or NOT READY line, from the same two lists as
  // Open PR. Those lists hold no reviews and no checks, so the card never says READY TO MERGE itself:
  // for a PR marked ready it names where Blue reads that. A pane that can have no PR gets no line
  // (Open PR says why); lists that were not read say so, never "no PR". Two inputs more than Open PR:
  // branch, the one the card shows (an agent of a project that is not selected now keeps it, so it
  // gets a line), and agentsFailed, true when the last agent refresh failed.
  const NO_VERDICT = Object.freeze(['no-folder', 'main-folder', 'no-repo-selected', 'not-agent-folder', 'no-branch']);
  function prVerdict(input) {
    const found = panePr(input);
    // The time Mako got the list, not GitHub's: main's caches can hold it for up to about 20 minutes.
    const at = found.at ? ` (list Mako last got at ${found.at}, up to about 20 minutes behind GitHub)` : '';
    if (!found.ok) {
      // A shell in another project's own folder shows main or master: no PR of its own either.
      if (input.branch && !/^(?:main|master)$/.test(input.branch) && (found.reason === 'not-agent-folder' || found.reason === 'no-repo-selected')) {
        return 'PR not known. This agent is not in the agent list of the project selected at the top; if it belongs to another project, select that one.';
      }
      if (NO_VERDICT.includes(found.reason)) return '';
      if (found.reason === 'prs-not-read' && input.agentsFailed === true) return `PR not known. ${OPEN_PR_TEXT['agents-not-read']}`;
      return found.reason === 'no-pr' ? `NOT READY: no PR on its branch${at}.` : `PR not known. ${OPEN_PR_TEXT[found.reason]}`;
    }
    const { pr, wt } = found;
    const name = `PR #${pr.number}`;
    // A short list still has the merged PRs (git's), so a newer open one may be missing from it.
    if (pr.state !== 'OPEN' && typeof input.prsNote === 'string' && input.prsNote) {
      return `PR not known. The last one Mako knows is ${name} (${pr.state === 'MERGED' ? 'merged' : 'closed'}), but its PR list is incomplete: see the agent list's note.`;
    }
    if (pr.state === 'MERGED') {
      return pr.headRefOid && wt.head && pr.headRefOid !== wt.head
        ? `${name} is merged, but this agent's folder is on another commit now${at}.` : `${name} is merged${at}.`;
    }
    if (pr.state !== 'OPEN') return `NOT READY: ${name} was closed without a merge${at}.`;
    if (pr.isDraft !== false) return `NOT READY: ${name} is ${pr.isDraft === true ? 'still a draft' : 'open, but Mako can\'t tell if it is a draft'}${at}.`;
    return `${name} is marked ready on GitHub${at}. Its TLDR says whether it is READY TO MERGE.`;
  }

  // S18: the right panel's helpers.
  const MERGES_SHOWN = 5;
  const READY_SHOWN = MERGES_SHOWN; // S18: the marked-ready list shows as many before "Show all"
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const pad2 = (n) => String(n).padStart(2, '0');
  function localDay(ms) { const t = new Date(ms); return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`; }
  function shortDay(iso) { const t = new Date(iso); return Number.isFinite(t.getTime()) ? `${DAYS[t.getDay()]} ${t.getDate()}` : 'date unknown'; }
  function shortTime(iso) { const t = new Date(iso); return Number.isFinite(t.getTime()) ? `${pad2(t.getHours())}:${pad2(t.getMinutes())}` : 'at an unknown time'; }
  const textOk = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const linesOk = (v, max) => Array.isArray(v) && v.length <= max && v.every((l) => textOk(l, 400));
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const RAN_AT_RE = /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/;
  const BRIEF_AT_MIN = 7 * 60 + 30; // daily-notes.js writes the brief at 7:30, local time
  // "7:30 AM", the way Blue reads a clock.
  function clock12(h, m) { return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`; }
  // A local "YYYY-MM-DD HH:MM" -> ms.
  function localMs(stamp) {
    const [y, mo, dd, hh, mm] = stamp.split(/[- :]/).map(Number);
    return new Date(y, mo - 1, dd, hh, mm).getTime();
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
  function rightModel(data) {
    if (!data || data.ok !== true || !data.brief || !data.merges) return null;
    const b = data.brief;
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
    return { brief, merges, ready };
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
      pulses: new Map(), // S81 (V7): pane id -> when its red node began its one pulse
      tasks: [], history: new Map(), mode: 'repo', expanded: null, focusId: null, paused: false,
      updatedAt: null, frozenAt: null, findQuery: '', findHits: [], findKey: '', notice: '', spent: new Map(),
      marks: new Map(), // S81: pane id -> the words its node shows from the Composer log (V4a, V4d)
      daily: null, // S84: the brief's and summary's state lines, [{ text, error }] (setDaily)
      right: null, // S18: the brief's words and this week's merges (setRight, from brain-right.js)
      briefOpen: false, mergesOpen: false, readyOpen: false, // S18: the "show the rest" toggles, kept across redraws
      // S18: the Activity list's entries (activityChanges), and what was last noted of each pane (null
      // until the first note). Its own record, not the stage's: it runs while the tab is hidden too.
      activity: [], noted: null, activityOpen: false,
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
    for (const [id, label] of [['inbox', 'Inbox'], ['running', 'Running'], ['output', 'Output']]) {
      const b = h(doc, 'div', 'mk-flow-item', null, { 'data-flow': id });
      b.appendChild(h(doc, 'p', 'mk-overline', label));
      flow[id] = h(doc, 'p', 'mk-numeral', '0');
      b.appendChild(flow[id]);
      strip.appendChild(b);
    }

    // Conversation and message box
    const convo = h(doc, 'section', 'mk-convo', null, { id: 'makoConvo', 'aria-label': 'Conversation' });
    // S81: the drawn conversation from the Composer's event log (brain-conversation.js renderEntries).
    const convoLogHost = h(doc, 'div', 'mk-convo-history', null, { id: 'makoConvoLog' });
    const cards = h(doc, 'div', 'mk-convo-cards', null, { id: 'makoConvoCards' });
    const convoNote = h(doc, 'p', 'mk-meta', 'Mako\'s own replies and plan cards come with the conductor, a later step; the morning brief is in the right panel. Questions and permission requests from your panes show here now.');
    const box = h(doc, 'form', 'mk-message-box', null, { id: 'makoMessageBox', 'aria-label': 'Message box' });
    const chips = h(doc, 'div', 'mk-chips');
    for (const label of ['Repo: auto', 'Tier: auto', 'Model: auto']) chips.appendChild(h(doc, 'span', 'mk-chip mk-chip-mode', label));
    const input = h(doc, 'textarea', 'mk-message-input', null, { id: 'makoMessageInput', rows: '2', placeholder: 'Talk to Mako, or give it a job', 'aria-label': 'Message to Mako' });
    const send = h(doc, 'button', 'mk-btn mk-btn-primary', 'Send', { type: 'submit', id: 'makoMessageSend' });
    send.disabled = true;
    send.setAttribute('title', 'Mako, the conductor, answers here once it is built. Until then answer a card, or type in the pane.');
    const sendNote = h(doc, 'p', 'mk-meta', 'Sending waits for the conductor, a later step. Answer a card above, or open the pane.', { id: 'makoMessageNote' });
    box.appendChild(chips);
    box.appendChild(input);
    box.appendChild(send);
    box.appendChild(sendNote);
    box.addEventListener('submit', (e) => { e.preventDefault(); });
    convo.appendChild(convoLogHost);
    convo.appendChild(cards);
    convo.appendChild(convoNote);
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

    // A finished card's verdict line (prVerdict). A fault there costs the line, never the card.
    function withVerdict(task, shown) {
      if (shown.state !== 'finished' || typeof d.verdict !== 'function') return shown;
      let verdict = 'PR not known: Mako failed to work it out. See Logs.';
      try { verdict = d.verdict(task.id); st.verdictLogged = false; } catch (e) {
        const kind = String((e && e.name) || 'error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'error';
        if (!st.verdictLogged) log(`[brain] REFUSED: the finished card's READY TO MERGE line for ${str(task.id, 60)} could not be worked out (verdict-failed: ${kind})\n`);
        st.verdictLogged = true;
      }
      return Object.assign(shown, { verdict });
    }

    function openPane(id) {
      try { d.onOpenPane(id); } catch (e) { notice(`Could not open the pane: ${e && typeof e.kind === 'string' && /^[a-z0-9-]{1,40}$/.test(e.kind) ? e.kind : 'open-failed'}.`); }
    }

    // S18 (brief 4.2): a folded repo carries its emblem from the rail: same letter, same colour. The
    // node's words already name the repo, so the letter is drawn by the style sheet from data-letter
    // and is not read out. d.emblem(repoName) -> { letter, slot (1 to 8) } or null, optional; without a
    // usable one the node stays as it is.
    function addEmblem(b, repoName) {
      if (typeof d.emblem !== 'function') return;
      let e = null;
      try { e = d.emblem(repoName); } catch (err) {
        if (!st.emblemLogged) log(`[brain] REFUSED: a folded repo's emblem could not be worked out (emblem-failed: ${String((err && err.name) || 'error').replace(/[^A-Za-z]/g, '').slice(0, 40) || 'error'})\n`);
        st.emblemLogged = true;
      }
      if (!e) return;
      if (!Number.isInteger(e.slot) || e.slot < 1 || e.slot > 8 || !str(e.letter, 2)) {
        if (!st.emblemLogged) log('[brain] REFUSED: a folded repo\'s emblem has no letter or no known colour (emblem-bad-value)\n');
        st.emblemLogged = true;
        return;
      }
      b.className += ' mk-node-with-emblem';
      b.appendChild(h(doc, 'span', `mk-node-emblem mk-emblem-${e.slot}`, null, { 'aria-hidden': 'true', 'data-letter': str(e.letter, 2) }));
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
        if (item.mode === 'repo') addEmblem(b, label);
        // A folded group still says that a task inside it carries a mark, so none is hidden.
        const marked = (item.ids || []).filter((id) => (st.marks.get(id) || []).length).length;
        if (marked) b.appendChild(h(doc, 'span', 'mk-node-mark', `${marked} marked`, { 'data-marks': String(marked) }));
        b.addEventListener('click', () => { st.expanded = st.expanded === label ? null : label; render(); });
        return b;
      }
      const t = item.task;
      const cls = `mk-node mk-node-${t.state}${t.stalled ? ' mk-node-stalled' : ''}${st.findHits.includes(t.id) ? ' mk-node-hit' : ''}${st.focusId === t.id ? ' mk-node-focus' : ''}`;
      const b = h(doc, 'button', cls, null, { type: 'button', 'data-task': t.id, 'data-state': t.state, title: hoverLine(t) });
      b.appendChild(h(doc, 'span', 'mk-node-dot', null, { 'aria-hidden': 'true' }));
      b.appendChild(h(doc, 'span', 'mk-node-label', `${t.title} · ${t.holder}`));
      b.appendChild(h(doc, 'span', 'mk-node-sub', `${t.word} · waiting ${t.waitingMin} min`));
      const until = snoozedUntil(t);
      if (until !== null) b.appendChild(h(doc, 'span', 'mk-node-mark mk-node-snoozed', `Snoozed until ${clock(until)}`, { 'data-snoozed': 'true' }));
      const words = st.marks.get(t.id) || [];
      if (words.length) b.appendChild(h(doc, 'span', 'mk-node-mark', words.join(' · '), { 'data-marks': String(words.length) }));
      b.addEventListener('click', () => { st.focusId = t.id; render(); });
      return b;
    }

    // S18 (brief 4.4): Snooze on the In-focus card of a pane that waits on Blue. Its card leaves the
    // conversation column for SNOOZE_MIN minutes; the pane still waits, nothing is sent to it, its
    // node stays on the stage marked "snoozed until ...", and the right panel's "Waiting on you"
    // list still names it. The snooze lasts only for that one question (waitKey): it ends when the
    // time is up, when the pane asks something else or stops waiting, or when it is closed. A menu
    // Mako can't read for an answer can be snoozed too: nothing is sent, and the column names every
    // snoozed card in one line, so a folded group or a long list never hides one. A request Mako
    // read as a permission has no Snooze (brief 4.4), and one that shows up under a snooze ends it.
    const SNOOZE_MIN = 15;
    const snoozes = new Map(); // pane id -> { since, sig, until }
    function canSnooze(task) { return !!task && task.state === 'needs' && !(task.prompt && task.prompt.kind === 'permission'); }
    function snoozedUntil(task) {
      const s = snoozes.get(task.id);
      if (!s) return null;
      if (!canSnooze(task) || s.since !== task.since || s.sig !== task.waitKey || now() >= s.until) return null;
      return s.until;
    }
    function snoozeTask(id) {
      const task = taskById(id);
      if (!task) { notice('Not snoozed: that task is no longer on the stage (not-on-stage).'); render(); return { ok: false, reason: 'not-on-stage' }; }
      // Checked against the pane as last reported (st.history keeps updating while the view is
      // paused), so an out-of-date card never snoozes a question the pane no longer asks.
      const cur = st.history.get(id);
      const sig = task.waitKey;
      if (!canSnooze(task) || !canSnooze(cur) || cur.since !== task.since || cur.waitKey !== sig) {
        notice('Not snoozed: that pane no longer waits on you with this question, or it asks for a permission (not-waiting).');
        render();
        return { ok: false, reason: 'not-waiting' };
      }
      dropEndedSnoozes();
      const until = now() + SNOOZE_MIN * 60000;
      snoozes.set(id, { since: task.since, sig, until });
      if (st.focusId === id) st.focusId = null;
      notice(task.status === 'attention'
        ? `Snoozed ${task.title} until ${clock(until)}: the pane still waits; its card comes back then, or sooner if it asks something else.`
        : `Marked ${task.title} snoozed until ${clock(until)}: it still waits on you, and the mark goes then, or sooner if the pane moves on.`);
      render();
      return { ok: true, until };
    }
    // A snooze ends for good once its pane, as last reported, no longer asks that same question
    // (or its time is up): dropped at every update and whenever a new snooze is set, so a pane
    // that asks something else and then the snoozed question again shows its card (Codex's P2 on
    // 59a5df5), and the map stays as small as the questions on the stage.
    function dropEndedSnoozes() {
      for (const [id] of snoozes) {
        const cur = st.history.get(id);
        if (!cur || snoozedUntil(cur) === null) snoozes.delete(id);
      }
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
    // brief's scroll positions are kept across a redraw.
    let briefRestEl = null;
    let briefRestScroll = 0;
    // S18: the Peek box keeps Blue's scroll across a redraw too; it opens, and Read again shows, at
    // the newest line (st.peekPin), and a box scrolled to its end stays at the end as lines arrive.
    let peekEl = null;
    function renderRight() {
      const panelScroll = right.scrollTop || 0;
      briefRestScroll = briefRestEl ? (briefRestEl.scrollTop || 0) : 0;
      briefRestEl = null;
      const peekWas = peekEl ? { top: peekEl.scrollTop || 0, atEnd: (peekEl.scrollTop || 0) + (peekEl.clientHeight || 0) >= (peekEl.scrollHeight || 0) - 2 } : null;
      peekEl = null;
      while (right.firstChild) right.removeChild(right.firstChild);
      try { drawRight(); } finally {
        right.scrollTop = panelScroll;
        if (briefRestEl) briefRestEl.scrollTop = briefRestScroll;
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
          card = d.inFocus.buildInFocusCard(doc, withVerdict(task, focusTask(task, now())), {
            deny: (_t, _a, e) => (isBlueClick(e) ? act('deny', task.id, sig) : refuseNotBlue()),
            answer: (_t, answerId, e) => (isBlueClick(e) ? act('answer', task.id, sig, answerId) : refuseNotBlue()),
            // S18: Snooze sends nothing to the pane, so any click may set it (snoozeTask above).
            snooze: () => snoozeTask(task.id),
            // #836: Interrupt sends Esc, so it takes Blue's own click too, like the control room's (#833).
            interrupt: (_t, _a, e) => (isBlueClick(e) ? act('interrupt', task.id, '') : refuseNotBlue('interrupt')),
            openPane: () => openPane(task.id),
            terminal: () => openPane(task.id),
            // S18: Peek reads the pane now (readPane), shows its last lines, and sends nothing.
            peek: () => { st.peekId = st.peekId === task.id ? null : task.id; st.peekLogged = false; st.peekPin = true; render(); },
            backToRightNow: () => { st.focusId = null; render(); },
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
          const until = snoozedUntil(t);
          const b = h(doc, 'button', 'mk-side-item', `${t.title} · ${t.waitingMin} min${until === null ? '' : ` · snoozed until ${clock(until)}`}`, { type: 'button', 'data-task': t.id });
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
      renderMerges();
      right.appendChild(h(doc, 'p', 'mk-meta', 'Usage and its reset time are in the top bar.'));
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
      const drawn = [];
      for (const [y, row] of rows) {
        row.sort((a, b) => a.x - b.x);
        // Issue #873 (the E2E check on #883): a row wider than the stage never overlaps. Each of its
        // nodes is narrowed to an equal share of the stage (fitWidth; the label is cut with an
        // ellipsis and the full title stays in the tooltip), so each node's centre is its own and a
        // click there reaches it. The narrowing is undone first, so a wider stage gets it back.
        for (const p of row) { p.b.style.maxWidth = ''; p.b.className = p.b.className.replace(' mk-node-no-room', ' mk-node-with-emblem'); }
        const measure = () => row.map((p) => ({ w: p.b.offsetWidth || 0, h: p.b.offsetHeight || 0 }));
        let sizes = measure();
        if (sizes.reduce((a, z) => a + z.w, 0) + (row.length - 1) * NODE_GAP > W) {
          const fit = fitWidth(row.length, W, NODE_GAP);
          for (const p of row) {
            p.b.style.maxWidth = `${fit}px`;
            // No room for the emblem and the repo's whole name and count: the words stay.
            const words = p.b.querySelector('.mk-node-label');
            if (words && words.scrollWidth > words.clientWidth) p.b.className = p.b.className.replace(' mk-node-with-emblem', ' mk-node-no-room');
          }
          sizes = measure();
        }
        const lefts = packRow(row.map((p, i) => ({ c: p.x * W, w: sizes[i].w })), W, NODE_GAP);
        const tops = sizes.map(({ h }) => Math.min(Math.max(0, y * H - h / 2), Math.max(0, H - h)));
        drawn.push({ y, row, sizes, lefts, tops });
      }
      // Issue #1212: in a small window a node lay over the Mako button, so a click on the button's
      // middle opened the agent. Where one would, the rows are packed again above the button, by
      // the same rule as the nodes of a row (packRow, top to bottom instead of left to right): each
      // moves only as far as it must, and the most urgent stays on top. offsetLeft leaves out the
      // button's CSS centring (translateX(-50%)), so half its width comes off here.
      const bw = shark.offsetWidth || 0;
      const bl = (shark.offsetLeft || 0) - bw / 2;
      const room = (shark.offsetTop || 0) - NODE_GAP;
      const overButton = ({ sizes, lefts, tops }) => sizes.some(({ w, h }, i) => lefts[i] < bl + bw && bl < lefts[i] + w && tops[i] + h > shark.offsetTop);
      if (bw > 0 && room > 0 && drawn.some(overButton)) {
        drawn.sort((a, b) => a.y - b.y);
        const high = drawn.map(({ sizes }) => Math.max(...sizes.map((z) => z.h)));
        const at = packRow(drawn.map(({ y }, i) => ({ c: y * H, w: high[i] })), room, NODE_GAP);
        drawn.forEach((d, i) => { d.tops = d.sizes.map(({ h }) => at[i] + (high[i] - h) / 2); });
      }
      for (const { row, sizes, lefts, tops } of drawn) {
        row.forEach((p, i) => {
          const { w, h } = sizes[i];
          p.b.style.left = `${((lefts[i] / W) * 100).toFixed(2)}%`;
          p.b.style.top = `${((tops[i] / H) * 100).toFixed(2)}%`;
          p.b.style.transform = 'none';
          if (p.line) {
            p.line.setAttribute('x2', ((((lefts[i] + w / 2) / W) * 100).toFixed(2)));
            p.line.setAttribute('y2', ((((tops[i] + h / 2) / H) * 100).toFixed(2)));
          }
        });
      }
    }
    // The button too: it grows when the shark's note gets longer, between two draws of the nodes.
    if (typeof ResizeObserver === 'function') { const again = new ResizeObserver(() => fitNodes()); again.observe(field); again.observe(shark); }

    function draw() {
      const t = now();
      // Live line and counts
      if (st.paused) liveLine.textContent = `Paused · last updated ${st.frozenAt ? clock(st.frozenAt) : 'never'}`;
      else liveLine.textContent = st.updatedAt === null ? 'Live · waiting for the first update' : `Live · updated ${Math.max(0, Math.round((t - st.updatedAt) / 1000))} seconds ago`;
      pauseBtn.textContent = st.paused ? 'Resume' : 'Pause';
      pauseBtn.setAttribute('aria-pressed', st.paused ? 'true' : 'false');
      const c = counts(st.tasks);
      countsLine.textContent = `Waiting on you ${c.waiting} · On agents ${c.onAgents} · Ready ${c.ready}`;
      flow.inbox.textContent = String(c.queued);
      flow.running.textContent = String(c.onAgents + c.waiting);
      flow.output.textContent = String(c.ready);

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
        // A paused view stands still: a pulse left on its node would play again at each return to the tab.
        const age = st.paused || lineState !== 'needs' ? null : pulseAge(st.pulses, placed.item.type === 'task' ? [placed.item.task.id] : placed.item.ids, t);
        if (age !== null) { b.className += ' mk-node-pulse'; b.style.animationDelay = `-${Math.round(age)}ms`; }
        b.style.left = `${(placed.x * 100).toFixed(2)}%`;
        b.style.top = `${(placed.y * 100).toFixed(2)}%`;
        b.setAttribute('data-x', placed.x.toFixed(3)); // its point, which fitNodes may move it from
        field.appendChild(b);
        st.placed.push({ b, x: placed.x, y: placed.y, line: l });
      }
      fitNodes();

      // Cards: one per pane waiting on a prompt, most urgent first.
      while (cards.firstChild) cards.removeChild(cards.firstChild);
      const snoozedNow = [];
      for (const task of orderTasks(st.tasks)) {
        if (task.state !== 'needs') continue;
        if (snoozedUntil(task) !== null) { snoozedNow.push(task); continue; }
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
      if (snoozedNow.length) cards.appendChild(h(doc, 'p', 'mk-meta mk-snoozed-line', `${snoozedNow.length} card${snoozedNow.length === 1 ? '' : 's'} snoozed: ${snoozedNow.map((x) => `${x.title} until ${clock(snoozedUntil(x))}`).join(', ')}`, { id: 'makoSnoozedLine' }));
      if (st.tasks.length && st.tasks.every((x) => x.status === 'unknown')) {
        cards.appendChild(h(doc, 'p', 'mk-meta mk-status-note', 'Pane status isn\'t reporting, so the stage can\'t show who needs you. Check "Claude status" in the control room\'s terminal bar.', { id: 'makoStatusNote' }));
      }
      const finished = Array.from(st.history.values()).filter((x) => x.state === 'exited');
      if (finished.length) cards.appendChild(h(doc, 'p', 'mk-meta mk-finished-line', `${finished.length} finished: ${finished.slice(-4).map((x) => x.title).join(', ')}`));
      renderRight();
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
      endPulses(st.pulses, built); // also with the tab hidden, so a new wait pulses when Blue is back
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

    // opts.onScreen false: drawn while Blue can't see the stage, so no pulse starts (S81, V7).
    function update(inputs, opts) {
      const t = now();
      const built = (Array.isArray(inputs) ? inputs : []).map((p) => buildTask(p, t)).filter(Boolean);
      recordActivity(built, t);
      for (const b of built) st.history.set(b.id, b);
      endNobody(built);
      // A pane that is gone entirely (closed) is finished: it leaves the stage, stays in history.
      const liveIds = new Set(built.map((b) => b.id));
      for (const [id, old] of st.history) if (!liveIds.has(id) && old.state !== 'exited') st.history.set(id, Object.assign({}, old, { state: 'exited', word: 'Closed' }));
      // Checked while the view is paused too: the history above still updates then.
      dropEndedSnoozes();
      if (st.paused) return false;
      st.tasks = built.filter((b) => b.state !== 'exited');
      st.updatedAt = t;
      if (!opts || opts.onScreen !== false) startPulses(st.pulses, st.tasks, t);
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
    // The key of the folded group a task is in, as stageItems groups it.
    function groupOf(x) { return st.mode === 'repo' ? (x.repo || 'No repo') : (x.kind || 'shell'); }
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
          if (st.tasks.length > MAX_NODES && st.mode !== 'none') st.expanded = groupOf(live);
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

    /**
     * V7 (docs/COMPOSER-V1.md): "the jump key goes to the oldest red node". Shows the first red node
     * in the stage's own order (orderTasks: the oldest status first), with its In-focus card, and puts
     * the keyboard on it; from a red node that is already in focus it goes on to the next, and round
     * again. Red is a pane that asks, has failed or has stalled. Nothing is sent to a pane.
     * Returns the pane id, or null when there is no red node here or the view is frozen (its nodes
     * may be out of date, so the app goes to the pane instead).
     */
    function jumpToRed() {
      if (st.paused) return null;
      const red = orderTasks(st.tasks).filter((x) => x.state === 'needs');
      if (!red.length) return null;
      const next = red[(red.findIndex((x) => x.id === st.focusId) + 1) % red.length];
      st.focusId = next.id;
      if (st.tasks.length > MAX_NODES && st.mode !== 'none') st.expanded = groupOf(next);
      render();
      const node = Array.from(field.querySelectorAll('.mk-node')).find((n) => n.getAttribute('data-task') === next.id);
      if (node) node.focus();
      else notice('The agent is in focus, but its node could not take the keyboard (node-missing).');
      return next.id;
    }
    // Does the stage know that this agent asks nothing: "Turn ended" or "Queued"? False when its
    // status is unknown, which the stage draws in the same place as "Queued".
    function asksNothing(id) {
      const x = st.tasks.find((t) => t.id === id);
      return !!x && x.status !== 'unknown' && (x.state === 'ended' || x.state === 'idle');
    }
    // What F8 says when it finds nobody. sure: false when the stage may be out of date. Both are
    // statements about now, so update() takes them down once they no longer hold.
    const NOBODY_WAITS = 'Nothing is waiting on you.';
    function sayNobodyWaits(sure) {
      notice(sure ? NOBODY_WAITS : `No pane is asking you anything, but ${st.paused ? 'this view is paused: press Resume' : 'the stage could not update: see Logs'} to check for stalled or failed agents.`);
      st.nobody = st.notice;
    }
    function endNobody(tasks) {
      if (!st.nobody) return;
      // On a frozen view the line speaks of panes that ask, so a failed or stalled one leaves it up.
      if (tasks.some((x) => x.state === 'needs' && (!st.paused || (x.status !== 'failed' && !x.stalled))) || (st.nobody !== NOBODY_WAITS && !st.paused)) {
        if (findStatus.textContent === st.nobody) findStatus.textContent = '';
        st.nobody = '';
      }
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
      jumpToRed, asksNothing, sayNobodyWaits,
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
      // S18: the right panel's brief and merges (brain-right.js read). A malformed answer is refused
      // (false) and shown as an error in both sections, never dropped.
      setRight: (data) => {
        const next = rightModel(data);
        const valid = next !== null;
        const shown = valid ? next : {
          brief: { state: 'error', reason: 'right-malformed', detail: '' },
          merges: { ok: false, reason: 'right-malformed', total: 0, items: [], sources: {} },
          ready: { ok: false, at: null, total: 0, items: [], reason: 'right-malformed' },
        };
        if (JSON.stringify(shown) !== JSON.stringify(st.right)) { st.right = shown; if (!st.paused && !st.focusId) render(); }
        return valid;
      },
      noteActivity,
      state: () => ({ tasks: st.tasks.slice(), mode: st.mode, expanded: st.expanded, focusId: st.focusId, paused: st.paused, findHits: st.findHits.slice(), notice: st.notice, marks: new Map(st.marks), daily: st.daily ? st.daily.slice() : null, right: st.right, activity: st.activity.map((a) => Object.assign({}, a)) }),
      root, sharkHost, convoLogHost, knowsHost, sharkClicked,
    };
  }

  // Exactly Ctrl+F: no Shift, Alt or Meta.
  function isFindChord(e) {
    return !!e && e.ctrlKey === true && !e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'f' || e.key === 'F' || e.code === 'KeyF');
  }

  return {
    prLinkFor, OPEN_PR_TEXT, latestLine,
    STATE_ORDER, STATE_INFO, MAX_NODES, STALL_SILENCE_MS, STALL_FAILED_TRIES, GROUP_MODES, FROM_PANE_STATUS,
    mergeTrend, trendWords, TREND_DAYS, prVerdict,
    readPrompt, screenLines, promptSignature, allowOnceOption, widens, approves, keysForAction, buildTask, usageResetAt, nextStatus, orderTasks, mostUrgent, stageItems, layoutItems, packRow, fitWidth, NODE_GAP,
    findTasks, counts, focusState, focusTask, hoverLine, createBrainStage, isFindChord, rightModel, MERGES_SHOWN,
    SHARK_VIEWS, DEFAULT_SHARK_VIEW, normalizeSharkView, sharkViewShow, peekLines, PEEK_LINES, PEEK_LINE_CHARS, activityChanges, ACTIVITY_KEPT, ACTIVITY_SHOWN,
    READY_SHOWN, PULSE_MS,
  };
});
