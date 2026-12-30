'use strict';

// S80 part 2c (b): Send, the one path from the brain tab's message box to the Composer pane.
//
//   send(text, picks)   checks Blue's message, refuses the safe phrase (safe-phrase.js checkOutgoingText),
//                types it into the running Composer pane as one bracketed paste, then Enter, and then
//                marks it as Blue's in the dispatch core (core.noteBlueMessage: a `message` record
//                from Blue in the Composer's event log; S77's taint is left as it is, since the
//                pane may be mid-turn: see dispatch-server.js). Answers { ok: true, notice? } or { ok: false, reason, detail }, and never
//                echoes the text in a refusal or a log line.
//
// Main calls it only from the trusted window (handleTrustedIpc 'composer-send'), and the brain tab
// calls that only on a real submit (a key press or click, isTrusted), never from code. Main can't
// tell a real submit from code in the trusted window, the same limit every trusted call has.
//
// Order: the words reach the pane first and are marked as Blue's after, so a write that fails
// never records words the Composer never got. One send at a time.

const { pickLine } = require('./message-picks');

const MAX_CHARS = 8000; // contracts.js `message` record: Text(8000)
// Nothing typed may end the bracketed paste (ESC [ 2 0 1 ~), press Enter or send another key: the
// same rule as contracts.js TYPED_CONTROL, with tab and newline allowed.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';
// Enter goes as its own write after this gap, as admission-pty-boundary.js SUBMIT_DELAY_MS does:
// Claude Code took one paste-and-CR burst as pasted input and left it unsent (v2.1.283, noted there).
const SUBMIT_DELAY_MS = 300;

const REASONS = Object.freeze({
  composer_off: 'The Composer pane is not running',
  empty: 'There is nothing to send',
  too_long: `A message to the Composer is at most ${MAX_CHARS} characters`,
  control_characters: 'The message holds a control character, so it was not sent',
  busy: 'The last message is still being sent',
  bad_pick: 'A pick under Repo, Tier or Model can\'t be used',
  phrase_in_talk_box: 'That looks like the safe phrase, so it was not sent to Mako. The phrase is typed only in the app\'s own phrase box.',
  phrase_check_failed: 'The safe-phrase check could not run, so the message was held',
  phrase_check_capped: 'The message is too long for the safe-phrase check to read in full, so it was held',
  pane_changed: 'The Composer pane restarted while the message was checked, so it was not sent',
  write_failed: 'The message could not be typed into the Composer pane',
  enter_failed: 'The message was pasted into the Composer pane, but Enter could not be pressed, so it is not sent. Its words are still in the pane\'s input, which Mako does not show yet: restart the Composer pane before you send again',
  leftover_text: 'The last message is still unsent in the Composer pane\'s input (Enter could not be pressed), and the next one would go out with it: restart the Composer pane first',
});
const OFF_STATES = new Set(['missing', 'changed', 'unreadable', 'unavailable']);

/**
 * deps:
 *   paneId()                 the running Composer pane's id, or null (composer-pane.js status())
 *   write(paneId, data)      types into that pane (composer-pane-host.js write): true, or false when gone
 *   sleep(ms)                resolves after ms (the gap before Enter)
 *   getSafePhrase()          main's safe phrase (may throw when it could not be opened)
 *   core()                   the dispatch core, or null before the Composer is built
 *   log(line)                the app's log; never receives the text
 *   repos()                  the repository names on the rail (only read when Blue picked one)
 */
function createComposerSend(deps) {
  const d = deps || {};
  for (const k of ['paneId', 'write', 'sleep', 'getSafePhrase', 'core', 'log', 'repos']) {
    if (typeof d[k] !== 'function') throw new TypeError(`composer-send: ${k} is required`);
  }
  const log = (line) => { try { d.log(line); } catch { /* the answer still says it */ } };
  let busy = false;
  // The pane whose input still holds a paste Enter never reached: nothing more goes into it, or the
  // next Enter would send both messages as one. A restarted pane has a new id, so it clears.
  let leftoverIn = null;

  function refuse(reason, detail) {
    const words = detail ? `${REASONS[reason]} (${detail})` : REASONS[reason];
    log(`[composer] Send refused: ${reason}`);
    return { ok: false, reason, detail: words };
  }

  async function checkPhrase(text) {
    let sp;
    try { sp = d.getSafePhrase(); } catch (e) {
      return { refusal: refuse('phrase_check_failed', (e && e.code) || 'the safe phrase could not be opened') };
    }
    if (!sp || typeof sp.checkOutgoingText !== 'function') return { refusal: refuse('phrase_check_failed', 'the safe phrase is still opening') };
    let res;
    try { res = await sp.checkOutgoingText(text); } catch (e) {
      return { refusal: refuse('phrase_check_failed', (e && e.code) || 'error') };
    }
    if (!res || res.ok !== true) {
      return { refusal: refuse(res && res.code === 'phrase_in_talk_box' ? 'phrase_in_talk_box' : 'phrase_check_failed', res && res.code !== 'phrase_in_talk_box' ? res.reason : undefined) };
    }
    if (res.checked === true) return { notice: null };
    if (res.capped) return { refusal: refuse('phrase_check_capped', res.reason) };
    // No usable phrase is stored. Never set: nothing to compare, the message goes. Any other state
    // (missing, changed, unreadable, unavailable): a phrase may exist but can't be compared, so the
    // message goes with a visible notice that the check is off (docs/COMPOSER-CONTRACTS.md).
    if (res.state === 'not_set') return { notice: null };
    if (!OFF_STATES.has(res.state)) return { refusal: refuse('phrase_check_failed', 'unexpected answer') };
    return { notice: `The safe-phrase check is off (${res.reason || res.state || 'no reason'}), so this message was not checked for it.` };
  }

  // picks: what Blue chose on the box's chips, { repo, tier, model } (message-picks.js); optional.
  async function send(text, picks) {
    if (typeof text !== 'string') return refuse('empty');
    const msg = text.replace(/\r\n?/g, '\n');
    if (!msg.trim()) return refuse('empty');
    if (msg.length > MAX_CHARS) return refuse('too_long');
    if (CONTROL.test(msg)) return refuse('control_characters');
    const pick = pickLine(picks, d);
    if (!pick.ok) return refuse('bad_pick', pick.detail);
    // The safe-phrase check below reads Blue's words alone; the picks' line joins them after it.
    const full = pick.line ? `${msg}\n\n${pick.line}` : msg;
    if (full.length > MAX_CHARS) return refuse('too_long', 'your picks count too');
    const id = d.paneId();
    if (!id) return refuse('composer_off');
    if (leftoverIn === id) return refuse('leftover_text');
    if (busy) return refuse('busy');
    busy = true;
    try {
      const phrase = await checkPhrase(msg);
      if (phrase.refusal) return phrase.refusal;
      if (d.paneId() !== id) return refuse('pane_changed');
      let wrote = false;
      try { wrote = d.write(id, `${PASTE_START}${full}${PASTE_END}`) === true; } catch (e) {
        return refuse('write_failed', (e && e.code) || 'error');
      }
      if (!wrote) return refuse('write_failed', 'the pane has ended');
      await d.sleep(SUBMIT_DELAY_MS);
      // Enter only into the pane that got the paste.
      if (d.paneId() !== id) return refuse('enter_failed', 'the pane restarted');
      let entered = false;
      try { entered = d.write(id, '\r') === true; } catch (e) {
        leftoverIn = id;
        return refuse('enter_failed', (e && e.code) || 'error');
      }
      if (!entered) { leftoverIn = id; return refuse('enter_failed', 'the pane has ended'); }
      const notices = phrase.notice ? [phrase.notice] : [];
      const core = d.core();
      let why = null;
      if (!core || typeof core.noteBlueMessage !== 'function') why = 'the Composer is not built';
      else {
        try { why = core.noteBlueMessage(id, full); } catch (e) { why = (e && e.message) || 'error'; }
      }
      if (why) {
        log(`[composer] Blue's message reached the Composer pane but was not marked as his: ${why}`);
        notices.push(`Sent, but not marked as yours in the Composer's log (${why}).`);
      }
      return notices.length ? { ok: true, notice: notices.join(' ') } : { ok: true };
    } finally {
      busy = false;
    }
  }

  return { send };
}

module.exports = { createComposerSend, MAX_CHARS, REASONS, SUBMIT_DELAY_MS };
