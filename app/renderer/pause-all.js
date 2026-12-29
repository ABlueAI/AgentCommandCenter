((global) => {
  'use strict';
  // S19: what Pause all does to the panes (docs/DESIGN-BRIEF-1.1.md 5.2, V10). S66 built the button,
  // the "Paused since" banner and the one paused state; this module gives it its effect:
  //
  //   * every pane whose status is `working` gets one Esc (Claude Code's interrupt), once, when Pause
  //     all turns on;
  //   * nothing is killed: this module has no path to pty-kill, only the one write;
  //   * panes waiting on Blue (`attention`, `turn ended`), idle ones, and panes with no trusted status
  //     (shells, Gemini panes, `unknown`, Claude status off) get nothing; the waiting ones and the
  //     ones with no status are counted in the notice and named in Logs, so Blue knows which panes
  //     still wait for him and which weren't interrupted;
  //   * issue #1153: a pane keeps reading `attention` while a command Blue has just allowed runs (no
  //     status event says it was allowed; pane-status-freshness.js, "Three costs"). Such a pane counts
  //     as working, only when all of this holds: it asked in the middle of a turn (`attention` came
  //     straight from `working`, so not the reminder of a finished pane), Blue has sent an answering key
  //     since, and its screen shows no question. In any doubt it is left alone, as a waiting pane is;
  //   * the Esc is requested through a one-way message (cc.ptyWrite); main doesn't confirm delivery,
  //     so the notice says "requested", never "delivered";
  //   * nothing new starts while paused: `refuseStart()` says so, and the app refuses the pane;
  //   * Resume all sends nothing: panes stay where Pause left them until Blue types;
  //   * S80 part 3: the Composer pauses and resumes with it (docs/COMPOSER-V1.md V10). Blue's click is
  //     passed to main (deps.composerPause), whose dispatch core sends its own lanes' Esc, so this
  //     module leaves those panes alone (a second Esc in Claude Code opens its rewind menu). If the
  //     Composer isn't running, or can't be reached, they get their Esc from here after all.
  //
  // Process control, so it is a sensitive area (AGENTS.md): it gets a second review.
  //
  // IIFE, like the other renderer modules: classic <script> files share one global scope.

  const WORKING = 'working';
  // The states in which a pane waits on Blue: Pause all leaves them alone, and the notice counts them,
  // so Blue knows those panes are waiting for him, not paused.
  const WAITING = Object.freeze(['attention', 'turn ended']);
  const ESC = '\u001b';
  // The keys that answer Claude Code's question: a menu digit, Enter, or "y". Arrows only move the cursor.
  const ANSWER = /^(?:[1-9]|\r|y)$/i;
  // The keys with which Blue stops the turn himself: Esc and Ctrl+C.
  const STOPS = /^[\u001b\u0003]$/;
  // Words and marks of an open question that brain-stage.js readPrompt may not take for a menu (a low
  // pane shows only part of it).
  const ASKING = /\bdo you want to\b|\besc to cancel\b|\benter to (?:select|confirm|submit)\b|^[\s│|]*[❯›>]\s*[1-9][.)]\s/i;
  const ASKING_LINES = 15;

  /** Whether a pane's last lines (brain-stage.js screenLines) show a question. Lines that can't be
   *  read count as a question, so a pane is never sent Esc on a guess. */
  function questionOnScreen(lines, readPrompt) {
    if (!Array.isArray(lines) || typeof readPrompt !== 'function') return true;
    return !!readPrompt(lines) || lines.slice(-ASKING_LINES).some((l) => ASKING.test(String(l)));
  }

  /**
   * deps: {
   *   write(paneId, data)   sends bytes to one live pane (cc.ptyWrite),
   *   livePanes() -> ids     the panes that exist now (the app's terms map),
   *   questionOpen(paneId)  optional: false when the pane's screen shows no question. Without it, or
   *                         when it throws, a pane that reads "needs you" is left alone,
   *   log(line), notify(text, ms),
   *   composerPause(on)     optional: passes Blue's click to main; resolves { ok, handled, paused, since,
   *                         problem?, reason? } (app/composer/pause-link.js),
   *   showPaused(since)     optional: puts the shell's banner back when the Composer stayed paused,
   * }
   * Returns { noteView(view), noteInput(paneId, data), forget(paneId), setPaused(pausedSince) -> report, isPaused(),
   *           noteComposerLane(paneId), tellComposer(on), refuseStart(what) -> true if refused, stateOf(paneId) }.
   */
  function createPauseAll(deps) {
    if (!deps || typeof deps.write !== 'function') throw new Error('pause-all: write-missing');
    if (typeof deps.livePanes !== 'function') throw new Error('pause-all: livePanes-missing');
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const notify = typeof deps.notify === 'function' ? deps.notify : () => {};

    const states = new Map(); // paneId -> last status word from main's token-free view
    const midTurn = new Set();  // panes whose `attention` came straight from `working`
    const answered = new Set(); // of those, the ones Blue has sent an answering key since
    let paused = null;        // the shell's pausedSince, or null
    const lanes = new Set();  // panes the Composer started
    let asked = 0;            // grows at each call to the Composer: an answer Blue has overtaken is dropped

    function noteView(view) {
      if (!view || typeof view.paneId !== 'string' || !view.paneId) return false;
      // A status that only aged out (no new hook event for 2 minutes; pane-status-freshness.js) is not
      // a change: keep the last trusted state, as S05's toasts do. `attention` is never refreshed while
      // Blue is away, so without this a waiting pane would drop out after 2 minutes.
      // So a pane whose last trusted state is `working` (a long tool call ages it out) still gets Esc.
      if (view.state === 'unknown' && view.reason === 'stale') return false;
      const was = states.get(view.paneId);
      const now = typeof view.state === 'string' ? view.state : 'unknown';
      states.set(view.paneId, now);
      if (now !== was) { // a heartbeat repeats the same state and changes nothing here
        answered.delete(view.paneId);
        if (now === 'attention' && was === WORKING) midTurn.add(view.paneId);
        else midTurn.delete(view.paneId);
      }
      return true;
    }
    // What Blue sent to a pane: his keys there, or his answer on the brain tab's card.
    function noteInput(paneId, data) {
      if (!midTurn.has(paneId) || typeof data !== 'string') return;
      if (ANSWER.test(data)) answered.add(paneId);
      else if (STOPS.test(data)) answered.delete(paneId);
    }
    // Reads "needs you", but runs on what Blue answered (issue #1153).
    function runsAfterAnswer(paneId) {
      if (!answered.has(paneId) || typeof deps.questionOpen !== 'function') return false;
      try { return deps.questionOpen(paneId) === false; }
      catch { log(`[pause-all] the screen of ${paneId} could not be read (screen-failed); it is left as it is\n`); return false; }
    }
    function forget(paneId) { lanes.delete(paneId); midTurn.delete(paneId); answered.delete(paneId); return states.delete(paneId); }
    function noteComposerLane(paneId) { lanes.add(paneId); }
    function stateOf(paneId) { return states.has(paneId) ? states.get(paneId) : null; }
    function isPaused() { return paused !== null; }

    // The Composer's lanes that were working when Pause all came on, once it is known that the
    // Composer did not pause them itself.
    function interruptLanes(ids) {
      const sent = [];
      const failed = [];
      for (const id of ids) {
        if (states.get(id) !== WORKING) continue;
        try { deps.write(id, ESC); sent.push(id); } catch { failed.push(id); }
      }
      if (sent.length) log(`[pause-all] Esc requested for ${sent.length} Composer lane(s) (${sent.join(', ')}), delivery not confirmed\n`);
      if (failed.length) {
        log(`[pause-all] Esc could not be sent to ${failed.join(', ')} (write-failed)\n`);
        notify(`${failed.length} Composer lane(s) could not be interrupted (see Logs).`, 10000);
      }
    }

    // Passes Blue's click on. `ids` are the lanes left for the Composer to interrupt.
    function tellComposer(on, ids) {
      if (typeof deps.composerPause !== 'function') { if (on) interruptLanes(ids || []); return Promise.resolve(null); }
      const mine = ++asked;
      const done = (a) => {
        const ok = !!a && a.ok === true;
        const text = String((a && (a.problem || a.reason)) || (ok ? '' : 'no answer')).slice(0, 300);
        const brief = text.slice(0, 100); // the notice holds 240 characters; Logs have it whole
        if (mine !== asked) {
          if (text) log(`[pause-all] an earlier ${on ? 'Pause all' : 'Resume all'} met a problem in the Composer (${text}); a later click replaced it\n`);
          return a;
        }
        if (on && !(ok && a.handled === true)) interruptLanes(ids || []);
        if (ok) {
          if (text) { log(`[pause-all] the Composer: ${text}\n`); notify(`${on ? 'Paused' : 'Resumed'}, but the Composer reported a problem (see Logs): ${brief}`, 10000); }
          return a;
        }
        log(`[pause-all] ${on ? 'Pause all' : 'Resume all'} did not reach the Composer (${text})\n`);
        if (on) notify(`The Composer could not be paused, so it may still start work. Close Mako to stop it. (${brief})`, 0);
        else {
          notify(`The Composer did not resume, so Mako stays paused. Choose Resume all to try again. (${brief})`, 0);
          if (typeof deps.showPaused === 'function') deps.showPaused(a && a.since);
        }
        return a;
      };
      let p;
      try { p = Promise.resolve(deps.composerPause(on)); } catch (e) { p = Promise.reject(e); }
      return p.then(done, (e) => done({ ok: false, reason: String((e && e.message) || e || 'error') }));
    }

    // The one place the Esc is sent. Only on the off-to-on edge: a repeated "on" (a restart that
    // restores the paused state, or the shell re-emitting) sends nothing, so no pane gets Esc twice.
    // opts.restored: the pause was on already (a restart), so no pane gets Esc. opts.fromComposer: the
    // Composer paused itself and its own lanes; Blue's panes still get their Esc. Neither tells it back.
    function setPaused(pausedSince, opts) {
      const on = typeof pausedSince === 'string' && pausedSince.length > 0;
      const was = paused !== null;
      paused = on ? pausedSince : null;
      const report = { changed: on !== was, escaped: [], failed: [], untouched: 0, waiting: [], noStatus: [], lanes: [], answered: [] };
      if (!report.changed) return report;
      if (!on) { log('[pause-all] resumed: nothing sent; panes go on when you type\n'); notify('Resumed. New panes can start again.', 5000); tellComposer(false); return report; }
      if (opts && opts.restored) { log('[pause-all] paused state restored at startup; nothing sent\n'); return report; }
      let live;
      try { live = deps.livePanes(); } catch { live = null; }
      if (!Array.isArray(live)) {
        if (!(opts && opts.fromComposer)) tellComposer(true, []);
        log('[pause-all] could not list the panes (list-failed); no Esc sent\n');
        notify('Pause all is on, but Mako could not list the panes, so none were interrupted. New panes won\'t start.', 10000);
        return report;
      }
      for (const id of live) {
        const st = states.get(id);
        if (st === undefined || st === 'unknown') { report.noStatus.push(id); continue; }
        const ran = st !== WORKING && runsAfterAnswer(id);
        if (st !== WORKING && !ran) { report.untouched += 1; if (WAITING.includes(st)) report.waiting.push(id); continue; }
        // The Composer goes by the same status, so it leaves an answered lane alone: its Esc is sent here.
        if (lanes.has(id) && !ran) { report.lanes.push(id); continue; }
        try { deps.write(id, ESC); report.escaped.push(id); if (ran) { report.answered.push(id); answered.delete(id); } }
        catch { report.failed.push(id); }
      }
      // cc.ptyWrite is a one-way message: main doesn't confirm delivery, so this says "requested".
      log(`[pause-all] paused: Esc requested for ${report.escaped.length} working pane(s)${report.escaped.length ? ` (${report.escaped.join(', ')})` : ''}, delivery not confirmed${report.answered.length ? ` (${report.answered.join(', ')} still read "needs you", but ran on after your answer)` : ''}; ${report.untouched} not working, left as they are${report.waiting.length ? ` (${report.waiting.length} waiting on you: ${report.waiting.join(', ')})` : ''}; ${report.noStatus.length} with no Claude status, not interrupted${report.noStatus.length ? ` (${report.noStatus.join(', ')})` : ''}; nothing killed${report.lanes.length ? `; ${report.lanes.length} Composer lane(s) left to the Composer (${report.lanes.join(', ')})` : ''}\n`);
      if (report.failed.length) log(`[pause-all] Esc could not be sent to ${report.failed.join(', ')} (write-failed)\n`);
      const n = report.waiting.length;
      const waitingText = n ? ` ${n} ${n === 1 ? 'pane is' : 'panes are'} waiting on you, so ${n === 1 ? 'it was' : 'they were'} left as ${n === 1 ? 'it is' : 'they are'}.` : '';
      const noStatusText = report.noStatus.length ? ` ${report.noStatus.length} pane(s) have no Claude status, so they were not interrupted.` : '';
      const failedText = report.failed.length ? ` ${report.failed.length} could not be interrupted (see Logs).` : '';
      const lead = opts && opts.fromComposer ? 'The Composer paused everything.' : 'Paused.';
      notify(`${lead} Esc requested for ${report.escaped.length} working pane(s); nothing was killed.${waitingText}${noStatusText}${failedText}`, (report.failed.length || report.noStatus.length || n) ? 10000 : 6000);
      if (!(opts && opts.fromComposer)) tellComposer(true, report.lanes);
      return report;
    }

    // Called before any new pane starts. True means refused (and said so).
    function refuseStart(what) {
      if (paused === null) return false;
      const label = typeof what === 'string' && what ? what.slice(0, 60) : 'a new pane';
      log(`[pause-all] refused to start ${label}: Pause all is on (paused)\n`);
      notify('Pause all is on, so nothing new starts. Choose Resume all first.', 6000);
      return true;
    }

    return { noteView, noteInput, forget, noteComposerLane, setPaused, tellComposer, asks: () => asked, isPaused, refuseStart, stateOf };
  }

  // The window opened (or reloaded): the banner takes the Composer's real state. `show(since, opts)`
  // turns the shell's pause on. A pause only the shell knows is passed on; pausing needs no click.
  // `overtaken()` is true once Blue has clicked since the state was asked for: his click wins.
  function matchComposer(state, deps) {
    if (!state || state.on !== true) return 'off';
    if (deps.overtaken()) return 'overtaken';
    if (state.paused === true) {
      if (!deps.isPaused()) deps.show(state.since, { restored: true });
      if (state.reason) { deps.log(`[pause-all] ${state.reason}\n`); deps.notify(`Choose Resume all to go on. ${state.reason}.`, 0); }
      return 'paused';
    }
    if (deps.isPaused()) { deps.tellComposer(true); return 'told'; }
    return 'running';
  }

  const api = { WORKING, WAITING, ESC, questionOnScreen, createPauseAll, matchComposer };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPauseAll = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
