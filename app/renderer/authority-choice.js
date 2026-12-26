'use strict';
// S10 ONE-CLICK AUTHORITY, renderer side. PURE: no DOM, no IPC. app.js reads the toolbar's Authority
// selector through this and does the launch or the cloud hand-off itself.
//
// The renderer only picks a level NAME and sends it with pty-start. Main (app/authority-level.js)
// owns the level -> permission-mode table and refuses anything else, so this file is convenience,
// not the boundary. The level list here must match main's; authority-choice.test.js checks that.
//
// Maximum never launches a Claude pane locally: the launch is routed to a cloud session instead
// (claude.ai/code, opened through the vetted open-external path). Codex, Gemini, Video Scout and
// shell panes have no Claude permission mode, so they launch as before at any level.
//
// Whole file wrapped in an IIFE (the term-copy.js pattern): classic renderer <script> files share
// one global scope, so only `ccAuthorityChoice` is published.
(function (global) {
  const LEVELS = Object.freeze(['minimum', 'medium', 'high', 'maximum']);
  const DEFAULT_LEVEL = 'medium';
  const CLOUD_SESSION_URL = 'https://claude.ai/code';
  const LABELS = Object.freeze({
    minimum: 'Minimum · plan',
    medium: 'Medium · accept edits',
    high: 'High · auto',
    maximum: 'Maximum · cloud',
  });

  // A stored or selected value: a known level is kept; anything else falls back to the default and
  // says so (`fellBack`), so the caller can log it rather than change the level silently.
  function normalizeLevel(value) {
    if (typeof value === 'string' && LEVELS.includes(value)) return { level: value, fellBack: false };
    return { level: DEFAULT_LEVEL, fellBack: value !== undefined && value !== null };
  }

  // Is this launch a Claude agent (a role pane or a bare `claude` pane)? Video Scout is not.
  function isClaudeLaunch(opts) {
    const o = opts || {};
    if (o.videoScout === true || o.role === 'video-scout') return false;
    if (typeof o.role === 'string' && o.role) return true;
    return (o.cli || o.agent || null) === 'claude';
  }

  // 'cloud' when the launch must go to a cloud session instead of a local pane, else 'local'.
  function routeLaunch(opts, level) {
    return (level === 'maximum' && isClaudeLaunch(opts)) ? 'cloud' : 'local';
  }

  // The toolbar's choice, kept in step with what settings.json holds (worker A item 3i (1)). A click
  // applies the level at once; if its save fails, the selector and the level go back to the last
  // level that was saved, and Blue is told in plain words, so Mako never runs at a level it will
  // forget at the next start. A failure that comes back after a newer click is only logged: the
  // newer click's own save decides; an older save that succeeds still counts as saved. deps: { saved, save(level) -> Promise, apply(level), log(line),
  // notify(text, ms) }. Returns { choose(value) -> Promise<boolean saved>, saved() }.
  function createSavedLevel(deps) {
    const d = deps || {};
    if (typeof d.save !== 'function' || typeof d.apply !== 'function') throw new Error('authority-choice: save-or-apply-missing');
    const log = typeof d.log === 'function' ? d.log : () => {};
    const notify = typeof d.notify === 'function' ? d.notify : () => {};
    let saved = normalizeLevel(d.saved).level;
    let latest = 0;
    // Saves are answered in the order they were sent (main writes each one before the next), so
    // every success newer than the last one recorded is what settings.json holds now, whether or
    // not a newer click has come since (review run 1 on #1056).
    let savedTicket = 0;
    function choose(value) {
      const level = normalizeLevel(value).level;
      const ticket = ++latest;
      d.apply(level);
      let pending;
      try { pending = Promise.resolve(d.save(level)); } catch (e) { pending = Promise.reject(e); }
      return pending.then(() => {
        if (ticket > savedTicket) { savedTicket = ticket; saved = level; }
        return true;
      }, (e) => {
        const why = (e && e.message) || String(e);
        log(`[authority] could not save ${level}: ${why}\n`);
        if (ticket !== latest) return false;
        d.apply(saved);
        log(`[authority] back to ${saved}, the level last saved\n`);
        notify(`Could not save the authority level, so it is back to ${LABELS[saved]}. New Claude panes start at that level. Details in Logs.`, 10000);
        return false;
      });
    }
    return { choose, saved: () => saved };
  }

  const api = { LEVELS, DEFAULT_LEVEL, CLOUD_SESSION_URL, LABELS, normalizeLevel, isClaudeLaunch, routeLaunch, createSavedLevel };
  global.ccAuthorityChoice = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
