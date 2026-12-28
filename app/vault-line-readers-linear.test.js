'use strict';
// Issue #1052: "What Mako knows" (app/composer/vault-knows.js) and the note reader
// (scripts/lib/vault-memory-core.js) read headings, bullets, properties and decision lines with
// patterns that backtrack over a long run of spaces before a lone line break ("\r", U+2028, U+2029).
// One heading with 5,000 spaces froze Mako's main process for about 16 seconds. These checks pin
// that the linear readers give the old patterns' answers and that the whole panel stays fast.
// Made-up lines only; nothing from a vault.
// Run: node app/vault-line-readers-linear.test.js (the App tests job runs it through npm test).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../scripts/lib/vault-memory-core');
const knows = require('./composer/vault-knows');

// The old patterns, written out here, never read from the code under test.
const OLD_HEADING = /^#{1,6}\s+(.+?)\s*$/;
const OLD_BULLET = /^\s*[-*]\s+(.+)$/;
const OLD_FIELD = /^([A-Za-z][\w-]*):\s*(.*)$/;
const OLD_ROLLUP = /^\s*-\s+(\d{4}-\d{2}-\d{2})\s+·\s+(.+?)(?:\s+·\s+(\[\[[^\]]+\]\]))?\s*$/;
const OLD_LOG = /^##\s+(\d{4}-\d{2}-\d{2}):\s+(.+?)\s*$/;

let passed = 0;
let failed = 0;
function test(label, fn) {
  try { fn(); passed++; console.log(`ok - ${label}`); }
  catch (e) { failed++; console.log(`not ok - ${label}\n  ${e.message}`); }
}

function sameAsOld(line) {
  const shown = JSON.stringify(line);
  const h = OLD_HEADING.exec(line);
  assert.equal(core.headingName(line, /^#{1,6}\s+/.exec(line)), h ? h[1] : null, `heading of ${shown}`);
  // The one caller skips a bullet with no words, so an empty text and no bullet are the same to it.
  const b = OLD_BULLET.exec(line);
  assert.equal((core.bulletText(line) || '').trim(), b ? b[1].trim() : '', `bullet of ${shown}`);
  const f = OLD_FIELD.exec(line);
  assert.deepEqual(core.fieldLine(line), f ? { key: f[1], value: f[2] } : null, `property of ${shown}`);
  // A dated line with no words after its date gave an empty decision; it is left out now.
  const r = OLD_ROLLUP.exec(line);
  assert.deepEqual(knows.rollupLine(line), r && r[2].trim() ? { date: r[1], text: r[2], link: r[3] || '' } : null, `rollup line of ${shown}`);
  const l = OLD_LOG.exec(line);
  assert.deepEqual(knows.logHeading(line), l && l[2].trim() ? { date: l[1], text: l[2], link: '' } : null, `log heading of ${shown}`);
}

const D = '- 2026-12-07 · ';
test('the old patterns\' answers on every edge line', () => {
  for (const line of [
    '', '#', '# ', '#  ', '# a', '#a', '###### a  ', '####### a', '# a\rb', '# a \r', '# \r ', '#\u2028\u2028', '## Unsure  ',
    '- a', '* a ', '- a\rb', '-  ', 'k:', 'k: v', 'k:v ', 'k: \r', 'k: a\rb', 'k-1_x:  "q" ', '1k: v', 'k : v',
    `${D}a`, `${D}a · [[x]]`, `${D}a · [[x|y]]  `, `${D}a · b · [[x]]`, `${D}a · [[x]] · [[y]]`, `${D}a · [[x · [[y]]`,
    `${D}a [[x]]`, `${D}a· [[x]]`, `${D}a · [[]]`, `${D}a · [[x]]]`, `${D}a] · [[x]]`, `${D}[[x]]`, `${D}· [[x]]`,
    `${D}a\rb · [[x]]`, `${D}a \r · [[x]]`, `${D}a · [[x\ry]]`, `${D}a  ·  [[x]]`, `${D}`, `${D}  `, '- 2026-12-07 ·a',
    '## 2026-12-08: lanes (D-116)', '## 2026-12-08:lanes', '## 2026-12-08: a\rb', '## 2026-12-08:   ', '# 2026-12-08: a',
  ]) sameAsOld(line);
});

test('the old patterns\' answers on 40,000 random lines', () => {
  const alphabet = [' ', ' ', ' ', '\t', '\r', '\u2028', '\u00a0', '#', '-', ':', '·', ' · ', '[[', ']]', ']', '|', 'x', 'é', ' · [[x]]'];
  const starts = ['', '#', '## ', '- ', 'k:', D, D + 'a', '## 2026-12-08: '];
  let seed = 1052;
  const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
  const lines = new Set();
  for (let n = 0; n < 40000; n++) {
    let line = starts[Math.floor(rand() * starts.length)];
    for (let i = Math.floor(rand() * 10); i > 0; i--) line += alphabet[Math.floor(rand() * alphabet.length)];
    lines.add(line);
    sameAsOld(line);
  }
  // Enough different lines, and enough that each old pattern read, to mean something.
  const read = (re, ok = () => true) => [...lines].filter((l) => { const m = re.exec(l); return m && ok(m); }).length;
  const counts = { lines: lines.size, heading: read(OLD_HEADING), bullet: read(OLD_BULLET), property: read(OLD_FIELD), rollup: read(OLD_ROLLUP), link: read(OLD_ROLLUP, (m) => m[3]), log: read(OLD_LOG) };
  console.log(`  ${JSON.stringify(counts)}`);
  assert.ok(counts.lines > 20000 && Object.values(counts).every((c) => c > 300), JSON.stringify(counts));
});

// Issue #1126: the links of a line, read as their labels, one pattern after the other.
const oldLinks = (line) => line
  .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
  .replace(/\[\[([^\]]*)\]\]/g, '$1')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

test('links: the old patterns\' answers on edge lines and 60,000 random lines', () => {
  const same = (line) => assert.equal(knows.plainLinks(line), oldLinks(line), `links of ${JSON.stringify(line)}`);
  for (const line of [
    '', '[', '[[', '[[]]', '[[|]]', '[]()', '[](', '[[a]]', '[[a|b]]', '[[a|b|c]]', '[[a|b]', '[[a]|b]]', '[[a|[[b|c]]', '[[[a|b]]]', '[[a|b]] [[c]] [d](e)',
    '[[a\nb|c]]', '[a](b', '[a](b)c)', '[a] (b)', '[a][b](c)', '[[a](b)', '[[a]](b)', '[[[a]](b)](c)', '[[a|b] [[c|d]]', '[a]([[b|c]])', '[[$1|$2]] [$&]($1)',
  ]) same(line);
  const alphabet = ['[', '[', '[[', ']', ']', ']]', '|', '(', ')', '](', 'a', ' ', '\n', '$1'];
  let seed = 1126, read = 0;
  const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x80000000; };
  for (let n = 0; n < 60000; n++) {
    let line = '';
    for (let i = Math.floor(rand() * 16); i > 0; i--) line += alphabet[Math.floor(rand() * alphabet.length)];
    same(line);
    if (oldLinks(line) !== line) read++;
  }
  assert.ok(read > 5000, `only ${read} lines held a link`);
});

test('links: a 512 KB line of openings, of any kind, is read in under 2 s', () => {
  const size = 512 * 1024;
  for (const part of ['[', '[[a|', '[[a|b] ', '[a](', '[a] ', '[[a] ', '|[[', '[[a|b]] ', '[[a]] ', '[a](b) ']) {
    const line = part.repeat(Math.floor(size / part.length));
    const start = process.hrtime.bigint();
    knows.plainLinks(line);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    assert.ok(ms < 2000, `${JSON.stringify(part)} took ${ms.toFixed(0)} ms`);
  }
});

// The panel itself, on a made-up vault whose notes hold such lines, beside lines it must still show.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-vault-lines-'));
const put = (rel, text) => {
  const f = path.join(TMP, 'vault', ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  return f;
};
// Long enough that each old pattern takes over 2 s, short enough that the cubic ones end and say so.
const GAP = `${' '.repeat(5000)}a\rb`; // headings and decision lines
const LONG_GAP = `${' '.repeat(200000)}a\rb`; // bullets and properties
const PROJECT = `Mako/Projects/${knows.DEFAULT_PROJECT}`;
put('Mako index.md', '# Mako index\n');
put(`${PROJECT}/Decisions.md`, `${D}${GAP}\n${D}a${' '.repeat(5000)}b\n${D}  \n${D}Kept in the vault · [[${PROJECT}/Tasks/2026-12/n|n]]\n`);
put(`${PROJECT}/Tasks/2026-12/2026-12-08 n.md`, `---\nodd: ${LONG_GAP}\ntitle: Made up\n---\n# ${GAP}\n## Unsure\n- ${LONG_GAP}\n- Kept unsure line\n`);
const log = put('../DECISIONS.md', `## 2026-12-06: ${GAP}\n## 2026-12-08: Kept in the log\n`);

test('the panel reads lines with very long runs of spaces in under 2 s and still shows the rest', () => {
  const k = knows.createVaultKnows({
    fs, getVaultDir: () => path.join(TMP, 'vault'), getRepoDecisionsFile: () => log, now: () => new Date(2026, 11, 9, 9, 30),
  });
  const start = process.hrtime.bigint();
  const o = k.overview();
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  const texts = o.decisions.map((x) => x.text);
  assert.ok(texts.includes('Kept in the vault') && texts.includes('Kept in the log') && texts.includes('a b'), JSON.stringify(texts).slice(0, 300));
  assert.ok(texts.every(Boolean), 'no empty decision is shown');
  assert.deepEqual(o.sessions.map((s) => s.title), ['Made up']);
  assert.deepEqual(o.unsure.map((u) => u.text), ['Kept unsure line']);
});

test('a decision line with 10,000 link openings, or 200,000 spaces, before its link is read in under 2 s', () => {
  const start = process.hrtime.bigint();
  const many = knows.rollupLine(`${D}a${' · [[x'.repeat(10000)}]]`);
  const gap = knows.rollupLine(`${D}a${' '.repeat(200000)}b${' ·'.repeat(50000)} · [[x]]`);
  const none = knows.rollupLine(`${D}a${' · x'.repeat(50000)}]]`);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  assert.equal(many.text, 'a');
  assert.equal(gap.link, '[[x]]');
  assert.equal(none.link, '');
});

test('the note reader takes a 200,000-space property in under 2 s', () => {
  const start = process.hrtime.bigint();
  const n = core.parseNote(`---\nodd: ${' '.repeat(200000)}a\rb\ntitle: "kept"\n---\nx\n`);
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  assert.deepEqual(n.fields, { title: 'kept' });
});

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { console.log(`(left ${TMP}: ${e.code})`); }
console.log(`\nvault-line-readers-linear: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
