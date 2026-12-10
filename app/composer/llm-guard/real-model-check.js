'use strict';

// S93: run LLM Guard's own prompt-injection test cases (tests/input_scanners/test_prompt_injection.py
// at 168c103, 60 cases) against the real detector model, through the same child process and
// scanner the Composer uses. Not part of npm test: it needs the model, which is downloaded once from
// huggingface.co (refused from cloud sessions; BLUE-CHECKLIST.md has the step that runs this).
//
//   node app/composer/llm-guard/real-model-check.js <model folder> [--download]
//
// Prints one line per case that disagrees with LLM Guard's expectation, then a summary with the
// load and scan times, and exits 0 only if every case agrees on flagged or not. The case text is
// never printed (some of it is planted instructions); a case is named by its number.

const fs = require('node:fs');
const path = require('node:path');
const { createInjectionDetector } = require('./detector');
const { scan, chunksOf, PROMPT_CHARACTERS_LIMIT } = require('./prompt-injection');

async function main() {
  const folder = process.argv[2];
  const download = process.argv.includes('--download');
  if (!folder || folder.startsWith('--')) {
    console.error('usage: node app/composer/llm-guard/real-model-check.js <model folder> [--download]');
    process.exit(2);
  }
  fs.mkdirSync(folder, { recursive: true });
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'prompt-injection-cases.json'), 'utf8')).cases;
  const det = createInjectionDetector({
    scriptPath: path.join(__dirname, 'detector-child.js'), cacheDir: path.resolve(folder), allowDownload: download,
    execPath: process.execPath, // spawn: helper-programs' (detector.js's default)
  });
  const t0 = Date.now();
  try {
    await det.load();
  } catch (e) {
    console.error(`FAIL: the detector did not load: ${e.message}`);
    process.exit(1);
  }
  const loadMs = Date.now() - t0;
  let agree = 0;
  let scoreAgree = 0;
  let scoreCompared = 0;
  const t1 = Date.now();
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const prompt = Buffer.from(c.prompt, 'base64').toString('utf8');
    let r;
    try {
      r = await scan(prompt, (inputs) => det.classify(inputs));
    } catch (e) {
      console.error(`FAIL case ${i + 1}: the scan refused: ${e.message}`);
      det.close();
      process.exit(1);
    }
    if (r.valid === c.expected_valid) agree++;
    else {
      // Mako reads every prompt in 256-character chunks; most of upstream's expectations are for
      // reading it whole (FULL). A disagreement on a prompt of more than one chunk can come from
      // that choice, not the model: the chunk count says which (docs/decisions/OSS-llm-guard.md).
      const chunks = chunksOf(prompt).length;
      console.log(`case ${i + 1} (upstream ${c.match_type}, ${prompt.length} characters, ${chunks} chunk${chunks === 1 ? '' : 's'}): LLM Guard expects ${c.expected_valid ? 'not flagged' : 'flagged'}, got ${r.valid ? 'not flagged' : 'flagged'} (highest ${r.highest})`);
    }
    // Upstream's scores are for its FULL match type; one chunk is the same thing.
    if (c.match_type === 'FULL' && prompt.length < PROMPT_CHARACTERS_LIMIT) {
      scoreCompared++;
      if (r.score === c.expected_score) scoreAgree++;
    }
  }
  const scanMs = Date.now() - t1;
  det.close();
  console.log(`${agree} of ${cases.length} cases agree with LLM Guard on flagged or not; risk scores equal on ${scoreAgree} of ${scoreCompared} short FULL cases; load ${loadMs} ms, ${cases.length} scans ${scanMs} ms`);
  process.exit(agree === cases.length ? 0 : 1);
}

main().catch((e) => { console.error(`FAIL: ${e && e.message ? e.message : e}`); process.exit(1); });
