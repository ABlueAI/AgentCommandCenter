'use strict';

// S93: every provider adapter the app builds goes through guardAdapter (guard.js), so no later
// wiring (the Composer's launch, S80) can send a brief unmasked or read a receipt unchecked.
// Today no app file builds one yet; this test bites as soon as one does without the guard.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'vendor', 'dist', 'source-material']);
// Where adapters are defined, wrapped or tested, not built for use.
const ALLOWED = new Set([path.join('composer', 'adapters.js'), path.join('composer', 'llm-guard', 'guard.js')]);

function appFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) appFiles(path.join(dir, e.name), out); continue; }
    if (e.isFile() && e.name.endsWith('.js') && !e.name.endsWith('.test.js')) out.push(path.join(dir, e.name));
  }
  return out;
}

// Every build of a provider adapter must be wrapped where it is made, and the factories may only be
// called by name (an alias or a lookup could build one this scan never sees). The dispatch core also
// refuses an unguarded adapter at run time (dispatch-server.js); its tests' escape is test-only.
const BUILD = /\bcreate(?:Claude|Codex)Adapter\s*\(/g;
const WRAPPED_BUILD = /\bguardAdapter\s*\(\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)?create(?:Claude|Codex)Adapter\s*\(/g;
// A plain import names a factory without calling it: `const { createClaudeAdapter } = require(...)`
// or `const createClaudeAdapter = require(...).createClaudeAdapter`. Those don't count as mentions;
// a renaming one (`{ createClaudeAdapter: mk }`, `const mk = require(...).createClaudeAdapter`) does.
const PLAIN_DESTRUCTURE = /\{([^{}]*)\}\s*=\s*require\s*\(/g;
const PLAIN_MEMBER = /\b(?:const|let|var)\s+(create(?:Claude|Codex)Adapter)\s*=\s*require\s*\([^)]*\)\s*\.\s*\1\b/g;
function withoutPlainImports(src) {
  return src
    .replace(PLAIN_MEMBER, '')
    .replace(PLAIN_DESTRUCTURE, (all, names) => all.replace(names, names.replace(/\bcreate(?:Claude|Codex)Adapter\b(?!\s*:)/g, '')));
}
const MENTION = /\bcreate(?:Claude|Codex)Adapter\b/g;
const ESCAPE = /\bunguardedAdaptersForTests\b/;
const READS_ESCAPE = path.join('composer', 'dispatch-server.js'); // where the core reads it
// Comments are dropped so a guardAdapter named only in a comment never counts as a wrap. The source
// is read left to right, so a `/*` or `//` inside a string, a template literal or a regex literal (a
// glob like 'logs/*', or `'Read(/**)'`, from which the old regex strip cut lines 47 to 83 of
// app/authority-level.js) is code, not a comment, and can't hide an adapter call up to the next `*/`
// (#1006, the same flaw as #626). A `/` starts a regex literal only where an operand is
// expected (at the start, after an operator, an opening bracket, a comma, a semicolon or a keyword
// such as `return`); there `/*` and `//` are still comments, since no regex starts with `*` or `/`.
// After a postfix `++` or `--` (`n++ / 2`) a `/` is division, since no regex can be incremented, and
// a keyword-shaped property name (`obj.of / 2`) is a name, not a keyword (Codex's finding on #1007).
// A regex right after `)`, `]` or a name (`if (p) /[/*]/.test(p)`) can't be told from division this
// way, so it is read as division; if a regex starting there would close on the same line with a `/*`
// or `//` inside it, the line reads two ways and the strip refuses, naming the line.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await']);
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = null; // the open string or template delimiter, or null
  let prev = ''; // the last character of code that is not a space
  let word = ''; // the word that ends at prev, if any
  let wordAfterDot = false; // that word follows a `.`, so it is a property name, never a keyword
  let prevPrev = ''; // the code character right before prev, with no space or comment between
  let gap = false; // a space or a comment since prev, so the next name starts a new word
  const lineAt = (at) => src.slice(0, at).split('\n').length;
  const templates = []; // for each open ${ of a template: the brace depth outside it
  let depth = 0; // braces open inside the innermost ${
  const postfix = () => (prev === '+' || prev === '-') && prevPrev === prev;
  const operandExpected = () => prev === '' || (/[(,=:[!&|?{};+\-*%<>~^]/.test(prev) && !postfix())
    || (REGEX_AFTER_WORD.has(word) && !wordAfterDot);
  const code = (text) => {
    out += text;
    const last = text[text.length - 1];
    if (/[\w$]/.test(last)) {
      const continues = !gap && /[\w$]/.test(prev);
      if (!continues) wordAfterDot = prev === '.';
      word = continues ? word + text : (/^[\w$]+$/.test(text) ? text : '');
    } else word = '';
    prevPrev = text.length > 1 ? text[text.length - 2] : (gap ? '' : prev);
    prev = last;
    gap = false;
  };
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (quote) {
      if (c === '\\') {
        const take = next === '\r' && src[i + 2] === '\n' ? 3 : 2; // a line continuation in a CRLF file
        out += src.slice(i, i + take); i += take; continue;
      }
      if (quote !== '`' && c === '\n') throw new Error(`stripComments: a string is not closed on its line (line ${lineAt(i)})`);
      if (quote === '`' && c === '$' && next === '{') {
        // A template's ${...} is code again until its own closing brace.
        out += '${'; i += 2; templates.push(depth); depth = 0; quote = null; prev = '{'; prevPrev = ''; word = '';
        continue;
      }
      out += c; i++;
      if (c === quote) { quote = null; prev = c; prevPrev = ''; word = ''; }
      continue;
    }
    if (c === '{' && templates.length) depth++;
    if (c === '}' && templates.length) {
      if (depth === 0) { depth = templates.pop(); quote = '`'; out += c; i++; continue; }
      depth--;
    }
    if (c === '\\') { code(c + (next || '')); i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; gap = true; continue; }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`stripComments: a block comment is not closed (line ${lineAt(i)})`);
      i = end + 2; out += ' '; gap = true; continue;
    }
    if (c === '/' && operandExpected()) {
      // A regex literal: copy it whole, up to its closing `/` outside a class, on the same line.
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      if (src[j] !== '/') throw new Error(`stripComments: a regex literal is not closed on its line (line ${lineAt(i)})`);
      code(src.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (c === '/') {
      // Read as division. If a regex starting here would close on this line with a comment opener
      // inside, the two readings differ on what is a comment: refuse rather than guess.
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      const body = src[j] === '/' ? src.slice(i + 1, j) : '';
      if (body.includes('/*') || body.includes('//')) {
        throw new Error(`stripComments: line ${lineAt(i)} can be read two ways (a "/" after ")", "]" or a name may start a regex holding a comment opener); escape the "/" inside the regex (\\/)`);
      }
    }
    if (/\s/.test(c)) { out += c; i++; gap = true; continue; }
    code(c); i++;
  }
  if (quote !== null || templates.length) throw new Error(`stripComments: a string or template literal is not closed by the end of the file (line ${lineAt(src.length)})`);
  return out;
}
const count = (re, src) => (src.match(re) || []).length;

function unguardedBuilders(files, read) {
  const bad = [];
  for (const f of files) {
    const rel = path.relative(APP, f);
    if (ALLOWED.has(rel) || rel.includes(`${path.sep}fixtures${path.sep}`)) continue;
    const src = stripComments(read(f));
    const builds = count(BUILD, src);
    if (builds !== count(WRAPPED_BUILD, src)) bad.push(`${rel}: builds a provider adapter without guardAdapter around it`);
    if (count(MENTION, withoutPlainImports(src)) !== builds) bad.push(`${rel}: names an adapter factory without calling it inside guardAdapter (an alias or a lookup)`);
    if (ESCAPE.test(src) && rel !== READS_ESCAPE) bad.push(`${rel}: uses unguardedAdaptersForTests, which only tests may`);
  }
  return bad;
}

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.error(`FAIL ${name}`); console.error(e); }
}

const files = appFiles(APP);
test('the scan reads main.js', () => {
  assert.ok(files.some((f) => f.endsWith(`${path.sep}main.js`)), 'the scan reads main.js');
});
test('no app file builds a provider adapter without guardAdapter', () => {
  assert.deepEqual(unguardedBuilders(files, (f) => fs.readFileSync(f, 'utf8')), [],
    'a file builds a provider adapter without wrapping it in guardAdapter (composer/llm-guard/guard.js)');
});
test('the check catches a builder without the guard and passes one with it', () => {
  const main = path.join(APP, 'main.js');
  const check = (src) => unguardedBuilders([main], () => src);
  assert.deepEqual(check('const a = guardAdapter(createCodexAdapter(deps), guard, notify);'), []);
  assert.deepEqual(check('const a = createClaudeAdapter(deps);'), ['main.js: builds a provider adapter without guardAdapter around it']);
  assert.equal(check('const a = guardAdapter(createClaudeAdapter(x), g, n);\nconst b = createCodexAdapter(y);').length, 1, 'one wrapped and one bare in a file is caught');
  assert.equal(check('// guardAdapter(\nconst a = createClaudeAdapter(x);').length, 1, 'a guardAdapter in a comment does not count');
  assert.deepEqual(check('const { createClaudeAdapter: mk } = require(\'./composer/adapters\');\nconst a = mk(deps);'),
    ['main.js: names an adapter factory without calling it inside guardAdapter (an alias or a lookup)']);
  assert.deepEqual(check('createDispatchCore({ unguardedAdaptersForTests: true })'), ['main.js: uses unguardedAdaptersForTests, which only tests may']);
  // The ways S80 may really wire it all pass.
  assert.deepEqual(check("const { createClaudeAdapter, createCodexAdapter } = require('./composer/adapters');\nconst a = guardAdapter(createClaudeAdapter(d), g, n);\nconst b = guardAdapter(createCodexAdapter(d), g, n);"), []);
  assert.deepEqual(check("const createClaudeAdapter = require('./composer/adapters').createClaudeAdapter;\nconst a = guardAdapter(createClaudeAdapter(d), g, n);"), []);
  assert.deepEqual(check("const adapters = require('./composer/adapters');\nconst a = guardAdapter(adapters.createClaudeAdapter(d), g, n);"), []);
  // A bare build through the module object, or a renaming import, is still caught.
  assert.equal(check("const adapters = require('./composer/adapters');\nconst a = adapters.createClaudeAdapter(d);").length, 1);
  assert.equal(check("const mk = require('./composer/adapters').createClaudeAdapter;\nconst a = guardAdapter(mk(d), g, n);").length, 1);
});
test('a /* or // inside a string or template does not hide an adapter call (#1006)', () => {
  const main = path.join(APP, 'main.js');
  const check = (src) => unguardedBuilders([main], () => src);
  const bare = ['main.js: builds a provider adapter without guardAdapter around it'];
  // The old regex strip removed everything from the glob's /* to the later comment's */.
  assert.deepEqual(check("const glob = 'logs/*';\nconst a = createClaudeAdapter(x);\n/* a later comment */"), bare);
  assert.deepEqual(check('const glob = "logs/*";\nconst a = createCodexAdapter(x);\n/* later */'), bare);
  assert.deepEqual(check('const glob = `logs/*`;\nconst a = createClaudeAdapter(x);\n/* later */'), bare);
  assert.deepEqual(check("const u = 'https://x';\nconst a = createClaudeAdapter(x);"), bare, 'a // inside a string is not a comment');
  assert.deepEqual(check("const r = /^https?:\\/\\//;\nconst a = createClaudeAdapter(x);\n/* later */"), bare, 'an escaped slash in a regex opens no comment');
  assert.deepEqual(check("const s = 'it\\'s /*';\nconst a = createClaudeAdapter(x);\n/* later */"), bare, 'an escaped quote keeps the string open');
  // Real comments are still dropped: a wrap named only in one does not count, a call only in one is not a build.
  assert.deepEqual(check('/* guardAdapter( */ const a = createClaudeAdapter(x);'), bare);
  assert.deepEqual(check("const glob = 'logs/*';\n// createClaudeAdapter(x)\n/* createCodexAdapter(y) */\nconst a = guardAdapter(createClaudeAdapter(d), g, n);"), []);
  assert.throws(() => check('const a = 1; /* never closed\nconst b = createClaudeAdapter(x);'), /not closed/, 'an unclosed block comment refuses');
  // A /* inside a regex literal's class, as app/authority-level.js has, is code too.
  assert.deepEqual(check("const ok = ['x'].every((r) => /^[A-Za-z0-9/*._-]+$/.test(r));\nconst a = createClaudeAdapter(x);\n/* later */"), bare);
  assert.deepEqual(check("function f(s) { return /[/*]/.test(s); }\nconst a = createCodexAdapter(x);\n/* later */"), bare, 'a regex after return');
  assert.deepEqual(check("function f(s) { if (!s) {} else return /[/*]/.test(s); }\nconst a = createCodexAdapter(x);\n/* later */"), bare, 'two words apart are two words');
  assert.deepEqual(check("const n = total /*c*/ / 2; /* d */ const a = createClaudeAdapter(x);"), bare, 'a comment between a name and a division');
  assert.deepEqual(check('const half = total / 2; /* c */ const a = createClaudeAdapter(x);'), bare, 'division, then a real comment');
  assert.deepEqual(check('const half = (n) / 2 /* guardAdapter( */;\nconst a = createClaudeAdapter(x);'), bare, 'a comment after a division');
  // Division after a postfix ++ or -- and after a keyword-shaped property name (Codex's finding on #1007).
  assert.deepEqual(check('let n = 4; const half = n++ / 2; /* c */ const a = createClaudeAdapter(x);'), bare, 'n++ / 2 is division');
  assert.deepEqual(check('let n = 4; const half = n-- / 2; /* c */ const a = createClaudeAdapter(x);'), bare, 'n-- / 2 is division');
  assert.deepEqual(check('const half = obj.of / 2; /* c */ const a = createClaudeAdapter(x);'), bare, 'obj.of / 2 is division');
  assert.deepEqual(check('const half = obj?.return / 2 / 3; /* c */ const a = createClaudeAdapter(x);'), bare, 'obj?.return / 2 is division');
  assert.deepEqual(check('const half = obj . in / 2; /* c */ const a = createClaudeAdapter(x);'), bare, 'a spaced property name too');
  // A keyword that is not a property still starts a regex, and a lone + still expects an operand.
  assert.deepEqual(check("for (const s of /[/*]/.exec(t)) {}\nconst a = createCodexAdapter(x);\n/* later */"), bare, 'a regex after of');
  assert.deepEqual(check("const k = 1 + /[/*]/.source.length;\nconst a = createCodexAdapter(x);\n/* later */"), bare, 'a regex after a binary +');
});
// The files whose comments name an adapter factory, and how many names those comments hold. Any
// other difference between a file and its stripped text means the strip cut code.
const NAMES_IN_COMMENTS = new Map([[path.join('composer', 'adapters.js'), 2]]);
test('every app file reads with the stripper, and only its comments lose adapter names', () => {
  for (const f of files) {
    const rel = path.relative(APP, f);
    const src = fs.readFileSync(f, 'utf8');
    let stripped;
    assert.doesNotThrow(() => { stripped = stripComments(src); }, `${rel} reads`);
    assert.equal(count(MENTION, src) - count(MENTION, stripped), NAMES_IN_COMMENTS.get(rel) || 0,
      `${rel}: the strip removed adapter names outside the comments listed in NAMES_IN_COMMENTS`);
  }
  // The old strip cut app/authority-level.js from the /* in 'Read(/**)' to the next */; this keeps it.
  const authority = stripComments(fs.readFileSync(path.join(APP, 'authority-level.js'), 'utf8'));
  assert.match(authority, /const READ_AND_EDIT_TOOLS = /);
  // Nested templates, as app/renderer/knows-panel.js has, keep the code after them.
  const nested = 'const t = `${a ? `${b}/` : \'\'}${c ? `: ${d}` : \'\'}`;\nconst x = createClaudeAdapter(y);\n/* later */';
  assert.equal(count(BUILD, stripComments(nested)), 1);
  // Braces inside ${...} don't close the template early, so the /* after them stays in the template.
  // (Closing at the inner } would read the inner template's /* as a comment opener.)
  assert.equal(count(BUILD, stripComments('const t = `${g({ a: 1 }, `/*`)}`;\nconst x = createClaudeAdapter(y);\n/* later */')), 1);
  // Each unclosed piece refuses, naming the line.
  assert.throws(() => stripComments('const t = `${a}'), /template literal is not closed by the end of the file \(line 1\)/);
  assert.throws(() => stripComments("const s = 'open\nx"), /string is not closed on its line \(line 1\)/);
  assert.throws(() => stripComments('const a = 1;\nconst r = /abc\nx'), /regex literal is not closed on its line \(line 2\)/);
  assert.throws(() => stripComments('if (p) /[/*]/.test(p);\nconst x = createClaudeAdapter(y);\n/* later */'), /line 1 can be read two ways/);
  // A string's line continuation reads with CRLF line endings too.
  assert.equal(count(BUILD, stripComments("const s = 'a\\\r\nb /*';\r\nconst x = createClaudeAdapter(y);\r\n/* later */")), 1);
});

process.stdout.write(`\nguard-wiring.test.js: ${passed} passed, ${failed} failed\n`);
if (failed) process.exitCode = 1;
