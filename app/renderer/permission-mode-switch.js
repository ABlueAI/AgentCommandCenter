((global) => {
  'use strict';
  // #510: put a Claude pane in the permission mode its authority level names, after it starts.
  //
  // Every Claude pane runs with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (AGENTS.md "Security rules"), and
  // with it Claude Code ignores --permission-mode and starts in default mode ("Permission mode forced
  // to default"). Switching after the start works, with the scrub still on: Shift+Tab cycles default,
  // accept edits, plan, auto, and back to default, which 2.1.339 shows as "manual mode on" (verified
  // on Claude Code 2.1.339, Windows, 2026-12-08, by starting it in a PTY the way a pane does). So once
  // the pane's prompt is up, this presses Shift+Tab, as Blue did by hand, until the status line under
  // the prompt shows the mode main chose for the pane, and stops at once when it does. The scrub stays
  // on: nothing here touches the environment.
  //
  // Which panes, and which mode: only the mode main returned from pty-start for this pane (main's own
  // table in app/authority-level.js: plan, acceptEdits or auto, and only for an unfenced Claude pane).
  // The renderer never picks the mode itself.
  //
  // It reads the pane's real screen (xterm's buffer, through `readLines`), not the raw output, because
  // Claude Code redraws only the cells that changed: the raw stream reads "shift+tab o cycle".
  //
  // It never fails silently. Every outcome is reported once through `onDone`: switched, already in
  // the mode, or not switched with a reason (the prompt never appeared, the pane didn't answer a
  // press, the mode never came round, the screen couldn't be read, Blue typed in the pane first, or
  // the pane closed or its process exited).
  // IIFE: classic <script> files share one global scope.

  const SHIFT_TAB = '\x1b[Z';
  // What the status line under the prompt says in each mode (Claude Code 2.1.339).
  const MODE_TEXT = Object.freeze([
    ['auto', /\bauto mode on\b/i],
    ['acceptEdits', /\baccept edits on\b/i],
    ['plan', /\bplan mode on\b/i],
    ['default', /\bmanual mode on\b/i],
    ['bypassPermissions', /\bbypass permissions on\b/i],
  ]);
  const TARGETS = Object.freeze(new Set(['plan', 'acceptEdits', 'auto']));
  const MODE_NAME = Object.freeze({
    auto: 'auto mode', acceptEdits: 'accept edits', plan: 'plan mode', default: 'default mode',
    bypassPermissions: 'bypass permissions',
  });

  const LIMITS = Object.freeze({
    readyMs: 120000,   // Claude Code's prompt must appear within this (a first start can be slow)
    settleMs: 800,     // quiet time after the prompt appears, before the first press
    answerMs: 5000,    // a press must change the status line within this
    maxPresses: 4,     // one full cycle; the furthest target (auto) takes 3
    tickMs: 100,
  });

  const RULE = /^\s*─{20,}\s*$/;
  // The input box's mark: ❯, or > where Claude Code takes the terminal for one that can't draw it, as on
  // GitHub's Windows machines (2.1.346, #1154). A > counts only at the very start of the line, where the
  // box draws it: a quote or a diff in the conversation is indented.
  const PROMPT = /^(\s*❯|>)(\s|$)/;
  // A dialog (trust this folder, a numbered choice, a selection list) uses the same mark; never press
  // into one. 2.1.339's trust dialog is "❯ No, exit / Yes, I trust this folder / Enter to confirm · Esc to
  // cancel" (seen 2026-12-08 in a never-trusted folder).
  const DIALOG = /^\s*[❯>]\s*\d+\.|\btrust (the files in )?this folder\b|\bEnter to confirm\b|\bEsc to cancel\b/i;

  // Where the prompt line is: the last line with the box's mark drawn just under a horizontal rule (the input box), or -1.
  function promptLine(lines) {
    for (let i = lines.length - 1; i > 0; i -= 1) {
      if (PROMPT.test(lines[i]) && RULE.test(lines[i - 1])) return i;
    }
    return -1;
  }

  // How many lines under the input box's closing rule the status lines take (2.1.339: a usage line,
  // then the mode line).
  const STATUS_LINES = 3;

  // The mode the status line shows, read only from the few lines just under the input box's closing
  // rule, so text in the conversation, or text an agent prints inside a dialog, can't be taken for
  // it. null when no mode line is shown (Claude Code shows none in default mode until the mode is
  // cycled) or the input box isn't closed by a rule.
  function modeOnScreen(lines) {
    const at = promptLine(lines);
    if (at < 0) return null;
    let close = -1;
    for (let i = at + 1; i < lines.length; i += 1) {
      if (RULE.test(lines[i])) { close = i; break; }
    }
    if (close < 0) return null;
    for (let i = close + 1; i <= close + STATUS_LINES && i < lines.length; i += 1) {
      for (const [mode, re] of MODE_TEXT) if (re.test(lines[i])) return mode;
    }
    return null;
  }

  // A line that starts a conversation entry: an assistant reply or tool call (●) or a tool's result (⎿).
  const CONVERSATION = /^\s*[●⎿]/;

  // The lines that are not resumed-pane history: everything after the last conversation entry above the
  // input box (or, with no input box on screen, after the last entry anywhere). With no entry at all
  // (a first start), the whole screen.
  function liveLines(lines) {
    const at = promptLine(lines);
    let lastEntry = -1;
    for (let i = at >= 0 ? at - 2 : lines.length - 1; i >= 0; i -= 1) {
      if (CONVERSATION.test(lines[i])) { lastEntry = i; break; }
    }
    return lines.slice(lastEntry + 1);
  }

  // The input box is up and no dialog shows. In a resumed pane, the lines down to the last conversation
  // entry above the input box are history: a numbered message there ("❯ 1. Fix the tests") or a reply
  // line that says "Esc to cancel" must not hold the switch back (#515, Codex's finding). Everything
  // after that entry is checked, the input box and what is under it included, because a live dialog
  // (a tool-permission prompt, for one) is drawn after the conversation, and whether Claude Code keeps
  // the input box on screen under it is not verified. So a reply's own later lines still hold the switch
  // when they read like a dialog; that ends in a visible "High ⚠", never a key pressed into a dialog.
  // With no conversation entry above the box (a first start), the whole screen is checked.
  function promptReady(lines) {
    if (promptLine(lines) < 0) return false;
    return !liveLines(lines).some((l) => DIALOG.test(l));
  }

  /**
   * createPermissionModeSwitch(deps) -> { start(), noteUserInput(), noteExit(), state() }
   * deps: { target, readLines, write, onDone, setInterval, clearInterval, now, limits }
   *   target     'plan' | 'acceptEdits' | 'auto' (main's choice for this pane); anything else is
   *              refused at once through onDone
   *   readLines  () => the visible screen as an array of strings
   *   write      (data) => sends keys to this pane's PTY
   *   onDone     ({ ok, target, mode, presses, reason }) once, at the end
   */
  function createPermissionModeSwitch(deps) {
    const d = deps || {};
    const limits = Object.assign({}, LIMITS, d.limits || {});
    const now = d.now || (() => Date.now());
    const setTick = d.setInterval || ((fn, ms) => setInterval(fn, ms));
    const clearTick = d.clearInterval || ((h) => clearInterval(h));
    const target = d.target;
    let phase = 'idle';      // idle -> waiting -> settling -> pressing -> done
    let timer = null;
    let startedAt = 0;
    let since = 0;           // when the current phase step began
    let presses = 0;
    let lastMode = null;

    // The screen, or null after ending the switch when it can't be read: never guessed from an empty one.
    function read() {
      let l;
      try { l = d.readLines(); }
      catch (error) {
        const name = String((error && error.name) || 'Error').replace(/[^\w ]/g, '').slice(0, 40);
        finish(false, lastMode, `the pane's screen could not be read (${name})`);
        return null;
      }
      if (!Array.isArray(l)) { finish(false, lastMode, "the pane's screen could not be read (not a list of lines)"); return null; }
      return l.map((x) => String(x));
    }

    function finish(ok, mode, reason) {
      if (phase === 'done') return;
      phase = 'done';
      if (timer !== null) { clearTick(timer); timer = null; }
      d.onDone({ ok, target, mode: mode || null, presses, reason: reason || null });
    }

    function press() {
      presses += 1;
      since = now();
      try { d.write(SHIFT_TAB); }
      catch { finish(false, lastMode, 'the key could not be sent to the pane'); }
    }

    function tick() {
      if (phase === 'done' || phase === 'idle') return;
      const lines = read();
      if (lines === null) return;
      const t = now();
      if (phase === 'waiting') {
        if (promptReady(lines)) { phase = 'settling'; since = t; return; }
        if (t - startedAt >= limits.readyMs) {
          // #596: dialog-like text still on screen when the wait runs out (a real dialog, or a reply's later lines;
          // resumed-pane history is not counted, as promptReady doesn't) is the likelier
          // cause than a prompt that never came, and the reason says which, so Blue knows what to look at.
          const secs = Math.round(limits.readyMs / 1000);
          finish(false, null, liveLines(lines).some((l) => DIALOG.test(l))
            ? `Claude Code's prompt didn't appear within ${secs} s: dialog-like text was still on screen (a dialog may be open), so no key was pressed`
            : `Claude Code's prompt didn't appear within ${secs} s`);
        }
        return;
      }
      if (phase === 'settling') {
        if (!promptReady(lines)) { phase = 'waiting'; return; }
        if (t - since < limits.settleMs) return;
        lastMode = modeOnScreen(lines) || 'default';
        if (lastMode === target) { finish(true, lastMode, null); return; }
        phase = 'pressing';
        press();
        return;
      }
      // pressing: wait for the status line to change, then stop at the target or press again. Only
      // while the input box is up with no dialog on screen: a dialog that opens mid-switch (a tool
      // permission, a numbered choice) gets no key, and the switch fails on the answer wait below. A
      // screen with no mode line counts as no change, so a redraw that drops it causes no extra press.
      const mode = promptReady(lines) ? modeOnScreen(lines) : null;
      if (mode !== null && mode !== lastMode) {
        lastMode = mode;
        if (mode === target) { finish(true, mode, null); return; }
        if (mode === 'bypassPermissions') { finish(false, mode, 'the pane reached bypass permissions, which Mako never uses; stopped'); return; }
        if (presses >= limits.maxPresses) { finish(false, mode, `${MODE_NAME[target]} didn't come round in ${presses} presses`); return; }
        press();
        return;
      }
      if (t - since >= limits.answerMs) finish(false, lastMode, `the pane didn't answer Shift+Tab within ${Math.round(limits.answerMs / 1000)} s (a dialog may be open, or Mako refused the key: any refusal is in the Logs tab above)`);
    }

    return {
      start() {
        if (phase !== 'idle') return;
        if (!TARGETS.has(target)) { phase = 'waiting'; finish(false, null, 'no mode to switch to'); return; }
        phase = 'waiting';
        startedAt = now();
        timer = setTick(tick, limits.tickMs);
      },
      // Blue typed, pasted, paused or interrupted in the pane: his input wins, so stop and say so.
      // Not while still waiting for the prompt: nothing has been pressed yet, and a start-up dialog
      // (trust this folder) can only be answered with a key, after which the switch goes on.
      noteUserInput() {
        if (phase === 'settling' || phase === 'pressing') {
          finish(false, lastMode, 'you typed in the pane first, so Mako stopped');
        }
      },
      // The pane closed, or its process exited: `reason` says which (fixed text from app.js).
      noteExit(reason) {
        if (phase !== 'done' && phase !== 'idle') finish(false, lastMode, typeof reason === 'string' && reason ? reason : 'the pane closed');
      },
      tick,
      state() { return { phase, presses, mode: lastMode }; },
    };
  }

  // The Logs-tab line for an outcome (fixed text plus main's mode names; nothing from the pane).
  function describeResult(r) {
    const want = MODE_NAME[r && r.target] || 'its mode';
    if (r && r.ok) {
      return r.presses === 0
        ? `[authority] The pane started in ${want}.\n`
        : `[authority] Mako switched the pane to ${want} (${r.presses} Shift+Tab press${r.presses === 1 ? '' : 'es'}); the env scrub stays on.\n`;
    }
    const now = r && r.mode ? `; it is in ${MODE_NAME[r.mode] || r.mode}` : '';
    return `[authority] Mako could NOT put the pane in ${want}: ${(r && r.reason) || 'unknown reason'}${now}. Press Shift+Tab in the pane yourself.\n`;
  }

  const api = { SHIFT_TAB, LIMITS, MODE_NAME, createPermissionModeSwitch, describeResult, modeOnScreen, promptReady };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPermissionModeSwitch = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
