'use strict';
// Run: node app/renderer/plain-words.test.js
//
// Worker D item 3e: no builders' codes on screen. Reads the words these renderer files put in front
// of Blue (the cheat sheet's note, the visible text and tooltips of index.html, the shark's notes in
// app.js and the Resume list's rows) and fails on a plan row ID (S plus two or three digits), a
// decision number (D- plus digits), "design brief" or "ConPTY". Comments are not on screen, so they
// are not read. in-focus-card.js and shell-nav.js wait for open PRs #826 and #900, so they are not
// read here yet.

const fs = require('node:fs');
const path = require('node:path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const CODE = /\bS\d{2,3}\b|\bD-\d+\b|design brief|ConPTY/i;
function clean(label, text) {
  const m = String(text).match(CODE);
  assert(!m, `${label} has no builders' code${m ? ` (found ${JSON.stringify(m[0])} in ${JSON.stringify(String(text).slice(0, 120))})` : ''}`);
}

// The regex itself must catch what it is for, or every check below passes for nothing.
assert(['S51', 'S100', 'D-182', 'the design brief', 'ConPTY'].every((t) => CODE.test(t))
  && !['Shark', 'Size 12', 'Ctrl+D', '2026-10-27 06:05'].some((t) => CODE.test(t)), 'the code pattern catches codes and nothing else');

// The cheat sheet's note.
const C = require('./cheat-sheet.js');
clean('the cheat sheet\'s spoken-phrases note', C.PHRASES_NOTE);
assert(/aren't ready yet/.test(C.PHRASES_NOTE), 'the note says spoken phrases aren\'t ready yet');

// index.html: visible text and the attributes Blue reads (tooltips, labels, placeholders).
// This only reads Mako's own file to find its words; nothing here is put on a page. Comments,
// scripts and styles are cut by plain index search (each cut part ends at its first closing mark),
// then every tag becomes a line break.
function cutBetween(src, open, close) {
  let out = '';
  let at = 0;
  const lower = src.toLowerCase();
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start < 0) return out + src.slice(at);
    const end = lower.indexOf(close, start + open.length);
    out += src.slice(at, start);
    if (end < 0) return out;
    at = end + close.length;
  }
}
function tagsToLines(src) {
  let out = '';
  let inTag = false;
  for (const ch of src) {
    if (inTag) { if (ch === '>') { inTag = false; out += '\n'; } }
    else if (ch === '<') inTag = true;
    else out += ch;
  }
  return out;
}
let html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
html = cutBetween(cutBetween(cutBetween(html, '<!--', '-->'), '<script', '</script'), '<style', '</style');
const attrs = [...html.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]*)"/g)].map((m) => m[1]);
const text = tagsToLines(html).split('\n').map((l) => l.trim()).filter(Boolean);
assert(text.length > 20 && attrs.length > 10, `index.html was read (${text.length} lines of text, ${attrs.length} attributes)`);
const badText = text.filter((l) => CODE.test(l));
const badAttrs = attrs.filter((a) => CODE.test(a));
assert(badText.length === 0, `index.html's visible text has no builders' code${badText.length ? ` (${JSON.stringify(badText)})` : ''}`);
assert(badAttrs.length === 0, `index.html's tooltips and labels have no builders' code${badAttrs.length ? ` (${JSON.stringify(badAttrs)})` : ''}`);
assert(text.includes('Agents run in-app here, each in its own terminal.'), 'the Terminals bar says each agent has its own terminal');

// app.js: every note the shark shows (setShark({ note: ... })), read from the source as written.
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const notes = [...app.matchAll(/setShark\(\{\s*note:\s*(`[^`]*`|'(?:[^'\\]|\\.)*')/g)].map((m) => m[1]);
assert(notes.length >= 3, `app.js's shark notes were found (${notes.length})`);
for (const n of notes) clean(`the shark note ${n.slice(0, 60)}`, n.replace(/\$\{[^}]*\}/g, ''));
assert(notes.includes("'The shark is ready'"), 'a loaded shark says "The shark is ready", not its shape file\'s code');

// The Resume list's rows.
const V = require('./session-resume-view.js');
const row = { role: null, worktree: 'D:\\Workspace\\made-up', stoppedAt: '2026-10-27T10:05:00.000Z', stopReason: 'unknown', mayBeExpired: true };
const t = V.describeRow(row, (r) => r, 'America/New_York');
for (const part of [t.label, t.detail, ...t.warnings]) clean('a Resume row', part);
assert(!/UTC/.test(t.detail), 'a Resume row shows local time, not UTC');

process.stdout.write(`\nplain-words: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
