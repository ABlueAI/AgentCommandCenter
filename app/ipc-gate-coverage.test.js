'use strict';
// Every IPC handler the main process registers checks its sender first (#281, item L1).
//
// The trusted-sender gate (trusted-ipc-sender.js) only protects a channel whose handler calls it
// before doing anything else. Each module's own tests prove its gate on its own channels; nothing
// proved that EVERY channel has one, so a new `ipcMain.handle` that skipped the gate would pass
// every suite. This test reads the source of every file that registers IPC handlers and, for each
// registration, follows its first statement to a gate check on the handler's event:
//
//   - `handleTrustedIpc('name', fn)` in main.js: the helper itself runs `ipcSenderRefusal` and
//     throws before calling `fn` (checked once below).
//   - an inline handler whose first statement assesses the event with a gate main.js builds from
//     `createTrustedSenderGate`, or with `ipcSenderRefusal('<its own channel>', e)`, and whose next
//     statement refuses on a failed result;
//   - a handler that hands the event to a module object (`claudeScout.run(e, req)`): the object must
//     be built in main.js with a real gate, and the module function it calls must itself start with
//     a gate check on that event (followed through local helpers such as pane-status's `guard`).
//
// It is a static check by design: main.js can't run outside Electron. Its planted-break cases at the
// end show it fails on an ungated handler, a gate on the wrong event or channel, a check that comes
// after a side effect or runs the wrong way round, a module given no real gate by main.js, a
// registration written in a form it can't read, a channel registered twice, and a file that starts
// registering IPC without being listed here, or that hides a handler behind a `/*` inside a string,
// template or regex literal. Sources are read with CRLF normalised to LF, as Windows
// checks them out with CRLF. Out of scope: a registration through an alias (`const ipc = ipcMain`),
// which no file uses; write `ipcMain.` or `.ipc.` directly so the count above sees it.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, test: runTest } = require('node:test');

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
after(() => process.stdout.write(`ipc-gate-coverage: ${passed} passed, ${failed} failed\n`));

const APP = __dirname;
// Windows checks the sources out with CRLF line endings (.gitattributes `text=auto`), and the
// patterns below expect `\n`, so every read is normalised first.
const read = (rel) => fs.readFileSync(path.join(APP, rel), 'utf8').replace(/\r\n/g, '\n');

// The production files that may register IPC handlers. A new one must be added here, so its
// handlers are checked too (the "unlisted file" check below fails until it is).
const REGISTERING_FILES = ['main.js', 'admission-ipc.js', 'pane-status/pane-status-ipc.js'];
// Test harnesses stand in for main.js in renderer integration tests; they never load in Mako.
const HARNESS = /-app-harness\.js$/;
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', '.git', '.worktrees', 'source-material', 'e2e']);

const REGISTRATION = /\bipcMain\.(handle|on|once|handleOnce)\(\s*(?:'([^']+)'|([A-Za-z_$][\w$.]*))\s*,\s*(async\s+)?\(([^)]*)\)\s*=>\s*/g;
// Every way a file can register an IPC handler, in any form. Each one found must also be read by
// REGISTRATION, so a form the parser doesn't know (`ipcMain.handle('x', fn)`, `e => ...`) fails
// visibly instead of going unchecked.
const ANY_REGISTRATION = /\b(?:ipcMain|\.ipc)\.(?:handle|on|once|handleOnce|addListener|prependListener|prependOnceListener)\(/g;
const TRUSTED_HELPER = /^handleTrustedIpc\('([^']+)',/gm;

// Drop comments so a channel named in a comment ("main's `ipcMain.on('pty-write')`") is not a
// registration, and a gate named only in a comment never counts. Block comments become spaces (their
// line breaks kept), a `//` comment is cut to the end of its line, and a line left blank becomes ''.
// The source is scanned left to right, so a `/*` or `//` inside a string, a template literal or a
// regex literal (a glob like 'logs/*') is code, not a comment (#626). A `/` starts a regex literal
// only where an operand is expected (after an operator, an opening bracket, a comma or a keyword
// such as `return`), and only if it closes on the same line; otherwise it is division. An unclosed
// string or regex ends at its line break. A `/` after `)`, `]` or a name (such as
// `if (p) /[//]/.test(p)`) can't be told apart from division this way, so it is read as division.
// If a regex starting there would close on the same line, the line reads two ways, and the strip
// refuses, naming the line, wherever the two readings could differ on what is a comment: a `//` or
// `/*` inside that regex; a quote inside it whose string runs past where the regex would close (the
// two readings then disagree on which text is a string) when the rest of the line holds `//`, `/*`
// or a backtick, inside a string or not; or a backtick inside it (a template could run on for
// lines). Write each `/`, quote or backtick inside such a regex escaped (`\/`). Two
// more guards: a source that ends inside a block comment or a template refuses, naming the line,
// and audit() and registeringFiles() report any line that starts with an IPC registration and is
// gone after the strip (blankedRegistrations below).
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'case', 'do', 'else', 'yield', 'await']);
function stripComments(src) {
  let out = '';
  let i = 0;
  // Each entry is a `${` of a template literal whose expression is open: the brace depth inside it.
  const templates = [];
  let depth = 0;
  // The last character of code that is not a space, and the word that ends there (for `return /x/`).
  let prev = '';
  let prevWord = '';
  let gap = false; // a space or comment since prev
  const n = src.length;
  const isWordChar = (c) => /[\w$]/.test(c);
  const lineAt = (at) => src.slice(0, at).split('\n').length;
  // Copy a string or template body from i (just after its opening quote); returns where it stopped.
  function quoted(quote) {
    while (i < n) {
      const c = src[i];
      if (c === '\\') { out += src.slice(i, i + 2); i += 2; continue; }
      if (quote !== '`' && c === '\n') return; // an unclosed string ends at its line break
      out += c;
      i++;
      if (c === quote) return;
      if (quote === '`' && c === '$' && src[i] === '{') {
        out += '{';
        i++;
        templates.push(depth);
        depth = 0;
        return 'expr';
      }
    }
    // Valid JavaScript never ends inside a template literal (a string ends at its line break above).
    if (quote === '`') throw new Error(`stripComments: template literal not closed at the end (line ${lineAt(n)})`);
  }
  // Where a regex literal starting at the `/` at `from` would close on its line: the index of its
  // closing `/`, or -1.
  function regexClose(from) {
    let j = from + 1;
    let inClass = false;
    while (j < n && src[j] !== '\n') {
      const r = src[j];
      if (r === '\\') {
        if (src[j + 1] === '\n') return -1;
        j += 2;
        continue;
      }
      if (r === '[') inClass = true;
      else if (r === ']') inClass = false;
      else if (r === '/' && !inClass) return j;
      j++;
    }
    return -1;
  }
  // Set at a `/` read as division: where it would close if it started a regex literal instead.
  let divisionClose = -1;
  const ambiguous = (at) => new Error(`stripComments: line ${lineAt(at)} can be read two ways: a "/" after ")", ` +
    '"]" or a name may start a regex literal, and the comment opener or quote after it is only real if it ' +
    'does not; escape each "/", quote or backtick inside the regex (\\/), or, if the line has no regex, ' +
    'move the comment to its own line');
  // A comment opener (or a backtick) before divisionClose is real in one reading only, so refuse.
  function refuseIfAmbiguous() {
    if (i < divisionClose) throw ambiguous(i);
  }
  // At a template's closing brace: go back into its text.
  function resumeTemplate() {
    depth = templates.pop();
    prev = quoted('`') === 'expr' ? '{' : '`';
    prevWord = '';
  }
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    // Outside a literal a backslash only starts an identifier escape; copying it with the next
    // character keeps an escaped slash in a regex read as division (`if (p) /a\/*/`) from opening a
    // comment.
    if (c === '\\') {
      out += src.slice(i, i + 2);
      i += 2;
      prev = src[i - 1] || '';
      prevWord = '';
      gap = false;
      continue;
    }
    if (c === '/' && next === '*') {
      refuseIfAmbiguous();
      const end = src.indexOf('*/', i + 2);
      // Valid JavaScript never ends inside a block comment, so reaching the end means a literal was
      // misread: refuse visibly instead of blanking the rest of the file.
      if (end === -1) throw new Error(`stripComments: unclosed /* at line ${lineAt(i)}`);
      const stop = end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      gap = true;
      continue;
    }
    if (c === '/' && next === '/') {
      refuseIfAmbiguous();
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      if (c === '`') refuseIfAmbiguous();
      const start = i;
      out += c;
      i++;
      if (quoted(c) === 'expr') { prev = '{'; prevWord = ''; continue; }
      // A string that opened inside a possible regex and runs past its close leaves the two readings
      // out of step on which text is a string for the rest of the line, so a comment opener or a
      // backtick anywhere there, in a string or not, could hide code in one of them.
      if (start < divisionClose && i > divisionClose) {
        const eol = src.indexOf('\n', start);
        if (/\/\/|\/\*|`/.test(src.slice(start, eol === -1 ? n : eol))) throw ambiguous(start);
      }
      prev = c;
      prevWord = '';
      continue;
    }
    if (c === '/') {
      // A regex literal: up to its closing `/` outside a character class, on this line.
      const close = regexClose(i);
      if (close !== -1 && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || REGEX_AFTER_WORD.has(prevWord))) {
        let j = close + 1;
        while (j < n && /[a-z]/i.test(src[j])) j++;
        out += src.slice(i, j);
        i = j;
        prev = '/';
        prevWord = '';
        continue;
      }
      // Division, or a regex after `)`, `]` or a name that this scan can't tell from it: a comment
      // opener before `close` would be inside that regex, so refuseIfAmbiguous() stops there (#626).
      // The furthest close counts: a `/` inside the span (in its character class) starts a shorter one.
      if (close !== -1) divisionClose = Math.max(divisionClose, close);
    }
    if (c === '{') depth++;
    if (c === '}') {
      if (templates.length && depth === 0) {
        out += c;
        i++;
        resumeTemplate();
        continue;
      }
      depth--;
    }
    out += c;
    i++;
    if (/\s/.test(c)) {
      gap = true;
    } else {
      prevWord = isWordChar(c) ? (isWordChar(prev) && !gap ? prevWord + c : c) : '';
      prev = c;
      gap = false;
    }
  }
  // Nor inside a template's `${` expression.
  if (templates.length) throw new Error(`stripComments: template expression not closed at the end (line ${lineAt(n)})`);
  return out.split('\n').map((line) => (line.trim() === '' ? '' : line)).join('\n');
}

// A line that starts with an IPC registration in the raw source (not inside a `//` comment) and is
// gone after the strip: a misread literal blanked it. Returns those lines' numbers, so the check can
// refuse visibly instead of auditing a file with a handler missing (#626).
const REGISTRATION_LINE = /^\s*(?:ipcMain|[A-Za-z_$][\w$]*\.ipc)\.(?:handle|on|once|handleOnce|addListener|prependListener|prependOnceListener)\(/;
function blankedRegistrations(raw, stripped) {
  const rawLines = raw.split('\n');
  const outLines = stripped.split('\n');
  const lost = [];
  rawLines.forEach((line, k) => {
    // The registration call itself must survive; a trailing or inline comment after it may go.
    const call = REGISTRATION_LINE.exec(line);
    if (call && !(outLines[k] || '').includes(call[0].trim())) lost.push(k + 1);
  });
  return lost;
}
// stripComments with the file named in its refusal.
function stripFile(file, raw) {
  try { return stripComments(raw); } catch (e) { throw new Error(`${file}: ${e.message}`); }
}

// Escape a name for use inside a RegExp (every special character, backslash included).
const reEscape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function params(list) {
  return list.split(',').map((p) => p.trim().replace(/^\.\.\./, '').replace(/\s*=.*$/, '')).filter(Boolean);
}

// The first two statements of a block body, one per line as this codebase writes them: blank lines
// and comments are skipped, and so is a leading `const refuse = (...) => ...;` one-liner (it only
// builds the refusal shape and runs nothing).
function firstStatements(bodyAfterBrace) {
  const lines = bodyAfterBrace.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
  const out = [];
  let open = null; // a statement whose `{` block is still open, joined line by line
  let depth = 0;
  for (const line of lines) {
    if (open === null && !out.length && /^const refuse = \([^)]*\) => [^{].*;$/.test(line)) continue;
    open = open === null ? line : `${open} ${line}`;
    depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
    if (depth > 0) continue;
    out.push(open);
    open = null;
    depth = 0;
    if (out.length === 2) break;
  }
  return out;
}

// The first call in `text` that passes `ev` as one of its arguments: { callee, args }.
function firstCallWith(text, ev) {
  const call = /([A-Za-z_$][\w$.]*)\(([^()]*)\)/g;
  let m;
  // Only the statement's first call counts: a call before the gate (`doBad(p) && gate.assess(e)`)
  // would run before any sender check. Keywords such as `if (` are not calls.
  while ((m = call.exec(text))) {
    if (/^(if|return|await|typeof|new)$/.test(m[1])) { call.lastIndex = m.index + m[1].length + 1; continue; }
    const args = m[2].split(',').map((a) => a.trim());
    return args.includes(ev) ? { callee: m[1], args } : null;
  }
  return null;
}

// A failed result must stop the handler at once: `const g = <gate>(e)` then `if (!g.ok ...) return`.
// A helper may instead return its refusal (`return r.ok ? null : refuse(...)`), when `helper` is set;
// its caller's own refusal is then checked one level up.
function refusesOnFailure(stmt1, stmt2, helper = false) {
  const assigned = /^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/.exec(stmt1);
  // `if (<gate>(e)) return ...`: the return or throw must be inside that same `if`.
  // `ipcSenderRefusal` returns a refusal, so it is tested as is; a gate or predicate returns ok, so it
  // is tested negated. Either other polarity lets a refused sender through.
  if (!assigned) {
    const cond = /^if \((!?)([A-Za-z_$][\w$.]*)\(/.exec(stmt1);
    if (!cond || (cond[1] === '!') === /Refusal$/.test(cond[2])) return false;
    // A gate returns an object, so `!gate.assess(e)` is never true: its `.ok` must be read.
    if (/(^|\.)assess(Sender)?$/.test(cond[2]) && !/^if \(![\w$.]+\([^()]*\)\.ok\b/.test(stmt1)) return false;
    return /\b(return|throw)\b/.test(stmt1);
  }
  const name = reEscape(assigned[1]);
  if (helper && new RegExp(`^return ${name}\\.ok \\? null : `).test(stmt2 || '')) return true;
  // A helper that returns its refusal or null (quick-links' `assess`): `if (denied) return denied;`.
  if (new RegExp(`^if \\(${name}\\) return ${name};$`).test(stmt2 || '')) return true;
  // Otherwise only the refusing direction counts: `if (!g.ok`, `if (!g ||`, never `if (g.ok) return`.
  return new RegExp(`^if \\(!${name}(\\.ok\\b| \\|\\| (!${name}\\.ok\\b|${name}\\.ok !== true))`).test(stmt2 || '')
    && /\b(return|throw)\b/.test(stmt2);
}

function functionIn(src, name) {
  const re = new RegExp(`(?:async\\s+)?function\\s+${reEscape(name)}\\s*\\(([^)]*)\\)\\s*\\{`);
  const m = re.exec(src);
  if (!m) return null;
  return { params: params(m[1]), body: src.slice(m.index + m[0].length) };
}

// Gate names a module may assess its event with. Each module's own source of that gate is checked
// in `moduleGateSource` (built from createTrustedSenderGate, or a gate main.js passes in).
const MODULE_GATE_CALL = /^(gate\.assess|trustedSenderGate\.assess|assessSender|d\.assessSender)$/;

function moduleGateSource(src) {
  // A fallback gate that lets every sender through (`: () => ({ ok: true })`) is no gate.
  if (/\bassessSender\b[^;\n]*=>\s*\(\{\s*ok:\s*true\b/.test(src)) return false;
  return /createTrustedSenderGate\(\{\s*entryUrl\b[^}]*\bgetTrustedWindow\b/.test(src)
    || /\bd\.trustedSenderGate\b/.test(src)
    || /\bd\.assessSender\b/.test(src)
    || /\b(deps\s*&&\s*deps\.assessSender)\b/.test(src)
    || /^\s*trustedSenderGate,/m.test(src);
}

// Does a module function, entered with its event at parameter `evIndex`, check that event first?
function moduleFunctionGated(src, name, evIndex, depth = 0) {
  const fn = functionIn(src, name);
  if (!fn) return `function ${name} not found`;
  const ev = fn.params[evIndex];
  if (!ev) return `${name} has no parameter at position ${evIndex} for the event`;
  const [s1, s2] = firstStatements(fn.body);
  const call = s1 && firstCallWith(s1, ev);
  if (!call) return `${name}'s first statement does not use its event (${s1 || 'empty'})`;
  if (MODULE_GATE_CALL.test(call.callee)) {
    // A predicate helper (`return gate.assess(event).ok && ...`): its caller must refuse on false.
    if (depth > 0 && new RegExp(`^return ${reEscape(call.callee)}\\(${reEscape(ev)}\\)\\.ok\\b`).test(s1)) return null;
    return refusesOnFailure(s1, s2, depth > 0) ? null : `${name} assesses its event but does not refuse at once`;
  }
  if (depth < 2 && /^[A-Za-z_$][\w$]*$/.test(call.callee)) {
    const why = moduleFunctionGated(src, call.callee, call.args.indexOf(ev), depth + 1);
    if (why) return `${name} -> ${why}`;
    return refusesOnFailure(s1, s2) ? null : `${name} calls ${call.callee} but does not refuse at once`;
  }
  return `${name}'s first call with its event is ${call.callee}, not a sender gate`;
}

// The modules that register their own channels, and the main.js call that sets each one up.
const MODULE_REGISTRARS = { 'admission-ipc.js': 'createAdmissionIpc', 'pane-status/pane-status-ipc.js': 'registerPaneStatusIpc' };

// Does a module's set-up call in main.js pass it a gate main.js built from createTrustedSenderGate?
function argsGated(args, gates) {
  const gateArg = /assessSender: \(e\) => ([A-Za-z_$][\w$]*)\.assess\(e\)/.exec(args);
  return Boolean((gateArg && gates.has(gateArg[1]))
    || /trustedSenderGate: createTrustedSenderGate\(\{ entryUrl: ENTRY_URL, getTrustedWindow: \(\) => win \}\)/.test(args)
    || (/\bentryUrl: ENTRY_URL\b/.test(args) && /\bgetTrustedWindow: \(\) => win\b/.test(args)));
}

// main.js context: what each object a handler calls is, and whether it was built with a real gate.
function mainContext(main) {
  const gates = new Set();
  for (const m of main.matchAll(/const ([A-Za-z_$][\w$]*) = createTrustedSenderGate\(\{ entryUrl: ENTRY_URL, getTrustedWindow: \(\) => win \}\);/g)) {
    gates.add(m[1]);
  }
  const requires = new Map();
  for (const m of main.matchAll(/const \{ ([^}]+) \} = require\('\.\/([^']+)'\);/g)) {
    for (const name of m[1].split(',').map((s) => s.trim().split(':')[0].trim())) requires.set(name, m[2]);
  }
  const objects = new Map();
  for (const m of main.matchAll(/(?:const|let)?\s*([A-Za-z_$][\w$]*) = (create[A-Za-z]+)\(\{([\s\S]*?)\n\s*\}\);/g)) {
    const file = requires.get(m[2]);
    if (!file) continue;
    const gated = argsGated(m[3], gates);
    objects.set(m[1], { file: file.endsWith('.js') ? file : `${file}.js`, gated });
  }
  return { gates, objects };
}

// Check one handler registered in main.js. Returns null when gated, or why not.
function mainHandlerGated(main, ctx, reg, readModule) {
  const ev = reg.params[0];
  if (!ev) return 'the handler takes no event, so it cannot check its sender';
  let s1;
  let s2;
  if (reg.blockBody) [s1, s2] = firstStatements(reg.rest);
  else s1 = reg.rest.split('\n')[0].trim();
  const call = s1 && firstCallWith(s1, ev);
  if (!call) return `its first statement does not use the event (${s1 || 'empty'})`;
  const dot = call.callee.lastIndexOf('.');
  const obj = dot > 0 ? call.callee.slice(0, dot) : null;
  const method = dot > 0 ? call.callee.slice(dot + 1) : call.callee;
  if (!reg.blockBody || /^[A-Za-z_$][\w$]*\s*\.\s*returnValue\s*=/.test(s1) && obj && ctx.objects.has(obj)) {
    // Expression body (or `e.returnValue = obj.method(e, ...)`): a hand-off to a module object.
    if (!obj || !ctx.objects.has(obj)) return `it hands the event to ${call.callee}, which is not a module built in main.js`;
    const target = ctx.objects.get(obj);
    if (!target.gated) return `${obj} is built in main.js without a trusted-sender gate`;
    const src = stripComments(readModule(target.file));
    if (!moduleGateSource(src)) return `${target.file} has no trusted-sender gate of its own`;
    const why = moduleFunctionGated(src, method, call.args.indexOf(ev));
    return why ? `${target.file}: ${why}` : null;
  }
  if (call.callee === 'ipcSenderRefusal') {
    if (call.args[0] !== `'${reg.channel}'`) return `ipcSenderRefusal names ${call.args[0]}, not '${reg.channel}'`;
    return refusesOnFailure(s1, s2) ? null : 'it checks the sender but does not refuse at once';
  }
  if (obj && method === 'assess' && call.args[0] === ev) {
    if (ctx.gates.has(obj)) return refusesOnFailure(s1, s2) ? null : 'it checks the sender but does not refuse at once';
    const target = ctx.objects.get(obj);
    if (target && target.gated) {
      const why = moduleFunctionGated(stripComments(readModule(target.file)), 'assess', 0);
      if (why) return `${target.file}: ${why}`;
      return refusesOnFailure(s1, s2) ? null : 'it checks the sender but does not refuse at once';
    }
    return `${obj} is not a trusted-sender gate built in main.js`;
  }
  return `its first call with the event is ${call.callee}, not a sender gate`;
}

function registrations(src) {
  const out = [];
  for (const m of src.matchAll(REGISTRATION)) {
    const after = src.slice(m.index + m[0].length);
    const blockBody = after.startsWith('{');
    out.push({
      kind: m[1], channel: m[2] || m[3], literal: Boolean(m[2]), params: params(m[5]),
      blockBody, rest: blockBody ? after.slice(1) : after, index: m.index,
    });
  }
  return out;
}

// The whole check over a set of sources: { problems, channels }.
function audit(sources) {
  const problems = [];
  const channels = [];
  const main = stripFile('main.js', sources['main.js']);
  const ctx = mainContext(main);
  const readModule = (file) => {
    if (!(file in sources)) sources[file] = read(file);
    return sources[file];
  };

  // The helper behind handleTrustedIpc: refuse (throw) on the sender before the handler runs.
  const helper = /function handleTrustedIpc\(channel, handler\) \{\n\s*ipcMain\.handle\(channel, \(event, \.\.\.args\) => \{\n\s*const refusal = ipcSenderRefusal\(channel, event\);\n\s*if \(refusal\) throw new Error\(refusal\);\n\s*return handler\(\.\.\.args\);/.exec(main);
  if (!helper) problems.push('main.js: handleTrustedIpc no longer refuses the sender before calling its handler');
  const senderRefusal = /function ipcSenderRefusal\(channel, event\) \{\n\s*const sender = ([A-Za-z_$][\w$]*)\.assess\(event\);\n\s*return sender\.ok \? null : /.exec(main);
  if (!senderRefusal || !ctx.gates.has(senderRefusal[1])) {
    problems.push('main.js: ipcSenderRefusal no longer assesses the event with a trusted-sender gate');
  }
  for (const m of main.matchAll(TRUSTED_HELPER)) channels.push(`main.js ${m[1]}`);

  // A module that registers its own channels must get a gate main.js built itself.
  for (const [file, call] of Object.entries(MODULE_REGISTRARS)) {
    const m = new RegExp(`\\b${call}\\(\\{([\\s\\S]*?)\\n\\s*\\}\\);`).exec(main);
    if (!m || !argsGated(m[1], ctx.gates)) problems.push(`main.js: ${call} (${file}) is not given a trusted-sender gate main.js built`);
  }

  for (const file of Object.keys(sources).filter((f) => REGISTERING_FILES.includes(f))) {
    const src = file === 'main.js' ? main : stripFile(file, sources[file]);
    for (const line of blankedRegistrations(sources[file], src)) {
      problems.push(`${file}:${line}: an IPC registration on this line was blanked by the comment strip (a misread literal, or a registration written inside a block comment: reword the comment)`);
    }
    const parsed = registrations(src).length;
    const all = (src.match(ANY_REGISTRATION) || []).length;
    if (all !== parsed) {
      problems.push(`${file}: ${all - parsed} IPC registration(s) in a form this check can't read; write each as ` +
        "ipcMain.handle('name', (e, ...) => ...)");
    }
    for (const reg of registrations(src)) {
      if (file === 'main.js' && helper && reg.index === helper.index + helper[0].indexOf('ipcMain.handle')) continue;
      if (!reg.literal && file === 'main.js') {
        problems.push(`main.js: a handler is registered under a computed channel (${reg.channel}); name it`);
        continue;
      }
      channels.push(`${file} ${reg.channel}`);
      let why;
      if (file === 'main.js') {
        why = mainHandlerGated(main, ctx, reg, readModule);
      } else {
        // In a module: inline body or a hand-off to a local function, checked the same way.
        const ev = reg.params[0];
        const [s1, s2] = reg.blockBody ? firstStatements(reg.rest) : [reg.rest.split('\n')[0].trim()];
        const call = ev && s1 && firstCallWith(s1, ev);
        if (!call) why = 'its first statement does not use the event';
        else if (MODULE_GATE_CALL.test(call.callee)) why = refusesOnFailure(s1, s2) ? null : 'it does not refuse at once';
        else if (/^[A-Za-z_$][\w$]*$/.test(call.callee)) {
          why = moduleFunctionGated(src, call.callee, call.args.indexOf(ev));
          if (!why && reg.blockBody && !refusesOnFailure(s1, s2)) why = `${call.callee} is called but its refusal is not returned at once`;
        } else why = `its first call with the event is ${call.callee}, not a sender gate`;
        if (!why && !moduleGateSource(src)) why = 'the file has no trusted-sender gate of its own';
      }
      if (why) problems.push(`${file} '${reg.channel}': ${why}`);
    }
  }
  const seen = new Set();
  for (const c of channels) {
    const name = c.split(' ').slice(1).join(' ');
    if (seen.has(name)) problems.push(`channel ${name} is registered twice`);
    seen.add(name);
  }
  return { problems, channels };
}

function productionSources() {
  const found = [];
  (function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') && !HARNESS.test(entry.name)) {
        found.push(prefix + entry.name);
      }
    }
  }(APP, ''));
  return found;
}

function registeringFiles(readFile, files = productionSources()) {
  // A file also counts when a registration line was blanked by the strip, so it can't drop out unseen.
  return files.filter((f) => {
    const raw = readFile(f);
    const stripped = stripFile(f, raw);
    return new RegExp(ANY_REGISTRATION.source).test(stripped) || blankedRegistrations(raw, stripped).length > 0;
  }).sort();
}

test('only the listed files register IPC handlers in Mako', () => {
  assert.deepEqual(registeringFiles(read), [...REGISTERING_FILES].sort(),
    'a file that registers IPC handlers must be listed in REGISTERING_FILES so its handlers are checked');
});

test('no test harness that registers stand-in handlers is loaded by Mako itself', () => {
  for (const f of productionSources()) {
    assert.doesNotMatch(read(f), /require\([^)]*-app-harness/, `${f} must not load a test harness`);
  }
});

test('every IPC handler checks its sender before doing anything else', () => {
  const sources = {};
  for (const f of REGISTERING_FILES) sources[f] = read(f);
  const { problems, channels } = audit(sources);
  assert.deepEqual(problems, []);
  // A floor, so a parser that silently stops finding registrations fails here: the three files
  // register 66 channels today (counted 2026-12-10), so a few can be removed before it trips.
  assert.ok(channels.length >= 60, `found only ${channels.length} IPC channels; the parser may have broken`);
  for (const known of ['pty-start', 'pty-write', 'set-agent-token', 'open-external', 'safe-phrase-approve',
    'get-settings', 'claude-video-scout-cancel', 'library-accept-list']) {
    assert.ok(channels.some((c) => c.endsWith(` ${known}`)), `${known} must be among the checked channels`);
  }
});

// Planted breaks: each copy of the real sources with one handler broken must be caught.
function plantedAudit(edit) {
  const sources = {};
  for (const f of REGISTERING_FILES) sources[f] = read(f);
  edit(sources);
  return audit(sources).problems;
}

function replaceOnce(src, from, to) {
  assert.ok(src.includes(from), `planted break: ${from.slice(0, 60)} not found`);
  return src.replace(from, to);
}

test('planted break: an inline handler without a gate is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "ipcMain.handle('get-agent-token-status', (e) => {\n  const g = launcherGate.assess(e);\n  if (!g.ok) return { ok: false, error: g.reason };\n",
      "ipcMain.handle('get-agent-token-status', (e) => {\n");
  });
  assert.ok(problems.some((p) => p.includes("'get-agent-token-status'")), problems.join('\n'));
});

test('planted break: a new ungated handler is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] += "\nipcMain.handle('planted-ungated', (e, p) => {\n  fs.writeFileSync(p, 'x');\n});\n";
  });
  assert.ok(problems.some((p) => p.includes("'planted-ungated'")), problems.join('\n'));
});

test('planted break: a gate check after a side effect is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "ipcMain.handle('clear-agent-token', (e) => {\n",
      "ipcMain.handle('clear-agent-token', (e) => {\n  tlog('clearing');\n");
  });
  assert.ok(problems.some((p) => p.includes("'clear-agent-token'")), problems.join('\n'));
});

test('planted break: a gate result that is not acted on is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "  const g = launcherGate.assess(e);\n  if (!g.ok) return { ok: false, error: g.reason };\n  const offer",
      "  const g = launcherGate.assess(e);\n  const offer");
  });
  assert.ok(problems.some((p) => p.includes("'session-resume-offer'")), problems.join('\n'));
});

test('planted break: ipcSenderRefusal naming another channel is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "if (ipcSenderRefusal('pty-kill', e)) return;", "if (ipcSenderRefusal('pty-write', e)) return;");
  });
  assert.ok(problems.some((p) => p.includes("'pty-kill'")), problems.join('\n'));
});

test('planted break: a module handler that skips its gate is caught', () => {
  const problems = plantedAudit((s) => {
    s['usage-ipc.js'] = replaceOnce(read('usage-ipc.js'), '    const g = assessSender(event);\n    if (!g.ok) {', '    const g = { ok: true };\n    if (!g.ok) {');
  });
  assert.ok(problems.some((p) => p.includes("'usage-read'")), problems.join('\n'));
});

test('planted break: a module helper that no longer refuses is caught', () => {
  const problems = plantedAudit((s) => {
    s['open-external-ipc.js'] = replaceOnce(read('open-external-ipc.js'),
      '    const g = assessSender(event);\n    if (!g.ok) return g;\n    const v = validateUrl(url);',
      '    const g = assessSender(event);\n    const v = validateUrl(url);');
  });
  assert.ok(problems.some((p) => p.includes("'open-external'")), problems.join('\n'));
});

test('planted break: a module built without a gate is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], 'const usageIpc = createUsageIpc({\n  assessSender: (e) => launcherGate.assess(e),',
      'const usageIpc = createUsageIpc({\n  assessSender: () => ({ ok: true }),');
  });
  assert.ok(problems.some((p) => p.includes("'usage-read'")), problems.join('\n'));
});

test('planted break: a pane-status channel whose guard no longer assesses the event is caught', () => {
  const problems = plantedAudit((s) => {
    s['pane-status/pane-status-ipc.js'] = replaceOnce(s['pane-status/pane-status-ipc.js'],
      'const verdict = gate.assess(event);', 'const verdict = { ok: true };');
  });
  assert.ok(problems.some((p) => p.includes('pane-status-ipc.js')), problems.join('\n'));
});

test('planted break: handleTrustedIpc calling its handler before the sender check is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], '    const refusal = ipcSenderRefusal(channel, event);\n    if (refusal) throw new Error(refusal);\n    return handler(...args);',
      '    const result = handler(...args);\n    const refusal = ipcSenderRefusal(channel, event);\n    if (refusal) throw new Error(refusal);\n    return result;');
  });
  assert.ok(problems.some((p) => p.includes('handleTrustedIpc')), problems.join('\n'));
});

test('planted break: a handler registered in a form the parser cannot read is caught', () => {
  const problems = plantedAudit((s) => { s['main.js'] += "\nipcMain.handle('planted-bare', plantedHandler);\n"; });
  assert.ok(problems.some((p) => p.startsWith('main.js: 1 IPC registration(s) in a form')), problems.join('\n'));
  const arrow = plantedAudit((s) => { s['main.js'] += "\nipcMain.on('planted-arrow', e => doThing(e));\n"; });
  assert.ok(arrow.some((p) => p.startsWith('main.js: 1 IPC registration(s) in a form')), arrow.join('\n'));
});

test('planted break: a gate on something other than the handler\'s own event is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "ipcMain.handle('get-agent-token-status', (e) => {\n  const g = launcherGate.assess(e);",
      "ipcMain.handle('get-agent-token-status', (e) => {\n  const g = launcherGate.assess(lastEvent);");
  });
  assert.ok(problems.some((p) => p.includes("'get-agent-token-status'")), problems.join('\n'));
});

test('planted break: a refusal in the wrong direction, or outside the if, is caught', () => {
  const flipped = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "  const g = launcherGate.assess(e);\n  if (!g.ok) return { ok: false, error: g.reason };\n  const offer",
      "  const g = launcherGate.assess(e);\n  if (g.ok) return { ok: false, error: 'x' };\n  const offer");
  });
  assert.ok(flipped.some((p) => p.includes("'session-resume-offer'")), flipped.join('\n'));
  const outside = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "if (ipcSenderRefusal('pty-kill', e)) return;", "if (ipcSenderRefusal('pty-kill', e)) tlog('refused');");
  });
  assert.ok(outside.some((p) => p.includes("'pty-kill'")), outside.join('\n'));
});

test('planted break: a channel registered twice is caught', () => {
  const problems = plantedAudit((s) => {
    s['main.js'] += "\nipcMain.on('pty-kill', (e, id) => {\n  if (ipcSenderRefusal('pty-kill', e)) return;\n  doThing(id);\n});\n";
  });
  assert.ok(problems.includes('channel pty-kill is registered twice'), problems.join('\n'));
});

test('planted break: a new file that registers IPC without being listed is caught', () => {
  const planted = 'planted-ipc.js';
  const readFile = (f) => (f === planted ? "ipcMain.handle('x', (e) => 1);\n" : read(f));
  assert.deepEqual(registeringFiles(readFile), [...REGISTERING_FILES].sort(), 'baseline: only the listed files');
  assert.notDeepEqual(registeringFiles(readFile, [...productionSources(), planted]), [...REGISTERING_FILES].sort(),
    'an unlisted registering file changes the list, so the real check fails');
});

test('planted break: a module that registers its own channels but gets no real gate from main is caught', () => {
  const pane = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], 'registerPaneStatusIpc({\n    ipcMain,\n    trustedSenderGate: createTrustedSenderGate({ entryUrl: ENTRY_URL, getTrustedWindow: () => win }),',
      'registerPaneStatusIpc({\n    ipcMain,\n    trustedSenderGate: { assess: () => ({ ok: true }) },');
  });
  assert.ok(pane.some((p) => p.includes('registerPaneStatusIpc')), pane.join('\n'));
  const adm = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], 'assessSender: (e) => admissionGate.assess(e),', 'assessSender: () => ({ ok: true }),');
  });
  assert.ok(adm.some((p) => p.includes('createAdmissionIpc')), adm.join('\n'));
  const fallback = plantedAudit((s) => {
    s['admission-ipc.js'] = replaceOnce(s['admission-ipc.js'], ": () => ({ ok: false, reason: IPC_REASON.UNTRUSTED });", ': () => ({ ok: true });');
  });
  assert.ok(fallback.some((p) => p.includes('admission-ipc.js')), fallback.join('\n'));
});

test('planted break: an inverted sender refusal, a test that never reads .ok, or a call before the gate is caught', () => {
  const inverted = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "if (ipcSenderRefusal('pty-kill', e)) return;", "if (!ipcSenderRefusal('pty-kill', e)) return;");
  });
  assert.ok(inverted.some((p) => p.includes("'pty-kill'")), inverted.join('\n'));
  const noOk = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "  const g = launcherGate.assess(e);\n  if (!g.ok) return { ok: false, error: g.reason };\n  const offer",
      "  const g = launcherGate.assess(e);\n  if (!g) return { ok: false, error: 'x' };\n  const offer");
  });
  assert.ok(noOk.some((p) => p.includes("'session-resume-offer'")), noOk.join('\n'));
  const before = plantedAudit((s) => {
    s['main.js'] = replaceOnce(s['main.js'], "ipcMain.handle('get-agent-token-status', (e) => {\n  const g = launcherGate.assess(e);",
      "ipcMain.handle('get-agent-token-status', (e) => {\n  const g = clearStore() && launcherGate.assess(e);");
  });
  assert.ok(before.some((p) => p.includes("'get-agent-token-status'")), before.join('\n'));
});

test('planted break: a gate whose .ok is never read, or a refusal the wrong way round, is caught', () => {
  const noOk = plantedAudit((s) => {
    s['claude-video-scout-ipc.js'] = replaceOnce(read('claude-video-scout-ipc.js'),
      'if (!trustedSenderGate.assess(event).ok ||', 'if (!trustedSenderGate.assess(event) ||');
  });
  assert.ok(noOk.some((p) => p.includes("'claude-video-scout-run'")), noOk.join('\n'));
  const wrongWay = plantedAudit((s) => {
    s['admission-ipc.js'] = replaceOnce(read('admission-ipc.js'),
      'const trust = assessSender(event);\n    if (!trust || trust.ok !== true) {', 'const trust = assessSender(event);\n    if (!trust || trust.ok) {');
  });
  assert.ok(wrongWay.some((p) => p.includes('admission-ipc.js')), wrongWay.join('\n'));
});

// The block-comment part of the plain-regex strip this file used before #626 (the part that hid a
// handler), kept only to show that the planted cases below really hide one from it.
function regexStrip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

test('comment strip: a /* or // inside a string, template or regex literal is code (#626)', () => {
  const reg = "ipcMain.handle('x', (e) => 1);";
  const cases = [
    `const glob = 'logs/*';\n${reg}\n/* a real comment */`,
    `const glob = "logs/*";\n${reg}\n/* a real comment */`,
    `const glob = \`logs/*\${dir}\`;\n${reg}\n/* a real comment */`,
    `const re = /logs\\/*/;\n${reg}\n/* a real comment */`,
    `function f(s) { return /\\/*/.test(s); }\n${reg}\n/* a real comment */`,
    `const t = \`\${ { k: '/*' }.k }\`;\n${reg}\n/* a real comment */`,
    `if (p) /logs\\/*/.test(p);\n${reg}\n/* a real comment */`,
    // An escaped slash and a character class inside a regex: ending the regex at either would leave
    // the `/*` in its later class to open a comment.
    `const re = /a\\/[/*]/;\n${reg}\n/* a real comment */`,
    `const re = /[/][/*]/;\n${reg}\n/* a real comment */`,
  ];
  for (const src of cases) {
    assert.doesNotMatch(regexStrip(src), /ipcMain\.handle/, `the plain regex hides the handler in: ${src}`);
    const out = stripComments(src);
    assert.match(out, /ipcMain\.handle\('x'/, `the handler must stay in: ${src}`);
    assert.doesNotMatch(out, /a real comment/, `the real comment must go in: ${src}`);
    assert.equal(out.split('\n').length, src.split('\n').length, 'line breaks are kept');
  }
});

test('comment strip: real comments go, code around them stays', () => {
  assert.equal(stripComments("const u = 'http://x/*y'; // gate: launcherGate.assess(e)\nf();"),
    "const u = 'http://x/*y'; \nf();");
  assert.equal(stripComments("// ipcMain.on('pty-write', (e) => 1);\nf();"), '\nf();');
  assert.equal(stripComments("/* ipcMain.on('a', (e) => 1);\n   more */\nf();"), '\n\nf();');
  assert.equal(stripComments('const q = a / b /* c */ / d;'), 'const q = a / b         / d;');
  assert.equal(stripComments('const s = `${a /* c */}` + "//";'), 'const s = `${a        }` + "//";');
  assert.equal(stripComments("const s = 'it\\'s /* not */ a comment';"), "const s = 'it\\'s /* not */ a comment';");
  assert.equal(stripComments('const r = /[/*]/g; /* c */'), 'const r = /[/*]/g;        ');
  // Braces inside a template's `${}` are counted, so the expression ends at its own `}`.
  assert.equal(stripComments('const s = `${ {a: 1}.a /* c */ }`;'), 'const s = `${ {a: 1}.a         }`;');
  // A template inside a template's expression.
  assert.equal(stripComments('const s = `${`${a /* c */}`}`;'), 'const s = `${`${a        }`}`;');
  // An unclosed string ends at its line break, so the next line is code again.
  assert.equal(stripComments("const s = 'abc\nf(); /* c */"), "const s = 'abc\nf();        ");
  // A `/` where a regex may start that doesn't close on its line is division, so the backtick after
  // it still opens a template and the `/*` inside that template is text.
  const noClose = 'f(/ 2 + `a\n/* c */ b`);';
  assert.equal(stripComments(noClose), noClose);
  // A keyword other than `return` before a regex.
  assert.equal(stripComments("typeof /'/ ; f('/*'); /* c */"), "typeof /'/ ; f('/*');        ");
});

test('planted break: an ungated handler after a "logs/*" string and before a real block comment is caught (#626)', () => {
  const planted = "\nconst plantedGlob = 'logs/*';\nipcMain.handle('planted-after-glob', (e, p) => {\n  fs.writeFileSync(p, 'x');\n});\n/* end */\n";
  const sources = {};
  for (const f of REGISTERING_FILES) sources[f] = read(f);
  sources['main.js'] += planted;
  assert.doesNotMatch(regexStrip(sources['main.js']), /planted-after-glob/, 'the plain regex would hide this handler');
  const problems = audit(sources).problems;
  assert.ok(problems.some((p) => p.includes("'planted-after-glob'")), problems.join('\n'));
  const inModule = plantedAudit((s) => {
    s['admission-ipc.js'] += "\nconst plantedRe = /logs\\/*/;\nipcMain.handle('planted-module', (e) => {\n  doThing(e);\n});\n/* end */\n";
  });
  assert.ok(inModule.some((p) => p.includes("'planted-module'")), inModule.join('\n'));
});

test('comment strip: an unclosed block comment or template refuses, naming the line, instead of blanking the rest', () => {
  assert.throws(() => stripComments("f();\nconst a = 1; /* never closed\nipcMain.handle('x', (e) => 1);"), /unclosed \/\* at line 2/);
  assert.throws(() => stripComments('const t = `open\nipcMain.handle(\'x\', (e) => 1);'), /template literal not closed/);
  assert.throws(() => stripComments('const t = `${ f(\nipcMain.handle(\'x\', (e) => 1);'), /template expression not closed/);
});

test('raw-line check: a registration whose own comment was cut is not reported', () => {
  const raw = "ipcMain.handle('x', (e) => 1); // note\nipcMain.on('y', /* c */ (e) => 1);\nf();";
  assert.deepEqual(blankedRegistrations(raw, stripComments(raw)), []);
  // A registration line inside a block comment is gone after the strip: reported, so the comment
  // gets reworded rather than a handler going unchecked if the comment was really a misread literal.
  const hidden = "/*\nipcMain.handle('x', (e) => 1);\n*/\nf();";
  assert.deepEqual(blankedRegistrations(hidden, stripComments(hidden)), [2]);
});

test('planted break: a registration inside a block comment is reported by audit() and counted by registeringFiles()', () => {
  // The raw-line check's own path through the audit: a block comment that is really a misread
  // literal would hide the handler, so a registration line it blanks is reported for rewording.
  const hidden = "\n/*\nipcMain.handle('planted-hidden', (e) => 1);\n*/\n";
  const problems = plantedAudit((s) => { s['main.js'] += hidden; });
  assert.ok(problems.some((p) => /^main\.js:\d+: an IPC registration on this line was blanked/.test(p)), problems.join('\n'));
  const inModule = plantedAudit((s) => { s['admission-ipc.js'] += hidden; });
  assert.ok(inModule.some((p) => /^admission-ipc\.js:\d+: an IPC registration on this line was blanked/.test(p)), inModule.join('\n'));
  const planted = 'planted-hidden.js';
  const readFile = (f) => (f === planted ? hidden : read(f));
  assert.ok(registeringFiles(readFile, [...productionSources(), planted]).includes(planted),
    'an unlisted file whose only registration is blanked still counts as registering, so the list check fails');
});

test('comment strip: a "/" after ")", "]" or a name that may start a regex holding a comment opener refuses (#626)', () => {
  // Read as division, the `//` or `/*` in each character class would cut the handler after it (on the
  // same line, or up to a later `*/`); read as a regex, it is code. The scan can't tell, so it refuses.
  const refused = [
    "if (ok) /[//]/.test(p); ipcMain.handle('x', (e) => {\n  f(e);\n});",
    "if (ok) /[/*]/.test(p);\nipcMain.handle('x', (e) => 1);\n/* c */",
    "const m = list[0] /[//]/.test(p); g();",
    // A `/` inside the class read as division starts a shorter span; the longest one still counts.
    "const m = ok && name /[a/b //]/.test(p); g();",
  ];
  for (const src of refused) {
    assert.throws(() => stripComments(src), /stripComments: line 1 can be read two ways/, src);
  }
  assert.throws(() => stripComments("f();\nif (ok) /[//]/.test(p); g();"), /line 2 can be read two ways/);
  // A quote inside such a regex, read as opening a string, flips which later text is a string, so a
  // real string holding `//` further on would be read as a comment and cut the handler after it.
  assert.throws(() => stripComments("if (ok) /'/.test(p); const g = '//'; ipcMain.handle('x', (e) => {\n  f(e);\n});"),
    /line 1 can be read two ways/);
  assert.throws(() => stripComments('if (ok) /"/.test(p); g("/*");\nipcMain.handle(\'x\', (e) => 1);\n/* c */'),
    /line 1 can be read two ways/);
  // A backtick inside it would open a template that could run on for lines.
  assert.throws(() => stripComments("if (ok) /`/.test(p);\nipcMain.handle('x', (e) => 1);\nconst t = `a`;"),
    /line 1 can be read two ways/);
  // A backtick on the rest of such a line refuses even inside what one reading calls a string: in
  // the other it opens a template that could hide the lines after it.
  assert.throws(() => stripComments("if (ok) /'/.test(p); g('a'); const t = `x\n/* y`\nipcMain.handle('h', (e) => 1);\n/* c */"),
    /line 1 can be read two ways/);
  // With no comment opener or backtick after it, a quote in such a regex is not refused: nothing is cut.
  const quoteOnly = "if (ok) /'/.test(p); g('a');";
  assert.equal(stripComments(quoteOnly), quoteOnly);
  // Nor is a whole string inside the span of a plain division: both readings agree after it.
  assert.equal(stripComments("if (elapsed / 1000 > limit) throw new Error('timeout'); // seconds"),
    "if (elapsed / 1000 > limit) throw new Error('timeout'); ");
  // Division followed by a real comment is not refused: the regex it could start closes at the
  // comment's own first `/`.
  assert.equal(stripComments('const h = a / b // half'), 'const h = a / b ');
  assert.equal(stripComments('x /= 2; // c'), 'x /= 2; ');
  assert.equal(stripComments('const r = arr[i] / n; // per [item] /x/'), 'const r = arr[i] / n; ');
  // Division then a string holding `/` is kept when no comment opener follows on the line...
  assert.equal(stripComments("const q = (a) / 2 + 'x/y';"), "const q = (a) / 2 + 'x/y';");
  // ...but with one, the quote could be inside a regex (`/ 2 + 'x/`), so the line reads two ways and
  // refuses: the price of never cutting a handler silently (no source under app/ has such a line).
  assert.throws(() => stripComments("const q = (a) / 2 + 'x/y'; /* c */"), /line 1 can be read two ways/);
  assert.throws(() => stripComments("const q = (a) / 2 + 'x//y/';"), /line 1 can be read two ways/);
  // Written with each `/` escaped, the same regex is kept whole and the handler after it stays.
  const escaped = "if (ok) /[\\/\\/]/.test(p); ipcMain.handle('x', (e) => 1);";
  assert.equal(stripComments(escaped), escaped);
});

test('planted break: a regex after ")" that would hide a handler refuses, naming the file and line (#626)', () => {
  // The case Codex's review found: `//` in the class of a regex after `)` would cut the handler on
  // the same line, where the raw-line check (lines that start with a registration) can't see it.
  const sameLine = "\nif (ok) /[//]/.test(p); ipcMain.handle('planted-misread', (e, p) => {\n  fs.writeFileSync(p, 'x');\n});\n";
  const laterLine = "\nif (ok) /[/*]/.test(p);\nipcMain.handle('planted-misread', (e, p) => {\n  fs.writeFileSync(p, 'x');\n});\n/* end */\n";
  for (const misread of [sameLine, laterLine]) {
    assert.throws(() => plantedAudit((s) => { s['main.js'] += misread; }),
      /^Error: main\.js: stripComments: line \d+ can be read two ways/);
    assert.throws(() => plantedAudit((s) => { s['admission-ipc.js'] += misread; }), /^Error: admission-ipc\.js: stripComments/);
    const planted = 'planted-misread.js';
    const readFile = (f) => (f === planted ? misread : read(f));
    assert.throws(() => registeringFiles(readFile, [...productionSources(), planted]),
      /^Error: planted-misread\.js: stripComments: line 2 can be read two ways/,
      'an unlisted file with the misread refuses too, so it can not drop out of the list check');
  }
});
