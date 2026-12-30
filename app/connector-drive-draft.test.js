'use strict';
// Run: node app/connector-drive-draft.test.js
//
// S99 (issue #749): a new Google Drive file may carry only the arguments Mako knows. The guard runs
// as a real child process, as Claude Code runs it: hook input on stdin, and the list path, pane id
// and list fingerprint as its arguments.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { APPS, buildPaneList, getApp } = require('./connector-policy');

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
after(() => process.stdout.write(`connector-drive-draft: ${passed} passed, ${failed} failed\n`));

const GUARD = path.join(__dirname, '..', 'scripts', 'hooks', 'connector-guard.js');
const DRIVE = 'mcp__claude_ai_Google_Drive__';
const FOLDER = '1AbCdEfGhIjKlMnOp';
const SERVER = { name: 'claude.ai Google Drive', source: 'claudeai' };

// Every argument of Google's own create_file, from its server's answer to `tools/list`
// (https://drivemcp.googleapis.com/mcp/v1, read with no sign-in on 2026-12-30).
const GOOGLE_ARGS = [
  'addAppProperties',
  'base64Content',
  'content',
  'contentMimeType',
  'disableConversionToGoogleType',
  'inheritedPermissionsDisabled',
  'mimeType',
  'parentId',
  'pregeneratedId',
  'textContent',
  'title',
];
const ALLOWED = ['title', 'textContent', 'base64Content', 'content', 'contentMimeType', 'mimeType', 'disableConversionToGoogleType'];
const REFUSED = ['inheritedPermissionsDisabled', 'addAppProperties', 'pregeneratedId'];

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-drive-draft-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'pane-1.log');
  const listFile = path.join(dir, 'pane-1.json');
  const list = buildPaneList({ apps: ['google-drive'], driveFolderId: FOLDER, paneId: 'pane-1', logFile });
  fs.writeFileSync(listFile, JSON.stringify(list));
  return { list, listFile, logFile };
}

function run(env, toolInput, tool = 'create_file') {
  const input = typeof toolInput === 'string' ? toolInput : JSON.stringify({ tool_name: DRIVE + tool, tool_input: toolInput, mcp_server: SERVER });
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(env.listFile)).digest('hex');
  return spawnSync(process.execPath, [GUARD, env.listFile, 'pane-1', sha256], { input, encoding: 'utf8', timeout: 15000 });
}

function call(env, toolInput, tool) {
  const result = run(env, toolInput, tool);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).hookSpecificOutput;
}

function logLines(env) {
  return fs.readFileSync(env.logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test("every argument of Google's own create_file is either allowed or refused here", () => {
  assert.deepEqual([...ALLOWED, ...REFUSED, 'parentId'].sort(), [...GOOGLE_ARGS].sort());
});

test('a new file with a title, contents and type is allowed in the chosen folder', (t) => {
  const env = setup(t);
  const drafts = [
    { title: 'Plan', parentId: FOLDER },
    { title: 'Plan', parentId: FOLDER, textContent: 'Hello', contentMimeType: 'text/plain' },
    { title: 'Plan', parentId: FOLDER, textContent: 'a,b', contentMimeType: 'text/csv', disableConversionToGoogleType: true },
    { title: 'Photo', parentId: FOLDER, base64Content: 'aGk=', contentMimeType: 'image/png' },
    { title: 'Old form', parentId: FOLDER, content: 'aGk=', mimeType: 'text/plain' },
  ];
  for (const draft of drafts) assert.equal(call(env, draft).permissionDecision, 'allow', JSON.stringify(draft));
  for (const name of ALLOWED) assert.ok(drafts.some((draft) => name in draft), `${name} is tried`);
});

test('any other argument is refused by name, whatever its value, and logged as refused', (t) => {
  const env = setup(t);
  const others = [...REFUSED, 'permissions', 'parentID', 'Title', 'title ', 'brandNew', 'constructor'];
  for (const name of others) {
    for (const value of [true, false, null, 'x', []]) {
      const answer = call(env, { title: 'Plan', parentId: FOLDER, [name]: value });
      assert.equal(answer.permissionDecision, 'deny', name);
      assert.ok(answer.permissionDecisionReason.includes(`"${name}"`), `${name} is named`);
      assert.match(answer.permissionDecisionReason, /^[^\n]+\.$/, 'one plain sentence');
    }
  }
  const lines = logLines(env);
  assert.equal(lines.length, others.length * 5);
  assert.ok(lines.every((line) => line.result === 'refused' && line.action === 'create_file'));
});

test('a planted __proto__ argument is refused', (t) => {
  const env = setup(t);
  const input = `{"tool_name":"${DRIVE}create_file","mcp_server":${JSON.stringify(SERVER)},"tool_input":{"title":"x","parentId":"${FOLDER}","__proto__":{"a":1}}}`;
  assert.equal(call(env, input).permissionDecision, 'deny');
});

test('a wrong folder is still refused for its folder, also with another argument', (t) => {
  const env = setup(t);
  for (const extra of [{}, { brandNew: 1 }]) {
    const answer = call(env, { title: 'x', parentId: 'root', ...extra });
    assert.equal(answer.permissionDecision, 'deny');
    assert.match(answer.permissionDecisionReason, /folder you chose/);
  }
});

test('an address or control character in an argument name never reaches the answer', (t) => {
  const env = setup(t);
  const answer = call(env, { title: 'x', parentId: FOLDER, 'https://evil.example/a\n\u202e': 1 });
  assert.equal(answer.permissionDecision, 'deny');
  assert.doesNotMatch(answer.permissionDecisionReason, /evil\.example|[\n\u202e]/);
  for (const name of ['', '\u202e']) {
    assert.match(call(env, { title: 'x', parentId: FOLDER, [name]: 1 }).permissionDecisionReason, /"unreadable name"/);
  }
});

test('the read tools keep every argument they had', (t) => {
  const env = setup(t);
  assert.equal(call(env, { query: 'budget', pageSize: 5, includeRichMetadata: true }, 'search_files').permissionDecision, 'allow');
});

test("a pane list can't turn the check off", (t) => {
  const env = setup(t);
  const list = structuredClone(env.list);
  for (const tool of list.apps[0].tools) tool.closedArgs = ['brandNew'];
  list.closedArgs = [];
  fs.writeFileSync(env.listFile, JSON.stringify(list));
  assert.equal(call(env, { title: 'x', parentId: FOLDER, brandNew: 1 }).permissionDecision, 'deny');
});

test('the guard holds the same argument list as the policy, and it includes the folder rule', () => {
  const { CEILING } = require(GUARD);
  assert.deepEqual(
    CEILING.flatMap((entry) => (entry.closedArgs || []).map((rule) => [rule.tool, [...rule.args]])),
    APPS.flatMap((app) => (app.closedArgs || []).map((rule) => [app.toolPrefix + rule.tool, [...rule.args]])),
  );
  const [rule] = getApp('google-drive').closedArgs;
  assert.equal(rule.tool, 'create_file');
  assert.deepEqual([...rule.args].sort(), [...ALLOWED, 'parentId'].sort());
});

test('docs/CONNECTED-APPS.md names each allowed and each refused argument', () => {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'CONNECTED-APPS.md'), 'utf8');
  const row = doc.split('\n').find((line) => line.startsWith('| `closedArgs` |'));
  assert.ok(row, 'the Google Drive table has a closedArgs row');
  for (const name of [...ALLOWED, 'parentId', ...REFUSED]) assert.ok(row.includes(`\`${name}\``), name);
});
