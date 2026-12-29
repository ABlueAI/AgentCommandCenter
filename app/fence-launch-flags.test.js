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
const { CLI_DENIED_TOOLS, CONTROLLED_WEBFETCH, FORBIDDEN_TOOLS, controlledWebFetchLaunch } = require('./role-fence-policy');

const main = readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const start = main.indexOf('function buildAgentCommand(');
const end = main.indexOf('// Video-scout: download a video', start);
assert.ok(start >= 0 && end > start, 'the command builder is present');
const fencedRoles = /const FENCED_ROLES = new Set\(\[([^\]]+)\]\)/.exec(main);
assert.ok(fencedRoles, 'main declares fenced roles');
const roles = [...fencedRoles[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
assert.ok(roles.includes('web-scout') && roles.includes(pageReaderMod.ROLE));
const VALID_ROLE_NAMES = new Set([...roles, 'builder', 'reviewer']);
const rawBuild = vm.runInNewContext(main.slice(start, end) + '\nbuildAgentCommand;', {
  connectorLaunch: require('./connector-launch'),
  sessionMemoryMod: require('./session-memory'),
  ROLE_ARG_ENV: 'MAKO_LAUNCH_ROLE_ARG',
  ROLE_SETTINGS_ENV: 'MAKO_LAUNCH_ROLE_SETTINGS',
  LANE_MCP_CONFIG_ENV: require('./composer/ask-wiring').MCP_CONFIG_ENV,
  AGENT_CMD: { claude: 'claude', codex: 'codex' },
  VALID_ROLES: VALID_ROLE_NAMES,
  VALID_MODELS: new Set(),
  VALID_EFFORTS: new Set(),
  CLI_DENIED_TOOLS,
  pageReaderMod,
  authorityArgs,
  safePhraseMod: require('./composer/safe-phrase'),
  webScoutFenceLogPrefix: () => '',
  openingPromptArg: require('./opening-prompt').openingPromptArg,
});
// The Page Reader's per-launch MCP config path is pty-start's seventh argument (Codex review of #687).
// S96: pty-start hands every Claude launch an apps-off definition (main.js appsOffDefinition).
const OFF_DEF = Object.freeze({ ok: true, roleArg: null, settingsArg: 'apps-off', appsOff: true, appsOffFlags: ['--strict-mcp-config'] });
const build = (opts, launch, webFetch, definition = OFF_DEF) => rawBuild(opts, launch, webFetch, undefined, undefined, definition, path.join(__dirname, 'fixture-mcp.json'));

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
        ? [...CLI_DENIED_TOOLS, ...DENIED_MCP_TOOLS, phrase] : [...CLI_DENIED_TOOLS, phrase]);
      // #270: the CLI denial covers the forbidden set and the shell, search and delegation tools.
      for (const t of [...FORBIDDEN_TOOLS, 'PowerShell', 'Grep', 'Agent', 'Task']) {
        assert.ok(rules(command, 'disallowedTools').includes(t), role + ' launches with ' + t + ' denied at the CLI');
      }
      const expectedAllowed = pageReader ? [...MCP_TOOLS]
        : role === 'web-scout' && controlled ? [CONTROLLED_WEBFETCH.allowedToolsRule] : [];
      assert.deepEqual(rules(command, 'allowedTools'), expectedAllowed);
      assert.equal(command.includes(' --permission-mode '), false);
    }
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
  assert.ok(/ --disallowedTools '[^']+' --agent builder "Read the plan" --strict-mcp-config --settings \$env:MAKO_LAUNCH_ROLE_SETTINGS$/.test(withPrompt), withPrompt);
  assert.equal(build({ cli: 'codex' }, { kind: 'cli', cli: 'codex' }).includes('disallowedTools'), false, 'a Codex pane has no Claude deny list');
});

test('S96: every Claude launch the builder makes has apps off, and one without the switches refuses', () => {
  const launches = [
    ...[...VALID_ROLE_NAMES].map((role) => ({ kind: 'role', role, fenced: roles.includes(role) })),
    { kind: 'cli', cli: 'claude' },
    { kind: 'cli', cli: 'claude', permissionMode: 'auto' },
  ];
  for (const launch of launches) {
    const command = build({}, launch, controlledWebFetchLaunch({ fenced: launch.fenced === true, role: launch.role || null, controlled: false }));
    assert.equal([...command.matchAll(/ --strict-mcp-config(?= |$)/g)].length, 1, `${launch.role || launch.cli}: exactly one --strict-mcp-config (${command})`);
    assert.equal([...command.matchAll(/ --settings /g)].length, 1, `${launch.role || launch.cli}: exactly one --settings (${command})`);
    assert.ok(command.includes(' --settings $env:MAKO_LAUNCH_ROLE_SETTINGS'), `${launch.role || launch.cli}: the settings come from main's own variable`);
    for (const missing of [null, { ok: true }, { ...OFF_DEF, appsOff: false }, { ...OFF_DEF, settingsArg: '' }, { ...OFF_DEF, appsOffFlags: undefined }]) {
      assert.throws(() => build({}, launch, null, missing), /apps-off settings missing/, `${launch.role || launch.cli}: no apps-off definition refuses`);
    }
  }
  // A Codex, Gemini or shell pane starts no Claude Code, so it gets no Claude flags at all. A Codex
  // pane starts with Codex's own connected apps off (#750 follow-up: "apps off everywhere").
  assert.equal(build({ cli: 'codex' }, { kind: 'cli', cli: 'codex' }, null, null), "codex --config 'features.apps=false'");
  assert.equal(build({ cli: 'codex' }, undefined, null, null), "codex --config 'features.apps=false'", 'the legacy no-classification Codex call too');
  assert.equal(build({ agent: 'not-a-cli' }, undefined, null, null), undefined, 'an unknown CLI is still a plain shell');
  assert.equal(build({}, { kind: 'shell' }, null, null), undefined);
  // The legacy no-classification call (unit callers only) still adds the strict flag.
  assert.ok(build({ cli: 'claude' }, null, null, null).includes(' --strict-mcp-config'));
});

// S80 part 2b, step 4 (fifth piece): a Composer lane's worker gets its `mako-worker` server from the
// definition main.js laneReceiptPart makes, as `--mcp-config $env:MAKO_LANE_MCP_CONFIG`, after the
// opening prompt and right before `--settings`, so the variadic list ends at an option.
test('S80: only a lane definition adds the worker\'s --mcp-config, ended by --settings', () => {
  const lane = { ...OFF_DEF, laneMcpConfigArg: '{}' };
  const launch = { kind: 'role', role: 'builder', fenced: false, permissionMode: 'auto' };
  for (const prompt of [undefined, 'Go']) {
    const command = build(prompt ? { initialPrompt: prompt } : {}, launch, null, lane);
    assert.equal([...command.matchAll(/ --mcp-config /g)].length, 1, `exactly one --mcp-config (${command})`);
    const at = command.indexOf(' --mcp-config $env:MAKO_LANE_MCP_CONFIG --settings $env:MAKO_LAUNCH_ROLE_SETTINGS');
    assert.ok(at > 0, `the config comes from main's own variable and --settings follows it (${command})`);
    assert.ok(command.indexOf(' --strict-mcp-config') < at, 'apps off\'s strict flag stays, before it');
    if (prompt) assert.ok(command.indexOf(prompt) < at, 'the opening prompt comes before the variadic list, never inside it');
  }
  // Any other definition, or an empty or non-string value, adds none.
  for (const def of [OFF_DEF, { ...OFF_DEF, laneMcpConfigArg: '' }, { ...OFF_DEF, laneMcpConfigArg: 7 }, { ...OFF_DEF, laneMcpConfigArg: null }]) {
    assert.equal(build({}, launch, null, def).includes('--mcp-config'), false, JSON.stringify(def.laneMcpConfigArg));
  }
  assert.equal(build({ cli: 'claude' }, { kind: 'cli', cli: 'claude' }, null, { ...OFF_DEF, laneMcpConfigArg: '{}' }).includes('MAKO_LANE_MCP_CONFIG'), false,
    'a bare claude pane never gets a worker\'s server');
});

test('current fence docs point to the implemented navigation and path checks', () => {
  const notes = readFileSync(path.join(__dirname, '..', 'docs', 'decisions', 'OSS-research-capture.md'), 'utf8');
  assert.match(notes, /browser_navigate[^]*?validatePageUrl[^]*?public HTTPS/);
  const audit = readFileSync(path.join(__dirname, '..', 'AUDIT-REPORT.md'), 'utf8');
  assert.match(audit, /launcher and hook use native realpath/);
  assert.match(audit, /hook checks the resolved target or its nearest existing ancestor/);
});

test('#750 follow-up: every Codex exec launch in app/ passes Codex\'s apps-off pair', () => {
  const { readdirSync } = require('node:fs');
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && !e.name.endsWith('.test.js')) files.push(p);
    }
  };
  walk(__dirname);
  // A file that builds a `codex exec` argument list (an 'exec' element) must spread the pair into it.
  const launchers = files.filter((f) => /\[\s*'exec'|^\s*'exec',/m.test(readFileSync(f, 'utf8')));
  assert.ok(launchers.length >= 2, `found the Codex exec launchers (got ${launchers.map((f) => path.relative(__dirname, f)).join(', ')})`);
  for (const f of launchers) {
    assert.match(readFileSync(f, 'utf8'), /\.\.\.CODEX_APPS_OFF_ARGS/, `${path.relative(__dirname, f)} passes ...CODEX_APPS_OFF_ARGS`);
  }
  assert.deepEqual([...require('./connector-launch').CODEX_APPS_OFF_ARGS], ['--config', 'features.apps=false']);
});
