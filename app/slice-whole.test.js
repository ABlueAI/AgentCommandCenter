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

// #648: the Composer's fixed-length text cuts all go through sliceWhole. Only these array slices
// stay plain: the first five schema issues, and a lane conflict's shared files.
test('the Composer files cut text only through sliceWhole (#648)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ARRAY_SLICES = { 'contracts.js': ['.slice(0, 5)'], 'dispatch-policy.js': ['shared.slice(0, 50)', 'shared.slice(0, 3)'] };
  for (const file of ['adapters.js', 'contracts.js', 'dispatch-policy.js', 'dispatch-server.js']) {
    const src = fs.readFileSync(path.join(__dirname, 'composer', file), 'utf8');
    assert.match(src, /require\('\.\.\/slice-whole'\)/, `${file} loads sliceWhole`);
    const cuts = src.match(/[\w)\]`'"]*\.slice\(0, \d+\)/g) || [];
    const plain = cuts.filter((cut) => !(ARRAY_SLICES[file] || []).includes(cut));
    assert.deepEqual(plain, [], `${file} has no plain fixed-length text cut`);
    for (const allowed of ARRAY_SLICES[file] || []) assert.ok(cuts.includes(allowed), `${file} still has its array slice ${allowed}`);
  }
});

test('a value that is not a string is cut as its text', () => {
  assert.equal(sliceWhole(12345, 3), '123');
});
