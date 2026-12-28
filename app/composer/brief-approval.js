'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V4): Blue's "start" for a brief covers only the text he was shown.
// Pure: it makes the fingerprint of a brief and what the card shows of it. The dispatch core
// (dispatch-server.js) keeps the brief that waits for Blue and compares.
//
//   briefId(pane_id, args, reportId)  SHA-256 (64 hex) over the pane and every field the Composer writes: the
//                           brief, its done checks, Blue's words and the evidence, as the Composer
//                           sent them (a stored value is named by its var_ id, whose content never
//                           changes). A field that is absent and one that is empty differ.
//                           reportId: the held report (var_ id) the app adds on a failed lane's retry
//   shown(args)             the same fields, for Blue's card
//   storedIds(args)         the stored values the text names, which the card opens (openHeld)
//   hidden(args)            true when a field holds characters Blue can't see: such a brief never waits
//                           for his approval, since he couldn't read what he approves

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
const hidden = (args) => texts(args).some((t) => stripHidden(t).total > 0);

function briefId(paneId, args, reportId) {
  const parts = [paneId, reportId === undefined ? null : reportId, ...FIELDS.map((f) => (args[f] === undefined ? null : args[f]))];
  return crypto.createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

module.exports = { briefId, shown, storedIds, hidden, BRIEF_ID_RE, FIELDS };
