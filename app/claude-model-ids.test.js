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
  });
  const launch = { kind: 'role', role: 'builder', fenced: false };
  const cmd = (model) => build({ role: 'builder', model, effort: 'high' }, launch);
  assert.match(cmd('opus'), / --model claude-opus-5-5 --effort high/);
  assert.match(cmd('sonnet'), / --model claude-sonnet-5-5 --effort high/);
  assert.match(cmd('haiku'), / --model haiku /);
  assert.ok(!/ --model (opus|sonnet)\b/.test(cmd('opus') + cmd('sonnet')), 'no short opus or sonnet name reaches the command');
  assert.ok(!cmd('claude-opus-5-6').includes('--model'), 'a model off the list adds no --model');
  assert.ok(!cmd(undefined).includes('--model'), 'no model picked adds no --model');
});
