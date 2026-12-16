'use strict';
// Run: node app/fence-reader-break-it.test.js
//
// Issue #684: a break-it check for app/fence-reader-attacks.test.js. For each refusal and each
// fail-closed branch below, it copies the two files under test into a temporary folder, disables that
// one branch, and runs the attack suite against the copy, which must then fail. A control run on
// unchanged copies must pass, and so must the friction suite. Each search text must occur exactly
// once, so a refactor that moves a branch fails this file until the list is updated.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const SOURCES = {
  fence: path.join(REPO, 'scripts', 'hooks', 'fence-write.js'),
  page: path.join(__dirname, 'page-reader.js'),
};
const NAMES = { fence: 'fence-write.js', page: 'page-reader.js' };

// [id, file, search, replacement]
const MUTATIONS = [
  // fence-write.js.
  ['F-01', 'fence', '  if (unexpandedPath(target)) refuse(PATH_FORM_REFUSAL_MESSAGE);', ''],
  ['F-02', 'fence', "  return text.startsWith('~')\n", '  return false\n'],
  ['F-03', 'fence', '    || /\\$(?:\\{|\\(|env:)/i.test(text)\n', ''],
  ['F-16', 'fence', '    || /(?:^|[\\\\/])[.\'"]*\\$[A-Za-z_]/.test(text)\n', ''],
  ['F-17', 'fence', '[.\'"]*\\$[A-Za-z_]', '\\$[A-Za-z_]'],
  ['F-04', 'fence', '    || /%[A-Za-z_][^%\\\\/]*%/.test(text)\n', ''],
  ['F-05', 'fence', '    || /^[A-Za-z][A-Za-z0-9+.-]+:\\/\\//.test(text)\n', ''],
  ['F-06', 'fence', '    || value !== value.trimStart()\n', ''],
  ['F-15', 'fence', "    || (process.platform !== 'win32' && value !== value.trimEnd());", '    ;', 'posix'],
  // page-reader.js.
  ['F-07', 'page', '    if (hostRefusal(address)) return { ok: false, reason: REASON.RESOLVES_LOCAL };', ''],
  ['F-08', 'page', "  if (!Array.isArray(answers) || answers.length === 0) return { ok: false, reason: REASON.UNRESOLVED, cause: 'NO_ADDRESS' };", '  if (!Array.isArray(answers)) answers = [];'],
  ['F-09', 'page', "    if (!address || !ipaddr.isValid(address)) return { ok: false, reason: REASON.UNRESOLVED, cause: 'BAD_ANSWER' };", '    if (!address || !ipaddr.isValid(address)) continue;'],
  ['F-10', 'page', '    return { ok: false, reason: REASON.UNRESOLVED, cause: code };\n  } finally {', '    answers = [{ address: \'93.184.215.14\' }];\n  } finally {'],
  ['F-11', 'page', "', MAP * ~NOTFOUND'", "''"],
  ['F-12', 'page', ", '--no-proxy-server', ", ', '],
  ['F-13', 'page', ", '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']", ']'],
  ['F-14', 'page', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address) || hostRefusal(p.address)) {', '  if (typeof p.address !== \'string\' || !ipaddr.isValid(p.address)) {'],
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
const work = fs.mkdtempSync(path.join(__dirname, '.fence-reader-break-it-'));
process.once('exit', () => fs.rmSync(work, { recursive: true, force: true }));

function writeCopies(mutated) {
  for (const [k, name] of Object.entries(NAMES)) fs.writeFileSync(path.join(work, name), mutated[k] ?? original[k]);
}
function run(suite) {
  return spawnSync(process.execPath, [path.join(__dirname, suite)], {
    encoding: 'utf8', timeout: 240000, env: { ...process.env, MAKO_FENCE_READER_UNDER_TEST: work },
  });
}

writeCopies({});
const control = run('fence-reader-attacks.test.js');
assert(control.status === 0, `control: the attack suite passes on unchanged copies (${(control.stdout || '').trim()}${control.stderr ? ' ' + control.stderr.slice(0, 400) : ''})`);
const friction = run('fence-reader-friction.test.js');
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
  // A branch that only runs outside Windows is only checked there.
  if (only === 'posix' && process.platform === 'win32') continue;
  applicable++;
  writeCopies({ [file]: text.slice(0, at) + replacement + text.slice(at + search.length) });
  const r = run('fence-reader-attacks.test.js');
  // Caught means an attack case failed: the suite ran to its summary and reported a failure (a crash
  // or a syntax error in the mutated copy does not count).
  const summary = /fence-reader-attacks: (\d+) passed, (\d+) failed/.exec(r.stdout || '');
  const ok = r.status === 1 && summary !== null && Number(summary[2]) > 0 && /x FAIL: case A-/.test(r.stderr || '');
  if (ok) caught++;
  assert(ok, `${id}: an attack case fails with this branch disabled (exit ${r.status}, ${summary ? summary[0] : 'no summary'})`);
}

process.stdout.write(`(${caught} of ${applicable} mutations caught)\nfence-reader-break-it: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
