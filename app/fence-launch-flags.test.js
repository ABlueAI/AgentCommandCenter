'use strict';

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
after(() => process.stdout.write(`fence-launch-flags: ${passed} passed, ${failed} failed\n`));
const { authorityArgs } = require('./authority-level');
const pageReaderMod = require('./page-reader');
const { DENIED_MCP_TOOLS, MCP_TOOLS } = pageReaderMod;
const { CONTROLLED_WEBFETCH, FORBIDDEN_TOOLS, controlledWebFetchLaunch, fencedAllowedTools } = require('./role-fence-policy');

const main = readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const start = main.indexOf('function buildAgentCommand(');
const end = main.indexOf('// Video-scout: download a video', start);
assert.ok(start >= 0 && end > start, 'the command builder is present');
const fencedRoles = /const FENCED_ROLES = new Set\(\[([^\]]+)\]\)/.exec(main);
assert.ok(fencedRoles, 'main declares fenced roles');
const roles = [...fencedRoles[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
assert.ok(roles.includes('web-scout') && roles.includes(pageReaderMod.ROLE));
const VALID_ROLE_NAMES = new Set([...roles, 'builder', 'reviewer']);
const build = vm.runInNewContext(main.slice(start, end) + '\nbuildAgentCommand;', {
  sessionMemoryMod: require('./session-memory'),
  AGENT_CMD: { claude: 'claude', codex: 'codex' },
  VALID_ROLES: VALID_ROLE_NAMES,
  VALID_MODELS: new Set(),
  VALID_EFFORTS: new Set(),
  FORBIDDEN_TOOLS,
  fencedAllowedTools,
  pageReaderMod,
  pageReaderMcpConfigPath: () => path.join(__dirname, 'fixture-mcp.json'),
  authorityArgs,
  safePhraseMod: require('./composer/safe-phrase'),
  webScoutFenceLogPrefix: () => '',
  openingPromptArg: require('./opening-prompt').openingPromptArg,
});

function rules(command, flag) {
  const matches = [...command.matchAll(new RegExp(' --' + flag + ' ([\\s\\S]*?)(?= --|$)', 'g'))];
  assert.ok(matches.length <= 1, 'the launch emits at most one --' + flag);
  if (!matches.length) return [];
  const value = matches[0][1];
  return value.startsWith("'") ? value.slice(1, -1).split(',') : value.split(' ');
}

test('fenced role CLI permission flags exactly match the launch policies', () => {
  for (const role of roles) {
    for (const controlled of [false, true]) {
      const launch = { kind: 'role', role, fenced: true, permissionMode: 'auto' };
      const pageReader = role === pageReaderMod.ROLE;
      const webFetch = controlledWebFetchLaunch({ fenced: true, role, controlled });
      const command = build({}, launch, webFetch);
      // S79: the safe-phrase hash file's rules close the list, as one single-quoted argument.
      const phrase = require('./composer/safe-phrase').phraseDenyList();
      assert.deepEqual(rules(command, 'disallowedTools'), pageReader
        ? [...FORBIDDEN_TOOLS, ...DENIED_MCP_TOOLS, phrase] : [...FORBIDDEN_TOOLS, phrase]);
      const expectedAllowed = pageReader ? [...MCP_TOOLS]
        : role === 'web-scout' ? (controlled ? [CONTROLLED_WEBFETCH.allowedToolsRule] : ['WebSearch'])
          : [];
      assert.deepEqual(rules(command, 'allowedTools'), expectedAllowed);
      assert.equal(command.includes(' --permission-mode '), false);
    }
  }
});

test('#389: WebSearch is pre-allowed for the ordinary fenced web-scout launch alone', () => {
  for (const role of roles) {
    for (const fenced of [true, false]) {
      const launch = { kind: 'role', role, fenced, permissionMode: 'auto' };
      const command = build({}, launch, controlledWebFetchLaunch({ fenced, role, controlled: false }));
      assert.equal(rules(command, 'allowedTools').includes('WebSearch'), fenced && role === 'web-scout',
        role + (fenced ? ' (fenced)' : ' (unfenced)'));
    }
  }
  // A bare CLI launch and an unclassified call get nothing.
  assert.deepEqual(rules(build({}, { kind: 'cli', cli: 'claude', fenced: true }, null), 'allowedTools'), []);
  assert.deepEqual(rules(build({ role: 'web-scout' }, null, null), 'allowedTools'), []);
  // A webFetch object naming another host, a bare WebFetch, or the controlled rule on another fenced
  // role makes the builder throw (pty-start refuses visibly), never a launch with a dropped grant.
  for (const allowedToolsRule of ['WebFetch(domain:evil.com)', 'WebFetch', 'Bash']) {
    assert.throws(() => build({}, { kind: 'role', role: 'web-scout', fenced: true }, { allowedToolsRule, mode: 'x' }),
      /unexpected webFetch rule/, allowedToolsRule + ' is refused');
  }
  for (const role of roles.filter((r) => r !== 'web-scout')) {
    assert.throws(() => build({}, { kind: 'role', role, fenced: true }, { allowedToolsRule: CONTROLLED_WEBFETCH.allowedToolsRule }),
      /unexpected webFetch rule/, 'the controlled rule on ' + role + ' is refused');
  }
});

test('S79: every Claude pane carries the safe-phrase deny rules in its one --disallowedTools list', () => {
  const phrase = require('./composer/safe-phrase').phraseDenyList();
  const roleList = [...VALID_ROLE_NAMES];
  const cases = [];
  for (const role of roleList) {
    const fenced = roles.includes(role);
    cases.push([`role ${role}, no level`, build({}, { kind: 'role', role, fenced })]);
    if (!fenced) {
      for (const permissionMode of ['plan', 'acceptEdits', 'auto']) {
        cases.push([`role ${role}, ${permissionMode}`, build({ initialPrompt: 'Read the plan' }, { kind: 'role', role, fenced, permissionMode })]);
      }
    }
  }
  cases.push(['bare claude, no level', build({}, { kind: 'cli', cli: 'claude' })]);
  for (const permissionMode of ['plan', 'acceptEdits', 'auto']) cases.push([`bare claude, ${permissionMode}`, build({}, { kind: 'cli', cli: 'claude', permissionMode })]);
  cases.push(['legacy bare claude', build({ cli: 'claude' }, null)]);
  for (const [label, command] of cases) {
    const lists = [...command.matchAll(/ --disallowedTools /g)].length;
    assert.equal(lists, 1, `${label}: exactly one --disallowedTools list (${command})`);
    const value = / --disallowedTools ([\s\S]*?)(?= --|$)/.exec(command)[1];
    assert.ok(value.includes(phrase.slice(1, -1)), `${label}: the list names the safe-phrase file (${command})`);
  }
  // An opening prompt is never swallowed by the list.
  const withPrompt = build({ initialPrompt: 'Read the plan' }, { kind: 'role', role: 'builder', fenced: false });
  assert.ok(/ --disallowedTools '[^']+' --agent builder "Read the plan"$/.test(withPrompt), withPrompt);
  assert.equal(build({ cli: 'codex' }, { kind: 'cli', cli: 'codex' }).includes('disallowedTools'), false, 'a Codex pane has no Claude deny list');
});

test('current fence docs point to the implemented navigation and path checks', () => {
  const notes = readFileSync(path.join(__dirname, '..', 'docs', 'decisions', 'OSS-research-capture.md'), 'utf8');
  assert.match(notes, /browser_navigate[^]*?validatePageUrl[^]*?public HTTPS/);
  const audit = readFileSync(path.join(__dirname, '..', 'AUDIT-REPORT.md'), 'utf8');
  assert.match(audit, /launcher and hook use native realpath/);
  assert.match(audit, /hook checks the resolved target or its nearest existing ancestor/);
});
