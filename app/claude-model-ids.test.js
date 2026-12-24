'use strict';

// Issue #737: Claude panes start the model AGENTS.md's model rule names, not whatever newer model
// Claude Code reads a short name as.
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { after, test: runTest } = require('node:test');

// Count each case so the gate's total includes this suite (app/test-summary-formats.test.js).
let passed = 0;
let failed = 0;
function test(name, run) {
  runTest(name, async (context) => {
    try {
      await run(context);
      passed++;
    } catch (error) {
      failed++;
      throw error;
    }
  });
}
after(() => process.stdout.write(`claude-model-ids: ${passed} passed, ${failed} failed\n`));

const claudeModelIds = require('./claude-model-ids');
const { MODEL_IDS, modelArg } = claudeModelIds;
const main = readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const models = /const VALID_MODELS = new Set\(\[([^\]]+)\]\)/.exec(main);
assert.ok(models, 'main declares VALID_MODELS');
const VALID_MODELS = new Set([...models[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));

// The apps-off part of a Claude Code launch's definition, as main.js appsOffDefinition builds it
// (S96, PR #750): buildAgentCommand refuses a Claude Code launch without it.
const connectorLaunch = require('./connector-launch');
function appsOffDefinition(roleArg = null) {
  const off = connectorLaunch.appsOffLaunch({});
  return { ok: true, roleArg, settingsArg: 'settings', appsOff: true, appsOffFlags: off.flags.slice() };
}

test('opus and sonnet map to their full 5.5 model IDs; haiku and fable stay short names', () => {
  assert.equal(modelArg('opus'), 'claude-opus-5-5');
  assert.equal(modelArg('sonnet'), 'claude-sonnet-5-5');
  assert.equal(modelArg('haiku'), 'haiku');
  assert.equal(modelArg('fable'), 'fable');
  assert.ok(Object.isFrozen(MODEL_IDS), 'the map is frozen');
});

test('every picker model gives a value that is safe to splice into -Command', () => {
  assert.ok(VALID_MODELS.size >= 4, 'VALID_MODELS was read from main.js');
  for (const name of VALID_MODELS) {
    assert.match(modelArg(name), /^[a-z0-9-]+$/, name + ' gives a plain model value');
  }
  for (const name of Object.keys(MODEL_IDS)) assert.ok(VALID_MODELS.has(name), name + ' is a picker name');
});

test('modelArg refuses anything that is not a plain picker name, never passing it through', () => {
  for (const bad of [undefined, null, 1, '', 'Opus', 'opus; rm', 'claude-opus-5-6', 'toString', '__proto__']) {
    if (typeof bad === 'string' && /^[a-z]+$/.test(bad)) {
      assert.equal(modelArg(bad), bad, 'a lower-case word not in the map comes back as itself');
    } else {
      assert.throws(() => modelArg(bad), /not a picker model name/, String(bad) + ' is refused');
    }
  }
  assert.equal(modelArg('constructor'), 'constructor', 'an inherited property name is not read from the map');
});

test('the launcher passes the mapped value: a role pane picked as opus starts claude-opus-5-5', () => {
  assert.equal((main.match(/ --model ' \+ /g) || []).length, 1, 'main.js has one --model splice');
  assert.ok(main.includes("cmd += ' --model ' + claudeModelIds.modelArg(model);"), 'the splice goes through modelArg');
  const start = main.indexOf('function buildAgentCommand(');
  const end = main.indexOf('// Video-scout: download a video', start);
  assert.ok(start >= 0 && end > start, 'the command builder is present');
  const build = vm.runInNewContext(main.slice(start, end) + '\nbuildAgentCommand;', {
    sessionMemoryMod: require('./session-memory'),
    AGENT_CMD: { claude: 'claude', codex: 'codex' },
    VALID_ROLES: new Set(['builder', 'reviewer']),
    VALID_MODELS,
    VALID_EFFORTS: new Set(['high']),
    CLI_DENIED_TOOLS: [],
    pageReaderMod: require('./page-reader'),
    authorityArgs: require('./authority-level').authorityArgs,
    safePhraseMod: require('./composer/safe-phrase'),
    webScoutFenceLogPrefix: () => '',
    openingPromptArg: require('./opening-prompt').openingPromptArg,
    claudeModelIds,
    connectorLaunch,
    ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG',
    ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
  });
  const launch = { kind: 'role', role: 'builder', fenced: false };
  const cmd = (model) => build({ role: 'builder', model, effort: 'high' }, launch, null, undefined, false, appsOffDefinition());
  assert.match(cmd('opus'), / --model claude-opus-5-5 --effort high/);
  assert.match(cmd('sonnet'), / --model claude-sonnet-5-5 --effort high/);
  assert.match(cmd('haiku'), / --model haiku /);
  assert.ok(!/ --model (opus|sonnet)\b/.test(cmd('opus') + cmd('sonnet')), 'no short opus or sonnet name reaches the command');
  assert.ok(!cmd('claude-opus-5-6').includes('--model'), 'a model off the list adds no --model');
  assert.ok(!cmd(undefined).includes('--model'), 'no model picked adds no --model');
});

test('roleModelId maps a role file\'s opus and sonnet, and leaves every other value alone', () => {
  const { roleModelId } = claudeModelIds;
  assert.equal(roleModelId('opus'), 'claude-opus-5-5');
  assert.equal(roleModelId('sonnet'), 'claude-sonnet-5-5');
  for (const other of [undefined, 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-6', 'constructor', '__proto__']) {
    assert.equal(roleModelId(other), other, String(other) + ' comes back unchanged');
  }
});

// Mako main's look at PR #824 (2026-12-23): an ordinary role pane (no "Hard task") sends no --model,
// so the model is the one in the role definition Mako passes through --agents. That definition is
// the resolver's roleArg, which pty-start puts in MAKO_LAUNCH_ROLE_ARG for `--agents $env:...`.
function decodeRoleArg(roleArg) {
  // Undo encodeRoleArg's native-argv quoting (2n backslashes + \" back to n backslashes + "); JSON
  // reads its \u escapes itself.
  return JSON.parse(roleArg.replace(/(\\*)\\"/g, (_, run) => '\\'.repeat(run.length / 2) + '"'));
}

test('ordinary Builder, Reviewer and scout panes start the full 5.5 model from their role file', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { createRoleDefinitionResolver } = require('./role-definition-resolver');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-737-roles-'));
  const agents = path.join(home, '.claude', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  const source = path.join(__dirname, '..', 'agent-roles');
  const resolver = createRoleDefinitionResolver({
    fsx: fs, homeDir: home, probeRegistryKey: () => ({ present: false }), managedPaths: [], managedRegistryKeys: [],
  });
  const expected = {
    builder: 'claude-sonnet-5-5', reviewer: 'claude-opus-5-5', 'codebase-scout': 'claude-sonnet-5-5',
    'source-scout': 'claude-sonnet-5-5', 'web-scout': 'claude-sonnet-5-5',
  };
  try {
    for (const [role, model] of Object.entries(expected)) {
      const text = readFileSync(path.join(source, role + '.md'), 'utf8')
        .replace('__CC_NODE__', process.execPath.replace(/\\/g, '/'))
        .replace('__CC_HOOK__', path.join(home, 'hook-file.js').replaceAll('\\', '/'));
      fs.writeFileSync(path.join(agents, role + '.md'), text);
      const resolved = resolver.resolve({ role });
      assert.ok(resolved.ok, role + ' resolves (' + resolved.reason + ')');
      assert.equal(decodeRoleArg(resolved.roleArg)[role].model, model, role + ' starts ' + model);
      assert.ok(!/"model":"(opus|sonnet)"/.test(JSON.stringify(decodeRoleArg(resolved.roleArg))),
        role + ' carries no short opus or sonnet name');
      assert.match(text, /^model: (opus|sonnet)$/m, role + '\'s role file still says the short name: the mapping is Mako\'s');
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('an ordinary role pane\'s command sends no --model, so the role definition decides', () => {
  const start = main.indexOf('function buildAgentCommand(');
  const end = main.indexOf('// Video-scout: download a video', start);
  const build = vm.runInNewContext(main.slice(start, end) + '\nbuildAgentCommand;', {
    sessionMemoryMod: require('./session-memory'),
    AGENT_CMD: { claude: 'claude', codex: 'codex' },
    VALID_ROLES: new Set(['builder', 'reviewer']),
    VALID_MODELS,
    VALID_EFFORTS: new Set(['high']),
    CLI_DENIED_TOOLS: [],
    pageReaderMod: require('./page-reader'),
    authorityArgs: require('./authority-level').authorityArgs,
    safePhraseMod: require('./composer/safe-phrase'),
    webScoutFenceLogPrefix: () => '',
    openingPromptArg: require('./opening-prompt').openingPromptArg,
    claudeModelIds,
    ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG',
    ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
    connectorLaunch,
  });
  const launch = { kind: 'role', role: 'builder', fenced: false };
  const cmd = build({ role: 'builder' }, launch, null, undefined, false, appsOffDefinition('role'));
  assert.ok(!cmd.includes('--model'), 'no --model on an ordinary role pane: ' + cmd);
  assert.ok(cmd.includes(' --agent builder') && cmd.includes(' --agents $env:MAKO_LAUNCH_ROLE_ARG'),
    'the pane gets its role definition (with its mapped model) through --agents');
  const renderer = readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
  assert.ok(renderer.includes("const model = hardTask ? 'opus' : undefined;"),
    'the New Agent dialog sends a model only for Hard task (app/renderer/app.js)');
});
