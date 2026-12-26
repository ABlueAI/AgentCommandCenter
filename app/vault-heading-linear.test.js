'use strict';
// Issue #1044: vault memory read each "## " heading of a note with /^##\s+(.+?)\s*$/, which takes
// quadratic time on a heading with a long run of spaces before its last character. headingName
// (scripts/lib/vault-memory-core.js) reads it in linear time; these checks pin that it gives the
// old pattern's answer on every line and stays fast. Made-up lines only; nothing from a vault.
// Run: node app/vault-heading-linear.test.js (the App tests job runs it through npm test).

const assert = require('node:assert/strict');
const core = require('../scripts/lib/vault-memory-core');

const OLD = /^##\s+(.+?)\s*$/;
function oldName(line) {
  const h = OLD.exec(line);
  return h ? h[1] : null;
}

let passed = 0;
let failed = 0;
function test(label, fn) {
  try { fn(); passed++; console.log(`ok - ${label}`); }
  catch (e) { failed++; console.log(`not ok - ${label}\n  ${e.message}`); }
}

const EDGES = [
  '', '#', '##', '## ', '##  ', '##   ', '##\t', '##\t\t', '## \r', '##  \r', '##   \r', '## \r ',
  '##\u2028 ', '## \u2028', '##  \u2028', '##\u00a0\u00a0', '##\ufeff\ufeff', '## a', '##a', '###', '### a',
  '## Summary', '## Summary   ', '## Summary\r', '## Summary \r', '##   Decisions  ', '## Two words',
  '## a\rb', '## a \r b', '## a\u2028b', '## a\u2029', '## a\t\t', '## A\u3000', ' ## a', '## \u00a0a\u00a0',
  '##\ta\tb\t', '## next steps\r\r', '## x ' + ' '.repeat(50) + 'y', '## ' + ' '.repeat(50), '##' + '\r'.repeat(5),
  '## ' + '\r'.repeat(3) + ' ', '## \u2029\u2029', '## é', '## 😀 ', '##\u200a\u200a',
];

test('the old pattern\'s answer on every edge line', () => {
  for (const line of EDGES) {
    assert.equal(core.headingName(line), oldName(line), JSON.stringify(line));
  }
});

test('the old pattern\'s answer on 20,000 random lines', () => {
  const alphabet = ['#', '#', '#', ' ', ' ', '\t', '\r', '\u2028', '\u00a0', '\ufeff', 'a', 'B', '-', '.', 'é'];
  let seed = 1044;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let n = 0; n < 20000; n++) {
    const len = Math.floor(rand() * 12);
    let line = rand() < 0.7 ? '##' : '';
    for (let i = 0; i < len; i++) line += alphabet[Math.floor(rand() * alphabet.length)];
    assert.equal(core.headingName(line), oldName(line), JSON.stringify(line));
  }
});

test('a heading with 200,000 spaces before its last letter is read in under 2 s', () => {
  const line = '## a' + ' '.repeat(200000) + 'b';
  const start = process.hrtime.bigint();
  const name = core.headingName(line);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(name, line.slice(3));
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
});

test('parseNote files the lines under a long, spaced heading, fast', () => {
  const heading = '## Summary' + ' '.repeat(100000) + 'x';
  const note = ['---', 'title: "made up"', '---', heading, '- one', '## Decisions  ', '- two'].join('\n');
  const start = process.hrtime.bigint();
  const parsed = core.parseNote(note);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  assert.deepEqual(parsed.bullets('decisions'), ['two']);
  assert.deepEqual(parsed.bullets(('summary' + ' '.repeat(100000) + 'x')), ['one']);
});

console.log(`\nvault-heading-linear: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
