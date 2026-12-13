'use strict';
// Run: node app/guard-break-it.test.js
//
// Guard hardening on main: a break-it check for app/guard-attacks.test.js. For each refusal and each
// fail-closed branch below, it copies the four files under test into a temporary folder, disables
// that one branch, and runs the attack suite against the copy, which must then fail. A control run
// on unchanged copies must pass, and so must the friction suite. Each search text must occur exactly
// once, so a refactor that moves a branch fails this file until the list is updated.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const SOURCES = {
  guard: path.join(REPO, '.claude', 'hooks', 'account-guard.js'),
  push: path.join(REPO, '.claude', 'hooks', 'account-guard-push.js'),
  fence: path.join(REPO, 'scripts', 'hooks', 'fence-write.js'),
  page: path.join(__dirname, 'page-reader.js'),
};
const NAMES = { guard: 'account-guard.js', push: 'account-guard-push.js', fence: 'fence-write.js', page: 'page-reader.js' };

// Not listed, because another layer refuses the same forms (both stay, as two layers):
// - Start-Process's own check for a program given as a variable: the program word check refuses it too.
// - The word scan's refusal of PowerShell that can run text and names guarded words: such a script is
//   already refused as a form that runs text.
// - The shell check that refuses a `-c` script given as an unquoted expansion: the nested scan of that
//   script refuses every such form too (its program or subcommand is then an expansion).
//
// [id, file, search, replacement]
const MUTATIONS = [
  // account-guard.js: the refusals.
  ['B-01', 'guard', 'if (alwaysBlocked(hit)) return { exitCode: 2, checked: false, stderr: alwaysMessage(hit) };', 'if (false) return null;'],
  ['B-02', 'guard', "    if (tail === '' || SETTINGS_ROUTE.test(tail)) return SETTINGS_HIT;", '    if (false) return null;'],
  ['B-03', 'guard', '    if (REF_WRITE_ROUTE.test(tail)) return REF_WRITE_HIT;', '    if (false) return null;'],
  ['B-04', 'guard', '    if (GRAPHQL_SETTINGS.test(text)) return SETTINGS_HIT;', '    if (false) return null;'],
  ['B-05', 'guard', "  if (/^(?:orgs|enterprises)\\//.test(route)) return SETTINGS_HIT;", '  if (false) return null;'],
  ['B-06', 'guard', "    if (top === 'auth' && /^(?:token|git-credential)$/.test(rest[j + 1] || '')) return TOKEN_HIT;", '    if (false) return null;'],
  ['B-07', 'guard', '      if (k < rest.length && settings.has(rest[k])) return SETTINGS_HIT;', '      if (false) return null;'],
  ['B-08', 'guard', "    if (rest[j] === 'update-branch') return REF_WRITE_HIT;", '    if (false) return null;'],
  ['B-09', 'guard', "    if (sub === 'send-pack' || sub === 'http-push') return REF_WRITE_HIT;", '    if (false) return null;'],
  ['B-10', 'guard', "    if (sub === 'subtree' && rest.slice(j + 1).includes('push')) return REF_WRITE_HIT;", '    if (false) return null;'],
  ['B-11', 'guard', '    if (why) return unreadable(why);\n  }\n  if (appended && appended.replace && words[i].includes(appended.replace))', '    if (false) return null;\n  }\n  if (appended && appended.replace && words[i].includes(appended.replace))'],
  ['B-12', 'guard', "      return unreadable('the git subcommand is a variable, substitution or expansion');", '      return null;'],
  ['B-13', 'guard', "    for (let k = 0; k < rest.length; k++) if (k !== j && (restKind(k) & WORD_EXPANSION)) work.unreadPush = true;", ''],
  ['B-14', 'guard', '    if (plainOptions(rest, restKind, 0, j)) return unreadable(', '    if (false) return unreadable('],
  ['B-15', 'guard', "    if (!GH_COMMANDS.has(top)) return unreadable(", '    if (false) return unreadable('],
  ['B-16', 'guard', "    if (top === 'alias' && /^(?:set|import|delete)$/.test(rest[j + 1] || '')) return unreadable('it changes gh aliases');", ''],
  ['B-17', 'guard', "      if (k < rest.length && restKind(k) !== WORD_LITERAL) return unreadable('a gh subcommand is a variable, substitution or expansion');", ''],
  ['B-18', 'guard', '    if (plainOptions(rest, restKind, from, j)) return unreadable(', '    if (false) return unreadable('],
  ['B-19', 'guard', "  if (WEB_CLIENTS.has(prog) && webWrite(prog, rest)) return unreadable(", '  if (false) return unreadable('],
  ['B-20', 'guard', "return unreadable('an encoded PowerShell command');", 'return null;'],
  ['B-22', 'guard', "    return unreadable(`\\`${prog}\\` reading commands from a pipe, a file or text the guard can't read`);", '    return null;'],
  ['B-23', 'guard', "  if (code === null || (kind & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return unreadable(", '  if (false) return unreadable('],
  ['B-24', 'guard', "    return unreadable(`\\`${prog}\\` code that starts programs or calls GitHub directly`);", '    return null;'],
  ['B-25', 'guard', "    if (value === null) return unreadable('an alias whose value the guard could not read');", ''],
  ['B-26', 'guard', "    if (mode === 'ps') return classifySimpleCommand([value, ...words.slice(i + 1)], depth + 1, 'ps', work, appended);", "    if (mode === 'ps') return null;"],
  ['B-27', 'guard', "    return scanCommand([value, ...words.slice(i + 1).map(shellQuote)].join(' '), depth + 1, 'bash', work);", '    return null;'],
  ['B-28', 'guard', "    if (/[$@]/.test(script)) return { hit: unreadable('Invoke-Expression on a variable or computed text') };", ''],
  ['B-30', 'guard', '    if (m) return unreadable(`PowerShell that runs text or a program through', '    if (false) return unreadable(`PowerShell that runs text or a program through'],
  ['B-31', 'guard', "  if (methodKind !== WORD_LITERAL && method != null) return unreadable('the gh api method is a variable or substitution');", ''],
  ['B-32', 'guard', "  if (endpointKind & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)) return unreadable('a gh api write whose endpoint is a variable or substitution');", ''],
  ['B-33', 'guard', "    if (work.unreadPush || (work.wordScanPush && work.dynamicGit)) {", '    if (false) {'],
  ['B-34', 'guard', '    if (work.unreadAlias) {', '    if (false) {'],
  ['B-35', 'guard', "  if (bytes > MAX_INPUT_BYTES) finish(new ScanLimit('the hook input exceeded its size budget'));\n      else data += chunk;", '  data += chunk;'],
  ['B-36', 'guard', "    return { exitCode: 2, stderr: `${BLOCK_PREFIX} couldn't read the hook input (expected JSON on stdin).` };", '    return { exitCode: 0 };'],
  ['B-37', 'guard', "  process.exitCode = 2;\n  // Self-test (app/guard-attacks.test.js)", "  process.exitCode = 0;\n  // Self-test (app/guard-attacks.test.js)"],
  ['B-38', 'guard', '  process.exit(2);\n}', '  process.exit(0);\n}'],
  ['B-39', 'guard', "  process.on('uncaughtException', crash);", ''],
  ['B-40', 'guard', "  process.on('unhandledRejection', crash);", ''],
  ['B-41', 'guard', '  main().catch(crash);', '  main().catch(() => {});'],
  ['B-42', 'guard', "  if (!gh) throw new PushRefusal('gh is not installed or not on PATH');", '  if (!gh) return [];'],
  // account-guard-push.js.
  ['B-43', 'push', "  return !name || /[\\s*?[\\]~^:\\\\$`'\"{}!,]|", "  return !name || /[\\s*?[\\]~^:\\\\$]|"],
  ['B-44', 'push', "    if (!Array.isArray(pulls)) refuse('GitHub returned an unreadable pull request list');", '    if (!Array.isArray(pulls)) continue;'],
  // fence-write.js.
  ['B-45', 'fence', '  if (unexpandedPath(target)) refuse(PATH_FORM_REFUSAL_MESSAGE);', ''],
  ['B-46', 'fence', "  return text.startsWith('~')\n", '  return false\n'],
  ['B-47', 'fence', '    || /\\$(?:[A-Za-z_{(]|env:)/i.test(text)\n', ''],
  ['B-48', 'fence', '    || /%[^%\\\\/]*%/.test(text)\n', ''],
  ['B-49', 'fence', '    || /^[A-Za-z][A-Za-z0-9+.-]+:\\/\\//.test(text)\n', ''],
  ['B-50', 'fence', '    || value !== value.trimStart()\n', ''],
  // page-reader.js.
  ['B-51', 'page', '    if (hostRefusal(address)) return { ok: false, reason: REASON.RESOLVES_LOCAL };', ''],
  ['B-52', 'page', "  if (!Array.isArray(answers) || answers.length === 0) return { ok: false, reason: REASON.UNRESOLVED, cause: 'NO_ADDRESS' };", '  if (!Array.isArray(answers)) answers = [];'],
  ['B-53', 'page', "    if (!address || !ipaddr.isValid(address)) return { ok: false, reason: REASON.UNRESOLVED, cause: 'BAD_ANSWER' };", '    if (!address || !ipaddr.isValid(address)) continue;'],
  ['B-54', 'page', '    return { ok: false, reason: REASON.UNRESOLVED, cause: code };\n  } finally {', '    answers = [{ address: \'93.184.215.14\' }];\n  } finally {'],
  ['B-55', 'page', "', MAP * ~NOTFOUND'", "''"],
  ['B-56', 'page', ", '--no-proxy-server']", ']'],
  ['B-57', 'page', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address) || hostRefusal(p.address)) {', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address)) {'],
  // account-guard.js: review run 1 fixes.
  ['B-58', 'guard', '    if (code === 0) cut = true;\n    else if', '    if'],
  ['B-59', 'guard', '    piped = separator === \'|\' || (!had && piped) || (separator === \'(\' && feedNext);', '    piped = separator === \'|\';'],
  ['B-60', 'guard', '        else feedNext = true;', ''],
  ['B-61', 'guard', "  input = input.replace(PS_EXTRA_SPACE, ' ');", ''],
  ['B-62', 'guard', '  if (!call && !expression) call = true;', ''],
  ['B-63', 'guard', '        unknown = true; // a parameter', '        unknown = false; // a parameter'],
  ['B-64', 'guard', "      } else if (['scope', 'option', 'description'].some(takes)) {\n        if (p[2] === undefined) k++; // its value\n", "      } else if (['scope', 'option', 'description'].some(takes)) {\n"],
  ['B-65', 'guard', '  if (facts.piped.has(source)) facts.piped.add(tail);', ''],
  ['B-66', 'guard', '  if (facts.stdin.has(source)) facts.stdin.set(tail, facts.stdin.get(source));', ''],
  ['B-67', 'guard', '    return p < rest.length ? classifySimpleCommand(tailCommand(work, source, words, i + 1 + p), depth + 1, mode, work, appended) : null;', '    return null;'],
  ['B-68', 'guard', ' || INTERPRETERS.has(name) || STDIN_RUNNERS.has(name)', ' || STDIN_RUNNERS.has(name)'],
  ['B-69', 'guard', '    || STRING_RUNNERS.has(name) || WEB_CLIENTS.has(name) ||', '    || STRING_RUNNERS.has(name) ||'],
  ['B-70', 'guard', "    if (top === 'auth' && rest[j + 1] === 'status' && rest.slice(j + 2).some((a) => /^(?:-t|--show-token)$|^-[a-z]*t/.test(a))) return TOKEN_HIT;", ''],
  ['B-71', 'guard', "    if (sub === 'credential' || sub.startsWith('credential-')) return TOKEN_HIT;", ''],
  ['B-72', 'guard', "  if (/^git-credential(?:-|$)/.test(prog)) return TOKEN_HIT;", ''],
  ['B-73', 'guard', '    if (GRAPHQL_REF_WRITE.test(text)) return REF_WRITE_HIT;', '    if (false) return null;'],
  ['B-74', 'guard', "    || (prog === 'tclsh' && /\\b(?:exec|open)\\b/.test(code))) {", ') {'],
  ['B-75', 'guard', "  if (typeof stdin === 'string') return scanCommand(stdin, depth + 1, ps ? 'ps' : 'bash', work);", ''],
  ['B-76', 'guard', "    if (!rest.length || facts.fed.has(source) || facts.piped.has(source) || /^\\/dev\\/(?:stdin|fd\\/)/.test(rest[0]) || (restKind(0) & WORD_EXPANSION)) {", '    if (false) {'],
  ['B-77', 'guard', "      const hit = classifySimpleCommand(rest.slice(k + 1, end), depth + 1, mode, work, { replace: '{}' });", '      const hit = null;'],
  ['B-78', 'guard', "      const hit = scanCommand(rest[k], depth + 1, 'bash', work);\n      if (hit) hits.push(hit);\n    }\n    if (hits.length) return pickHit(hits);", "      const hit = null;\n      if (hit) hits.push(hit);\n    }\n    if (hits.length) return pickHit(hits);"],
  ['B-79', 'guard', '        if (!literal) mark(word === null ? WORD_EXPANSION | WORD_PS_EXPRESSION : WORD_QUOTED_EXPANSION);', ''],
  ['B-80', 'guard', "  busybox: { values: [], before: 0 },\n", ''],
  ['B-81', 'guard', "    if ((k !== -1 && (rest[k].includes(':') || rest[k + 1] !== undefined)) || /^[$(@]/.test(rest[0] || '')) {", '    if (false) {'],
  ['B-83', 'guard', "  if (verb === 'GET' || verb === 'HEAD') return splits ? unreadable('a gh api argument is an unquoted variable, substitution or expansion') : null;", "  if (verb === 'GET' || verb === 'HEAD') return null;"],
];

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) passed++;
  else { failed++; process.stderr.write(`  x FAIL: ${label}\n`); }
}

// Line ends as LF, so search texts that span lines match on a Windows checkout too (git may write CRLF).
const original = Object.fromEntries(Object.entries(SOURCES).map(([k, p]) => [k, fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')]));
// Under app/, so page-reader.js finds app/node_modules (ipaddr.js) from the copy.
const work = fs.mkdtempSync(path.join(__dirname, '.guard-break-it-'));
process.once('exit', () => fs.rmSync(work, { recursive: true, force: true }));

function writeCopies(mutated) {
  for (const [k, name] of Object.entries(NAMES)) fs.writeFileSync(path.join(work, name), mutated[k] ?? original[k]);
}
function run(suite) {
  return spawnSync(process.execPath, [path.join(__dirname, suite)], {
    encoding: 'utf8', timeout: 240000, env: { ...process.env, MAKO_GUARD_UNDER_TEST: work },
  });
}

writeCopies({});
const control = run('guard-attacks.test.js');
assert(control.status === 0, `control: the attack suite passes on unchanged copies (${(control.stdout || '').trim()}${control.stderr ? ' ' + control.stderr.slice(0, 400) : ''})`);
const friction = run('guard-friction.test.js');
assert(friction.status === 0, `control: the friction suite passes on unchanged copies (${(friction.stdout || '').trim()})`);

let caught = 0;
let applicable = 0;
const ids = new Set();
for (const [id, file, search, replacement, only] of MUTATIONS) {
  assert(!ids.has(id), `${id} is listed once`);
  ids.add(id);
  const text = original[file];
  const at = text.indexOf(search);
  const once = at !== -1 && text.indexOf(search, at + 1) === -1;
  assert(once, `${id}: its search text occurs exactly once in ${NAMES[file]}`);
  if (!once) continue;
  if (only === 'posix' && process.platform === 'win32') continue;
  applicable++;
  writeCopies({ [file]: text.slice(0, at) + replacement + text.slice(at + search.length) });
  const r = run('guard-attacks.test.js');
  // Caught means an attack case failed: the suite ran to its summary and reported a failure (a crash
  // or a syntax error in the mutated copy does not count).
  const summary = /guard-attacks: (\d+) passed, (\d+) failed/.exec(r.stdout || '');
  const ok = r.status === 1 && summary !== null && Number(summary[2]) > 0 && /x FAIL: case A-/.test(r.stderr || '');
  if (ok) caught++;
  assert(ok, `${id}: an attack case fails with this branch disabled (exit ${r.status}, ${summary ? summary[0] : 'no summary'})`);
}

process.stdout.write(`(${caught} of ${applicable} mutations caught)\nguard-break-it: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
