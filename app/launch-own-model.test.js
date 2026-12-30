'use strict';
// Issue #1261: a project's own settings file can't change the model a Mako pane starts on. What each
// key does in a real Claude Code is checked by app/e2e/real-claude-models.js (run by hand); here:
// that the launch carries the keys, for every short name Mako offers, and changes nothing else.
// Run: node app/launch-own-model.test.js

const fs = require('fs');
const path = require('path');
const cl = require('./connector-launch');

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function throws(fn, re) {
  try { fn(); } catch (e) { return re.test(e.message); }
  return false;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const plain = cl.appsOffLaunch({ denyRules: ['A'] });
const own = cl.appsOffLaunch({ denyRules: ['A'], ownModel: true });
const s = own.settings;

for (const name of cl.MODEL_SHORT_NAMES) {
  assert(s.env[`ANTHROPIC_DEFAULT_${name.toUpperCase()}_MODEL`] === '', `"${name}" keeps Claude Code's own meaning`);
  assert(s.availableModels.includes(name), `"${name}" stays allowed`);
  assert(cl.MODEL_FULL_NAMES.some((full) => full.startsWith(`claude-${name}-`)), `"${name}" has its full name in the list`);
}
assert(s.availableModels.length === cl.MODEL_SHORT_NAMES.length,
  'only short names are allowed by name: a full name beside one would narrow it to that model');
assert(cl.MODEL_FULL_NAMES.every((full) => s.modelOverrides[full] === full), 'each full name stands for itself');
assert(!('ANTHROPIC_MODEL' in s.env) && !('model' in s), 'no model is chosen here: that is the launch line\'s');

const { env, modelOverrides, availableModels, ...rest } = s;
assert(env && modelOverrides && availableModels && same(rest, plain.settings) && same(own.flags, plain.flags) && same(own.env, plain.env),
  'nothing else in the launch changes, and the switches for the apps stay off');
assert(!('env' in plain.settings) && !('modelOverrides' in plain.settings) && !('availableModels' in plain.settings),
  'without ownModel (Claude Video Scout) the settings are as they were');

// A launch whose own settings already hold a key (a Composer worker's reviewers, #1255) keeps it.
const given = { env: { OTHER: '1', ANTHROPIC_DEFAULT_OPUS_MODEL: 'x' }, modelOverrides: { a: 'a' }, availableModels: ['opus'] };
const kept = cl.appsOffLaunch({ settings: given, ownModel: true }).settings;
assert(kept.env.OTHER === '1' && kept.env.ANTHROPIC_DEFAULT_OPUS_MODEL === 'x' && kept.env.ANTHROPIC_DEFAULT_HAIKU_MODEL === '',
  'the launch\'s own env entries are kept, the others added');
assert(same(kept.modelOverrides, { a: 'a' }) && same(kept.availableModels, ['opus']), 'and so are its own model lists');
assert(Object.keys(given.env).length === 2, 'the caller\'s object is not changed');
assert(throws(() => cl.appsOffLaunch({ settings: { env: [] }, ownModel: true }), /malformed env/), 'a malformed env entry refuses');

// The wiring: the one function every Claude pane goes through asks for it, and the list of short names
// is the one Mako offers.
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const at = main.indexOf('function appsOffDefinition(');
const body = main.slice(at, main.indexOf('\n}\n', at));
assert(at !== -1 && /appsOffLaunch\(\{[^}]*\bownModel: true,/.test(body), 'main.js asks for it in appsOffDefinition');
const offered = /const VALID_MODELS = new Set\(\[([^\]]*)\]\);/.exec(main);
assert(offered && same(offered[1].match(/[a-z]+/g).sort(), [...cl.MODEL_SHORT_NAMES].sort()), 'the short names are main.js VALID_MODELS');

process.stdout.write(`\nlaunch-own-model: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
