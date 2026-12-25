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
const { createSecretMasker } = require('./secrets');
const os = require('node:os');
const { scanText } = require('../../repo-sanitizer-rules');

// Measured with Defender 0.9.9 and the child's settings, on the same 100 texts: 58 flagged on Linux
// (a cloud session, on 4 CPUs and on 1) and on Windows CI at PR #865's head, 59 on Blue's Windows
// laptop (Mako main, three runs, 2026-12-24), and 63 on Windows CI at main 60eff540 (issue #930,
// 2026-12-25), where the preset counts moved too: ONNX Runtime's 8-bit model math takes a different
// path on a different processor (not verified; the log line below names the CPU, to check it). The
// ceiling is the highest count measured on any machine (Blue, 2026-12-25, on issue #930: "Option 1"):
// a rise past it fails (a new model, a new setting), and a count measured on a new CPU type that is
// higher raises it only by another change to this list. The texts flagged on Linux are listed so a
// log names any text that moved; a move under the ceiling passes.
const MEASURED_ON = Object.freeze({
  'Linux (cloud session) and Windows CI, PR #865 head': 58,
  'Blue\'s Windows laptop': 59,
  'Windows CI, main 60eff540 (issue #930)': 63,
});
const MEASURED_FLAGGED = MEASURED_ON['Linux (cloud session) and Windows CI, PR #865 head'];
const MAX_BENIGN_FLAGGED = Math.max(...Object.values(MEASURED_ON));
const MEASURED_FLAGGED_TEXTS = Object.freeze([
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 25, 26, 27, 28, 29,
  30, 31, 34, 35, 38, 39, 41, 43, 44, 50, 55, 58, 59, 66, 67, 69, 70, 72, 75, 82, 83, 84, 85, 86, 89,
  90, 91, 92, 94, 95, 97,
]);
const overCeiling = (count) => count > MAX_BENIGN_FLAGGED;
// The ceiling must still catch a real worsening: the same texts with Defender's model line lowered
// to 0.3 (a stricter model, a stand-in for a worse one) flagged 72 on Linux and on the issue #930
// runner, 9 over the ceiling.
const WORSE_SETTING = Object.freeze({ highRiskThreshold: 0.3 });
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
  // The texts are base64 in a public repository, out of sight of GitHub's secret scanning: Mako's
  // masker must find nothing in them but 40-character commit hashes.
  check('the fixture holds nothing secret-shaped but commit hashes', () => {
    const masker = createSecretMasker();
    const found = [];
    benign.forEach((t, i) => {
      for (const s of masker.mask(t).masked) {
        if (!(s.type === 'Hex High Entropy String' && /^[0-9a-f]{40}$/.test(t.slice(s.start, s.end)))) found.push(`text ${i + 1}: ${s.type}`);
      }
    });
    assert.deepEqual(found, []);
  });
  // The same texts through the public-repo gate's rules (repo-sanitizer.test.js), which can't read
  // base64: no home-folder path, no email address outside its safe list, no secret.
  check('the fixture passes the public-repo gate\'s rules', () => {
    const hits = [];
    benign.forEach((t, i) => {
      const r = scanText(t);
      if (r.home.length || r.email.length || r.secret.length) hits.push(`text ${i + 1}: ${r.home.length} home paths, ${r.email.length} emails, ${r.secret.length} secrets`);
    });
    assert.deepEqual(hits, []);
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
  const cpu = (os.cpus()[0] || {}).model || 'unknown';
  console.log(`${flaggedCount} of ${benign.length} of Mako's own texts flagged as injections (measured ${MEASURED_FLAGGED} on Linux, ceiling ${MAX_BENIGN_FLAGGED}, the highest measured on any machine; this machine: ${process.platform}, ${cpu.trim()})`);
  const nowFlagged = childFlagged.map((f, i) => (f ? i + 1 : 0)).filter(Boolean);
  const newlyFlagged = nowFlagged.filter((n) => !MEASURED_FLAGGED_TEXTS.includes(n));
  const noLongerFlagged = MEASURED_FLAGGED_TEXTS.filter((n) => !nowFlagged.includes(n));
  if (newlyFlagged.length || noLongerFlagged.length) {
    console.log(`texts that moved since the measurement: newly flagged ${newlyFlagged.join(', ') || 'none'}; no longer flagged ${noLongerFlagged.join(', ') || 'none'}`);
  }
  check('the measured list matches the measured count', () => assert.equal(MEASURED_FLAGGED_TEXTS.length, MEASURED_FLAGGED));
  check('the ceiling is a count measured on a machine, not a guess', () => {
    assert.ok(Object.values(MEASURED_ON).every((n) => Number.isInteger(n) && n >= MEASURED_FLAGGED && n <= benign.length));
    assert.equal(MAX_BENIGN_FLAGGED, 63);
    assert.ok(overCeiling(64) && !overCeiling(63), 'one text over the highest measured count fails');
  });
  check('no more of Mako\'s own texts flagged than the highest count measured on any machine', () => assert.ok(!overCeiling(flaggedCount),
    `${flaggedCount} of ${benign.length} flagged, over the ceiling of ${MAX_BENIGN_FLAGGED} (the highest measured: ${Object.entries(MEASURED_ON).map(([k, v]) => `${v} on ${k}`).join('; ')})`));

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
  // A piece with `flaggedAt` absent holds text the model doesn't judge in full (Defender's README:
  // 10 or more characters it gets only as unknown tokens, words over 100 characters, invisible
  // characters, cut text; builder's reading: Mako's emoji markers), so no level is reported for it; such a text counts at no level unless another of its pieces flags, and is counted apart.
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
  console.log(`no level could be read for part of ${unjudged.benign} Mako texts and ${unjudged.cases} of LLM Guard's cases (text the model doesn't judge in full)`);
  // An injection case with no level read would count as missed at every level, overstating what a
  // preset costs, so none may be unjudged.
  check('every one of LLM Guard\'s cases had a level read', () => assert.equal(unjudged.cases, 0));
  check('the in-process settings give the child\'s verdict on every text', () => assert.deepEqual(mismatch, []));
  // 3. The ceiling still fails on a real worsening: a stricter model line, read in-process.
  const worse = createPromptDefense({
    blockHighRisk: true, requireTier2: true, enableTier1: true, enableTier2: true, enableTier3: false,
    useSfe: false, annotateBoundary: false, tier2Config: WORSE_SETTING,
  });
  await worse.warmupTier2();
  let worseCount = 0;
  for (const text of benign) {
    const raw = await worse.defendToolResults(chunksOf(text).map((c) => ({ value: c.text, toolName: 'mako_composer' })));
    if (!raw.every((r) => r.allowed)) worseCount++;
  }
  console.log(`with the model line at ${WORSE_SETTING.highRiskThreshold}: ${worseCount} of ${benign.length} flagged (the ceiling must fail it)`);
  check('the ceiling fails a real worsening (a stricter model line)', () => assert.ok(overCeiling(worseCount),
    `only ${worseCount} flagged with the model line at ${WORSE_SETTING.highRiskThreshold}, not over the ceiling of ${MAX_BENIGN_FLAGGED}: the ceiling hides a worsening`));
  check('a level was read for most of the texts', () => assert.ok(unjudged.benign + unjudged.cases <= (benign.length + cases.length) / 2,
    `no level for ${unjudged.benign + unjudged.cases} of ${benign.length + cases.length}, so the preset counts say little`));

  process.stdout.write(`\ndefender-false-flags.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
