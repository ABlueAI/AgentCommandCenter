((global) => {
  'use strict';
  // S100 (e): closing an agent that is still working asks first; an idle one closes at once. This
  // only decides what to ask; app.js asks before its one close path runs, for the pane's own ✕ and
  // for its tab's.
  //
  // Not known counts as working (S100's row): no status yet, status not set up, a status that went
  // quiet, or a CLI Mako has no status for (Codex, Gemini). A pane waiting for an answer is in the
  // middle of its turn, so it asks too. A plain shell is not an agent and closes at once, as before.
  // IIFE: classic <script> files share one global scope.

  // Pane-status words that say no turn is running.
  const AT_REST = new Set(['idle', 'turn ended', 'failed', 'exited']);

  /**
   * p: { agent, name, status, ended }: agent false for a plain shell; status the pane-status word or
   * ''; ended true once its process or its run is over. Returns the question, or null to close now.
   */
  function question(p) {
    const o = p || {};
    if (o.agent === false || o.ended === true || AT_REST.has(o.status)) return null;
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'This agent';
    const said = o.status === 'working' ? `${name} is still working.`
      : o.status === 'attention' ? `${name} is waiting for your answer.`
        : `${name} may still be working: Mako can't see its status.`;
    return `${said}\n\nClose it anyway? It stops at once. Its files stay.`;
  }

  const api = { question };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccCloseAsk = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
