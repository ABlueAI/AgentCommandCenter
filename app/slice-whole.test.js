'use strict';
// slice-whole.js: a fixed-length cut never leaves half of a surrogate pair (issues #616 and #621).
const assert = require('node:assert/strict');
const { after, test: runTest } = require('node:test');
const { sliceWhole } = require('./slice-whole');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async () => {
    try {
      await run();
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

// #648: every fixed-length cut of free text in the Composer's files (subfolders included) and the
// three voice renderer modules goes through sliceWhole. The scan sees a cut after a name, a call, a
// string or a template literal, at a number or a named constant, with .slice or .substring. A plain
// cut is allowed only where it is pinned here with its reason, never on text that is shown.
const fs = require('node:fs');
const path = require('node:path');
const PLAIN_CUTS = {
  'composer/claim-check.js': ['files.slice(0, MAX_LISTED)', 'failed.slice(0, 5)', 'pending.slice(0, 5)', "'pass').slice(0, 3)", 'passed.slice(0, 3)'], // file and check-name lists (arrays), not text; each name and the joined line are cut whole by oneLine (sliceWhole)
  'composer/contracts.js': ['issues\n    .slice(0, 5)'], // a schema's issue list (an array), not text
  'composer/llm-guard/guard.js': ['flagged.slice(0, 3)'], // the first three flagged spans (an array), not text
  'composer/codex-review.js': ['files_changed.slice(0, 5)', 'all.slice(0, MAX_FINDINGS)', 'changed.slice(0, 5)'], // a receipt's changed-file list, the findings list and the worktree's changed paths (#658) (arrays)
  'composer/day-metrics.js': ['lanes.slice(0, MAX_LANES)', 'gaps.slice(0, MAX_GAPS)'], // the evening summary's lines (arrays), each shown whole
  'composer/dispatch-policy.js': ['shared.slice(0, 50)', 'shared.slice(0, 3)'], // a lane's shared files (arrays)
  'composer/safe-phrase.js': ['text.slice(0, TEXT_CHECK_MAX_CHARS)'], // bounds a check, never shown (#512)
  'composer/topics.js': [
    "'').slice(0, MAX_SLUG)", // a slug already reduced to a-z, 0-9 and '-', so no surrogate pair can be cut
    'sessions.slice(0, MAX_SESSIONS)', // a topic's session list (an array)
  ],
  'composer/vault-knows.js': [
    'all.slice(0, NOTE_LINES)', // a dated note's lines (an array); each line is cut by clean()
    'out.slice(0, RECENT_DECISIONS)', // the decisions list (an array)
    'files.slice(0, RECENT_NOTES)', // the notes list (an array)
    'files.slice(0, UNSURE_NOTES)', // the notes list (an array)
    'problems.slice(0, MAX_PROBLEMS)', // the problems list (an array); each field is cut by clean()
  ],
};
// A Windows checkout is CRLF (.gitattributes text=auto), so line ends are made LF before matching.
// The scan reads every file through cutsIn, and the self-check below runs a CRLF copy through the
// same cutsIn, so it fails on any checkout if the scan stops normalising (#668).
const toLf = (text) => text.replace(/\r\n/g, '\n');
const CUT_RE = /[\w\])`'"]+\s*\.(?:slice|substring)\(0,\s*(?:\d+|[A-Z_][A-Z0-9_]*)\)/g;
const cutsIn = (text) => [...toLf(text).matchAll(CUT_RE)].map((m) => m[0]);
function walkJs(rel) {
  return fs.readdirSync(path.join(__dirname, rel), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === 'fixtures' ? [] : walkJs(`${rel}/${e.name}`);
    return e.name.endsWith('.js') && !e.name.endsWith('.test.js') ? [`${rel}/${e.name}`] : [];
  });
}
const CUT_FILES = [...walkJs('composer'), 'renderer/stt-bootstrap.js', 'renderer/tts-playback-queue.js', 'renderer/tts-bootstrap.js'];
test('the Composer and voice renderer files cut text only through sliceWhole (#648)', () => {
  assert.ok(CUT_FILES.length >= 20 && CUT_FILES.includes('composer/replay/replay.js'), `the scan reaches the Composer's files, subfolders included (${CUT_FILES.length})`);
  const plain = [];
  let users = 0;
  for (const rel of CUT_FILES) {
    const src = fs.readFileSync(path.join(__dirname, rel), 'utf8');
    const found = cutsIn(src);
    const pinned = PLAIN_CUTS[rel] || [];
    for (const cut of found) if (!pinned.includes(cut)) plain.push(`${rel}: ${cut}`);
    for (const cut of pinned) assert.ok(found.includes(cut), `${rel}: the pinned plain cut ${JSON.stringify(cut)} is still there, so its entry is not stale`);
    if (/sliceWhole\(/.test(src)) {
      users++;
      const imported = rel.startsWith('renderer/')
        ? /import \{ sliceWhole \} from '\.\/slice-whole\.js';/.test(src)
        : /const \{ sliceWhole \} = require\('(\.\.\/)+slice-whole'\);/.test(src);
      assert.ok(imported, `${rel} takes sliceWhole from the shared copy, not one of its own`);
    }
  }
  assert.deepEqual(plain, [], 'no plain cut of text is left');
  assert.ok(users >= 13, `the cut sites use sliceWhole (${users} files)`);
  const sample = '`a${b}`.slice(0, 9); \'q\'.slice(0, 2); "q".slice(0, 2); name.slice(0, MAX); x.substring(0, 4); String(y).slice(0, 9); arr.slice(1)';
  const crlf = 'const x = issues\r\n    .slice(0, 5);\r\n';
  assert.deepEqual(cutsIn(crlf), PLAIN_CUTS['composer/contracts.js'], 'the scan\'s own cutsIn makes a CRLF copy of the pinned multi-line cut match its pin');
  assert.equal(toLf('a\r\nb\nc\r\n'), 'a\nb\nc\n', 'toLf turns every CRLF into LF and leaves LF alone');
  assert.equal([...sample.matchAll(CUT_RE)].length, 6, 'the scan sees a template literal, both quotes, a constant bound, substring and a call, and not a slice from 1');
});

test('the renderer copy gives the same answers as this one (#648)', async () => {
  const { sliceWhole: rendererCopy } = await import('./renderer/slice-whole.js');
  const cases = [['a'.repeat(299) + SHARK + 'tail', 300], ['a'.repeat(298) + SHARK, 300], [`short ${SHARK}`, 300], ['b'.repeat(400), 300], ['', 3], [12345, 3], [SHARK, 1]];
  for (const [text, max] of cases) assert.equal(rendererCopy(text, max), sliceWhole(text, max), `same cut for ${String(text).length} code units at ${max}`);
});
