'use strict';
// Run: node app/history-links.test.js
//
// Every relative Markdown link inside docs/history/ opens a file that exists. A1's move (PR #766)
// put the finished records one or two folders deeper, which left 16 links pointing at files that
// weren't there (STATUS.md, AGENTS.md, docs/PLAN-1.1.md and the PR template), while
// docs/history/README.md told readers the links still worked. This keeps a later move from doing
// the same quietly.
//
// Not checked: web links (http, https, mailto), in-page anchors, and the three absolute D:/ paths
// in BUILDER-HANDOFF-mako-taskbar-identity.md, which point into a worktree on Blue's PC as it was
// when the record was written; their count is pinned so a new one has to be looked at.
// Only inline links written [text](target) or [text](target "title") on one line are read. Angle-
// bracket targets, targets with spaces or parentheses, single-quoted titles, links split across
// lines and reference definitions ([x]: path) are not; none is in docs/history on 2026-12-23.

const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const repoRoot = path.join(__dirname, '..');
const historyDir = path.join(repoRoot, 'docs', 'history');

function markdownFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return markdownFiles(p);
    return e.isFile() && e.name.endsWith('.md') ? [p] : [];
  });
}

// [text](target) or [text](target "title"); the target is the first run of non-space characters.
const LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const EXTERNAL = /^(https?:|mailto:|#)/i;
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;

// Returns { broken: [...], windowsAbsolute: [...], checked } for the Markdown files under dir.
function scan(dir) {
  const broken = [];
  const windowsAbsolute = [];
  let checked = 0;
  for (const file of markdownFiles(dir)) {
    const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(LINK)) {
        const target = m[1];
        const where = `${path.relative(repoRoot, file).split(path.sep).join('/')}:${i + 1} -> ${target}`;
        if (EXTERNAL.test(target)) continue;
        if (WINDOWS_ABSOLUTE.test(target)) { windowsAbsolute.push(where); continue; }
        const filePart = target.split('#')[0];
        if (!filePart) continue;
        let decoded;
        try { decoded = decodeURIComponent(filePart); }
        catch (err) { broken.push(`${where} (bad escape: ${err.message})`); continue; }
        checked++;
        if (!fs.existsSync(path.resolve(path.dirname(file), decoded))) broken.push(where);
      }
    });
  }
  return { broken, windowsAbsolute, checked };
}

console.log('docs/history links');

// The scanner itself: a planted broken link is caught, a good one passes (so an empty result
// below means the links work, not that the scanner matched nothing).
{
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'history-links-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sub'));
    fs.writeFileSync(path.join(tmp, 'here.md'), 'x');
    fs.writeFileSync(path.join(tmp, 'sub', 'a.md'),
      '[ok](../here.md) [ok2](../here.md#top "t") [gone](here.md) [web](https://example.com) [win](D:/x/y.js:1)\n');
    const r = scan(tmp);
    assert(r.checked === 3, 'scanner checks the three relative links in its fixture');
    assert(r.broken.length === 1 && r.broken[0].endsWith('/sub/a.md:1 -> here.md'),
      'scanner reports the one link that points at a missing file');
    assert(r.windowsAbsolute.length === 1, 'scanner sets absolute Windows paths aside');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const result = scan(historyDir);
assert(result.checked > 50, `docs/history has relative links to check (found ${result.checked})`);
assert(result.broken.length === 0,
  'every relative link in docs/history opens a file that exists' +
  (result.broken.length ? ':\n      ' + result.broken.join('\n      ') : ''));
assert(result.windowsAbsolute.length === 3 &&
  result.windowsAbsolute.every((w) => w.startsWith('docs/history/BUILDER-HANDOFF-mako-taskbar-identity.md:')),
  'only the three known D:/ worktree paths are left unchecked' +
  (result.windowsAbsolute.length !== 3 ? ' (found ' + result.windowsAbsolute.length + ': ' + result.windowsAbsolute.join('; ') + ')' : ''));

const readme = fs.readFileSync(path.join(historyDir, 'README.md'), 'utf8').replace(/\r\n/g, '\n').replace(/\s+/g, ' ');
assert(!readme.includes('Links inside them still point where they pointed when written'),
  'README no longer says the links point where they did before the move');

process.stdout.write(`\nhistory-links: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
