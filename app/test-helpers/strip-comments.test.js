'use strict';

// The shared comment strip (issue #1011). The JavaScript strip's reading rules are also tested where
// the two security checks use it (app/ipc-gate-coverage.test.js, app/composer/llm-guard/
// guard-wiring.test.js); this file tests its options, the CSS strip, and the cases the old regex
// strips in the six other tests got wrong on `main` 33c16df.

const assert = require('node:assert/strict');
const { stripComments, stripCssComments, stripHtmlComments, stripNamed } = require('./strip-comments');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; process.stdout.write(`  ok ${name}\n`); } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

test('by default a block comment becomes spaces with its line breaks kept, and a // comment goes', () => {
  assert.equal(stripComments('a();\n/* one\ntwo */\nb(); // c\n  // d\nx();'), 'a();\n      \n      \nb(); \n  \nx();');
  assert.equal(stripComments('a(); /* c */ b();').length, 'a(); /* c */ b();'.length);
});

test("block 'space' and line 'whole-line' keep the two security checks' readings", () => {
  assert.equal(stripComments('a(); /* one\ntwo */ b();', { block: 'space' }), 'a();   b();');
  assert.equal(stripComments('a(); // kept\n  // emptied\nb();', { line: 'whole-line' }), 'a(); // kept\n\nb();');
});

test('an unknown option refuses instead of reading some other way', () => {
  assert.throws(() => stripComments('a();', { block: 'blanks' }), /block must be 'blank' or 'space'/);
  assert.throws(() => stripComments('a();', { line: 'keep' }), /line must be 'drop' or 'whole-line'/);
});

test('a comment opener inside a string, template or regex hides no code (the cases the old strips cut)', () => {
  // helper-programs.test.js read composer/dispatch-policy.js and e2e/cut-check-scenarios.js through
  // /\/\*[\s\S]*?\*\//: a glob like '**/*.pem' or `Read(//**/...)` blanked the code up to the next */.
  for (const opener of ["const globs = ['**/*.pem'];", 'const p = `Read(//**/${name})`;', 'const r = /^logs\\/*$/;',
    'const u = "https://x";', "const s = 'it\\'s /*';"]) {
    const src = `${opener}\nrequire('child_process');\n/* a later comment */\n`;
    const out = stripComments(src);
    assert.ok(out.startsWith(`${opener}\n`), `the line itself stays whole: ${opener}`);
    assert.match(out, /require\('child_process'\)/, opener);
  }
  // renderer-csp.test.js cut a // inside a template (renderer/shark-renderer.js's shader text) to the line end.
  assert.equal(stripComments('const s = `a // b`; f();'), 'const s = `a // b`; f();');
  // A real comment still goes, so a name only in one never counts.
  assert.doesNotMatch(stripComments("/* require('child_process') */\n// require('child_process')\nx();"), /child_process/);
});

test('the JavaScript strip refuses what it cannot read one way, naming the line', () => {
  assert.throws(() => stripComments('a();\nx(); /* never closed'), /block comment is not closed \(line 2\)/);
  assert.throws(() => stripComments("const s = 'open\nx();"), /string is not closed on its line/);
  assert.throws(() => stripComments('if (p) /[/*]/.test(p);\nx();\n/* c */'), /line 1 can be read two ways.*wrap the regex in parentheses/);
});

test('the CSS strip keeps strings whole and blanks comments with their line breaks kept', () => {
  assert.equal(stripCssComments(".a { content: '/*'; }\n/* c\nd */\n.b { position: fixed; }"),
    ".a { content: '/*'; }\n    \n    \n.b { position: fixed; }");
  assert.equal(stripCssComments('.a { content: "*/ /*"; } /* x */'), '.a { content: "*/ /*"; }        ');
  assert.equal(stripCssComments("[data-x='a\\'b /*'] {} /* y */"), "[data-x='a\\'b /*'] {}        ");
  // An escaped line break continues the string; a bare one ends it (CSS's bad string), so a broken
  // string can't swallow the rest of the file.
  assert.equal(stripCssComments("a { content: 'x\\\n/*'; } /* y */"), "a { content: 'x\\\n/*'; }        ");
  assert.equal(stripCssComments("a { content: 'x\n} /* y */ .b {}"), "a { content: 'x\n}         .b {}");
  assert.equal(stripCssComments("a { content: 'x\\\r\n/*'; } /* y */"), "a { content: 'x\\\r\n/*'; }        ", 'a CRLF continuation too');
  assert.throws(() => stripCssComments('.a {}\n/* never closed'), /block comment is not closed \(line 2\)/);
});

test('the HTML strip cuts what the old regex cut, and refuses an unclosed comment', () => {
  // Each pair is an input and what the old /<!--[\s\S]*?-->/g cut left of it.
  for (const [src, want] of [['a<!-- b -->c', 'ac'], ['<!-- x\ny -->\n<style>.a{}</style><!-- z -->', '\n<style>.a{}</style>'],
    ['a<!-- <!-- b -->c-->d', 'ac-->d'], ['<!---->x', 'x'], ['a<!-- -- -->b', 'ab'], ['<!-->x-->y', 'y'], ['no comment', 'no comment']]) {
    assert.equal(stripHtmlComments(src), want, src);
  }
  // `<!<!-- x -->-- y -->` leaves `<!-- y -->` behind, as the regex did: one pass, nothing re-read.
  assert.equal(stripHtmlComments('<!<!-- x -->-- y -->'), '<!-- y -->');
  assert.throws(() => stripHtmlComments('a\n<!-- never closed'), /HTML comment is not closed \(line 2\)/);
  assert.throws(() => stripNamed(stripHtmlComments, '<!-- open', 'page.html'), /^Error: page\.html: stripHtmlComments/);
});

test('stripNamed names the file in a refusal and passes the options on', () => {
  assert.throws(() => stripNamed(stripComments, 'x(); /* open', 'renderer/a.js'), /^Error: renderer\/a\.js: stripComments: a block comment is not closed/);
  assert.throws(() => stripNamed(stripCssComments, '/* open', 'styles.css'), /^Error: styles\.css: stripCssComments/);
  assert.equal(stripNamed(stripComments, 'a(); /* c */', 'a.js', { block: 'space' }), 'a();  ');
});

test('the four strips #1068 replaced: what each read wrong, and what the shared one reads', () => {
  // video-scout-run-id.test.js, gemini-followup.test.js and gemini-video-sdk.test.js cut `//` to the
  // line end, even inside a string, so code after a URL on the same line was never checked.
  const lineCut = (src) => src.split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  const urlThenExit = "const u = 'https://example.invalid'; process.exit(1);\n";
  assert.doesNotMatch(lineCut(urlThenExit), /process\.exit/, 'the old line cut hid the call');
  assert.match(stripComments(urlThenExit), /process\.exit\(1\)/, 'the shared strip keeps the code after the string');
  // dockview-default-path.test.js's own strip ran an unclosed block comment to the end of the file, so
  // every absence check after it passed on nothing; the shared strip refuses and names the line.
  assert.throws(() => stripComments("ok();\n/* never closed\nrequire('dockview');\n"), /block comment is not closed \(line 2\)/);
  // It also read a `/*` inside a regex literal's character class as a comment opener (no regex
  // tracking), blanking everything after it: `/[/*]/` hid the require on its line and below.
  assert.match(stripComments("const re = /[/*]/; require('dockview');\n"), /require\('dockview'\)/);
});

process.stdout.write(`\nstrip-comments.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
