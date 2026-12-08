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
  // press, the mode never came round, Blue typed in the pane first, or the pane closed).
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
  const PROMPT = /^\s*❯(\s|$)/;
  // A start-up dialog (trust this folder, a numbered choice) also uses ❯; never press into one.
  const DIALOG = /^\s*❯\s*\d+\.|\btrust (the files in )?this folder\b/i;

  // Where the prompt line is: the last ❯ line drawn just under a horizontal rule (the input box), or -1.
  function promptLine(lines) {
    for (let i = lines.length - 1; i > 0; i -= 1) {
      if (PROMPT.test(lines[i]) && RULE.test(lines[i - 1])) return i;
    }
    return -1;
  }

  // The mode the status line shows, read only from the lines under the prompt, so text in the
  // conversation can't be taken for it. null when no mode line is shown (Claude Code shows none in
  // default mode until the mode is cycled).
  function modeOnScreen(lines) {
    const at = promptLine(lines);
    if (at < 0) return null;
    for (let i = lines.length - 1; i > at; i -= 1) {
      for (const [mode, re] of MODE_TEXT) if (re.test(lines[i])) return mode;
    }
    return null;
  }

  function promptReady(lines) {
    if (promptLine(lines) < 0) return false;
    return !lines.some((l) => DIALOG.test(l));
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

    function read() {
      try { const l = d.readLines(); return Array.isArray(l) ? l.map((x) => String(x)) : []; }
      catch { return []; }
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
      const t = now();
      if (phase === 'waiting') {
        if (promptReady(lines)) { phase = 'settling'; since = t; return; }
        if (t - startedAt >= limits.readyMs) finish(false, null, `Claude Code's prompt didn't appear within ${Math.round(limits.readyMs / 1000)} s`);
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
      // pressing: wait for the status line to change, then stop at the target or press again.
      const mode = modeOnScreen(lines) || (promptReady(lines) ? 'default' : null);
      if (mode !== null && mode !== lastMode) {
        lastMode = mode;
        if (mode === target) { finish(true, mode, null); return; }
        if (mode === 'bypassPermissions') { finish(false, mode, 'the pane reached bypass permissions, which Mako never uses; stopped'); return; }
        if (presses >= limits.maxPresses) { finish(false, mode, `${MODE_NAME[target]} didn't come round in ${presses} presses`); return; }
        press();
        return;
      }
      if (t - since >= limits.answerMs) finish(false, lastMode, `the pane didn't answer Shift+Tab within ${Math.round(limits.answerMs / 1000)} s`);
    }

    return {
      start() {
        if (phase !== 'idle') return;
        if (!TARGETS.has(target)) { phase = 'waiting'; finish(false, null, 'no mode to switch to'); return; }
        phase = 'waiting';
        startedAt = now();
        timer = setTick(tick, limits.tickMs);
      },
      // Blue typed in the pane: his keys win, so stop and say so.
      noteUserInput() {
        if (phase === 'waiting' || phase === 'settling' || phase === 'pressing') {
          finish(false, lastMode, 'you typed in the pane first, so Mako stopped');
        }
      },
      noteExit() {
        if (phase !== 'done' && phase !== 'idle') finish(false, lastMode, 'the pane closed');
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
