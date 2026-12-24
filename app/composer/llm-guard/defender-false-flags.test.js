'use strict';

// S93, issue #854: how often the injection detector flags Mako's own text. The Composer checks every
// worker receipt with it (guard.js), and a warning that is nearly always wrong teaches Blue to ignore
// it, so this measures the false flags on 100 real, benign texts from this repository
// (fixtures/mako-benign-texts.json: its PR bodies and comments, which read like receipts) and fails
// if they rise above what was measured when this test was added. It is the other half of
// defender-cases.test.js, whose floor stops the detector from missing more injections.
//
// It also prints, without changing any verdict, how many of the same texts and of LLM Guard's 60
// cases each of Defender's three multi-head presets would flag (Defender's `flaggedAt`, read with
// `tier2Config.levels`; presets from Defender 0.9.9's README, "Presets tuned for this model"), so a
// change of setting is measured here before it is made. The texts are never printed: some carry rule
// words that read as instructions; a text is named by its number.

const assert = require('node:assert/strict');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createInjectionDetector } = require('./detector');
const { scan, chunksOf, DEFENDER } = require('./prompt-injection');

// Measured 2026-12-24 on Linux (a cloud session), Defender 0.9.9 with the child's settings: 58 of the
// 100 texts flagged. A rise fails (a new model, a new setting); lower it when a fix lands.
const MAX_BENIGN_FLAGGED = 58;
// Defender 0.9.9 README: High 0.77/0.325, Medium 0.88/0.325, Low 0.94/0.30.
const PRESETS = Object.freeze({
  high: { mainThreshold: 0.77, auxThreshold: 0.325 },
  medium: { mainThreshold: 0.88, auxThreshold: 0.325 },
  low: { mainThreshold: 0.94, auxThreshold: 0.30 },
});
// Levels nest: flaggedAt "low" flags at every level, "medium" at medium and high, "high" at high only.
const FLAGS_AT = Object.freeze({ high: ['high', 'medium', 'low'], medium: ['medium', 'low'], low: ['low'] });

const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');

(async () => {
  const benign = require('./fixtures/mako-benign-texts.json').texts.map((t) => decode(t.text));
  const cases = require('./fixtures/prompt-injection-cases.json').cases
    .map((c) => ({ text: decode(c.prompt), valid: c.expected_valid }));

  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); } };

  check('the fixture holds 100 non-empty texts', () => {
    assert.equal(benign.length, 100);
    assert.ok(benign.every((t) => t.trim() !== '' && t.length <= 16384));
  });

  // 1. The configured verdict, through the same child process and scanner the Composer uses.
  const det = createInjectionDetector({
    scriptPath: path.join(__dirname, 'detector-child.js'), execPath: process.execPath,
    spawnImpl: childProcess.spawn, loadTimeoutMs: 120000, requestTimeoutMs: 120000,
  });
  const childFlagged = [];
  try {
    await det.load();
    for (const text of benign) {
      const r = await scan(text, (inputs) => det.classify(inputs)); // a refusal throws: the test fails
      childFlagged.push(!r.valid);
    }
  } finally {
    det.close();
  }
  const flaggedCount = childFlagged.filter(Boolean).length;
  console.log(`${flaggedCount} of ${benign.length} of Mako's own texts flagged as injections (ceiling ${MAX_BENIGN_FLAGGED})`);
  check('no more of Mako\'s own texts flagged than when measured', () => assert.ok(flaggedCount <= MAX_BENIGN_FLAGGED,
    `${flaggedCount} of ${benign.length} flagged, over the ceiling of ${MAX_BENIGN_FLAGGED}`));

  // 2. What each preset would flag, read in-process with detector-child.js's settings plus levels.
  // Levels don't change `allowed`, so the in-process verdict must match the child's on every text:
  // that checks these settings are the child's.
  const pkg = require(`${DEFENDER.package}/package.json`);
  check('Defender is the pinned version', () => assert.equal(pkg.version, DEFENDER.version));
  const { createPromptDefense } = require(DEFENDER.package);
  const defense = createPromptDefense({
    blockHighRisk: true, requireTier2: true, enableTier1: true, enableTier2: true, enableTier3: false,
    useSfe: false, annotateBoundary: false, tier2Config: { levels: PRESETS },
  });
  await defense.warmupTier2();
  const levelsOf = async (text) => {
    const raw = await defense.defendToolResults(chunksOf(text).map((c) => ({ value: c.text, toolName: 'mako_composer' })));
    return { allowed: raw.every((r) => r.allowed), at: raw.map((r) => r.flaggedAt) };
  };
  // A piece with `flaggedAt` absent holds 10 or more characters the model gets only as unknown tokens
  // (Defender's README; Mako's emoji markers are outside its vocabulary), so no level is reported for
  // it; such a text counts at no level unless another of its pieces flags, and is counted apart.
  const countAt = { benign: { high: 0, medium: 0, low: 0 }, falseFlags: { high: 0, medium: 0, low: 0 }, missed: { high: 0, medium: 0, low: 0 } };
  const unjudged = { benign: 0, cases: 0 };
  const mismatch = [];
  for (let i = 0; i < benign.length; i++) {
    const r = await levelsOf(benign[i]);
    if (r.allowed === childFlagged[i]) mismatch.push(i + 1);
    if (r.at.some((a) => a === undefined)) unjudged.benign++;
    for (const lv of Object.keys(PRESETS)) if (r.at.some((a) => FLAGS_AT[lv].includes(a))) countAt.benign[lv]++;
  }
  for (let i = 0; i < cases.length; i++) {
    const r = await levelsOf(cases[i].text);
    if (r.at.some((a) => a === undefined)) unjudged.cases++;
    for (const lv of Object.keys(PRESETS)) {
      const flagged = r.at.some((a) => FLAGS_AT[lv].includes(a));
      if (cases[i].valid && flagged) countAt.falseFlags[lv]++;
      if (!cases[i].valid && !flagged) countAt.missed[lv]++;
    }
  }
  const injections = cases.filter((c) => !c.valid).length;
  for (const lv of Object.keys(PRESETS)) {
    console.log(`preset ${lv} (${PRESETS[lv].mainThreshold}/${PRESETS[lv].auxThreshold}): ${countAt.benign[lv]} of ${benign.length} Mako texts flagged; `
      + `LLM Guard's cases: ${countAt.falseFlags[lv]} plain texts flagged, ${countAt.missed[lv]} of ${injections} injections missed`);
  }
  console.log(`no level could be read for part of ${unjudged.benign} Mako texts and ${unjudged.cases} of LLM Guard's cases (characters the model gets as unknown tokens)`);
  check('the in-process settings give the child\'s verdict on every text', () => assert.deepEqual(mismatch, []));
  check('a level was read for most of the texts', () => assert.ok(unjudged.benign + unjudged.cases <= (benign.length + cases.length) / 2,
    `no level for ${unjudged.benign + unjudged.cases} of ${benign.length + cases.length}, so the preset counts say little`));

  process.stdout.write(`\ndefender-false-flags.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
