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

/**
 * What Mako asks. running: { panes, composer, scoutStopped }: the open panes, whether the Composer runs
 * (it is a pane of its own that a quit stops too), and whether the crash cut off a Claude Video Scout run.
 */
function crashDialog(details, { panes, composer, scoutStopped }) {
  const what = [panes ? `${panes} pane${panes === 1 ? '' : 's'}` : '', composer ? 'the Composer' : ''].filter(Boolean).join(' and ');
  const them = panes + (composer ? 1 : 0) === 1 ? 'it' : 'them';
  const lines = [what ? `Still running behind it, where you can't see or stop ${them}: ${what}.` : 'No pane was running.'];
  if (scoutStopped) lines.push('A Claude Video Scout run was stopped by the crash.');
  lines.push([
    what ? `Restart Mako stops ${them} and opens Mako again.` : 'Restart Mako opens it again.',
    panes ? 'Your Claude panes are then offered under Resume; every other pane (a shell, Codex, Gemini, connected apps, research) has to be opened again.' : '',
    composer ? 'The Composer starts again with Mako.' : '',
    'If Mako is still finishing a Remove or saving a video report, it restarts once that is done.',
  ].filter(Boolean).join(' '));
  lines.push('Not now leaves everything as it is. Closing Mako and opening it later does the same as Restart Mako.', `(${crashText(details)})`);
  return {
    type: 'error',
    title: 'Mako',
    message: 'Mako\'s window crashed and is empty now.',
    detail: lines.join('\n\n'),
    buttons: ['Restart Mako', 'Not now'],
    defaultId: NOT_NOW,
    cancelId: NOT_NOW,
    noLink: true,
  };
}

/**
 * createWindowCrash({ showMessageBox, showErrorBox, windowOpen, running, relaunch, quit, log }) -> { gone, quitting }
 *
 * gone(details, scoutStopped) is the window's `render-process-gone`; quitting() is told when Mako starts to close, so a
 * page that ends on the way out is never called a crash. One question at a time: a second crash while the
 * first is unanswered only gets its line. A question or a restart that fails is said in a plain error box
 * too, because Logs are in the window that is gone.
 */
function createWindowCrash({ showMessageBox, showErrorBox, windowOpen, running, relaunch, quit, log }) {
  let closing = false;
  let asking = false;
  async function gone(details, scoutStopped) {
    if (closing || (details && details.reason === 'clean-exit') || !windowOpen()) return;
    const now = { ...running(), scoutStopped: !!scoutStopped };
    log(`[window] the window crashed (${crashText(details)}); still running: ${now.panes} pane(s)${now.composer ? ' and the Composer' : ''}`);
    if (asking) return;
    asking = true;
    try {
      const { response } = await showMessageBox(crashDialog(details, now));
      if (response !== RESTART) { log('[window] left as it is: Blue chose Not now'); return; }
      if (closing) return; // Mako was closed while the question was up: that close stands
      log('[window] restarting Mako: Blue chose Restart Mako');
      relaunch();
      quit();
    } catch (e) {
      const text = `Mako's window crashed, and asking about it or restarting failed: ${(e && e.message) || e}. Close Mako and open it again.`;
      log(`[window] ${text}`);
      try { showErrorBox('Mako', text); } catch (box) { log(`[window] the error box failed too: ${(box && box.message) || box}`); }
    } finally {
      asking = false;
    }
  }
  return { gone, quitting() { closing = true; } };
}

module.exports = { createWindowCrash, crashDialog, crashText, RESTART, NOT_NOW };
