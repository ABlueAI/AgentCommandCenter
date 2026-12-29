'use strict';
// S97: the list behind "Blue can open the held words on the card" (docs/PLAN-1.1.md, S97's Tests).
//
// The dispatch core announces each value it holds back from the Composer (`held_words`: who wrote it
// and a reference, never a word of it). This keeps the newest MAX_HELD announcements in main's
// memory, so the window can list them with `composer-held-read` (a fixed, sender-checked IPC call, no
// argument). The words themselves come only from `composer-open-held`, on Blue's own click. The list
// lives as long as this run of Mako, as the core's store does.

const { VAR_ID_RE } = require('./trust-labels');
const { WORD_SOURCES } = require('./held-words');
const { schemas: { Id, RepoPath } } = require('./contracts');

const MAX_HELD = 50;
const isId = (v) => Id.safeParse(v).success;
// A held vault note (read_note, #1098) has a path in the vault, and no pane or lane.
const isNote = (v) => RepoPath.safeParse(v).success && /\.md$/i.test(v);

function createHeldCards(opts = {}) {
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : MAX_HELD;
  const now = typeof opts.now === 'function' ? opts.now : () => new Date();
  const held = new Map(); // caller_id + variable_id -> the entry
  let dropped = 0;

  /** One event from the core's onEvent. Answers true when the list changed. Throws on a held_words
   *  event it can't list, so main names it in Logs: a missing entry is never silent. */
  function note(event) {
    if (!event || typeof event !== 'object' || event.type !== 'held_words') return false;
    const fromNote = event.source === 'vault_note';
    if (!isId(event.caller_id)) throw new TypeError('held words with no usable Composer pane');
    if (fromNote ? !isNote(event.note) : !isId(event.pane_id) || !isId(event.lane_id)) throw new TypeError(fromNote ? 'a held vault note with no usable path' : 'held words with no usable pane or lane');
    if (typeof event.variable_id !== 'string' || !VAR_ID_RE.test(event.variable_id)) throw new TypeError('held words with no usable reference');
    if (!WORD_SOURCES.includes(event.source)) throw new TypeError('held words from an unknown source');
    const key = `${event.caller_id}\u0000${event.variable_id}`;
    if (held.has(key)) return false;
    const from = fromNote ? { note: event.note } : { pane_id: event.pane_id, lane_id: event.lane_id };
    held.set(key, { caller_id: event.caller_id, variable_id: event.variable_id, ...from, source: event.source, at: now().toISOString() });
    while (held.size > max) { held.delete(held.keys().next().value); dropped += 1; }
    return true;
  }

  /** { ok: true, held: [entry, newest first], dropped: how many older ones are no longer listed } */
  const read = () => ({ ok: true, held: [...held.values()].reverse().map((e) => ({ ...e })), dropped });

  return { note, read };
}

module.exports = { createHeldCards, MAX_HELD };
