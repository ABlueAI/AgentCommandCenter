((global) => {
  'use strict';
  // S81 (docs/COMPOSER-V1.md V2 and V7): when an agent is blocked on Blue, Mako says one short line,
  // once. During quiet hours it says nothing. V7's stall watch ("turns the node red ... and Mako tells
  // Blue once") is said the same way.
  //
  // This module decides when and what; tts.js speaks. It knows a pane id, the brain tab's own reading
  // of that pane (brain-stage.js buildTask, so Claude's idle reminder a minute after a turn ends is not
  // "blocked") and the pane's name. It never reads out what is on the pane's screen, and sends
  // nothing to a pane. IIFE, like the other renderer modules.

  // A pane's question reaches the screen a moment after its status does; several agents that stop
  // together also become one line.
  const SETTLE_MS = 1500;
  const RETRY_MS = 1000; // while Blue dictates or Mako is reading something else aloud
  const MAX_NAME = 60;

  function spokenName(title) {
    const s = (typeof title === 'string' ? title : '').replace(/[^\p{L}\p{N}#.,'& -]+/gu, ' ').replace(/\s+/g, ' ').trim();
    return s.length > MAX_NAME ? s.slice(0, MAX_NAME).replace(/\s+\S*$/, '') : s;
  }

  /** The one line for the tasks that wait (brain-stage.js tasks), or '' for none. */
  function lineFor(tasks) {
    if (!tasks.length) return '';
    if (tasks.length > 1) return `${tasks.length} agents need you.`;
    const name = spokenName(tasks[0].title) || 'An agent';
    if (tasks[0].stalled === true) return `${name} has stalled.`;
    const kind = tasks[0].prompt && tasks[0].prompt.kind;
    if (kind === 'permission') return `${name} asks for your permission.`;
    if (kind === 'question') return `${name} has a question for you.`;
    return `${name} needs you.`;
  }

  /**
   * deps: {
   *   read(paneId) -> the pane's task (buildTask) or null once it is gone,
   *   hasVoice() -> promise: true once the voice model is on this PC. An alert never downloads it,
   *   speak(text, stillWanted) -> promise, done when the line is over; stillWanted() is asked again
   *     once the voice model is loaded, which can take some seconds the first time,
   *   stop(),
   *   isOn(), shellState() -> shell-nav.js getState() (its quietSince is quiet hours), isDictating(), isBusy() (dictating, or the voice in use), isLookingAt(paneId),
   *   log(line), setTimer(fn, ms),
   * }
   * Returns { observe(paneId, state, reason), stalled(paneIds), hush() }: observe on every change of a
   * pane's status; stalled with every pane the stall watch calls stalled now, each time it looks (a
   * silent pane sends no status, so observe never sees it);
   * hush when Blue starts to dictate, so the microphone doesn't hear Mako.
   */
  function createBlockedVoice(deps) {
    const setTimer = deps.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const isQuiet = () => { const st = deps.shellState(); return !!(st && st.quietSince); };
    const waits = new Set();   // panes whose status is `attention` now
    const told = new Set();    // panes whose stall was handled, until their turn ends or they ask
    const pending = new Set(); // panes of either kind not decided on yet
    let timer = false;
    let saying = false;
    let noVoiceLogged = false;

    function arm(ms) {
      if (timer) return;
      timer = true;
      setTimer(() => { timer = false; settle(); }, ms);
    }
    function blocked(id) {
      const task = deps.read(id);
      return task && task.state === 'needs' && (waits.has(id) || task.stalled === true) ? task : null;
    }
    async function settle() {
      try {
        if (!pending.size) return;
        // Off or quiet: these waits are never spoken later either; the red node and the dot stay.
        if (!deps.isOn() || isQuiet()) { pending.clear(); return; }
        if (saying || deps.isDictating() || deps.isBusy()) { arm(RETRY_MS); return; }
        if (!(await deps.hasVoice())) {
          pending.clear();
          if (!noVoiceLogged) deps.log('[voice] an agent needs you, but the voice isn\'t on this PC yet, so nothing is said. Read something aloud once to download it.\n');
          noVoiceLogged = true;
          return;
        }
        const ids = [...pending];
        pending.clear();
        const found = ids.map((id) => ({ id, task: blocked(id) }))
          // A stall is said even for the pane the cursor is in: nothing on it moves to catch Blue's eye.
          .filter((x) => x.task && (x.task.stalled === true || !deps.isLookingAt(x.id)));
        const text = lineFor(found.map((x) => x.task));
        if (!text) return;
        const stillWanted = () => deps.isOn() && !isQuiet() && !deps.isDictating() && found.some((x) => blocked(x.id) !== null);
        deps.log(`[voice] saying who needs you: ${found.map((x) => x.id).join(', ')}\n`);
        saying = true;
        try { await deps.speak(text, stillWanted); } finally { saying = false; }
      } catch (e) {
        deps.log(`[voice] REFUSED: could not say that an agent needs you (${(e && e.name) || 'Error'})\n`);
      }
    }

    function observe(paneId, state, reason) {
      if (typeof paneId !== 'string' || !paneId) return;
      // A status that only aged out is no change (as needs-you-strip.js).
      if (state === 'unknown' && reason === 'stale') return;
      // A failed try or the next one doesn't end a stall; anything else does, so a later one is new.
      if (state !== 'working' && state !== 'failed') told.delete(paneId);
      if (state !== 'attention') { waits.delete(paneId); return; } // settle reads the pane again, so an answered one stays silent
      if (waits.has(paneId)) return; // once for each wait
      waits.add(paneId);
      pending.add(paneId);
      arm(SETTLE_MS);
    }
    function stalled(paneIds) {
      for (const id of paneIds) {
        if (told.has(id)) continue;
        told.add(id);
        pending.add(id);
        arm(SETTLE_MS);
      }
    }
    function hush() { if (saying) deps.stop(); }
    return { observe, stalled, hush };
  }

  global.ccBlockedVoice = { SETTLE_MS, RETRY_MS, spokenName, lineFor, createBlockedVoice };
})(typeof window !== 'undefined' ? window : globalThis);
