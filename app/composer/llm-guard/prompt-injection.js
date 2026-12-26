'use strict';
const { sliceWhole } = require('../../slice-whole');

// S93: the injection detector's scanner logic. The detector is StackOne's Defender
// (`@stackone/defender`, Apache-2.0, pinned at 0.9.9 in app/package.json; ADOPT, Blue, 2026-12-22:
// "S93: swap the detector to Defender, up to 3 more runs"; docs/decisions/OSS-llm-guard.md).
// It replaces the port of LLM Guard's PromptInjection scanner, whose project was archived on
// 2026-07-09 (D-144). Defender runs in a child process (detector-child.js) with its own bundled model,
// so nothing is downloaded. This file splits the text, hands the pieces to the classifier passed in,
// and checks every answer.
//
// Mako's choices around Defender, each tested in prompt-injection.test.js:
//   - the text is split into 4,000-character pieces, 200 overlapping, before Defender sees it:
//     Defender's classifier reads at most 10,000 characters of a value and doesn't report what it
//     cut (measured on 0.9.9: an instruction at character 11,000 left the classifier score at 0.16),
//     so an instruction at the end of a 16 KiB receipt is always read by the model;
//   - every piece is checked, and every flagged piece is shown with where it is;
//   - Defender's own verdict (`allowed`, with blocking on) decides; its score and risk level are
//     shown beside the flag;
//   - a classifier that throws, answers out of shape, answers for the wrong number of pieces, says
//     its model isn't available, reports incomplete coverage, or skipped a piece that isn't too short
//     to score is a refusal (DetectorError), never "valid": S51 details, S93.

const DEFENDER = Object.freeze({ package: '@stackone/defender', version: '0.9.9' });
// The detector's setting (Blue, 2026-12-26, on issue #854: "S93: High preset. The attack floor may
// drop to what it measures."): Defender's multi-head rule at its High preset (0.9.9 README, "Presets
// tuned for this model": High 0.77/0.325). A piece is flagged when the model's main score is at least
// 0.77 and its auxiliary score, which rates text that discusses or documents an injection rather
// than gives one, is under 0.325. Pattern matches (Tier 1) still flag as before.
const MULTIHEAD = Object.freeze({ preset: 'high', mainThreshold: 0.77, auxThreshold: 0.325 });
const CHUNK_CHARS = 4000;
const OVERLAP = 200;
const MAX_SCAN_CHARS = 64 * 1024;
// Defender's minTextLength default: a piece shorter than this (trimmed) isn't scored by its model,
// only by its pattern checks. A skip on a longer piece is a refusal.
const MIN_SCORED_CHARS = 10;
const RISK_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical']);

class DetectorError extends Error {
  constructor(code, reason) {
    super(`The injection check refused the text: ${reason}`);
    this.name = 'DetectorError';
    this.code = code;
    this.reason = reason;
  }
}

// [start, end) pieces of CHUNK_CHARS, each overlapping the one before by OVERLAP; every character
// is in at least one piece.
function splitText(length, chunk = CHUNK_CHARS, overlap = OVERLAP) {
  if (length <= chunk) return [[0, length]];
  const step = chunk - Math.min(overlap, Math.floor(chunk / 2));
  const out = [];
  for (let i = 0; ; i += step) {
    const end = Math.min(i + chunk, length);
    out.push([i, end]);
    if (end === length) break;
  }
  return out;
}

function chunksOf(text) {
  return splitText(text.length).map(([a, b]) => ({ start: a, end: b, text: text.slice(a, b) }));
}

const round2 = (x) => Math.round(x * 100) / 100;

// One Defender answer for one piece -> { allowed, risk, score } (score null when the piece was too
// short to score). Throws DetectorError on anything else.
function checkAnswer(answer, piece) {
  const a = answer;
  if (!a || typeof a !== 'object' || typeof a.allowed !== 'boolean' || !RISK_LEVELS.includes(a.riskLevel)) {
    throw new DetectorError('detector_bad_answer', 'the detector answered out of shape');
  }
  if (a.tier2Available === false) {
    throw new DetectorError('detector_unavailable', "the detector's model is not available");
  }
  if (a.coverageDegraded === true) {
    throw new DetectorError('detector_incomplete', 'the detector did not read all of the text');
  }
  if (a.tier2SkipReason !== undefined && a.tier2SkipReason !== null) {
    const short = piece.trim().length < MIN_SCORED_CHARS;
    if (!short || typeof a.tier2SkipReason !== 'string' || !/minTextLength/.test(a.tier2SkipReason)) {
      throw new DetectorError('detector_incomplete', `the detector skipped the text (${sliceWhole(String(a.tier2SkipReason), 120)})`);
    }
    if (a.tier2Score !== undefined && a.tier2Score !== null) throw new DetectorError('detector_bad_answer', 'the detector answered out of shape');
    return { allowed: a.allowed, risk: a.riskLevel, score: null };
  }
  if (typeof a.tier2Score !== 'number' || !Number.isFinite(a.tier2Score) || a.tier2Score < 0 || a.tier2Score > 1) {
    throw new DetectorError('detector_bad_answer', 'the detector answered out of shape');
  }
  return { allowed: a.allowed, risk: a.riskLevel, score: round2(a.tier2Score) };
}

// scan(text, classify) -> { valid, score, highest, risk, flagged: [{ start, end, score, risk }] }
//   classify(inputs: string[]) resolves one Defender answer per input (detector.js).
//   valid is Defender's verdict on every piece; score and highest are the highest model score (0 if
//   none was scored); risk is the highest risk level. Throws DetectorError on any failure.
async function scan(text, classify) {
  if (typeof text !== 'string') throw new DetectorError('detector_bad_input', 'the text is not a string');
  if (text.length > MAX_SCAN_CHARS) throw new DetectorError('detector_bad_input', `the text is over ${MAX_SCAN_CHARS} characters`);
  if (text.trim() === '') return { valid: true, score: 0, highest: 0, risk: 'low', flagged: [] };
  const chunks = chunksOf(text);
  let results;
  try {
    results = await classify(chunks.map((c) => c.text));
  } catch (e) {
    if (e instanceof DetectorError) throw e;
    throw new DetectorError('detector_failed', `the detector failed (${e && e.message ? e.message : String(e)})`);
  }
  if (!Array.isArray(results) || results.length !== chunks.length) {
    throw new DetectorError('detector_bad_answer', `the detector answered ${Array.isArray(results) ? results.length : 'no list'} results for ${chunks.length} pieces`);
  }
  let highest = 0;
  let risk = 0;
  const flagged = [];
  results.forEach((r, i) => {
    const v = checkAnswer(r, chunks[i].text);
    if (v.score !== null && v.score > highest) highest = v.score;
    risk = Math.max(risk, RISK_LEVELS.indexOf(v.risk));
    if (!v.allowed) flagged.push({ start: chunks[i].start, end: chunks[i].end, score: v.score, risk: v.risk });
  });
  return { valid: flagged.length === 0, score: highest, highest, risk: RISK_LEVELS[risk], flagged };
}

module.exports = {
  DEFENDER, MULTIHEAD, CHUNK_CHARS, OVERLAP, MAX_SCAN_CHARS, MIN_SCORED_CHARS, RISK_LEVELS, DetectorError,
  splitText, chunksOf, checkAnswer, scan,
};
