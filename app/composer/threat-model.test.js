'use strict';
// Run: node app/composer/threat-model.test.js
//
// S85: docs/COMPOSER-THREAT-MODEL.md has one automated test per item. For each item, the Test cell
// names a test file and the item's marker ("[T2]") or an exact quoted assertion label in it, or the
// plan row that adds the test. This checks that a named file exists and holds the marker or label,
// that a named row exists in docs/PLAN-1.1.md and isn't DONE (a DONE row must have swapped its
// item to a real test), that every [Tn] marker used in a test file belongs to an item, and that the
// threat model stays one page.

const fs = require('node:fs');
const path = require('node:path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
const repoRoot = path.join(__dirname, '..', '..');
// Windows checkouts get CRLF line endings (git autocrlf), so normalise before matching on "\n".
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
const DOC = 'docs/COMPOSER-THREAT-MODEL.md';

function parseItems(doc) {
  const items = [];
  for (const line of doc.split('\n')) {
    const m = /^\| (T\d+) \|(.*)\|\s*$/.exec(line);
    if (!m) continue;
    const cells = m[2].split(' | ').map((s) => s.trim());
    items.push({ id: m[1], cells, test: cells[cells.length - 1] });
  }
  return items;
}

// "`app/x.test.js [T2]`", "`app/x.test.js "label"`" or "S77".
function parseTest(cell) {
  let m = /^`(app\/[\w./-]+\.test\.js) \[(T\d+)\]`$/.exec(cell);
  if (m) return { kind: 'marker', file: m[1], marker: `[${m[2]}]` };
  m = /^`(app\/[\w./-]+\.test\.js) "([^"]+)"`$/.exec(cell);
  if (m) return { kind: 'label', file: m[1], label: m[2] };
  m = /^(S[1-9]\d{2}|S\d{2})$/.exec(cell);
  if (m) return { kind: 'row', row: m[1] };
  return null;
}

function rowStatus(plan, row) {
  const line = plan.split('\n').find((l) => l.startsWith(`| ${row} |`));
  if (!line) return null;
  const cells = line.split('|');
  return cells[cells.length - 2].trim();
}

const doc = read(DOC);
const plan = read('docs/PLAN-1.1.md');
const items = parseItems(doc);

process.stdout.write('\nthe threat model\n');
assert(items.length >= 10, `the threat model lists its items (${items.length})`);
assert(items.every((it, i) => it.id === `T${i + 1}`), 'item ids run T1, T2, ... in order with no gaps or repeats');
assert(items.every((it) => it.cells.length === 4 && it.cells.every((c) => c.length > 0)),
  'every item fills Through, The attacker tries to, Defence and Test');
assert(doc.split('\n').length <= 80, `it stays one page (${doc.split('\n').length} lines of at most 80)`);
for (const ch of ['web page', 'PR', 'worker']) {
  assert(new RegExp(ch).test(doc.split('| ID |')[0]), `it says what an attacker could try through a ${ch}`);
}

process.stdout.write('\none automated test per item\n');
const markersByFile = new Map();
for (const it of items) {
  const t = parseTest(it.test);
  if (!t) { assert(false, `${it.id}: its Test cell is a test reference or a row (${it.test})`); continue; }
  if (t.kind === 'row') {
    const status = rowStatus(plan, t.row);
    assert(status !== null, `${it.id}: row ${t.row} exists in docs/PLAN-1.1.md`);
    assert(status !== null && !/^DONE/.test(status),
      `${it.id}: row ${t.row} still has to add its test (${status}); a DONE row's item must name its test`);
    continue;
  }
  const abs = path.join(repoRoot, t.file);
  const exists = fs.existsSync(abs);
  assert(exists, `${it.id}: ${t.file} exists`);
  if (!exists) continue;
  const text = read(t.file);
  if (t.kind === 'marker') {
    assert(t.marker === `[${it.id}]`, `${it.id}: its marker is its own id (${t.marker})`);
    const count = text.split(`'${t.marker} `).length - 1 + text.split(`\`${t.marker} `).length - 1;
    assert(count > 0, `${it.id}: ${t.file} has assertions labelled ${t.marker} (${count})`);
    if (!markersByFile.has(t.file)) markersByFile.set(t.file, text);
  } else {
    assert(text.includes(`'${t.label}'`) || text.includes(`\`${t.label}\``), `${it.id}: ${t.file} has the assertion "${t.label}"`);
  }
}

process.stdout.write('\nno test claims an item that isn\'t there\n');
const ids = new Set(items.map((it) => it.id));
for (const file of ['app/composer/attack-tests.test.js', 'app/composer/replay/replay.test.js']) {
  const used = new Set([...read(file).matchAll(/\[(T\d+)\]/g)].map((m) => m[1]));
  const orphans = [...used].filter((id) => !ids.has(id));
  assert(orphans.length === 0, `${file}: every [Tn] marker is an item (${orphans.join(', ') || 'all are'})`);
  for (const id of used) {
    const it = items.find((x) => x.id === id);
    assert(it && it.test.includes(file), `${file}: ${id} is the file the threat model names for it`);
  }
}

process.stdout.write('\nthe check itself can fail\n');
{
  assert(parseTest('`app/a.test.js [T1]`').kind === 'marker' && parseTest('S77').kind === 'row'
    && parseTest('`app/a.test.js "x y"`').kind === 'label', 'the three Test forms parse');
  assert(parseTest('tested by hand') === null && parseTest('S7') === null && parseTest('`docs/a.md [T1]`') === null,
    'anything else is refused');
  const fake = '| S99 | x | y | z | w | v | DONE (#1) |\n| S98 | x | READY |';
  assert(/^DONE/.test(rowStatus(fake, 'S99')) && rowStatus(fake, 'S98') === 'READY' && rowStatus(fake, 'S97') === null,
    'a row\'s status reads from its last cell');
}

process.stdout.write(`\nthreat-model: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exitCode = 1;
