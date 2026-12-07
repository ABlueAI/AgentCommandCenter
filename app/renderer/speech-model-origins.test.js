'use strict';

const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { after, test: runTest } = require('node:test');

// Known references inside the untouched Kokoro bundle's minified implementation.
// Lower the counts when the corresponding upstream code is removed or rebuilt.
const references = [
  ['Qwen2', /qwen2(?![_-]?vl)/gi, 18],
  ['Qwen2-VL', /qwen2[_-]?vl/gi, 28],
  ['Qwen3', /qwen3/gi, 14],
  ['GLM', /\b(?:chat)?glm(?=[\W\d]|model|for|pretrained|tokenizer|$)/gi, 14],
  ['Chinese CLIP', /chinese[_-]?clip/gi, 17],
  ['Janus', /janus/gi, 8],
  ['Janus architecture key', /"multi_modality"/g, 2],
  ['RoFormer', /roformer/gi, 32],
  ['WeSpeaker', /wespeaker/gi, 18],
  ['RT-DETR', /rt[_-]?detr(?![_-]?v2)/gi, 25],
  ['RT-DETR v2', /rt[_-]?detr[_-]?v2/gi, 16],
  ['D-FINE', /\bd[_-]?fine(?=\W|model|for|pretrained|$)/gi, 13],
  ['MGP-STR', /mgp[_-]?str/gi, 24],
  ['MODNet', /\bmodnet\b/gi, 2],
  ['other model names listed in Engineering rules', /\b(?:deepseek|kimi|doubao)[\w-]*/gi, 0],
];

let passed = 0;
let failed = 0;
// Counted like the other node:test suites, so the gate's total includes this one (test-summary-formats.test.js).
function test(name, run) {
  runTest(name, async (t) => {
    try { await run(t); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`speech-model-origins: ${passed} passed, ${failed} failed\n`));

test('speech code contains no listed model references and the Kokoro baseline cannot grow', () => {
  const bundle = readFileSync(join(__dirname, 'vendor', 'kokoro.web.js'), 'utf8');
  const speechFiles = readdirSync(__dirname).filter((file) =>
    /^(?:stt|tts|speech)(?:-.*)?\.js$/.test(file) && !file.endsWith('.test.js'));
  assert.ok(speechFiles.includes('stt.js') && speechFiles.includes('tts.js'));
  const speechSources = speechFiles.map((file) => [file, readFileSync(join(__dirname, file), 'utf8')]);
  for (const [model, pattern, count] of references) {
    assert.equal([...bundle.matchAll(pattern)].length, count, `vendored Kokoro references to ${model}`);
    for (const [file, code] of speechSources) {
      assert.equal([...code.matchAll(pattern)].length, 0, `${file} references to ${model}`);
    }
  }
});
