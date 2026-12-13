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
// - The splitter's own record of a pipe into a later command (across an empty command, into `>(...)`,
//   kept by a wrapper): a shell, interpreter or cmd that reads its input is refused whenever the call
//   holds a pipe at all (callHasPipe, B-109).
// - The npx, npm exec and wmic command-line check (knownRunnerLines): `^`, `%` or a command the guard
//   can't read there is refused by the scan of an argument with spaces too, and a variable there by the
//   read of npx's and npm's next words as the program they start.
// - Older branches that a later, wider check now also covers: the string-runner scan (B-78) behind the
//   scan of any argument with spaces, which now counts a program it can't read; PS_RUN_ANYTHING's
//   `invokemember` and `getmethod(` (B-119, B-120) behind the reflection check (B-170) and the
//   ForEach-Object method check (B-223); and the `ext::`
//   argument check (B-131) behind the same test on the call's whole text (B-180).
// - php's `--` with no script after it (B-188): php then reads its code from input, which the check of
//   a program fed by a pipe, a redirect or a here-document refuses on its own.
// - The value tokens skipped in GIT_CONFIG_PARAMETERS (B-230): an alias given there is refused anyway
//   by the alias reader, which can't read an alias set in that variable.
// - A git setting whose name is a variable (B-129): the allowlist of plain settings, and the push check
//   for a push, refuse such a name too.
// - ForEach-Object given `-ArgumentList` (B-193): the ForEach-Object rule that allows only a script
//   block or a plain name refuses it too.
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
  ['B-19', 'guard', "    const why = webWrite(prog, rest, restKind);\n    if (why) return unreadable(why);", "    const why = webWrite(prog, rest, restKind);\n    if (false) return unreadable(why);"],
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
  ['B-56', 'page', ", '--no-proxy-server', ", ', '],
  ['B-124', 'page', ", '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']", ']'],
  ['B-57', 'page', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address) || hostRefusal(p.address)) {', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address)) {'],
  // account-guard.js: review run 1 fixes.
  ['B-58', 'guard', '    if (code === 0) cut = true;\n    else if', '    if'],
  ['B-61', 'guard', "  input = input.replace(PS_EXTRA_SPACE, ' ');", ''],
  ['B-62', 'guard', "  if (!call && !expression && !/^[!+\\-]|^\\d(?![^\\\\/]*[\\\\/])/.test(words[i])) call = true;", ""],
  ['B-63', 'guard', '        unknown = true; // a parameter', '        unknown = false; // a parameter'],
  ['B-64', 'guard', "      } else if (['scope', 'option', 'description'].some(takes)) {\n        if (p[2] === undefined) k++; // its value\n", "      } else if (['scope', 'option', 'description'].some(takes)) {\n"],
  ['B-66', 'guard', '  if (facts.stdin.has(source)) facts.stdin.set(tail, facts.stdin.get(source));', ''],
  ['B-67', 'guard', "    if (p < rest.length) return classifySimpleCommand(tailCommand(work, source, words, i + 1 + p), depth + 1, mode, work, appended);", ""],
  ['B-68', 'guard', ' || INTERPRETERS.has(name) || STDIN_RUNNERS.has(name)', ' || STDIN_RUNNERS.has(name)'],
  ['B-69', 'guard', '    || STRING_RUNNERS.has(name) || WEB_CLIENTS.has(name) ||', '    || STRING_RUNNERS.has(name) ||'],
  ['B-70', 'guard', "    if (top === 'auth' && rest[j + 1] === 'status' && rest.slice(j + 2).some((a) => /^(?:-t|--show-token)(?:=|$)|^-[a-z]*t/.test(a))) return TOKEN_HIT;", ""],
  ['B-71', 'guard', "    if (sub === 'credential' || sub.startsWith('credential-')) return TOKEN_HIT;", ''],
  ['B-72', 'guard', "  if (/^git-credential(?:-|$)/.test(prog)) return TOKEN_HIT;", ''],
  ['B-73', 'guard', '    if (GRAPHQL_REF_WRITE.test(text)) return REF_WRITE_HIT;', '    if (false) return null;'],
  ['B-74', 'guard', "    || (prog === 'tclsh' && /\\b(?:exec|open)\\b/.test(code))) {", ') {'],
  ['B-75', 'guard', "  if (typeof stdin === 'string') return scanCommand(stdin, depth + 1, ps ? 'ps' : 'bash', work);", ''],
  ['B-76', 'guard', "    if (!rest.length || facts.fed.has(source) || facts.piped.has(source) || /^\\/dev\\/(?:stdin|fd\\/)/.test(rest[0]) || (restKind(0) & WORD_EXPANSION)) {", '    if (false) {'],
  ['B-77', 'guard', "      const hit = classifySimpleCommand(rest.slice(k + 1, end), depth + 1, mode, work, { replace: '{}' });", '      const hit = null;'],
  ['B-79', 'guard', '        if (!literal) mark(word === null ? WORD_EXPANSION | WORD_PS_EXPRESSION : WORD_QUOTED_EXPANSION);', ''],
  ['B-80', 'guard', "  busybox: { values: [], before: 0 },\n", ''],
  ['B-81', 'guard', "    if ((k !== -1 && (rest[k].includes(':') || rest[k + 1] !== undefined)) || /^[$(@]/.test(rest[0] || '')) {", '    if (false) {'],
  ['B-84', 'guard', "const literal = single && PS_QUOTED_GROUP.test(inner);", "const literal = single;"],
  ['B-85', 'guard', "if (kinds.some((kd, k) => k > 0 && (kd & (WORD_EXPANSION | WORD_QUOTED_EXPANSION)))) {", "if (false) {"],
  ['B-86', 'guard', "if (typeof name !== 'string' || !name || /[$@`(){}]/.test(name)) {", "if (false) {"],
  ['B-87', 'guard', "if (prog === 'import-alias' || prog === 'ipal') return", "if (false) return"],
  ['B-90', 'guard', "const k = rest.findIndex((a) => /^\\/\\/?[ckr]/i.test(a));", "const k = rest.findIndex((a) => /^\\/[ck]/i.test(a));"],
  ['B-91', 'guard', "if (/[\\^%!]/.test(script)) return unreadable(", "if (false) return unreadable("],
  ['B-92', 'guard', "    return unreadable('`cmd` with arguments the guard cannot read (write `cmd /c <command>`)');", "    return null;"],
  ['B-93', 'guard', "|| facts.stdin.has(source) || callHasPipe(work)) {\n        return unreadable('`cmd`", "|| facts.stdin.has(source) || false) {\n        return unreadable('`cmd`"],
  ['B-94', 'guard', "|repositories\\/[^/]+)(?:", ")(?:"],
  ['B-96', 'guard', "if (ps && rest.some((w) => /^@\\w/.test(w))) return", "if (false) return"],
  ['B-97', 'guard', "if (prog === 'curl' && /(?:^|\\s)(?:-[A-Za-z]*K|--config)", "if (false && /(?:^|\\s)(?:-[A-Za-z]*K|--config)"],
  ['B-98', 'guard', "if (dynamic) return `a ${prog} write", "if (false) return `a ${prog} write"],
  ['B-99', 'guard', "(?:-[A-Za-z]*X\\s*|--request[\\s=])", "(?:-X\\s*|--request[\\s=])"],
  ['B-100', 'guard', "|(?:^|\\s)-[A-Za-z]*[dFT]/.test(text);", "|(?:^|\\s)-[A-Za-z]*[dFT](?:\\s|$)/.test(text);"],
  ['B-101', 'guard', "\\w|[$@(])|(?:^|\\s)-(?:b|infi|for)", "\\w)|(?:^|\\s)-(?:b|infi|for)"],
  ['B-102', 'guard', "    if (runs) return unreadable(runs);\n", ""],
  ['B-103', 'guard', "if (gitRunsEnv(text) || GIT_RUNS_CONFIG_ENV.test(text))", "if (GIT_RUNS_CONFIG_ENV.test(text))"],
  ['B-104', 'guard', "  sudo: { values:", "  sudo_: { values:"],
  ['B-105', 'guard', "  time: { values: ['-f'", "  time_: { values: ['-f'"],
  ['B-106', 'guard', "        takesNext = c === w.length - 1;", "        takesNext = false;"],
  ['B-107', 'guard', "if ((prog === 'sudo' || prog === 'doas') && rest.some(", "if (false && rest.some("],
  ['B-109', 'guard', "  return /(?<!\\|)\\|(?!\\|)/.test(work.text || '');", "  return false;"],
  ['B-110', 'guard', "|| (/^(?:perl|ruby)$/.test(prog) && /\\b(?:system|exec\\w*|", "|| (false && /\\b(?:system|exec\\w*|"],
  ['B-111', 'guard', "/^(?:perl|ruby|php)$/.test(prog) && (code.includes('`')", "/^(?:perl|ruby)$/.test(prog) && (code.includes('`')"],
  ['B-112', 'guard', "|\\b(?:invoke-cimmethod|icim|invoke-wmimethod|iwmi)\\b", ""],
  ['B-113', 'guard', "|win32_process", ""],
  ['B-117', 'guard', "|\\.start\\s*\\(", ""],
  ['B-121', 'guard', "if (mode === 'bash' && /\\bBASH_ALIASES\\b/.test(script))", "if (false)"],
  ['B-122', 'guard', "if (restKind(k) !== WORD_LITERAL && (eq <= 0 || /[$`*?[{]/.test(name))) return", "if (false) return"],
  ['B-123', 'guard', ".map((k, n) => (n ? k : k & ~WORD_PS_EXPRESSION))", ""],
  // Review run 3 and the second security re-read. The static-member check for a type the guard does
  // not allow is not here: in any form PowerShell reads, that type is also a type literal, refused first.
  // B-108 became B-144 (the same check, rewritten). B-114, B-115, B-116 and B-118 were dropped: the
  // process-start alternatives they disabled are now also refused by the .NET type allowlist (B-155),
  // a second layer, so no attack case can fail with only one of them disabled.
  ["B-125", 'guard', "if (facts.fed.has(source) || facts.stdin.has(source) || callHasPipe(work)) {\n        return unreadable('`cmd` reading", "if (false) {\n        return unreadable('`cmd` reading"],
  ["B-126", 'guard', "const STDIN_PATH = /^(?:-|\\/+(?:dev|proc)(?:\\/|$))/;", "const STDIN_PATH = /^-$/;"],
  ["B-127", 'guard', "if (fileAt !== -1) return STDIN_PATH.test(rest[fileAt + 1] ?? '-') ? shellStdin(prog, source, depth, work) : null;", "if (fileAt !== -1) return null;"],
  ["B-130", 'guard', "if (rest[j] !== 'push' && GIT_CONFIG_FILE_ENV.test(text)) return", "if (false) return"],
  ["B-132", 'guard', "      if (!opt) continue;\n      if (eq > 0) r =", "      if (!opt || true) continue;\n      if (eq > 0) r ="],
  ["B-133", 'guard', "if (args.slice(1).some((a, n) => argKind(n + 1) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return", "if (false) return"],
  ["B-134", 'guard', "if (sub === 'bisect' && args[0] === 'run') {", "if (false) {"],
  ["B-135", 'guard', "if (cmd.some((a, n) => argKind(start + n) & (WORD_EXPANSION | WORD_QUOTED_EXPANSION))) return", "if (false) return"],
  ["B-136", 'guard', "if (sub === 'submodule') {", "if (false) {"],
  ["B-137", 'guard', "if (sub === 'config') {", "if (false) {"],
  ["B-138", 'guard', "if (argKind(plain[at]) !== WORD_LITERAL) return unreadable('a `git config` key", "if (false) return unreadable('a `git config` key"],
  ["B-139", 'guard', "if (kind !== WORD_LITERAL) return unreadable(`a command line for", "if (false) return unreadable(`a command line for"],
  ["B-140", 'guard', "if (sub === 'push' && rest.slice(j + 1).some((a) => /^--(?:receive-pack|exec)(?:=|$)|ext::/i.test(a))) {", "if (false) {"],
  ["B-141", 'guard', "for (const m of interpreterModules(prog, rest, restKind)) {", "for (const m of []) {"],
  ["B-142", 'guard', "|readpipe|", "|"],
  ["B-143", 'guard', "|Open3|IPC|PTY|", "|Open3|"],
  ["B-144", 'guard', "if (variableProgramHit(rest.slice(k + 1).map(String), depth, mode, work)) {", "if (false) {"],
  ["B-145", 'guard', "if (/\\s/.test(word)) {", "if (false) {"],
  ["B-146", 'guard', "  chroot: { values: ['--userspec', '--groups'], before: 1 },\n", ""],
  ["B-147", 'guard', "  taskset: { values: [], before: 1 },\n", ""],
  ["B-148", 'guard', "|^\\d(?![^\\\\/]*[\\\\/])/.test(words[i])", "|^\\d/.test(words[i])"],
  ["B-149", 'guard', "if (prog === 'wget' && /(?:^|\\s)", "if (false && /(?:^|\\s)"],
  ["B-150", 'guard', "if (prog === 'curl' && !rest.some((w) =>", "if (false && !rest.some((w) =>"],
  ["B-151", 'guard', "if (/(?:^|[^\\w])(?:env:)?(?:CURL_HOME|WGETRC|SYSTEM_WGETRC)", "if (false && /(?:^|[^\\w])(?:env:)?(?:CURL_HOME|WGETRC|SYSTEM_WGETRC)"],
  ["B-152", 'guard', "if (/\\b(?:alias|function)\\s*:(?!:)/i.test(script)) return", "if (false) return"],
  ["B-153", 'guard', "if (depth === 0 && TOKEN_ENV.test(script)) return TOKEN_HIT;", ""],
  ["B-154", 'guard', "if (!m[1] || !psSafeType(m[2])) return 'PowerShell that converts", "if (false) return 'PowerShell that converts"],
  ["B-155", 'guard', "if (!psSafeType(m[2].replace(/`/g, ''))) return", "if (false) return"],
  ["B-156", 'guard', "if (code[j] !== ']') return 'PowerShell that calls a static member of a computed type';", "if (code[j] !== ']') continue;"],
  ["B-157", 'guard', "if (/(?<=[\\w)\\]])\\.[$'\"‘’‚‛“”„(]/.test(code)) return", "if (false) return"],
  ["B-158", 'guard', "if (/-com/i.test(m[1]) || !/^[A-Za-z_][\\w.]*$/.test(m[2]) || !psSafeType(m[2])) return", "if (false) return"],
  ["B-159", 'guard', "if (/\\b(?:get-wmiobject|gwmi|get-cimclass|gcls)\\b/i.test(code)) return", "if (false) return"],
  ["B-160", 'guard', "const literal = single && PS_QUOTED_GROUP.test(inner);", "const literal = false;"],
  ["B-162", 'guard', "if (i >= words.length) return envPrints ? TOKEN_HIT : null;", "if (i >= words.length) return null;"],
  ["B-163", 'guard', "    && rest.every((w) => w.startsWith('-')) && (prog !== 'declare'", "    && false && (prog !== 'declare'"],
  ["B-164", 'guard', "if (mode === 'bash' && prog === 'set' && rest.length === 0) return TOKEN_HIT;", ""],
  ["B-165", 'guard', "if (/(?<![$\\w])env:(?![\\w{])|(?<![$\\w])env:\\w*[*?[]|getenvironmentvariables/i.test(script)) return TOKEN_HIT;", ""],
  ["B-161", 'guard', "    if (dotNet) return unreadable(dotNet);", ""],
  ["B-166", 'guard', "    if (why) return unreadable(why);\n  }\n  // A directory change", "    if (why) return null;\n  }\n  // A directory change"],
  ["B-170", 'guard', "|getfield|assembly|generictypearguments|", "|getfield|generictypearguments|"],
  ["B-171", 'guard', "(?:invoke\\w*|createinstance|start|addscript|dynamicinvoke)\\b/i.test(script)) return", "(?:invoke\\w*|createinstance|start|addscript|dynamicinvoke)\\b/i.test('')) return"],
  ["B-172", 'guard', "  grep: ['-O', '--open-files-in-pager'], 'send-email'", "  grep: [], 'send-email'"],
  ["B-173", 'guard', "      if (!GIT_SAFE_KEY.test(key) && !/^[^=]*=$/.test(value)) return unreadable(", "      if (false) return unreadable("],
  ["B-174", 'guard', "  'if', 'while', 'until', '!', '{', '}', 'coproc',", "  'if', 'while', 'until', '!', '{', '}',"],
  ["B-175", 'guard', "    if (facts.fed.has(source) || facts.stdin.has(source) || callHasPipe(work)) return unreadable('`cmd /k` reading", "    if (false) return unreadable('`cmd /k` reading"],
  ["B-176", 'guard', "&& !GIT_SAFE_KEY.test(value.split('=')[0]) && !(rest[k] === '-c' && /^[^=]*=$/.test(value))) return", "&& false) return"],
  ["B-177", 'guard', "      if (assign[1]) return true;", "      if (false) return true;"],
  ["B-178", 'guard', "      if (!/^(['\"]?)(?:[\\w./:-]|\\\\(?=[\\w.]))*\\1(?=[\\s;&|)]|$)/.test(after.slice(assign[0].length))) return true;", ""],
  ["B-179", 'guard', "      || /(?:^|\\s)-v\\s*$/.test(statement)) return true;", "      || false) return true;"],
  ["B-180", 'guard', "  if (/ext::/i.test(text)) return 'a git `ext::` address, which runs a command';", ""],
  ["B-181", 'guard', "  if (gitParametersNotAlias(text)) return 'git settings given as environment variables in the same call';", "  if (false) return 'git settings given as environment variables in the same call';"],
  ["B-182", 'guard', "  if (GIT_HOME_ENV.test(text)) return", "  if (false) return"],
  ["B-183", 'guard', "  if (GIT_FILE_NAMES.test(text) && FILE_WRITES.test(writes)) return 'a git settings file or folder written in the same call as a git command';", "  if (false) return 'a git settings file or folder written in the same call as a git command';"],
  ["B-184", 'guard', "        if (c + 1 < a.length) r = check(a.slice(c + 1), argKind(k));", "        if (c > 1) break;\n        if (c + 1 < a.length) r = check(a.slice(c + 1), argKind(k));"],
  ["B-185", 'guard', "        if (/^-[A-Za-z]*s/.test(w)) return shellStdin(prog, source, depth, work);", ""],
  ["B-186", 'guard', "  if (interactive && (stdin !== undefined || readsPipe)) {", "  if (false) {"],
  ["B-187", 'guard', "/^(?:code|pdb|idlelib|IPython|ptpython|bpython|asyncio)\\b/", "/^$/"],
  ["B-189", 'guard', "if (/\\s/.test(word)) {\n        const hit = scanCommand(word, depth + 1, 'bash', work);\n        if (hit && (!String(hit).startsWith(`${UNREADABLE}:`) || UNREADABLE_PROGRAM.test(String(hit)))) {", "if (/\\s/.test(word)) {\n        const hit = scanCommand(word, depth + 1, 'bash', work);\n        if (hit && !String(hit).startsWith(`${UNREADABLE}:`)) {"],
  ["B-190", 'guard', "          hits.push(unreadable('a command line with `^` or `%`, which cmd rewrites'));", ""],
  ["B-191", 'guard', "return 'PowerShell that uses its own engine objects';", "return null;"],
  ["B-192", 'guard', "return 'PowerShell that calls a method by name through .ForEach or .Where';", "return null;"],
  ["B-194", 'guard', "|\\benviron\\s*\\.\\s*get\\s*\\(\\s*['\"]?|", "|"],
  ["B-195", 'guard', "|\\b(?:declare|typeset|readonly|local|export)(?:\\s+-\\w+)*\\s+)(?:GH_TOKEN", ")(?:GH_TOKEN"],
  ["B-196", 'guard', "const TOKEN_ENV = /(?:\\$\\{?|\\b(?:env|printenv|getenv|environ|GetEnvironmentVariable|ENV)\\W{1,4}|\\benviron\\s*\\.\\s*get\\s*\\(\\s*['\"]?|\\b(?:declare|typeset|readonly|local|export)(?:\\s+-\\w+)*\\s+)(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\\b|\\bGIT_TRACE_REDACT['\"]?\\s*=\\s*(?:['\"]{2}|['\"]?(?:0+|false|no|off)\\b|(?=[\\s;&|]|$))/i;", "const TOKEN_ENV = /(?:\\$\\{?|\\b(?:env|printenv|getenv|environ|GetEnvironmentVariable|ENV)\\W{1,4}|\\benviron\\s*\\.\\s*get\\s*\\(\\s*['\"]?|\\b(?:declare|typeset|readonly|local|export)(?:\\s+-\\w+)*\\s+)(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\\b|\\bGIT_TRACE_REDACT['\"]?\\s*=\\s*(?:['\"]{2}|['\"]?(?:0|false|no|off)\\b|(?=[\\s;&|]|$))/i;"],
  ["B-197", 'guard', "  return values.every((value) => psPathOk(value, script, depth + 1));", "  return true;"],
  ["B-198", 'guard', "    if (PS_LOCATION.has(prog) && !PS_WRITER_WORDS.test(work.text || '')) return null;", "    if (PS_LOCATION.has(prog)) return null;"],
  ["B-199", 'guard', "|difftool\\.|mergetool\\.|trailer\\.|core\\.alternaterefscommand$|", "|difftool\\.|mergetool\\.|core\\.alternaterefscommand$|"],
  ["B-200", 'guard', "SSH_ASKPASS|LESSOPEN|LESSCLOSE)(?![\\w])/gi;", "SSH_ASKPASS|LESSOPEN|LESSCLOSE)(?![\\w])/g;"],
  ["B-201", 'guard', "LESSOPEN|LESSCLOSE)(?![\\w])/gi;", "LESSCLOSE)(?![\\w])/gi;"],
  ["B-202", 'guard', "  if (!v || /^(?:env|args|input|_)$/i.test(v[1])) return false;", "  if (!v || /^(?:env|_)$/i.test(v[1])) return false;"],
  ["B-203", 'guard', "  if (CODE_WEB.test(code) && CODE_ENV.test(code)) return", "  if (false) return"],
  ["B-204", 'guard', "    if (m[1].startsWith('${') && /^:?=/.test(after)) return true;", "    if (m[1].startsWith('${') && /^:?=/.test(after)) continue;"],
  ["B-205", 'guard', "      if (!new RegExp(`^=[\\\\w./:-]*${before}(?=[\\\\s;&|)]|$)`).test(after)) return true;", "      if (!new RegExp(`^=[\\\\w./:-]*${before}(?=[\\\\s;&|)]|$)`).test(after)) {}"],
  ["B-206", 'guard', "    if (/(?:^|[\\s;&|(])set\\s+(?:-\\w*a\\w*|-o\\s+allexport)\\b/.test(text)) return true;", "    if (/(?:^|[\\s;&|(])set\\s+(?:-\\w*a\\w*|-o\\s+allexport)\\b/.test(text)) {}"],
  ["B-207", 'guard', "    if (/^\\s*(?:\\w+=\\S*\\s+)*(?:(?:builtin|command)\\s+)?(?:export|read|declare|typeset|local|readonly|mapfile|readarray|getopts|for|select|set-item|si|new-item|ni|set-content|sc|copy-item|cpi|rename-item|rni|move-item|mi|set-variable|sv|new-variable|nv)\\b/i.test(statement)", "    if (/^\\s*(?:\\w+=\\S*\\s+)*(?:(?:builtin|command)\\s+)?(?:export|read|declare|typeset|local|readonly|mapfile|readarray|getopts|set-item|si|new-item|ni|set-content|sc|copy-item|cpi|rename-item|rni|move-item|mi|set-variable|sv|new-variable|nv)\\b/i.test(statement)"],
  ["B-208", 'guard', "    if (/^\\s*(?:\\w+=\\S*\\s+)*(?:(?:builtin|command)\\s+)?(?:export|read|declare|typeset|local|readonly|mapfile|readarray|getopts|for|select|set-item|si|new-item|ni|set-content|sc|copy-item|cpi|rename-item|rni|move-item|mi|set-variable|sv|new-variable|nv)\\b/i.test(statement)", "    if (/^\\s*(?:export|read|declare|typeset|local|readonly|mapfile|readarray|getopts|for|select|set-item|si|new-item|ni|set-content|sc|copy-item|cpi|rename-item|rni|move-item|mi|set-variable|sv|new-variable|nv)\\b/i.test(statement)"],
  ["B-209", 'guard', "  if (/setenvironmentvariable\\s*\\(\\s*(?!['\"‘’“”][\\w]+['\"‘’“”]\\s*,)/i.test(text)) return true;", "  if (/setenvironmentvariable\\s*\\(\\s*(?!['\"‘’“”][\\w]+['\"‘’“”]\\s*,)/i.test(text)) {}"],
  ["B-210", 'guard', "    const bad = gitUnsafeSetting(globalArgs);", "    const bad = null;"],
  ["B-211", 'guard', "  const longOpt = (flag) => flag.length >= 3 && opts.find((o) => o.startsWith('--') && o.startsWith(flag));", "  const longOpt = (flag) => flag.length >= 5 && opts.find((o) => o.startsWith('--') && o.startsWith(flag));"],
  ["B-212", 'guard', "      const c = !a.startsWith('--') && /^-[A-Za-z]/.test(a) ? a.indexOf('c') : -1;", "      const c = !a.startsWith('--') && /^-[A-Za-z]/.test(a) ? -1 : -1;"],
  ["B-213", 'guard', "      const long = a.startsWith('--') && a.length >= 4 && '--config'.startsWith(eq > 0 ? a.slice(0, eq) : a);", "      const long = a.startsWith('--') && a === '--config' && a.length >= 4 && '--config'.startsWith(eq > 0 ? a.slice(0, eq) : a);"],
  ["B-214", 'guard', "      work.aliasNames = new Set([...(saved || []), ...definedAliasNames(rest.slice(0, j), [])]);", "      work.aliasNames = new Set([...(saved || [])]);"],
  ["B-215", 'guard', "        if (/^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/.test(w)) k++;", "        if (/^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/.test(w)) {}"],
  ["B-216", 'guard', "      // Every word is read, not only the options before the first plain word: an option's value\n", "      if (!w.startsWith('-')) break;\n"],
  ["B-217", 'guard', "    if (values && values.test(rest[k])) k++;", "    if (values && values.test(rest[k])) {}"],
  ["B-218", 'guard', "      return unreadable('`python` with PYTHONINSPECT, which reads code from its input');", "      {}"],
  ["B-219", 'guard', "        if (!(kind & WORD_QUOTED_EXPANSION) || !/\\s/.test(word)) continue;", "        continue;"],
  ["B-220", 'guard', "        } else if (cmdRewrittenProgram(word)) {", "        } else if (false) {"],
  ["B-231", 'guard', "  for (const part of String(line).split(/[&|()\\n]/)) {", "  for (const part of [String(line)]) {"],
  ["B-232", 'guard', "  const writes = text.replace(/\\d?>&\\d|\\d?>>?[ \\t]*(?:\\/dev\\/null|\\$null|nul)\\b/gi, '');", "  const writes = text.replace(/\\d?>&\\d|\\d?>>?[ \\t]*(?:\\/dev\\/null|\\$null|nul)\\b|2>>?[ \\t]*\\S+/gi, '');"],
  ["B-221", 'guard', "  const named = first !== undefined && (GH_COMMANDS.has(first) || GIT_COMMANDS.has(first)) && tail.some((w) => /[$`]/.test(w));", "  const named = false && (GH_COMMANDS.has(first) || GIT_COMMANDS.has(first)) && tail.some((w) => /[$`]/.test(w));"],
  ["B-222", 'guard', "  if (/\\bexecutioncontext\\b|\\$\\{?(?:host\\s*\\.\\s*runspace)\\b|\\$\\{?host\\s*\\.\\s*(?:runspace|ui\\s*\\.\\s*rawui\\s*\\.\\s*\\w+\\s*\\()/i.test(code)) return 'PowerShell that uses its own engine objects';", "  if (/\\$\\{?(?:host\\s*\\.\\s*runspace)\\b|\\$\\{?host\\s*\\.\\s*(?:runspace|ui\\s*\\.\\s*rawui\\s*\\.\\s*\\w+\\s*\\()/i.test(code)) return 'PowerShell that uses its own engine objects';"],
  ["B-223", 'guard', "    return 'PowerShell that calls a method by name through ForEach-Object';", "    continue;"],
  ["B-224", 'guard', "    if (!/-psp\\w*[ \\t:]+['\"]?filesystem['\"]?(?:\\s|$)/i.test(m[1]) && !/^\\s+\\S+\\s+['\"]?filesystem['\"]?(?:\\s|$)/i.test(m[1])) return 'PowerShell that maps a drive for a provider other than the file system';", "    if (!/-psp\\w*[ \\t:]+['\"]?filesystem['\"]?(?:\\s|$)/i.test(m[1]) && !/^\\s+\\S+\\s+['\"]?filesystem['\"]?(?:\\s|$)/i.test(m[1])) void 'PowerShell that maps a drive for a provider other than the file system';"],
  ["B-225", 'guard', "const PS_PATH_OPTS = { test: (w) => { const x = String(w).toLowerCase(); return x.length >= 3 && PS_PATH_NAMES.some((n) => n.startsWith(x)) || x === '-lp'; } };", "const PS_PATH_OPTS = { test: (w) => { const x = String(w).toLowerCase(); return x.length >= 3 && PS_PATH_NAMES.includes(x) || x === '-lp'; } };"],
  ["B-226", 'guard', "  if (new RegExp(`\\\\$\\\\{?(?:script|global|local|private|using|variable):${name}\\\\b|\\\\$[\\\\w:]+\\\\s*,\\\\s*(?:\\\\$[\\\\w:]+\\\\s*,\\\\s*)*\\\\$${name}\\\\b|\\\\$${name}\\\\s*,\\\\s*\\\\$|(?:get-variable|gv)\\\\b[^;\\\\n]*\\\\b${name}\\\\b`, 'i').test(script)) return false;", "  if (new RegExp(`\\\\$\\\\{?(?:script|global|local|private|using|variable):${name}\\\\b|\\\\$[\\\\w:]+\\\\s*,\\\\s*(?:\\\\$[\\\\w:]+\\\\s*,\\\\s*)*\\\\$${name}\\\\b|\\\\$${name}\\\\s*,\\\\s*\\\\$|(?:get-variable|gv)\\\\b[^;\\\\n]*\\\\b${name}\\\\b`, 'i').test(script)) {}"],
  ["B-227", 'guard', "    return /^\\s*(?:get-childitem|gci|ls|dir|get-item|gi)\\b[^$()|;\\n]*\\|/i.test(script) && (script.match(/\\|/g) || []).length <= 3;", "    return true || /^\\s*(?:get-childitem|gci|ls|dir|get-item|gi)\\b[^$()|;\\n]*\\|/i.test(script) && (script.match(/\\|/g) || []).length <= 3;"],
  ["B-228", 'guard', "  if (depth === 0 && /getenvironmentvariable\\s*\\(\\s*(?!['\"‘’“”][\\w]+['\"‘’“”]\\s*[,)])/i.test(script)) return TOKEN_HIT;", "  if (depth === 0 && /getenvironmentvariable\\s*\\(\\s*(?!['\"‘’“”][\\w]+['\"‘’“”]\\s*[,)])/i.test(script)) {}"],
  ["B-229", 'guard', "const CODE_ENV = /\\b(?:environ|getenv|ENV\\s*[\\[.(]|process\\s*\\.\\s*env|Deno\\s*\\.\\s*env|Bun\\s*\\.\\s*env|%ENV|\\$ENV\\b|\\$_ENV|\\$_SERVER|os\\.Getenv|System\\.getenv|\\bprocess\\b|\\benv\\b)/i;", "const CODE_ENV = /\\b(?:environ|getenv|ENV\\s*[\\[.(]|process\\s*\\.\\s*env|Deno\\s*\\.\\s*env|Bun\\s*\\.\\s*env|%ENV|\\$ENV\\b|\\$_ENV|\\$_SERVER|os\\.Getenv|System\\.getenv)/i;"],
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
