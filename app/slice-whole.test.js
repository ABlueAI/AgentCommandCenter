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
