'use strict';
// S19: the taskbar badge for "Needs you" (docs/DESIGN-BRIEF-1.1.md 5.2). Main already sees every
// validated, token-free pane-status view (it publishes them); this observer counts the panes whose
// status is `attention` and puts a red overlay dot on Mako's taskbar button while any wait, with
// the count in its accessible description. Quiet hours hold the toast, never the badge.
//
// Windows only (BrowserWindow.setOverlayIcon is a Windows taskbar feature). No hook, no IPC, no
// terminal output and no process control: it reads a pane id and a state word and sets an icon.

// A 16x16 red dot with a white rim (PNG, generated for this file; no external asset).
const DOT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAOUlEQVR42mNgoDb4TwAQrfmphy8KJmgILo24DCJLM05DqGIAsZqRDRluBgxsLFCckKiSlKmSmcgBAE9QBB9qmyuLAAAAAElFTkSuQmCC';

function describe(count) {
  return count === 1 ? '1 pane needs you' : `${count} panes need you`;
}

/**
 * deps: { platform, getWindow() -> BrowserWindow|null, nativeImage, log(line) }
 * Returns { observe(view), observeQuestion(questionId, paneId | null), waiting() -> count, dispose() }.
 */
function createNeedsYouTaskbar({ platform, getWindow, nativeImage, log }) {
  const report = typeof log === 'function' ? log : () => {};
  const waiting = new Set();
  // question id -> the pane of a Composer worker waiting for Blue's answer; a worker in trouble is here too,
  // under its own key (composer/worker-question-alert.js trouble())
  const asking = new Map();
  let icon = null;
  let shown = 0;
  let failedReported = false;
  let disposed = false;

  function dot() {
    if (!icon) icon = nativeImage.createFromDataURL(`data:image/png;base64,${DOT_PNG_BASE64}`);
    return icon;
  }

  // A pane that needs Blue and asks him too is one pane.
  const total = () => new Set([...waiting, ...asking.values()]).size;

  function apply() {
    if (platform !== 'win32' || disposed) return;
    const count = total();
    if (count === shown) return;
    try {
      const win = typeof getWindow === 'function' ? getWindow() : null;
      if (!win || win.isDestroyed()) return;
      if (count > 0) win.setOverlayIcon(dot(), describe(count));
      else win.setOverlayIcon(null, '');
      shown = count;
    } catch {
      if (!failedReported) report('[needs-you-taskbar] the taskbar badge could not be set (overlay-failed)');
      failedReported = true;
    }
  }

  function observe(view) {
    if (disposed || !view || typeof view.paneId !== 'string' || !view.paneId) return;
    // A status that only aged out (no new hook event for 2 minutes; pane-status-freshness.js) is not
    // a change: keep the last trusted state, as S05's toasts do. `attention` is never refreshed while
    // Blue is away, so without this a waiting pane would drop out after 2 minutes.
    if (view.state === 'unknown' && view.reason === 'stale') return;
    if (view.state === 'attention') waiting.add(view.paneId);
    else waiting.delete(view.paneId);
    apply();
  }

  // paneId: the pane that asks; null once nobody waits for that answer (composer/worker-question-alert.js).
  function observeQuestion(questionId, paneId) {
    if (disposed) return;
    if (paneId === null) asking.delete(questionId);
    else asking.set(questionId, paneId);
    apply();
  }

  function dispose() {
    waiting.clear();
    asking.clear();
    apply();
    disposed = true;
  }

  return { observe, observeQuestion, waiting: total, dispose };
}

module.exports = { createNeedsYouTaskbar, describe, DOT_PNG_BASE64 };
