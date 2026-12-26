'use strict';
// Run: node app/connector-gmail.test.js
//
// S99's third app, Gmail (D-172: "Google Drive first, then Canva, then Gmail"). Gmail's sign-in
// also allows sending, so it gets its own test first: no send tool, and no tool Mako doesn't
// list, gets past the policy or the guard; only a draft may name a recipient, each recipient is a
// plain address, and the guard's answer and log line show Blue every one. The guard runs as a real
// child process, as Claude Code starts it.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test: runTest } = require('node:test');
const { APPS, buildPaneList, getApp, isToolAllowed, mcpToolId, neverToolDenyRules } = require('./connector-policy');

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
after(() => process.stdout.write(`connector-gmail: ${passed} passed, ${failed} failed\n`));

const GUARD = path.join(__dirname, '..', 'scripts', 'hooks', 'connector-guard.js');
const GMAIL = 'mcp__claude_ai_Gmail__';
const SERVER = { name: 'claude.ai Gmail', source: 'claudeai' };
const READ = ['search_threads', 'get_thread', 'list_drafts', 'list_labels'];
const DRAFT = ['create_draft'];
const NEVER = ['label_message', 'label_thread', 'unlabel_message', 'unlabel_thread'];
// Every send-like name a Gmail server might list, now or later. None is on Mako's list.
const SENDS = [
  'send_message',
  'send_email',
  'send_draft',
  'send',
  'reply_to_message',
  'reply_to_thread',
  'reply',
  'forward_message',
  'forward',
  'update_draft',
  'delete_draft',
  'delete_message',
  'trash_message',
  'trash_thread',
  'modify_message',
  'create_filter',
  'create_label',
  'batch_modify_messages',
];

function setup(t, apps = ['gmail']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-test-gmail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'logs', 'pane-g.log');
  const listFile = path.join(dir, 'pane-g.json');
  const list = buildPaneList({ apps, driveFolderId: apps.includes('google-drive') ? '1AbCdEfGhIjKlMnOp' : null, paneId: 'pane-g', logFile });
  fs.writeFileSync(listFile, JSON.stringify(list));
  return { listFile, logFile, list };
}

function call(env, tool, toolInput = {}, server = SERVER) {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(env.listFile)).digest('hex');
  const input = { session_id: 's', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, mcp_server: server };
  const result = spawnSync(process.execPath, [GUARD, env.listFile, 'pane-g', hash], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).hookSpecificOutput;
}

function logLines(env) {
  if (!fs.existsSync(env.logFile)) return [];
  return fs.readFileSync(env.logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function assertDenied(decision, label) {
  assert.equal(decision.permissionDecision, 'deny', label);
  assert.match(decision.permissionDecisionReason, /^[^\n]+\.$/, `${label}: one plain sentence`);
}

// ---- The policy ----------------------------------------------------------------------------------

test("Gmail's names live in one entry, with no folder rule and create_draft's recipients checked", () => {
  const gmail = getApp('gmail');
  assert.equal(gmail.label, 'Gmail');
  assert.equal(gmail.serverUrl, 'https://gmailmcp.googleapis.com/mcp/v1');
  assert.equal(gmail.serverName, 'claude.ai Gmail');
  assert.equal(gmail.source, 'claudeai');
  assert.equal(gmail.toolPrefix, GMAIL);
  assert.equal(mcpToolId(gmail.serverName, 'x'), `${GMAIL}x`, 'the prefix follows from the server name');
  assert.deepEqual([...gmail.readTools], READ);
  assert.deepEqual([...gmail.draftTools], DRAFT);
  assert.deepEqual([...gmail.neverTools], NEVER);
  assert.deepEqual([...gmail.argRules], []);
  assert.deepEqual(gmail.recipientTools.map((rule) => [rule.tool, [...rule.args]]), [['create_draft', ['to', 'cc', 'bcc']]]);
  assert.ok(Object.isFrozen(gmail) && Object.isFrozen(gmail.readTools) && Object.isFrozen(gmail.recipientTools[0].args));
});

test('no send tool, and no unlisted Gmail tool, passes the policy', () => {
  for (const tool of [...READ, ...DRAFT]) assert.equal(isToolAllowed(GMAIL + tool), true, tool);
  for (const tool of [...NEVER, ...SENDS, 'brand_new_tool', '']) assert.equal(isToolAllowed(GMAIL + tool), false, tool);
  for (const tool of [...READ, ...DRAFT]) assert.doesNotMatch(tool, /send|reply|forward|delete|trash|label_|modify|filter|update/, tool);
  for (const rule of NEVER) assert.ok(neverToolDenyRules().includes(GMAIL + rule), rule);
});

test('look-alike Gmail tool names are refused by the policy', () => {
  for (const tool of [
    `${GMAIL}create-draft`,
    `${GMAIL}Create_Draft`,
    `${GMAIL}create_draft `,
    `${GMAIL}create_drаft`, // Cyrillic a
    `${GMAIL}create_draft\u200b`,
    'mcp__claude_ai_gmail__create_draft',
    'mcp__Gmail__create_draft',
    `${GMAIL}../send_message`,
  ]) {
    assert.equal(isToolAllowed(tool), false, JSON.stringify(tool));
  }
});

test('only a Gmail draft can name a recipient: no other allowed tool of any app has a recipient rule', () => {
  const withRecipients = APPS.flatMap((app) => (app.recipientTools || []).map((rule) => app.toolPrefix + rule.tool));
  assert.deepEqual(withRecipients, [`${GMAIL}create_draft`]);
});

test('the guard holds the same Gmail ceiling and recipient rule as the policy', () => {
  const { CEILING } = require(GUARD);
  const entry = CEILING.find((item) => item.id === 'gmail');
  assert.ok(entry, 'Gmail is in the guard ceiling');
  assert.equal(entry.serverName, 'claude.ai Gmail');
  assert.equal(entry.source, 'claudeai');
  assert.deepEqual([...entry.tools], [...READ, ...DRAFT].map((tool) => GMAIL + tool));
  assert.deepEqual(entry.recipientTools.map((rule) => [rule.tool, [...rule.args]]), [[`${GMAIL}create_draft`, ['to', 'cc', 'bcc']]]);
  for (const other of CEILING.filter((item) => item.id !== 'gmail')) {
    assert.equal((other.recipientTools || []).length, 0, `${other.id} has no recipient tool`);
  }
});

// ---- The guard -----------------------------------------------------------------------------------

test('a listed Gmail read tool from the claude.ai Gmail connector is allowed and logged without its arguments', (t) => {
  const env = setup(t);
  for (const tool of READ) {
    assert.equal(call(env, GMAIL + tool, { query: 'from:someone invoice-words' }).permissionDecision, 'allow', tool);
  }
  const lines = logLines(env);
  assert.equal(lines.length, READ.length);
  assert.ok(lines.every((line) => line.app === 'gmail' && line.result === 'allowed' && !('recipients' in line)));
  assert.doesNotMatch(fs.readFileSync(env.logFile, 'utf8'), /invoice-words/);
});

test('every send tool, never-allowed tool and look-alike is refused by the guard, and each is logged', (t) => {
  const env = setup(t);
  const tools = [...SENDS, ...NEVER, 'create-draft', 'Create_Draft'].map((tool) => GMAIL + tool);
  tools.push('mcp__claude_ai_gmail__create_draft');
  for (const tool of tools) assertDenied(call(env, tool, { to: ['someone@example.com'], body: 'hi' }), tool);
  const lines = logLines(env);
  assert.equal(lines.length, tools.length);
  assert.ok(lines.every((line) => line.result === 'refused' && !('recipients' in line)));
});

test("a draft's answer and log line show Blue every recipient, in to, cc and bcc", (t) => {
  const env = setup(t);
  const decision = call(env, `${GMAIL}create_draft`, {
    to: ['ana@example.com'],
    cc: 'ben.lee+work@mail.example.org',
    bcc: ['cy@example.net'],
    subject: 'Quote for the dock',
    body: 'Hello',
  });
  assert.equal(decision.permissionDecision, 'allow');
  assert.equal(
    decision.permissionDecisionReason,
    'Draft allowed (to: ana@example.com, cc: ben.lee+work@mail.example.org, bcc: cy@example.net). It stays in your Gmail drafts until you send it yourself.',
  );
  const [line] = logLines(env);
  assert.deepEqual(line.recipients, ['to: ana@example.com', 'cc: ben.lee+work@mail.example.org', 'bcc: cy@example.net']);
  assert.equal(line.action, 'create_draft');
  assert.equal(line.file, 'Quote for the dock');
  assert.doesNotMatch(fs.readFileSync(env.logFile, 'utf8'), /Hello/, 'no body in the log');
});

test('a draft with no recipients is allowed and says so', (t) => {
  const env = setup(t);
  const decision = call(env, `${GMAIL}create_draft`, { subject: 'Notes', body: 'x' });
  assert.equal(decision.permissionDecision, 'allow');
  assert.match(decision.permissionDecisionReason, /^Draft allowed \(no recipients\)\./);
  assert.deepEqual(logLines(env)[0].recipients, []);
});

test('a draft whose recipients are not plain addresses, or too many, is refused', (t) => {
  const env = setup(t);
  const bad = [
    { to: 'Ana <ana@example.com>' },
    { to: ['ana@example.com, ben@example.com'] },
    { to: ['ana@example.com\nbcc: x@example.com'] },
    { to: [''] },
    { to: [7] },
    { to: { address: 'ana@example.com' } },
    { to: 'ana@example' },
    { to: 'ana@exаmple.com' }, // Cyrillic a
    { cc: ['ana@@example.com'] },
    { bcc: [`${'a'.repeat(65)}@example.com`] },
    { to: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) },
    { to: Array.from({ length: 10 }, (_, i) => `t${i}@example.com`), cc: Array.from({ length: 11 }, (_, i) => `c${i}@example.com`) },
    { to: null },
    { to: `${'a'.repeat(60)}@${Array.from({ length: 4 }, () => 'b'.repeat(60)).join('.')}.com` }, // 308 characters, over 254
  ];
  for (const args of bad) assertDenied(call(env, `${GMAIL}create_draft`, { ...args, subject: 's', body: 'b' }), JSON.stringify(args).slice(0, 80));
  const lines = logLines(env);
  assert.equal(lines.length, bad.length);
  assert.ok(lines.every((line) => line.result === 'refused' && !('recipients' in line)));
  // Exactly the limit is allowed.
  const ok = call(env, `${GMAIL}create_draft`, { to: Array.from({ length: 20 }, (_, i) => `p${i}@example.com`) });
  assert.equal(ok.permissionDecision, 'allow');
});

test('an empty recipient list is allowed as no recipients', (t) => {
  const env = setup(t);
  const decision = call(env, `${GMAIL}create_draft`, { to: [], subject: 's', body: 'b' });
  assert.equal(decision.permissionDecision, 'allow');
  assert.deepEqual(logLines(env)[0].recipients, []);
});

test('a draft with an argument the guard does not check is refused by name, so no recipient slips past', (t) => {
  const env = setup(t);
  const bad = [
    [{ recipients: ['x@example.com'] }, 'recipients'],
    [{ raw: 'To: x@example.com\r\n\r\nhi' }, 'raw'],
    [{ To: 'x@example.com' }, 'To'],
    [{ to: ['ana@example.com'], replyTo: 'x@example.com' }, 'replyTo'],
  ];
  for (const [args, name] of bad) {
    const decision = call(env, `${GMAIL}create_draft`, { ...args, subject: 's', body: 'b' });
    assertDenied(decision, name);
    assert.ok(decision.permissionDecisionReason.includes(`("${name}")`), decision.permissionDecisionReason);
  }
  const lines = logLines(env);
  assert.equal(lines.length, bad.length);
  assert.ok(lines.every((line) => line.result === 'refused' && !('recipients' in line)));
});

test('a draft whose subject is not one plain line, or whose body is not text, is refused', (t) => {
  const env = setup(t);
  const bad = [
    { subject: 'Hi\r\nBcc: x@example.com', body: 'b' },
    { subject: 'Hi\nBcc: x@example.com', body: 'b' },
    { subject: 'Hi\u0000', body: 'b' },
    { subject: ['Hi'], body: 'b' },
    { subject: { text: 'Hi' }, body: 'b' },
    { subject: 'Hi', body: { html: '<p>x</p>' } },
    { subject: 'Hi', body: 7 },
  ];
  for (const args of bad) assertDenied(call(env, `${GMAIL}create_draft`, { to: ['ana@example.com'], ...args }), JSON.stringify(args));
  assert.equal(logLines(env).length, bad.length);
  // A body may hold line breaks: only the subject is one line.
  assert.equal(call(env, `${GMAIL}create_draft`, { to: ['ana@example.com'], subject: 'Hi', body: 'line one\r\nline two' }).permissionDecision, 'allow');
});

test("an address or link in a draft's subject is masked in the log", (t) => {
  const env = setup(t);
  call(env, `${GMAIL}create_draft`, { to: ['ana@example.com'], subject: 'Re: bo@example.org see https://example.com/x', body: 'b' });
  const [line] = logLines(env);
  assert.doesNotMatch(line.file, /bo@example\.org|https:/);
  assert.match(line.file, /\[address\]/);
});

test('a Gmail tool from another connector, or another app\'s tool from Gmail, is refused', (t) => {
  const env = setup(t, ['google-drive', 'gmail']);
  assert.equal(call(env, `${GMAIL}search_threads`).permissionDecision, 'allow');
  assertDenied(call(env, `${GMAIL}create_draft`, { to: ['a@example.com'] }, { name: 'claude.ai Gmail', source: 'user' }), 'user source');
  assertDenied(call(env, `${GMAIL}create_draft`, { to: ['a@example.com'] }, { name: 'Gmail', source: 'claudeai' }), 'bare name');
  assertDenied(call(env, `${GMAIL}search_threads`, {}, { name: 'claude.ai Google Drive', source: 'claudeai' }), 'Drive server');
  assertDenied(call(env, 'mcp__claude_ai_Google_Drive__search_files', {}, SERVER), 'Drive tool, Gmail server');
});

test('a Gmail pane that Blue did not tick refuses every Gmail tool', (t) => {
  const env = setup(t, ['canva']);
  assertDenied(call(env, `${GMAIL}search_threads`), 'Gmail not ticked');
  assertDenied(call(env, `${GMAIL}create_draft`, { to: ['a@example.com'] }), 'Gmail draft, not ticked');
});

test('a Gmail entry edited to widen it is refused as damaged', (t) => {
  const env = setup(t);
  const gmail = env.list.apps[0];
  const cases = [
    { ...gmail, tools: [...gmail.tools, { name: `${GMAIL}send_message`, action: 'draft', args: [] }] },
    { ...gmail, tools: [...gmail.tools, { name: `${GMAIL}label_message`, action: 'read', args: [] }] },
    { ...gmail, tools: [{ name: 'mcp__claude_ai_Canva__generate-design', action: 'draft', args: [] }] },
    { ...gmail, tools: [{ ...gmail.tools[4], args: [{ name: 'to', equals: 'a@example.com' }] }] },
    { ...gmail, serverName: 'claude.ai Canva' },
  ];
  for (const app of cases) {
    fs.writeFileSync(env.listFile, JSON.stringify({ ...env.list, apps: [app] }));
    const hash = crypto.createHash('sha256').update(fs.readFileSync(env.listFile)).digest('hex');
    const input = { tool_name: `${GMAIL}search_threads`, tool_input: {}, mcp_server: SERVER };
    const result = spawnSync(process.execPath, [GUARD, env.listFile, 'pane-g', hash], { input: JSON.stringify(input), encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 2, JSON.stringify(app).slice(0, 120));
    assert.doesNotMatch(result.stdout, /"allow"/);
  }
});
