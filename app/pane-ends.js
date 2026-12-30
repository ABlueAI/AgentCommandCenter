'use strict';
// Mako quits only once each pane's end has been reported to it (issue #1256).
//
// The terminal library (@lydell/node-pty 1.2.0-beta.19, the newest) reports a program's end from its
// own thread, with a call into JavaScript that nothing guards. When that call arrives while Electron
// is already taking its JavaScript down, it throws and the whole process aborts. So the last step of
// a quit waits here: what still runs is ended, and the quit goes on when the last end has arrived, or
// after LIMIT_MS. With no pane left it doesn't wait at all. Every window is closed by then, so what goes
// wrong here is said on Mako's console only, as with main's other last lines (tlog).
//
// On Windows, main has already ended the panes' programs (taskkill, process-tree.js) and an end
// arrives about a second later (the library first reads the last output). A pane's own kill() there
// looks programs up by ID, so it is only the fallback for a pane whose end hasn't come by then. After
// such a kill() the library reports an end within about a second even if the program still runs, so with
// taskkill failed AND the program surviving its closed terminal, the abort stays possible.

const LIMIT_MS = 4000;
const WINDOWS_KILL_AFTER_MS = 2000;

/** deps: { platform, log(line, kind), setTimeout, clearTimeout } (the timers are for the test). */
function createPaneEnds({ platform, log, setTimeout: set = setTimeout, clearTimeout: clear = clearTimeout }) {
  const live = new Set();
  let waiting = null; // { done } while a quit waits
  let closing = false; // the windows are gone: no new pane may start
  let over = false; // the one wait has been: the next quit goes through

  function ended(pane) {
    if (live.delete(pane) && live.size === 0 && waiting) waiting.done();
  }
  function killLive() {
    for (const pane of [...live]) {
      try { pane.kill(); } catch (error) { log(`quit: pane process ${pane.pid} could not be ended (${String((error && (error.code || error.message)) || 'error').slice(0, 100)})`, 'error'); }
    }
  }

  return {
    /** Every pane's spawn goes through here. Throws once Mako is closing: an apps pane still being
     *  prepared would otherwise start with no window, after main's clean-up (its caller refuses). */
    start(spawn) {
      if (closing) throw Object.assign(new Error('Mako is closing'), { code: 'mako-closing' });
      const pane = spawn();
      live.add(pane);
      pane.onExit(() => ended(pane));
      return pane;
    },
    /** will-quit's listener: holds the quit while a pane's end is still to come, then calls `quit` once. */
    hold(event, quit) {
      closing = true;
      if (over || (!live.size && !waiting)) return;
      event.preventDefault();
      if (waiting) return;
      const timers = [];
      const finish = () => {
        for (const t of timers) clear(t);
        waiting = null;
        over = true;
        set(quit, 0); // after main's own listeners for the same end
      };
      waiting = { done: finish };
      timers.push(set(() => {
        log(`quit: ${live.size} pane(s) didn't report their end within ${LIMIT_MS / 1000} seconds (process ${[...live].map((p) => p.pid).join(', ')}); Mako closes anyway`, 'error');
        finish();
      }, LIMIT_MS));
      if (platform === 'win32') timers.push(set(killLive, WINDOWS_KILL_AFTER_MS));
      else killLive();
    },
  };
}

module.exports = { createPaneEnds, LIMIT_MS, WINDOWS_KILL_AFTER_MS };
