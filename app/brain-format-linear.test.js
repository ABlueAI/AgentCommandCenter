'use strict';
// Run: node app/brain-format-linear.test.js
// S89 follow-up (#882, review run 5): a fact line and its context fields are read in linear time.
// The regexes they replace, `^\s*-\s+\[fact\]\s+(.+?)\s*$` and `^\s*([a-z_]+)\s*:\s*(.*?)\s*$`,
// took quadratic time on a long run of spaces before a last character, so one 1 MB note could hold
// the checker for minutes. Made-up lines only; nothing from Blue's vault.
//   1. the new reading gives the same fact as the old regexes on 20,000 short random lines, and on
//      a fixed list of edge lines (white space only, line breaks inside, nested parentheses);
//   2. the lines that were slow are read fast, measured.

const F = require('../scripts/lib/brain-format.js');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}

// The old reading, written out here as it was on main (60eff54), never read from the code under test.
const OLD_FACT = /^\s*-\s+\[fact\]\s+(.+?)\s*$/;
const OLD_KV = /^\s*([a-z_]+)\s*:\s*(.*?)\s*$/;
function oldReadFact(line) {
  const m = OLD_FACT.exec(line);
  if (!m) return null;
  const rest = m[1];
  const fields = {};
  let start = -1;
  if (rest.endsWith(')')) {
    let depth = 0;
    for (let i = rest.length - 1; i >= 0; i--) {
      const c = rest.charCodeAt(i);
      if (c === 41) depth += 1;
      else if (c === 40) { depth -= 1; if (depth === 0) { start = i; break; } }
    }
  }
  if (start >= 0) {
    for (const part of rest.slice(start + 1, -1).split(';')) {
      const kv = OLD_KV.exec(part);
      if (kv) fields[kv[1]] = kv[2];
    }
  }
  const text = (start >= 0 ? rest.slice(0, start) : rest).trim();
  return { text, fields };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

process.stdout.write('\nthe same fact as before, on edge lines\n');
const EDGES = [
  '- [fact] Blue drinks tea (source: [[Call (Nov)]]; valid_at: 2026-11-02; trust: notes)',
  '- [fact]', '- [fact] ', '- [fact]  ', '- [fact]\t\t', '- [fact] \r', '- [fact]\r ', '- [fact] \u2028',
  '- [fact] \u2028 ', '- [fact] a\rb', '- [fact] a \u2028', '- [fact] \u00a0a\u00a0', '-[fact] a',
  '  -   [fact]   spaced   ', '- [fact]a', '- [fact] (source: x)', '- [fact] t (source : x ; trust:notes )',
  '- [fact] t (source: a\rb)', '- [fact] t (Source: x)', '- [fact] t (: x)', '- [fact] t ((x))',
  '- [fact] t (source: x', '- [fact] t )', '* [fact] t', '- [Fact] t', '- [fact] \ufeffx',
];
for (const line of EDGES) {
  assert(same(F.readFact(line), oldReadFact(line)), `${JSON.stringify(line)}: ${JSON.stringify(F.readFact(line))}`);
}

process.stdout.write('\nthe same fact as before, on 20,000 random short lines\n');
// A fixed seed, so a failure can be run again.
let seed = 0x5eed89;
const rand = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed % n; };
const PIECES = [' ', ' ', '\t', '\r', '\u2028', '\u00a0', 'a', 'b', '(', ')', ';', ':', 'source', 'trust', '_', '-', '[fact]', 'X', '1'];
let mismatches = 0, facts = 0, firstMismatch = null;
for (let i = 0; i < 20000; i++) {
  const head = ['- [fact]', '- [fact] ', ' -  [fact]', '- [fact]\t', '-  [fact] '][rand(5)];
  let tail = '';
  const len = rand(12);
  for (let j = 0; j < len; j++) tail += PIECES[rand(PIECES.length)];
  const line = head + tail;
  const a = F.readFact(line), b = oldReadFact(line);
  if (b) facts += 1;
  if (!same(a, b)) { mismatches += 1; if (!firstMismatch) firstMismatch = line; }
}
assert(mismatches === 0, `no line read differently (got ${mismatches}${firstMismatch ? `, first ${JSON.stringify(firstMismatch)}` : ''})`);
assert(facts > 5000 && facts < 20000, `the random lines hold facts and non-facts (got ${facts} facts)`);

process.stdout.write('\nthe slow lines are read fast\n');
// 200,000 spaces: main's regexes took 26 s (fact text) and 61 s (a context field) in a Linux cloud
// session (measured 2026-12-26 with this test against main's brain-format.js), growing with the
// square of the run. The new reading took under 2 ms; 2 s leaves room for a slow Windows runner.
const N = 200000;
const slow = [
  ['a fact text with a long run of spaces before its last letter', `- [fact] a${' '.repeat(N)}x`],
  ['a context field with a long run of spaces before its last letter', `- [fact] t (source: a${' '.repeat(N)}x)`],
  ['a fact of spaces only', `- [fact]${' '.repeat(N)}`],
];
for (const [label, line] of slow) {
  const t = process.hrtime.bigint();
  const f = F.readFact(line);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert(f !== null && ms < 2000, `${label}: read in under 2 s (got ${ms.toFixed(1)} ms)`);
}
const big = F.readFact(`- [fact] a${' '.repeat(N)}x (source: s${' '.repeat(N)}t; trust: notes)`);
assert(big && big.text === `a${' '.repeat(N)}x` && big.fields.source === `s${' '.repeat(N)}t` && big.fields.trust === 'notes',
  'the long fact keeps its whole text and fields');

process.stdout.write(`\nbrain-format-linear.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
