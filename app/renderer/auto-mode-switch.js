((global) => {
  'use strict';
  // #510: switch a Claude pane to the mode its authority level asks for, AFTER launch, with the env
  // scrub still on.
  //
  // Mako runs every Claude pane with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (AGENTS.md "Security
  // rules"). With it, Claude Code ignores `--permission-mode` and starts in its default mode, which
  // 2.1.339 shows as "⏸ manual mode on" (verified 2026-12-08, docs/AUTHORITY-LEVELS.md). Shift+Tab
  // then cycles manual -> accept edits -> plan -> auto -> manual, and the scrub stays on. This module
  // does what Blue did by hand: it presses Shift+Tab (`ESC [ Z`) until the pane's status line shows
  // the target mode, one press at a time, re-reading the screen after each, and stops at once when
  // it does. Nothing here sets the scrub to 0.
  //
  // WHAT IT READS. The pane's rendered screen (xterm's buffer), not the raw byte stream: Claude
  // Code's renderer rewrites only the cells that changed, so the words "auto mode on" need not arrive
  // together in one write (seen on 2.1.339: "(shift+tab \x1b[30Go cycle)"). Only the status line
  // counts: a row below the input box's bottom rule that STARTS with a mode indicator. Conversation
  // text sits above the input box, so it can't be mistaken for it.
  //
  // WHEN IT PRESSES. Only while the status line is on screen, the same reading has held for
  // STABLE_POLLS polls, and no dialog is in the bottom rows. A permission dialog hides the status
  // line ("Do you want to proceed?"), and Shift+Tab must never be a keystroke inside a dialog, so the
  // screen is read again immediately before every press. Bounded: at most MAX_PRESSES presses, and
  // at most READY_TIMEOUT_MS waiting for the status line and PRESS_TIMEOUT_MS per press. Any failure
  // ends with a visible result (the caller shows it on the pane header and in Logs); there is no
  // silent fallback and no retry after the result.
  //
  // Pure: the screen reader, the writer, the timers and the clock are injected. Classic script in the
  // renderer (window.ccAutoModeSwitch); module.exports for node tests.

  const SHIFT_TAB = '\x1b[Z';
  // Main's permission-mode names (app/authority-level.js) a pane may be switched to. Minimum's
  // `plan` is not one: issue #510 keeps Minimum as it is (its edit tools are denied).
  const TARGETS = Object.freeze(['auto', 'acceptEdits']);
  const MODE_TEXT = Object.freeze({
    default: 'manual', acceptEdits: 'accept edits', plan: 'plan', auto: 'auto', bypassPermissions: 'bypass permissions',
  });
  // The status line's indicator, at the start of the row (after spaces and the mode glyph). 2.1.339
  // shows "⏸ manual mode on · ? for shortcuts", "⏵⏵ accept edits on (shift+tab to cycle)",
  // "⏸ plan mode on (shift+tab to cycle)" and "⏵⏵ auto mode on (shift+tab to cycle)".
  const STATUS_RE = /^\s*(?:[⏸⏵▶►‖]+\s*)?(manual mode on|default mode on|accept edits on|plan mode on|auto mode on|bypass permissions on)\b/i;
  const STATUS_MODE = Object.freeze({
    'manual mode on': 'default', 'default mode on': 'default', 'accept edits on': 'acceptEdits',
    'plan mode on': 'plan', 'auto mode on': 'auto', 'bypass permissions on': 'bypassPermissions',
  });
  // The input box's bottom edge: a row of box-drawing rules only.
  const RULE_RE = /^\s*─{8,}\s*$/;
  // Text that means a dialog or menu owns the keyboard. Checked in the bottom DIALOG_ROWS rows.
  const DIALOG_RE = /Do you want to proceed\?|Esc to cancel|Enter to confirm|Do you trust the files|trust this folder|Press Enter to continue/i;

  const LIMITS = Object.freeze({
    POLL_MS: 250,
    STABLE_POLLS: 3,          // ~0.5 s of the same reading before the first press
    AFTER_PRESS_STABLE_POLLS: 2,
    READY_TIMEOUT_MS: 60000,  // Claude Code's start on Windows (MCP servers, hooks) can take a while
    PRESS_TIMEOUT_MS: 4000,   // for the status line to show a new mode after one press
    MAX_PRESSES: 6,           // the 4-mode cycle needs 3 for auto; 6 allows one lost press and a check
    STATUS_ROWS: 4,
    DIALOG_ROWS: 16,
  });

  // Bounded reason constants. A result never carries screen text.
  const REASON = Object.freeze({
    BAD_TARGET: 'mode-switch-bad-target',
    STATUS_NOT_SEEN: 'mode-switch-status-line-not-seen',
    NO_CHANGE: 'mode-switch-press-had-no-effect',
    NOT_IN_CYCLE: 'mode-switch-target-not-in-cycle',
    MAX_PRESSES: 'mode-switch-max-presses',
    STATUS_LOST: 'mode-switch-status-line-lost',
    WRITE_FAILED: 'mode-switch-write-failed',
    CANCELLED: 'mode-switch-cancelled',
  });
  const REASON_TEXT = Object.freeze({
    [REASON.BAD_TARGET]: 'no switch is defined for this mode',
    [REASON.STATUS_NOT_SEEN]: 'Claude Code\'s status line never appeared (still starting, or a dialog is open)',
    [REASON.NO_CHANGE]: 'Shift+Tab did not change the mode',
    [REASON.NOT_IN_CYCLE]: 'the mode is not in this Claude Code\'s Shift+Tab cycle',
    [REASON.MAX_PRESSES]: 'the mode did not appear within the press limit',
    [REASON.STATUS_LOST]: 'the status line went away (a dialog or prompt is open)',
    [REASON.WRITE_FAILED]: 'the key could not be sent to the pane',
    [REASON.CANCELLED]: 'the pane closed',
  });

  function nonEmptyRows(rows) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const r of rows) if (typeof r === 'string' && r.trim()) out.push(r);
    return out;
  }

  /**
   * The mode the status line shows, or null. `rows` are the screen's rows, top to bottom. The status
   * line is one of the (at most STATUS_ROWS) non-empty rows BELOW the input box's bottom rule, and
   * must start with a mode indicator. Null when there is no rule, more rows below it than a status
   * area has, no indicator there, or a dialog anywhere in the bottom DIALOG_ROWS rows. Fails closed:
   * a screen it doesn't recognise is "no status line", which never leads to a key press.
   */
  function readMode(rows, limits) {
    const lim = limits || LIMITS;
    const all = nonEmptyRows(rows);
    if (all.slice(-lim.DIALOG_ROWS).some((r) => DIALOG_RE.test(r))) return null;
    let rule = -1;
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (RULE_RE.test(all[i])) { rule = i; break; }
    }
    if (rule < 0) return null;
    const below = all.slice(rule + 1);
    if (below.length === 0 || below.length > lim.STATUS_ROWS) return null;
    for (const r of below) {
      const m = STATUS_RE.exec(r);
      if (m) return STATUS_MODE[m[1].toLowerCase()] || null;
    }
    return null;
  }

  /**
   * createModeSwitch(deps) -> { start(), cancel(), done }
   * deps: { target, readRows() -> string[], write(data) -> boolean|void,
   *         setTimeout, clearTimeout, now() -> ms, limits? }
   * `done` resolves once with { ok, target, mode, presses, reason }: `mode` is the last mode the
   * status line showed (null if never seen), `reason` a REASON constant when ok is false.
   */
  function createModeSwitch(deps) {
    const d = deps || {};
    const lim = Object.assign({}, LIMITS, d.limits || {});
    const setT = d.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    const clearT = d.clearTimeout || ((h) => clearTimeout(h));
    const now = d.now || (() => Date.now());
    const target = d.target;
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    let timer = null;
    let finished = false;
    let started = false;
    let presses = 0;
    let lastMode = null;
    let startMode = null;     // the mode before the first press
    let phase = 'ready';      // 'ready' | 'after-press'
    let stable = 0;
    let reading = null;
    let phaseStart = 0;
    let fromMode = null;
    let retried = false;

    function finish(ok, reason) {
      if (finished) return;
      finished = true;
      if (timer !== null) { clearT(timer); timer = null; }
      resolveDone({ ok, target, mode: lastMode, presses, reason: ok ? null : reason });
    }
    function read() {
      let rows;
      try { rows = d.readRows(); } catch { rows = null; }
      return readMode(rows, lim);
    }
    function schedule() {
      if (!finished) timer = setT(tick, lim.POLL_MS);
    }
    function press() {
      // Read again right before the key: the screen must still show the same status line and no dialog.
      const m = read();
      if (m === null || m !== reading) { stable = 0; reading = m; return false; }
      let wrote;
      try { wrote = d.write(SHIFT_TAB); } catch { wrote = false; }
      if (wrote === false) { finish(false, REASON.WRITE_FAILED); return true; }
      presses += 1;
      fromMode = m;
      phase = 'after-press';
      phaseStart = now();
      stable = 0;
      reading = null;
      return true;
    }
    function observe(m) {
      if (m !== null) lastMode = m;
      if (m !== null && m === reading) stable += 1;
      else { reading = m; stable = m === null ? 0 : 1; }
    }
    function tick() {
      timer = null;
      if (finished) return;
      const m = read();
      observe(m);
      const t = now();
      if (phase === 'ready') {
        if (stable >= lim.STABLE_POLLS) {
          if (m === target) { finish(true, null); return; }
          startMode = m;
          press();
          if (finished) return;
        } else if (t - phaseStart >= lim.READY_TIMEOUT_MS) {
          finish(false, REASON.STATUS_NOT_SEEN); return;
        }
        schedule(); return;
      }
      // after-press: wait for a new, steady mode.
      if (m !== null && m !== fromMode && stable >= lim.AFTER_PRESS_STABLE_POLLS) {
        if (m === target) { finish(true, null); return; }
        if (m === startMode) { finish(false, REASON.NOT_IN_CYCLE); return; }
        if (presses >= lim.MAX_PRESSES) { finish(false, REASON.MAX_PRESSES); return; }
        press();
        if (finished) return;
        schedule(); return;
      }
      if (t - phaseStart >= lim.PRESS_TIMEOUT_MS) {
        if (m === null) { finish(false, REASON.STATUS_LOST); return; }
        if (m === fromMode) {
          // The press was lost or ignored. One more is allowed; a mode that still doesn't move ends
          // with NO_CHANGE rather than more keys.
          if (retried || presses >= lim.MAX_PRESSES) { finish(false, REASON.NO_CHANGE); return; }
          retried = true;
          press();
          if (finished) return;
        }
        // Otherwise a new mode is showing but not yet steady: the next polls settle it.
      }
      schedule();
    }

    function start() {
      if (started || finished) return done;
      started = true;
      if (!TARGETS.includes(target) || typeof d.readRows !== 'function' || typeof d.write !== 'function') {
        finish(false, REASON.BAD_TARGET);
        return done;
      }
      phaseStart = now();
      schedule();
      return done;
    }
    function cancel() { finish(false, REASON.CANCELLED); }

    return { start, cancel, done };
  }

  /** The visible rows of an xterm Terminal, top to bottom (translateToString trims trailing spaces). */
  function xtermRows(term) {
    const buf = term && term.buffer && term.buffer.active;
    if (!buf || typeof buf.getLine !== 'function') return [];
    const rows = [];
    const top = typeof buf.viewportY === 'number' ? buf.viewportY : 0;
    for (let i = 0; i < term.rows; i += 1) {
      const line = buf.getLine(top + i);
      rows.push(line ? line.translateToString(true) : '');
    }
    return rows;
  }

  /** One Logs-tab line for a result. `label` is the pane's name (already shown in its header). */
  function resultLine(label, result) {
    const want = MODE_TEXT[result.target] || 'the level\'s mode';
    const now = result.mode ? MODE_TEXT[result.mode] || 'unknown' : 'unknown';
    if (result.ok) {
      return `[authority] ${label}: switched to ${want} mode after launch (${result.presses} Shift+Tab press${result.presses === 1 ? '' : 'es'}; env scrub still on)\n`;
    }
    return `[authority] ${label}: could NOT switch to ${want} mode: ${REASON_TEXT[result.reason] || result.reason}. `
      + `The status line last showed ${now} mode; press Shift+Tab in the pane to reach ${want} (issue #510)\n`;
  }

  const api = {
    SHIFT_TAB, TARGETS, MODE_TEXT, LIMITS, REASON, REASON_TEXT, STATUS_RE, DIALOG_RE, RULE_RE,
    readMode, createModeSwitch, xtermRows, resultLine,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccAutoModeSwitch = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
