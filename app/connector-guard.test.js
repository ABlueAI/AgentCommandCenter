'use strict';
// Run: node app/connector-guard.test.js
//
// S99: scripts/hooks/connector-guard.js, the PreToolUse hook that lets a pane's agent use only the
// read and draft tools of the apps Blue ticked. Every case runs the guard as a real child process,
// as Claude Code does: hook input on stdin, and the list path, pane id and list fingerprint as its
// arguments.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { buildPaneList } = require('./connector-policy');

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
after(() => process.stdout.write(`connector-guard: ${passed} passed, ${failed} failed\n`));

const GUARD = path.join(__dirname, '..', 'scripts', 'hooks', 'connector-guard.js');
const DRIVE = 'mcp__claude_ai_Google_Drive__';
const FOLDER = '1AbCdEfGhIjKlMnOp';
const SERVER = { name: 'claude.ai Google Drive', source: 'claudeai' };
const NEVER = [
  'share_file',
  'request_access',
  'add_comment_reply',
  'trash_file',
  'update_file',
  'upload_file_revision',
  'copy_file',
  'resolve_comment_thread',
  'download_file_content',
];

function setup(t, { paneId = 'pane-1', apps = ['google-drive'] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'logs', `${paneId}.log`);
  const listFile = path.join(dir, `${paneId}.json`);
  const list = buildPaneList({ apps, driveFolderId: apps.includes('google-drive') ? FOLDER : null, paneId, logFile });
  fs.writeFileSync(listFile, JSON.stringify(list));
  return { dir, listFile, logFile, paneId, list };
}

const NO_PANE = Symbol('argument left out');
function fingerprint(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '0'.repeat(64);
  }
}

// By default the fingerprint is the list file's own, as S96 writes it into the hook command at
// launch; `hash` overrides it. NO_PANE leaves that argument out.
function call(env, input, { listFile = env.listFile, paneId = env.paneId, args, hash } = {}) {
  const childEnv = { ...process.env };
  const print = hash === undefined ? fingerprint(listFile) : hash;
  const argv = args || [listFile, paneId, print].filter((value) => value !== NO_PANE);
  const result = spawnSync(process.execPath, [GUARD, ...argv], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: childEnv,
    encoding: 'utf8',
    timeout: 15000,
  });
  let decision = null;
  if (result.status === 0) {
    const output = JSON.parse(result.stdout);
    assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
    decision = output.hookSpecificOutput;
  }
  return { ...result, decision };
}

const NO_SERVER = Symbol('no mcp_server');
function hookInput(tool, toolInput = {}, server = SERVER) {
  const input = { session_id: 's', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput };
  if (server !== NO_SERVER) input.mcp_server = server;
  return input;
}

function logLines(env) {
  if (!fs.existsSync(env.logFile)) return [];
  return fs.readFileSync(env.logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function assertAllowed(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.decision.permissionDecision, 'allow');
}

function assertDenied(result, label) {
  assert.equal(result.status, 0, `${label}: ${result.stderr}`);
  assert.equal(result.decision.permissionDecision, 'deny', label);
  const reason = result.decision.permissionDecisionReason;
  assert.ok(reason && /^[^\n]+\.$/.test(reason), `${label}: one plain sentence`);
}

function assertBroken(result, label) {
  assert.notEqual(result.status, 0, `${label}: exits non-zero`);
  assert.equal(result.status, 2, `${label}: exit 2 blocks the call in Claude Code`);
  assert.doesNotMatch(result.stdout, /"allow"/, label);
  assert.match(result.stderr.trim(), /^[^\n]+\.$/, `${label}: one plain sentence on stderr`);
}

test('a listed read tool from the claude.ai Drive connector is allowed, with no prompt', (t) => {
  const env = setup(t);
  for (const tool of ['search_files', 'read_file_content', 'get_shared_drive_metadata']) {
    assertAllowed(call(env, hookInput(DRIVE + tool, { query: 'budget' })));
  }
  const lines = logLines(env);
  assert.equal(lines.length, 3);
  assert.deepEqual(Object.keys(lines[0]), ['time', 'pane', 'app', 'action', 'file', 'result']);
  assert.equal(lines[0].pane, 'pane-1');
  assert.equal(lines[0].app, 'google-drive');
  assert.equal(lines[0].action, 'search_files');
  assert.equal(lines[0].result, 'allowed');
  assert.ok(!Number.isNaN(Date.parse(lines[0].time)));
  assert.doesNotMatch(fs.readFileSync(env.logFile, 'utf8'), /budget/, 'no arguments in the log');
});

test('a draft in Blue’s folder is allowed; anywhere else it is refused', (t) => {
  const env = setup(t);
  assertAllowed(call(env, hookInput(`${DRIVE}create_file`, { parentId: FOLDER, title: 'Draft plan' })));
  const bad = [
    {},
    { title: 'x' },
    { parentId: 'root' },
    { parentId: `${FOLDER} ` },
    { parentId: FOLDER.toLowerCase() },
    { parentId: '1AbCdEfGhIjKlMnOр' }, // Cyrillic er
    { parentId: [FOLDER] },
    { parentId: { id: FOLDER } },
    { parentId: null },
  ];
  for (const toolInput of bad) assertDenied(call(env, hookInput(`${DRIVE}create_file`, toolInput)), JSON.stringify(toolInput));
  // A planted __proto__ key can't supply the folder.
  const planted = `{"tool_name":"${DRIVE}create_file","mcp_server":{"name":"claude.ai Google Drive","source":"claudeai"},"tool_input":{"__proto__":{"parentId":"${FOLDER}"}}}`;
  assertDenied(call(env, planted), 'proto parentId');
  assertDenied(call(env, hookInput(`${DRIVE}create_file`, 'parentId')), 'string tool_input');
  const lines = logLines(env);
  assert.equal(lines[0].file, 'Draft plan');
  assert.equal(lines[0].result, 'allowed');
  assert.ok(lines.slice(1).every((line) => line.result === 'refused'));
});

test('every never-allowed Drive tool is refused', (t) => {
  const env = setup(t);
  for (const tool of NEVER) assertDenied(call(env, hookInput(DRIVE + tool, { fileId: 'abc', parentId: FOLDER })), tool);
  const lines = logLines(env);
  assert.equal(lines.length, NEVER.length);
  assert.ok(lines.every((line) => line.result === 'refused' && line.app === 'unknown'));
});

test('an app or tool not on the list is refused, look-alikes and prototype keys included', (t) => {
  const env = setup(t);
  const tools = [
    'mcp__claude_ai_Gmail__send_email',
    'mcp__claude_ai_Gmail__search_threads',
    `${DRIVE}brand_new_tool`,
    `${DRIVE}search_filеs`, // Cyrillic e
    `${DRIVE}SEARCH_FILES`,
    `${DRIVE}search_files `,
    `${DRIVE}search_files\u200b`,
    `${DRIVE}../search_files`,
    'mcp__claude_ai_Google_Drivе__search_files', // Cyrillic e in the server
    `mcp__claude_ai_google_drive__search_files`,
    `${DRIVE}__proto__`,
    `${DRIVE}constructor`,
    '__proto__',
    'constructor',
    'toString',
    'Bash',
    'mcp__mako_page_reader__read_page',
  ];
  for (const tool of tools) assertDenied(call(env, hookInput(tool)), JSON.stringify(tool));
});

test('a listed tool from the wrong server or source is refused', (t) => {
  const env = setup(t);
  const servers = [
    NO_SERVER,
    null,
    'claude.ai Google Drive',
    { name: 'claude.ai Google Drive' },
    { name: 'claude.ai Google Drive', source: 'user' },
    { name: 'claude.ai Google Drive', source: 'project' },
    { name: 'claude.ai Google Drive', source: 'plugin' },
    { name: 'claude.ai Google Drive', source: 'CLAUDEAI' },
    { name: 'claude_ai_Google_Drive', source: 'claudeai' },
    { name: 'claude.ai Gооgle Drive', source: 'claudeai' }, // Cyrillic o's
    { name: 'claude.ai Gmail', source: 'claudeai' },
    { source: 'claudeai' },
    ['claude.ai Google Drive', 'claudeai'],
  ];
  for (const server of servers) assertDenied(call(env, hookInput(`${DRIVE}search_files`, {}, server)), String(server === NO_SERVER ? 'no server' : JSON.stringify(server)));
  const planted = `{"tool_name":"${DRIVE}search_files","tool_input":{},"mcp_server":{"__proto__":{"name":"claude.ai Google Drive","source":"claudeai"}}}`;
  assertDenied(call(env, planted), 'proto mcp_server');
});

test('a pane list with no apps refuses every call', (t) => {
  const env = setup(t, { apps: [] });
  assertDenied(call(env, hookInput(`${DRIVE}search_files`)), 'empty list');
});

test('a list built for one pane never fits another', (t) => {
  const one = setup(t, { paneId: 'pane-1' });
  const two = setup(t, { paneId: 'pane-2' });
  assertBroken(call(one, hookInput(`${DRIVE}search_files`), { paneId: 'pane-2' }), 'other pane id');
  assertBroken(call(one, hookInput(`${DRIVE}search_files`), { listFile: two.listFile, paneId: 'pane-1' }), 'other pane list');
  assertBroken(call(one, hookInput(`${DRIVE}search_files`), { paneId: NO_PANE }), 'no pane id');
  assertBroken(call(one, hookInput(`${DRIVE}search_files`), { paneId: 'pane-1 ' }), 'look-alike pane id');
  assertBroken(call(one, hookInput(`${DRIVE}search_files`), { paneId: '' }), 'empty pane id');
  assert.deepEqual(logLines(one), [], 'nothing was logged or allowed');
  assert.deepEqual(logLines(two), []);
});

test('bad input, a missing list and an unknown version exit 2', (t) => {
  const env = setup(t);
  const good = hookInput(`${DRIVE}search_files`);
  assertBroken(call(env, good, { args: [] }), 'no list argument');
  assertBroken(call(env, good, { args: ['relative.json'] }), 'relative list path');
  assertBroken(call(env, good, { listFile: path.join(env.dir, 'missing.json') }), 'missing list');
  assertBroken(call(env, good, { listFile: env.dir }), 'list is a folder');
  for (const input of ['', 'not json', 'null', '[]', '"x"', '{}', '{"tool_name":5}']) {
    assertBroken(call(env, input), `input ${input}`);
  }
  const damaged = path.join(env.dir, 'damaged.json');
  const variants = [
    'not json',
    'null',
    '[]',
    JSON.stringify({ ...env.list, version: 2 }),
    JSON.stringify({ ...env.list, version: '1' }),
    JSON.stringify({ ...env.list, version: undefined }),
    JSON.stringify({ ...env.list, apps: {} }),
    JSON.stringify({ ...env.list, logFile: 'relative.log' }),
    JSON.stringify({ ...env.list, apps: [{ ...env.list.apps[0], tools: [{ name: `${DRIVE}search_files` }] }] }),
    JSON.stringify({ ...env.list, apps: [{ ...env.list.apps[0], tools: [{ name: `${DRIVE}create_file`, args: [{ name: 'parentId' }] }] }] }),
    `{"__proto__":${JSON.stringify(env.list)}}`,
  ];
  for (const content of variants) {
    fs.writeFileSync(damaged, content);
    assertBroken(call(env, good, { listFile: damaged }), content.slice(0, 60));
  }
  assert.deepEqual(logLines(env), [], 'no broken call reached the log');
});

test('an unwritable log refuses the call before anything runs', (t) => {
  const env = setup(t);
  // The log's folder is a file, so the log can't be created on any platform.
  const blocker = path.join(env.dir, 'blocker');
  fs.writeFileSync(blocker, 'x');
  const list = { ...env.list, logFile: path.join(blocker, 'pane-1.log') };
  fs.writeFileSync(env.listFile, JSON.stringify(list));
  const result = call(env, hookInput(`${DRIVE}search_files`));
  assertBroken(result, 'unwritable log');
  assert.match(result.stderr, /log/);
});

test('the log holds no contents, addresses or control characters, one line per call', (t) => {
  const env = setup(t);
  const title = 'Plan\n{"result":"allowed"}\r\u001b[31m for bob@example.com see https://evil.example/x\u202e ' + 'z'.repeat(400);
  assertAllowed(call(env, hookInput(`${DRIVE}create_file`, { parentId: FOLDER, title, content: 'SECRET BODY' })));
  assertDenied(call(env, hookInput('mcp__claude_ai_Gmail__send_email\n{"result":"allowed"}', { to: 'a@x.invalid' })), 'odd name');
  const raw = fs.readFileSync(env.logFile, 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  assert.equal(lines.length, 2);
  const first = JSON.parse(lines[0]);
  assert.doesNotMatch(raw, /SECRET BODY|bob@example\.com|evil\.example|a@x\.invalid/);
  assert.doesNotMatch(first.file, /[\u0000-\u001f\u202e]/);
  assert.ok(first.file.length <= 200);
  assert.match(first.file, /\[address\]/);
  const second = JSON.parse(lines[1]);
  assert.equal(second.result, 'refused');
  assert.doesNotMatch(second.action, /\n/);
});

test('a guard that never gets its input closed refuses within its timeout', async (t) => {
  const env = setup(t);
  const started = Date.now();
  const child = spawn(process.execPath, [GUARD, env.listFile, env.paneId, fingerprint(env.listFile)], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  child.stdin.write('{"tool_name":');
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 2);
  assert.ok(Date.now() - started < 12000, 'it gave up on its own');
  assert.doesNotMatch(stdout, /allow/);
  assert.match(stderr, /in time/);
});

test('a broken or missing guard script exits non-zero and never allows', (t) => {
  const env = setup(t);
  const broken = path.join(env.dir, 'connector-guard.js');
  fs.writeFileSync(broken, fs.readFileSync(GUARD, 'utf8').slice(0, 900));
  for (const script of [broken, path.join(env.dir, 'missing-guard.js')]) {
    const result = spawnSync(process.execPath, [script, env.listFile, env.paneId, fingerprint(env.listFile)], {
      input: JSON.stringify(hookInput(`${DRIVE}search_files`)),
      encoding: 'utf8',
    });
    assert.notEqual(result.status, 0, script);
    assert.doesNotMatch(result.stdout, /allow/);
  }
});

test('the guard has no dependencies beyond Node built-ins', () => {
  const source = fs.readFileSync(GUARD, 'utf8');
  const required = [...source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(required)].sort(), ['node:crypto', 'node:fs', 'node:path']);
  assert.doesNotMatch(source, /\bimport\s/);
});

test('an edited list can only narrow what Mako allows, never widen it', (t) => {
  const env = setup(t);
  const drive = env.list.apps[0];
  const edits = [
    ['a never-allowed tool', { ...drive, tools: [...drive.tools, { name: `${DRIVE}share_file`, action: 'read', args: [] }] }],
    ['an unknown tool', { ...drive, tools: [{ name: `${DRIVE}brand_new_tool`, action: 'read', args: [] }] }],
    ['a draft with no folder rule', { ...drive, tools: [{ name: `${DRIVE}create_file`, action: 'draft', args: [] }] }],
    ['a draft rule on another argument', { ...drive, tools: [{ name: `${DRIVE}create_file`, action: 'draft', args: [{ name: 'title', equals: 'x' }] }] }],
    ['an extra rule on a read tool', { ...drive, tools: [{ name: `${DRIVE}search_files`, action: 'read', args: [{ name: 'q', equals: 'x' }] }] }],
    ['an empty folder value', { ...drive, tools: [{ name: `${DRIVE}create_file`, action: 'draft', args: [{ name: 'parentId', equals: '' }] }] }],
    ['another server name', { ...drive, serverName: 'claude.ai Gmail' }],
    ['another source', { ...drive, source: 'user' }],
    ['an unknown app', { ...drive, id: 'dropbox' }],
    ['a prototype app id', { ...drive, id: '__proto__' }],
  ];
  for (const [label, app] of edits) {
    fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [app] }));
    assertBroken(call(env, hookInput(`${DRIVE}search_files`)), label);
  }
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [drive, drive] }));
  assertBroken(call(env, hookInput(`${DRIVE}search_files`)), 'the app twice');
  // A narrower list (one read tool) is fine.
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [{ ...drive, tools: [drive.tools[0]] }] }));
  assertAllowed(call(env, hookInput(`${DRIVE}search_files`)));
  assertDenied(call(env, hookInput(`${DRIVE}read_file_content`)), 'outside the narrower list');
});

test("the guard's ceiling is exactly the policy's read and draft tools", () => {
  const { APPS } = require('./connector-policy');
  const { CEILING } = require(GUARD);
  assert.deepEqual(
    CEILING.map((entry) => ({ id: entry.id, serverName: entry.serverName, source: entry.source, tools: [...entry.tools] })),
    APPS.map((app) => ({
      id: app.id,
      serverName: app.serverName,
      source: app.source,
      tools: [...app.readTools, ...app.draftTools].map((tool) => app.toolPrefix + tool),
    })),
  );
  assert.deepEqual(
    CEILING.flatMap((entry) => entry.requiredArgs.map((rule) => [rule.tool, [...rule.args]])),
    APPS.flatMap((app) => app.argRules.map((rule) => [app.toolPrefix + rule.tool, [rule.arg]])),
  );
  assert.deepEqual(
    CEILING.flatMap((entry) => (entry.recipientTools || []).map((rule) => [rule.tool, [...rule.args], [...rule.otherArgs]])),
    APPS.flatMap((app) => (app.recipientTools || []).map((rule) => [app.toolPrefix + rule.tool, [...rule.args], [...rule.otherArgs]])),
  );
  for (const app of APPS) {
    for (const tool of app.neverTools) {
      assert.equal(CEILING.some((entry) => entry.tools.includes(app.toolPrefix + tool)), false, tool);
    }
  }
});

test('oversized input and an oversized list exit 2', (t) => {
  const env = setup(t);
  assertBroken(call(env, 'x'.repeat(1024 * 1024 + 1)), 'input over 1 MiB');
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, padding: 'x'.repeat(256 * 1024) }));
  const result = call(env, hookInput(`${DRIVE}search_files`));
  assertBroken(result, 'list over 256 KiB');
  assert.match(result.stderr, /not a small file/);
});

test('requiring the guard as a module installs no process-wide handler', () => {
  const before = process.listenerCount('uncaughtException');
  require(GUARD);
  assert.equal(process.listenerCount('uncaughtException'), before);
});

test('the pane id and fingerprint come only from arguments, never the environment', (t) => {
  const env = setup(t);
  const result = spawnSync(process.execPath, [GUARD, env.listFile], {
    input: JSON.stringify(hookInput(`${DRIVE}search_files`)),
    env: { ...process.env, MAKO_PANE_ID: env.paneId, MAKO_CONNECTOR_LIST_SHA256: fingerprint(env.listFile) },
    encoding: 'utf8',
  });
  assertBroken({ ...result }, 'environment only');
  assertBroken(call(env, hookInput(`${DRIVE}search_files`), { args: [env.listFile, env.paneId, fingerprint(env.listFile), 'extra'] }), 'extra argument');
  assert.doesNotMatch(fs.readFileSync(GUARD, 'utf8'), /process\.env/);
});

test('a list changed after the pane started is refused, a new folder id included', (t) => {
  const env = setup(t);
  const atLaunch = fingerprint(env.listFile);
  const drive = env.list.apps[0];
  const moved = {
    ...drive,
    tools: drive.tools.map((tool) => (tool.args.length ? { ...tool, args: [{ name: 'parentId', equals: 'ZZZotherFolder' }] } : tool)),
  };
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [moved] }));
  const result = call(env, hookInput(`${DRIVE}create_file`, { parentId: 'ZZZotherFolder' }), { hash: atLaunch });
  assertBroken(result, 'edited list');
  assert.match(result.stderr, /changed after the pane started/);
  // One added space is a change too.
  fs.writeFileSync(env.listFile, `${JSON.stringify(env.list)} `);
  assertBroken(call(env, hookInput(`${DRIVE}search_files`), { hash: atLaunch }), 'trailing space');
  fs.writeFileSync(env.listFile, JSON.stringify(env.list));
  assertAllowed(call(env, hookInput(`${DRIVE}search_files`), { hash: atLaunch }));
  for (const hash of [NO_PANE, '', 'abc', atLaunch.toUpperCase(), `${atLaunch}0`]) {
    assertBroken(call(env, hookInput(`${DRIVE}search_files`), { hash }), `fingerprint ${String(hash).slice(0, 8)}`);
  }
  assert.equal(logLines(env).length, 1, 'only the honest call was logged');
});

test('a huge crafted title or tool name is answered at once, never hangs the guard', (t) => {
  const env = setup(t);
  const huge = [
    'x'.repeat(900 * 1024),
    'a.'.repeat(450 * 1024),
    `${'b@'.repeat(300 * 1024)}c.d`,
  ];
  for (const title of huge) {
    const started = Date.now();
    assertDenied(call(env, hookInput(`${DRIVE}create_file`, { parentId: 'elsewhere', title })), `title of ${title.length}`);
    assert.ok(Date.now() - started < 3000, `answered in ${Date.now() - started} ms`);
  }
  const started = Date.now();
  assertDenied(call(env, hookInput(`mcp__x__${'a.'.repeat(400 * 1024)}`)), 'huge tool name');
  assert.ok(Date.now() - started < 3000, `answered in ${Date.now() - started} ms`);
  for (const line of logLines(env)) assert.ok(line.file.length <= 200 && line.action.length <= 200);
});

// ---- Canva (S99's second app) ------------------------------------------------------------------

const CANVA = 'mcp__claude_ai_Canva__';
const CANVA_SERVER = { name: 'claude.ai Canva', source: 'claudeai' };

test('a listed Canva read or draft tool from the claude.ai Canva connector is allowed and logged', (t) => {
  const env = setup(t, { apps: ['canva'] });
  for (const tool of ['search-designs', 'get-design-content', 'list-comments', 'generate-design', 'create-design-from-candidate']) {
    assertAllowed(call(env, hookInput(CANVA + tool, { query: 'budget-words', title: 'Spring flyer' }, CANVA_SERVER)));
  }
  const lines = logLines(env);
  assert.equal(lines.length, 5);
  assert.ok(lines.every((line) => line.app === 'canva' && line.result === 'allowed'));
  assert.equal(lines[0].action, 'search-designs');
  assert.equal(lines[4].action, 'create-design-from-candidate');
  assert.equal(lines[0].file, 'Spring flyer');
  assert.doesNotMatch(fs.readFileSync(env.logFile, 'utf8'), /budget-words/, 'no arguments in the log beyond the name');
});

test('every never-allowed Canva tool, and every look-alike, is refused', (t) => {
  const env = setup(t, { apps: ['canva'] });
  const tools = [
    'export-design',
    'comment-on-design',
    'reply-to-comment',
    'upload-asset-from-url',
    'import-design-from-url',
    'create-folder',
    'move-item-to-folder',
    'resize-design',
    'start-editing-transaction',
    'perform-editing-operations',
    'commit-editing-transaction',
    'cancel-editing-transaction',
    'share-design',
    'search_designs',
    'Search-Designs',
    'search-dеsigns', // Cyrillic e
    '__proto__',
  ].map((tool) => CANVA + tool);
  tools.push('mcp__claude_ai_canva__search-designs', `${DRIVE}search_files`, `${CANVA}search_files`);
  for (const tool of tools) assertDenied(call(env, hookInput(tool, {}, CANVA_SERVER)), JSON.stringify(tool));
  assert.equal(logLines(env).length, tools.length, 'every refused call left a log line');
  assert.ok(logLines(env).every((line) => line.result === 'refused'));
});

test('a Canva tool from the Drive connector, or a Drive tool from Canva, is refused', (t) => {
  const env = setup(t, { apps: ['google-drive', 'canva'] });
  assertAllowed(call(env, hookInput(`${CANVA}search-designs`, {}, CANVA_SERVER)));
  assertAllowed(call(env, hookInput(`${DRIVE}search_files`, {}, SERVER)));
  assertDenied(call(env, hookInput(`${CANVA}search-designs`, {}, SERVER)), 'Canva tool, Drive server');
  assertDenied(call(env, hookInput(`${DRIVE}search_files`, {}, CANVA_SERVER)), 'Drive tool, Canva server');
  assertDenied(call(env, hookInput(`${CANVA}search-designs`, {}, { name: 'claude.ai Canva', source: 'user' })), 'Canva, user source');
  assertDenied(call(env, hookInput(`${CANVA}search-designs`, {}, { name: 'Canva', source: 'claudeai' })), 'Canva, bare name');
  // Drive's folder rule still holds beside Canva.
  assertDenied(call(env, hookInput(`${DRIVE}create_file`, { parentId: 'root' }, SERVER)), 'Drive draft outside the folder');
  assertAllowed(call(env, hookInput(`${DRIVE}create_file`, { parentId: FOLDER }, SERVER)));
});

test('a Canva entry edited to widen it is refused as damaged', (t) => {
  const env = setup(t, { apps: ['canva'] });
  const canva = env.list.apps[0];
  const edits = [
    ['a never-allowed Canva tool', { ...canva, tools: [...canva.tools, { name: `${CANVA}export-design`, action: 'read', args: [] }] }],
    ['a never-allowed Drive tool under Canva', { ...canva, tools: [...canva.tools, { name: `${DRIVE}share_file`, action: 'read', args: [] }] }],
    // Each app is held to its own ceiling: a Drive tool Mako does allow, filed under Canva (which
    // needs no argument rules), would be a Drive draft with no folder rule.
    ['an allowed Drive draft under Canva, with no folder rule', { ...canva, tools: [...canva.tools, { name: `${DRIVE}create_file`, action: 'draft', args: [] }] }],
    ['an allowed Drive read under Canva', { ...canva, tools: [{ name: `${DRIVE}search_files`, action: 'read', args: [] }] }],
    ['an argument rule Canva never has', { ...canva, tools: [{ ...canva.tools[0], args: [{ name: 'folderId', equals: 'x' }] }] }],
    ['the Drive server name', { ...canva, serverName: 'claude.ai Google Drive' }],
    ['another source', { ...canva, source: 'user' }],
  ];
  for (const [label, app] of edits) {
    fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [app] }));
    assertBroken(call(env, hookInput(`${CANVA}search-designs`, {}, CANVA_SERVER)), label);
  }
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [canva, canva] }));
  assertBroken(call(env, hookInput(`${CANVA}search-designs`, {}, CANVA_SERVER)), 'Canva twice');
});

test('a Canva tool filed under the Drive entry is refused as damaged', (t) => {
  const env = setup(t, { apps: ['google-drive', 'canva'] });
  const [drive, canva] = env.list.apps;
  const moved = { ...drive, tools: [...drive.tools, { name: `${CANVA}search-designs`, action: 'read', args: [] }] };
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [moved, canva] }));
  assertBroken(call(env, hookInput(`${CANVA}search-designs`, {}, CANVA_SERVER)), 'Canva tool under Drive');
});

// ---- Google Calendar (S99's fourth app, read only) ---------------------------------------------

const CAL = 'mcp__claude_ai_Google_Calendar__';
const CAL_SERVER = { name: 'claude.ai Google Calendar', source: 'claudeai' };

test('a listed Calendar read tool from the claude.ai Google Calendar connector is allowed and logged', (t) => {
  const env = setup(t, { apps: ['google-calendar'] });
  const tools = ['list_calendars', 'list_events', 'search_events', 'get_event', 'suggest_time'];
  for (const tool of tools) {
    assertAllowed(call(env, hookInput(CAL + tool, { calendarId: 'primary', q: 'dentist-words', attendees: ['ana@example.com'] }, CAL_SERVER)));
  }
  const lines = logLines(env);
  assert.equal(lines.length, tools.length);
  assert.ok(lines.every((line) => line.app === 'google-calendar' && line.result === 'allowed'));
  assert.deepEqual(lines.map((line) => line.action), tools);
  const raw = fs.readFileSync(env.logFile, 'utf8');
  assert.doesNotMatch(raw, /dentist-words|ana@example\.com/, 'no arguments in the log beyond the name');
});

test('every Calendar tool that makes, changes, deletes or answers an event, and every look-alike, is refused', (t) => {
  const env = setup(t, { apps: ['google-calendar'] });
  const tools = [
    'create_event',
    'update_event',
    'delete_event',
    'respond_to_event',
    'quick_add_event',
    'move_event',
    'list-events',
    'List_Events',
    'list_еvents', // Cyrillic e
    '__proto__',
  ].map((tool) => CAL + tool);
  tools.push('mcp__claude_ai_google_calendar__list_events', `${DRIVE}list_events`, `${CAL}search_files`, `${CANVA}list_events`);
  for (const tool of tools) {
    assertDenied(call(env, hookInput(tool, { summary: 'Lunch', attendees: ['ana@example.com'] }, CAL_SERVER)), JSON.stringify(tool));
  }
  assert.equal(logLines(env).length, tools.length, 'every refused call left a log line');
  assert.ok(logLines(env).every((line) => line.result === 'refused'));
});

test('a Calendar tool from another connector or source, or another app\'s tool from Calendar, is refused', (t) => {
  const env = setup(t, { apps: ['google-drive', 'canva', 'google-calendar'] });
  assertAllowed(call(env, hookInput(`${CAL}list_events`, {}, CAL_SERVER)));
  assertDenied(call(env, hookInput(`${CAL}list_events`, {}, SERVER)), 'Calendar tool, Drive server');
  assertDenied(call(env, hookInput(`${CAL}list_events`, {}, CANVA_SERVER)), 'Calendar tool, Canva server');
  assertDenied(call(env, hookInput(`${DRIVE}search_files`, {}, CAL_SERVER)), 'Drive tool, Calendar server');
  assertDenied(call(env, hookInput(`${CANVA}search-designs`, {}, CAL_SERVER)), 'Canva tool, Calendar server');
  assertDenied(call(env, hookInput(`${CAL}list_events`, {}, { name: 'claude.ai Google Calendar', source: 'user' })), 'user source');
  assertDenied(call(env, hookInput(`${CAL}list_events`, {}, { name: 'Google Calendar', source: 'claudeai' })), 'bare name');
  assertDenied(call(env, hookInput(`${CAL}list_events`, {}, NO_SERVER)), 'no server');
  // Drive's folder rule still holds beside Calendar.
  assertDenied(call(env, hookInput(`${DRIVE}create_file`, { parentId: 'root' }, SERVER)), 'Drive draft outside the folder');
});

test('a Calendar entry edited to widen it is refused as damaged', (t) => {
  const env = setup(t, { apps: ['google-calendar'] });
  const cal = env.list.apps[0];
  const edits = [
    ['an event-making tool', { ...cal, tools: [...cal.tools, { name: `${CAL}create_event`, action: 'draft', args: [] }] }],
    ['an event-answering tool', { ...cal, tools: [...cal.tools, { name: `${CAL}respond_to_event`, action: 'read', args: [] }] }],
    ['an allowed Drive draft under Calendar, with no folder rule', { ...cal, tools: [...cal.tools, { name: `${DRIVE}create_file`, action: 'draft', args: [] }] }],
    ['an allowed Canva draft under Calendar', { ...cal, tools: [{ name: `${CANVA}generate-design`, action: 'draft', args: [] }] }],
    ['an argument rule Calendar never has', { ...cal, tools: [{ ...cal.tools[0], args: [{ name: 'calendarId', equals: 'primary' }] }] }],
    ['the Drive server name', { ...cal, serverName: 'claude.ai Google Drive' }],
    ['another source', { ...cal, source: 'user' }],
  ];
  for (const [label, app] of edits) {
    fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [app] }));
    assertBroken(call(env, hookInput(`${CAL}list_events`, {}, CAL_SERVER)), label);
  }
  fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [cal, cal] }));
  assertBroken(call(env, hookInput(`${CAL}list_events`, {}, CAL_SERVER)), 'Calendar twice');
});
