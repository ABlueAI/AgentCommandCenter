((global) => {
  'use strict';
  // S100 (b): what a click on an agent in the left list does. It only decides; app.js acts.
  //
  //   show   the agent has a pane in this window: bring it to the front, wherever it sits (another
  //          tab, behind an enlarged pane, or ended with its last screen still there)
  //   start  it has none (closed, or not opened since Mako started) and Mako made this agent: open
  //          its own CLI in its folder, as its card's Claude, Codex or Gemini button does
  //   card   Mako didn't make it, or a routine works in it: show its card and start nothing, since
  //          someone else may be working in that folder
  // IIFE: classic <script> files share one global scope.

  const NEEDS = new Set(['attention', 'turn ended', 'failed']); // agent-list.js's "Needs you" states
  const STARTS = new Set(['claude', 'codex', 'gemini']);

  // panes: this agent's own panes, in the order they opened: [{ id, live, status }].
  // Running panes before ended ones; one that waits for Blue first; otherwise the newest. With the
  // chosen kind's pane already in front, the next one, so clicking again goes through them.
  function pickPane(panes, activeId) {
    const list = (Array.isArray(panes) ? panes : []).filter((p) => p && p.id);
    const live = list.filter((p) => p.live);
    const pool = live.length ? live : list;
    if (!pool.length) return null;
    const at = pool.findIndex((p) => p.id === activeId);
    if (at >= 0 && pool.length > 1) return pool[(at + 1) % pool.length].id;
    const needs = pool.find((p) => NEEDS.has(p.status));
    return (needs || pool[pool.length - 1]).id;
  }

  // opts: { panes, activeId, record } (record: main's own record of the agent, or null)
  function choose(opts) {
    const o = opts || {};
    const paneId = pickPane(o.panes, o.activeId);
    if (paneId) return { kind: 'show', paneId };
    const r = o.record;
    if (r && r.automatic !== true && STARTS.has(r.provider)) return { kind: 'start', cli: r.provider };
    return { kind: 'card' };
  }

  const api = { choose, pickPane };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccAgentOpen = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
