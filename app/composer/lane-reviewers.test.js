'use strict';

// S80, issue #1255: which helpers a worker's launch lets it start (lane-reviewers.js), on the real
// builder role read by the real resolver and merged by the real apps-off step. What Claude Code does with
// it is app/e2e/real-claude-reviewers.js.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { withReviewers, decodeRoleArg, REVIEWERS, AGENT_DENY_RULES, DEPTH_ENV } = require('./lane-reviewers');
const { createRoleDefinitionResolver, encodeRoleArg } = require('../role-definition-resolver');
const { appsOffLaunch } = require('../connector-launch');
const { workerDenyRules } = require('./dispatch-policy');
const { withDenyRules } = require('./lane-receipt');
const { READER, judge } = require('../e2e/real-claude-reviewers');

const ROOT = path.join(__dirname, '..', '..');
function builder() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-lane-reviewers-'));
  try {
    fs.mkdirSync(path.join(home, '.claude', 'agents'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'agent-roles', 'builder.md'), path.join(home, '.claude', 'agents', 'builder.md'));
    const d = createRoleDefinitionResolver({ fsx: fs, homeDir: home, probeRegistryKey: () => ({ present: false }), managedPaths: [], managedRegistryKeys: [] }).resolve({ role: 'builder' });
    assert.equal(d.ok, true, d.reason);
    return d;
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}
const custom = (role, more) => ({ ok: true, roleArg: encodeRoleArg(role), settings: null, ...more });
const small = (tools) => ({ builder: { description: 'd', prompt: 'p', tools } });

test('the builder Blue starts has no tool that starts helpers', () => {
  const { tools } = decodeRoleArg(builder().roleArg).builder;
  assert.ok(tools.length > 3 && !tools.some((t) => /^(Agent|Task)/.test(t)), tools.join());
});

test('a worker gets the reviewers it was given, and nothing else in its role changes', () => {
  const d = builder();
  const kept = JSON.stringify(d);
  const before = decodeRoleArg(d.roleArg).builder;
  const got = withReviewers(d, new Set(['security-reviewer', 'pr-reviewer']));
  const after = decodeRoleArg(got.roleArg).builder;
  assert.deepEqual(after, { ...before, tools: [...before.tools, 'Agent(pr-reviewer, security-reviewer)'] });
  assert.deepEqual(got.tools, after.tools);
  assert.equal(JSON.stringify(d), kept, 'the definition passed in is not changed');
  assert.deepEqual(got.settings, { permissions: { deny: [...AGENT_DENY_RULES] }, env: { [DEPTH_ENV]: '1' } });
  assert.deepEqual(AGENT_DENY_RULES, ['Agent(model:*)', 'Agent(effort:*)', 'Agent(isolation:*)']);
});

test('with no reviewer it can trust, the worker starts as it does today', () => {
  const d = builder();
  assert.equal(withReviewers(d, new Set()), d);
});

test('the worker\'s own rules, hooks and the apps-off switches stay, in either order', () => {
  const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] };
  const settings = withDenyRules({ hooks, env: { KEEP: 'me' } }, workerDenyRules(1));
  const got = withReviewers({ ...builder(), settings }, REVIEWERS);
  const final = appsOffLaunch({ settings: got.settings }).settings;
  assert.deepEqual(final.hooks, hooks);
  assert.equal(final.disableClaudeAiConnectors, true);
  for (const r of [...workerDenyRules(1), ...AGENT_DENY_RULES]) assert.ok(final.permissions.deny.includes(r), r);
  assert.deepEqual(final.env, { KEEP: 'me', [DEPTH_ENV]: '1' });
  // main.js's own limit for both texts, with all five reviewers and the longest worker rules.
  assert.ok(got.roleArg.length + encodeRoleArg(final).length < 24000, String(got.roleArg.length + encodeRoleArg(final).length));
});

test('what it can\'t read or must not widen is refused', () => {
  const ok = custom(small(['Read']));
  const cases = [
    [[null, REVIEWERS], /checked role definition/],
    [[{ ok: false, reason: 'x' }, REVIEWERS], /checked role definition/],
    [[ok, undefined], /list of names/],
    [[ok, 'pr-reviewer'], /list of names/],
    [[ok, ['general-purpose']], /only the read-only reviewers/],
    [[ok, ['pr-reviewer, planner']], /only the read-only reviewers/],
    [[{ ok: true, roleArg: null }, REVIEWERS], /no --agents text/],
    [[{ ok: true, roleArg: '{oops' }, REVIEWERS], /can't be read/],
    [[{ ok: true, roleArg: JSON.stringify(small(['Read'])) }, REVIEWERS], /read back exactly/],
    [[custom({ reviewer: small(['Read']).builder }), REVIEWERS], /only the builder role/],
    [[custom({ ...small(['Read']), other: {} }), REVIEWERS], /only the builder role/],
    [[custom(small([])), REVIEWERS], /no tool list/],
    [[custom({ builder: { prompt: 'p' } }), REVIEWERS], /no tool list/],
    [[custom(small(['Read', 'Agent'])), REVIEWERS], /already names a tool/],
    [[custom(small(['Task(x)'])), REVIEWERS], /already names a tool/],
    [[{ ...ok, settings: [] }, REVIEWERS], /settings must be/],
    [[{ ...ok, settings: { permissions: 1 } }, REVIEWERS], /permissions must be/],
    [[{ ...ok, settings: { permissions: { deny: 'x' } } }, REVIEWERS], /deny rules must be/],
    [[{ ...ok, settings: { env: [] } }, REVIEWERS], /env must be/],
    [[{ ...ok, settings: { env: { claude_code_max_subagent_spawn_depth: '9' } } }, REVIEWERS], /already set/],
    [[custom({ builder: { description: 'd', prompt: 'p'.repeat(24000), tools: ['Read'] } }), REVIEWERS], /too long/],
  ];
  for (const [args, why] of cases) assert.throws(() => withReviewers(...args), why);
});

test('the --agents text comes back exactly, quotes and backslashes included', () => {
  for (const v of [{ a: 'say "hi"' }, { a: 'C:\\dir\\' }, { a: '\\"\\\\"' }, { a: 'é %PATH% `x` $y\n' }, { 'a"b': ['\\'] }]) assert.deepEqual(decodeRoleArg(encodeRoleArg(v)), v);
});

test('the five reviewers are in this repository, and read-only', () => {
  for (const n of REVIEWERS) {
    const text = fs.readFileSync(path.join(ROOT, '.claude', 'agents', `${n}.md`), 'utf8').replace(/\r\n/g, '\n');
    assert.match(text, new RegExp(`^name: ${n}$`, 'm'));
    assert.match(text, /^tools: Read, Grep, Glob$/m);
  }
});

test('the check on the real program tells a good run from a bad one', () => {
  const main = (result = null) => ({ main: true, model: 'm', tools: ['Agent', 'Bash'], result });
  const help = (tools = READER) => ({ main: false, model: 'claude-opus-5-6', tools, result: null });
  const run = (...seen) => ({ code: 0, err: '', seen });
  assert.equal(judge(run(main(), help(), main('REVIEW-CHECK-ANSWER')), 'starts'), null);
  assert.match(judge(run(main(), help(['Bash']), main('REVIEW-CHECK-ANSWER')), 'starts'), /tools/);
  assert.match(judge(run(main(), help(), main('nothing')), 'starts'), /answer/);
  assert.match(judge(run(main(), main('Agent type \'x\' not found.')), 'starts'), /0 helper/);
  assert.equal(judge(run(main(), main('Agent type \'x\' not found. Available agents: pr-reviewer')), 'absent'), null);
  assert.match(judge(run(main(), help(), main('Agent type \'x\' not found.')), 'absent'), /helper started/);
  assert.match(judge(run(main(), main('some other error')), 'absent'), /another reason/);
  assert.equal(judge(run(main(), main('Permission to use Agent with model:* has been denied.')), 'denied'), null);
  assert.match(judge(run(main(), main('No such tool available: Agent')), 'denied'), /another reason/);
  assert.equal(judge(run(main(), main('<tool_use_error>Error: No such tool available: Agent.')), 'no-tool'), null);
  assert.equal(judge(run(main(), help(['Bash', 'Read']), main('REVIEW-CHECK-ANSWER')), 'one-level'), null);
  assert.match(judge(run(main(), help(['Agent', 'Bash']), main('REVIEW-CHECK-ANSWER')), 'one-level'), /helpers of its own/);
  assert.match(judge(run(main(), help(), main('REVIEW-CHECK-ANSWER')), 'one-level'), /shows nothing/);
  assert.match(judge({ code: 1, err: 'boom', seen: [] }, 'absent'), /ended with 1: boom/);
  assert.match(judge(run(main()), 'absent'), /never answered/);
});
