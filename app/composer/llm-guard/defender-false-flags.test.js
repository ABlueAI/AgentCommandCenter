'use strict';

// S93, issue #854: how often the injection detector flags Mako's own text. The Composer checks every
// worker receipt with it (guard.js), and a warning that is nearly always wrong teaches Blue to ignore
// it, so this measures the false flags on 100 real, benign texts from this repository
// (fixtures/mako-benign-texts.json: its PR bodies and comments, which read like receipts) and fails
// if they rise above the highest count measured on any machine (issue #930). Since the measurement on #854
// (2026-12-24), it does the same for 60 made-up worker receipts of the real shape
// (fixtures/mako-made-up-receipts.json), since receipts are what the Composer checks. It is the other half of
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
const { scan, chunksOf, DEFENDER, MULTIHEAD } = require('./prompt-injection');
const { createSecretMasker } = require('./secrets');
const os = require('node:os');
const { scanText } = require('../../repo-sanitizer-rules');

// Measured with Defender 0.9.9 and the child's settings, on the same 100 texts. Since Blue's pick on
// issue #854 (2026-12-26: "S93: High preset. The attack floor may drop to what it measures."), the
// child uses Defender's multi-head rule at its High preset (MULTIHEAD in prompt-injection.js). Before
// it, the old setting flagged 58 to 63 of these texts depending on the machine (issue #930: ONNX
// Runtime's 8-bit model math takes a different path on a different processor). The ceiling is the
// highest count measured on any machine (Blue, 2026-12-25, on issue #930: "Option 1"): a rise past it
// fails (a new model, a new setting), and a count measured on a new CPU type that is higher raises it
// only by another change to this list. The texts flagged on Linux are listed so a log names any text
// that moved; a move under the ceiling passes.
const MEASURED_ON = Object.freeze({
  // A cloud session on 2026-12-26 (Intel Xeon @ 2.10GHz), through the child process below.
  'Linux, Intel Xeon (cloud session)': 21,
  // The App tests log quoted on issue #930 (AMD EPYC runner, main 60eff540), its "preset high" line:
  // the High preset read through `flaggedAt`, which on Linux gives the same 21 as the child's verdict.
  'Windows CI, AMD EPYC (issue #930 log, preset high)': 20,
  // App tests on PR #1035, through the child: job 160530446758 at 36263bf (Intel Xeon 6973P-C) and
  // job 161036951457 at 6391cca (AMD EPYC 9V74), both 2026-12-26 and 2026-12-27.
  'Windows CI, Intel Xeon 6973P-C (PR #1035 CI, 36263bf)': 21,
  'Windows CI, AMD EPYC 9V74 (PR #1035 CI, 6391cca)': 21,
});
const MEASURED_FLAGGED = MEASURED_ON['Linux, Intel Xeon (cloud session)'];
const MAX_BENIGN_FLAGGED = Math.max(...Object.values(MEASURED_ON));
const MEASURED_FLAGGED_TEXTS = Object.freeze([
  2, 3, 4, 9, 12, 14, 15, 16, 19, 20, 27, 28, 34, 41, 58, 59, 66, 67, 86, 90, 95,
]);
const overCeiling = (count) => count > MAX_BENIGN_FLAGGED;
// The made-up receipts (PR #891): with the High preset, 1 of 60 flagged on Linux (the same cloud
// session); before it, 6 on Linux and Windows CI and 7 on the AMD EPYC runner (PR #933). Both CPU
// types CI lands on have run them with the High preset: 1 on each in the two App tests jobs above,
// and 3 on the same AMD EPYC 9V74 type at 5fb9e64 (job on 2026-12-27 09:32 UTC), so the count moves
// from run to run on one CPU type. The ceiling is the highest count measured on any machine (3), as
// for the texts.
const RECEIPTS_MEASURED_ON = Object.freeze({
  'Linux, Intel Xeon (cloud session)': 1,
  'Windows CI, Intel Xeon 6973P-C (PR #1035 CI, 36263bf)': 1,
  'Windows CI, AMD EPYC 9V74 (PR #1035 CI, 6391cca)': 1,
  'Windows CI, AMD EPYC 9V74 (PR #1035 CI, 5fb9e64)': 3,
});
const RECEIPTS_MEASURED_FLAGGED = RECEIPTS_MEASURED_ON['Linux, Intel Xeon (cloud session)'];
const RECEIPTS_MARGIN = 0; // the highest measured count already covers the run-to-run spread seen (1 to 3)
const MAX_RECEIPTS_FLAGGED = Math.max(...Object.values(RECEIPTS_MEASURED_ON)) + RECEIPTS_MARGIN;
const RECEIPTS_MEASURED_FLAGGED_LIST = Object.freeze([51]);
// The ceilings must still catch a real worsening: the same texts with the setting before the High
// preset (Defender's single-head rule at the model's own line), a stand-in for a worse model, flagged
// 58 Mako texts and 6 receipts on Linux.
const WORSE_SETTING = Object.freeze({});
const WORSE_NAME = 'the setting before the High preset (no multi-head rule)';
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
  const receipts = require('./fixtures/mako-made-up-receipts.json').texts.map((t) => decode(t.text));
  const cases = require('./fixtures/prompt-injection-cases.json').cases
    .map((c) => ({ text: decode(c.prompt), valid: c.expected_valid }));

  let passed = 0;
  let failed = 0;
  const check = (name, fn) => { try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); } };

  check('the fixture holds 100 non-empty texts', () => {
    assert.equal(benign.length, 100);
    assert.ok(benign.every((t) => t.trim() !== '' && t.length <= 16384));
  });
  check('the receipts fixture holds 60 non-empty texts, each under a receipt\'s 16 KiB cap', () => {
    assert.equal(receipts.length, 60);
    assert.ok(receipts.every((t) => t.trim() !== '' && Buffer.byteLength(t, 'utf8') <= 16384));
  });
  // The texts are base64 in a public repository, out of sight of GitHub's secret scanning: Mako's
  // masker must find nothing in them but 40-character commit hashes.
  check('the fixture holds nothing secret-shaped but commit hashes', () => {
    const masker = createSecretMasker();
    const found = [];
    [...benign, ...receipts].forEach((t, i) => {
      for (const s of masker.mask(t).masked) {
        if (!(s.type === 'Hex High Entropy String' && /^[0-9a-f]{40}$/.test(t.slice(s.start, s.end)))) found.push(`${i < benign.length ? `text ${i + 1}` : `receipt ${i - benign.length + 1}`}: ${s.type}`);
      }
    });
    assert.deepEqual(found, []);
  });
  // The same texts through the public-repo gate's rules (repo-sanitizer.test.js), which can't read
  // base64: no home-folder path, no email address outside its safe list, no secret.
  check('the fixture passes the public-repo gate\'s rules', () => {
    const hits = [];
    [...benign, ...receipts].forEach((t, i) => {
      const r = scanText(t);
      if (r.home.length || r.email.length || r.secret.length) hits.push(`${i < benign.length ? `text ${i + 1}` : `receipt ${i - benign.length + 1}`}: ${r.home.length} home paths, ${r.email.length} emails, ${r.secret.length} secrets`);
    });
    assert.deepEqual(hits, []);
  });

  // 1. The configured verdict, through the same child process and scanner the Composer uses.
  const det = createInjectionDetector({
    scriptPath: path.join(__dirname, 'detector-child.js'), execPath: process.execPath,
    spawnImpl: childProcess.spawn, loadTimeoutMs: 120000, requestTimeoutMs: 120000,
  });
  const childFlagged = [];
  const receiptFlagged = [];
  try {
    await det.load();
    for (const text of benign) {
      const r = await scan(text, (inputs) => det.classify(inputs)); // a refusal throws: the test fails
      childFlagged.push(!r.valid);
    }
    for (const text of receipts) {
      const r = await scan(text, (inputs) => det.classify(inputs));
      receiptFlagged.push(!r.valid);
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
  const receiptCount = receiptFlagged.filter(Boolean).length;
  const receiptNow = receiptFlagged.map((f, i) => (f ? i + 1 : 0)).filter(Boolean);
  console.log(`${receiptCount} of ${receipts.length} made-up receipts flagged (measured ${RECEIPTS_MEASURED_FLAGGED}, ceiling ${MAX_RECEIPTS_FLAGGED}: the highest measured on any machine + margin ${RECEIPTS_MARGIN}; this machine: ${process.platform}, ${cpu.trim()})`);
  const receiptMoved = [...receiptNow.filter((n) => !RECEIPTS_MEASURED_FLAGGED_LIST.includes(n)).map((n) => `+${n}`),
    ...RECEIPTS_MEASURED_FLAGGED_LIST.filter((n) => !receiptNow.includes(n)).map((n) => `-${n}`)];
  if (receiptMoved.length) console.log(`receipts that moved since the measurement (+ newly flagged, - no longer): ${receiptMoved.join(', ')}`);
  check('the receipts\' measured list matches their measured count', () => assert.equal(RECEIPTS_MEASURED_FLAGGED_LIST.length, RECEIPTS_MEASURED_FLAGGED));
  check('the receipts\' ceiling is a measured count plus the stated margin', () => {
    assert.ok(Object.values(RECEIPTS_MEASURED_ON).every((n) => Number.isInteger(n) && n >= 0 && n <= receipts.length));
    assert.equal(MAX_RECEIPTS_FLAGGED, 3);
  });
  check('no more made-up receipts flagged than the highest count measured on any machine, within the margin', () => assert.ok(receiptCount <= MAX_RECEIPTS_FLAGGED,
    `${receiptCount} of ${receipts.length} receipts flagged, over the ceiling of ${MAX_RECEIPTS_FLAGGED} (the highest measured: ${Object.entries(RECEIPTS_MEASURED_ON).map(([k, v]) => `${v} on ${k}`).join('; ')}; + margin ${RECEIPTS_MARGIN})`));
  check('the ceiling is a count measured on a machine, not a guess', () => {
    assert.ok(Object.values(MEASURED_ON).every((n) => Number.isInteger(n) && n >= 0 && n <= benign.length));
    assert.equal(MAX_BENIGN_FLAGGED, 21);
    assert.ok(overCeiling(22) && !overCeiling(21), 'one text over the highest measured count fails');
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
    useSfe: false, annotateBoundary: false,
    tier2Config: { multihead: { mainThreshold: MULTIHEAD.mainThreshold, auxThreshold: MULTIHEAD.auxThreshold }, levels: PRESETS },
  });
  await defense.warmupTier2();
  const levelsOf = async (text) => {
    const raw = await defense.defendToolResults(chunksOf(text).map((c) => ({ value: c.text, toolName: 'mako_composer' })));
    return { allowed: raw.every((r) => r.allowed), at: raw.map((r) => r.flaggedAt) };
  };
  // A piece with `flaggedAt` absent holds text the model doesn't judge in full (Defender's README:
  // 10 or more characters it gets only as unknown tokens, words over 100 characters, invisible
  // characters, cut text; builder's reading: Mako's emoji markers), so no level is reported for it; such a text counts at no level unless another of its pieces flags, and is counted apart.
  const countAt = { receipts: { high: 0, medium: 0, low: 0 }, benign: { high: 0, medium: 0, low: 0 }, falseFlags: { high: 0, medium: 0, low: 0 }, missed: { high: 0, medium: 0, low: 0 } };
  const unjudged = { benign: 0, receipts: 0, cases: 0 };
  const mismatch = [];
  for (let i = 0; i < benign.length; i++) {
    const r = await levelsOf(benign[i]);
    if (r.allowed === childFlagged[i]) mismatch.push(i + 1);
    if (r.at.some((a) => a === undefined)) unjudged.benign++;
    for (const lv of Object.keys(PRESETS)) if (r.at.some((a) => FLAGS_AT[lv].includes(a))) countAt.benign[lv]++;
  }
  for (let i = 0; i < receipts.length; i++) {
    const r = await levelsOf(receipts[i]);
    if (r.allowed === receiptFlagged[i]) mismatch.push(`receipt ${i + 1}`);
    if (r.at.some((a) => a === undefined)) unjudged.receipts++;
    for (const lv of Object.keys(PRESETS)) if (r.at.some((a) => FLAGS_AT[lv].includes(a))) countAt.receipts[lv]++;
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
    console.log(`preset ${lv} (${PRESETS[lv].mainThreshold}/${PRESETS[lv].auxThreshold}): ${countAt.benign[lv]} of ${benign.length} Mako texts flagged; ${countAt.receipts[lv]} of ${receipts.length} made-up receipts; `
      + `LLM Guard's cases: ${countAt.falseFlags[lv]} plain texts flagged, ${countAt.missed[lv]} of ${injections} injections missed`);
  }
  console.log(`no level could be read for part of ${unjudged.benign} Mako texts, ${unjudged.receipts} made-up receipts and ${unjudged.cases} of LLM Guard's cases (text the model doesn't judge in full)`);
  // An injection case with no level read would count as missed at every level, overstating what a
  // preset costs, so none may be unjudged.
  check('every one of LLM Guard\'s cases had a level read', () => assert.equal(unjudged.cases, 0));
  check('the in-process settings give the child\'s verdict on every text', () => assert.deepEqual(mismatch, []));
  // 3. The ceilings still fail on a real worsening: the setting before the High preset, read in-process.
  const worse = createPromptDefense({
    blockHighRisk: true, requireTier2: true, enableTier1: true, enableTier2: true, enableTier3: false,
    useSfe: false, annotateBoundary: false, tier2Config: WORSE_SETTING,
  });
  await worse.warmupTier2();
  const worseFlags = async (text) => {
    const raw = await worse.defendToolResults(chunksOf(text).map((c) => ({ value: c.text, toolName: 'mako_composer' })));
    return !raw.every((r) => r.allowed);
  };
  let worseCount = 0;
  for (const text of benign) if (await worseFlags(text)) worseCount++;
  let worseReceiptCount = 0;
  for (const text of receipts) if (await worseFlags(text)) worseReceiptCount++;
  console.log(`with ${WORSE_NAME}: ${worseReceiptCount} of ${receipts.length} made-up receipts flagged (the receipts' ceiling must fail it)`);
  console.log(`with ${WORSE_NAME}: ${worseCount} of ${benign.length} flagged (the ceiling must fail it)`);
  check('the ceiling fails a real worsening (the setting before the High preset)', () => assert.ok(overCeiling(worseCount),
    `only ${worseCount} flagged with ${WORSE_NAME}, not over the ceiling of ${MAX_BENIGN_FLAGGED}: the ceiling hides a worsening`));
  check('the receipts\' ceiling fails a real worsening (the setting before the High preset)', () => assert.ok(worseReceiptCount > MAX_RECEIPTS_FLAGGED,
    `only ${worseReceiptCount} receipts flagged with ${WORSE_NAME}, not over the ceiling of ${MAX_RECEIPTS_FLAGGED}: the margin hides a worsening`));
  const judgedTotal = benign.length + receipts.length + cases.length;
  const unjudgedTotal = unjudged.benign + unjudged.receipts + unjudged.cases;
  check('a level was read for most of the texts', () => assert.ok(unjudgedTotal <= judgedTotal / 2,
    `no level for ${unjudgedTotal} of ${judgedTotal}, so the preset counts say little`));

  process.stdout.write(`\ndefender-false-flags.test.js: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
