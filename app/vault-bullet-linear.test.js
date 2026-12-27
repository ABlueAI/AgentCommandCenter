'use strict';
// Issue #1049: vault memory read a note's bullets with /^\s*[-*]\s+(.*)$/ and its observation lines
// with /^\s*[-*]\s+\[([^[\]()]+)\]\s+(.+)$/, which take quadratic time on a long run of spaces
// followed by a lone line break ("\r", U+2028, U+2029; parseNote splits only on "\n"). parseNote
// (scripts/lib/vault-memory-core.js) now reads both in linear time; these checks pin that it gives
// the old patterns' answers on every line and stays fast. Made-up lines only; nothing from a vault.
// Run: node app/vault-bullet-linear.test.js (the App tests job runs it through npm test).

const assert = require('node:assert/strict');
const core = require('../scripts/lib/vault-memory-core');

// The old patterns, written out here, never read from the code under test.
const OLD_BULLET = /^\s*[-*]\s+(.*)$/;
const OLD_OBSERVATION = /^\s*[-*]\s+\[([^[\]()]+)\]\s+(.+)$/;

// What parseNote gave on `main` e84b9c5 for a note whose one section holds this one line.
function oldBullets(line) {
  const b = OLD_BULLET.exec(line);
  return b && b[1].trim() ? [b[1].trim()] : [];
}
function oldObservations(line) {
  const o = OLD_OBSERVATION.exec(line);
  return o ? [{ category: o[1].trim().toLowerCase(), content: o[2].trim() }] : [];
}

// A note with the line under "## Notes": what bullets('notes') and observations(<the old category>) give.
function readLine(line) {
  const parsed = core.parseNote(['---', 'title: "made up"', '---', '## Notes', line].join('\n'));
  const o = OLD_OBSERVATION.exec(line);
  const category = o ? o[1].trim().toLowerCase() : 'x';
  return { bullets: parsed.bullets('notes'), observations: parsed.observations(category).map((content) => ({ category, content })) };
}

// The two readers themselves, against the old patterns' captures (untrimmed).
function sameAsOld(line) {
  const b = OLD_BULLET.exec(line);
  assert.equal(core.bulletText(line), b ? b[1] : null, `bulletText of ${JSON.stringify(line)}`);
  const o = OLD_OBSERVATION.exec(line);
  assert.deepEqual(core.observationLine(line), o ? { category: o[1], content: o[2] } : null, `observationLine of ${JSON.stringify(line)}`);
}

let passed = 0;
let failed = 0;
function test(label, fn) {
  try { fn(); passed++; console.log(`ok - ${label}`); }
  catch (e) { failed++; console.log(`not ok - ${label}\n  ${e.message}`); }
}

const SP = ' '.repeat(50);
const EDGES = [
  '', '-', '*', '- ', '-  ', '-   ', '-\t', '- a', '-a', '* a', '  - a', '\t* a  ', '- a\rb', '- a \r b',
  '- \r', '-  \r', '- \r ', '-\u2028 ', '- \u2028', '- a\u2029', '- ' + SP + 'a\rb', '- ' + SP + '\u2028',
  '- [x]', '- [x] ', '- [x]  ', '- [x]   ', '- [x] a', '- [x]a', '- [x]\ta', '- [x] \r', '- [x]  \r',
  '- [x] \r ', '- [x]\r ', '- [x] \u2028 ', '- [x] a\rb', '- [x]  a  ', '- [Fact] Two words',
  '- [a b] c', '- [ x ] c', '- [x\ry] c', '- [x(] c', '- [x[] c', '- [] c', '- [x]] c', '- [x] [y] z',
  '* [fact] a', '  - [fact] a', '- [x]' + SP + 'a\rb', '- [x] ' + SP, '- [x]\u00a0\u00a0', '- [x]\ufeff\ufeff',
  '- [x] é', '- [x] 😀 ', '-\u00a0a', '- [x]\u200a\u200a', '- [x] \u3000', '+ a', '-- a', '- - a',
];

test('the old patterns\' answers on every edge line', () => {
  for (const line of EDGES) {
    sameAsOld(line);
    const got = readLine(line);
    assert.deepEqual(got.bullets, oldBullets(line), `bullets of ${JSON.stringify(line)}`);
    assert.deepEqual(got.observations, oldObservations(line), `observations of ${JSON.stringify(line)}`);
  }
});

test('the old patterns\' answers on 20,000 random lines', () => {
  const alphabet = ['-', '*', ' ', ' ', ' ', '\t', '\r', '\u2028', '\u2029', '\u00a0', '[', ']', '(', 'x', 'x', 'a', 'é'];
  let seed = 1049;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let n = 0; n < 20000; n++) {
    const len = Math.floor(rand() * 12);
    const start = rand();
    let line = start < 0.4 ? '- [x]' : start < 0.7 ? '- ' : '';
    for (let i = 0; i < len; i++) line += alphabet[Math.floor(rand() * alphabet.length)];
    sameAsOld(line);
    const got = readLine(line);
    assert.deepEqual(got.bullets, oldBullets(line), `bullets of ${JSON.stringify(line)}`);
    assert.deepEqual(got.observations, oldObservations(line), `observations of ${JSON.stringify(line)}`);
  }
});

for (const [label, line] of [
  ['a bullet with 200,000 spaces before a lone "\\r"', '- ' + ' '.repeat(200000) + 'a\rb'],
  ['an observation line with 200,000 spaces before a lone "\\r"', '- [x]' + ' '.repeat(200000) + 'a\rb'],
  ['a bullet with 200,000 spaces before a lone U+2028', '- ' + ' '.repeat(200000) + 'a\u2028b'],
]) {
  test(`${label} is read in under 2 s`, () => {
    const note = ['---', 'title: "made up"', '---', '## Notes', line, '- [fact] kept', '- two'].join('\n');
    const start = process.hrtime.bigint();
    const parsed = core.parseNote(note);
    const bullets = parsed.bullets('notes');
    const facts = parsed.observations('fact');
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
    assert.deepEqual(bullets, ['[fact] kept', 'two']);
    assert.deepEqual(facts, ['kept']);
  });
}

console.log(`\nvault-bullet-linear: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
