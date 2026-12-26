'use strict';
// Run: node app/launch-model-ids.test.js
//
// Issue #737: Claude Code's short model names now start newer models (on 2.1.355, `--model opus`
// ran claude-opus-5-6 and `--model sonnet` ran claude-sonnet-5-6), while AGENTS.md's model rule names
// Opus 5.5 and Sonnet 5.5. The launcher keeps the short names as its IPC words and passes the full
// names to `claude --model`. This drives the REAL buildAgentCommand from main.js with main.js's own
// VALID_MODELS and CLI_MODEL_IDS (sliced and run in a sandboxed context, as opening-prompt.test.js does).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
function constFromMain(name) {
  const m = new RegExp(`^const ${name} = ([^\\n]+);$`, 'm').exec(main);
  if (!m) throw new Error(`main.js declares no ${name} on one line`);
  return vm.runInNewContext(m[1]);
}
const VALID_MODELS = constFromMain('VALID_MODELS');
const CLI_MODEL_IDS = constFromMain('CLI_MODEL_IDS');

// ---- the table ----------------------------------------------------------------------------------
assert(CLI_MODEL_IDS.opus === 'claude-opus-5-5', 'opus launches as claude-opus-5-5 (the model rule\'s Opus 5.5)');
assert(CLI_MODEL_IDS.sonnet === 'claude-sonnet-5-5', 'sonnet launches as claude-sonnet-5-5 (the model rule\'s Sonnet 5.5)');
assert([...VALID_MODELS].every((m) => typeof CLI_MODEL_IDS[m] === 'string' && /^[a-z0-9-]+$/.test(CLI_MODEL_IDS[m])),
  'every launcher model has a CLI name of lower-case letters, digits and hyphens only (safe in the -Command string)');
assert(Object.keys(CLI_MODEL_IDS).every((m) => VALID_MODELS.has(m)), 'the table names no model the launcher refuses');
assert(Object.isFrozen(CLI_MODEL_IDS), 'the table is frozen');

// ---- the real builder ---------------------------------------------------------------------------
const bStart = main.indexOf('function buildAgentCommand(');
const bEnd = main.indexOf('// Video-scout: download a video', bStart);
assert(bStart !== -1 && bEnd > bStart, 'the command builder is present');
const rawBuild = vm.runInNewContext(main.slice(bStart, bEnd) + '\nbuildAgentCommand;', {
  connectorLaunch: require('./connector-launch'),
  sessionMemoryMod: require('./session-memory'),
  ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG',
  ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
  AGENT_CMD: { claude: 'claude', codex: 'codex' },
  VALID_ROLES: new Set(['reviewer', 'builder']),
  VALID_MODELS,
  CLI_MODEL_IDS,
  VALID_EFFORTS: new Set(['high']),
  CLI_DENIED_TOOLS: [],
  pageReaderMod: { ROLE: 'page-reader' },
  authorityArgs: () => '',
  safePhraseMod: require('./composer/safe-phrase'),
  webScoutFenceLogPrefix: () => '',
  openingPromptArg: require('./opening-prompt').openingPromptArg,
});
const OFF_DEF = { ok: true, roleArg: null, settingsArg: 'apps-off', appsOff: true, appsOffFlags: ['--strict-mcp-config'] };
const build = (opts, launch) => rawBuild(opts, launch, undefined, undefined, undefined, OFF_DEF);
const modelArg = (cmd) => { const m = / --model (\S+)/.exec(cmd); return m ? m[1] : null; };

const roleLaunch = { kind: 'role', role: 'builder', fenced: false };
assert(modelArg(build({ agent: 'claude', role: 'builder', model: 'opus', effort: 'high' }, roleLaunch)) === 'claude-opus-5-5',
  'a role pane with model opus (the New agent dialog\'s "Hard task") starts claude-opus-5-5');
assert(modelArg(build({ agent: 'claude', role: 'builder', model: 'sonnet' }, roleLaunch)) === 'claude-sonnet-5-5',
  'a role pane with model sonnet starts claude-sonnet-5-5');
for (const m of VALID_MODELS) {
  const cmd = build({ agent: 'claude', role: 'builder', model: m }, roleLaunch);
  assert(!new RegExp(` --model ${m}(\\s|$)`).test(cmd) || CLI_MODEL_IDS[m] === m,
    `model ${m} is passed by its CLI name (${CLI_MODEL_IDS[m]}), not its short name, unless they are the same`);
}
assert(modelArg(build({ agent: 'claude', role: 'builder', model: 'claude-opus-5-6' }, roleLaunch)) === null,
  'a model outside the launcher\'s list adds no --model (pty-start refuses it first, as invalid-launch-model)');
assert(modelArg(build({ agent: 'claude', role: 'builder' }, roleLaunch)) === null, 'no model adds no --model');
assert(/ --model claude-opus-5-5 --effort high/.test(build({ agent: 'claude', role: 'builder', model: 'opus', effort: 'high' }, roleLaunch)),
  'the effort flag still follows the model flag');

// The Composer's lanes translate to the launcher's short names (lane-pty-opts.js MODEL_TO_PTY), so
// they reach the same table and start the same full names.
const { MODEL_TO_PTY } = require('./composer/lane-pty-opts');
{
  assert(CLI_MODEL_IDS[MODEL_TO_PTY['opus-5.5']] === 'claude-opus-5-5', 'a Composer lane asked for opus-5.5 starts claude-opus-5-5');
  assert(CLI_MODEL_IDS[MODEL_TO_PTY['sonnet-5.5']] === 'claude-sonnet-5-5', 'a Composer lane asked for sonnet-5.5 starts claude-sonnet-5-5');
}

process.stdout.write(`\nlaunch-model-ids: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
