'use strict';
// slice-whole.js: a fixed-length cut never leaves half of a surrogate pair (issues #616 and #621).
const assert = require('node:assert/strict');
const { after, test: runTest } = require('node:test');
const { sliceWhole } = require('./slice-whole');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, () => {
    try {
      run();
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`slice-whole: ${passed} passed, ${failed} failed\n`));

const SHARK = '\u{1F988}';
const loneHalf = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test('a cut between the halves of a surrogate pair drops the whole character', () => {
  const text = 'a'.repeat(299) + SHARK + 'tail';
  const out = sliceWhole(text, 300);
  assert.equal(out, 'a'.repeat(299));
  assert.doesNotMatch(out, loneHalf);
});

test('a character that fits whole inside the bound is kept', () => {
  assert.equal(sliceWhole('a'.repeat(298) + SHARK + 'tail', 300), 'a'.repeat(298) + SHARK);
});

test('text shorter than the bound comes back unchanged, and plain text is cut at the bound', () => {
  assert.equal(sliceWhole(`short ${SHARK}`, 300), `short ${SHARK}`);
  assert.equal(sliceWhole('b'.repeat(400), 300), 'b'.repeat(300));
  assert.equal(sliceWhole('', 300), '');
});

test('a value that is not a string is cut as its text', () => {
  assert.equal(sliceWhole(12345, 3), '123');
});

// #648: every fixed-length cut of free text in the Composer's files and the two voice renderer
// modules goes through sliceWhole. A plain .slice(0, N) is allowed only on the two arrays named
// here (a schema's issue list and a lane's shared files), never on text.
const fs = require('node:fs');
const path = require('node:path');
const ARRAY_CUTS = new Set(['issues', 'shared']);
const CUT_FILES = [
  ...fs.readdirSync(path.join(__dirname, 'composer')).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js')).map((f) => `composer/${f}`),
  'renderer/stt-bootstrap.js', 'renderer/tts-playback-queue.js',
];
test('the Composer and voice renderer files cut text only through sliceWhole (#648)', () => {
  assert.ok(CUT_FILES.length >= 20, `the scan reaches the Composer's files (${CUT_FILES.length})`);
  const plain = [];
  let users = 0;
  for (const rel of CUT_FILES) {
    const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    for (const m of src.matchAll(/([\w\])]+)\s*\.slice\(0,\s*\d+\)/g)) if (!ARRAY_CUTS.has(m[1])) plain.push(`${rel}: ${m[0]}`);
    if (/sliceWhole\(/.test(src)) {
      users++;
      const imported = rel.startsWith('renderer/')
        ? /import \{ sliceWhole \} from '\.\/slice-whole\.js';/.test(src)
        : /const \{ sliceWhole \} = require\('\.\.\/slice-whole'\);/.test(src);
      assert.ok(imported, `${rel} takes sliceWhole from the shared copy, not one of its own`);
    }
  }
  assert.deepEqual(plain, [], 'no plain cut of text is left');
  assert.ok(users >= 11, `the cut sites use sliceWhole (${users} files)`);
  const sample = [...'String(x).slice(0, 9); shared.slice(0, 3)'.matchAll(/([\w\])]+)\s*\.slice\(0,\s*\d+\)/g)].map((m) => m[1]);
  assert.deepEqual(sample, ['x)', 'shared'], 'the scan sees a text cut and an allowed array cut for what they are');
});

test('the renderer copy gives the same answers as this one (#648)', async () => {
  const { sliceWhole: rendererCopy } = await import('./renderer/slice-whole.js');
  const cases = [['a'.repeat(299) + SHARK + 'tail', 300], ['a'.repeat(298) + SHARK, 300], [`short ${SHARK}`, 300], ['b'.repeat(400), 300], ['', 3], [12345, 3], [SHARK, 1]];
  for (const [text, max] of cases) assert.equal(rendererCopy(text, max), sliceWhole(text, max), `same cut for ${String(text).length} code units at ${max}`);
});
