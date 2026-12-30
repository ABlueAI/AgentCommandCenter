((global) => {
  'use strict';
  // S81 (docs/COMPOSER-V1.md V10): the phrases "pause all" and "resume all" in the brain tab's message
  // box. Mako itself acts on them, with the Composer on or off (Blue, 2026-12-29: "Q76 - 1"): they do
  // what the top bar's Pause all and Resume all do, and go to no pane and not to the Composer.
  //
  //   * only when the phrase is the whole message. Capital letters, spaces around it and one final full
  //     stop still count (dictation adds them); anything longer is an ordinary message;
  //   * typed: on Blue's own Enter, or his Send (taken before the Composer's own Send handler sees it);
  //   * said with Ctrl Space into the box: as soon as the words are in it (`dictated()`, app.js);
  //   * a phrase that did not work says so, by name, and stays in the box. Success shows on the shell's
  //     own banner and notice, never here: a line here could go on saying "done" after a late refusal.
  //
  // Only the box is read, so text in a pane, a report or a reply can't pause or resume anything.
  // Process control, so it is a sensitive area (AGENTS.md).
  //
  // IIFE, like the other renderer modules: classic <script> files share one global scope.

  // -> 'pause' | 'resume' | null
  function phraseIn(text) {
    const m = /^(pause|resume) all\.?$/i.exec(String(text == null ? '' : text).trim());
    return m ? m[1].toLowerCase() : null;
  }

  /**
   * deps: {
   *   form, input            the message box and its text field,
   *   state() -> { since, held }  the shell's pausedSince (or null) and whether new panes are held back;
   *                          null while Pause all is not connected,
   *   setPaused(on)          the shell's own, the one its two buttons call,
   *   pausedText(since)      the banner's own words,
   *   log(line), notify(text, ms),
   * }
   * Returns { dictated() -> true when the box held a phrase }.
   */
  function createPausePhrase(deps) {
    const d = deps || {};
    if (!d.form || !d.input) throw new Error('pause-phrase: box-missing');
    for (const n of ['state', 'setPaused', 'pausedText', 'log', 'notify']) if (typeof d[n] !== 'function') throw new Error(`pause-phrase: ${n}-missing`);
    const line = d.input.ownerDocument.createElement('p');
    line.className = 'mk-meta';
    line.id = 'makoPhraseNote';
    line.setAttribute('role', 'status');
    line.hidden = true;
    d.form.appendChild(line);
    const say = (text) => { line.textContent = text; line.hidden = !text; };

    function failed(phrase, why) {
      const text = `"${phrase}" did not work: ${why}. Use the ${phrase === 'pause all' ? 'Pause all button' : 'Resume all button'} at the top. Details in Logs.`;
      say(text);
      d.notify(text, 0);
    }

    function run(which, how) {
      const phrase = `${which} all`;
      const on = which === 'pause';
      try {
        const before = d.state();
        if (!before) {
          d.log(`[pause-all] REFUSED: "${phrase}" ${how} in the message box, but Pause all is not connected (not-connected)\n`);
          return failed(phrase, 'Pause all is not ready in this window');
        }
        if (!!before.since === on && before.held === on) {
          d.log(`[pause-all] "${phrase}" ${how} in the message box: ${on ? 'already paused' : 'nothing is paused'}, nothing changed\n`);
          d.input.value = '';
          return say(on ? `Nothing changed. ${d.pausedText(before.since)}` : 'Nothing changed. Nothing is paused.');
        }
        d.log(`[pause-all] "${phrase}" ${how} in the message box\n`);
        d.setPaused(on);
        const after = d.state();
        if (!after || !!after.since !== on || after.held !== on) {
          d.log(`[pause-all] "${phrase}" did not take effect (state-unchanged)\n`);
          return failed(phrase, `Mako is ${on ? 'not paused' : 'still paused'}`);
        }
      } catch (e) {
        d.log(`[pause-all] "${phrase}" failed (${String((e && e.name) || 'Error').replace(/[^A-Za-z]/g, '').slice(0, 40)})\n`);
        return failed(phrase, 'Mako met a fault');
      }
      d.input.value = '';
      say('');
    }

    // Takes the key or the Send when the box holds a phrase; everything else goes its usual way.
    function take(e) {
      const which = phraseIn(d.input.value);
      if (!which) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.isTrusted !== true) { d.log(`[pause-all] REFUSED: "${which} all" acts only on your own key press or click (not-blue)\n`); return; }
      run(which, 'typed');
    }
    d.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing || e.repeat) return;
      take(e);
    });
    d.form.addEventListener('submit', take, true);
    // Send is off while the Composer is, so the box says that Enter does it.
    d.input.addEventListener('input', () => { const which = phraseIn(d.input.value); say(which ? `Press Enter to ${which} all.` : ''); });

    return {
      dictated() {
        const which = phraseIn(d.input.value);
        if (which) run(which, 'said');
        return !!which;
      },
    };
  }

  const api = { phraseIn, createPausePhrase };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPausePhrase = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
