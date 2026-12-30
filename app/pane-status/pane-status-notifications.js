'use strict';
// S05: a presentation observer of the existing validated, token-free pane-status views.
// No hook, IPC command, terminal parsing, process control, or provider payload access.
// OSS choice: docs/decisions/OSS-pane-notifications.md (ADOPT Electron Notification).

const MESSAGES = Object.freeze({
  attention: Object.freeze({
    title: 'Mako — Claude needs attention',
    body: 'A Claude pane needs attention. Open Mako and check its status badge.',
  }),
  'turn ended': Object.freeze({
    title: 'Mako — Claude turn ended',
    body: 'A Claude turn ended. Open Mako to review it; this does not mean the task is finished.',
  }),
  // Not a pane state: a Composer worker's question (composer/worker-question-alert.js), under its own key.
  question: Object.freeze({
    title: 'Mako — a worker has a question',
    body: 'A worker is waiting for your answer, for 10 minutes at most. Its question is on the brain tab.',
  }),
  // Not pane states either: a Composer worker in trouble (composer/worker-trouble.js), under its own key.
  'worker stopped': Object.freeze({
    title: 'Mako — a worker was stopped',
    body: 'It tried to write a file that isn\'t its own, so Mako stopped it. Look at the brain tab.',
  }),
  'worker failed_twice': Object.freeze({
    title: 'Mako — a worker failed twice',
    body: 'Mako gives it no third try. Look at the brain tab.',
  }),
  'worker held': Object.freeze({
    title: 'Mako — a worker is held for you',
    body: 'Mako can\'t check its report, so it gets no new work. Look at the brain tab.',
  }),
  'worker failed_tries': Object.freeze({
    title: 'Mako — a worker looks stuck',
    body: 'Several of its steps failed in a row. Nothing was stopped. Look at the brain tab.',
  }),
  'worker long_run': Object.freeze({
    title: 'Mako — a worker is taking long',
    body: 'It still works and has sent no finished report. Nothing was stopped. Look at the brain tab.',
  }),
});

// S19: quiet hours hold the toast and keep the badge (docs/DESIGN-BRIEF-1.1.md 5.2). `isQuiet` reads
// the one quiet state (S66's switch, saved as uiQuietSince). While quiet, a toast that would show is
// held, one per pane; `releaseHeld()` (called when quiet hours end) shows each one whose pane is
// still in that state. If the quiet state can't be read, the toast shows: an alert Blue didn't
// want is better than one he never gets.
function createPaneStatusNotifications({ Notification, platform, getWindow, log, isQuiet }) {
  const states = new Map();
  const active = new Map(); // Retain Electron objects for click/failure events; one per live pane.
  const held = new Map();   // paneId -> state whose toast is waiting for quiet hours to end
  const report = typeof log === 'function' ? log : () => {};
  let disposed = false;
  let unsupportedReported = false;

  function quietNow() {
    if (typeof isQuiet !== 'function') return false;
    try { return isQuiet() === true; }
    catch { report('[pane-notifications] quiet hours could not be read (quiet-read-failed); showing the toast'); return false; }
  }

  function dismiss(paneId) {
    held.delete(paneId);
    const notification = active.get(paneId);
    active.delete(paneId);
    if (notification) {
      try { notification.close(); }
      catch { report('[pane-notifications] dismissal failed'); }
    }
  }

  function observe(view) {
    if (disposed || platform !== 'win32' || !view || typeof view.paneId !== 'string') return;
    const { paneId, state, reason } = view;
    if (state === 'unknown') {
      // A heartbeat becoming stale (or a transport/version outage) must never re-arm an alert,
      // and must not take back a toast Blue has not seen yet: a working pane ages to stale after
      // the freshness window (attention and turn-ended no longer age, but an outage can still turn
      // them unknown). Clear only when a pane is new/released or the hooks have been removed.
      if (reason === 'no-signal' || reason === 'hook-removed') {
        states.delete(paneId);
        dismiss(paneId);
      }
      return;
    }
    if (state === 'exited' || state === 'failed') {
      states.delete(paneId);
      dismiss(paneId);
      return;
    }
    if (states.get(paneId) === state) return;
    states.set(paneId, state);
    dismiss(paneId);
    if (!Object.hasOwn(MESSAGES, state)) return;
    if (quietNow()) {
      held.set(paneId, state);
      report('[pane-notifications] toast held (quiet hours); the badge still shows it');
      return;
    }
    show(paneId, state);
  }

  function show(paneId, state) {
    try {
      if (!Notification || !Notification.isSupported()) {
        if (!unsupportedReported) report('[pane-notifications] desktop notifications unavailable');
        unsupportedReported = true;
        return;
      }
      // S19: sound off (docs/DESIGN-BRIEF-1.1.md 5.2): the toast is silent; the badge and strip show it.
      const notification = new Notification({ ...MESSAGES[state], silent: true });
      active.set(paneId, notification);
      const forget = () => { if (active.get(paneId) === notification) active.delete(paneId); };
      notification.on('failed', () => {
        forget();
        report('[pane-notifications] delivery failed; check Windows notification settings');
      });
      // Keep the reference after timeout/dismissal: Windows can still activate a toast
      // from Notification Center. Replacement, pane removal or dispose releases it.
      notification.on('click', () => {
        // A stale toast must not act after the pane has changed/closed or Mako has shut down.
        if (disposed || active.get(paneId) !== notification) return;
        try {
          const win = getWindow();
          if (!win || win.isDestroyed()) return;
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        } catch { report('[pane-notifications] could not focus Mako'); }
      });
      notification.show();
    } catch {
      dismiss(paneId);
      report('[pane-notifications] delivery failed; check Windows notification settings');
    }
  }

  // Quiet hours ended: show each held toast whose pane is still in the state it was held for.
  function releaseHeld() {
    if (disposed || platform !== 'win32') { held.clear(); return 0; }
    const due = [...held.entries()].filter(([paneId, state]) => states.get(paneId) === state);
    held.clear();
    for (const [paneId, state] of due) show(paneId, state);
    if (due.length) report(`[pane-notifications] quiet hours ended; ${due.length} held toast(s) shown`);
    return due.length;
  }

  function dispose() {
    disposed = true;
    held.clear();
    for (const paneId of active.keys()) dismiss(paneId);
    states.clear();
  }

  return { observe, releaseHeld, dispose };
}

module.exports = { createPaneStatusNotifications };
