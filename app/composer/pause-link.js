'use strict';

// S80 part 3: the one pause (docs/COMPOSER-V1.md V10). Blue's Pause all button lives in the window
// (renderer/pause-all.js); the Composer's own pause lives in the dispatch core (dispatch-server.js).
// This joins them on main's side, with every dependency injected:
//
//   lastPause(readBack)       what the Composer's event log last said: { paused, since, unreadable }. A
//                             log that can't be read, or a damaged line after the last pause or resume
//                             on record (it could have been one), counts as paused and says why
//   createPauseLink(deps) ->
//     set(on)                 Blue's own click, over main's fixed `composer-pause-set` call. Pauses or
//                             resumes the core and answers its real state:
//                             { ok, handled, paused, since, problem?, reason? }. `handled` is true when
//                             the core itself paused (it sends its lanes' Esc), else the window does.
//                             ok is false only when the state asked for isn't the state it is in
//     state()                 { on, handled, paused, since, reason }, for the window as it opens
//     isPaused()              what the Composer pane's start asks. A check that throws counts as paused
//     startPaused()           { since } or null: how a core built now must start
//     onCoreEvent(event)      a pause the Composer made ("pause all" as its own tool call) reaches the
//                             window, so the banner and Resume all show. Nothing else is sent: only
//                             Blue's click resumes, and his own click is already on the screen. A lane
//                             that pause could not reach follows as the state's `problem`
//
// Before a core exists the pause comes from the log, from Blue's saved button (settings.json
// uiPausedSince) or from his latest click in this run, which wins. With the Composer's setting off the
// window hears `on: false`, and nothing changes for it.

const { sliceWhole } = require('../slice-whole');
const { PROBLEM } = require('./event-log');

const why = (e) => sliceWhole(String((e && e.message) || e || 'error'), 200);
const BAD_LINES = new Set([PROBLEM.TORN, PROBLEM.CORRUPT]);

function lastPause(readBack) {
  if (!readBack || readBack.state !== 'ok') {
    return { paused: true, since: null, unreadable: (readBack && readBack.reason) || 'the event log is not open' };
  }
  let last = null;
  for (const r of readBack.records || []) if (r.kind === 'pause' || r.kind === 'resume') last = r;
  const after = last ? last.line : 0;
  const bad = (readBack.problems || []).find((p) => BAD_LINES.has(p.kind) && p.line > after);
  if (bad) return { paused: true, since: last && last.kind === 'pause' ? last.at : null, unreadable: `line ${bad.line} of the event log is damaged` };
  return last && last.kind === 'pause' ? { paused: true, since: last.at, unreadable: null } : { paused: false, since: null, unreadable: null };
}

/**
 * deps:
 *   composerOn()        the Composer's setting is on
 *   core()              the dispatch core, or null before it is built
 *   readBack()          the event log's read-back at start-up
 *   append(event)       writes one record to the event log: { ok } or { ok: false, reason }
 *   savedPause()        settings.json uiPausedSince (Blue's button, kept over a restart)
 *   resumed()           Blue resumed: a Composer pane held by the pause starts
 *   send(state)         tells the window the Composer paused
 *   log(line)           the app's error log
 *   now()               () => Date (tests)
 */
function createPauseLink(deps) {
  const d = deps || {};
  for (const k of ['composerOn', 'core', 'readBack', 'append', 'savedPause', 'resumed', 'send', 'log']) {
    if (typeof d[k] !== 'function') throw new TypeError(`pause-link: ${k} is required`);
  }
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const log = (line) => { try { d.log(line); } catch { /* the answer still says it */ } };
  let held = null; // the pause before a core exists: { paused, since, reason }
  let logged = null; // whether the event log's last word is "paused"; null until it was read

  function before() {
    if (held) return held;
    const l = lastPause(d.readBack());
    logged = l.paused;
    let saved = null;
    let unreadable = l.unreadable;
    try { saved = d.savedPause(); } catch (e) { unreadable = unreadable || `the settings could not be read: ${why(e)}`; }
    const button = typeof saved === 'string' && !Number.isNaN(Date.parse(saved)) ? saved : null;
    if (!button && saved !== null && saved !== undefined) unreadable = unreadable || 'the saved Pause all time is not a time';
    const reason = unreadable ? `Mako could not read whether the Composer was paused (${unreadable}), so it started paused` : null;
    held = l.paused || button || unreadable
      ? { paused: true, since: button || l.since || now().toISOString(), reason }
      : { paused: false, since: null, reason: null };
    return held;
  }

  function isPaused() {
    const c = d.core();
    return c ? c.isPaused() !== false : before().paused;
  }

  function current() {
    const c = d.core();
    if (!c) { const b = before(); return { handled: false, paused: b.paused, since: b.since, reason: b.reason }; }
    const s = c.snapshot();
    return { handled: true, paused: s.paused, since: s.paused_since, reason: null };
  }

  function state() {
    let on = true; // settings that can't be read never say "off": before() then says why it is paused
    try { on = d.composerOn(); } catch { /* as above */ }
    if (!d.core() && !on) return { on: false, handled: false, paused: false, since: null, reason: null };
    return { on: true, ...current() };
  }

  // The log must say what the core starts from, so the next start-up reads it back.
  function record(kind) {
    const r = d.append({ kind, by: 'button' });
    if (r && r.ok === true) { logged = kind === 'pause'; return null; }
    const problem = `${kind} not recorded: ${(r && r.reason) || 'no answer from the event log'}`;
    log(`[composer] ${problem}`);
    return problem;
  }

  function startPaused() {
    const b = before();
    if (!b.paused) return null;
    if (!logged) record('pause');
    return { since: b.since };
  }

  async function set(on) {
    if (typeof on !== 'boolean') { log('[composer] a pause call was refused (bad-pause)'); return { ok: false, handled: false, reason: 'bad-pause' }; }
    let problem = null;
    try {
      const c = d.core();
      if (c) {
        if (on) problem = await c.pauseAll('button');
        else problem = (await c.resumeAll('button')).problem;
      } else {
        before();
        held = on ? { paused: true, since: held.since || now().toISOString(), reason: null } : { paused: false, since: null, reason: null };
        // Only a log that says "paused" needs the word that it is over, and only while the Composer is on.
        if (!on && logged && d.composerOn()) problem = record('resume');
      }
    } catch (e) {
      problem = why(e);
      log(`[composer] ${on ? 'Pause all' : 'Resume all'} met a problem in the Composer (${problem})`);
    }
    let real;
    try { real = current(); } catch (e) { return { ok: false, handled: false, reason: why(e) }; }
    if (!on && !real.paused) {
      try { d.resumed(); } catch (e) { log(`[composer] the Composer pane could not be started after Resume all (${why(e)})`); }
    }
    return { ok: real.paused === on, handled: real.handled, paused: real.paused, since: real.since, ...(problem ? { problem: sliceWhole(problem, 300) } : {}) };
  }

  function onCoreEvent(event) {
    const paused = !!event && event.type === 'paused' && event.by === 'phrase';
    const problem = event && typeof event.pause_problem === 'string' ? sliceWhole(event.pause_problem, 300) : null;
    if (!paused && !problem) return;
    if (problem) log(`[composer] its Pause all met a problem: ${problem}`);
    try { d.send({ ...state(), ...(problem ? { problem } : {}) }); } catch (e) { log(`[composer] the window could not be told that the Composer paused (${why(e)})`); }
  }

  return { set, state, isPaused, startPaused, onCoreEvent };
}

module.exports = { lastPause, createPauseLink };
