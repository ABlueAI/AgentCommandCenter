'use strict';
// Run: node app/opening-prompt.test.js
//
// Issue #341: the command builder guards its own opening-prompt splice. The rule lives in
// opening-prompt.js and is shared by pty-start's check; these tests drive the module and the REAL
// buildAgentCommand from main.js (sliced and run in a sandboxed context, as fence-launch-flags does).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  OPENING_PROMPT_RE, MAX_OPENING_PROMPT, INVALID_OPENING_PROMPT, isSafeOpeningPrompt, openingPromptArg,
} = require('./opening-prompt');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function throwsInvalid(fn) {
  try { fn(); return false; } catch (error) { return error instanceof Error && error.message === INVALID_OPENING_PROMPT; }
}

// ---- the rule -----------------------------------------------------------------------------------
const SAFE = ['Review the report.md file', 'a', 'Read page-request.json, then write report.md: (short) /tmp ok?', "It's fine!"];
// Each would end the double-quoted -Command argument or expand inside it, or is not a plain string.
const UNSAFE = [
  'say "hi"', 'cost $env:GEMINI_API_KEY', 'tick `n', 'a; Remove-Item x', 'a & b', 'a | b', 'a\nb', 'a\rb',
  'a\0b', ' leading space', '-flag first', '$(whoami)', 'a > out.txt', 'café', 'a“quote', '"',
  'x'.repeat(MAX_OPENING_PROMPT + 1),
];
for (const prompt of SAFE) assert(isSafeOpeningPrompt(prompt), `safe: ${JSON.stringify(prompt)}`);
for (const prompt of UNSAFE) assert(!isSafeOpeningPrompt(prompt), `refused: ${JSON.stringify(prompt.slice(0, 40))}`);
for (const value of [null, 0, 1, false, true, {}, ['a'], new String('a')]) {
  assert(!isSafeOpeningPrompt(value), `refused non-string: ${Object.prototype.toString.call(value)}`);
}
assert(isSafeOpeningPrompt(undefined) && isSafeOpeningPrompt(''), 'no prompt (undefined or empty) is allowed');
assert(isSafeOpeningPrompt('x'.repeat(MAX_OPENING_PROMPT)), 'a prompt at the length cap is allowed');
assert(MAX_OPENING_PROMPT === 4096, 'the cap matches the classifier\'s 4096');

assert(openingPromptArg(undefined) === '' && openingPromptArg('') === '', 'no prompt adds nothing to the command');
assert(openingPromptArg('Review it') === ' "Review it"', 'a safe prompt becomes one double-quoted argument');
for (const prompt of UNSAFE) assert(throwsInvalid(() => openingPromptArg(prompt)), `openingPromptArg throws ${INVALID_OPENING_PROMPT}: ${JSON.stringify(prompt.slice(0, 40))}`);
assert(throwsInvalid(() => openingPromptArg(null)), 'openingPromptArg throws on null');

// ---- pty-start and the builder share this one rule --------------------------------------------
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').split('\r\n').join('\n');
assert(main.includes("require('./opening-prompt')"), 'main.js loads the shared rule');
assert(!main.includes("/^[A-Za-z0-9][A-Za-z0-9 .,/!?_:()'-]*$/"), 'main.js keeps no private copy of the allowlist');
const handlerStart = main.indexOf("ipcMain.handle('pty-start'");
const handler = main.slice(handlerStart, main.indexOf("ipcMain.on('pty-write'", handlerStart));
const checkAt = handler.indexOf('if (!isSafeOpeningPrompt(opts.initialPrompt)) return refuse(INVALID_OPENING_PROMPT);');
assert(checkAt !== -1, 'pty-start refuses an unsafe prompt through the shared rule');
assert(checkAt < handler.indexOf('prepareAdmissionPaneLaunch('), 'and does so before the admission claim');
const buildAt = handler.indexOf('buildAgentCommand(opts, launch');
const catchBlock = handler.slice(buildAt, handler.indexOf("if (run) args.push('-Command', run);", buildAt));
assert(/\} catch \(error\) \{[\s\S]*closeAfterFailedSpawn\(admissionBudget, id, admissionLaunch\);[\s\S]*return refuse\(/.test(catchBlock),
  'a builder refusal hands back the admission claim and refuses visibly (never a plain shell)');
assert(catchBlock.indexOf('closeAfterFailedSpawn') < catchBlock.indexOf('return refuse('), 'the claim goes back before the refusal returns');
assert(handler.indexOf('paneStatus.enrollPane(id)') > handler.indexOf("if (run) args.push('-Command', run);"),
  'nothing is enrolled before the command is built, so the refusal has nothing else to undo');

// ---- the real builder ---------------------------------------------------------------------------
const bStart = main.indexOf('function buildAgentCommand(');
const bEnd = main.indexOf('// Video-scout: download a video', bStart);
assert(bStart !== -1 && bEnd > bStart, 'the command builder is present');
const builderSrc = main.slice(bStart, bEnd);
assert(!builderSrc.includes("' \"' + initialPrompt"), 'the builder no longer splices the raw prompt itself');
assert((builderSrc.match(/initialPrompt/g) || []).length === 2, 'the builder reads initialPrompt only in its parameters and through openingPromptArg');
const rawBuild = vm.runInNewContext(builderSrc + '\nbuildAgentCommand;', {
  connectorLaunch: require('./connector-launch'),
  sessionMemoryMod: require('./session-memory'),
  ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG',
  ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
  AGENT_CMD: { claude: 'claude' },
  VALID_ROLES: new Set(['reviewer', 'builder', 'web-scout']),
  VALID_MODELS: new Set(),
  VALID_EFFORTS: new Set(),
  CLI_DENIED_TOOLS: [],
  fencedAllowedTools: require('./role-fence-policy').fencedAllowedTools,
  pageReaderMod: { ROLE: 'page-reader' },
  authorityArgs: () => '',
  safePhraseMod: require('./composer/safe-phrase'),
  webScoutFenceLogPrefix: () => '',
  openingPromptArg,
});
// S96: pty-start hands every Claude launch an apps-off definition (main.js appsOffDefinition).
const OFF_DEF = { ok: true, roleArg: null, settingsArg: 'apps-off', appsOff: true, appsOffFlags: ['--strict-mcp-config'] };
const OFF = ' --strict-mcp-config --settings $env:MAKO_LAUNCH_ROLE_SETTINGS';
const build = (opts, l, webFetch, sessionId, resume, definition = OFF_DEF) => rawBuild(opts, l, webFetch, sessionId, resume, definition);
const launch = { kind: 'role', role: 'reviewer', fenced: false };
// S79: every Claude pane denies the safe-phrase hash file; with no authority level, that list comes
// before --agent, so it can't swallow the opening prompt.
const DENY = " --disallowedTools 'Read(//**/mako-safe-phrase.json),Edit(//**/mako-safe-phrase.json)'";
assert(build({ initialPrompt: 'Review the report.md file' }, launch) === 'claude' + DENY + ' --agent reviewer "Review the report.md file"' + OFF,
  'a safe prompt reaches the command as one quoted argument');
assert(build({}, launch) === 'claude' + DENY + ' --agent reviewer' + OFF, 'no prompt adds nothing');
assert(build({ initialPrompt: '' }, launch) === 'claude' + DENY + ' --agent reviewer' + OFF, 'an empty prompt adds nothing');
for (const prompt of UNSAFE) {
  assert(throwsInvalid(() => build({ initialPrompt: prompt }, launch)),
    `the builder itself refuses ${JSON.stringify(prompt.slice(0, 40))} even without pty-start's check`);
}
assert(throwsInvalid(() => build({ initialPrompt: 'a"; calc; "' }, launch, null, '00000000-0000-4000-8000-000000000000')),
  'a breakout prompt is refused before the session ID is appended');

assert(OPENING_PROMPT_RE.test('A') && !OPENING_PROMPT_RE.test(''), 'the exported pattern needs at least one character');

process.stdout.write(`\nopening-prompt: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
