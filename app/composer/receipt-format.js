'use strict';

// S80 (docs/COMPOSER-V1.md "V4a"): how a Claude worker is told to write its report.
//
// The app reads a worker's report from the last fenced `mako-receipt` block of the turn's final
// message (contracts.js parseReceiptMessage, through receipt-hook.js and receipt-store.js). A turn
// that ends without a readable one counts as a failure (lane-watch.js, V3a), so every worker must be
// told the exact form. The Codex briefs carry it already (codex-review.js, claim-check.js); this is
// the Claude half.
//
// WHERE IT GOES: the Claude adapter's `send` (adapters.js) types withReceiptFormat(text) into the
// pane: the brief first, then this text, in the same bracketed paste. It goes with EVERY brief, not
// only the first, because every turn's report is counted, and because a long session can lose an
// early instruction when Claude Code compacts it. The event log keeps the brief without it: it is
// the same fixed text each time.
//
// It is Mako's own fixed text. No brief, plan or worker text is put into it, and it holds no control
// character (a test checks both), so it can't end the paste or press Enter.

const { RECEIPT_FENCE, CERTAINTY_LABELS, CONTRACT_VERSION, schemas } = require('./contracts');

// The form shown to the worker. It must pass parseReceiptMessage as it stands (a test checks it),
// so what Mako shows is what Mako accepts. Its outcome is "failed" on purpose: a worker that copies
// it back unchanged is then never read as done.
const EXAMPLE = Object.freeze({
  v: CONTRACT_VERSION,
  outcome: 'failed',
  files_changed: ['src/example.js'],
  tests: [{ command: 'npm test', result: 'fail', summary: '1 of 12 failed: the date case' }],
  open_questions: ['Which time zone should the date use?'],
  claims: [{ text: 'The date case also fails without this change.', certainty: 'verified' }],
});

const FENCE = '```';

// The optional fields of the report. Each is named to the worker once the report's check knows it, so
// the PR that adds one needs no change here. A field in neither list fails receipt-format.test.js.
const OPTIONAL_RULES = Object.freeze({
  // docs/COMPOSER-V1.md V14 item 2 (PR #1111).
  brain: '- brain (optional): "slim" if you read the brief and the pack with scripts/brain.js, "fallback" if that script failed and you read the full files. Omit it if you did neither.',
});
// Fields the check may know and no worker is told of yet, with why.
const NOT_TOLD = Object.freeze({
  pr_comment: 'nothing posts a worker\'s comment on its PR yet (PRs #1103 and #1130), so what a worker wrote there would be lost',
});

// The rules for a report whose check knows `fields`.
const formatFor = (fields) => [
  'How to end (Mako\'s own rule, for this turn and every later one): the last thing in your final message is one report block. Mako reads only that block, and a turn that ends without it counts as failed. This is its form, with made-up values:',
  '',
  FENCE + RECEIPT_FENCE,
  JSON.stringify(EXAMPLE),
  FENCE,
  '',
  'Fill it in from what you really did:',
  `- One JSON object with these six fields, every one present: v (always ${CONTRACT_VERSION}), outcome, files_changed, tests, open_questions, claims. Add no field that is not named here. A list with nothing in it is [].`,
  '- outcome: "done" only if every "Done when" line holds, otherwise "failed" with the reason in open_questions.',
  '- files_changed: every file you added, changed or deleted, as a path inside the repository (never one that starts with a drive letter or a slash).',
  '- tests: one entry for each test command, with result "pass", "fail" or "not_run"; summary is optional.',
  `- claims: what Blue should know, each with certainty ${CERTAINTY_LABELS.map((c) => `"${c}"`).join(', ')}: "verified" only if you checked it yourself, "builders_reading" if you worked it out, "not_verified" if you did not check.`,
  ...Object.keys(OPTIONAL_RULES).filter((f) => fields.includes(f)).map((f) => OPTIONAL_RULES[f]),
  '- At most 200 files in files_changed and 50 entries in any other list; if there are more, give the most important ones and say so in open_questions.',
  '- Keep each text to one or two short sentences (300 characters at most), no text empty, and no password, key or token anywhere. Keep the whole final message under 5,000 characters, not counting the paths in files_changed.',
].join('\n');

const RECEIPT_FORMAT = formatFor(Object.keys(schemas.Receipt.shape));

/** withReceiptFormat(brief) -> the text typed into a Claude worker's pane: the brief, then the form. */
function withReceiptFormat(brief) {
  return `${brief}\n\n${RECEIPT_FORMAT}`;
}

module.exports = { RECEIPT_FORMAT, EXAMPLE, OPTIONAL_RULES, NOT_TOLD, formatFor, withReceiptFormat };
