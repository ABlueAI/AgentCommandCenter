((global) => {
  'use strict';
  // S47 piece 1: start a saved crew of panes with one click (docs/CREW-PRESETS.md).
  //
  // Main reads and checks the crews (app/crew-presets.js); this module only runs one, pane by pane,
  // through `launchOne`, which the app wires to the same worktree launch the New Agent dialog uses, so
  // every pane gets main's usual checks. It never launches anything itself.
  //
  //   * panes start one after another, never in parallel, so main's admission budget sees each one;
  //   * Pause all is asked before every pane: once it is on, nothing more starts;
  //   * the first pane that fails stops the crew: the panes already started stay, and the rest are
  //     named in the result so Blue sees what didn't start (no silent partial crew);
  //   * a crew already running refuses a second start until it ends.
  //
  // IIFE, like the other renderer modules: classic <script> files share one global scope.

  const MAX_PANES = 6;

  function paneLabel(pane, index) {
    const who = pane.role === 'plain' ? `plain ${pane.cli}` : `builder${pane.hard ? ', opus/xhigh' : ''}`;
    return `pane ${index + 1} (${who})`;
  }

  /**
   * deps: {
   *   launchOne(pane, onRefused(reason)) -> Promise<true|false|'unconfirmed'>  true once main confirmed
   *                                       the pane started (onRefused hears main's refusal reason),
   *                                       'unconfirmed' when main gave no answer in time (the pane may
   *                                       still start; the result's first notStarted entry is that pane),
   *   refuseStart(what) -> boolean         Pause all's check (true when refused),
   *   log(line),
   * }
   * Returns { run(crew) -> Promise<{ ok, started, notStarted, reason }>, isRunning() }.
   */
  function createCrewLauncher(deps) {
    if (!deps || typeof deps.launchOne !== 'function') throw new Error('launch-crew: launchOne-missing');
    if (typeof deps.refuseStart !== 'function') throw new Error('launch-crew: refuseStart-missing');
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    let running = false;

    async function run(crew) {
      if (!crew || typeof crew.label !== 'string' || !Array.isArray(crew.panes)
          || crew.panes.length < 1 || crew.panes.length > MAX_PANES) {
        log('[crew] refused: not a crew from main\n');
        return { ok: false, started: 0, notStarted: [], reason: 'crew-invalid' };
      }
      if (running) {
        log(`[crew] refused "${crew.label}": a crew is already starting\n`);
        return { ok: false, started: 0, notStarted: crew.panes.map(paneLabel), reason: 'crew-busy' };
      }
      // Fix four, item 4: a Builder pane's task is its opening message. A task the opening-prompt rule
      // refuses (main marked it, crew-presets.js) stops the whole crew before anything starts, naming
      // the pane and the character, rather than starting some panes or one without its brief.
      const blocked = crew.panes.map((p, i) => (p && typeof p.openingRefused === 'string' ? `${paneLabel(p, i)}: its task has ${p.openingRefused}, which an opening message can't carry` : null)).filter(Boolean);
      if (blocked.length) {
        log(`[crew] refused "${crew.label}" before starting anything: ${blocked.join('; ')}\n`);
        return { ok: false, started: 0, notStarted: crew.panes.map(paneLabel), reason: 'opening-refused', detail: blocked.join('; ') };
      }
      running = true;
      let started = 0;
      try {
        log(`\n[crew] starting "${crew.label}": ${crew.panes.length} pane(s)\n`);
        for (let i = 0; i < crew.panes.length; i++) {
          const rest = () => crew.panes.slice(i).map((p, j) => paneLabel(p, i + j));
          if (deps.refuseStart(`crew "${crew.label}", ${paneLabel(crew.panes[i], i)}`)) {
            log(`[crew] stopped "${crew.label}" after ${started} of ${crew.panes.length}: Pause all is on\n`);
            return { ok: false, started, notStarted: rest(), reason: 'paused' };
          }
          let outcome = false;
          let refusal = '';
          try { outcome = await deps.launchOne(crew.panes[i], (why) => { refusal = typeof why === 'string' ? why.slice(0, 600) : ''; }); }
          catch (error) {
            log(`[crew] ${paneLabel(crew.panes[i], i)} threw: ${(error && error.message) || String(error)}\n`);
            outcome = false;
          }
          if (outcome === 'unconfirmed') {
            // Main gave no answer in time: the pane may still start, so it is never called "not started".
            log(`[crew] stopped "${crew.label}" after ${started} of ${crew.panes.length}: ${paneLabel(crew.panes[i], i)} has no start confirmation\n`);
            return { ok: false, started, notStarted: rest(), reason: 'pane-unconfirmed' };
          }
          if (outcome !== true) {
            log(`[crew] stopped "${crew.label}" after ${started} of ${crew.panes.length}: ${paneLabel(crew.panes[i], i)} did not start${refusal ? ` (main refused it: ${refusal})` : ''}\n`);
            return Object.assign({ ok: false, started, notStarted: rest(), reason: 'pane-failed' }, refusal ? { refusal } : {});
          }
          started += 1;
        }
        log(`[crew] "${crew.label}" started: ${started} of ${crew.panes.length}\n`);
        return { ok: true, started, notStarted: [], reason: null };
      } finally {
        running = false;
      }
    }

    return { run, isRunning: () => running };
  }

  // The short line shown under the crew picker, built from main's checked crew.
  function describeCrew(crew) {
    if (!crew || !Array.isArray(crew.panes)) return '';
    // Each pane's task is shown too (cut to 40 characters), so Blue reads what a crew will brief its
    // panes with before he launches it.
    const cut = (t) => (t.length > 40 ? `${t.slice(0, 39)}…` : t);
    // A Builder pane opens with its task as its opening message; a Plain pane can't take one, which is
    // said next to it; a task the opening-prompt rule refuses is named before launch.
    return crew.panes.map((p) => (p.role === 'plain' ? `Plain ${p.cli}` : `Builder${p.hard ? ' (Opus)' : ''}`)
      + (p.name ? ` "${p.name}"` : '') + (p.task ? `: ${cut(p.task)}` : '')
      + (p.task && p.opensWithoutTask ? ' (opens without its task)' : '')
      + (typeof p.openingRefused === 'string' ? ` (can't start: ${p.openingRefused} in its task)` : '')).join(' · ');
  }

  const api = { MAX_PANES, createCrewLauncher, describeCrew, paneLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccLaunchCrew = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
