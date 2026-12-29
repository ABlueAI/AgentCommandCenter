'use strict';
// When Mako's window crashes (its page process ends: out of memory, a graphics fault, "End task" on the
// wrong line), Electron leaves an empty window and says nothing. The agents keep running in main, where
// nobody can see or stop them. The page can't say so, because it is what died, so main asks, in Windows'
// own dialog: restart Mako now, or leave it.
//
// It asks and never restarts by itself: a restart stops every agent, and a window that crashes at every
// start would restart for ever. The default button is "Not now", so a key Blue was typing when the window
// went can't stop his agents.
//
// "Restart Mako" is Electron's own relaunch followed by an ordinary quit, so everything a quit does still
// happens (the panes' programs are stopped, session history is written, a running Remove is waited for),
// and the next start offers the Claude panes under Resume.

const RESTART = 0;
const NOT_NOW = 1;

// Electron's reason is a fixed word and the code a number; anything else is shown as "?".
function crashText(details) {
  const d = details || {};
  const reason = typeof d.reason === 'string' && /^[a-z-]{1,32}$/.test(d.reason) ? d.reason : '?';
  return `${reason}, code ${Number.isInteger(d.exitCode) ? d.exitCode : '?'}`;
}

function crashDialog(details, panes) {
  const running = panes === 1 ? '1 pane is still running behind it, but you can\'t see or stop it from here.'
    : `${panes} panes are still running behind it, but you can't see or stop them from here.`;
  return {
    type: 'error',
    title: 'Mako',
    message: 'Mako\'s window crashed and is empty now.',
    detail: `${panes ? `${running}\n\nRestart Mako stops ${panes === 1 ? 'it' : 'them'} and opens Mako again. `
      + 'Your Claude panes are then offered under Resume; shells and research panes have to be opened again.'
      : 'No pane was running. Restart Mako opens it again.'}\n\n`
      + `Not now leaves everything as it is. Closing Mako and opening it later does the same as Restart Mako.\n\n(${crashText(details)})`,
    buttons: ['Restart Mako', 'Not now'],
    defaultId: NOT_NOW,
    cancelId: NOT_NOW,
    noLink: true,
  };
}

/**
 * createWindowCrash({ showMessageBox, windowOpen, paneCount, relaunch, quit, log }) -> { gone, quitting }
 *
 * gone(details) is the window's `render-process-gone`; quitting() is told when Mako starts to close, so a
 * page that ends on the way out is never called a crash. One question at a time: a second crash while the
 * first is unanswered only gets its line.
 */
function createWindowCrash({ showMessageBox, windowOpen, paneCount, relaunch, quit, log }) {
  let closing = false;
  let asking = false;
  async function gone(details) {
    if (closing || (details && details.reason === 'clean-exit') || !windowOpen()) return;
    log(`[window] the window crashed (${crashText(details)}); ${paneCount()} pane(s) still running`);
    if (asking) return;
    asking = true;
    try {
      const { response } = await showMessageBox(crashDialog(details, paneCount()));
      if (response !== RESTART) { log('[window] left as it is: Blue chose Not now'); return; }
      if (closing) return; // Mako was closed while the question was up: that close stands
      log('[window] restarting Mako: Blue chose Restart Mako');
      relaunch();
      quit();
    } catch (e) {
      log(`[window] the crash question or the restart failed: ${(e && e.message) || e}. Close Mako and open it again.`);
    } finally {
      asking = false;
    }
  }
  return { gone, quitting() { closing = true; } };
}

module.exports = { createWindowCrash, crashDialog, crashText, RESTART, NOT_NOW };
