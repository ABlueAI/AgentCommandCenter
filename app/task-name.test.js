'use strict';
// Run: node app/task-name.test.js
// Plain Node.js — no framework (matches video-scout-args.test.js). Proves the main-process task
// validator (the enforcement boundary) REFUSES traversal / injection / malformed names before any
// fs/git/spawn call, and still accepts every legitimate name unchanged (AUDIT-REPORT.md finding #4).

const {
  validBranchName, validateTask, MAX_TASK_LEN,
  validateDisplayName, validateTaskText, MAX_DISPLAY_NAME_LEN, MAX_TASK_TEXT_LEN, hasControlOrBidi, TASK_RE,
} = require('./task-name');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
const refused = (task, label) => {
  const r = validateTask(task);
  assert(r.ok === false && typeof r.error === 'string' && r.error.length > 0, `REFUSED (visible error): ${label}`);
};
const accepted = (task, label) => {
  const r = validateTask(task);
  assert(r.ok === true && r.task === task, `accepted unchanged: ${label}`);
};

// --- required refusal cases (verbatim from the work order) ----------------------------------------
refused('../../etc', 'path traversal ../../etc');
refused('a/b', 'forward-slash separator');
refused('a\\b', 'back-slash separator');
refused('..', 'bare ..');
refused('-flag', 'leading dash (git/CLI flag ambiguity)');
refused('\x00', 'NUL byte');
refused('a\x07b', 'control character (BEL)');
refused('a\tb', 'tab');
refused('a\nb', 'newline');
refused('x'.repeat(500), '500-char over-length string');
refused('', 'empty string');
refused('   ', 'whitespace-only');
refused(' lead', 'leading space');
refused('trail ', 'trailing space');
refused('has space', 'interior space (invalid in a git ref)');

// --- other hostile / malformed inputs -------------------------------------------------------------
refused(undefined, 'undefined');
refused(null, 'null');
refused(42, 'non-string number');
refused({}, 'object');
refused('<img src=x onerror=alert(1)>', 'HTML/XSS payload (< > = etc.)');
refused('a"b', 'double quote');
refused("a'b", 'single quote');
refused('a&b', 'ampersand');
refused('a;b', 'semicolon');
refused('a..b', 'embedded .. / dot');
refused('a.b', 'single dot (not in charset)');
refused('café', 'non-ASCII letter');
refused('_'.repeat(0) || '', 'empty (guard)');

// --- boundary on length ---------------------------------------------------------------------------
accepted('x'.repeat(MAX_TASK_LEN), `exactly MAX_TASK_LEN (${MAX_TASK_LEN}) chars`);
refused('x'.repeat(MAX_TASK_LEN + 1), 'one over MAX_TASK_LEN');

// --- case rule (M2): lowercase-only. Refuse mixed
//     case, never silently lowercase. -------------------------------------------------------------
refused('Task-1', 'mixed case (uppercase T) refuses');
refused('MixedCase', 'interior uppercase');
refused('ALLCAPS', 'all uppercase');
refused('CON', 'uppercase reserved name — refused by the lowercase rule (before the device-name check even runs)');

// --- Windows reserved DEVICE NAMES: the "<repo>-" prefix protects the worktree FOLDER, but NOT the
//     branch ref agent/<task> — git can't create .git/refs/heads/agent/con on Windows (verified:
//     `git branch agent/con` -> "cannot lock ref ... Invalid argument"). Reject the exact-match class.
refused('con', 'reserved device name CON — would break the branch ref agent/con on Windows');
refused('nul', 'reserved device name NUL');
refused('aux', 'reserved device name AUX');
refused('prn', 'reserved device name PRN');
refused('com1', 'reserved device name COM1');
refused('com9', 'reserved device name COM9');
refused('lpt1', 'reserved device name LPT1');
refused('lpt9', 'reserved device name LPT9');
// Only an EXACT device name is rejected — longer names that merely CONTAIN one are fine.
accepted('com', 'bare "com" is not a device name (a device name is com/lpt + one digit)');
accepted('console', '"console" contains "con" but is not the reserved name');
accepted('con-fig', '"con-fig" is not the bare reserved name');
accepted('com10', '"com10" is not a device name (only com0-9 are)');

// --- legitimate names pass unchanged (regression proof: identical path/branch as today) -----------
accepted('search-bar', 'renderer-produced kebab slug');
accepted('hotfix-login', 'kebab slug with two dashes');
accepted('fix123', 'letters + digits');
accepted('a', 'single char');
accepted('feature_x', 'underscore allowed');
accepted('9lives', 'leading digit allowed');
accepted('_scratch', 'leading underscore allowed');

// --- S73: the optional display name and task text (shown as text, never used in a path) ------------
for (const [fn, what, max] of [[validateDisplayName, 'name', MAX_DISPLAY_NAME_LEN], [validateTaskText, 'task text', MAX_TASK_TEXT_LEN]]) {
  const ok = (v, label) => { const r = fn(v); assert(r.ok === true && (r.name ?? r.taskText) === v, `${what} accepted exactly as typed: ${label}`); };
  const no = (v, label) => { const r = fn(v); assert(r.ok === false && typeof r.error === 'string' && r.error.length > 0, `${what} REFUSED (visible error): ${label}`); };
  ok('Search bar', 'plain words');
  ok('Fix "login" <b>now</b> & then', 'quotes, angle brackets and ampersand are kept (rendered as text)');
  ok('Café — naïve 日本', 'non-ASCII letters');
  ok('x'.repeat(max), `exactly ${max} characters`);
  no('x'.repeat(max + 1), `over ${max} characters`);
  no('', 'empty');
  no('   ', 'only spaces');
  no(' padded', 'a leading space (refused, never trimmed and accepted)');
  no('padded ', 'a trailing space');
  no('two\nlines', 'a newline');
  no('carriage\rreturn', 'a carriage return');
  no('tab\there', 'a tab');
  no('nul\x00', 'NUL');
  no('c1\x85', 'a C1 control');
  no('sep\u2028x', 'a line separator');
  no('rtl \u202e gnp.exe', 'a right-to-left override');
  no('iso \u2066x\u2069', 'a bidi isolate');
  no(42, 'a number');
  no(null, 'null');
}

{
  // S73: pull-request titles from GitHub are shown only when they hold none of these characters.
  const t = (v, want, label) => assert(hasControlOrBidi(v) === want, label);
  t('S73: Agent list', false, 'an ordinary title has none');
  t('  spaced  ', false, 'spaces are not control characters');
  t('a\nb', true, 'a line break is found');
  t('x\u202ey', true, 'a direction override is found');
  t('x\u0085y', true, 'a C1 control is found');
  t(null, false, 'not text: false');
}

for (const branch of ['main', 'feature/topic.v2', 'release/1.0', '@', 'fix/part_name']) {
  assert(validBranchName(branch), 'accepts branch ' + branch);
}
for (const branch of ['HEAD', '-topic', 'topic..draft', 'topic//draft', '/topic', 'topic/', 'topic.',
  'topic/.draft', 'topic.lock/draft', 'topic@{draft}', 'topic draft', 'topic:draft', 'x'.repeat(256), [], null]) {
  assert(!validBranchName(branch), 'refuses invalid branch input ' + JSON.stringify(branch));
}

async function testRendererLaunch() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const js = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
  const start = js.indexOf('async function createAgent()');
  const source = js.slice(start, js.lastIndexOf('boot();'));
  const calls = [];
  const alerts = [];
  const fences = [];
  const fields = { '#taskName': { value: 'Two words', focus() {} }, '#agentTaskText': { value: '' } };
  const state = { chosenRole: 'plain', chosenCli: 'codex', repo: 'fixture' };
  const context = vm.createContext({
    window: {}, $: (selector) => fields[selector] || null, state,
    // Declared above createAgent in app.js, so the sliced source needs them here.
    ROLES: { 'web-scout': { label: 'Web Scout', cli: 'claude', readOnly: false, needsWorktree: false } },
    videoSubmission: null, resetCreateAgentTiming: async () => {},
    // S19: createAgent's Pause all gate; off here, as when nothing is paused.
    pauseAll: null,
    // Worker F item 2: the New agent window's refusal line, cleared at each Create & Launch.
    showModalRefusal: () => {}, PAUSED_START_REFUSAL: '',
    cc: {
      tlogReset() {}, newAgent(req) { calls.push(req); return { ok: false }; },
      verifyFence(req) { fences.push(req); return { ok: false, error: 'fixture' }; },
    },
    alert(message) { alerts.push(message); }, closeModal() {}, appendLog() {}, refreshAgents() {},
    worktreeOk: (result) => result.ok,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'task-name.js'), 'utf8'), context);
  vm.runInContext(source, context);
  // S73: a worktree agent's typed text is an optional display name, sent exactly as typed (never
  // rewritten into a slug); main checks it and names the folder and branch with its own id.
  await vm.runInContext('createAgent()', context);
  assert(calls.length === 1 && alerts.length === 0
    && JSON.stringify(calls[0]) === JSON.stringify({ repo: 'fixture', provider: 'codex', name: 'Two words' }),
  `renderer sends a worktree agent's name unchanged and no task name (got ${JSON.stringify(calls)})`);
  // #330: a fenced-sandbox role still takes a task name, and a bad one is refused with its reason
  // instead of being changed, before the fence check.
  state.chosenRole = 'web-scout';
  await vm.runInContext('createAgent()', context);
  assert(calls.length === 1 && fences.length === 0 && alerts.length === 1 && /lowercase letters/.test(alerts[0]),
    'renderer refuses an invalid sandbox task name instead of changing it');
  fields['#taskName'].value = 'two_words';
  await vm.runInContext('createAgent()', context);
  assert(fences.length === 1 && fences[0].role === 'web-scout' && calls.length === 1,
    'renderer accepts a valid sandbox task name and goes on to the fence check');
}

// #281 L6: the worktree scripts can be run by hand, so each applies the same task-name rule itself.
// Pin their copies of the rule to TASK_RE and MAX_TASK_LEN, so the two can't drift apart.
{
  const fs = require('node:fs');
  const path = require('node:path');
  const scriptsDir = path.join(__dirname, '..', 'scripts');
  for (const name of ['new-agent.ps1', 'remove-agent.ps1']) {
    const text = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    // .NET's `$` also matches before a final newline, so the scripts end the pattern with `\z`.
    const psPattern = TASK_RE.source.replace(/\$$/, '\\z');
    assert(TASK_RE.source.endsWith('$') && text.includes(`$Task.Length -gt ${MAX_TASK_LEN} -or $Task -cnotmatch '${psPattern}'`),
      `${name} checks the task with TASK_RE (anchored with \\z) and MAX_TASK_LEN, case-sensitive, before Git runs`);
    assert(text.includes("$Task -cmatch '^(con|prn|aux|nul|com[0-9]|lpt[0-9])\\z'"),
      `${name} refuses the Windows device names validateTask refuses`);
  }
  // remove-agent.sh is gone: removing a worktree goes only through remove-agent.ps1's checks.
  assert(!fs.existsSync(path.join(scriptsDir, 'remove-agent.sh')),
    'scripts/remove-agent.sh stays removed (it skipped remove-agent.ps1\'s checks and had --force)');
  for (const name of ['new-agent.sh']) {
    const text = fs.readFileSync(path.join(scriptsDir, name), 'utf8');
    const chars = /task_chars='([^']*)'/.exec(text);
    const expected = 'abcdefghijklmnopqrstuvwxyz0123456789_';
    assert(chars && chars[1] === expected && TASK_RE.source === '^[a-z0-9_][a-z0-9_-]*$'
      && text.includes('"${#task}" -gt ' + MAX_TASK_LEN)
      && text.includes('[[ "$task" =~ ^[${task_chars}][${task_chars}-]*$ ]]')
      && text.includes('con|prn|aux|nul|com[0-9]|lpt[0-9])'),
    `${name} checks the task with the same characters, length and device names as validateTask`);
  }
}

testRendererLaunch().catch((error) => {
  assert(false, 'renderer launch validation failed: ' + error.message);
}).finally(() => {
  process.stdout.write(`\n${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
});
