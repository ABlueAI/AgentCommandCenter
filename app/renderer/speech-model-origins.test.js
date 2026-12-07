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

// Checked in speech source only (the bundle's Qwen2/Qwen3 counts above stay exact): any Qwen or
// QwQ name, versioned or not, such as Qwen/Qwen-Audio or Qwen1.5.
const sourceOnly = [['any Qwen or QwQ name', /\bqw(?:en|q)/gi]];

// One sample id per pattern, so a pattern that matches nothing can't pass unseen.
const samples = {
  Qwen2: 'Qwen/Qwen2-Audio-7B',
  'Qwen2-VL': 'Qwen/Qwen2-VL-7B',
  Qwen3: 'Qwen/Qwen3-8B',
  GLM: 'THUDM/glm-4-voice-9b',
  'Chinese CLIP': 'OFA-Sys/chinese-clip-vit-base',
  Janus: 'deepseek-ai/Janus-Pro-7B',
  'Janus architecture key': '{"model_type":"multi_modality"}',
  RoFormer: 'junnyu/roformer_chinese_base',
  WeSpeaker: 'Wespeaker/wespeaker-voxceleb',
  'RT-DETR': 'PekingU/rtdetr_r50vd',
  'RT-DETR v2': 'PekingU/rtdetr_v2_r18vd',
  'D-FINE': 'ustc-community/d-fine-x-coco',
  'MGP-STR': 'alibaba-damo/mgp-str-base',
  MODNet: 'Xenova/modnet',
  'other model names listed in Engineering rules': ['deepseek-ai/DeepSeek-R1', 'moonshotai/Kimi-Audio-7B', 'ByteDance/Doubao-1.5'],
  'any Qwen or QwQ name': ['Qwen/Qwen-Audio', 'Qwen1.5-7B', 'Qwen/QwQ-32B'],
};

let passed = 0;
let failed = 0;
// Counted like the other node:test suites, so the gate's total includes this one (test-summary-formats.test.js).
function test(name, run) {
  runTest(name, async (t) => {
    try { await run(t); passed++; } catch (error) { failed++; throw error; }
  });
}
after(() => process.stdout.write(`speech-model-origins: ${passed} passed, ${failed} failed\n`));

test('every pattern matches its sample model ids', () => {
  for (const [model, pattern] of [...references, ...sourceOnly]) {
    const ids = [].concat(samples[model] ?? []);
    assert.ok(ids.length > 0, `${model} has a sample id`);
    for (const id of ids) assert.ok([...id.matchAll(pattern)].length > 0, `${model} pattern matches ${id}`);
  }
});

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
  for (const [model, pattern] of sourceOnly) {
    for (const [file, code] of speechSources) {
      assert.equal([...code.matchAll(pattern)].length, 0, `${file} references to ${model}`);
    }
  }
});
