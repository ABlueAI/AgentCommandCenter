'use strict';

// One comment strip for the tests that read source files as text (issue #1011, after #626 and
// #1006). A plain regex such as /\/\*[\s\S]*?\*\//g treats a `/*` inside a string, a template or a
// regex literal (a glob like 'logs/*') as a comment opener and blanks the code after it up to the
// next `*/`, so a check could pass on code it never read. These read the source left to right, so
// strings, templates and regexes stay whole, and refuse, naming the line, when a file can be read
// two ways or something is not closed. Moved here from app/composer/llm-guard/guard-wiring.test.js
// (#1007), with the options app/ipc-gate-coverage.test.js (#1009) used.
//
// stripComments(src, { block, line }) reads JavaScript:
//   block: 'blank' (default) turns a block comment into spaces and keeps its line breaks, so line
//          numbers and line-based checks still line up; 'space' turns it into one space.
//   line:  'drop' (default) removes a `//` comment up to its line break; 'whole-line' keeps a
//          comment after code on its line and empties a line that is only a `//` comment.
// stripCssComments(src) reads CSS: strings stay whole, block comments become spaces with their line
// breaks kept, and an unclosed comment refuses.
// stripHtmlComments(src) removes HTML comments, each from `<!--` to the first `-->` after it, read
// left to right in one pass, and refuses an unclosed one.
// stripNamed(strip, src, file, opts) runs any of them and names the file in a refusal.

// The JavaScript strip. A `/` starts a regex literal only where an operand is
// expected (at the start, after an operator, an opening bracket, a comma, a semicolon or a keyword
// such as `return`); there `/*` and `//` are still comments, since no regex starts with `*` or `/`.
// After a postfix `++` or `--` (`n++ / 2`) a `/` is division, since no regex can be incremented, and
// a keyword-shaped property name (`obj.of / 2`) is a name, not a keyword (Codex's finding on #1007).
// A regex right after `)`, `]` or a name (`if (p) /[/*]/.test(p)`) can't be told from division this
// way, so it is read as division; if a regex starting there would close on the same line with a `/*`
// or `//` inside it, the line reads two ways and the strip refuses, naming the line.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await']);
function stripComments(src, { block = 'blank', line = 'drop' } = {}) {
  if (block !== 'blank' && block !== 'space') throw new Error(`stripComments: block must be 'blank' or 'space', not ${block}`);
  if (line !== 'drop' && line !== 'whole-line') throw new Error(`stripComments: line must be 'drop' or 'whole-line', not ${line}`);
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
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      if (line === 'whole-line') { out += src.slice(i, stop); i = stop; continue; } // kept; whole-line ones go below
      i = stop; gap = true; continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`stripComments: a block comment is not closed (line ${lineAt(i)})`);
      out += block === 'space' ? ' ' : src.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2; gap = true; continue;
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
        throw new Error(`stripComments: line ${lineAt(i)} can be read two ways (a "/" after ")", "]" or a name may start a regex holding a comment opener); wrap the regex in parentheses, as in (/[/*]/).test(p), or escape the "/" inside it (\\/)`);
      }
    }
    if (/\s/.test(c)) { out += c; i++; gap = true; continue; }
    code(c); i++;
  }
  if (quote !== null || templates.length) throw new Error(`stripComments: a string or template literal is not closed by the end of the file (line ${lineAt(src.length)})`);
  return line === 'whole-line' ? out.split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l)).join('\n') : out;
}

function stripCssComments(src) {
  const lineAt = (at) => src.slice(0, at).split('\n').length;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'") {
      // A CSS string ends at its own quote, or at a line break that is not escaped (a bad string).
      let j = i + 1;
      // A backslash escapes the next character; before a CRLF line break it escapes both.
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] !== '\\' ? 1 : (src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2);
      const stop = Math.min(j + 1, src.length);
      out += src.slice(i, src[j] === c ? stop : j); i = src[j] === c ? stop : j; continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`stripCssComments: a block comment is not closed (line ${lineAt(i)})`);
      out += src.slice(i, end + 2).replace(/[^\n]/g, ' '); i = end + 2; continue;
    }
    out += c; i++;
  }
  return out;
}

// HTML comments, read left to right: each `<!--` runs to the first `-->` after it, as the regex
// /<!--[\s\S]*?-->/g cut them, so the text left is the same; an unclosed one refuses instead of
// staying in the text.
function stripHtmlComments(src) {
  const lineAt = (at) => src.slice(0, at).split('\n').length;
  let out = '';
  let i = 0;
  for (;;) {
    const start = src.indexOf('<!--', i);
    if (start < 0) return out + src.slice(i);
    const end = src.indexOf('-->', start + 4);
    if (end < 0) throw new Error(`stripHtmlComments: an HTML comment is not closed (line ${lineAt(start)})`);
    out += src.slice(i, start);
    i = end + 3;
  }
}

// The same, with the file named in a refusal, for a check that strips many files.
function stripNamed(strip, src, file, opts) {
  try { return strip(src, opts); } catch (e) { throw new Error(`${file}: ${e.message}`); }
}

module.exports = { stripComments, stripCssComments, stripHtmlComments, stripNamed };
