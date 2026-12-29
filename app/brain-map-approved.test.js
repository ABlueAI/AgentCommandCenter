'use strict';
// Run: node app/brain-map-approved.test.js
//
// S98: the brain map in Mako is the code Blue approved on 2026-12-24, not a redrawn version. The
// approved page's files are on his PC and named by their SHA-256. renderer/brain-map/approved-changes.json
// lists every change made to them when they moved in. This test undoes each change, one by one, and
// checks that the approved file comes back byte for byte (line ends as LF). data.js and map.js named
// private folders: for those two it is the approved file with a note in place of the names. The
// shark is checked twice: against Mako's own shark, and against what the approved page's script
// (patch-shark.mjs) made of it. So a later edit to the
// look or the logic that isn't on that list fails here, and a reviewer can read the list as the
// whole difference. Mako's own shark (renderer/shark-renderer.js) is a separate file: the map has its
// own copy, and this checks only the copy.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const DIR = path.join(__dirname, 'renderer', 'brain-map');
const lf = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const list = JSON.parse(lf(path.join(DIR, 'approved-changes.json')));

// -> the text with every change undone, or the change that could not be found exactly once
function undo(text, changes) {
  let s = text;
  for (const [here, approved] of [...changes].reverse()) {
    if (s.split(here).length !== 2) return { missing: here.slice(0, 80) };
    s = s.replace(here, () => approved);
  }
  return { text: s };
}

for (const [name, f] of Object.entries(list.files)) {
  const r = undo(lf(path.join(DIR, name)), f.changes);
  assert(!r.missing, `${name}: each of its ${f.changes.length} listed changes is there once${r.missing ? ` (not: ${r.missing})` : ''}`);
  assert(!r.missing && sha(r.text) === (f.approvedMasked || f.approved), `${name}: with them undone, it is the approved ${f.approvedFrom}${f.approvedMasked ? ', with its private names masked' : ''}`);
}
{ // the shark as the approved page had it: only Mako's own changes undone, and three.js under its page name
  const f = list.files['shark.js'], own = f.changes.filter((c) => !c[2]);
  const r = undo(lf(path.join(DIR, 'shark.js')), own);
  const page = r.missing ? '' : r.text.replace("'./vendor/three/three.module.min.js'", "'three'").replace(/'\.\/vendor\/three\/addons\//g, "'three/addons/");
  assert(own.length === 15 && f.changes.length === 25 && sha(page) === f.approvedPatched, `shark.js: with Mako's own ${own.length} changes undone, it is the shark the approved page's script makes`);
}
{
  const m = /^export const MARKUP = `([\s\S]*)`;$/m.exec(lf(path.join(DIR, 'page-markup.js')));
  const r = m ? undo(m[1], list.markup.changes) : { missing: 'the markup' };
  assert(!r.missing && sha(r.text) === list.markup.approved, 'page-markup.js: the approved page\'s own body');
}
{
  const m = /^export const SHAPE = ([\s\S]*);\n$/m.exec(lf(path.join(DIR, 'shark-shape-B3.js')));
  const approved = lf(path.join(__dirname, 'assets', 'shark', 'shark-shape-B3.json')).trim();
  assert(!!m && m[1] === approved, 'shark-shape-B3.js: exactly the approved shape file');
}
{
  const known = new Set([...Object.keys(list.files), 'page-markup.js', 'shark-shape-B3.js', 'page.js', 'nebula.jpg', 'approved-changes.json']);
  const extra = fs.readdirSync(DIR).filter((n) => !known.has(n));
  assert(extra.length === 0, `no other file is in the folder${extra.length ? ` (${extra.join(', ')})` : ''}`);
}
{ // the check itself: an unlisted edit is caught
  const f = list.files['nebula.js'];
  const r = undo(lf(path.join(DIR, 'nebula.js')).replace('sat: 1.35', 'sat: 1.30'), f.changes);
  assert(!r.missing && sha(r.text) !== f.approved, 'an edit that is not on the list fails this test');
}
{ // the picture: the approved file, byte for byte
  const file = path.join(DIR, 'nebula.jpg');
  const got = fs.existsSync(file) ? sha(fs.readFileSync(file)) : 'missing';
  assert(got === 'd877bb5f6791b329da639aab172f2905cf860bffdfbadcf92690fa8310c52b46', `nebula.jpg is the approved picture (${got.slice(0, 12)})`);
}

process.stdout.write(`\nbrain-map-approved: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
