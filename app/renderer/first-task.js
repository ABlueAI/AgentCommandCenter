((global) => {
  'use strict';
  // S100 (a): the Task typed in New agent is sent to the agent as its first message, once, after
  // Claude Code is ready for input. It goes in as typing does: xterm's paste, so main's one
  // `pty-write` check (app/main.js) applies. If it can't be sent, the pane says why and keeps the text.
  //
  // Ready is read from the pane's real screen, as the switch to auto mode does
  // (permission-mode-switch.js, whose screen readers this uses): the input box between its two rules,
  // no dialog. A question first (trust this folder) is Blue's to answer: nothing is typed into it, and
  // the wait has no end while it shows.
  //
  // The pane is a PowerShell that stays open after Claude Code ends, so text sent at the wrong moment
  // could reach a shell. Two guards: a shell prompt on screen ends the send, and Enter is pressed only
  // after the Task is seen INSIDE Claude Code's input box, so text that landed in a shell is never run.
  //
  // Once: the text is pasted at most one time. Only Enter is pressed again, once, while the Task still
  // sits in the box. Blue's own typing wins: after the box is up, any input of his ends the send.
  // IIFE: classic <script> files share one global scope.

  const LIMITS = Object.freeze({
    readyMs: 120000,  // the input box must appear within this, time with a question on screen not counted
    settleMs: 800,    // quiet time with the box up (and the auto-mode switch over) before the paste
    answerMs: 5000,   // the box must show the Task, and then let it go, within this
    waitNoteMs: 1500, // a question on screen this long is shown as "waiting"
    tickMs: 100,
  });
  const ENTER = '\r';
  // Windows PowerShell's and cmd's own prompt at the end of the screen: Claude Code has ended.
  const SHELL_PROMPT = /^\s*(PS [^>]*>|[A-Za-z]:\\[^>]*>)/;
  const squash = (s) => String(s).replace(/\s+/g, '');

  // Why this text can't go in as a message, or null. Claude Code reads a first !, /, # or & as a
  // command (! runs it in a shell), and a last \ turns Enter into a new line.
  function textProblem(text) {
    if (typeof text !== 'string' || !text.trim()) return 'there is no Task text';
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return 'it holds a line break or a control character';
    if (/^\s*[!/#&]/.test(text)) return `it starts with ${text.trim()[0]}, which Claude Code reads as a command, not a message`;
    if (/\\\s*$/.test(text)) return 'it ends with \\, which Claude Code reads as "new line", not "send"';
    return null;
  }

  // What is in the input box (its text between the two rules, with no spaces), or null with no closed box.
  function boxText(screen, lines) {
    const at = screen.promptLine(lines);
    if (at < 0) return null;
    for (let i = at + 1; i < lines.length; i += 1) {
      if (screen.isRule(lines[i])) return squash(lines.slice(at, i).join('')).replace(/^❯/, '');
    }
    return null;
  }

  // The same prompt as the last thing on screen, wrapped over a narrow pane's rows (a long worktree
  // path): every row but the last is full, so they are equally long (one less if a space was trimmed).
  const WRAPPED_PROMPT = /^\s*(PS )?[A-Za-z]:\\[^>]*>\s*$/;
  const MAX_PROMPT_ROWS = 12;
  function wrappedPrompt(lines) {
    let end = lines.length - 1;
    while (end >= 0 && !lines[end].trim()) end -= 1;
    for (let i = end - 1; i >= 0 && end - i < MAX_PROMPT_ROWS; i -= 1) {
      const full = lines.slice(i, end).map((l) => l.length);
      const width = Math.max(...full);
      if (full.some((n) => n < width - 1) || lines[end].length > width) return false;
      if (WRAPPED_PROMPT.test(lines.slice(i, end + 1).join(''))) return true;
    }
    return false;
  }

  // A shell prompt under the input box, or as the last line on a screen with no box.
  function shellShown(screen, lines) {
    const at = screen.promptLine(lines);
    if (at >= 0) return lines.slice(at + 1).some((l) => SHELL_PROMPT.test(l)) || wrappedPrompt(lines.slice(at + 1));
    const last = lines.filter((l) => l.trim()).pop();
    return (!!last && SHELL_PROMPT.test(last)) || wrappedPrompt(lines);
  }

  /**
   * createFirstTask(deps) -> { start(), noteUserInput(), stop(reason), state() }
   * deps: { text, screen, readLines, paste, write, isBusy, isPaused, onWait, onDone, ... }
   *   screen     permission-mode-switch.js's { promptLine, isRule, dialogShown, promptReady }
   *   readLines  () => the visible screen as an array of strings
   *   paste      (text) => pastes into this pane; write(data) => sends keys to it
   *   isBusy     () => true while the switch to auto mode is still pressing keys
   *   isPaused   () => true while Pause all is on
   *   onWait     (true | false) a question on screen holds the Task / no longer does
   *   onDone     ({ ok, reason, typed }) once; typed: the text may already be in the pane
   */
  function createFirstTask(deps) {
    const d = deps || {};
    const limits = Object.assign({}, LIMITS, d.limits || {});
    const now = d.now || (() => Date.now());
    const setTick = d.setInterval || ((fn, ms) => setInterval(fn, ms));
    const clearTick = d.clearInterval || ((h) => clearInterval(h));
    const wanted = squash(d.text);
    let phase = 'idle';   // idle -> waiting -> settling -> typed -> entered -> done
    let timer = null;
    let last = 0;         // when the previous tick ran
    let waited = 0;       // time waited for the box, without the time a question showed
    let since = 0;        // when the current step began
    let asked = 0;        // how long a question has been on screen
    let waiting = false;  // onWait(true) was sent
    let shellTicks = 0;
    let enters = 0;

    const typed = () => phase === 'typed' || phase === 'entered';
    function finish(ok, reason) {
      if (phase === 'done') return;
      const wasTyped = typed();
      phase = 'done';
      if (timer !== null) { clearTick(timer); timer = null; }
      if (waiting) { waiting = false; d.onWait(false); }
      d.onDone({ ok, reason: reason || null, typed: wasTyped });
    }
    function paused() { try { return d.isPaused() !== false; } catch { return true; } }
    function send(fn, value) {
      try { fn(value); return true; } catch { finish(false, 'the text could not be sent to the pane'); return false; }
    }
    function pressEnter(t) {
      if (paused()) { finish(false, 'Pause all came on before Mako pressed Enter'); return; }
      enters += 1; since = t; phase = 'entered';
      send(d.write, ENTER);
    }

    function tick() {
      if (phase === 'done' || phase === 'idle') return;
      let lines;
      try { lines = d.readLines().map((x) => String(x)); }
      catch { finish(false, "the pane's screen could not be read"); return; }
      const t = now();
      const step = Math.max(0, t - last);
      last = t;
      // Two reads in a row, so a half-drawn screen isn't taken for a shell.
      shellTicks = shellShown(d.screen, lines) ? shellTicks + 1 : 0;
      if (shellTicks >= 2) { finish(false, 'Claude Code is not running in the pane any more (a shell prompt shows)'); return; }

      if (phase === 'waiting' || phase === 'settling') {
        const dialog = d.screen.dialogShown(lines);
        asked = dialog ? asked + step : 0;
        if (!waiting && asked >= limits.waitNoteMs) { waiting = true; d.onWait(true); }
        if (waiting && !dialog) { waiting = false; d.onWait(false); }
        if (shellTicks > 0 || !d.screen.promptReady(lines) || boxText(d.screen, lines) === null) {
          phase = 'waiting';
          if (!dialog) waited += step;
          if (waited >= limits.readyMs) finish(false, `Claude Code's input box didn't appear within ${Math.round(limits.readyMs / 1000)} s`);
          return;
        }
        if (phase === 'waiting' || d.isBusy()) { phase = 'settling'; since = t; return; }
        if (t - since < limits.settleMs) return;
        if (paused()) { finish(false, 'Pause all is on'); return; }
        if (!send(d.paste, d.text)) return;
        phase = 'typed'; since = t;
        return;
      }

      const box = boxText(d.screen, lines);
      const holds = box !== null && box.includes(wanted);
      const ready = d.screen.promptReady(lines);
      if (phase === 'typed') {
        if (holds && ready) pressEnter(t);
        else if (t - since >= limits.answerMs) finish(false, "the pane's input box didn't show it after Mako typed it, so Mako didn't press Enter");
        return;
      }
      // entered: the box let the Task go, or a question about it replaced the box.
      if ((box !== null && !holds) || (box === null && d.screen.dialogShown(lines))) { finish(true); return; }
      if (t - since < limits.answerMs) return;
      if (holds && ready && enters < 2) { pressEnter(t); return; }
      finish(false, 'Enter did not send it');
    }

    return {
      start() {
        if (phase !== 'idle') return;
        phase = 'waiting';
        const problem = textProblem(d.text);
        if (problem) { finish(false, problem); return; }
        last = now();
        timer = setTick(tick, limits.tickMs);
      },
      // Blue typed, pasted or dictated in the pane. While the box isn't up yet, his keys answer a
      // start-up question, so the Task still goes in afterwards.
      noteUserInput() {
        if (phase === 'settling' || typed()) finish(false, 'you typed in the pane first, so Mako stopped');
      },
      stop(reason) { if (phase !== 'idle') finish(false, reason); },
      tick,
      state: () => phase,
    };
  }

  const WAIT_TEXT = 'Your Task is waiting: answer the question in this pane, then Mako sends it.';
  function describeFailure(r) {
    return `Your Task was not sent: ${r.reason}.${r.typed ? ' It may already be in the pane, so look there before you paste it.' : ''}`;
  }

  /**
   * The line between a pane's header and its terminal: why the Task wasn't sent, the Task itself, a
   * Copy button and a close button; or, while a question holds it, only that it is waiting. All text
   * goes in as textContent. opts: { message, text, onCopy } (onCopy left out: no buttons). Replaces
   * an earlier line. Returns the element.
   */
  function showBar(doc, pane, opts) {
    clearBar(pane);
    const make = (tag, cls, text) => { const n = doc.createElement(tag); n.className = cls; n.textContent = text; return n; };
    const bar = make('div', 'first-task-bar', '');
    bar.setAttribute('role', 'status');
    bar.appendChild(make('span', 'first-task-message', opts.message));
    bar.appendChild(make('span', 'first-task-text', opts.text));
    if (opts.onCopy) {
      const copy = make('button', 'ghost small-btn first-task-copy', 'Copy Task');
      copy.onclick = () => opts.onCopy(copy);
      const close = make('button', 'ghost small-btn first-task-close', 'Close');
      close.onclick = () => clearBar(pane);
      bar.appendChild(copy);
      bar.appendChild(close);
    }
    pane.insertBefore(bar, pane.querySelector('.term-body'));
    return bar;
  }
  function clearBar(pane) {
    const old = pane.querySelector('.first-task-bar');
    if (old) old.remove();
  }

  const api = { LIMITS, WAIT_TEXT, createFirstTask, describeFailure, textProblem, showBar, clearBar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccFirstTask = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
