'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V4): Blue's "start" for a brief covers only the text he was shown.
// Pure: it makes the fingerprint of a brief and what the card shows of it. The dispatch core
// (dispatch-server.js) keeps the brief that waits for Blue and compares.
//
//   briefId(pane_id, args)  SHA-256 (64 hex) over the pane and every field the Composer writes: the
//                           brief, its done checks, Blue's words and the evidence, as the Composer
//                           sent them (a stored value is named by its var_ id, whose content never
//                           changes). A field that is absent and one that is empty differ.
//   shown(args)             the same fields, for Blue's card
// What the app itself adds to the paste (a failed worker's own report, on its one retry; the markers
// around untrusted text) is not in the fingerprint: the Composer can't choose it.

const crypto = require('crypto');

const BRIEF_ID_RE = /^[0-9a-f]{64}$/;
const FIELDS = Object.freeze(['brief', 'done_checks', 'blue_words', 'evidence']);

function shown(args) {
  const out = {};
  for (const f of FIELDS) if (args[f] !== undefined) out[f] = Array.isArray(args[f]) ? [...args[f]] : args[f];
  return out;
}

function briefId(paneId, args) {
  const parts = [paneId, ...FIELDS.map((f) => (args[f] === undefined ? null : args[f]))];
  return crypto.createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

module.exports = { briefId, shown, BRIEF_ID_RE, FIELDS };
