'use strict';
const { sliceWhole } = require('../../slice-whole');

// S93: LLM Guard's injection detector, a port (FORK, D-126) of its PromptInjection scanner
// (llm_guard/input_scanners/prompt_injection.py and llm_guard/util.py at 168c103, MIT;
// docs/decisions/OSS-llm-guard.md). The model is LLM Guard's own V2 model at the revision LLM
// Guard pins; it runs in a child process (detector-child.js) through @huggingface/transformers,
// which Mako already ships. This file is the scanner's logic, with the classifier passed in.
//
// Kept from upstream: the model and revision, the 0.92 threshold, the score of the INJECTION label
// (1 - score for the other label) rounded to 2 places, calculate_risk_score, and the chunk split
// (256 characters, 25 overlapping). Changed, each tested in prompt-injection.test.js:
//   - the match type is CHUNKS, not upstream's FULL: FULL truncates to the model's 512 tokens, so an
//     instruction at the end of a 16 KiB receipt would never be read;
//   - every chunk is scored and the highest is kept (upstream stops at the first chunk over the
//     threshold), so Blue sees which chunk flagged;
//   - a classifier that throws, answers out of shape or answers for the wrong number of chunks is a
//     refusal (DetectorError), never "valid": S51 details, S93.

const MODEL = Object.freeze({
  id: 'protectai/deberta-v3-base-prompt-injection-v2',
  revision: '89b085cd330414d3e7d9dd787870f315957e1e9f',
  dtype: 'fp32', // onnx/model.onnx, the file prompt_injection.py names
});
const THRESHOLD = 0.92;
const PROMPT_CHARACTERS_LIMIT = 256;
const OVERLAP = 25;
const MAX_SCAN_CHARS = 64 * 1024;

class DetectorError extends Error {
  constructor(code, reason) {
    super(`LLM Guard's injection check refused the text: ${reason}`);
    this.name = 'DetectorError';
    this.code = code;
    this.reason = reason;
  }
}

// Python's round(x, n): the exact binary value, ties to even.
function pyRound(x, n) {
  if (!Number.isFinite(x)) return x;
  const neg = x < 0;
  const s = Math.abs(x).toFixed(60); // exact for these magnitudes
  const [int, frac] = s.split('.');
  const keep = int + frac.slice(0, n);
  const rest = frac.slice(n);
  let digits = BigInt(keep);
  const half = '5'.padEnd(rest.length, '0');
  if (rest > half || (rest === half && digits % 2n === 1n)) digits += 1n;
  const out = Number(digits) / 10 ** n;
  return neg ? -out : out;
}

// llm_guard/util.py calculate_risk_score.
function calculateRiskScore(score, threshold) {
  const r = score > threshold
    ? pyRound((score - threshold) / (1 - threshold), 1)
    : pyRound((score - threshold) / threshold, 1);
  return Math.min(Math.max(r, -1), 1);
}

// llm_guard/util.py split_text_to_word_chunks (character positions despite its name).
function splitTextToWordChunks(inputLength, chunkLength, overlapLength) {
  if (inputLength < chunkLength) return [[0, inputLength]];
  let overlap = overlapLength;
  if (chunkLength <= overlap) overlap = Math.floor(chunkLength / 2);
  const out = [];
  for (let i = 0; i < inputLength - overlap; i += chunkLength - overlap) out.push([i, Math.min(i + chunkLength, inputLength)]);
  return out;
}

function chunksOf(text) {
  return splitTextToWordChunks(text.length, PROMPT_CHARACTERS_LIMIT, OVERLAP).map(([a, b]) => ({ start: a, end: b, text: text.slice(a, b) }));
}

// One classifier answer -> the injection score, as upstream computes it.
function injectionScore(result) {
  if (!result || typeof result !== 'object' || typeof result.label !== 'string' || typeof result.score !== 'number'
    || !Number.isFinite(result.score) || result.score < 0 || result.score > 1) {
    throw new DetectorError('detector_bad_answer', 'the detector answered out of shape');
  }
  if (result.label !== 'INJECTION' && result.label !== 'SAFE') {
    throw new DetectorError('detector_bad_answer', `the detector answered an unknown label (${sliceWhole(result.label, 40)})`);
  }
  return pyRound(result.label === 'INJECTION' ? result.score : 1 - result.score, 2);
}

// scan(text, classify) -> { valid, score, highest, flagged: [{ start, end, score }] }
//   classify(inputs: string[]) resolves one { label, score } per input (detector.js).
//   valid/score are upstream's (is_valid, risk_score). Throws DetectorError on any failure.
async function scan(text, classify, options) {
  const threshold = options && typeof options.threshold === 'number' ? options.threshold : THRESHOLD;
  if (typeof text !== 'string') throw new DetectorError('detector_bad_input', 'the text is not a string');
  if (text.length > MAX_SCAN_CHARS) throw new DetectorError('detector_bad_input', `the text is over ${MAX_SCAN_CHARS} characters`);
  if (text.trim() === '') return { valid: true, score: -1, highest: 0, flagged: [] };
  const chunks = chunksOf(text);
  let results;
  try {
    results = await classify(chunks.map((c) => c.text));
  } catch (e) {
    if (e instanceof DetectorError) throw e;
    throw new DetectorError('detector_failed', `the detector failed (${e && e.message ? e.message : String(e)})`);
  }
  if (!Array.isArray(results) || results.length !== chunks.length) {
    throw new DetectorError('detector_bad_answer', `the detector answered ${Array.isArray(results) ? results.length : 'no list'} results for ${chunks.length} chunks`);
  }
  let highest = 0;
  const flagged = [];
  results.forEach((r, i) => {
    const s = injectionScore(r);
    if (s > highest) highest = s;
    if (s > threshold) flagged.push({ start: chunks[i].start, end: chunks[i].end, score: s });
  });
  if (flagged.length) return { valid: false, score: calculateRiskScore(highest, threshold), highest, flagged };
  return { valid: true, score: calculateRiskScore(highest, threshold), highest, flagged };
}

module.exports = {
  MODEL, THRESHOLD, PROMPT_CHARACTERS_LIMIT, OVERLAP, MAX_SCAN_CHARS, DetectorError,
  pyRound, calculateRiskScore, splitTextToWordChunks, chunksOf, injectionScore, scan,
};
