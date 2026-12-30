'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V4): Blue's "start" for a brief covers only the text he was shown.
// Pure: it makes the fingerprint of a brief and what the card shows of it. The dispatch core
// (dispatch-server.js) keeps the brief that waits for Blue and compares.
//
//   briefId(pane_id, args, reportId, failure)  SHA-256 (64 hex) over the pane and every field the Composer writes: the
//                           brief, its done checks, Blue's words and the evidence, as the Composer
//                           sent them (a stored value is named by its var_ id, whose content never
//                           changes). A field that is absent and one that is empty differ.
//                           reportId: the held report (var_ id) the app adds on a failed lane's retry;
//                           failure: which failure the retry follows, so an approval never outlives it
//   shown(args)             the same fields, for Blue's card
//   storedIds(args)         the stored values the text names, which the card opens (openHeld)
//   hidden(args)            the first character Blue can't see, as "the brief, U+200B", or null: such a brief never waits
//                           for his approval, since he couldn't read what he approves
//   showHidden(text)        a worker's or a page's text for the card, each such character written out ("[U+200B]")

const crypto = require('crypto');
const { stripHidden } = require('../spotlight');

const BRIEF_ID_RE = /^[0-9a-f]{64}$/;
const FIELDS = Object.freeze(['brief', 'done_checks', 'blue_words', 'evidence']);

function shown(args) {
  const out = {};
  for (const f of FIELDS) if (args[f] !== undefined) out[f] = Array.isArray(args[f]) ? [...args[f]] : args[f];
  return out;
}

const texts = (args) => FIELDS.flatMap((f) => (args[f] === undefined ? [] : args[f]));
const storedIds = (args) => [...new Set(texts(args).join('\n').match(/var_[0-9a-f]{16}/g) || [])];
// stripHidden's classes, and every other character Unicode says to draw as nothing.
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
const NAMES = { brief: 'the brief', done_checks: 'the done checks', blue_words: 'Blue\'s words', evidence: 'the evidence' };
const isUnseen = (ch) => UNSEEN.test(ch) || stripHidden(ch).total > 0;
const codeOf = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
function hidden(args) {
  for (const f of FIELDS) {
    const text = args[f] === undefined ? '' : [].concat(args[f]).join('\n');
    const c = [...text].find(isUnseen);
    if (c) return `${NAMES[f]}, ${codeOf(c)}`;
  }
  return null;
}
const showHidden = (text) => [...text].map((c) => (isUnseen(c) ? `[${codeOf(c)}]` : c)).join('');

function briefId(paneId, args, reportId, failure) {
  const parts = [paneId, reportId === undefined ? null : reportId, failure === undefined ? null : failure, ...FIELDS.map((f) => (args[f] === undefined ? null : args[f]))];
  return crypto.createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

module.exports = { briefId, shown, storedIds, hidden, showHidden, BRIEF_ID_RE, FIELDS };
