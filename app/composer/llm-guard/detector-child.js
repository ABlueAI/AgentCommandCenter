'use strict';

// S93: the injection detector's child process. detector.js starts it with process.execPath and a
// child-only ELECTRON_RUN_AS_NODE=1 (the followup-child.js pattern), an allowlisted environment and
// no shell. It loads StackOne's Defender (`@stackone/defender`, pinned; prompt-injection.js) with
// its bundled model, which needs no download, and answers check requests over stdin and stdout, one
// JSON object per line.
//
// First line out: { "ready": true, "package": ..., "version": ... } once loaded, or
// { "fatal": "<reason>" } and exit code 2. Then, for each line in { "id": n, "inputs": [...] },
// one line out: { "id": n, "results": [{ allowed, riskLevel, tier2Score, tier2Available,
// tier2SkipReason, coverageDegraded }, ...] } or { "id": n, "error": "..." }.
// Text travels only through stdin; nothing is written to disk.
//
// Defender's settings: blocking on (blockHighRisk), the model required (requireTier2: a model that
// can't load is a fatal line, never a quiet pattern-only check), and the optional LLM review (Tier 3)
// and SFE preprocessor off, so no text leaves this process. The model's verdict is Defender's
// multi-head rule at its High preset (MULTIHEAD in prompt-injection.js; Blue, 2026-12-26, issue #854).

const { sliceWhole } = require('../../slice-whole');
const readline = require('node:readline');
const { DEFENDER, MULTIHEAD, CHUNK_CHARS } = require('./prompt-injection');

const MAX_INPUTS = 32;
const MAX_INPUT_CHARS = CHUNK_CHARS;

// stdout carries only this protocol: anything Defender or its runtime logs goes to stderr, which
// detector.js bounds and reports with a failure.
const protocol = process.stdout.write.bind(process.stdout);
console.log = (...a) => console.error(...a);
console.info = (...a) => console.error(...a);
console.debug = (...a) => console.error(...a);

function out(obj) {
  protocol(`${JSON.stringify(obj)}\n`);
}

// The fatal line is written before the exit, not cut off by it (a pipe write can be asynchronous
// on Windows): the parent reports this reason.
function quit(reason) {
  protocol(`${JSON.stringify({ fatal: reason })}\n`, () => process.exit(2));
}

function reasonOf(e) {
  return sliceWhole(String((e && e.message) || e).replace(/\s+/g, ' '), 300);
}

function answerOf(r) {
  return {
    allowed: r && r.allowed,
    riskLevel: r && r.riskLevel,
    tier2Score: r && typeof r.tier2Score === 'number' ? r.tier2Score : null,
    tier2Available: r && r.tier2Available,
    tier2SkipReason: r && r.tier2SkipReason !== undefined ? r.tier2SkipReason : null,
    coverageDegraded: Boolean(r && r.coverageDegraded),
  };
}

async function main() {
  if (process.argv.length > 2) {
    quit('started with arguments it does not take');
    return;
  }
  let defense;
  try {
    const pkg = require(`${DEFENDER.package}/package.json`);
    if (pkg.version !== DEFENDER.version) throw new Error(`${DEFENDER.package} is ${pkg.version}, not the pinned ${DEFENDER.version}`);
    const { createPromptDefense } = require(DEFENDER.package);
    defense = createPromptDefense({
      blockHighRisk: true, requireTier2: true, enableTier1: true, enableTier2: true, enableTier3: false,
      useSfe: false, annotateBoundary: false,
      tier2Config: { multihead: { mainThreshold: MULTIHEAD.mainThreshold, auxThreshold: MULTIHEAD.auxThreshold } },
    });
    await defense.warmupTier2();
  } catch (e) {
    quit(`the detector did not load: ${reasonOf(e)}`);
    return;
  }
  out({ ready: true, package: DEFENDER.package, version: DEFENDER.version });

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    let req;
    try { req = JSON.parse(line); } catch { out({ id: null, error: 'a request was not JSON' }); continue; }
    const id = req && Number.isInteger(req.id) ? req.id : null;
    const inputs = req && req.inputs;
    if (id === null || !Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_INPUTS
      || inputs.some((t) => typeof t !== 'string' || t.length > MAX_INPUT_CHARS)) {
      out({ id, error: 'a request was out of shape' });
      continue;
    }
    try {
      const raw = await defense.defendToolResults(inputs.map((value) => ({ value, toolName: 'mako_composer' })));
      if (!Array.isArray(raw) || raw.length !== inputs.length) throw new Error('Defender answered the wrong number of results');
      out({ id, results: raw.map(answerOf) });
    } catch (e) {
      out({ id, error: `the detector failed: ${reasonOf(e)}` });
    }
  }
}

main().catch((e) => quit(`the detector stopped: ${reasonOf(e)}`));
